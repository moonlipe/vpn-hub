// Package config lê a configuração do painel a partir de variáveis de ambiente.
package config

import (
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	// Addr é o endereço de escuta (PANEL_LISTEN_HOST:PANEL_PORT).
	Addr string
	// DataDir guarda o banco SQLite.
	DataDir string
	// PodmanSocket é o socket da API libpod (montado no container).
	PodmanSocket string
	// CookieSecure marca o cookie de sessão como Secure (só HTTPS).
	CookieSecure bool
	// SessionTTL é o tempo de inatividade até a sessão expirar.
	SessionTTL time.Duration
	// AdminUser/AdminPassword criam o primeiro admin se o banco estiver vazio.
	AdminUser     string
	AdminPassword string
	// ImageMatch identifica containers de VPN pela imagem (além da label vpnhub.type).
	ImageMatch string
	// SyncInterval é o intervalo de descoberta de containers.
	SyncInterval time.Duration
	// MetricsInterval é o intervalo de coleta de métricas dos túneis.
	MetricsInterval time.Duration
	// VPNImage é a imagem usada nos túneis criados pelo painel.
	VPNImage string
	// ForwardBindIP é o IP do host onde os port-forwards dos túneis são publicados ("" = todos).
	ForwardBindIP string
}

func Load() (*Config, error) {
	port := strings.TrimSpace(os.Getenv("PANEL_PORT"))
	if port == "" {
		return nil, fmt.Errorf("PANEL_PORT não definida")
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return nil, fmt.Errorf("PANEL_PORT inválida: %q", port)
	}

	cfg := &Config{
		Addr:          net.JoinHostPort(env("PANEL_LISTEN_HOST", ""), port),
		DataDir:       env("PANEL_DATA_DIR", "/data"),
		PodmanSocket:  env("PODMAN_SOCKET", "/run/podman/podman.sock"),
		AdminUser:     env("PANEL_ADMIN_USER", "admin"),
		AdminPassword: os.Getenv("PANEL_ADMIN_PASSWORD"),
		ImageMatch:    env("PANEL_IMAGE_MATCH", "vpn-hub"),
	}

	var err error
	if cfg.CookieSecure, err = boolEnv("PANEL_COOKIE_SECURE", false); err != nil {
		return nil, err
	}
	if cfg.SessionTTL, err = durationEnv("PANEL_SESSION_TTL", 12*time.Hour); err != nil {
		return nil, err
	}
	if cfg.SyncInterval, err = durationEnv("PANEL_SYNC_INTERVAL", 15*time.Second); err != nil {
		return nil, err
	}
	if cfg.MetricsInterval, err = durationEnv("PANEL_METRICS_INTERVAL", 15*time.Second); err != nil {
		return nil, err
	}
	cfg.VPNImage = env("PANEL_VPN_IMAGE", "ghcr.io/moonlipe/vpn-hub:latest")
	cfg.ForwardBindIP = env("PANEL_FORWARD_BIND_IP", "")
	if cfg.ForwardBindIP != "" && net.ParseIP(cfg.ForwardBindIP) == nil {
		return nil, fmt.Errorf("PANEL_FORWARD_BIND_IP inválido: %q", cfg.ForwardBindIP)
	}
	return cfg, nil
}

func env(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func boolEnv(key string, def bool) (bool, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def, nil
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("%s inválida: %q", key, v)
	}
	return b, nil
}

func durationEnv(key string, def time.Duration) (time.Duration, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("%s inválida: %q (ex.: 12h, 30s)", key, v)
	}
	return d, nil
}
