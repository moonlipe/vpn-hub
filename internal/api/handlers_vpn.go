package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/moonlipe/vpn-hub/internal/monitor"
	"github.com/moonlipe/vpn-hub/internal/podman"
	"github.com/moonlipe/vpn-hub/internal/store"
)

const (
	logDir         = "/var/log/vpn-hub"
	samlLogPath    = "/opt/vpn-daemon/.local/share/vpn-daemon/openfortivpn_saml.log"
	samlLogSource  = "forti-saml"
	containerLog   = "container"
	actionTimeout  = 60 * time.Second
	stopTimeout    = 20 * time.Second
	maxTail        = 2000
	defaultTail    = 200
	followDeadline = "6h" // tail -F dentro do container morre sozinho depois disso
	pidMarker      = "__vpnhub_pid="
)

var (
	logFileRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}\.log$`)
	pidRe     = regexp.MustCompile(`^[0-9]{1,9}$`)
	hostRe    = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$`)
)

type portView struct {
	HostIP        string `json:"host_ip,omitempty"`
	HostPort      int    `json:"host_port"`
	ContainerPort int    `json:"container_port"`
	Protocol      string `json:"protocol"`
}

type vpnView struct {
	ID            int64       `json:"id"`
	DisplayName   string      `json:"display_name"`
	ContainerName string      `json:"container_name"`
	Type          string      `json:"type"`
	Perms         store.Perms `json:"perms"`
	Managed       bool        `json:"managed"` // criado/gerenciado pelo painel
	Image         string      `json:"image,omitempty"`
	Ports         []portView  `json:"ports"`

	Status         string     `json:"status"` // active, degraded, connecting, offline, stopped, missing, unknown
	Bucket         string     `json:"bucket"` // active, degraded, offline
	Reason         string     `json:"reason"`
	Since          time.Time  `json:"since"`
	ContainerState string     `json:"container_state"`
	StartedAt      *time.Time `json:"started_at,omitempty"`
	ExitCode       *int       `json:"exit_code,omitempty"`

	RxBps         float64    `json:"rx_bps"`
	TxBps         float64    `json:"tx_bps"`
	LatencyMs     *float64   `json:"latency_ms"`
	LossPct       *float64   `json:"loss_pct"`
	LatencyTarget string     `json:"latency_target"`      // configurado no painel
	ProbeTarget   string     `json:"probe_target"`        // efetivamente usado (pode vir do SNX_HEALTHCHECK_IP)
	Interfaces    []string   `json:"interfaces"`          // túneis
	TunnelAddrs   []string   `json:"tunnel_addrs"`        // IPs locais nos túneis
	Routes        []string   `json:"routes"`              // sub-redes roteadas pelos túneis
	MTU           int        `json:"mtu"`                 // do primeiro túnel
	Peers         int        `json:"peers"`               // WireGuard
	Keepalive     int        `json:"keepalive"`           // WireGuard (s)
	Handshake     *time.Time `json:"handshake,omitempty"` // WireGuard
	HasEndpoint   bool       `json:"has_endpoint"`        // há endpoint/gateway para revelar
	HasPublicKey  bool       `json:"has_public_key"`      // há chave pública para revelar
	ProbedAt      *time.Time `json:"probed_at,omitempty"`
	ProbeError    string     `json:"probe_error,omitempty"`

	MFA *monitor.MFA `json:"mfa,omitempty"` // Forti SAML aguardando aprovação
}

// loadVPN busca a VPN e confere o acesso. Sem acesso algum responde 404, para
// não revelar a existência de VPNs alheias; need valida a permissão exigida.
func (s *Server) loadVPN(w http.ResponseWriter, r *http.Request, rc *reqCtx, need func(store.Perms) bool, what string) (*store.VPN, bool) {
	id, ok := pathID(w, r)
	if !ok {
		return nil, false
	}
	v, err := s.Store.VPNByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) || (err == nil && !rc.Access.CanView(id)) {
		writeErr(w, http.StatusNotFound, "Túnel não encontrado.")
		return nil, false
	}
	if err != nil {
		s.internal(w, r, err)
		return nil, false
	}
	if need != nil && !need(rc.Access.On(id)) {
		writeErr(w, http.StatusForbidden, "Seu perfil não permite "+what+" neste túnel.")
		return nil, false
	}
	return v, true
}

func canPower(p store.Perms) bool  { return p.Power }
func canEdit(p store.Perms) bool   { return p.Edit }
func canReveal(p store.Perms) bool { return p.Reveal }

