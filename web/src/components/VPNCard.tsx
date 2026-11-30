import type { VPN } from "../api";
import { ago, bps, duration, engineLabel, ms } from "../format";
import { isRunning } from "./useVPNActions";
import { Icon, StatusBadge, T, Toggle, cx } from "./ui";

export function VPNCard({ vpn, busy, onPower, onRestart }: { vpn: VPN; busy: boolean; onPower: (on: boolean) => void; onRestart: () => void }) {
  const running = isRunning(vpn);
  const border =
    vpn.bucket === "degraded"
      ? "border-warning/50 dark:border-dark-secondary/50"
      : vpn.bucket === "offline" && vpn.status !== "stopped"
        ? "border-light-error/50 dark:border-dark-error/50"
        : "border-light-outline-variant/60 dark:border-dark-outline-variant/60";

  const footer =
    vpn.status === "active"
      ? vpn.type === "wireguard" && vpn.handshake
        ? `Handshake ${ago(vpn.handshake)}`
        : `No ar há ${duration(vpn.since)}`
      : vpn.reason;
  const link =
    vpn.bucket === "offline" && vpn.status !== "stopped" ? "Ver falha" : vpn.bucket === "degraded" ? "Diagnosticar" : "Configurar";

  return (
    <article className={cx("h-full bg-light-surface-container-lowest dark:bg-dark-surface-container-low border rounded-lg p-gutter-lg shadow-sm flex flex-col gap-gutter-md", border)}>
      <header className="flex flex-col gap-gutter-sm">
        <div className="flex items-center justify-between gap-gutter-sm">
          <StatusBadge status={vpn.status} />
          <Toggle
            on={running}
            label={`${running ? "Desligar" : "Ligar"} ${vpn.container_name}`}
            disabled={busy || vpn.status === "missing"}
            onChange={vpn.perms.power ? onPower : undefined}
          />
        </div>
        <div className="min-w-0">
          <h3 className={cx("font-title text-title-md truncate", T.text)} title={vpn.display_name}>
            {vpn.display_name}
          </h3>
          <p className={cx("font-mono text-mono-sm mt-gutter-xs truncate", T.muted)}>
            podman: {vpn.container_name} · {engineLabel[vpn.type]}
          </p>
        </div>
      </header>
      <div className={cx("grid grid-cols-3 gap-gutter-sm py-gutter-sm border-y", "border-light-outline-variant/40 dark:border-dark-outline-variant/40")}>
        <Metric label="Tráfego" value={running ? bps(vpn.rx_bps + vpn.tx_bps) : "—"} />
        <Metric label="Latência" value={ms(vpn.latency_ms)} warn={vpn.status === "degraded" && vpn.latency_ms != null} />
        <Metric label={vpn.type === "wireguard" ? "Peers" : "Rotas"} value={String(vpn.type === "wireguard" ? vpn.peers : vpn.routes.length)} />
      </div>
      <footer className="flex items-center justify-between gap-gutter-sm mt-auto">
        <span className={cx("font-body text-body-sm truncate", vpn.bucket === "offline" && vpn.status !== "stopped" ? T.error : T.muted)} title={footer}>
          {footer}
        </span>
        <div className="flex items-center gap-gutter-xs shrink-0">
          {vpn.perms.power && (
            <button
              type="button"
              aria-label={`Reiniciar container ${vpn.container_name}`}
              title="Reiniciar"
              disabled={busy || !running}
              onClick={onRestart}
              className={cx(
                "inline-flex items-center justify-center w-8 h-8 rounded hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high disabled:opacity-40 transition-colors duration-state-change",
                T.muted,
              )}
            >
              <Icon name={busy ? "progress_activity" : "refresh"} className={cx("text-title-md", busy && "animate-spin")} />
            </button>
          )}
          <a
            href={`#/tuneis/${vpn.id}`}
            className={cx(
              "inline-flex items-center gap-1 px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-high transition-colors duration-state-change font-body text-label-md whitespace-nowrap",
              vpn.bucket === "offline" && vpn.status !== "stopped" ? T.error : vpn.bucket === "degraded" ? "text-light-secondary dark:text-dark-secondary" : T.primary,
            )}
          >
            {link}
          </a>
        </div>
      </footer>
    </article>
  );
}

function Metric({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="min-w-0">
      <span className={cx("font-body text-body-sm block", T.muted)}>{label}</span>
      <span className={cx("font-mono text-mono-md tabular-nums truncate block", warn ? "text-light-secondary dark:text-dark-secondary" : T.text)}>{value}</span>
    </div>
  );
}
