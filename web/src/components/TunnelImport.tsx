import { useState } from "react";
import type { ExportedTunnel, Forward, TunnelSpec, VPN, WGPeer } from "../api";
import { engineLabel } from "../format";
import { checkboxCls } from "./PermToggle";
import { TunnelEditor } from "./TunnelEditor";
import { Alert, Button, Chip, Modal, T, cx } from "./ui";

const MAX_BYTES = 1 << 20;

// O arquivo é entrada não confiável: copia só os campos conhecidos, com o tipo
// certo, para o POST /api/tunnels (que rejeita campos extras e valida o resto).
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function cleanSpec(raw: Record<string, unknown>): TunnelSpec | null {
  const spec: TunnelSpec = {
    forwards: arr(raw.forwards).map((f): Forward => {
      const o = obj(f) ?? {};
      return { host_port: num(o.host_port), remote_host: str(o.remote_host), remote_port: num(o.remote_port), no_publish: o.no_publish === true };
    }),
    dns_servers: str(raw.dns_servers),
    debug: raw.debug === true,
  };
  const forti = obj(raw.forti);
  const wg = obj(raw.wireguard);
  const snx = obj(raw.snx);
  if ([forti, wg, snx].filter(Boolean).length !== 1) return null;
  if (forti)
    spec.forti = {
      gateway: str(forti.gateway),
      username: str(forti.username),
      auth: forti.auth === "password" ? "password" : "saml",
      trusted_cert: str(forti.trusted_cert),
      realm: str(forti.realm),
      set_dns: forti.set_dns !== false,
      extra_args: str(forti.extra_args),
    };
  if (wg)
    spec.wireguard = {
      address: str(wg.address),
      dns: str(wg.dns),
      mtu: num(wg.mtu),
      listen_port: num(wg.listen_port),
      public_key: str(wg.public_key),
      peers: arr(wg.peers).map((p): WGPeer => {
        const o = obj(p) ?? {};
        return { public_key: str(o.public_key), endpoint: str(o.endpoint), allowed_ips: str(o.allowed_ips), keepalive: num(o.keepalive), has_psk: o.has_psk === true };
      }),
    };
  if (snx)
    spec.snx = {
      server_name: str(snx.server_name),
      login_type: str(snx.login_type),
      username: str(snx.username),
      routes: arr(snx.routes).map(str).filter(Boolean),
      healthcheck_ip: str(snx.healthcheck_ip),
      extra: str(snx.extra),
    };
  return spec;
}

function parseExport(text: string): ExportedTunnel[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("O arquivo não é um JSON válido.");
  }
  const root = obj(data);
  if (!root || root.format !== "vpnhub-tunnels") throw new Error("Este arquivo não é uma exportação de túneis do painel.");
  if (root.version !== 1) throw new Error(`Versão ${String(root.version)} do arquivo não suportada por este painel.`);
  const list = arr(root.tunnels);
  if (!list.length) throw new Error("O arquivo não contém túneis.");
  return list.map((t, i) => {
    const o = obj(t);
    const spec = o && obj(o.spec) && cleanSpec(obj(o.spec)!);
    if (!o || !spec || !str(o.container_name)) throw new Error(`Túnel ${i + 1} do arquivo está incompleto.`);
    const needs = obj(o.needs) ?? {};
    return {
      container_name: str(o.container_name),
      display_name: str(o.display_name),
      latency_target: str(o.latency_target),
      spec,
      needs: { password: needs.password === true, private_key: needs.private_key === true, psk_peers: arr(needs.psk_peers).map(str).filter(Boolean) },
    };
  });
}

const engineOf = (s: TunnelSpec) => (s.forti ? "forti" : s.wireguard ? "wireguard" : "snx");

