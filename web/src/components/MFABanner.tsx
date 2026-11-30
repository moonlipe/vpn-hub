import { useState } from "react";
import { api, type MFA, type PendingMFA } from "../api";
import { usePoll } from "../app-context";
import { Icon, T, cx } from "./ui";

/** Aprovações de MFA pendentes (Forti SAML), visíveis em qualquer tela. */
export function MFABanner() {
  const [pending, setPending] = useState<PendingMFA[]>([]);
  usePoll(
    () =>
      api
        .mfa()
        .then((r) => setPending(r.pending))
        .catch(() => {}),
    3000,
  );
  if (!pending.length) return null;
  return (
    <section aria-label="Aprovações de MFA pendentes" aria-live="assertive" className="flex flex-col gap-gutter-sm">
      {pending.map((p) => (
        <MFACard key={p.vpn_id} item={p} />
      ))}
    </section>
  );
}

export function MFACard({ item, compact }: { item: PendingMFA; compact?: boolean }) {
  const m = item.mfa;
  const error = m.kind === "error";
  return (
    <div
      role={error ? "alert" : "status"}
      className={cx(
        "animate-surface-enter flex flex-col gap-gutter-md rounded-lg border-2 p-gutter-md shadow-sm",
        !compact && "sm:flex-row sm:items-center",
        error
          ? "border-light-error/60 dark:border-dark-error/60 bg-light-error-container/40 dark:bg-dark-error-container/30"
          : "border-warning/60 dark:border-dark-secondary/60 bg-warning-container/60 dark:bg-dark-secondary-container/30",
      )}
    >
      <div className="flex items-center gap-gutter-md flex-1 min-w-0">
        <div
          className={cx(
            "w-11 h-11 rounded-md flex items-center justify-center shrink-0",
            error
              ? "bg-light-error dark:bg-dark-error text-light-on-error dark:text-dark-on-error"
              : "bg-warning dark:bg-dark-secondary text-on-warning dark:text-dark-on-secondary",
          )}
        >
          <Icon name={error ? "gpp_bad" : "phonelink_lock"} className="text-headline-sm" />
        </div>
        <div className="min-w-0">
          <p className={cx("font-body text-label-lg", T.text)}>
            {error ? "MFA não aprovado" : "Aprovação de MFA pendente"} ·{" "}
            <a href={`#/tuneis/${item.vpn_id}`} className="hover:underline">
              {item.display_name}
            </a>
          </p>
          <p className={cx("font-body text-body-sm", T.muted)}>
            {m.message}
            <MFAAge mfa={m} />
          </p>
        </div>
      </div>
      {m.kind === "number" && m.number && (
        <div className={cx("flex items-center gap-gutter-sm self-start", !compact && "sm:self-auto")}>
          <span className={cx("font-body text-label-md", T.muted)}>Número</span>
          <span
            aria-label={`Número ${m.number}`}
            className={cx(
              "font-mono font-semibold tabular-nums rounded-md px-gutter-md bg-light-surface-container-lowest dark:bg-dark-surface-container-high border border-light-outline-variant dark:border-dark-outline-variant",
              compact ? "text-headline-md" : "text-display-lg leading-[56px]",
              T.text,
            )}
          >
            {m.number}
          </span>
        </div>
      )}
    </div>
  );
}

function MFAAge({ mfa }: { mfa: MFA }) {
  const sec = Math.max(0, Math.round((Date.now() - new Date(mfa.at).getTime()) / 1000));
  if (mfa.kind === "error") return null;
  const left = Math.max(0, 150 - sec);
  return <span className="tabular-nums"> · expira em ~{left}s</span>;
}
