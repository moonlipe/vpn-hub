// Cliente da API do painel. Sessão por cookie HttpOnly (same-origin).

export type Engine = "forti" | "snx" | "wireguard" | "unknown";
export type Status = "active" | "degraded" | "connecting" | "offline" | "stopped" | "missing" | "unknown";
export type Bucket = "active" | "degraded" | "offline";
export type Severity = "info" | "warning" | "critical";

export interface Perms {
  power: boolean;
  edit: boolean;
  reveal: boolean;
  settings: boolean;
}

export interface User {
  id: number;
  username: string;
  display_name: string;
  email: string;
  is_admin: boolean;
  disabled: boolean;
  must_change_password: boolean;
  created_at: string;
}

export interface Me {
  user: User;
  access: { admin: boolean; settings: boolean; power: boolean; edit: boolean; reveal: boolean };
  profiles: string[];
  org: { name: string; subtitle: string };
}

export interface Port {
  host_ip?: string;
  host_port: number;
  container_port: number;
  protocol: string;
}

export interface MFA {
  kind: "pending" | "push" | "number" | "error";
  number?: string;
  message: string;
  at: string;
}

export interface VPN {
  id: number;
  display_name: string;
  container_name: string;
  type: Engine;
  perms: Perms;
  managed: boolean;
  mfa?: MFA;
  image?: string;
  ports: Port[];
  status: Status;
  bucket: Bucket;
  reason: string;
  since: string;
  container_state: string;
  started_at?: string;
  exit_code?: number;
  rx_bps: number;
  tx_bps: number;
  latency_ms: number | null;
  loss_pct: number | null;
  latency_target: string;
  probe_target: string;
  interfaces: string[];
  tunnel_addrs: string[];
  routes: string[];
  mtu: number;
  peers: number;
  keepalive: number;
  handshake?: string;
  has_endpoint: boolean;
  has_public_key: boolean;
  probed_at?: string;
  probe_error?: string;
}

export interface Secrets {
  endpoint: string;
  public_key: string;
  keys: Record<string, string>;
  peers: { iface: string; public_key: string; endpoint: string; allowed_ips: string[] }[];
}

export interface Event {
  id: number;
  ts: string;
  severity: Severity;
  kind: "system" | "podman" | "audit";
  action: string;
  vpn_id: number | null;
  vpn_type: string;
  source: string;
  actor: string;
  message: string;
  detail: string;
  ip: string;
}

export interface EventStats {
  today: number;
  critical_24h: number;
  warning_24h: number;
  starts_today: number;
  access_today: number;
}

export interface TrafficPoint {
  t: string;
  rx_bps: number;
  tx_bps: number;
}

export interface Summary {
  peak_bps: number;
  peak_at?: string;
  availability: number | null;
  latency_avg_ms: number | null;
}

export interface Dashboard {
  series: TrafficPoint[];
  bucket_seconds: number;
  since: string;
  today: Summary;
  last24h: Summary;
  sla_latency_ms: number;
}

export interface Profile {
  id: number;
  name: string;
  description: string;
  perms: Perms;
  all_vpns: boolean;
  vpn_ids: number[];
  member_ids: number[];
  updated_at: string;
}

export interface VPNRef {
  id: number;
  display_name: string;
  container_name: string;
  type: Engine;
}

export type UserRef = Pick<User, "id" | "username" | "display_name" | "email" | "is_admin" | "disabled">;

export interface Settings {
  org_name: string;
  org_subtitle: string;
  sla_latency_ms: number;
  sla_loss_pct: number;
  handshake_max_s: number;
  webhook_url: string;
  notify_warnings: boolean;
  auto_restart: boolean;
  auto_restart_min: number;
}

export interface Forward {
  host_port: number;
  remote_host: string;
  remote_port: number;
  /** só dentro da VPN: o socat escuta no container, sem publicar a porta no host */
  no_publish?: boolean;
}

export interface WGPeer {
  public_key: string;
  endpoint: string;
  allowed_ips: string;
  keepalive: number;
  has_psk: boolean;
}

export interface TunnelSpec {
  type?: string;
  forwards: Forward[];
  dns_servers: string;
  debug: boolean;
  state_volume?: string;
  forti?: {
    gateway: string;
    username: string;
    auth: "saml" | "password";
    trusted_cert: string;
    realm: string;
    set_dns: boolean;
    extra_args: string;
  };
  wireguard?: {
    address: string;
    dns: string;
    mtu: number;
    listen_port: number;
    public_key: string;
    peers: WGPeer[];
  };
  snx?: {
    server_name: string;
    login_type: string;
    username: string;
    routes: string[];
    healthcheck_ip: string;
    extra: string;
  };
}

export interface TunnelSecrets {
  password?: string;
  password_base64?: boolean;
  private_key?: string;
  generate_key?: boolean;
  psk?: Record<string, string>;
}

export interface TunnelConfig {
  id: number;
  container_name: string;
  display_name: string;
  latency_target: string;
  spec: TunnelSpec;
  has_password: boolean;
  has_private_key: boolean;
  image: string;
  bind_ip: string;
}

export interface TunnelInput {
  container_name?: string;
  display_name: string;
  latency_target: string;
  spec: TunnelSpec;
  secrets: TunnelSecrets;
}

/** Arquivo de exportação de túneis (nunca contém segredos). */
export interface ExportedTunnel {
  container_name: string;
  display_name: string;
  latency_target: string;
  spec: TunnelSpec;
  needs: { password: boolean; private_key: boolean; psk_peers: string[] };
}

