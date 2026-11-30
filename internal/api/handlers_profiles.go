package api

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/moonlipe/vpn-hub/internal/store"
)

type vpnRef struct {
	ID            int64  `json:"id"`
	DisplayName   string `json:"display_name"`
	ContainerName string `json:"container_name"`
	Type          string `json:"type"`
}

type userRef struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
	IsAdmin     bool   `json:"is_admin"`
	Disabled    bool   `json:"disabled"`
}

// handleListProfiles devolve perfis + catálogo de VPNs e usuários para o editor.
func (s *Server) handleListProfiles(w http.ResponseWriter, r *http.Request, _ *reqCtx) {
	profiles, err := s.Store.ListProfiles(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	vpns, err := s.Store.ListVPNs(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	users, err := s.Store.ListUsers(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	vr := make([]vpnRef, 0, len(vpns))
	for _, v := range vpns {
		vr = append(vr, vpnRef{v.ID, v.DisplayName, v.ContainerName, v.Type})
	}
	ur := make([]userRef, 0, len(users))
	for _, u := range users {
		ur = append(ur, userRef{u.ID, u.Username, u.DisplayName, u.Email, u.IsAdmin, u.Disabled})
	}
	writeJSON(w, http.StatusOK, map[string]any{"profiles": profiles, "vpns": vr, "users": ur})
}

func validProfileText(name, desc string) (string, string, string) {
	name, desc = strings.TrimSpace(name), strings.TrimSpace(desc)
	if name == "" || utf8.RuneCountInString(name) > 60 {
		return "", "", "O nome do perfil deve ter entre 1 e 60 caracteres."
	}
	if utf8.RuneCountInString(desc) > 200 {
		return "", "", "A descrição pode ter no máximo 200 caracteres."
	}
	return name, desc, ""
}

func (s *Server) handleCreateProfile(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	var in struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	name, desc, msg := validProfileText(in.Name, in.Description)
	if msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	id, err := s.Store.SaveProfile(r.Context(), &store.Profile{Name: name, Description: desc})
	if err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	s.audit(r, rc.User, store.SevInfo, "profile.create", nil, "Perfil de acesso criado", name)
	p, err := s.Store.ProfileByID(r.Context(), id)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

func (s *Server) handleUpdateProfile(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	cur, err := s.Store.ProfileByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "Perfil não encontrado.")
		return
	}
	if err != nil {
		s.internal(w, r, err)
		return
	}
	var in struct {
		Name        string      `json:"name"`
		Description string      `json:"description"`
		Perms       store.Perms `json:"perms"`
		AllVPNs     bool        `json:"all_vpns"`
		VPNIDs      []int64     `json:"vpn_ids"`
		MemberIDs   []int64     `json:"member_ids"`
	}
	if !decodeJSON(w, r, &in) {
		return
	}
	name, desc, msg := validProfileText(in.Name, in.Description)
	if msg != "" {
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	// Quem não é superadmin não concede "configurações globais" a perfis em
	// que não esteja e não pode tirar de si mesmo o acesso a esta tela.
	if !rc.Access.Admin && in.Perms.Settings != cur.Perms.Settings {
		writeErr(w, http.StatusForbidden, "Só superadministradores alteram a permissão de configurações globais.")
		return
	}
	vpns, err := s.Store.ListVPNs(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	knownV := map[int64]bool{}
	for _, v := range vpns {
		knownV[v.ID] = true
	}
	for _, v := range in.VPNIDs {
		if !knownV[v] {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("Túnel inexistente: %d.", v))
			return
		}
	}
	for _, m := range in.MemberIDs {
		if _, err := s.Store.UserByID(r.Context(), m); err != nil {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("Usuário inexistente: %d.", m))
			return
		}
	}
	p := &store.Profile{ID: id, Name: name, Description: desc, Perms: in.Perms, AllVPNs: in.AllVPNs,
		VPNIDs: in.VPNIDs, MemberIDs: in.MemberIDs}
	if _, err := s.Store.SaveProfile(r.Context(), p); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	scope := fmt.Sprintf("%d túneis", len(in.VPNIDs))
	if in.AllVPNs {
		scope = "todos os túneis"
	}
	s.audit(r, rc.User, store.SevInfo, "profile.update", nil, "Perfil de acesso alterado",
		fmt.Sprintf("%s: ligar/desligar=%t editar=%t revelar=%t configurações=%t; %s; %d membros",
			name, in.Perms.Power, in.Perms.Edit, in.Perms.Reveal, in.Perms.Settings, scope, len(in.MemberIDs)))
	updated, err := s.Store.ProfileByID(r.Context(), id)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteProfile(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	p, err := s.Store.ProfileByID(r.Context(), id)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "Perfil não encontrado.")
		return
	}
	if err != nil {
		s.internal(w, r, err)
		return
	}
	if p.Perms.Settings && !rc.Access.Admin {
		writeErr(w, http.StatusForbidden, "Só superadministradores excluem perfis com configurações globais.")
		return
	}
	if err := s.Store.DeleteProfile(r.Context(), id); err != nil {
		s.internal(w, r, err)
		return
	}
	s.audit(r, rc.User, store.SevWarning, "profile.delete", nil, "Perfil de acesso excluído", p.Name)
	w.WriteHeader(http.StatusNoContent)
}
