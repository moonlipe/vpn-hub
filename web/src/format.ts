import type { Bucket, Engine, Status } from "./api";

const nf1 = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });

/** bytes/s → "12,4 Mbps" (bits, como no design). */
export function bps(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec == null || !isFinite(bytesPerSec)) return "—";
  let v = bytesPerSec * 8;
  const units = ["bps", "Kbps", "Mbps", "Gbps", "Tbps"];
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v < 10 && i > 0 ? nf2.format(v) : nf1.format(v)} ${units[i]}`;
}

/** Rótulo curto para eixos: "12M", "3,4G". */
export function bpsShort(bytesPerSec: number): string {
  let v = bytesPerSec * 8;
  const units = ["", "K", "M", "G", "T"];
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v < 10 && v !== 0 ? nf1.format(v) : nf0.format(v)}${units[i]}`;
}

export function ms(v: number | null | undefined): string {
  if (v == null) return "—";
  return `${v < 10 ? nf1.format(v) : nf0.format(v)} ms`;
}

export function pct(frac: number | null | undefined, digits = 2): string {
  if (frac == null) return "—";
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: digits }).format(frac * 100)}%`;
}

export function num(v: number): string {
  return nf0.format(v);
}

const dtf = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" });
const tf = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const hm = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dm = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });

export const fmtDateTime = (s?: string) => (s ? dtf.format(new Date(s)) : "—");
export const fmtTime = (s: string) => tf.format(new Date(s));
export const fmtHM = (d: Date) => hm.format(d);
export const fmtDM = (d: Date) => dm.format(d);

export function isToday(s: string) {
  const d = new Date(s);
  const n = new Date();
  return d.toDateString() === n.toDateString();
}

/** "há 3 min", "há 2 h" */
export function ago(s?: string): string {
  if (!s) return "—";
  const sec = Math.max(0, (Date.now() - new Date(s).getTime()) / 1000);
  if (sec < 60) return `há ${Math.round(sec)} s`;
  if (sec < 3600) return `há ${Math.round(sec / 60)} min`;
  if (sec < 86400) return `há ${Math.round(sec / 3600)} h`;
  return `há ${Math.round(sec / 86400)} d`;
}

export function duration(s?: string): string {
  if (!s) return "—";
  const sec = Math.max(0, (Date.now() - new Date(s).getTime()) / 1000);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}min`;
  return `${m} min`;
}

export const engineLabel: Record<Engine | string, string> = {
  forti: "FortiGate",
  snx: "Check Point",
  wireguard: "WireGuard",
  unknown: "Desconhecido",
};

export const statusLabel: Record<Status, string> = {
  active: "Ativa",
  degraded: "Degradada",
  connecting: "Conectando",
  offline: "Offline",
  stopped: "Desligada",
  missing: "Ausente",
  unknown: "Sem dados",
};

export const bucketLabel: Record<Bucket, string> = { active: "Ativas", degraded: "Degradadas", offline: "Offline" };

export function initials(name: string): string {
  const parts = name.trim().split(/[\s._@-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function mask(s: string): string {
  if (!s) return "—";
  return "•".repeat(Math.min(16, Math.max(8, s.length / 2)));
}

/** Gera e baixa um CSV (separador ; para abrir direto no Excel pt-BR). */
export function downloadCSV(filename: string, header: string[], rows: (string | number)[][]) {
  const esc = (v: string | number) => {
    const s = String(v ?? "");
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = [header, ...rows].map((r) => r.map(esc).join(";")).join("\r\n");
  downloadFile(filename, "\ufeff" + body, "text/csv;charset=utf-8");
}

/** Baixa um conteúdo gerado no navegador como arquivo. */
export function downloadFile(filename: string, content: BlobPart, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