export function TunnelImport({ existing, onClose, onDone }: { existing: VPN[]; onClose: () => void; onDone: () => void }) {
  const [tunnels, setTunnels] = useState<ExportedTunnel[] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [queue, setQueue] = useState<number[] | null>(null);
  const [step, setStep] = useState(0);
  const [created, setCreated] = useState<string[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [error, setError] = useState("");
  const taken = new Set(existing.map((v) => v.container_name));

  const load = async (file: File | undefined) => {
    setError("");
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setError("Arquivo grande demais (limite de 1 MB).");
      return;
    }
    try {
      const list = parseExport(await file.text());
      setTunnels(list);
      setSelected(new Set(list.map((t, i) => (taken.has(t.container_name) ? -1 : i)).filter((i) => i >= 0)));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const advance = (ok: boolean) => {
    const t = tunnels![queue![step]];
    (ok ? setCreated : setSkipped)((l) => [...l, t.container_name]);
    if (ok) onDone();
    setStep(step + 1);
  };

  // Passo a passo: um editor pré-preenchido por túnel selecionado.
  if (tunnels && queue && step < queue.length) {
    const t = tunnels[queue[step]];
    return (
      <TunnelEditor
        key={queue[step]}
        initial={t}
        title={`Importar túnel (${step + 1} de ${queue.length}) · ${t.display_name || t.container_name}`}
        cancelLabel="Pular"
        onClose={() => advance(false)}
        onSaved={() => advance(true)}
      />
    );
  }

  if (queue) {
    return (
      <Modal
        title="Importação concluída"
        onClose={onClose}
        footer={
          <Button variant="primary" onClick={onClose}>
            Fechar
          </Button>
        }
      >
        <p className={cx("font-body text-body-md", T.text)}>
          {created.length} criado(s){skipped.length ? `, ${skipped.length} pulado(s)` : ""}.
        </p>
        {created.length > 0 && <p className={cx("font-mono text-mono-sm", T.muted)}>{created.join(", ")}</p>}
        {skipped.length > 0 && (
          <p className={cx("font-body text-body-sm", T.muted)}>
            Pulados: <span className="font-mono">{skipped.join(", ")}</span>
          </p>
        )}
      </Modal>
    );
  }

  const toggle = (i: number) => {
    const s = new Set(selected);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    setSelected(s);
  };

  return (
    <Modal
      title="Importar túneis de arquivo"
      wide
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          {tunnels && (
            <Button
              variant="primary"
              icon="upload_file"
              disabled={!selected.size}
              onClick={() => {
                setQueue([...selected].sort((a, b) => a - b));
                setStep(0);
              }}
            >
              Importar {selected.size} túnel(is)
            </Button>
          )}
        </>
      }
    >
      <p className={cx("font-body text-body-md", T.muted)}>
        Use um arquivo gerado por <b>Exportar</b>. Ele não traz senhas nem chaves: cada túnel abre no formulário para você preenchê-las antes de criar.
      </p>
      {error && <Alert onClose={() => setError("")}>{error}</Alert>}
      <input
        type="file"
        accept="application/json,.json"
        aria-label="Arquivo de exportação"
        onChange={(e) => load(e.target.files?.[0])}
        className={cx("font-body text-body-md file:mr-gutter-sm file:rounded file:border-0 file:px-3 file:py-1.5 file:bg-light-primary file:text-light-on-primary dark:file:bg-dark-primary dark:file:text-dark-on-primary", T.text)}
      />
      {tunnels && (
        <ul className="flex flex-col divide-y divide-light-outline-variant/40 dark:divide-dark-outline-variant/40 rounded border border-light-outline-variant/60 dark:border-dark-outline-variant/60">
          {tunnels.map((t, i) => (
            <li key={i}>
              <label className="flex items-center gap-gutter-sm px-gutter-md py-gutter-sm cursor-pointer">
                <input type="checkbox" checked={selected.has(i)} onChange={() => toggle(i)} className={checkboxCls} />
                <span className="flex-1 min-w-0">
                  <span className={cx("block font-body text-label-lg truncate", T.text)}>{t.display_name || t.container_name}</span>
                  <span className={cx("block font-mono text-mono-sm truncate", T.muted)}>{t.container_name}</span>
                </span>
                <Chip>{engineLabel[engineOf(t.spec)]}</Chip>
                {taken.has(t.container_name) && <Chip tone="warning">nome já existe</Chip>}
              </label>
            </li>
          ))}
        </ul>
      )}
      {tunnels?.some((t) => taken.has(t.container_name)) && (
        <p className={cx("font-body text-body-sm", T.muted)}>Túneis com nome já existente vêm desmarcados; se importar, troque o nome do container no formulário.</p>
      )}
    </Modal>
  );
}
