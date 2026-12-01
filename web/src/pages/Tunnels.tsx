import { useMemo, useState } from "react";
import { api, errMsg, type Bucket, type Secrets, type VPN } from "../api";
import { useApp, usePoll } from "../app-context";
import { MFACard } from "../components/MFABanner";
import { TunnelImport } from "../components/TunnelImport";
import { TunnelEditor } from "../components/TunnelEditor";
import { ThemeToggle } from "../components/ThemeToggle";
import { isRunning, useVPNActions } from "../components/useVPNActions";
import {
  Alert,
  Button,
  DLRow,
  Empty,
  Field,
  FilterChip,
  Icon,
  Input,
  Modal,
  PageHeader,
  SearchInput,
  Select,
  Spinner,
  StatusBadge,
  T,
  Toggle,
  cx,
} from "../components/ui";
import { ago, bps, bucketLabel, downloadCSV, downloadFile, duration, engineLabel, fmtDateTime, ms, pct, statusLabel } from "../format";

export function Tunnels({ selectedId }: { selectedId?: number }) {
  const { me, toast } = useApp();
  const [vpns, setVpns] = useState<VPN[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Bucket | "all">("all");
  const [engine, setEngine] = useState("");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [importingFile, setImportingFile] = useState(false);

  const load = () =>
    api
      .vpns()
      .then((r) => {
        setVpns(r.vpns);
        setError(r.podman_ok ? "" : "O painel não conseguiu falar com o Podman; os status podem estar desatualizados.");
      })
      .catch((e) => setError(errMsg(e)));
  usePoll(load, 10000);
  const { run, busy, dialog } = useVPNActions(load);

  const list = vpns ?? [];
  const engines = useMemo(() => [...new Set(list.map((v) => v.type))], [list]);
  const counts = useMemo(() => {
    const c = { all: 0, active: 0, degraded: 0, offline: 0 };
    for (const v of list) if (!engine || v.type === engine) (c.all++, c[v.bucket]++);
    return c;
  }, [list, engine]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter(
      (v) =>
        (filter === "all" || v.bucket === filter) &&
        (!engine || v.type === engine) &&
        (!q || [v.display_name, v.container_name, ...v.routes, ...v.tunnel_addrs, ...v.interfaces].some((s) => s.toLowerCase().includes(q))),
    );
  }, [list, filter, engine, query]);

  const selected = list.find((v) => v.id === selectedId) ?? shown[0];
  const select = (v: VPN) => (location.hash = `/tuneis/${v.id}`);

  const exportCSV = () =>
    downloadCSV(
      `tuneis-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Túnel", "Container", "Engine", "Status", "Motivo", "Interfaces", "IPs do túnel", "Rotas", "RX (bps)", "TX (bps)", "Latência (ms)", "Perda (%)", "MTU"],
      shown.map((v) => [
        v.display_name,
        v.container_name,
        engineLabel[v.type],
        statusLabel[v.status],
        v.reason,
        v.interfaces.join(" "),
        v.tunnel_addrs.join(" "),
        v.routes.join(" "),
        Math.round(v.rx_bps * 8),
        Math.round(v.tx_bps * 8),
        v.latency_ms ?? "",
        v.loss_pct ?? "",
        v.mtu || "",
      ]),
    );

  if (!vpns && !error) return <Spinner />;

  return (
    <>
      <PageHeader title="Túneis VPN" description="Containers Podman de VPN, status dos túneis e parâmetros de conexão.">
        <SearchInput value={query} onChange={setQuery} placeholder="Buscar container ou sub-rede..." />
        <ThemeToggle />
        <Button icon="download" onClick={exportCSV} disabled={!shown.length}>
          Exportar CSV
        </Button>
        {me.access.admin && (
          <>
            <Button icon="upload_file" onClick={() => setImportingFile(true)}>
              Importar
            </Button>
            <Button
              icon="file_export"
              disabled={!list.some((v) => v.managed)}
              title={list.some((v) => v.managed) ? "Baixa a configuração de todos os túneis gerenciados (sem senhas nem chaves)" : "Nenhum túnel gerenciado pelo painel"}
              onClick={() => exportConfig(undefined, toast)}
            >
              Exportar todos
            </Button>
            <Button variant="primary" icon="add" onClick={() => setCreating(true)}>
              Novo túnel
            </Button>
          </>
        )}
        {me.access.settings && (
          <Button
            icon="sync"
            onClick={() =>
              api
                .syncInventory()
                .then(load)
                .catch((e) => setError(errMsg(e)))
            }
          >
            Descobrir containers
          </Button>
        )}
      </PageHeader>

      {error && <Alert tone={vpns ? "warning" : "error"}>{error}</Alert>}
      {importingFile && <TunnelImport existing={list} onClose={() => setImportingFile(false)} onDone={load} />}
      {creating && (
        <TunnelEditor
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            load();
            location.hash = `/tuneis/${id}`;
          }}
        />
      )}

      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-gutter-md">
        <div className="flex flex-wrap items-center gap-gutter-sm" role="group" aria-label="Filtrar túneis por status">
          <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>
            Todas ({counts.all})
          </FilterChip>
          {(["active", "degraded", "offline"] as Bucket[]).map((b) => (
            <FilterChip key={b} active={filter === b} onClick={() => setFilter(b)}>
              {bucketLabel[b]} ({counts[b]})
            </FilterChip>
          ))}
        </div>
        <label className="flex items-center gap-gutter-sm">
          <span className={cx("font-body text-label-md", T.muted)}>Engine</span>
          <Select value={engine} onChange={(e) => setEngine(e.target.value)} className="py-1.5">
            <option value="">Todas</option>
            {engines.map((e) => (
              <option key={e} value={e}>
                {engineLabel[e]}
              </option>
            ))}
          </Select>
        </label>
      </div>

      <section className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-lg items-start">
        <div className={cx(T.card, "xl:col-span-8 overflow-hidden")}>
          {shown.length === 0 ? (
            <Empty icon="hub" title={list.length ? "Nenhum túnel neste filtro" : "Nenhum túnel disponível"}>
              {list.length ? "Ajuste a busca, o status ou a engine." : "Não há containers de VPN visíveis para o seu perfil."}
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className={T.theadRow}>
                    <th scope="col" className={cx(T.th, "pl-gutter-md pr-gutter-sm")}>Container &amp; Sub-rede</th>
                    <th scope="col" className={T.th}>Engine</th>
                    <th scope="col" className={T.th}>Status</th>
                    <th scope="col" className={T.th}>Tráfego</th>
                    <th scope="col" className={T.th}>Latência</th>
                    <th scope="col" className={cx(T.th, "pl-gutter-xs pr-gutter-md text-right")}>Ativo</th>
                  </tr>
                </thead>
                <tbody className={cx("divide-y", T.divide)}>
                  {shown.map((v) => {
                    const sel = selected?.id === v.id;
                    const running = isRunning(v);
                    return (
                      <tr
                        key={v.id}
                        onClick={() => select(v)}
                        aria-selected={sel}
                        className={cx("cursor-pointer transition-colors duration-state-change", sel ? T.rowSelected : T.rowHover)}
                      >
                        <td className="py-3.5 px-gutter-md">
                          <a
                            href={`#/tuneis/${v.id}`}
                            onClick={(e) => e.stopPropagation()}
                            className={cx("font-title text-label-lg block whitespace-nowrap hover:underline", T.text)}
                          >
                            {v.display_name}
                          </a>
                          <span className={cx("font-mono text-mono-sm block", T.muted)}>
                            {v.container_name}
                            {v.routes[0] ? ` · ${v.routes[0]}` : ""}
                            {v.routes.length > 1 ? ` +${v.routes.length - 1}` : ""}
                          </span>
                        </td>
                        <td className={cx("py-3.5 px-gutter-xs font-mono text-mono-sm whitespace-nowrap", T.muted)}>{v.type}</td>
                        <td className="py-3.5 px-gutter-xs whitespace-nowrap">
                          <StatusBadge status={v.status} />
                        </td>
                        <td className={cx("py-3.5 px-gutter-xs font-mono text-mono-md tabular-nums whitespace-nowrap", T.text)}>
                          {running ? bps(v.rx_bps + v.tx_bps) : "—"}
                        </td>
                        <td
                          className={cx(
                            "py-3.5 px-gutter-xs font-mono text-mono-md tabular-nums whitespace-nowrap",
                            v.status === "degraded" && v.latency_ms != null ? "text-light-secondary dark:text-dark-secondary" : T.text,
                          )}
                        >
                          {ms(v.latency_ms)}
                        </td>
                        <td className="py-3.5 px-gutter-md text-right">
                          <Toggle
                            on={running}
                            label={`${running ? "Desligar" : "Ligar"} ${v.container_name}`}
                            disabled={busy === v.id || v.status === "missing"}
                            onChange={v.perms.power ? (on) => run(v, on ? "start" : "stop") : undefined}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {selected ? (
          <Inspector key={selected.id} vpn={selected} busy={busy === selected.id} onRestart={() => run(selected, "restart")} onChanged={load} />
        ) : (
          <aside className={cx(T.card, "xl:col-span-4 p-gutter-lg")}>
            <Empty icon="info" title="Selecione um túnel">
              Os detalhes do container aparecem aqui.
            </Empty>
          </aside>
        )}
      </section>
      {dialog}
    </>
  );
}

