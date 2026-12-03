package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/moonlipe/vpn-hub/internal/monitor"
	"github.com/moonlipe/vpn-hub/internal/podman"
	"github.com/moonlipe/vpn-hub/internal/store"
	"github.com/moonlipe/vpn-hub/internal/tunnels"
)

// Criar, editar, importar e excluir túneis é exclusivo de superadministradores:
// criar containers privilegiados equivale a ter o usuário do Podman no host.

const tunnelOpTimeout = 5 * time.Minute // inclui o pull da imagem na primeira vez

var tunnelMu sync.Mutex // serializa operações que recriam containers

// secretsInput: campos vazios mantêm o valor atual.
type secretsInput struct {
	Password    string            `json:"password"`
	PasswordB64 bool              `json:"password_base64"` // senha colada de um config.toml do snx-rs
	PrivateKey  string            `json:"private_key"`
	GenerateKey bool              `json:"generate_key"`
	PSK         map[string]string `json:"psk"` // chave pública do peer → PSK ("" mantém)
}

type tunnelInput struct {
	ContainerName string       `json:"container_name"` // só na criação
	DisplayName   string       `json:"display_name"`
	LatencyTarget string       `json:"latency_target"`
	Spec          tunnels.Spec `json:"spec"`
	Secrets       secretsInput `json:"secrets"`
}

// tunnelConfig é o que o editor recebe: a Spec e quais segredos existem (nunca os valores).
type tunnelConfig struct {
	ID            int64        `json:"id"`
	ContainerName string       `json:"container_name"`
	DisplayName   string       `json:"display_name"`
	LatencyTarget string       `json:"latency_target"`
	Spec          tunnels.Spec `json:"spec"`
	HasPassword   bool         `json:"has_password"`
	HasPrivateKey bool         `json:"has_private_key"`
	Image         string       `json:"image"`
	BindIP        string       `json:"bind_ip"`
}

func (s *Server) tunnelDefaults(w http.ResponseWriter, _ *http.Request, _ *reqCtx) {
	writeJSON(w, http.StatusOK, map[string]string{"image": s.Tunnels.Image, "bind_ip": s.Tunnels.BindIP})
}

// mergeSecrets completa os segredos novos com os atuais (campos em branco = manter).
func mergeSecrets(spec *tunnels.Spec, in secretsInput, cur tunnels.Secrets) (tunnels.Secrets, error) {
	out := tunnels.Secrets{Password: cur.Password, PrivateKey: cur.PrivateKey, PSK: map[string]string{}}
	if in.Password != "" {
		out.Password = in.Password
	}
	if spec.WireGuard != nil {
		switch {
		case in.GenerateKey:
			k, err := tunnels.GenerateKey()
			if err != nil {
				return out, err
			}
			out.PrivateKey = k
		case strings.TrimSpace(in.PrivateKey) != "":
			out.PrivateKey = strings.TrimSpace(in.PrivateKey)
		}
		for _, p := range spec.WireGuard.Peers {
			if !p.HasPSK {
				continue
			}
			if v := strings.TrimSpace(in.PSK[p.PublicKey]); v != "" {
				out.PSK[p.PublicKey] = v
			} else if v := cur.PSK[p.PublicKey]; v != "" {
				out.PSK[p.PublicKey] = v
			}
		}
	} else {
		out.PrivateKey = ""
	}
	if spec.Forti == nil && spec.SNX == nil {
		out.Password = ""
	}
	return out, nil
}

func validDisplay(name, target string) string {
	if n := utf8.RuneCountInString(strings.TrimSpace(name)); n < 1 || n > 80 {
		return "O nome deve ter entre 1 e 80 caracteres."
	}
	if t := strings.TrimSpace(target); t != "" && net.ParseIP(t) == nil && !hostRe.MatchString(t) {
		return "Alvo de latência deve ser um IP ou nome de host."
	}
	return ""
}

