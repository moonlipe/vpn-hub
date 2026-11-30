import { T, Toggle, cx } from "./ui";

/** Linha de permissão/opção com toggle, no estilo "Permissões operacionais" do protótipo. */
export function PermToggle({
  title,
  description,
  on,
  onChange,
  disabled,
  boxed = true,
}: {
  title: string;
  description: string;
  on: boolean;
  onChange?: (v: boolean) => void;
  disabled?: boolean;
  boxed?: boolean;
}) {
  return (
    <div
      className={cx(
        "flex items-center justify-between gap-gutter-sm",
        boxed
          ? "p-gutter-md rounded border border-light-outline-variant/50 dark:border-dark-outline-variant/50 bg-light-surface-container-low/50 dark:bg-dark-surface-container"
          : "py-gutter-md",
      )}
    >
      <div>
        <p className={cx("font-body text-label-lg", T.text)}>{title}</p>
        <p className={cx("font-body text-body-sm", T.muted)}>{description}</p>
      </div>
      <Toggle on={on} onChange={onChange} label={title} disabled={disabled} />
    </div>
  );
}

export const checkboxCls =
  "rounded text-light-primary dark:text-dark-primary focus:ring-light-primary dark:focus:ring-dark-primary bg-light-surface-container-lowest dark:bg-dark-surface-container border-light-outline-variant dark:border-dark-outline-variant";