export interface TunnelExport {
  format: "vpnhub-tunnels";
  version: number;
  exported_at: string;
  tunnels: ExportedTunnel[];
}

export interface PendingMFA {
  vpn_id: number;
  display_name: string;
  container_name: string;
  mfa: MFA;
}

export interface EventQuery {
  severity?: string;
  engine?: string;
  q?: string;
  vpn?: number;
  before?: number;
  limit?: number;
  hours?: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

// Disparado quando a sessão expira ou exige troca de senha, para o App reagir.
export const sessionEvents = new EventTarget();

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== "/api/auth/login") sessionEvents.dispatchEvent(new Event("expired"));
    if (data.code === "password_change_required") sessionEvents.dispatchEvent(new Event("password"));
    throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`, data.code);
  }
  return data as T;
}

function qs(params: Record<string, string | number | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const api = {
  me: () => request<Me>("GET", "/api/auth/me"),
  updateMe: (display_name: string, email: string) => request<void>("PATCH", "/api/auth/me", { display_name, email }),
  login: (username: string, password: string) => request<{ user: User }>("POST", "/api/auth/login", { username, password }),
  logout: () => request<void>("POST", "/api/auth/logout"),
  changePassword: (current_password: string, new_password: string) =>
    request<void>("POST", "/api/auth/password", { current_password, new_password }),

  vpns: () => request<{ vpns: VPN[]; podman_ok: boolean }>("GET", "/api/vpns"),
  vpn: (id: number) => request<VPN>("GET", `/api/vpns/${id}`),
  secrets: (id: number) => request<Secrets>("GET", `/api/vpns/${id}/secrets`),
  vpnAction: (id: number, action: "start" | "stop" | "restart") => request<void>("POST", `/api/vpns/${id}/${action}`),
  updateVPN: (id: number, patch: { display_name?: string; latency_target?: string }) =>
    request<void>("PATCH", `/api/vpns/${id}`, patch),
  forgetVPN: (id: number) => request<void>("DELETE", `/api/vpns/${id}`),
  logSources: (id: number) => request<{ sources: string[] }>("GET", `/api/vpns/${id}/logs/sources`),
  syncInventory: () => request<void>("POST", "/api/inventory/sync"),

  mfa: () => request<{ pending: PendingMFA[] }>("GET", "/api/mfa"),
  tunnelDefaults: () => request<{ image: string; bind_ip: string }>("GET", "/api/tunnels/defaults"),
  tunnel: (id: number) => request<TunnelConfig>("GET", `/api/tunnels/${id}`),
  createTunnel: (t: TunnelInput) => request<{ id: number }>("POST", "/api/tunnels", t),
  updateTunnel: (id: number, t: TunnelInput) => request<void>("PUT", `/api/tunnels/${id}`, t),
  deleteTunnel: (id: number, removeState: boolean) => request<void>("DELETE", `/api/tunnels/${id}${removeState ? "?state=1" : ""}`),
  importTunnel: (id: number) => request<void>("POST", `/api/tunnels/${id}/import`),
  exportTunnels: () => request<TunnelExport>("GET", "/api/tunnels/export"),
  exportTunnel: (id: number) => request<TunnelExport>("GET", `/api/tunnels/${id}/export`),

  dashboard: (range: string) => request<Dashboard>("GET", `/api/dashboard${qs({ range })}`),
  events: (q: EventQuery) =>
    request<{ events: Event[]; counts: Record<Severity, number>; stats: EventStats }>(
      "GET",
      `/api/events${qs(q as Record<string, string | number | undefined>)}`,
    ),

  profiles: () => request<{ profiles: Profile[]; vpns: VPNRef[]; users: UserRef[] }>("GET", "/api/profiles"),
  createProfile: (name: string, description: string) => request<Profile>("POST", "/api/profiles", { name, description }),
  saveProfile: (p: Profile) =>
    request<Profile>("PUT", `/api/profiles/${p.id}`, {
      name: p.name,
      description: p.description,
      perms: p.perms,
      all_vpns: p.all_vpns,
      vpn_ids: p.vpn_ids,
      member_ids: p.member_ids,
    }),
  deleteProfile: (id: number) => request<void>("DELETE", `/api/profiles/${id}`),

  users: () => request<{ users: (User & { profile_ids: number[] })[] }>("GET", "/api/users"),
  createUser: (u: {
    username: string;
    display_name: string;
    email: string;
    password: string;
    is_admin: boolean;
    profile_ids: number[];
  }) => request<User>("POST", "/api/users", u),
  updateUser: (
    id: number,
    patch: Partial<{
      display_name: string;
      email: string;
      is_admin: boolean;
      disabled: boolean;
      password: string;
      profile_ids: number[];
    }>,
  ) => request<User>("PATCH", `/api/users/${id}`, patch),
  deleteUser: (id: number) => request<void>("DELETE", `/api/users/${id}`),

  settings: () => request<Settings>("GET", "/api/settings"),
  saveSettings: (s: Settings) => request<Settings>("PUT", "/api/settings", s),
  testWebhook: (url: string) => request<void>("POST", "/api/settings/webhook-test", { url }),
  revokeSessions: () => request<{ revoked: number }>("POST", "/api/sessions/revoke"),
};

export function logsURL(id: number, source: string, tail: number) {
  return `/api/vpns/${id}/logs${qs({ source, tail })}`;
}

export function errMsg(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
