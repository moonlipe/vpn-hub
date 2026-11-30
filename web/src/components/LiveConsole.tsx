import { useEffect, useRef, useState } from "react";
import { api, errMsg, logsURL, type VPN } from "../api";
import { Button, Icon, Select, T, cx } from "./ui";

const MAX_LINES = 5000;

interface Line {
  id: number;
  s: string;
  l: string;
}

function sourceLabel(s: string) {
  if (s === "container") return "Saída do container (stdout/stderr)";
  if (s === "forti-saml") return "openfortivpn SAML (daemon)";
  return `/var/log/vpn-hub/${s}`;
}

/** Console ao vivo (SSE) de um container ou arquivo de log. */
export function LiveConsole({ vpns, initialVPN }: { vpns: VPN[]; initialVPN?: number }) {
  const [vpnId, setVpnId] = useState<number | undefined>(initialVPN ?? vpns[0]?.id);
  const [sources, setSources] = useState<string[]>(["container"]);
  const [source, setSource] = useState("container");
  const [tail, setTail] = useState(200);
  const [lines, setLines] = useState<Line[]>([]);
  const [status, setStatus] = useState<"connecting" | "live" | "ended" | "error">("connecting");
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState("");
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const buffer = useRef<Line[]>([]);
  const seq = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    if (vpnId == null) return;
    setSource("container");
    api
      .logSources(vpnId)
      .then((r) => setSources(r.sources))
      .catch(() => setSources(["container"]));
  }, [vpnId]);

  useEffect(() => {
    if (vpnId == null) return;
    setLines([]);
    buffer.current = [];
    setStatus("connecting");
    setError("");
    const es = new EventSource(logsURL(vpnId, source, tail));
    let ended = false;
    es.addEventListener("open", () => setStatus("live"));
    es.addEventListener("line", (e) => {
      const d = JSON.parse((e as MessageEvent).data) as { s: string; l: string };
      buffer.current.push({ id: ++seq.current, ...d });
    });
    es.addEventListener("end", (e) => {
      ended = true;
      const d = JSON.parse((e as MessageEvent).data) as { error: string };
      setStatus(d.error ? "error" : "ended");
      if (d.error) setError(d.error);
      es.close();
    });
    es.onerror = () => {
      if (ended) return;
      // EventSource não expõe o status HTTP; consulta a rota para mostrar o motivo.
      es.close();
      setStatus("error");
      fetch(logsURL(vpnId, source, 0), { credentials: "same-origin" })
        .then(async (r) => {
          if (r.headers.get("content-type")?.includes("json")) setError((await r.json()).error ?? `HTTP ${r.status}`);
          else setError("Conexão com o stream encerrada.");
          r.body?.cancel();
        })
        .catch((err) => setError(errMsg(err)));
    };
    // Agrupa as linhas a cada 200 ms para não renderizar uma a uma.
    const flush = setInterval(() => {
      if (pausedRef.current || buffer.current.length === 0) return;
      const add = buffer.current;
      buffer.current = [];
      setLines((prev) => {
        const next = prev.concat(add);
        return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
      });
    }, 200);
    return () => {
      clearInterval(flush);
      es.close();
    };
  }, [vpnId, source, tail]);

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, follow]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  };

  const q = filter.trim().toLowerCase();
  const visible = q ? lines.filter((l) => l.l.toLowerCase().includes(q)) : lines;
  const vpn = vpns.find((v) => v.id === vpnId);

  const download = () => {
    const blob = new Blob([lines.map((l) => l.l).join("\n") + "\n"], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${vpn?.container_name ?? "vpn"}-${source}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  if (!vpns.length) return null;

  const statusChip = {
    connecting: ["Conectando", "bg-light-surface-container text-light-on-surface-variant dark:bg-dark-surface-container-high dark:text-dark-on-surface", "bg-light-outline dark:bg-dark-outline"],
    live: ["Ao vivo", "bg-success-container text-on-success-container dark:bg-dark-primary-container dark:text-dark-on-primary-container", "bg-success dark:bg-dark-primary animate-pulse"],
    ended: ["Encerrado", "bg-light-surface-container text-light-on-surface-variant dark:bg-dark-surface-container-high dark:text-dark-on-surface", "bg-light-outline dark:bg-dark-outline"],
    error: ["Erro", "bg-light-error-container text-light-on-error-container dark:bg-dark-error-container dark:text-dark-on-error-container", "bg-light-error dark:bg-dark-error"],
  }[status];

  return (
    <section className={cx(T.card, "p-gutter-lg flex flex-col gap-gutter-md")} aria-label="Console ao vivo">
      <div className="flex flex-col lg:flex-row lg:items-end gap-gutter-sm">
        <label className="flex flex-col gap-gutter-xs flex-1 min-w-0">
          <span className={cx("font-body text-label-md", T.text)}>Túnel</span>
          <Select value={vpnId} onChange={(e) => setVpnId(Number(e.target.value))}>
            {vpns.map((v) => (
              <option key={v.id} value={v.id}>
                {v.display_name} ({v.container_name})
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-gutter-xs flex-1 min-w-0">
          <span className={cx("font-body text-label-md", T.text)}>Fonte</span>
          <Select value={source} onChange={(e) => setSource(e.target.value)}>
            {sources.map((s) => (
              <option key={s} value={s}>
                {sourceLabel(s)}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-gutter-xs">
          <span className={cx("font-body text-label-md", T.text)}>Histórico</span>
          <Select value={tail} onChange={(e) => setTail(Number(e.target.value))}>
            {[50, 200, 500, 2000].map((n) => (
              <option key={n} value={n}>
                {n} linhas
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm">
          <span className={cx("inline-flex items-center gap-1.5 px-gutter-sm py-0.5 rounded-full font-body text-label-sm", statusChip[1])}>
            <span className={cx("w-1.5 h-1.5 rounded-full", statusChip[2])} />
            {statusChip[0]}
          </span>
          <span className={cx("font-mono text-mono-sm tabular-nums", T.muted)}>
            {visible.length}
            {q ? ` de ${lines.length}` : ""} linhas
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <div className="relative">
            <Icon name="filter_list" className={cx("text-title-md absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none", T.muted)} />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filtrar linhas..."
              aria-label="Filtrar linhas"
              className={cx(T.input, "pl-9 py-1.5 w-48")}
            />
          </div>
          <Button icon={paused ? "play_arrow" : "pause"} onClick={() => setPaused(!paused)}>
            {paused ? "Retomar" : "Pausar"}
          </Button>
          <Button icon="delete_sweep" onClick={() => setLines([])}>
            Limpar
          </Button>
          <Button icon="download" onClick={download} disabled={!lines.length}>
            Baixar
          </Button>
        </div>
      </div>

      {error && (
        <p className={cx("font-body text-body-sm", T.error)}>
          <Icon name="error" className="text-title-md mr-1" />
          {error}
        </p>
      )}

      <div className="relative">
        <div
          ref={box}
          onScroll={onScroll}
          role="log"
          aria-live="off"
          className="h-[60vh] min-h-80 overflow-auto rounded bg-light-surface-container-low dark:bg-dark-surface-container-lowest border border-light-outline-variant/50 dark:border-dark-outline-variant/50 p-gutter-md font-mono text-mono-sm leading-5"
        >
          {visible.length === 0 ? (
            <p className={T.muted}>{status === "connecting" ? "Conectando ao stream…" : "Nenhuma linha ainda."}</p>
          ) : (
            visible.map((l) => (
              <div key={l.id} className={cx("whitespace-pre-wrap break-all", l.s === "stderr" ? "text-light-secondary dark:text-dark-secondary" : T.text)}>
                {l.l || " "}
              </div>
            ))
          )}
        </div>
        {!follow && (
          <button
            type="button"
            onClick={() => setFollow(true)}
            className="absolute bottom-gutter-md right-gutter-lg inline-flex items-center gap-1 px-gutter-md py-gutter-xs rounded-full shadow-lg bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-body text-label-md"
          >
            <Icon name="arrow_downward" className="text-title-md" /> Seguir o final
          </button>
        )}
      </div>
    </section>
  );
}
