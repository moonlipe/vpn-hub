package api

import (
	"net/http"
	"strconv"
	"time"

	"github.com/moonlipe/vpn-hub/internal/store"
)

// visibleVPNIDs lista as VPNs que o usuário enxerga.
func (s *Server) visibleVPNIDs(r *http.Request, rc *reqCtx) ([]int64, error) {
	vpns, err := s.Store.ListVPNs(r.Context())
	if err != nil {
		return nil, err
	}
	ids := []int64{}
	for _, v := range vpns {
		if rc.Access.CanView(v.ID) {
			ids = append(ids, v.ID)
		}
	}
	return ids, nil
}

func startOfDay(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, t.Location())
}

// handleEvents lista eventos (Logs & Auditoria). Quem tem "configurações
// globais" vê também eventos sem túnel (logins, perfis, usuários).
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	ids, err := s.visibleVPNIDs(r, rc)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	scope := store.EventScope{All: rc.Access.Settings(), VPNIDs: ids}
	q := r.URL.Query()
	f := store.EventFilter{Scope: scope, Engine: q.Get("engine"), Query: q.Get("q")}
	switch sev := q.Get("severity"); sev {
	case "", store.SevInfo, store.SevWarning, store.SevCritical:
		f.Severity = sev
	default:
		writeErr(w, http.StatusBadRequest, "Severidade inválida.")
		return
	}
	if v, err := strconv.ParseInt(q.Get("vpn"), 10, 64); err == nil {
		f.VPNID = v
	}
	if b, err := strconv.ParseInt(q.Get("before"), 10, 64); err == nil {
		f.Before = b
	}
	if l, err := strconv.Atoi(q.Get("limit")); err == nil {
		f.Limit = l
	}
	if h, err := strconv.Atoi(q.Get("hours")); err == nil && h > 0 {
		f.Since = time.Now().Add(-time.Duration(h) * time.Hour)
	}
	events, err := s.Store.ListEvents(r.Context(), f)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	counts, err := s.Store.CountBySeverity(r.Context(), f)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	stats, err := s.Store.EventStats(r.Context(), scope, startOfDay(time.Now()))
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": events, "counts": counts, "stats": stats})
}

// handleDashboard devolve a série de tráfego consolidado e o resumo das últimas 24h.
func (s *Server) handleDashboard(w http.ResponseWriter, r *http.Request, rc *reqCtx) {
	ids, err := s.visibleVPNIDs(r, rc)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	now := time.Now()
	var since time.Time
	var bucket time.Duration
	switch rng := r.URL.Query().Get("range"); rng {
	case "", "24h":
		since, bucket = now.Add(-24*time.Hour), 10*time.Minute
	case "7d":
		since, bucket = now.Add(-7*24*time.Hour), time.Hour
	case "30d":
		since, bucket = now.Add(-30*24*time.Hour), 6*time.Hour
	default:
		writeErr(w, http.StatusBadRequest, "Período inválido.")
		return
	}
	series, err := s.Store.Traffic(r.Context(), ids, since, bucket)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	today, err := s.Store.Summary(r.Context(), ids, startOfDay(now))
	if err != nil {
		s.internal(w, r, err)
		return
	}
	last24, err := s.Store.Summary(r.Context(), ids, now.Add(-24*time.Hour))
	if err != nil {
		s.internal(w, r, err)
		return
	}
	set, err := s.Store.GetSettings(r.Context())
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"series":         series,
		"bucket_seconds": int(bucket.Seconds()),
		"since":          since,
		"today":          today,
		"last24h":        last24,
		"sla_latency_ms": set.SLALatencyMs,
	})
}
