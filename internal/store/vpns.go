package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type VPN struct {
	ID            int64     `json:"id"`
	ContainerName string    `json:"container_name"`
	Type          string    `json:"type"`
	DisplayName   string    `json:"display_name"`
	LatencyTarget string    `json:"latency_target"`
	Missing       bool      `json:"missing"`
	Managed       bool      `json:"managed"` // criado/gerenciado pelo painel
	Spec          string    `json:"-"`       // JSON da tunnels.Spec (sem segredos)
	CreatedAt     time.Time `json:"created_at"`
}

const vpnCols = `id, container_name, type, display_name, latency_target, missing, managed, spec, created_at`

func scanVPN(row interface{ Scan(...any) error }) (*VPN, error) {
	var v VPN
	var created int64
	err := row.Scan(&v.ID, &v.ContainerName, &v.Type, &v.DisplayName, &v.LatencyTarget, &v.Missing, &v.Managed, &v.Spec, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	v.CreatedAt = time.Unix(created, 0)
	return &v, nil
}

func (s *Store) ListVPNs(ctx context.Context) ([]VPN, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+vpnCols+` FROM vpns ORDER BY display_name COLLATE NOCASE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VPN{}
	for rows.Next() {
		v, err := scanVPN(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *v)
	}
	return out, rows.Err()
}

func (s *Store) VPNByID(ctx context.Context, id int64) (*VPN, error) {
	return scanVPN(s.db.QueryRowContext(ctx, `SELECT `+vpnCols+` FROM vpns WHERE id = ?`, id))
}

func (s *Store) CreateVPN(ctx context.Context, containerName, typ string) error {
	t := now()
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO vpns (container_name, type, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(container_name) DO NOTHING`, containerName, typ, containerName, t, t)
	return err
}

func (s *Store) SetVPNMissing(ctx context.Context, id int64, missing bool) error {
	_, err := s.db.ExecContext(ctx, `UPDATE vpns SET missing = ?, updated_at = ? WHERE id = ?`, b2i(missing), now(), id)
	return err
}

func (s *Store) UpdateVPNParams(ctx context.Context, id int64, displayName, latencyTarget string) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE vpns SET display_name = ?, latency_target = ?, updated_at = ? WHERE id = ?`,
		displayName, latencyTarget, now(), id)
	return err
}

func (s *Store) DeleteVPN(ctx context.Context, id int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM vpns WHERE id = ?`, id)
	return err
}

// VPNByName busca pelo nome do container.
func (s *Store) VPNByName(ctx context.Context, name string) (*VPN, error) {
	return scanVPN(s.db.QueryRowContext(ctx, `SELECT `+vpnCols+` FROM vpns WHERE container_name = ?`, name))
}

// SaveManagedVPN cria ou atualiza o registro de um túnel gerenciado pelo painel.
func (s *Store) SaveManagedVPN(ctx context.Context, containerName, typ, displayName, latencyTarget, spec string) (int64, error) {
	t := now()
	var id int64
	err := s.db.QueryRowContext(ctx,
		`INSERT INTO vpns (container_name, type, display_name, latency_target, managed, spec, created_at, updated_at)
		 VALUES (?, ?, ?, ?, 1, ?, ?, ?)
		 ON CONFLICT(container_name) DO UPDATE SET type = excluded.type, display_name = excluded.display_name,
		   latency_target = excluded.latency_target, managed = 1, spec = excluded.spec, updated_at = excluded.updated_at
		 RETURNING id`, containerName, typ, displayName, latencyTarget, spec, t, t).Scan(&id)
	return id, err
}
