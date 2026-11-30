// Componentes do design system Hub VPN (classes reproduzidas do protótipo).
import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes, type InputHTMLAttributes } from "react";
import type { Bucket, Severity, Status } from "../api";
import { statusLabel } from "../format";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export function Icon({ name, fill, className }: { name: string; fill?: boolean; className?: string }) {
  return (
    <span className={cx("material-symbols-outlined", fill && "icon-fill", className)} aria-hidden="true">
      {name}
    </span>
  );
}

export const T = {
  text: "text-light-on-surface dark:text-dark-on-surface",
  muted: "text-light-on-surface-variant dark:text-dark-on-surface-variant",
  primary: "text-light-primary dark:text-dark-primary",
  error: "text-light-error dark:text-dark-error",
  border: "border-light-outline-variant/60 dark:border-dark-outline-variant/60",
  divide: "divide-light-outline-variant/40 dark:divide-dark-outline-variant/40",
  card: "bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant/60 dark:border-dark-outline-variant/60 rounded-lg shadow-sm",
  input:
    "rounded bg-light-surface-container-lowest dark:bg-dark-surface-container border border-light-outline-variant dark:border-dark-outline-variant text-body-md font-body text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant/70 dark:placeholder:text-dark-on-surface-variant/70 px-3 py-2 focus:border-light-primary dark:focus:border-dark-primary focus:ring-1 focus:ring-light-primary dark:focus:ring-dark-primary disabled:opacity-60",
  th: "py-3 px-gutter-xs font-body text-label-md text-light-on-surface-variant dark:text-dark-on-surface-variant whitespace-nowrap",
  theadRow:
    "border-b border-light-outline-variant/60 dark:border-dark-outline-variant/60 bg-light-surface-container-low/60 dark:bg-dark-surface-container",
  rowSelected: "bg-light-surface-variant/40 dark:bg-dark-surface-container-high/70",
  rowHover: "hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container/60",
};

export function Card({ className, children, as: As = "section", ...rest }: { className?: string; children: ReactNode; as?: "section" | "article" | "aside" | "div" } & Record<string, unknown>) {
  return (
    <As className={cx(T.card, "p-gutter-lg", className)} {...rest}>
      {children}
    </As>
  );
}

export function PageHeader({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-gutter-md">
      <div>
        <h1 className={cx("font-headline text-headline-lg text-balance", T.text)}>{title}</h1>
        {description && <p className={cx("font-body text-body-md text-pretty mt-gutter-xs", T.muted)}>{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-gutter-sm">{children}</div>}
    </header>
  );
}

type Variant = "primary" | "secondary" | "danger" | "ghost" | "outline";
const btnBase =
  "inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded font-body text-label-lg whitespace-nowrap transition-colors duration-state-change ease-state-change disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary dark:focus-visible:outline-dark-primary";
const btnVariants: Record<Variant, string> = {
  primary:
    "bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:bg-light-primary-container dark:hover:bg-dark-primary/85 shadow-sm",
  secondary:
    "bg-light-surface-container-lowest dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-high",
  danger:
    "bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container hover:bg-light-error-container/80 dark:hover:bg-dark-error-container/80",
  ghost:
    "text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface",
  outline:
    "border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-high",
};

export function Button({
  variant = "secondary",
  icon,
  busy,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; icon?: string; busy?: boolean }) {
  return (
    <button type="button" className={cx(btnBase, btnVariants[variant], className)} disabled={busy || rest.disabled} {...rest}>
      {busy ? (
        <Icon name="progress_activity" className="text-title-md animate-spin" />
      ) : (
        icon && (
          <Icon
            name={icon}
            className={cx("text-title-md", variant === "secondary" && T.muted)}
          />
        )
      )}
      {children}
    </button>
  );
}

export function IconButton({ icon, label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        "inline-flex items-center justify-center w-8 h-8 rounded transition-colors duration-state-change disabled:opacity-40 disabled:cursor-not-allowed",
        btnVariants.ghost,
        className,
      )}
      {...rest}
    >
      <Icon name={icon} className="text-title-md" />
    </button>
  );
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange?: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      disabled={disabled || !onChange}
      onClick={(e) => {
        e.stopPropagation();
        onChange?.(!on);
      }}
      className={cx(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors duration-state-change",
        on ? "bg-light-primary dark:bg-dark-primary" : "bg-light-outline-variant dark:bg-dark-outline-variant",
        disabled || !onChange ? "cursor-not-allowed opacity-50" : "cursor-pointer",
      )}
    >
      <span
        className={cx(
          "inline-block h-5 w-5 rounded-full shadow-sm transition-transform duration-state-change",
          on ? "translate-x-5 bg-light-on-primary dark:bg-dark-on-primary" : "translate-x-0 bg-light-surface-container-lowest dark:bg-dark-on-surface",
        )}
      />
    </button>
  );
}

