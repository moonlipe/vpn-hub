// vpnhub-panel: painel web para administrar os containers de VPN do vpn-hub.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/moonlipe/vpn-hub/internal/api"
	"github.com/moonlipe/vpn-hub/internal/auth"
	"github.com/moonlipe/vpn-hub/internal/bootstate"
	"github.com/moonlipe/vpn-hub/internal/config"
	"github.com/moonlipe/vpn-hub/internal/inventory"
	"github.com/moonlipe/vpn-hub/internal/monitor"
	"github.com/moonlipe/vpn-hub/internal/podman"
	"github.com/moonlipe/vpn-hub/internal/store"
	"github.com/moonlipe/vpn-hub/internal/tunnels"
	"github.com/moonlipe/vpn-hub/web"
)

func main() {
	// `vpnhub-panel healthcheck`: usado pelo HEALTHCHECK da imagem (distroless não tem curl).
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	log := slog.New(slog.NewTextHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("encerrando", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return err
	}
	st, err := store.Open(cfg.DataDir)
	if err != nil {
		return err
	}
	defer st.Close()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if err := bootstrapAdmin(ctx, st, cfg, log); err != nil {
		return err
	}

	pm := podman.New(cfg.PodmanSocket)
	if err := pm.Ping(ctx); err != nil {
		log.Warn("podman inacessível (o painel sobe mesmo assim)", "socket", cfg.PodmanSocket, "err", err)
	}
	inv := inventory.New(pm, st, cfg.ImageMatch, log)
	go inv.Run(ctx, cfg.SyncInterval)
	mon := monitor.New(pm, st, inv, log, cfg.MetricsInterval)
	go mon.Run(ctx)
	go mon.WatchEvents(ctx)
	go (&bootstate.Restorer{PM: pm, St: st, Inv: inv, Mon: mon, Log: log}).Run(ctx)
	tun := tunnels.NewManager(pm, cfg.VPNImage)
	tun.BindIP = cfg.ForwardBindIP

	limiter := auth.NewLimiter(5, 15*time.Minute)
	go housekeeping(ctx, st, limiter, log)

	srv := &http.Server{
		Addr: cfg.Addr,
		Handler: api.New(api.Options{
			Store:        st,
			Podman:       pm,
			Inventory:    inv,
			Monitor:      mon,
			Tunnels:      tun,
			Auth:         auth.NewManager(st, cfg.SessionTTL),
			Limiter:      limiter,
			CookieSecure: cfg.CookieSecure,
			Static:       web.Handler(),
			Log:          log,
		}),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       2 * time.Minute,
		// sem WriteTimeout: os logs são transmitidos por SSE
	}

	errc := make(chan error, 1)
	go func() {
		log.Info("painel escutando", "addr", cfg.Addr)
		errc <- srv.ListenAndServe()
	}()
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return nil
}

// bootstrapAdmin cria o primeiro admin quando o banco não tem usuários. A senha
// vem de PANEL_ADMIN_PASSWORD ou é gerada e mostrada uma única vez no log; em
// ambos os casos precisa ser trocada no primeiro login.
func bootstrapAdmin(ctx context.Context, st *store.Store, cfg *config.Config, log *slog.Logger) error {
	n, err := st.CountUsers(ctx)
	if err != nil || n > 0 {
		return err
	}
	pw, generated := cfg.AdminPassword, false
	if pw == "" {
		pw, generated = auth.RandomPassword(), true
	}
	hash, err := auth.HashPassword(pw)
	if err != nil {
		return errors.New("PANEL_ADMIN_PASSWORD: " + err.Error())
	}
	if _, err := st.CreateUser(ctx, store.NewUser{Username: cfg.AdminUser, DisplayName: "Administrador",
		PasswordHash: hash, IsAdmin: true, MustChange: true}); err != nil {
		return err
	}
	if err := seedProfiles(ctx, st); err != nil {
		return err
	}
	if generated {
		log.Warn("admin inicial criado com senha gerada — troque no primeiro login",
			"user", cfg.AdminUser, "password", pw)
	} else {
		log.Info("admin inicial criado a partir de PANEL_ADMIN_PASSWORD — troque no primeiro login", "user", cfg.AdminUser)
	}
	return nil
}

// seedProfiles cria perfis de exemplo no primeiro boot (editáveis/excluíveis).
func seedProfiles(ctx context.Context, st *store.Store) error {
	existing, err := st.ListProfiles(ctx)
	if err != nil || len(existing) > 0 {
		return err
	}
	seed := []store.Profile{
		{Name: "Administrador Global", Description: "Acesso irrestrito a túneis, chaves e configurações globais.",
			Perms: store.Perms{Power: true, Edit: true, Reveal: true, Settings: true}, AllVPNs: true},
		{Name: "Operador NOC", Description: "Monitoramento, logs e reinício de túneis.",
			Perms: store.Perms{Power: true}, AllVPNs: true},
		{Name: "Auditor Somente Leitura", Description: "Visualização de métricas e logs sem permissão de alteração.",
			AllVPNs: true},
	}
	for i := range seed {
		if _, err := st.SaveProfile(ctx, &seed[i]); err != nil {
			return err
		}
	}
	return nil
}

func healthcheck() int {
	host := os.Getenv("PANEL_LISTEN_HOST")
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	c := &http.Client{Timeout: 5 * time.Second}
	resp, err := c.Get("http://" + net.JoinHostPort(host, os.Getenv("PANEL_PORT")) + "/healthz")
	if err != nil {
		return 1
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 1
	}
	return 0
}

func housekeeping(ctx context.Context, st *store.Store, lim *auth.Limiter, log *slog.Logger) {
	t := time.NewTicker(10 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			lim.Sweep()
			if err := st.PurgeExpiredSessions(ctx); err != nil {
				log.Warn("limpeza de sessões falhou", "err", err)
			}
			if err := st.PurgeEvents(ctx, time.Now().AddDate(0, 0, -90)); err != nil {
				log.Warn("limpeza de eventos falhou", "err", err)
			}
			if err := st.PurgeSamples(ctx, time.Now().AddDate(0, 0, -31)); err != nil {
				log.Warn("limpeza de métricas falhou", "err", err)
			}
		}
	}
}
