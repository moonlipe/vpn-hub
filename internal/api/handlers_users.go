package api

import (
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/moonlipe/vpn-hub/internal/auth"
	"github.com/moonlipe/vpn-hub/internal/store"
)

var usernameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._@-]{1,63}$`)

type userView struct {
	store.User
	ProfileIDs []int64 `json:"profile_ids"`
}

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request, _ *reqCtx) {
	users, err := s.Store.ListUsers(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	profiles, err := s.Store.ListProfiles(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	member := map[int64][]int64{}
	for _, p := range profiles {
		for _, m := range p.MemberIDs {
			member[m] = append(member[m], p.ID)
		}
	}
	out := make([]userView, 0, len(users))
	for _, u := range users {
		ids := member[u.ID]
		if ids == nil {
			ids = []int64{}
		}
		out = append(out, userView{User: u, ProfileIDs: ids})
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": out})
}

func (s *Server) validProfiles(r *http.Request, ids []int64) (string, error) {
	profiles, err := s.Store.ListProfiles(r.Context())
	if err != nil {
		return "", err
	}
	known := map[int64]bool{}
	for _, p := range profiles {
		known[p.ID] = true
	}
	for _, id := range ids {
		if !known[id] {
			return fmt.Sprintf("Perfil inexistente: %d.", id), nil
		}
	}
	return "", nil
}

func (s *Server) handleCreateUser(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	var in struct {
		Username    string  `json:"username"`
		DisplayName string  `json:"display_name"`
		Email       string  `json:"email"`
		Password    string  `json:"password"`
		IsAdmin     bool    `json:"is_admin"`
		ProfileIDs  []int64 `json:"profile_ids"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	in.Username = strings.TrimSpace(in.Username)
	if !usernameRe.MatchString(in.Username) {
		writeErr(w, http.StatusBadRequest, "Login inválido (2–64 caracteres: letras, números, . _ @ -).")
		return
	}
	if in.IsAdmin && !rc.Access.Admin {
		writeErr(w, http.StatusForbidden, "Só superadministradores podem criar superadministradores.")
		return
	}
	name, email, msg := validNameEmail(in.DisplayName, in.Email)
	if msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	if msg, err := s.validProfiles(r, in.ProfileIDs); err != nil {
		s.internal(w, r, err)
		return
	} else if msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	hash, err := auth.HashPassword(in.Password)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	// Senha definida por terceiros é provisória: troca obrigatória no primeiro login.
	u, err := s.Store.CreateUser(r.Context(), store.NewUser{Username: in.Username, DisplayName: name, Email: email,
		PasswordHash: hash, IsAdmin: in.IsAdmin, MustChange: true})
	if err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	if len(in.ProfileIDs) > 0 {
		if err := s.Store.SetUserProfiles(r.Context(), u.ID, in.ProfileIDs); err != nil {
			s.internal(w, r, err)
			return
		}
	}
	s.audit(r, rc.User, store.SevInfo, "user.create", nil, "Usuário criado", fmt.Sprintf("%s (superadmin=%t)", u.Username, u.IsAdmin))
	writeJSON(w, http.StatusCreated, u)
}

func (s *Server) loadUser(w http.ResponseWriter, r *http.Request, rc *reqCtx) (*store.User, bool) {
	id, ok := pathID(w, r)
	if !ok {
		return nil, false
	}
	u, err := s.Store.UserByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "Usuário não encontrado.")
		return nil, false
	}
	if err != nil {
		s.internal(w, r, err)
		return nil, false
	}
	// Quem não é superadmin não mexe em superadmins.
	if u.IsAdmin && !rc.Access.Admin {
		writeErr(w, http.StatusForbidden, "Só superadministradores podem alterar superadministradores.")
		return nil, false
	}
	return u, true
}

