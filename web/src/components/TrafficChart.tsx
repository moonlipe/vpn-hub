// Tráfego consolidado RX/TX. Cores: primary (RX) e passo da rampa terciária (TX),
// validadas com o validate_palette do skill de dataviz; TX também é tracejada
// (codificação secundária), e há legenda e visão em tabela.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TrafficPoint } from "../api";
import { bps, bpsShort, fmtDM, fmtHM } from "../format";
import { T, cx } from "./ui";

const H = 220;
const PAD = { top: 12, right: 12, bottom: 26, left: 48 };

/** Topo do eixo em bytes/s: 4 divisões de passo "redondo" em bits (1, 2, 5 × 10ⁿ). */
function niceMax(v: number) {
  const bits = Math.max(v * 8, 1000) / 4;
  const exp = Math.pow(10, Math.floor(Math.log10(bits)));
  const f = bits / exp;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
  return (step * 4) / 8;
}

export function TrafficChart({
  series,
  since,
  bucketSeconds,
  showTable,
}: {
  series: TrafficPoint[];
  since: string;
  bucketSeconds: number;
  showTable: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const t0 = new Date(since).getTime();
  const t1 = Date.now();
  const multiDay = t1 - t0 > 36 * 3600e3;
  const pts = useMemo(() => series.map((p) => ({ ...p, ts: new Date(p.t).getTime() })), [series]);
  const max = niceMax(Math.max(0, ...pts.map((p) => Math.max(p.rx_bps, p.tx_bps))));
  const iw = width - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const x = (ts: number) => PAD.left + ((ts - t0) / (t1 - t0)) * iw;
  const y = (v: number) => PAD.top + ih - (v / max) * ih;

  // Quebra a linha onde faltam coletas (painel ou túneis fora do ar).
  const segments = useMemo(() => {
    const segs: (typeof pts)[] = [];
    let cur: typeof pts = [];
    for (const p of pts) {
      const prev = cur[cur.length - 1];
      if (prev && p.ts - prev.ts > bucketSeconds * 1500) {
        segs.push(cur);
        cur = [];
      }
      cur.push(p);
    }
    if (cur.length) segs.push(cur);
    return segs;
  }, [pts, bucketSeconds]);

  const line = (seg: typeof pts, key: "rx_bps" | "tx_bps") =>
    seg.map((p, i) => `${i ? "L" : "M"}${x(p.ts).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");
  const area = (seg: typeof pts) =>
    seg.length < 2
      ? ""
      : `${line(seg, "rx_bps")}L${x(seg[seg.length - 1].ts).toFixed(1)},${y(0)}L${x(seg[0].ts).toFixed(1)},${y(0)}Z`;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const xTicks = useMemo(() => {
    const n = width < 520 ? 4 : 6;
    return Array.from({ length: n + 1 }, (_, i) => t0 + ((t1 - t0) * i) / n);
  }, [t0, t1, width]);
  const fmtX = (ts: number) => (multiDay ? fmtDM(new Date(ts)) : fmtHM(new Date(ts)));

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pts.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    let best = 0;
    let bd = Infinity;
    pts.forEach((p, i) => {
      const d = Math.abs(x(p.ts) - px);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    setHover(bd < 40 ? best : null);
  };

  const hp = hover != null ? pts[hover] : null;

  if (showTable) {
    return (
      <div className="max-h-80 overflow-auto rounded border border-light-outline-variant/60 dark:border-dark-outline-variant/60">
        <table className="w-full text-left border-collapse">
          <caption className="sr-only">Tráfego consolidado por intervalo</caption>
          <thead className="sticky top-0">
            <tr className={T.theadRow}>
              <th scope="col" className={cx(T.th, "pl-gutter-md")}>Intervalo</th>
              <th scope="col" className={cx(T.th, "text-right")}>Entrada (RX)</th>
              <th scope="col" className={cx(T.th, "text-right pr-gutter-md")}>Saída (TX)</th>
            </tr>
          </thead>
          <tbody className={cx("divide-y", T.divide)}>
            {pts.length === 0 && (
              <tr>
                <td colSpan={3} className={cx("py-gutter-md text-center font-body text-body-md", T.muted)}>
                  Sem coletas no período.
                </td>
              </tr>
            )}
            {[...pts].reverse().map((p) => (
              <tr key={p.ts}>
                <td className={cx("py-2 pl-gutter-md font-mono text-mono-sm", T.text)}>
                  {multiDay ? `${fmtDM(new Date(p.ts))} ` : ""}
                  {fmtHM(new Date(p.ts))}
                </td>
                <td className={cx("py-2 px-gutter-xs text-right font-mono text-mono-sm tabular-nums", T.text)}>{bps(p.rx_bps)}</td>
                <td className={cx("py-2 pr-gutter-md text-right font-mono text-mono-sm tabular-nums", T.text)}>{bps(p.tx_bps)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div ref={wrap} className="relative w-full">
      <svg
        viewBox={`0 0 ${width} ${H}`}
        width="100%"
        height={H}
        role="img"
        aria-label="Gráfico de tráfego de entrada e saída"
        className="overflow-visible touch-none select-none"
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <g className="text-light-outline-variant/50 dark:text-dark-outline-variant/50" stroke="currentColor" strokeDasharray="4 4" strokeWidth={1}>
          {yTicks.map((v) => (
            <line key={v} x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} />
          ))}
        </g>
        <g className={cx("font-mono text-mono-sm", T.muted)} fill="currentColor">
          {yTicks.map((v) => (
            <text key={v} x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
              {bpsShort(v)}
            </text>
          ))}
          {xTicks.map((t, i) => (
            <text key={t} x={x(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}>
              {fmtX(t)}
            </text>
          ))}
        </g>

        {segments.map((seg, i) => (
          <g key={i}>
            <path d={area(seg)} className="fill-light-primary/15 dark:fill-dark-primary/15" />
            <path
              d={line(seg, "rx_bps")}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              className="stroke-light-primary dark:stroke-dark-primary"
            />
            <path
              d={line(seg, "tx_bps")}
              fill="none"
              strokeWidth={2}
              strokeDasharray="6 4"
              strokeLinejoin="round"
              strokeLinecap="round"
              className="stroke-light-chart-tx dark:stroke-dark-chart-tx"
            />
            {seg.length === 1 && (
              <>
                <circle cx={x(seg[0].ts)} cy={y(seg[0].rx_bps)} r={4} className="fill-light-primary dark:fill-dark-primary" />
                <circle cx={x(seg[0].ts)} cy={y(seg[0].tx_bps)} r={4} className="fill-light-chart-tx dark:fill-dark-chart-tx" />
              </>
            )}
          </g>
        ))}

        {hp && (
          <g pointerEvents="none">
            <line
              x1={x(hp.ts)}
              x2={x(hp.ts)}
              y1={PAD.top}
              y2={PAD.top + ih}
              strokeWidth={1}
              className="stroke-light-outline dark:stroke-dark-outline"
            />
            <circle
              cx={x(hp.ts)}
              cy={y(hp.rx_bps)}
              r={5}
              strokeWidth={2}
              className="fill-light-primary dark:fill-dark-primary stroke-light-surface-container-lowest dark:stroke-dark-surface-container-low"
            />
            <circle
              cx={x(hp.ts)}
              cy={y(hp.tx_bps)}
              r={5}
              strokeWidth={2}
              className="fill-light-chart-tx dark:fill-dark-chart-tx stroke-light-surface-container-lowest dark:stroke-dark-surface-container-low"
            />
          </g>
        )}
      </svg>

      {pts.length === 0 && (
        <div className={cx("absolute inset-0 flex items-center justify-center font-body text-body-md", T.muted)}>
          Ainda não há coletas neste período.
        </div>
      )}

      {hp && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container-high shadow-lg px-gutter-md py-gutter-sm flex flex-col gap-1 min-w-44"
          style={{
            left: Math.min(Math.max(x(hp.ts) + 12, 0), width - 190),
            top: 8,
          }}
        >
          <span className={cx("font-mono text-mono-sm", T.muted)}>
            {multiDay ? `${fmtDM(new Date(hp.ts))} ` : ""}
            {fmtHM(new Date(hp.ts))}
          </span>
          <TipRow swatch="bg-light-primary dark:bg-dark-primary" label="Entrada (RX)" value={bps(hp.rx_bps)} />
          <TipRow swatch="bg-light-chart-tx dark:bg-dark-chart-tx" label="Saída (TX)" value={bps(hp.tx_bps)} />
        </div>
      )}
    </div>
  );
}

function TipRow({ swatch, label, value }: { swatch: string; label: string; value: string }) {
  return (
    <span className="flex items-center justify-between gap-gutter-md">
      <span className={cx("inline-flex items-center gap-gutter-xs font-body text-label-md", T.muted)}>
        <span className={cx("w-2.5 h-2.5 rounded-full", swatch)} />
        {label}
      </span>
      <span className={cx("font-mono text-mono-md tabular-nums", T.text)}>{value}</span>
    </span>
  );
}

export function TrafficLegend() {
  return (
    <div className="flex items-center gap-gutter-md">
      <span className="inline-flex items-center gap-gutter-xs">
        <svg width="18" height="10" aria-hidden="true">
          <line x1="1" y1="5" x2="17" y2="5" strokeWidth="2" strokeLinecap="round" className="stroke-light-primary dark:stroke-dark-primary" />
        </svg>
        <span className={cx("font-body text-label-md", T.muted)}>Entrada (RX)</span>
      </span>
      <span className="inline-flex items-center gap-gutter-xs">
        <svg width="18" height="10" aria-hidden="true">
          <line x1="1" y1="5" x2="17" y2="5" strokeWidth="2" strokeDasharray="5 3" className="stroke-light-chart-tx dark:stroke-dark-chart-tx" />
        </svg>
        <span className={cx("font-body text-label-md", T.muted)}>Saída (TX)</span>
      </span>
    </div>
  );
}