type Tone = "success" | "warning" | "error" | "neutral" | "info";
const toneCls: Record<Tone, [string, string]> = {
  success: [
    "bg-success-container text-on-success-container dark:bg-dark-primary-container dark:text-dark-on-primary-container",
    "bg-success dark:bg-dark-primary",
  ],
  warning: [
    "bg-warning-container text-on-warning-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container",
    "bg-warning dark:bg-dark-secondary",
  ],
  error: [
    "bg-light-error-container text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container",
    "bg-light-error dark:bg-dark-error",
  ],
  neutral: [
    "bg-light-surface-container text-light-on-surface-variant dark:bg-dark-surface-container-high dark:text-dark-on-surface",
    "bg-light-outline dark:bg-dark-outline",
  ],
  info: [
    "bg-light-surface-variant text-light-on-surface-variant dark:bg-dark-surface-variant dark:text-dark-on-surface",
    "bg-light-primary dark:bg-dark-primary",
  ],
};

export function Badge({ tone, dot = true, icon, children, className }: { tone: Tone; dot?: boolean; icon?: string; children: ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 px-gutter-sm py-0.5 rounded-full font-body text-label-sm whitespace-nowrap", toneCls[tone][0], className)}>
      {icon ? <Icon name={icon} className="text-[14px]" /> : dot && <span className={cx("w-1.5 h-1.5 rounded-full", toneCls[tone][1])} />}
      {children}
    </span>
  );
}

export function Chip({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cx("font-body text-label-sm px-gutter-sm py-0.5 rounded-full whitespace-nowrap shrink-0", toneCls[tone][0])}>{children}</span>
  );
}

export function statusTone(s: Status | Bucket): Tone {
  switch (s) {
    case "active":
      return "success";
    case "degraded":
    case "connecting":
      return "warning";
    case "stopped":
    case "unknown":
      return "neutral";
    default:
      return "error";
  }
}

const statusIcon: Partial<Record<Status, string>> = { stopped: "power_settings_new", missing: "help", connecting: "sync" };

export function StatusBadge({ status }: { status: Status }) {
  return (
    <Badge tone={statusTone(status)} icon={statusIcon[status]}>
      {statusLabel[status]}
    </Badge>
  );
}

const sevTone: Record<Severity, Tone> = { info: "neutral", warning: "warning", critical: "error" };
const sevLabel: Record<Severity, string> = { info: "Info", warning: "Alerta", critical: "Crítico" };
const sevIcon: Record<Severity, string> = { info: "info", warning: "warning", critical: "error" };
export function SeverityBadge({ sev }: { sev: Severity }) {
  return (
    <Badge tone={sevTone[sev]} icon={sevIcon[sev]}>
      {sevLabel[sev]}
    </Badge>
  );
}

export function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        "inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full font-body text-label-md transition-colors duration-state-change ease-state-change whitespace-nowrap",
        active
          ? "bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary"
          : "bg-light-surface-container-lowest dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-high",
      )}
    >
      {children}
    </button>
  );
}

export function Segmented<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded bg-light-surface-container-low dark:bg-dark-surface-container-high p-1 gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx(
            "px-gutter-sm py-1 rounded-sm font-body text-label-sm transition-colors duration-state-change",
            o.value === value
              ? "bg-light-surface-container-lowest dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface shadow-sm"
              : "text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx("flex flex-col gap-gutter-xs", className)}>
      <span className={cx("font-body text-label-md", T.text)}>{label}</span>
      {children}
      {hint && <span className={cx("font-body text-body-sm", T.muted)}>{hint}</span>}
    </label>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx(T.input, className)} {...rest} />;
}