func (s *Server) buildView(v store.VPN, perms store.Perms, c *podman.Container, st monitor.State, haveState bool) vpnView {
	view := vpnView{
		ID: v.ID, DisplayName: v.DisplayName, ContainerName: v.ContainerName, Type: v.Type, Perms: perms, Managed: v.Managed,
		Ports: []portView{}, LatencyTarget: v.LatencyTarget,
		Interfaces: []string{}, TunnelAddrs: []string{}, Routes: []string{},
		Status: monitor.StatusUnknown, Reason: "Aguardando primeira coleta",
	}
	if c != nil {
		view.Image = c.Image
		for _, p := range c.Ports {
			view.Ports = append(view.Ports, portView{HostIP: p.HostIP, HostPort: p.HostPort, ContainerPort: p.ContainerPort, Protocol: p.Protocol})
		}
	} else {
		view.Status, view.Reason = monitor.StatusMissing, "Container não encontrado"
	}
	if haveState {
		view.Status, view.Reason, view.Since = st.Status, st.Reason, st.Since
		view.ContainerState, view.StartedAt, view.ExitCode = st.ContainerState, st.StartedAt, st.ExitCode
		view.RxBps, view.TxBps = st.RxBps, st.TxBps
		view.ProbeError = st.ProbeError
		if !st.ProbedAt.IsZero() {
			t := st.ProbedAt
			view.ProbedAt = &t
		}
		if info := st.Info; info != nil {
			view.LatencyMs, view.LossPct, view.ProbeTarget = info.LatencyMs, info.LossPct, info.LatencyTarget
			for _, i := range info.Tunnels {
				view.Interfaces = append(view.Interfaces, i.Name)
				view.TunnelAddrs = append(view.TunnelAddrs, i.Addrs...)
				if view.MTU == 0 {
					view.MTU = i.MTU
				}
			}
			view.Routes = info.Routes
			view.Peers = len(info.Peers)
			for _, p := range info.Peers {
				if p.Keepalive > view.Keepalive {
					view.Keepalive = p.Keepalive
				}
				if p.Endpoint != "" {
					view.HasEndpoint = true
				}
			}
			view.Handshake = info.LastHandshake()
			view.HasEndpoint = view.HasEndpoint || info.Gateway != ""
			view.HasPublicKey = len(info.WGPublicKeys) > 0
		}
	}
	if v.Type == "forti" {
		view.MFA = s.Monitor.MFA(v.ContainerName)
	}
	// container sumiu do Podman mas o monitor ainda não percebeu
	if c == nil {
		view.Status, view.Reason = monitor.StatusMissing, "Container não encontrado"
	}
	view.Bucket = monitor.Bucket(view.Status)
	return view
}

func (s *Server) handleListVPNs(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	vpns, err := s.Store.ListVPNs(ctx)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	live, err := s.Inventory.Snapshot(ctx)
	podmanOK := err == nil
	if err != nil {
		s.Log.Warn("podman indisponível ao listar", "err", err)
	}
	states := s.Monitor.Snapshot()
	out := []vpnView{}
	for _, v := range vpns {
		if !rc.Access.CanView(v.ID) {
			continue
		}
		var c *podman.Container
		if cc, ok := live[v.ContainerName]; ok {
			c = &cc
		}
		st, have := states[v.ID]
		view := s.buildView(v, rc.Access.On(v.ID), c, st, have)
		if !podmanOK {
			view.Status, view.Bucket, view.Reason = monitor.StatusUnknown, monitor.BucketDegraded, "Podman indisponível"
		}
		out = append(out, view)
	}
	writeJSON(w, http.StatusOK, map[string]any{"vpns": out, "podman_ok": podmanOK})
}

func (s *Server) handleGetVPN(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadVPN(w, r, rc, nil, "")
	if !ok {
		return
	}
	live, err := s.Inventory.Snapshot(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, "Podman indisponível: "+err.Error())
		return
	}
	var c *podman.Container
	if cc, ok := live[v.ContainerName]; ok {
		c = &cc
	}
	st, have := s.Monitor.Get(v.ID)
	writeJSON(w, http.StatusOK, s.buildView(*v, rc.Access.On(v.ID), c, st, have))
}

