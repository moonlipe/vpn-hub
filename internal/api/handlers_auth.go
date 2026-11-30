package api

import (
	"errors"
	"net/http"
	"net/mail"
	"strings"
	"unicode/utf8"

	"github.com/moonlipe/vpn-hub/internal/auth"
	"github.com/moonlipe/vpn-hub/internal/store"
)

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeErr(w, http.StatusForbidden, "requisição de outra origem bloqueada")
		return
	}
	var in struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	in.Username = strings.TrimSpace(in.Username)
	ip := clientIP(r)
	keys := []string{"ip:" + ip, "user:" + strings.ToLower(in.Username)}
	if s.Limiter.Blocked(keys...) {
		writeErr(w, http.StatusTooManyRequests, "Muitas tentativas. Aguarde alguns minutos.")
		return
	}
	u, token, err := s.Auth.Login(r.Context(), in.Username, in.Password, ip, r.UserAgent())
	if errors.Is(err, auth.ErrInvalidCredentials) {
		s.Limiter.Fail(keys...)
		s.audit(r, &store.User{Username: in.Username}, store.SevWarning, "login.failed", nil, "Falha de login", "")
		writeErr(w, http.StatusUnauthorized, "Usuário ou senha inválidos.")
		return
	}
	if err != nil {
		s.internal(w, r, err)
		return
	}
	s.Limiter.Reset(keys[1])
	s.setCookie(w, token)
	s.audit(r, u, store.SevInfo, "login", nil, "Login no painel", "")
	writeJSON(w, http.StatusOK, map[string]any{"user": u})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		writeErr(w, http.StatusForbidden, "requisição de outra origem bloqueada")
		return
	}
	if c, err := r.Cookie(auth.CookieName); err == nil && c.Value != "" {
		if u, _, err := s.Auth.Resolve(r.Context(), c.Value); err == nil {
			s.audit(r, u, store.SevInfo, "logout", nil, "Logout do painel", "")
		}
		_ = s.Auth.Logout(r.Context(), c.Value)
	}
	s.clearCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

type accessView struct {
	Admin    bool `json:"admin"`
	Settings bool `json:"settings"`
	Power    bool `json:"power"` // em alguma VPN
	Edit     bool `json:"edit"`
	Reveal   bool `json:"reveal"`
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	set, err := s.Store.GetSettings(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	profiles, err := s.Store.ListProfiles(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	names := []string{}
	for _, p := range profiles {
		for _, m := range p.MemberIDs {
			if m == rc.User.ID {
				names = append(names, p.Name)
			}
		}
	}
	a := rc.Access
	writeJSON(w, http.StatusOK, map[string]any{
		"user": rc.User,
		"access": accessView{Admin: a.Admin, Settings: a.Settings(),
			Power: a.Global.Power, Edit: a.Global.Edit, Reveal: a.Global.Reveal},
		"profiles": names,
		"org":      map[string]string{"name": set.OrgName, "subtitle": set.OrgSubtitle},
	})
}

func validNameEmail(displayName, email string) (string, string, string) {
	displayName, email = strings.TrimSpace(displayName), strings.TrimSpace(email)
	if utf8.RuneCountInString(displayName) > 80 {
		return "", "", "O nome pode ter no máximo 80 caracteres."
	}
	if email != "" {
		if a, err := mail.ParseAddress(email); err != nil || a.Address != email || len(email) > 254 {
			return "", "", "E-mail inválido."
		}
	}
	return displayName, email, ""
}

func (s *Server) handleUpdateMe(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	var in struct {
		DisplayName string `json:"display_name"`
		Email       string `json:"email"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	name, email, msg := validNameEmail(in.DisplayName, in.Email)
	if msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	if err := s.Store.UpdateUserProfile(r.Context(), rc.User.ID, name, email); err != nil {
		s.internal(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	u := rc.User
	var in struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	ipKey := "pw:" + clientIP(r)
	if s.Limiter.Blocked(ipKey) {
		writeErr(w, http.StatusTooManyRequests, "Muitas tentativas. Aguarde alguns minutos.")
		return
	}
	if !auth.CheckPassword(u.PasswordHash, in.Current) {
		s.Limiter.Fail(ipKey)
		writeErr(w, http.StatusBadRequest, "Senha atual incorreta.")
		return
	}
	if in.Current == in.New {
		writeErr(w, http.StatusBadRequest, "A nova senha deve ser diferente da atual.")
		return
	}
	hash, err := auth.HashPassword(in.New)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.Store.SetPassword(r.Context(), u.ID, hash, false); err != nil {
		s.internal(w, r, err)
		return
	}
	// Derruba as outras sessões do usuário; mantém a atual.
	sess, _ := r.Context().Value(sessionKey).(string)
	if err := s.Store.DeleteUserSessions(r.Context(), u.ID, sess); err != nil {
		s.internal(w, r, err)
		return
	}
	s.audit(r, u, store.SevInfo, "password.change", nil, "Senha alterada", "")
	w.WriteHeader(http.StatusNoContent)
}
