import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Me } from "./api";
import { Icon, cx } from "./components/ui";

interface Toast {
  id: number;
  tone: "success" | "error";
  text: string;
}

interface Ctx {
  me: Me;
  reloadMe: () => void;
  toast: (text: string, tone?: "success" | "error") => void;
}

const AppCtx = createContext<Ctx | null>(null);

export function useApp() {
  const c = useContext(AppCtx);
  if (!c) throw new Error("useApp fora do provider");
  return c;
}

export function AppProvider({ me, reloadMe, children }: { me: Me; reloadMe: () => void; children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const toast = useCallback((text: string, tone: "success" | "error" = "success") => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "error" ? 7000 : 3500);
  }, []);
  return (
    <AppCtx.Provider value={{ me, reloadMe, toast }}>
      {children}
      <div aria-live="polite" className="fixed bottom-gutter-lg right-gutter-lg z-[60] flex flex-col gap-gutter-sm max-w-sm">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            className={cx(
              "animate-surface-enter flex items-start gap-gutter-sm rounded-md px-gutter-md py-gutter-sm shadow-lg font-body text-body-md border",
              t.tone === "error"
                ? "bg-light-error-container text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container border-light-error/30 dark:border-dark-error/30"
                : "bg-light-surface-container-lowest dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface border-light-outline-variant dark:border-dark-outline-variant",
            )}
          >
            <Icon
              name={t.tone === "error" ? "error" : "check_circle"}
              fill
              className={cx("text-title-md mt-0.5", t.tone === "success" && "text-light-primary dark:text-dark-primary")}
            />
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </AppCtx.Provider>
  );
}

/** Tema: classe "dark" no <html>, salvo em localStorage (padrão escuro). */
export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    try {
      localStorage.setItem("vpnhub-theme", dark ? "dark" : "light");
    } catch {
      /* ignorado */
    }
  }, [dark]);
  return [dark, setDark] as const;
}

/** Executa fn a cada `ms` enquanto a aba está visível (e logo ao montar). */
export function usePoll(fn: () => void, ms: number, deps: unknown[] = []) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    ref.current();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") ref.current();
    }, ms);
    const vis = () => document.visibilityState === "visible" && ref.current();
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}

export function useHashRoute(): [string, (to: string) => void] {
  const get = () => location.hash.replace(/^#/, "") || "/dashboard";
  const [route, setRoute] = useState(get);
  useEffect(() => {
    const on = () => setRoute(get());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [route, (to: string) => (location.hash = to)];
}
