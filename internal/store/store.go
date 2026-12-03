// Package store persiste usuários, sessões, VPNs, permissões e auditoria em SQLite.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

var ErrNotFound = errors.New("não encontrado")

type Store struct {
	db *sql.DB
}

func Open(dataDir string) (*Store, error) {
	path := filepath.Join(dataDir, "panel.db")
	dsn := "file:" + path + "?_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// Uma conexão: evita SQLITE_BUSY entre escritas concorrentes. O volume de
	// operações do painel é baixo.
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.migrate(context.Background()); err != nil {
		db.Close()
		return nil, fmt.Errorf("migração: %w", err)
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) Ping(ctx context.Context) error { return s.db.PingContext(ctx) }

var migrations = []string{
	`CREATE TABLE users (
		id                   INTEGER PRIMARY KEY,
		username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
		password_hash        TEXT NOT NULL,
		is_admin             INTEGER NOT NULL DEFAULT 0,
		disabled             INTEGER NOT NULL DEFAULT 0,
		must_change_password INTEGER NOT NULL DEFAULT 0,
		created_at           INTEGER NOT NULL,
		updated_at           INTEGER NOT NULL
	);
	CREATE TABLE sessions (
		token_hash   TEXT PRIMARY KEY,
		user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_at   INTEGER NOT NULL,
		last_seen_at INTEGER NOT NULL,
		expires_at   INTEGER NOT NULL,
		ip           TEXT NOT NULL DEFAULT '',
		user_agent   TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX sessions_user ON sessions(user_id);
	CREATE TABLE vpns (
		id             INTEGER PRIMARY KEY,
		container_name TEXT NOT NULL UNIQUE,
		type           TEXT NOT NULL,
		display_name   TEXT NOT NULL,
		missing        INTEGER NOT NULL DEFAULT 0,
		created_at     INTEGER NOT NULL,
		updated_at     INTEGER NOT NULL
	);
	CREATE TABLE grants (
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		vpn_id  INTEGER NOT NULL REFERENCES vpns(id) ON DELETE CASCADE,
		level   INTEGER NOT NULL CHECK (level BETWEEN 1 AND 3),
		PRIMARY KEY (user_id, vpn_id)
	);
	CREATE TABLE audit (
		id       INTEGER PRIMARY KEY,
		ts       INTEGER NOT NULL,
		user_id  INTEGER,
		username TEXT NOT NULL DEFAULT '',
		action   TEXT NOT NULL,
		target   TEXT NOT NULL DEFAULT '',
		detail   TEXT NOT NULL DEFAULT '',
		ip       TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX audit_ts ON audit(ts);`,

	// 2: perfis de acesso (substituem grants), eventos, configurações e métricas.
	`ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
	ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT '';
	ALTER TABLE vpns ADD COLUMN latency_target TEXT NOT NULL DEFAULT '';

	CREATE TABLE profiles (
		id            INTEGER PRIMARY KEY,
		name          TEXT NOT NULL UNIQUE COLLATE NOCASE,
		description   TEXT NOT NULL DEFAULT '',
		perm_power    INTEGER NOT NULL DEFAULT 0,
		perm_edit     INTEGER NOT NULL DEFAULT 0,
		perm_reveal   INTEGER NOT NULL DEFAULT 0,
		perm_settings INTEGER NOT NULL DEFAULT 0,
		all_vpns      INTEGER NOT NULL DEFAULT 0,
		created_at    INTEGER NOT NULL,
		updated_at    INTEGER NOT NULL
	);
	CREATE TABLE profile_vpns (
		profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
		vpn_id     INTEGER NOT NULL REFERENCES vpns(id) ON DELETE CASCADE,
		PRIMARY KEY (profile_id, vpn_id)
	);
	CREATE TABLE profile_members (
		profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
		user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		PRIMARY KEY (profile_id, user_id)
	);
	CREATE INDEX profile_members_user ON profile_members(user_id);
	DROP TABLE grants;

	CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

	CREATE TABLE events (
		id       INTEGER PRIMARY KEY,
		ts       INTEGER NOT NULL,
		severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
		kind     TEXT NOT NULL CHECK (kind IN ('system', 'podman', 'audit')),
		action   TEXT NOT NULL DEFAULT '',
		vpn_id   INTEGER REFERENCES vpns(id) ON DELETE SET NULL,
		source   TEXT NOT NULL DEFAULT '',
		actor    TEXT NOT NULL DEFAULT '',
		message  TEXT NOT NULL,
		detail   TEXT NOT NULL DEFAULT '',
		ip       TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX events_ts ON events(ts);
	CREATE INDEX events_vpn ON events(vpn_id, ts);
	INSERT INTO events (ts, severity, kind, action, source, actor, message, detail, ip)
		SELECT ts, 'info', 'audit', action, 'painel', username, action, trim(target || ' ' || detail), ip FROM audit;
	DROP TABLE audit;

	CREATE TABLE samples (
		vpn_id   INTEGER NOT NULL REFERENCES vpns(id) ON DELETE CASCADE,
		minute   INTEGER NOT NULL,
		rx_bytes INTEGER NOT NULL DEFAULT 0,
		tx_bytes INTEGER NOT NULL DEFAULT 0,
		up_n     INTEGER NOT NULL DEFAULT 0,
		total_n  INTEGER NOT NULL DEFAULT 0,
		lat_sum  REAL NOT NULL DEFAULT 0,
		lat_n    INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (vpn_id, minute)
	) WITHOUT ROWID;
	CREATE INDEX samples_minute ON samples(minute);`,

	// 3: túneis gerenciados pelo painel (spec sem segredos; segredos ficam em Podman secrets).
	`ALTER TABLE vpns ADD COLUMN managed INTEGER NOT NULL DEFAULT 0;
	ALTER TABLE vpns ADD COLUMN spec TEXT NOT NULL DEFAULT '';`,

	// 4: estado desejado (ligado/desligado) para restaurar após reboot do host.
	// '' = ainda não conhecido; o inventário adota o estado atual do container.
	`ALTER TABLE vpns ADD COLUMN desired_state TEXT NOT NULL DEFAULT '';`,
}

func (s *Store) migrate(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)`); err != nil {
		return err
	}
	var v int
	err := s.db.QueryRowContext(ctx, `SELECT v FROM schema_version`).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO schema_version (v) VALUES (0)`); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	for i := v; i < len(migrations); i++ {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, migrations[i]); err != nil {
			tx.Rollback()
			return fmt.Errorf("migração %d: %w", i+1, err)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE schema_version SET v = ?`, i+1); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

func now() int64 { return time.Now().Unix() }

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}
