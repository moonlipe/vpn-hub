import { useTheme } from "../app-context";
import { Icon, cx } from "./ui";

export function ThemeToggle({ compact }: { compact?: boolean }) {
  const [dark, setDark] = useTheme();
  const label = dark ? "Modo claro" : "Modo escuro";
  return (
    <button
      type="button"
      aria-pressed={dark}
      aria-label={dark ? "Alternar para modo claro" : "Alternar para modo escuro"}
      title={label}
      onClick={() => setDark(!dark)}
      className={cx(
        "inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm rounded bg-light-surface-container-lowest dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-high transition-colors duration-state-change",
      )}
    >
      <Icon name={dark ? "light_mode" : "dark_mode"} className="text-title-md text-light-secondary dark:text-dark-secondary" />
      {!compact && <span className="font-body text-label-lg whitespace-nowrap">{label}</span>}
    </button>
  );
}