// applyTunnel valida, grava a spec e (re)cria o container.
func (s *Server) applyTunnel(ctx context.Context, name string, in *tunnelInput, cur tunnels.Secrets) (int64, int, string) {
	in.Spec.Normalize()
	if in.Spec.Forti != nil && in.Spec.StateVolume == "" {
		in.Spec.StateVolume = name + "-state"
	}
	if in.Secrets.PasswordB64 && in.Secrets.Password != "" {
		dec, err := base64.StdEncoding.DecodeString(strings.TrimSpace(in.Secrets.Password))
		if err != nil || len(dec) == 0 {
			return 0, http.StatusBadRequest, "A senha não é um base64 válido. Escolha \"Texto\" se digitou a senha normal."
		}
		in.Secrets.Password, in.Secrets.PasswordB64 = string(dec), false
	}
	// Antes de gravar a spec: se outro container (o painel, por exemplo) usa a rede
	// deste, o Podman recusa a remoção e o banco ficaria com a spec nova sem aplicar.
	if code, msg := s.checkNetDependents(ctx, name); code != 0 {
		return 0, code, msg
	}
	sec, err := mergeSecrets(&in.Spec, in.Secrets, cur)
	if err != nil {
		return 0, http.StatusInternalServerError, err.Error()
	}
	if err := in.Spec.Validate(sec); err != nil {
		return 0, http.StatusBadRequest, capitalize(err.Error()) + "."
	}
	specJSON, _ := json.Marshal(in.Spec)
	id, err := s.Store.SaveManagedVPN(ctx, name, in.Spec.Type, strings.TrimSpace(in.DisplayName),
		strings.TrimSpace(in.LatencyTarget), string(specJSON))
	if err != nil {
		return 0, http.StatusInternalServerError, err.Error()
	}
	// Baixa a imagem antes de marcar a parada esperada (o pull pode demorar).
	if err := s.Podman.EnsureImage(ctx, s.Tunnels.Image); err != nil {
		return id, http.StatusBadGateway, "Falha ao baixar a imagem " + s.Tunnels.Image + ": " + err.Error()
	}
	monitor.ExpectStop(name)
	if err := s.Tunnels.Apply(ctx, name, &in.Spec, sec); err != nil {
		return id, http.StatusBadGateway, "Falha ao aplicar no Podman: " + err.Error()
	}
	_ = s.Store.SetVPNMissing(ctx, id, false)
	_ = s.Store.SetDesiredState(ctx, id, store.DesiredRunning) // Apply sempre liga o container
	go s.Monitor.Refresh(context.Background(), id)
	return id, 0, ""
}

// checkNetDependents recusa recriar/remover um container cuja rede é usada por outros.
func (s *Server) checkNetDependents(ctx context.Context, name string) (int, string) {
	deps, err := s.Tunnels.NetDependents(ctx, name)
	if err != nil {
		return http.StatusBadGateway, "Podman indisponível: " + err.Error()
	}
	if len(deps) == 0 {
		return 0, ""
	}
	return http.StatusConflict, fmt.Sprintf("O container %s compartilha a rede deste túnel (network_mode). "+
		"Recriá-lo derrubaria a rede de %s; altere este túnel pelo compose.", strings.Join(deps, ", "), strings.Join(deps, ", "))
}

func capitalize(s string) string {
	if s == "" {
		return s
	}
	r := []rune(s)
	return strings.ToUpper(string(r[0])) + string(r[1:])
}

