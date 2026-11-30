import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errMsg, type Event, type EventStats, type Severity, type VPN } from "../api";
import { useApp, usePoll } from "../app-context";
import { LiveConsole } from "../components/LiveConsole";
import { ThemeToggle } from "../components/ThemeToggle";
import { useVPNActions } from "../components/useVPNActions";
import {
  Alert,
  Button,
  Card,
  DLRow,
  Empty,
  FilterChip,
  PageHeader,
  SearchInput,
  Segmented,
  Select,
  SeverityBadge,
  Spinner,
  T,
  cx,
} from "../components/ui";
import { downloadCSV, engineLabel, fmtDateTime, fmtTime, isToday } from "../format";

const kindLabel: Record<Event["kind"], string> = { system: "Monitor", podman: "Podman", audit: "Auditoria" };

function useQuery() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  return { tab: q.get("tab"), vpn: q.get("vpn") ? Number(q.get("vpn")) : undefined };
}

export function Logs() {
  const initial = useQuery();
  const [tab, setTab] = useState<"events" | "console">(initial.tab === "console" ? "console" : "events");
  const [vpns, setVpns] = useState<VPN[]>([]);
  useEffect(() => {
    api
      .vpns()
      .then((r) => setVpns(r.vpns))
      .catch(() => {});
  }, []);

  const changeTab = (t: "events" | "console") => {
    setTab(t);
    history.replaceState(null, "", t === "console" ? "#/logs?tab=console" : "#/logs");
  };

  return (
    <>
      <PageHeader title="Logs & Auditoria" description="Eventos dos túneis, do Podman e ações de usuários, com console ao vivo dos containers.">
        <ThemeToggle />
      </PageHeader>
      <div>
        <Segmented
          label="Visualização"
          value={tab}
          onChange={changeTab}
          options={[
            { value: "events", label: "Eventos" },
            { value: "console", label: "Console ao vivo" },
          ]}
        />
      </div>
      {tab === "events" ? (
        <Events vpns={vpns} />
      ) : vpns.length ? (
        <LiveConsole vpns={vpns} initialVPN={initial.vpn} />
      ) : (
        <Card>
          <Empty icon="terminal" title="Nenhum túnel disponível">
            Não há containers de VPN visíveis para o seu perfil.
          </Empty>
        </Card>
      )}
    </>
  );
}