function Inspector({ vpn, busy, onRestart, onChanged }: { vpn: VPN; busy: boolean; onRestart: () => void; onChanged: () => void }) {
  const { me, toast } = useApp();
  const [secrets, setSecrets] = useState<Secrets | null>(null);
  const [show, setShow] = useState<{ endpoint: boolean; key: boolean }>({ endpoint: false, key: false });
  const [editing, setEditing] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removeState, setRemoveState] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [opBusy, setOpBusy] = useState(false);
  const admin = me.access.admin;
  const running = isRunning(vpn);

  const del = () => {
    setOpBusy(true);
    api
      .deleteTunnel(vpn.id, removeState)
      .then(() => {
        toast("Túnel excluído.");
        location.hash = "/tuneis";
        onChanged();
      })
      .catch((e) => toast(errMsg(e), "error"))
      .finally(() => {
        setOpBusy(false);
        setDeleting(false);
      });
  };
  const adopt = () => {
    setOpBusy(true);
    api
      .importTunnel(vpn.id)
      .then(() => {
        toast("O painel agora gerencia este túnel.");
        onChanged();
      })
      .catch((e) => toast(errMsg(e), "error"))
      .finally(() => {
        setOpBusy(false);
        setAdopting(false);
      });
  };

  const reveal = async (what: "endpoint" | "key") => {
    if (show[what]) {
      setShow({ ...show, [what]: false });
      return;
    }
    try {
      const s = secrets ?? (await api.secrets(vpn.id));
      setSecrets(s);
      setShow({ ...show, [what]: true });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const canReveal = vpn.perms.reveal;
  const isWG = vpn.type === "wireguard";
  const local = vpn.tunnel_addrs.join(", ") || "—";
  const remote = vpn.routes.length ? vpn.routes.join(", ") : "—";

  return (
    <aside aria-label="Inspetor de túnel" className={cx(T.card, "xl:col-span-4 p-gutter-lg flex flex-col gap-gutter-lg xl:sticky xl:top-gutter-lg")}>
      <header className="flex flex-col gap-gutter-sm pb-gutter-md border-b border-light-outline-variant/40 dark:border-dark-outline-variant/40">
        <div className="flex items-center justify-between gap-gutter-sm">
          <span className={cx("font-body text-label-sm", T.muted)}>Inspetor do container</span>
          <StatusBadge status={vpn.status} />
        </div>
        <h2 className={cx("font-headline text-headline-sm break-words", T.text)}>{vpn.display_name}</h2>
        <p className={cx("font-mono text-mono-sm", T.muted)}>
          Engine {vpn.type} · podman: {vpn.container_name}
        </p>
        {vpn.status !== "active" && (
          <p
            className={cx(
              "font-body text-body-sm rounded px-gutter-sm py-gutter-xs",
              vpn.bucket === "degraded"
                ? "bg-warning-container text-on-warning-container dark:bg-dark-secondary-container dark:text-dark-on-secondary-container"
                : vpn.status === "stopped"
                  ? "bg-light-surface-container dark:bg-dark-surface-container-high " + T.muted
                  : "bg-light-error-container text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container",
            )}
          >
            {vpn.reason}
            {vpn.since && <span className="opacity-80"> · {ago(vpn.since)}</span>}
          </p>
        )}
      </header>

      {vpn.mfa && <MFACard compact item={{ vpn_id: vpn.id, display_name: vpn.display_name, container_name: vpn.container_name, mfa: vpn.mfa }} />}
      <dl className="flex flex-col gap-gutter-md">
        <DLRow label="Container Podman">{vpn.container_name}</DLRow>
        <DLRow label={isWG ? "Endpoint remoto" : "Gateway"}>
          <Secret
            value={secrets?.endpoint ?? ""}
            available={vpn.has_endpoint}
            shown={show.endpoint}
            canReveal={canReveal}
            label={isWG ? "endpoint remoto" : "gateway"}
            onToggle={() => reveal("endpoint")}
          />
        </DLRow>
        <DLRow label="IP no túnel">{local}</DLRow>
        <DLRow label="Sub-redes remotas">{remote}</DLRow>
        <DLRow label={isWG ? "MTU & Keepalive" : "Interface & MTU"}>
          {isWG
            ? `${vpn.mtu ? `${vpn.mtu} bytes` : "—"} · ${vpn.keepalive ? `${vpn.keepalive}s` : "off"}`
            : `${vpn.interfaces.join(", ") || "—"} · ${vpn.mtu ? `${vpn.mtu} bytes` : "—"}`}
        </DLRow>
        {isWG ? (
          <DLRow label="Último handshake" mono={false}>
            {vpn.handshake ? ago(vpn.handshake).replace(/^h/, "H") : "Nunca"}
          </DLRow>
        ) : (
          <DLRow label="No ar desde" mono={false}>
            {running && vpn.started_at ? `${fmtDateTime(vpn.started_at)} (${duration(vpn.started_at)})` : "—"}
          </DLRow>
        )}
        <DLRow label="Latência & perda">
          {ms(vpn.latency_ms)} · {vpn.loss_pct == null ? "—" : pct(vpn.loss_pct / 100, 1)}
          {vpn.probe_target && <span className={cx("block", T.muted)}>alvo {vpn.probe_target}</span>}
        </DLRow>
        <DLRow label="Tráfego (RX / TX)">
          {bps(vpn.rx_bps)} / {bps(vpn.tx_bps)}
        </DLRow>
        {isWG && (
          <DLRow label="Chave pública">
            <Secret
              value={secrets?.public_key ?? ""}
              available={vpn.has_public_key}
              shown={show.key}
              canReveal={canReveal}
              label="chave pública"
              onToggle={() => reveal("key")}
            />
          </DLRow>
        )}
        {vpn.ports.length > 0 && (
          <DLRow label="Port-forwards">
            {vpn.ports.map((p) => `${p.host_ip ? p.host_ip + ":" : ""}${p.host_port}→${p.container_port}/${p.protocol}`).join(", ")}
          </DLRow>
        )}
        {vpn.probe_error && (
          <DLRow label="Coleta" mono={false}>
            <span className={T.error}>{vpn.probe_error}</span>
          </DLRow>
        )}
      </dl>

      <div className="flex flex-col gap-gutter-sm pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
        {vpn.perms.power && (
          <Button variant="primary" icon="refresh" busy={busy} disabled={!running} onClick={onRestart} className="w-full">
            {isWG ? "Reiniciar handshake" : "Reconectar túnel"}
          </Button>
        )}
        {vpn.perms.edit && (
          <Button icon="tune" onClick={() => setEditing(true)} className="w-full">
            Editar parâmetros
          </Button>
        )}
        <Button variant="outline" icon="receipt_long" onClick={() => (location.hash = `/logs?tab=console&vpn=${vpn.id}`)} className="w-full">
          Ver logs ao vivo
        </Button>
        {admin && vpn.managed && (
          <Button icon="settings_ethernet" onClick={() => setConfiguring(true)} className="w-full">
            Editar configuração
          </Button>
        )}
        {admin && vpn.managed && (
          <Button variant="outline" icon="file_export" onClick={() => exportConfig(vpn, toast)} className="w-full">
            Exportar configuração
          </Button>
        )}
        {admin && !vpn.managed && vpn.status !== "missing" && (
          <Button icon="move_down" onClick={() => setAdopting(true)} className="w-full">
            Assumir gerenciamento
          </Button>
        )}
        {admin && vpn.managed && (
          <Button variant="danger" icon="delete_forever" onClick={() => setDeleting(true)} className="w-full">
            Excluir túnel
          </Button>
        )}
        {vpn.status === "missing" && me.access.settings && (
          <Button variant="danger" icon="delete" onClick={() => setForgetting(true)} className="w-full">
            Remover do painel
          </Button>
        )}
      </div>

      {editing && (
        <EditModal
          vpn={vpn}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            toast("Parâmetros salvos.");
            onChanged();
          }}
        />
      )}
      {configuring && (
        <TunnelEditor
          id={vpn.id}
          onClose={() => setConfiguring(false)}
          onSaved={() => {
            setConfiguring(false);
            toast("Configuração aplicada; container recriado.");
            onChanged();
          }}
        />
      )}
      {deleting && (
        <Modal
          title="Excluir túnel"
          onClose={() => !opBusy && setDeleting(false)}
          footer={
            <>
              <Button variant="outline" disabled={opBusy} onClick={() => setDeleting(false)}>
                Cancelar
              </Button>
              <Button variant="danger" icon="delete_forever" busy={opBusy} onClick={del}>
                Excluir
              </Button>
            </>
          }
        >
          <p className={cx("font-body text-body-md", T.muted)}>
            O container <span className="font-mono">{vpn.container_name}</span> e os secrets dele (senhas, chaves) serão apagados do Podman. Os eventos
            registrados são mantidos.
          </p>
          {vpn.type === "forti" && (
            <label className={cx("flex items-start gap-gutter-sm font-body text-body-md", T.text)}>
              <input type="checkbox" checked={removeState} onChange={(e) => setRemoveState(e.target.checked)} className="mt-1 rounded text-light-primary dark:text-dark-primary" />
              <span>
                Apagar também a sessão salva (volume de estado). Sem ela, a próxima conexão com este usuário pede login e MFA de novo.
              </span>
            </label>
          )}
        </Modal>
      )}
      {adopting && (
        <Modal
          title="Assumir gerenciamento"
          onClose={() => !opBusy && setAdopting(false)}
          footer={
            <>
              <Button variant="outline" disabled={opBusy} onClick={() => setAdopting(false)}>
                Cancelar
              </Button>
              <Button variant="primary" icon="move_down" busy={opBusy} onClick={adopt}>
                Assumir e recriar
              </Button>
            </>
          }
        >
          <p className={cx("font-body text-body-md", T.muted)}>
            O painel lê a configuração atual de <span className="font-mono">{vpn.container_name}</span> (variáveis, config montada, volume de sessão),
            grava senhas e chaves como Podman secrets e recria o container com reinício automático. O túnel cai por alguns segundos.
          </p>
          <Alert tone="warning">Depois, remova este serviço do compose para que ele não seja recriado por fora do painel.</Alert>
        </Modal>
      )}
      {forgetting && (
        <Modal
          title="Remover túnel do painel"
          onClose={() => setForgetting(false)}
          footer={
            <>
              <Button variant="outline" onClick={() => setForgetting(false)}>
                Cancelar
              </Button>
              <Button
                variant="danger"
                icon="delete"
                onClick={() =>
                  api
                    .forgetVPN(vpn.id)
                    .then(() => {
                      toast("Túnel removido do painel.");
                      location.hash = "/tuneis";
                      onChanged();
                    })
                    .catch((e) => toast(errMsg(e), "error"))
                    .finally(() => setForgetting(false))
                }
              >
                Remover
              </Button>
            </>
          }
        >
          <p className={cx("font-body text-body-md", T.muted)}>
            O container <span className="font-mono">{vpn.container_name}</span> não existe mais no Podman. O túnel sai da lista, dos perfis de acesso e
            das métricas; os eventos registrados são mantidos.
          </p>
        </Modal>
      )}
    </aside>
  );
}