func (s *Server) handleCreateTunnel(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	var in tunnelInput
	if !decodeJSON(w, r, &in) {
		return
	}
	name := strings.TrimSpace(in.ContainerName)
	if !tunnels.ValidName(name) {
		writeErr(w, http.StatusBadRequest, "Nome do container inválido (2–63 caracteres: minúsculas, números, . _ -).")
		return
	}
	if in.DisplayName == "" {
		in.DisplayName = name
	}
	if msg := validDisplay(in.DisplayName, in.LatencyTarget); msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	tunnelMu.Lock()
	defer tunnelMu.Unlock()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), tunnelOpTimeout)
	defer cancel()
	if _, err := s.Store.VPNByName(ctx, name); err == nil {
		writeErr(w, http.StatusConflict, "Já existe um túnel com esse nome de container.")
		return
	}
	if _, err := s.Podman.Inspect(ctx, name); err == nil {
		writeErr(w, http.StatusConflict, "Já existe um container com esse nome no Podman.")
		return
	} else if !errors.Is(err, podman.ErrNotFound) {
		writeErr(w, http.StatusBadGateway, "Podman indisponível: "+err.Error())
		return
	}
	id, code, msg := s.applyTunnel(ctx, name, &in, tunnels.Secrets{})
	if code == http.StatusBadRequest {
		writeErr(w, code, msg)
		return
	}
	if code != 0 {
		// Desfaz o que applyTunnel já gravou (linha no banco, secrets e um container
		// criado mas não iniciado); sem isso, tentar de novo com o mesmo nome daria 409.
		// O volume de sessão do Forti fica: pode ser reaproveitado na próxima tentativa.
		if err := s.Tunnels.Remove(ctx, name, &in.Spec, false); err != nil {
			msg += " (limpeza no Podman falhou: " + err.Error() + ")"
		}
		if id != 0 {
			if err := s.Store.DeleteVPN(ctx, id); err != nil {
				s.Log.Error("falha ao desfazer túnel", "container", name, "err", err)
			}
		}
		s.audit(r, rc.User, store.SevCritical, "tunnel.create.failed", nil, "Falha ao criar túnel", name+": "+msg)
		writeErr(w, code, msg)
		return
	}
	v, _ := s.Store.VPNByID(ctx, id)
	s.audit(r, rc.User, store.SevInfo, "tunnel.create", v, "Túnel criado pelo painel", in.Spec.Type)
	writeJSON(w, http.StatusCreated, map[string]int64{"id": id})
}

func (s *Server) loadManaged(w http.ResponseWriter, r *http.Request) (*store.VPN, bool) {
	id, ok := pathID(w, r)
	if !ok {
		return nil, false
	}
	v, err := s.Store.VPNByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "Túnel não encontrado.")
		return nil, false
	}
	if err != nil {
		s.internal(w, r, err)
		return nil, false
	}
	return v, true
}

func (s *Server) handleTunnelConfig(w http.ResponseWriter, r *http.Request, _ *reqCtx) {
	v, ok := s.loadManaged(w, r)
	if !ok {
		return
	}
	if !v.Managed {
		writeErr(w, http.StatusConflict, "Este túnel não é gerenciado pelo painel. Use \"Assumir gerenciamento\".")
		return
	}
	var spec tunnels.Spec
	if err := json.Unmarshal([]byte(v.Spec), &spec); err != nil {
		s.internal(w, r, err)
		return
	}
	spec.Normalize()
	sec, err := s.Tunnels.LoadSecrets(r.Context(), v.ContainerName)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "Falha ao ler secrets: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, tunnelConfig{ID: v.ID, ContainerName: v.ContainerName, DisplayName: v.DisplayName,
		LatencyTarget: v.LatencyTarget, Spec: spec, HasPassword: sec.Password != "", HasPrivateKey: sec.PrivateKey != "",
		Image: s.Tunnels.Image, BindIP: s.Tunnels.BindIP})
}

func (s *Server) handleUpdateTunnel(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadManaged(w, r)
	if !ok {
		return
	}
	if !v.Managed {
		writeErr(w, http.StatusConflict, "Este túnel não é gerenciado pelo painel.")
		return
	}
	var in tunnelInput
	if !decodeJSON(w, r, &in) {
		return
	}
	if msg := validDisplay(in.DisplayName, in.LatencyTarget); msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	var old tunnels.Spec
	_ = json.Unmarshal([]byte(v.Spec), &old)
	if in.Spec.Forti != nil && in.Spec.StateVolume == "" {
		in.Spec.StateVolume = old.StateVolume
	}
	tunnelMu.Lock()
	defer tunnelMu.Unlock()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), tunnelOpTimeout)
	defer cancel()
	cur, err := s.Tunnels.LoadSecrets(ctx, v.ContainerName)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "Falha ao ler secrets: "+err.Error())
		return
	}
	_, code, msg := s.applyTunnel(ctx, v.ContainerName, &in, cur)
	if code == http.StatusBadRequest {
		writeErr(w, code, msg)
		return
	}
	if code != 0 {
		s.audit(r, rc.User, store.SevCritical, "tunnel.update.failed", v, "Falha ao reconfigurar túnel", msg)
		writeErr(w, code, msg)
		return
	}
	changed := []string{}
	if in.Secrets.Password != "" {
		changed = append(changed, "senha")
	}
	if in.Secrets.PrivateKey != "" || in.Secrets.GenerateKey {
		changed = append(changed, "chave privada")
	}
	detail := "configuração reaplicada"
	if len(changed) > 0 {
		detail += "; segredos trocados: " + strings.Join(changed, ", ")
	}
	s.audit(r, rc.User, store.SevInfo, "tunnel.update", v, "Túnel reconfigurado pelo painel", detail)
	w.WriteHeader(http.StatusNoContent)
}

