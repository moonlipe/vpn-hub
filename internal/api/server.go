// Package api expõe a API JSON do painel e serve o front embutido.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/moonlipe/vpn-hub/internal/auth"
	"github.com/moonlipe/vpn-hub/internal/inventory"
	"github.com/moonlipe/vpn-hub/internal/monitor"
	"github.com/moonlipe/vpn-hub/internal/podman"
	"github.com/moonlipe/vpn-hub/internal/store"
	"github.com/moonlipe/vpn-hub/internal/tunnels"
)

type Options struct {
	Store        *store.Store
	Podman       *podman.Client
	Inventory    *inventory.Inventory
	Monitor      *monitor.Monitor
	Tunnels      *tunnels.Manager
	Auth         *auth.Manager
	Limiter      *auth.Limiter
	CookieSecure bool
	Static       http.Handler
	Log          *slog.Logger
}

type Server struct {
	Options
	mux *http.ServeMux
}

func New(o Options) *Server {
	s := &Server{Options: o, mux: http.NewServeMux()}
	s.routes()
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy",
		"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	s.mux.ServeHTTP(w, r)
}

func (s *Server) routes() {
	m := s.mux
	m.HandleFunc("GET /healthz", s.handleHealth)

	m.HandleFunc("POST /api/auth/login", s.handleLogin)
	m.HandleFunc("POST /api/auth/logout", s.handleLogout)
	m.Handle("GET /api/auth/me", s.authed(s.handleMe, allowPending))
	m.Handle("PATCH /api/auth/me", s.authed(s.handleUpdateMe))
	m.Handle("POST /api/auth/password", s.authed(s.handleChangePassword, allowPending))

	m.Handle("GET /api/vpns", s.authed(s.handleListVPNs))
	m.Handle("GET /api/vpns/{id}", s.authed(s.handleGetVPN))
	m.Handle("PATCH /api/vpns/{id}", s.authed(s.handleUpdateVPN))
	m.Handle("DELETE /api/vpns/{id}", s.authed(s.handleDeleteVPN, settingsOnly))
	m.Handle("GET /api/vpns/{id}/secrets", s.authed(s.handleVPNSecrets))
	m.Handle("POST /api/vpns/{id}/{action}", s.authed(s.handleVPNAction))
	m.Handle("GET /api/vpns/{id}/logs/sources", s.authed(s.handleLogSources))
	m.Handle("GET /api/vpns/{id}/logs", s.authed(s.handleLogs))
	m.Handle("POST /api/inventory/sync", s.authed(s.handleSync, settingsOnly))

	m.Handle("GET /api/mfa", s.authed(s.handleMFA))
	m.Handle("GET /api/tunnels/defaults", s.authed(s.tunnelDefaults, adminOnly))
	m.Handle("GET /api/tunnels/export", s.authed(s.handleExportTunnels, adminOnly))
	m.Handle("GET /api/tunnels/{id}/export", s.authed(s.handleExportTunnel, adminOnly))
	m.Handle("POST /api/tunnels", s.authed(s.handleCreateTunnel, adminOnly))
	m.Handle("GET /api/tunnels/{id}", s.authed(s.handleTunnelConfig, adminOnly))
	m.Handle("PUT /api/tunnels/{id}", s.authed(s.handleUpdateTunnel, adminOnly))
	m.Handle("DELETE /api/tunnels/{id}", s.authed(s.handleDeleteTunnel, adminOnly))
	m.Handle("POST /api/tunnels/{id}/import", s.authed(s.handleImportTunnel, adminOnly))

	m.Handle("GET /api/dashboard", s.authed(s.handleDashboard))
	m.Handle("GET /api/events", s.authed(s.handleEvents))

	m.Handle("GET /api/profiles", s.authed(s.handleListProfiles, settingsOnly))
	m.Handle("POST /api/profiles", s.authed(s.handleCreateProfile, settingsOnly))
	m.Handle("PUT /api/profiles/{id}", s.authed(s.handleUpdateProfile, settingsOnly))
	m.Handle("DELETE /api/profiles/{id}", s.authed(s.handleDeleteProfile, settingsOnly))

	m.Handle("GET /api/users", s.authed(s.handleListUsers, settingsOnly))
	m.Handle("POST /api/users", s.authed(s.handleCreateUser, settingsOnly))
	m.Handle("PATCH /api/users/{id}", s.authed(s.handleUpdateUser, settingsOnly))
	m.Handle("DELETE /api/users/{id}", s.authed(s.handleDeleteUser, settingsOnly))

	m.Handle("GET /api/settings", s.authed(s.handleGetSettings, settingsOnly))
	m.Handle("PUT /api/settings", s.authed(s.handlePutSettings, settingsOnly))
	m.Handle("POST /api/settings/webhook-test", s.authed(s.handleWebhookTest, settingsOnly))
	m.Handle("POST /api/sessions/revoke", s.authed(s.handleRevokeSessions, settingsOnly))

	m.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, http.StatusNotFound, "rota não encontrada")
	})
	if s.Static != nil {
		m.Handle("/", s.Static)
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	res := map[string]string{"db": "ok", "podman": "ok"}
	code := http.StatusOK
	if err := s.Store.Ping(ctx); err != nil {
		res["db"], code = err.Error(), http.StatusServiceUnavailable
	}
	if err := s.Podman.Ping(ctx); err != nil {
		res["podman"], code = err.Error(), http.StatusServiceUnavailable
	}
	writeJSON(w, code, res)
}

