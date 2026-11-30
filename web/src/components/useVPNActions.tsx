import { useState } from "react";
import { api, errMsg, type VPN } from "../api";
import { useApp } from "../app-context";
import { Button, Modal, T, cx } from "./ui";

type Action = "start" | "stop" | "restart";

const copy: Record<Action, { title: string; body: string; confirm: string; done: string; icon: string }> = {
  start: { title: "Ligar túnel", body: "", confirm: "Ligar", done: "Túnel ligado.", icon: "power_settings_new" },
  stop: {
    title: "Desligar túnel",
    body: "O container será parado e as sub-redes deste túnel ficarão inacessíveis até ele ser ligado novamente.",
    confirm: "Desligar túnel",
    done: "Túnel desligado.",
    icon: "power_settings_new",
  },
  restart: {
    title: "Reiniciar túnel",
    body: "O container será reiniciado; conexões ativas por este túnel cairão por alguns segundos. Túneis SAML podem pedir nova aprovação de MFA se a sessão tiver expirado.",
    confirm: "Reiniciar",
    done: "Túnel reiniciado.",
    icon: "restart_alt",
  },
};

/** Ligar/desligar/reiniciar com confirmação para ações disruptivas. */
export function useVPNActions(onChanged: () => void) {
  const { toast } = useApp();
  const [pending, setPending] = useState<{ vpn: VPN; action: Action } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const exec = async (vpn: VPN, action: Action) => {
    setBusy(vpn.id);
    try {
      await api.vpnAction(vpn.id, action);
      toast(`${copy[action].done} (${vpn.display_name})`);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
      setPending(null);
      onChanged();
    }
  };

  const run = (vpn: VPN, action: Action) => (action === "start" ? exec(vpn, action) : setPending({ vpn, action }));

  const dialog = pending && (
    <Modal
      title={copy[pending.action].title}
      onClose={() => busy == null && setPending(null)}
      footer={
        <>
          <Button variant="outline" onClick={() => setPending(null)} disabled={busy != null}>
            Cancelar
          </Button>
          <Button
            variant={pending.action === "stop" ? "danger" : "primary"}
            icon={copy[pending.action].icon}
            busy={busy != null}
            onClick={() => exec(pending.vpn, pending.action)}
          >
            {copy[pending.action].confirm}
          </Button>
        </>
      }
    >
      <p className={cx("font-body text-body-md", T.text)}>
        <strong className="font-semibold">{pending.vpn.display_name}</strong>{" "}
        <span className={cx("font-mono text-mono-sm", T.muted)}>({pending.vpn.container_name})</span>
      </p>
      <p className={cx("font-body text-body-md", T.muted)}>{copy[pending.action].body}</p>
    </Modal>
  );

  return { run, busy, dialog };
}

/** O container está de pé (para o estado do toggle "Ativo"). */
export function isRunning(v: VPN) {
  return v.container_state === "running" || (v.container_state === "" && !["stopped", "missing", "offline"].includes(v.status));
}