// handleImportTunnel passa a gerenciar um container criado fora do painel.
func (s *Server) handleImportTunnel(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadManaged(w, r)
	if !ok {
		return
	}
	if v.Managed {
		writeErr(w, http.StatusConflict, "Este túnel já é gerenciado pelo painel.")
		return
	}
	tunnelMu.Lock()
	defer tunnelMu.Unlock()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), tunnelOpTimeout)
	defer cancel()
	spec, sec, err := s.Tunnels.Import(ctx, v.ContainerName, v.Type)
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, "Não foi possível ler a configuração atual: "+err.Error())
		return
	}
	in := tunnelInput{DisplayName: v.DisplayName, LatencyTarget: v.LatencyTarget, Spec: *spec,
		Secrets: secretsInput{Password: sec.Password, PrivateKey: sec.PrivateKey, PSK: sec.PSK}}
	if err := spec.Validate(sec); err != nil {
		writeErr(w, http.StatusUnprocessableEntity, "A configuração atual não passou na validação: "+err.Error()+". Ajuste o container ou crie o túnel pelo painel.")
		return
	}
	_, code, msg := s.applyTunnel(ctx, v.ContainerName, &in, tunnels.Secrets{})
	if code != 0 {
		s.audit(r, rc.User, store.SevCritical, "tunnel.import.failed", v, "Falha ao assumir gerenciamento", msg)
		writeErr(w, code, msg)
		return
	}
	s.audit(r, rc.User, store.SevWarning, "tunnel.import", v, "Túnel passou a ser gerenciado pelo painel",
		"container recriado com secrets do Podman; remova o serviço do compose")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleDeleteTunnel(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadManaged(w, r)
	if !ok {
		return
	}
	if !v.Managed {
		writeErr(w, http.StatusConflict, "Só túneis gerenciados pelo painel podem ser excluídos por aqui.")
		return
	}
	var spec tunnels.Spec
	_ = json.Unmarshal([]byte(v.Spec), &spec)
	removeState := r.URL.Query().Get("state") == "1"
	tunnelMu.Lock()
	defer tunnelMu.Unlock()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), tunnelOpTimeout)
	defer cancel()
	if code, msg := s.checkNetDependents(ctx, v.ContainerName); code != 0 {
		writeErr(w, code, msg)
		return
	}
	monitor.ExpectStop(v.ContainerName)
	if err := s.Tunnels.Remove(ctx, v.ContainerName, &spec, removeState); err != nil {
		writeErr(w, http.StatusBadGateway, "Falha ao remover no Podman: "+err.Error())
		return
	}
	if err := s.Store.DeleteVPN(ctx, v.ID); err != nil {
		s.internal(w, r, err)
		return
	}
	detail := "container e secrets removidos"
	if removeState {
		detail += "; sessão salva apagada"
	}
	s.audit(r, rc.User, store.SevWarning, "tunnel.delete", nil, "Túnel excluído", v.ContainerName+": "+detail)
	w.WriteHeader(http.StatusNoContent)
}