// ---------------------------------------------------------------- middleware

type ctxKey int

const (
	sessionKey ctxKey = iota
)

type authOpt int

const (
	settingsOnly authOpt = iota + 1 // exige a permissão "configurações globais"
	allowPending                    // permite acesso com troca de senha pendente
	adminOnly                       // exige superadministrador
)

type reqCtx struct {
	User   *store.User
	Access *store.Access
}

type userHandler func(w http.ResponseWriter, r *http.Request, rc *reqCtx)

func (s *Server) authed(h userHandler, opts ...authOpt) http.Handler {
	var settings, pending, admin bool
	for _, o := range opts {
		settings = settings || o == settingsOnly
		pending = pending || o == allowPending
		admin = admin || o == adminOnly
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !sameOrigin(r) {
			writeErr(w, http.StatusForbidden, "requisição de outra origem bloqueada")
			return
		}
		c, _ := r.Cookie(auth.CookieName)
		token := ""
		if c != nil {
			token = c.Value
		}
		u, sessHash, err := s.Auth.Resolve(r.Context(), token)
		if errors.Is(err, auth.ErrNoSession) {
			s.clearCookie(w)
			writeErr(w, http.StatusUnauthorized, "não autenticado")
			return
		}
		if err != nil {
			s.internal(w, r, err)
			return
		}
		if u.MustChangePassword && !pending {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"error": "troca de senha obrigatória", "code": "password_change_required"})
			return
		}
		acc, err := s.Store.AccessFor(r.Context(), u)
		if err != nil {
			s.internal(w, r, err)
			return
		}
		if admin && !acc.Admin {
			writeErr(w, http.StatusForbidden, "Só superadministradores podem gerenciar a configuração dos túneis.")
			return
		}
		if settings && !acc.Settings() {
			writeErr(w, http.StatusForbidden, "requer a permissão de configurações globais")
			return
		}
		ctx := context.WithValue(r.Context(), sessionKey, sessHash)
		h(w, r.WithContext(ctx), &reqCtx{User: u, Access: acc})
	})
}

// sameOrigin barra CSRF em métodos que alteram estado. O cookie já é
// SameSite=Strict; isto cobre navegadores/cenários em que ele não basta.
func sameOrigin(r *http.Request) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.Host != r.Host {
			return false
		}
	}
	return true
}

func (s *Server) setCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name: auth.CookieName, Value: token, Path: "/",
		HttpOnly: true, Secure: s.CookieSecure, SameSite: http.SameSiteStrictMode,
		MaxAge: int((7 * 24 * time.Hour).Seconds()),
	})
}

func (s *Server) clearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name: auth.CookieName, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: s.CookieSecure, SameSite: http.SameSiteStrictMode,
	})
}

// ---------------------------------------------------------------- auditoria

// audit registra uma ação de usuário como evento (tela Logs & Auditoria).
func (s *Server) audit(r *http.Request, u *store.User, sev, action string, v *store.VPN, message, detail string) {
	e := store.Event{Severity: sev, Kind: store.KindAudit, Action: action, Source: "painel",
		Message: message, Detail: detail, IP: clientIP(r)}
	if u != nil {
		e.Actor = u.Username
	}
	if v != nil {
		id := v.ID
		e.VPNID, e.Source = &id, v.ContainerName
	}
	if _, err := s.Store.AddEvent(context.WithoutCancel(r.Context()), e); err != nil {
		s.Log.Error("falha ao gravar auditoria", "err", err, "action", action)
	}
}

// ---------------------------------------------------------------- helpers

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func (s *Server) internal(w http.ResponseWriter, r *http.Request, err error) {
	s.Log.Error("erro interno", "method", r.Method, "path", r.URL.Path, "err", err)
	writeErr(w, http.StatusInternalServerError, "erro interno")
}

func decodeJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "Content-Type deve ser application/json")
		return false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, "JSON inválido: "+err.Error())
		return false
	}
	if dec.More() {
		writeErr(w, http.StatusBadRequest, "JSON inválido: conteúdo extra")
		return false
	}
	_, _ = io.Copy(io.Discard, r.Body)
	return true
}

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeErr(w, http.StatusBadRequest, "id inválido")
		return 0, false
	}
	return id, true
}