// handleVPNSecrets revela endpoint/gateway e chaves públicas (permissão "revelar"; auditado).
func (s *Server) handleVPNSecrets(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadVPN(w, r, rc, canReveal, "revelar endpoints e chaves")
	if !ok {
		return
	}
	st, have := s.Monitor.Get(v.ID)
	type peer struct {
		Iface      string   `json:"iface"`
		PublicKey  string   `json:"public_key"`
		Endpoint   string   `json:"endpoint"`
		AllowedIPs []string `json:"allowed_ips"`
	}
	res := struct {
		Endpoint  string            `json:"endpoint"`
		PublicKey string            `json:"public_key"`
		Keys      map[string]string `json:"keys"`
		Peers     []peer            `json:"peers"`
	}{Keys: map[string]string{}, Peers: []peer{}}
	if have && st.Info != nil {
		info := st.Info
		res.Endpoint = info.Gateway
		for _, p := range info.Peers {
			res.Peers = append(res.Peers, peer{p.Iface, p.PublicKey, p.Endpoint, p.AllowedIPs})
			if res.Endpoint == "" && p.Endpoint != "" {
				res.Endpoint = p.Endpoint
			}
		}
		for iface, k := range info.WGPublicKeys {
			res.Keys[iface] = k
			if res.PublicKey == "" {
				res.PublicKey = k
			}
		}
	}
	s.audit(r, rc.User, store.SevInfo, "vpn.reveal", v, "Endpoint e chaves revelados", "")
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleUpdateVPN(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadVPN(w, r, rc, canEdit, "editar parâmetros")
	if !ok {
		return
	}
	var in struct {
		DisplayName   *string `json:"display_name"`
		LatencyTarget *string `json:"latency_target"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	name, target := v.DisplayName, v.LatencyTarget
	var changes []string
	if in.DisplayName != nil {
		n := strings.TrimSpace(*in.DisplayName)
		if n == "" || utf8.RuneCountInString(n) > 80 {
			writeErr(w, http.StatusBadRequest, "O nome deve ter entre 1 e 80 caracteres.")
			return
		}
		if n != name {
			changes = append(changes, "nome: "+name+" → "+n)
			name = n
		}
	}
	if in.LatencyTarget != nil {
		t := strings.TrimSpace(*in.LatencyTarget)
		if t != "" && net.ParseIP(t) == nil && !hostRe.MatchString(t) {
			writeErr(w, http.StatusBadRequest, "Alvo de latência deve ser um IP ou nome de host.")
			return
		}
		if t != target {
			changes = append(changes, "alvo de latência: "+orDash(target)+" → "+orDash(t))
			target = t
		}
	}
	if len(changes) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err := s.Store.UpdateVPNParams(r.Context(), v.ID, name, target); err != nil {
		s.internal(w, r, err)
		return
	}
	s.audit(r, rc.User, store.SevInfo, "vpn.update", v, "Parâmetros do túnel alterados", strings.Join(changes, "; "))
	go s.Monitor.Refresh(context.Background(), v.ID)
	w.WriteHeader(http.StatusNoContent)
}

func orDash(s string) string {
	if s == "" {
		return "—"
	}
	return s
}

// handleDeleteVPN esquece um túnel cujo container não existe mais.
func (s *Server) handleDeleteVPN(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadVPN(w, r, rc, nil, "")
	if !ok {
		return
	}
	if err := s.Inventory.Sync(r.Context()); err != nil {
		writeErr(w, http.StatusBadGateway, "Podman indisponível: "+err.Error())
		return
	}
	cur, err := s.Store.VPNByID(r.Context(), v.ID)
	if err != nil || !cur.Missing {
		writeErr(w, http.StatusConflict, "O container ainda existe; só é possível remover túneis ausentes.")
		return
	}
	if err := s.Store.DeleteVPN(r.Context(), v.ID); err != nil {
		s.internal(w, r, err)
		return
	}
	s.audit(r, rc.User, store.SevWarning, "vpn.forget", nil, "Túnel removido do painel", v.ContainerName)
	w.WriteHeader(http.StatusNoContent)
}

var actionMsgs = map[string][2]string{
	"start":   {"Túnel ligado pelo painel", "Falha ao ligar o túnel"},
	"stop":    {"Túnel desligado pelo painel", "Falha ao desligar o túnel"},
	"restart": {"Túnel reiniciado pelo painel", "Falha ao reiniciar o túnel"},
}

func (s *Server) handleVPNAction(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	action := r.PathValue("action")
	msgs, known := actionMsgs[action]
	if !known {
		writeErr(w, http.StatusNotFound, "Ação desconhecida.")
		return
	}
	v, ok := s.loadVPN(w, r, rc, canPower, "ligar, desligar ou reiniciar")
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), actionTimeout)
	defer cancel()
	var err error
	switch action {
	case "start":
		err = s.Podman.Start(ctx, v.ContainerName)
	case "stop":
		monitor.ExpectStop(v.ContainerName)
		err = s.Podman.Stop(ctx, v.ContainerName, stopTimeout)
	case "restart":
		monitor.ExpectStop(v.ContainerName)
		err = s.Podman.Restart(ctx, v.ContainerName, stopTimeout)
	}
	if errors.Is(err, podman.ErrNotFound) {
		writeErr(w, http.StatusConflict, "O container não existe mais.")
		return
	}
	if err != nil {
		s.audit(r, rc.User, store.SevCritical, "vpn."+action+".failed", v, msgs[1], err.Error())
		s.Log.Error("ação falhou", "action", action, "container", v.ContainerName, "err", err)
		writeErr(w, http.StatusBadGateway, msgs[1]+": "+err.Error())
		return
	}
	desired := store.DesiredRunning
	if action == "stop" {
		desired = store.DesiredStopped
	}
	if err := s.Store.SetDesiredState(ctx, v.ID, desired); err != nil {
		s.Log.Warn("gravar estado desejado falhou", "container", v.ContainerName, "err", err)
	}
	s.audit(r, rc.User, store.SevInfo, "vpn."+action, v, msgs[0], "")
	s.Monitor.Refresh(context.WithoutCancel(r.Context()), v.ID)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSync(w http.ResponseWriter, r *http.Request, _ *reqCtx) {
	if err := s.Inventory.Sync(r.Context()); err != nil {
		writeErr(w, http.StatusBadGateway, "Falha ao consultar o Podman: "+err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------------------------------------------------------------- logs

// handleLogSources lista de onde dá para ler logs: o stdout do container e os
// arquivos em /var/log/vpn-hub (onde as VPNs realmente escrevem).
func (s *Server) handleLogSources(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadVPN(w, r, rc, nil, "")
	if !ok {
		return
	}
	sources := []string{containerLog}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	out, err := s.Podman.ExecOutput(ctx, v.ContainerName,
		[]string{"sh", "-c", "ls -1 " + logDir + " 2>/dev/null; test -f " + samlLogPath + " && echo " + samlLogSource + " || true"}, 64<<10)
	if err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			line = strings.TrimSpace(line)
			if line == samlLogSource || logFileRe.MatchString(line) {
				sources = append(sources, line)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sources": sources})
}

// handleLogs transmite um log via SSE (eventos "line" e "end").
func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	v, ok := s.loadVPN(w, r, rc, nil, "")
	if !ok {
		return
	}
	source := r.URL.Query().Get("source")
	if source == "" {
		source = containerLog
	}
	tail := defaultTail
	if t, err := strconv.Atoi(r.URL.Query().Get("tail")); err == nil && t >= 0 {
		tail = min(t, maxTail)
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	var stream interface{ Close() error }
	var reader func(fn func(stream, line string) error) error
	switch {
	case source == containerLog:
		rc, err := s.Podman.Logs(ctx, v.ContainerName, tail, true)
		if err != nil {
			writeErr(w, http.StatusBadGateway, "Falha ao abrir logs: "+err.Error())
			return
		}
		stream = rc
		reader = func(fn func(string, string) error) error { return podman.ForEachLine(rc, fn) }
	case source == samlLogSource || logFileRe.MatchString(source):
		path := logDir + "/" + source
		if source == samlLogSource {
			path = samlLogPath
		}
		// O Podman mantém o pipe da sessão exec aberto mesmo após o cliente
		// desconectar, então o tail não morreria sozinho: a primeira linha
		// informa o PID, que é morto ao fim do stream.
		rc, err := s.Podman.Exec(ctx, v.ContainerName, []string{"sh", "-c",
			`echo "` + pidMarker + `$$"; exec timeout ` + followDeadline + ` tail -n ` + strconv.Itoa(tail) + ` -F "$0"`, path})
		if err != nil {
			writeErr(w, http.StatusBadGateway, "Falha ao abrir logs: "+err.Error())
			return
		}
		stream = rc
		var pidVal atomic.Value // escrito pelo leitor, lido no defer
		defer func() {
			pid, _ := pidVal.Load().(string)
			if pid == "" {
				return
			}
			kctx, kcancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
			defer kcancel()
			if _, err := s.Podman.ExecOutput(kctx, v.ContainerName, []string{"kill", pid}, 1024); err != nil {
				s.Log.Warn("falha ao encerrar tail no container", "container", v.ContainerName, "err", err)
			}
		}()
		reader = func(fn func(string, string) error) error {
			return podman.ForEachLine(rc, func(st, l string) error {
				if pidVal.Load() == nil && strings.HasPrefix(l, pidMarker) {
					if p := strings.TrimPrefix(l, pidMarker); pidRe.MatchString(p) {
						pidVal.Store(p)
					}
					return nil
				}
				return fn(st, l)
			})
		}
	default:
		writeErr(w, http.StatusBadRequest, "Fonte de log inválida.")
		return
	}
	defer stream.Close()

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, "streaming não suportado")
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	type line struct{ S, L string }
	lines := make(chan line, 256)
	done := make(chan error, 1)
	go func() {
		done <- reader(func(st, l string) error {
			select {
			case lines <- line{st, l}:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		})
		close(lines)
	}()

	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	send := func(event string, payload any) bool {
		b, _ := json.Marshal(payload)
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case l, open := <-lines:
			if !open {
				msg := ""
				if err := <-done; err != nil && ctx.Err() == nil {
					msg = err.Error()
				}
				send("end", map[string]string{"error": msg})
				return
			}
			if !send("line", map[string]string{"s": l.S, "l": l.L}) {
				return
			}
		}
	}
}