// handleMFA lista aprovações de MFA pendentes nos túneis visíveis (consultado a cada poucos segundos).
func (s *Server) handleMFA(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	vpns, err := s.Store.ListVPNs(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	type item struct {
		VPNID         int64        `json:"vpn_id"`
		DisplayName   string       `json:"display_name"`
		ContainerName string       `json:"container_name"`
		MFA           *monitor.MFA `json:"mfa"`
	}
	out := []item{}
	for _, v := range vpns {
		if v.Type != "forti" || !rc.Access.CanView(v.ID) {
			continue
		}
		if m := s.Monitor.MFA(v.ContainerName); m != nil {
			out = append(out, item{v.ID, v.DisplayName, v.ContainerName, m})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"pending": out})
}

// ---------------------------------------------------------------- exportação

// Formato do arquivo de exportação. Nunca contém segredos: só a Spec (que já não
// os tem) e, em "needs", quais segredos o túnel usa, para o importador pedi-los.
const (
	exportFormat  = "vpnhub-tunnels"
	exportVersion = 1
)

type exportNeeds struct {
	Password   bool     `json:"password"`
	PrivateKey bool     `json:"private_key"`
	PSKPeers   []string `json:"psk_peers"` // chaves públicas dos peers com PresharedKey
}

type exportedTunnel struct {
	ContainerName string       `json:"container_name"`
	DisplayName   string       `json:"display_name"`
	LatencyTarget string       `json:"latency_target"`
	Spec          tunnels.Spec `json:"spec"`
	Needs         exportNeeds  `json:"needs"`
}

type exportFile struct {
	Format     string           `json:"format"`
	Version    int              `json:"version"`
	ExportedAt time.Time        `json:"exported_at"`
	Tunnels    []exportedTunnel `json:"tunnels"`
}

// exportOne monta a entrada de um túnel gerenciado. Os secrets são lidos só para
// saber quais existem; os valores não saem desta função.
func (s *Server) exportOne(ctx context.Context, v *store.VPN) (exportedTunnel, error) {
	var spec tunnels.Spec
	if err := json.Unmarshal([]byte(v.Spec), &spec); err != nil {
		return exportedTunnel{}, err
	}
	spec.Normalize()
	// O volume de sessão é deste servidor; ao importar, o painel cria <nome>-state.
	spec.StateVolume = ""
	sec, err := s.Tunnels.LoadSecrets(ctx, v.ContainerName)
	if err != nil {
		return exportedTunnel{}, fmt.Errorf("ler secrets de %s: %w", v.ContainerName, err)
	}
	needs := exportNeeds{Password: sec.Password != "", PrivateKey: sec.PrivateKey != "", PSKPeers: []string{}}
	if spec.WireGuard != nil {
		for _, p := range spec.WireGuard.Peers {
			if p.HasPSK {
				needs.PSKPeers = append(needs.PSKPeers, p.PublicKey)
			}
		}
	}
	return exportedTunnel{ContainerName: v.ContainerName, DisplayName: v.DisplayName,
		LatencyTarget: v.LatencyTarget, Spec: spec, Needs: needs}, nil
}

func writeExport(w http.ResponseWriter, filename string, list []exportedTunnel) {
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(exportFile{Format: exportFormat, Version: exportVersion,
		ExportedAt: time.Now().UTC().Truncate(time.Second), Tunnels: list})
}

func (s *Server) handleExportTunnel(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadManaged(w, r)
	if !ok {
		return
	}
	if !v.Managed {
		writeErr(w, http.StatusConflict, "Só túneis gerenciados pelo painel podem ser exportados.")
		return
	}
	t, err := s.exportOne(r.Context(), v)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "Falha ao exportar: "+err.Error())
		return
	}
	s.audit(r, rc.User, store.SevWarning, "tunnel.export", v, "Configuração do túnel exportada", "sem segredos")
	writeExport(w, "vpnhub-"+v.ContainerName+"-"+time.Now().Format("2006-01-02")+".json", []exportedTunnel{t})
}

func (s *Server) handleExportTunnels(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	vpns, err := s.Store.ListVPNs(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	list := []exportedTunnel{}
	names := []string{}
	for i := range vpns {
		if !vpns[i].Managed {
			continue
		}
		t, err := s.exportOne(r.Context(), &vpns[i])
		if err != nil {
			writeErr(w, http.StatusBadGateway, "Falha ao exportar: "+err.Error())
			return
		}
		list = append(list, t)
		names = append(names, vpns[i].ContainerName)
	}
	s.audit(r, rc.User, store.SevWarning, "tunnel.export", nil,
		fmt.Sprintf("Configuração de %d túnel(is) exportada", len(list)), "sem segredos: "+strings.Join(names, ", "))
	writeExport(w, "vpnhub-tunnels-"+time.Now().Format("2006-01-02")+".json", list)
}