func (s *Server) handleUpdateUser(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	u, ok := s.loadUser(w, r, rc)
	if !ok {
		return
	}
	var in struct {
		DisplayName *string  `json:"display_name"`
		Email       *string  `json:"email"`
		IsAdmin     *bool    `json:"is_admin"`
		Disabled    *bool    `json:"disabled"`
		Password    *string  `json:"password"` // redefinição (provisória)
		ProfileIDs  *[]int64 `json:"profile_ids"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	isAdmin, disabled := u.IsAdmin, u.Disabled
	if in.IsAdmin != nil {
		if *in.IsAdmin != u.IsAdmin && !rc.Access.Admin {
			writeErr(w, http.StatusForbidden, "Só superadministradores podem conceder esse papel.")
			return
		}
		isAdmin = *in.IsAdmin
	}
	if in.Disabled != nil {
		disabled = *in.Disabled
	}
	self := u.ID == rc.User.ID
	if self && (disabled || (u.IsAdmin && !isAdmin)) {
		writeErr(w, http.StatusBadRequest, "Você não pode se desativar nem remover seu próprio papel de superadministrador.")
		return
	}
	if u.IsAdmin && !u.Disabled && (!isAdmin || disabled) {
		if n, err := s.Store.CountActiveAdmins(r.Context()); err != nil {
			s.internal(w, r, err)
			return
		} else if n <= 1 {
			writeErr(w, http.StatusBadRequest, "Não é possível remover o último superadministrador ativo.")
			return
		}
	}

	var changes []string
	if in.DisplayName != nil || in.Email != nil {
		dn, em := u.DisplayName, u.Email
		if in.DisplayName != nil {
			dn = *in.DisplayName
		}
		if in.Email != nil {
			em = *in.Email
		}
		name, email, msg := validNameEmail(dn, em)
		if msg != "" {
			writeErr(w, http.StatusBadRequest, msg)
			return
		}
		if name != u.DisplayName || email != u.Email {
			if err := s.Store.UpdateUserProfile(r.Context(), u.ID, name, email); err != nil {
				s.internal(w, r, err)
				return
			}
			changes = append(changes, "dados cadastrais")
		}
	}
	if isAdmin != u.IsAdmin || disabled != u.Disabled {
		if err := s.Store.SetUserFlags(r.Context(), u.ID, isAdmin, disabled); err != nil {
			s.internal(w, r, err)
			return
		}
		changes = append(changes, fmt.Sprintf("superadmin=%t ativo=%t", isAdmin, !disabled))
	}
	if in.ProfileIDs != nil {
		if msg, err := s.validProfiles(r, *in.ProfileIDs); err != nil {
			s.internal(w, r, err)
			return
		} else if msg != "" {
			writeErr(w, http.StatusBadRequest, msg)
			return
		}
		if err := s.Store.SetUserProfiles(r.Context(), u.ID, *in.ProfileIDs); err != nil {
			s.internal(w, r, err)
			return
		}
		changes = append(changes, "perfis")
	}
	if in.Password != nil {
		hash, err := auth.HashPassword(*in.Password)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := s.Store.SetPassword(r.Context(), u.ID, hash, !self); err != nil {
			s.internal(w, r, err)
			return
		}
		changes = append(changes, "senha redefinida")
	}
	// Desativação, rebaixamento ou nova senha derrubam as sessões do usuário.
	if (disabled && !u.Disabled) || (u.IsAdmin && !isAdmin) || in.Password != nil {
		keep := ""
		if self {
			keep, _ = r.Context().Value(sessionKey).(string)
		}
		if err := s.Store.DeleteUserSessions(r.Context(), u.ID, keep); err != nil {
			s.internal(w, r, err)
			return
		}
	}
	if len(changes) > 0 {
		s.audit(r, rc.User, store.SevInfo, "user.update", nil, "Usuário alterado", u.Username+": "+strings.Join(changes, "; "))
	}
	updated, err := s.Store.UserByID(r.Context(), u.ID)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteUser(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	u, ok := s.loadUser(w, r, rc)
	if !ok {
		return
	}
	if u.ID == rc.User.ID {
		writeErr(w, http.StatusBadRequest, "Você não pode excluir a si mesmo.")
		return
	}
	if u.IsAdmin && !u.Disabled {
		if n, err := s.Store.CountActiveAdmins(r.Context()); err != nil {
			s.internal(w, r, err)
			return
		} else if n <= 1 {
			writeErr(w, http.StatusBadRequest, "Não é possível excluir o último superadministrador ativo.")
			return
		}
	}
	if err := s.Store.DeleteUser(r.Context(), u.ID); err != nil {
		s.internal(w, r, err)
		return
	}
	s.audit(r, rc.User, store.SevWarning, "user.delete", nil, "Usuário excluído", u.Username)
	w.WriteHeader(http.StatusNoContent)
}