function Events({ vpns }: { vpns: VPN[] }) {
  const { me } = useApp();
  const [events, setEvents] = useState<Event[] | null>(null);
  const [stats, setStats] = useState<EventStats | null>(null);
  const [counts, setCounts] = useState<Record<Severity, number>>({ info: 0, warning: 0, critical: 0 });
  const [severity, setSeverity] = useState<Severity | "">("");
  const [engine, setEngine] = useState("");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const PAGE = 100;

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(t);
  }, [query]);

  const fetchPage = useCallback(
    (before?: number) => api.events({ severity, engine, q: debounced, before, limit: PAGE }),
    [severity, engine, debounced],
  );

  // Atualiza a primeira página periodicamente, preservando as páginas já carregadas.
  usePoll(
    () => {
      fetchPage()
        .then((r) => {
          setStats(r.stats);
          setCounts(r.counts);
          setEvents((prev) => {
            if (!prev || prev.length <= PAGE) {
              setMore(r.events.length === PAGE);
              return r.events;
            }
            const newest = prev[0]?.id ?? 0;
            return [...r.events.filter((e) => e.id > newest), ...prev];
          });
          setError("");
        })
        .catch((e) => setError(errMsg(e)));
    },
    15000,
    [fetchPage],
  );

  useEffect(() => {
    setEvents(null);
    setSelectedId(null);
  }, [fetchPage]);

  const loadMore = () => {
    if (!events?.length) return;
    setLoadingMore(true);
    fetchPage(events[events.length - 1].id)
      .then((r) => {
        setEvents([...events, ...r.events]);
        setMore(r.events.length === PAGE);
      })
      .catch((e) => setError(errMsg(e)))
      .finally(() => setLoadingMore(false));
  };

  const vpnById = useMemo(() => new Map(vpns.map((v) => [v.id, v])), [vpns]);
  const reload = () => fetchPage().then((r) => setEvents(r.events));
  const { run, busy, dialog } = useVPNActions(() => void reload());

  const list = events ?? [];
  const selected = list.find((e) => e.id === selectedId) ?? list[0];
  const total = counts.info + counts.warning + counts.critical;

  const exportCSV = () =>
    downloadCSV(
      `eventos-${new Date().toISOString().slice(0, 10)}.csv`,
      ["Data/hora", "Severidade", "Tipo", "Ação", "Container/Módulo", "Engine", "Ator", "IP", "Evento", "Detalhe"],
      list.map((e) => [fmtDateTime(e.ts), e.severity, kindLabel[e.kind], e.action, e.source, e.vpn_type, e.actor, e.ip, e.message, e.detail]),
    );

  return (
    <>
      <section aria-label="Indicadores de eventos" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-gutter-lg">
        <Stat title="Eventos hoje" value={stats?.today} sub="Monitor, Podman e auditoria" />
        <Stat title="Erros críticos" value={stats?.critical_24h} sub="Últimas 24 horas" tone={stats?.critical_24h ? "error" : undefined} />
        <Stat title="Reinícios Podman" value={stats?.starts_today} sub="Starts e restarts hoje" />
        <Stat title="Ações de acesso" value={stats?.access_today} sub={me.access.settings ? "Usuários, perfis e revelações hoje" : "Revelações de chaves hoje"} />
      </section>

      {error && <Alert>{error}</Alert>}

      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-gutter-md">
        <div className="flex flex-wrap items-center gap-gutter-sm" role="group" aria-label="Filtrar por severidade">
          <FilterChip active={severity === ""} onClick={() => setSeverity("")}>
            Todos ({total})
          </FilterChip>
          <FilterChip active={severity === "critical"} onClick={() => setSeverity("critical")}>
            Crítico ({counts.critical})
          </FilterChip>
          <FilterChip active={severity === "warning"} onClick={() => setSeverity("warning")}>
            Alerta ({counts.warning})
          </FilterChip>
          <FilterChip active={severity === "info"} onClick={() => setSeverity("info")}>
            Info ({counts.info})
          </FilterChip>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <SearchInput value={query} onChange={setQuery} placeholder="Buscar evento, container ou ator..." />
          <label className="flex items-center gap-gutter-sm">
            <span className={cx("font-body text-label-md", T.muted)}>Origem</span>
            <Select value={engine} onChange={(e) => setEngine(e.target.value)} className="py-1.5">
              <option value="">Todas</option>
              <option value="wireguard">WireGuard</option>
              <option value="forti">FortiGate</option>
              <option value="snx">Check Point</option>
              {me.access.settings && <option value="panel">Painel (sem túnel)</option>}
            </Select>
          </label>
          <Button icon="download" onClick={exportCSV} disabled={!list.length}>
            Exportar logs
          </Button>
        </div>
      </div>

      <section className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-lg items-start">
        <div className={cx(T.card, "xl:col-span-8 overflow-hidden")}>
          {events === null ? (
            <Spinner />
          ) : list.length === 0 ? (
            <Empty icon="receipt_long" title="Nenhum evento encontrado">
              Ajuste os filtros ou a busca.
            </Empty>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className={T.theadRow}>
                      <th scope="col" className={cx(T.th, "pl-gutter-md")}>Horário</th>
                      <th scope="col" className={T.th}>Severidade</th>
                      <th scope="col" className={T.th}>Container / Módulo</th>
                      <th scope="col" className={T.th}>Evento</th>
                      <th scope="col" className={cx(T.th, "pr-gutter-md")}>Engine / Ator</th>
                    </tr>
                  </thead>
                  <tbody className={cx("divide-y", T.divide)}>
                    {list.map((e) => {
                      const sel = selected?.id === e.id;
                      return (
                        <tr
                          key={e.id}
                          onClick={() => setSelectedId(e.id)}
                          aria-selected={sel}
                          className={cx("cursor-pointer transition-colors duration-state-change", sel ? T.rowSelected : T.rowHover)}
                        >
                          <td className={cx("py-3 pl-gutter-md pr-gutter-xs font-mono text-mono-sm tabular-nums whitespace-nowrap", T.text)}>
                            {isToday(e.ts) ? fmtTime(e.ts) : fmtDateTime(e.ts)}
                          </td>
                          <td className="py-3 px-gutter-xs whitespace-nowrap">
                            <SeverityBadge sev={e.severity} />
                          </td>
                          <td className={cx("py-3 px-gutter-xs font-mono text-mono-sm whitespace-nowrap", T.text)}>{e.source || "painel"}</td>
                          <td className={cx("py-3 px-gutter-xs font-body text-body-md min-w-48", T.text)}>
                            {e.message}
                            {e.detail && <span className={cx("block font-body text-body-sm truncate max-w-md", T.muted)}>{e.detail.split("\n")[0]}</span>}
                          </td>
                          <td className={cx("py-3 pl-gutter-xs pr-gutter-md font-mono text-mono-sm whitespace-nowrap", T.muted)}>
                            {e.kind === "audit" ? e.actor || "—" : `${kindLabel[e.kind].toLowerCase()}: ${e.vpn_type || "—"}`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {more && (
                <div className="flex justify-center p-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
                  <Button variant="ghost" icon="expand_more" busy={loadingMore} onClick={loadMore}>
                    Carregar mais
                  </Button>
                </div>
              )}
            </>
          )}
        </div>

        {selected && <EventInspector ev={selected} vpn={selected.vpn_id ? vpnById.get(selected.vpn_id) : undefined} busy={busy} run={run} />}
      </section>
      {dialog}
    </>
  );
}

function EventInspector({
  ev,
  vpn,
  busy,
  run,
}: {
  ev: Event;
  vpn?: VPN;
  busy: number | null;
  run: (v: VPN, a: "start" | "stop" | "restart") => void;
}) {
  const { toast } = useApp();
  const payload = JSON.stringify(
    {
      ts: ev.ts,
      severity: ev.severity,
      kind: ev.kind,
      action: ev.action,
      source: ev.source || "painel",
      engine: ev.vpn_type || undefined,
      actor: ev.actor || undefined,
      ip: ev.ip || undefined,
      message: ev.message,
      detail: ev.detail || undefined,
    },
    null,
    2,
  );
  const copy = () =>
    navigator.clipboard
      .writeText(payload)
      .then(() => toast("Registro copiado."))
      .catch(() => toast("Não foi possível copiar.", "error"));

  return (
    <aside aria-label="Detalhes do registro" className={cx(T.card, "xl:col-span-4 p-gutter-lg flex flex-col gap-gutter-lg xl:sticky xl:top-gutter-lg")}>
      <header className="flex flex-col gap-gutter-sm pb-gutter-md border-b border-light-outline-variant/40 dark:border-dark-outline-variant/40">
        <div className="flex items-center justify-between gap-gutter-sm">
          <span className={cx("font-body text-label-sm", T.muted)}>Detalhes do evento</span>
          <SeverityBadge sev={ev.severity} />
        </div>
        <h2 className={cx("font-headline text-headline-sm break-all", T.text)}>{ev.source || "painel"}</h2>
        <p className={cx("font-body text-body-sm", T.muted)}>{ev.message}</p>
      </header>
      <dl className="flex flex-col gap-gutter-md">
        <DLRow label="Horário">{fmtDateTime(ev.ts)}</DLRow>
        <DLRow label="Engine / Ator">
          {ev.kind === "audit" ? `usuário: ${ev.actor || "—"}` : `${kindLabel[ev.kind].toLowerCase()}: ${engineLabel[ev.vpn_type] ?? (ev.vpn_type || "—")}`}
        </DLRow>
        <DLRow label="Origem / Endpoint">{ev.ip || (ev.kind === "audit" ? "—" : "local")}</DLRow>
        <DLRow label="Ação">{ev.action}</DLRow>
      </dl>
      <div className="flex flex-col gap-gutter-xs">
        <span className={cx("font-body text-label-sm", T.muted)}>Registro técnico</span>
        <pre className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container border border-light-outline-variant/50 dark:border-dark-outline-variant/50 font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface whitespace-pre-wrap break-all max-h-72 overflow-auto">
          {payload}
        </pre>
      </div>
      <div className="flex flex-col gap-gutter-sm pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
        {vpn?.perms.power && (
          <Button variant="primary" icon="refresh" busy={busy === vpn.id} onClick={() => run(vpn, vpn.container_state === "running" ? "restart" : "start")} className="w-full">
            {vpn.container_state === "running" ? "Reiniciar container" : "Ligar container"}
          </Button>
        )}
        {vpn && (
          <Button variant="outline" icon="terminal" onClick={() => (location.hash = `/logs?tab=console&vpn=${vpn.id}`)} className="w-full">
            Abrir console do container
          </Button>
        )}
        <Button icon="content_copy" onClick={copy} className="w-full">
          Copiar registro
        </Button>
      </div>
    </aside>
  );
}

function Stat({ title, value, sub, tone }: { title: string; value?: number; sub: string; tone?: "error" }) {
  return (
    <article className={cx(T.card, "p-gutter-lg flex flex-col gap-gutter-sm")}>
      <h2 className={cx("font-body text-label-md", T.muted)}>{title}</h2>
      <p className={cx("font-headline text-headline-lg tabular-nums", tone === "error" ? T.error : T.text)}>{value ?? "—"}</p>
      <p className={cx("font-body text-body-sm", T.muted)}>{sub}</p>
    </article>
  );
}
