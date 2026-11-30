package api

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/moonlipe/vpn-hub/internal/monitor"
	"github.com/moonlipe/vpn-hub/internal/store"
)

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request, _ *reqCtx) {
	set, err := s.Store.GetSettings(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, set)
}

func validWebhook(raw string) (string, string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || len(raw) > 500 {
		return "", "Webhook deve ser uma URL http(s) válida."
	}
	return raw, ""
}

func (s *Server) handlePutSettings(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	var in store.Settings
	if !decodeJSON(w, r, &in) {
		return
	}
	in.OrgName, in.OrgSubtitle = strings.TrimSpace(in.OrgName), strings.TrimSpace(in.OrgSubtitle)
	switch {
	case in.OrgName == "" || utf8.RuneCountInString(in.OrgName) > 40:
		writeErr(w, http.StatusBadRequest, "O nome da organização deve ter entre 1 e 40 caracteres.")
		return
	case utf8.RuneCountInString(in.OrgSubtitle) > 40:
		writeErr(w, http.StatusBadRequest, "O subtítulo pode ter no máximo 40 caracteres.")
		return
	case in.SLALatencyMs < 1 || in.SLALatencyMs > 10000:
		writeErr(w, http.StatusBadRequest, "Latência máxima deve ficar entre 1 e 10000 ms.")
		return
	case in.SLALossPct < 0 || in.SLALossPct > 100:
		writeErr(w, http.StatusBadRequest, "Perda de pacotes deve ficar entre 0 e 100%.")
		return
	case in.HandshakeMaxSec < 30 || in.HandshakeMaxSec > 86400:
		writeErr(w, http.StatusBadRequest, "Tempo máximo sem handshake deve ficar entre 30 e 86400 s.")
		return
	case in.AutoRestartAfter < 1 || in.AutoRestartAfter > 1440:
		writeErr(w, http.StatusBadRequest, "O reinício automático deve aguardar entre 1 e 1440 min.")
		return
	}
	hook, msg := validWebhook(in.WebhookURL)
	if msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	in.WebhookURL = hook
	if err := s.Store.SaveSettings(r.Context(), in); err != nil {
		s.internal(w, r, err)
		return
	}
	s.audit(r, rc.User, store.SevInfo, "settings.update", nil, "Configurações globais alteradas",
		fmt.Sprintf("SLA %d ms / %.1f%%; reinício automático=%t", in.SLALatencyMs, in.SLALossPct, in.AutoRestart))
	writeJSON(w, http.StatusOK, in)
}

func (s *Server) handleWebhookTest(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	var in struct {
		URL string `json:"url"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	hook, msg := validWebhook(in.URL)
	if msg != "" || hook == "" {
		writeErr(w, http.StatusBadRequest, "Informe uma URL http(s) válida.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	err := s.Monitor.Notifier().Post(ctx, hook, monitor.Notification{
		Text: "Teste de notificação do painel VPN Hub (" + rc.User.Username + ")", Severity: store.SevInfo,
	})
	if err != nil {
		writeErr(w, http.StatusBadGateway, "Falha ao enviar: "+err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleRevokeSessions encerra todas as sessões do painel, exceto a atual.
func (s *Server) handleRevokeSessions(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	keep, _ := r.Context().Value(sessionKey).(string)
	n, err := s.Store.DeleteAllSessions(r.Context(), keep)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	s.audit(r, rc.User, store.SevWarning, "sessions.revoke", nil, "Todas as sessões encerradas", fmt.Sprintf("%d sessões", n))
	writeJSON(w, http.StatusOK, map[string]int64{"revoked": n})
}
