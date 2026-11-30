package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// Settings são as configurações globais editáveis na tela "Configurações".
type Settings struct {
	OrgName          string  `json:"org_name"`
	OrgSubtitle      string  `json:"org_subtitle"`
	SLALatencyMs     int     `json:"sla_latency_ms"`   // acima disto o túnel fica "Degradada"
	SLALossPct       float64 `json:"sla_loss_pct"`     // perda de pacotes tolerada
	HandshakeMaxSec  int     `json:"handshake_max_s"`  // WireGuard: sem handshake há mais que isto → degradada
	WebhookURL       string  `json:"webhook_url"`      // notificações (POST JSON)
	NotifyWarnings   bool    `json:"notify_warnings"`  // também notifica degradação (não só queda)
	AutoRestart      bool    `json:"auto_restart"`     // reinicia túneis caídos automaticamente
	AutoRestartAfter int     `json:"auto_restart_min"` // minutos caído antes de reiniciar
}

func DefaultSettings() Settings {
	return Settings{
		OrgName:          "Hub VPN",
		OrgSubtitle:      "Infraestrutura",
		SLALatencyMs:     40,
		SLALossPct:       1,
		HandshakeMaxSec:  180,
		AutoRestartAfter: 10,
	}
}

func (s *Store) GetSettings(ctx context.Context) (Settings, error) {
	st := DefaultSettings()
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = 'global'`).Scan(&raw)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return st, nil
		}
		return st, err
	}
	// campos ausentes no JSON mantêm o padrão
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return DefaultSettings(), nil
	}
	return st, nil
}

func (s *Store) SaveSettings(ctx context.Context, st Settings) error {
	b, err := json.Marshal(st)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO settings (key, value) VALUES ('global', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, string(b))
	return err
}
