import { useCallback, useEffect, useState } from "react";
import { api, sessionEvents, type Me } from "./api";
import { AppProvider, useHashRoute } from "./app-context";
import { Layout } from "./components/Layout";
import { Spinner } from "./components/ui";
import { Login } from "./pages/Login";
import { ChangePassword } from "./pages/ChangePassword";
import { Dashboard } from "./pages/Dashboard";
import { Tunnels } from "./pages/Tunnels";
import { Logs } from "./pages/Logs";
import { Profiles } from "./pages/Profiles";
import { Users } from "./pages/Users";
import { SettingsPage } from "./pages/Settings";
import { Account } from "./pages/Account";
import { NotFound } from "./pages/NotFound";

const titles: Record<string, string> = {
  dashboard: "Dashboard",
  tuneis: "Túneis VPN",
  logs: "Logs & Auditoria",
  perfis: "Perfis de Acesso",
  usuarios: "Usuários",
  configuracoes: "Configurações",
  conta: "Minha conta",
};

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [route] = useHashRoute();

  const loadMe = useCallback(() => {
    api
      .me()
      .then(setMe)
      .catch(() => setMe(null));
  }, []);

  useEffect(() => {
    loadMe();
    const expired = () => setMe(null);
    sessionEvents.addEventListener("expired", expired);
    sessionEvents.addEventListener("password", loadMe);
    return () => {
      sessionEvents.removeEventListener("expired", expired);
      sessionEvents.removeEventListener("password", loadMe);
    };
  }, [loadMe]);

  const path = route.split("?")[0];
  const section = path.split("/")[1] ?? "";
  useEffect(() => {
    const org = me?.org.name ?? "Hub VPN";
    document.title = titles[section] ? `${titles[section]} · ${org}` : org;
  }, [section, me]);

  if (me === undefined) return <Spinner />;
  if (me === null) return <Login onLogin={loadMe} />;
  if (me.user.must_change_password) return <ChangePassword forced onDone={loadMe} />;

  const logout = async () => {
    await api.logout().catch(() => {});
    location.hash = "";
    setMe(null);
  };

  const parts = path.split("/").filter(Boolean);
  const a = me.access;
  let page;
  switch (parts[0] ?? "dashboard") {
    case "dashboard":
      page = <Dashboard />;
      break;
    case "tuneis":
      page = <Tunnels selectedId={parts[1] ? Number(parts[1]) : undefined} />;
      break;
    case "logs":
      page = <Logs key={route} />;
      break;
    case "perfis":
      page = a.settings ? <Profiles /> : <NotFound />;
      break;
    case "usuarios":
      page = a.settings ? <Users /> : <NotFound />;
      break;
    case "configuracoes":
      page = a.settings ? <SettingsPage /> : <NotFound />;
      break;
    case "conta":
      page = <Account />;
      break;
    default:
      page = <NotFound />;
  }

  return (
    <AppProvider me={me} reloadMe={loadMe}>
      <Layout route={"/" + (parts[0] ?? "dashboard")} onLogout={logout}>
        {page}
      </Layout>
    </AppProvider>
  );
}