function Secret({
  value,
  available,
  shown,
  canReveal,
  label,
  onToggle,
}: {
  value: string;
  available: boolean;
  shown: boolean;
  canReveal: boolean;
  label: string;
  onToggle: () => void;
}) {
  if (!available) return <>—</>;
  return (
    <span className="inline-flex items-center gap-gutter-xs justify-end">
      <span className="break-all">{shown ? value || "—" : "••••••••••••••"}</span>
      {canReveal ? (
        <button
          type="button"
          onClick={onToggle}
          aria-label={`${shown ? "Ocultar" : "Mostrar"} ${label}`}
          title={`${shown ? "Ocultar" : "Mostrar"} ${label}`}
          className={cx(
            "inline-flex items-center justify-center w-7 h-7 rounded shrink-0 hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change",
            T.muted,
          )}
        >
          <Icon name={shown ? "visibility_off" : "visibility"} className="text-title-md" />
        </button>
      ) : (
        <span title="Seu perfil não permite revelar endpoints e chaves" className={T.muted}>
          <Icon name="lock" className="text-title-md" />
        </span>
      )}
    </span>
  );
}

function EditModal({ vpn, onClose, onSaved }: { vpn: VPN; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(vpn.display_name);
  const [target, setTarget] = useState(vpn.latency_target);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api.updateVPN(vpn.id, { display_name: name, latency_target: target });
      onSaved();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Editar parâmetros"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" icon="save" busy={busy} onClick={save}>
            Salvar
          </Button>
        </>
      }
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Nome de exibição">
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field
        label="Alvo de latência"
        hint={
          <>
            IP ou host do lado remoto usado no ping de saúde. Vazio = automático
            {vpn.type === "snx" ? " (SNX_HEALTHCHECK_IP, se definido)" : ""}.
          </>
        }
      >
        <Input value={target} placeholder="ex.: 10.24.0.1" className="font-mono" onChange={(e) => setTarget(e.target.value)} />
      </Field>
      <p className={cx("font-body text-body-sm", T.muted)}>
        Credenciais, endpoints e chaves continuam nos arquivos de configuração montados no container.
      </p>
    </Modal>
  );
}

/** Baixa a configuração (sem segredos) de um túnel ou de todos os gerenciados. */
function exportConfig(vpn: VPN | undefined, toast: (msg: string, tone?: "error") => void) {
  const day = new Date().toISOString().slice(0, 10);
  (vpn ? api.exportTunnel(vpn.id) : api.exportTunnels())
    .then((data) => {
      downloadFile(vpn ? `vpnhub-${vpn.container_name}-${day}.json` : `vpnhub-tunnels-${day}.json`, JSON.stringify(data, null, 2) + "\n", "application/json");
      toast(`${data.tunnels.length} túnel(is) exportado(s), sem senhas nem chaves.`);
    })
    .catch((e) => toast(errMsg(e), "error"));
}
