import type { ReactNode } from "react";
import { ThemeToggle } from "./ThemeToggle";
import { Icon, T, cx } from "./ui";

/** Moldura das telas sem sessão (login / troca de senha obrigatória). */
export function AuthShell({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col">
      <div className="flex justify-end p-gutter-md">
        <ThemeToggle compact />
      </div>
      <div className="flex-1 flex items-center justify-center px-gutter-md pb-section">
        <div className="w-full max-w-sm flex flex-col gap-gutter-lg animate-surface-enter">
          <div className="flex items-center gap-gutter-sm">
            <div className="w-10 h-10 rounded-md bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary flex items-center justify-center">
              <Icon name="vpn_lock" className="text-headline-sm" />
            </div>
            <div>
              <span className={cx("font-headline text-title-md block", T.text)}>Hub VPN</span>
              <span className={cx("font-body text-body-sm block", T.muted)}>Painel de administração</span>
            </div>
          </div>
          <div className={cx(T.card, "p-gutter-lg flex flex-col gap-gutter-md")}>
            <div>
              <h1 className={cx("font-headline text-headline-md", T.text)}>{title}</h1>
              <p className={cx("font-body text-body-md mt-gutter-xs", T.muted)}>{description}</p>
            </div>
            {children}
          </div>
          <p className={cx("font-body text-body-sm text-center", T.muted)}>
            <Icon name="lock" className="text-[14px] mr-1" />
            Acesso restrito à rede da VPN de gestão.
          </p>
        </div>
      </div>
    </div>
  );
}