export function Select({ className, children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(T.input, "pr-8", className)} {...rest}>
      {children}
    </select>
  );
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <Icon name="search" className={cx("text-title-md absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none", T.muted)} />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cx(T.input, "pl-10 pr-gutter-md py-gutter-sm w-full sm:w-72")}
      />
    </div>
  );
}

export function Avatar({ text, size = "md" }: { text: string; size?: "sm" | "md" }) {
  return (
    <div
      className={cx(
        "rounded-full bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container flex items-center justify-center shrink-0 font-headline",
        size === "md" ? "w-9 h-9 text-label-md" : "w-8 h-8 text-label-sm",
      )}
    >
      {text}
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide, size }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; size?: "xl" }) {
  const ref = useRef<HTMLDivElement>(null);
  // onClose costuma ser uma função nova a cada render; guardá-la num ref evita
  // que o efeito rode de novo (e roube o foco do campo em edição) a cada tecla.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("input:not([disabled]),select,textarea,button:not([aria-label='Fechar'])")?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      prev?.focus?.();
    };
  }, []);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-light-on-surface/50 dark:bg-dark-surface-container-lowest/80 p-gutter-md"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        className={cx(
          "animate-surface-enter w-full bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant rounded-lg p-gutter-lg shadow-lg flex flex-col gap-gutter-md max-h-[90vh] overflow-y-auto",
          size === "xl" ? "max-w-3xl" : wide ? "max-w-xl" : "max-w-md",
        )}
      >
        <div className="flex items-center justify-between">
          <h2 className={cx("font-headline text-headline-sm", T.text)}>{title}</h2>
          <IconButton icon="close" label="Fechar" onClick={onClose} />
        </div>
        {children}
        {footer && <div className="flex items-center justify-end gap-gutter-sm pt-gutter-sm">{footer}</div>}
      </div>
    </div>
  );
}

export function Alert({ tone = "error", children, onClose }: { tone?: "error" | "warning" | "success"; children: ReactNode; onClose?: () => void }) {
  const icon = tone === "error" ? "error" : tone === "warning" ? "warning" : "check_circle";
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cx("flex items-start gap-gutter-sm rounded px-gutter-md py-gutter-sm font-body text-body-md", toneCls[tone][0])}>
      <Icon name={icon} className="text-title-md mt-0.5" />
      <div className="flex-1 min-w-0">{children}</div>
      {onClose && (
        <button type="button" aria-label="Fechar aviso" onClick={onClose} className="opacity-70 hover:opacity-100">
          <Icon name="close" className="text-title-md" />
        </button>
      )}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center gap-gutter-sm py-section px-gutter-lg">
      <div className="w-12 h-12 rounded-full bg-light-surface-container dark:bg-dark-surface-container-high flex items-center justify-center">
        <Icon name={icon} className={cx("text-headline-md", T.muted)} />
      </div>
      <p className={cx("font-body text-title-md", T.text)}>{title}</p>
      {children && <div className={cx("font-body text-body-md max-w-md", T.muted)}>{children}</div>}
    </div>
  );
}

export function Spinner({ label = "Carregando…" }: { label?: string }) {
  return (
    <div role="status" className={cx("flex items-center justify-center gap-gutter-sm py-section font-body text-body-md", T.muted)}>
      <Icon name="progress_activity" className="text-title-md animate-spin" />
      {label}
    </div>
  );
}

/** Linha do inspetor (dl), como no protótipo: rótulo à esquerda, valor mono à direita. */
export function DLRow({ label, children, mono = true }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-gutter-md">
      <dt className={cx("font-body text-body-sm shrink-0", T.muted)}>{label}</dt>
      <dd className={cx(mono ? "font-mono text-mono-sm tabular-nums" : "font-body text-body-sm", T.text, "text-right min-w-0 break-all")}>{children}</dd>
    </div>
  );
}

export function SectionTitle({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-gutter-sm">
      <div>
        <h2 className={cx("font-headline text-headline-sm", T.text)}>{title}</h2>
        {description && <p className={cx("font-body text-body-sm mt-gutter-xs", T.muted)}>{description}</p>}
      </div>
      {children && <div className="flex items-center gap-gutter-sm">{children}</div>}
    </div>
  );
}
