import { useEffect, useState, type ReactNode } from "react";
import { api, errMsg, type Engine, type ExportedTunnel, type Forward, type TunnelConfig, type TunnelInput, type TunnelSpec, type WGPeer } from "../api";
import { engineLabel } from "../format";
import { PermToggle } from "./PermToggle";
import { Alert, Button, Field, Icon, IconButton, Input, Modal, Segmented, Select, Spinner, T, cx } from "./ui";

type Kind = Exclude<Engine, "unknown">;

const engines: { kind: Kind; icon: string; title: string; description: string }[] = [
  { kind: "forti", icon: "shield_lock", title: "FortiGate", description: "openfortivpn com SAML/MFA ou usuário e senha" },
  { kind: "wireguard", icon: "vpn_key", title: "WireGuard", description: "Túnel wg-quick com um ou mais peers" },
  { kind: "snx", icon: "lan", title: "Check Point", description: "snx-rs com senha ou SAML" },
];

function emptySpec(kind: Kind): TunnelSpec {
  const base: TunnelSpec = { forwards: [], dns_servers: "", debug: false };
  if (kind === "forti")
    return { ...base, forti: { gateway: "", username: "", auth: "saml", trusted_cert: "", realm: "", set_dns: true, extra_args: "" } };
  if (kind === "wireguard")
    return {
      ...base,
      wireguard: { address: "", dns: "", mtu: 0, listen_port: 0, public_key: "", peers: [{ public_key: "", endpoint: "", allowed_ips: "", keepalive: 25, has_psk: false }] },
    };
  return { ...base, snx: { server_name: "", login_type: "vpn_Username_Password", username: "", routes: [], healthcheck_ip: "", extra: "" } };
}

/** Garante listas (o backend pode mandar null em specs antigas). */
function fill(spec: TunnelSpec): TunnelSpec {
  return {
    ...spec,
    forwards: spec.forwards ?? [],
    wireguard: spec.wireguard && { ...spec.wireguard, peers: spec.wireguard.peers ?? [] },
    snx: spec.snx && { ...spec.snx, routes: spec.snx.routes ?? [] },
  };
}

function kindOf(spec: TunnelSpec): Kind {
  return spec.forti ? "forti" : spec.wireguard ? "wireguard" : "snx";
}

/** Lê um wg-quick .conf colado (a chave privada vai direto para o campo de segredo). */
function parseWGConf(txt: string): { spec: NonNullable<TunnelSpec["wireguard"]>; privateKey: string; psk: Record<string, string> } | null {
  const spec: NonNullable<TunnelSpec["wireguard"]> = { address: "", dns: "", mtu: 0, listen_port: 0, public_key: "", peers: [] };
  let privateKey = "";
  const psk: Record<string, string> = {};
  let section = "";
  let peer: WGPeer | null = null;
  let peerPSK = "";
  const flush = () => {
    if (peer) {
      if (peerPSK) {
        peer.has_psk = true;
        psk[peer.public_key] = peerPSK;
      }
      spec.peers.push(peer);
    }
    peer = null;
    peerPSK = "";
  };
  const join = (a: string, b: string) => (a ? `${a}, ${b}` : b);
  for (const raw of txt.split("\n")) {
    const line = raw.replace(/[#;].*$/, "").trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      flush();
      section = line.replace(/[[\]\s]/g, "").toLowerCase();
      if (section === "peer") peer = { public_key: "", endpoint: "", allowed_ips: "", keepalive: 0, has_psk: false };
      continue;
    }
    const i = line.indexOf("=");
    if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    if (section === "interface") {
      if (k === "privatekey") privateKey = v;
      else if (k === "address") spec.address = join(spec.address, v);
      else if (k === "dns") spec.dns = join(spec.dns, v);
      else if (k === "mtu") spec.mtu = Number(v) || 0;
      else if (k === "listenport") spec.listen_port = Number(v) || 0;
    } else if (section === "peer" && peer) {
      const p = peer as WGPeer;
      if (k === "publickey") p.public_key = v;
      else if (k === "presharedkey") peerPSK = v;
      else if (k === "endpoint") p.endpoint = v;
      else if (k === "allowedips") p.allowed_ips = join(p.allowed_ips, v);
      else if (k === "persistentkeepalive") p.keepalive = Number(v) || 0;
    }
  }
  flush();
  if (!privateKey && !spec.peers.length) return null;
  return { spec, privateKey, psk };
}

/** Prepara um túnel vindo de um arquivo de exportação para o formulário de criação. */
function fromExport(t: ExportedTunnel): TunnelSpec {
  const spec = fill({ ...t.spec, state_volume: undefined });
  // A chave pública desta ponta muda se a privada for nova; a original aparece no aviso.
  if (spec.wireguard) spec.wireguard = { ...spec.wireguard, public_key: "" };
  return spec;
}

export function TunnelEditor({
  id,
  initial,
  title: titleOverride,
  cancelLabel = "Cancelar",
  onClose,
  onSaved,
}: {
  id?: number;
  /** Pré-preenche a criação com um túnel de um arquivo exportado (segredos ficam em branco). */
  initial?: ExportedTunnel;
  title?: string;
  cancelLabel?: string;
  onClose: () => void;
  onSaved: (id: number) => void;
}) {
  const editing = id != null;
  const [loaded, setLoaded] = useState<TunnelConfig | null>(null);
  const [defaults, setDefaults] = useState<{ image: string; bind_ip: string } | null>(null);
  const [kind, setKind] = useState<Kind | null>(initial ? kindOf(initial.spec) : null);
  const [name, setName] = useState(initial?.container_name ?? "");
  const [display, setDisplay] = useState(initial?.display_name ?? "");
  const [target, setTarget] = useState(initial?.latency_target ?? "");
  const [spec, setSpec] = useState<TunnelSpec | null>(initial ? fromExport(initial) : null);
  const [password, setPassword] = useState("");
  const [pwB64, setPwB64] = useState(false);
  const [privateKey, setPrivateKey] = useState("");
  // Ao importar, sugere colar a chave antiga: uma chave nova quebra o peer remoto.
  const [genKey, setGenKey] = useState(!initial?.needs.private_key);
  const [psk, setPSK] = useState<Record<string, string>>({});
  const [importing, setImporting] = useState(false);
  const [confText, setConfText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (id == null) {
      api.tunnelDefaults().then(setDefaults).catch(() => {});
      return;
    }
    api
      .tunnel(id)
      .then((c) => {
        setLoaded(c);
        setDefaults({ image: c.image, bind_ip: c.bind_ip });
        setKind(kindOf(c.spec));
        setName(c.container_name);
        setDisplay(c.display_name);
        setTarget(c.latency_target);
        setSpec(fill(c.spec));
        setGenKey(false);
      })
      .catch((e) => setError(errMsg(e)));
  }, [id]);

  const pick = (k: Kind) => {
    setKind(k);
    setSpec(emptySpec(k));
    setError("");
  };

  const save = async () => {
    if (!spec || !kind) return;
    setBusy(true);
    setError("");
    const input: TunnelInput = {
      container_name: editing ? undefined : name.trim(),
      display_name: display.trim() || name.trim(),
      latency_target: target.trim(),
      spec,
      secrets: {
        password: password || undefined,
        password_base64: kind === "snx" && password && pwB64 ? true : undefined,
        private_key: kind === "wireguard" && !genKey ? privateKey.trim() || undefined : undefined,
        generate_key: kind === "wireguard" && genKey && !editing ? true : undefined,
        psk: Object.keys(psk).length ? psk : undefined,
      },
    };
    try {
      if (editing) {
        await api.updateTunnel(id, input);
        onSaved(id);
      } else {
        const r = await api.createTunnel(input);
        onSaved(r.id);
      }
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  const applyConf = () => {
    const r = parseWGConf(confText);
    if (!r) {
      setError("Não reconheci um arquivo .conf do WireGuard.");
      return;
    }
    setSpec((s) => ({ ...(s ?? emptySpec("wireguard")), wireguard: r.spec }));
    if (r.privateKey) {
      setPrivateKey(r.privateKey);
      setGenKey(false);
    }
    setPSK(r.psk);
    setImporting(false);
    setConfText("");
    setError("");
  };

  const title = titleOverride ?? (editing ? `Editar túnel · ${loaded?.display_name ?? ""}` : "Novo túnel VPN");
  const footer = (
    <>
      <Button variant="outline" onClick={onClose} disabled={busy}>
        {cancelLabel}
      </Button>
      {kind && spec && (
        <Button variant="primary" icon={editing ? "save" : "add"} busy={busy} onClick={save}>
          {editing ? "Salvar e recriar container" : "Criar túnel"}
        </Button>
      )}
    </>
  );

  if (editing && !spec)
    return (
      <Modal title={title} size="xl" onClose={onClose}>
        {error ? <Alert>{error}</Alert> : <Spinner />}
      </Modal>
    );

  return (
    <Modal title={title} size="xl" onClose={() => !busy && onClose()} footer={footer}>
      {error && <Alert onClose={() => setError("")}>{error}</Alert>}
      {busy && (
        <Alert tone="warning">
          Aplicando no Podman{editing ? "" : " (na primeira vez a imagem é baixada e pode levar alguns minutos)"}…
        </Alert>
      )}
      {initial && <ImportNotice t={initial} />}

      {!kind ? (
        <div className="flex flex-col gap-gutter-sm">
          <p className={cx("font-body text-body-md", T.muted)}>Escolha a engine do túnel. Cada túnel roda em um container próprio, com rede isolada.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm">
            {engines.map((e) => (
              <button
                key={e.kind}
                type="button"
                onClick={() => pick(e.kind)}
                className="text-left rounded-lg p-gutter-md border border-light-outline-variant/60 dark:border-dark-outline-variant/60 bg-light-surface-container-lowest dark:bg-dark-surface-container hover:border-light-primary dark:hover:border-dark-primary transition-colors duration-state-change flex flex-col gap-gutter-xs"
              >
                <Icon name={e.icon} className={cx("text-headline-md", T.primary)} />
                <span className={cx("font-title text-title-md", T.text)}>{e.title}</span>
                <span className={cx("font-body text-body-sm", T.muted)}>{e.description}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        spec && (
          <div className="flex flex-col gap-gutter-lg">
            {editing && (
              <Alert tone="warning">
                Salvar recria o container: o túnel cai por alguns segundos.{" "}
                {kind === "forti" && spec.forti?.auth === "saml" && "A sessão SAML é mantida, mas pode ser preciso aprovar o MFA de novo."}
              </Alert>
            )}

            <Group title="Identificação" aside={!editing && !initial && <button type="button" onClick={() => { setKind(null); setSpec(null); }} className={cx("font-body text-label-md hover:underline", T.primary)}>Trocar engine ({engineLabel[kind]})</button>}>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
                <Field label="Nome do container" hint={editing ? "Não pode ser alterado." : "Minúsculas, números, . _ -"}>
                  <Input value={name} disabled={editing} className="font-mono" placeholder={`${kind === "wireguard" ? "wg" : kind}-cliente`} onChange={(e) => setName(e.target.value.toLowerCase())} />
                </Field>
                <Field label="Nome de exibição">
                  <Input value={display} maxLength={80} placeholder="Cliente Banco XYZ" onChange={(e) => setDisplay(e.target.value)} />
                </Field>
                <Field label="Alvo de latência" hint="IP do lado remoto para o ping de saúde.">
                  <Input value={target} className="font-mono" placeholder="10.20.0.1" onChange={(e) => setTarget(e.target.value)} />
                </Field>
              </div>
            </Group>

            {kind === "forti" && spec.forti && (
              <FortiFields spec={spec} setSpec={setSpec} password={password} setPassword={setPassword} hasPassword={!!loaded?.has_password} />
            )}
            {kind === "wireguard" && spec.wireguard && (
              <Group
                title="WireGuard"
                aside={
                  <button type="button" onClick={() => setImporting(!importing)} className={cx("inline-flex items-center gap-1 font-body text-label-md hover:underline", T.primary)}>
                    <Icon name="upload_file" className="text-title-md" /> Importar .conf
                  </button>
                }
              >
                {importing && (
                  <div className="flex flex-col gap-gutter-sm">
                    <textarea
                      value={confText}
                      onChange={(e) => setConfText(e.target.value)}
                      rows={8}
                      placeholder={"[Interface]\nPrivateKey = ...\nAddress = 10.99.0.2/32\n\n[Peer]\nPublicKey = ...\nEndpoint = vpn.cliente.com:51820\nAllowedIPs = 192.168.100.0/24"}
                      className={cx(T.input, "font-mono text-mono-sm")}
                    />
                    <div className="flex gap-gutter-sm">
                      <Button variant="primary" icon="input" onClick={applyConf} disabled={!confText.trim()}>
                        Preencher campos
                      </Button>
                      <Button variant="ghost" onClick={() => setImporting(false)}>
                        Cancelar
                      </Button>
                    </div>
                  </div>
                )}
                <WGFields
                  spec={spec}
                  setSpec={setSpec}
                  editing={editing}
                  hasKey={!!loaded?.has_private_key}
                  genKey={genKey}
                  setGenKey={setGenKey}
                  privateKey={privateKey}
                  setPrivateKey={setPrivateKey}
                  psk={psk}
                  setPSK={setPSK}
                />
              </Group>
            )}
            {kind === "snx" && spec.snx && (
              <SNXFields spec={spec} setSpec={setSpec} password={password} setPassword={setPassword} hasPassword={!!loaded?.has_password} b64={pwB64} setB64={setPwB64} />
            )}

            <Forwards spec={spec} setSpec={setSpec} bindIP={defaults?.bind_ip ?? ""} />

            <Group title="Avançado">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md items-start">
                <Field label="Servidores DNS do container" hint='Separados por espaço. Vazio = 8.8.8.8 8.8.4.4; "keep" mantém o do runtime.'>
                  <Input value={spec.dns_servers} className="font-mono" placeholder="8.8.8.8 8.8.4.4" onChange={(e) => setSpec({ ...spec, dns_servers: e.target.value })} />
                </Field>
                <PermToggle title="Logs detalhados" description="VPN_DEBUG=1 (use só para diagnóstico)" on={spec.debug} onChange={(v) => setSpec({ ...spec, debug: v })} />
              </div>
              {defaults && (
                <p className={cx("font-body text-body-sm", T.muted)}>
                  Imagem: <span className="font-mono">{defaults.image}</span> · reinício automático (restart=always) · senhas e chaves gravadas como Podman secrets.
                </p>
              )}
            </Group>
          </div>
        )
      )}
    </Modal>
  );
}

function Group({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-gutter-md pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40 first:border-t-0 first:pt-0">
      <div className="flex items-center justify-between gap-gutter-sm">
        <h3 className={cx("font-headline text-title-md", T.text)}>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function SecretInput({ label, value, onChange, has, hint }: { label: string; value: string; onChange: (v: string) => void; has: boolean; hint?: string }) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} hint={has ? "Em branco mantém o valor atual." : hint}>
      <div className="relative">
        <Input
          type={show ? "text" : "password"}
          autoComplete="new-password"
          value={value}
          placeholder={has ? "•••••••• (mantida)" : ""}
          onChange={(e) => onChange(e.target.value)}
          className="w-full pr-10 font-mono"
        />
        <button
          type="button"
          onClick={() => setShow(!show)}
          aria-label={show ? "Ocultar" : "Mostrar"}
          className={cx("absolute right-2 top-1/2 -translate-y-1/2", T.muted)}
        >
          <Icon name={show ? "visibility_off" : "visibility"} className="text-title-md" />
        </button>
      </div>
    </Field>
  );
}

type SpecProps = { spec: TunnelSpec; setSpec: (s: TunnelSpec) => void };

function FortiFields({ spec, setSpec, password, setPassword, hasPassword }: SpecProps & { password: string; setPassword: (v: string) => void; hasPassword: boolean }) {
  const f = spec.forti!;
  const set = (patch: Partial<typeof f>) => setSpec({ ...spec, forti: { ...f, ...patch } });
  return (
    <Group title="FortiGate">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
        <Field label="Gateway" hint="host ou host:porta">
          <Input value={f.gateway} className="font-mono" placeholder="vpn.cliente.com.br:10443" onChange={(e) => set({ gateway: e.target.value })} />
        </Field>
        <Field label="Autenticação">
          <Select value={f.auth} onChange={(e) => set({ auth: e.target.value as "saml" | "password" })}>
            <option value="saml">SAML (Microsoft + MFA)</option>
            <option value="password">Usuário e senha</option>
          </Select>
        </Field>
        <Field label="Usuário">
          <Input value={f.username} autoComplete="off" placeholder="usuario@empresa.com" onChange={(e) => set({ username: e.target.value })} />
        </Field>
        <SecretInput label="Senha" value={password} onChange={setPassword} has={hasPassword} />
      </div>
      {f.auth === "saml" ? (
        <p className={cx("font-body text-body-sm", T.muted)}>
          <Icon name="phonelink_lock" className="text-title-md mr-1" />
          Quando a Microsoft pedir MFA, o número aparece no topo do painel em tempo real (e no webhook, se configurado). A sessão fica salva por
          ~14 dias no volume <span className="font-mono">{spec.state_volume || "<container>-state"}</span>.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md items-start">
          <Field label="Certificado confiável (sha256)" hint="Só se o gateway não usar certificado de CA pública.">
            <Input value={f.trusted_cert} className="font-mono" onChange={(e) => set({ trusted_cert: e.target.value })} />
          </Field>
          <Field label="Realm">
            <Input value={f.realm} onChange={(e) => set({ realm: e.target.value })} />
          </Field>
          <Field label="Flags extras do openfortivpn">
            <Input value={f.extra_args} className="font-mono" onChange={(e) => set({ extra_args: e.target.value })} />
          </Field>
          <PermToggle title="Aplicar DNS do gateway" description="set-dns / pppd-use-peerdns" on={f.set_dns} onChange={(v) => set({ set_dns: v })} />
        </div>
      )}
    </Group>
  );
}

function WGFields({
  spec,
  setSpec,
  editing,
  hasKey,
  genKey,
  setGenKey,
  privateKey,
  setPrivateKey,
  psk,
  setPSK,
}: SpecProps & {
  editing: boolean;
  hasKey: boolean;
  genKey: boolean;
  setGenKey: (v: boolean) => void;
  privateKey: string;
  setPrivateKey: (v: string) => void;
  psk: Record<string, string>;
  setPSK: (v: Record<string, string>) => void;
}) {
  const w = spec.wireguard!;
  const set = (patch: Partial<typeof w>) => setSpec({ ...spec, wireguard: { ...w, ...patch } });
  const setPeer = (i: number, patch: Partial<WGPeer>) => set({ peers: w.peers.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  return (
    <>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md items-start">
        {!editing ? (
          <div className="flex flex-col gap-gutter-xs">
            <span className={cx("font-body text-label-md", T.text)}>Chave privada</span>
            <label className={cx("flex items-center gap-gutter-sm font-body text-body-md", T.text)}>
              <input type="radio" checked={genKey} onChange={() => setGenKey(true)} className="text-light-primary dark:text-dark-primary" /> Gerar no servidor
            </label>
            <label className={cx("flex items-center gap-gutter-sm font-body text-body-md", T.text)}>
              <input type="radio" checked={!genKey} onChange={() => setGenKey(false)} className="text-light-primary dark:text-dark-primary" /> Usar uma chave existente
            </label>
            {!genKey && <SecretInput label="" value={privateKey} onChange={setPrivateKey} has={false} hint="Base64, 44 caracteres." />}
            {genKey && <span className={cx("font-body text-body-sm", T.muted)}>A chave pública aparece no inspetor depois de criar, para cadastrar no outro lado.</span>}
          </div>
        ) : (
          <SecretInput label="Chave privada" value={privateKey} onChange={(v) => { setPrivateKey(v); setGenKey(false); }} has={hasKey} />
        )}
        <div className="grid grid-cols-1 gap-gutter-md">
          {w.public_key && (
            <Field label="Chave pública desta ponta">
              <Input value={w.public_key} readOnly className="font-mono text-mono-sm" onFocus={(e) => e.target.select()} />
            </Field>
          )}
          <Field label="Endereço da interface" hint="Ex.: 10.99.0.2/32">
            <Input value={w.address} className="font-mono" onChange={(e) => set({ address: e.target.value })} />
          </Field>
        </div>
        <Field label="DNS (opcional)">
          <Input value={w.dns} className="font-mono" onChange={(e) => set({ dns: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-gutter-md">
          <Field label="MTU" hint="0 = automático">
            <Input inputMode="numeric" className="font-mono" value={w.mtu || ""} placeholder="0" onChange={(e) => set({ mtu: Number(e.target.value) || 0 })} />
          </Field>
          <Field label="Porta de escuta" hint="Só se esta ponta recebe conexões (publicada em UDP).">
            <Input inputMode="numeric" className="font-mono" value={w.listen_port || ""} placeholder="—" onChange={(e) => set({ listen_port: Number(e.target.value) || 0 })} />
          </Field>
        </div>
      </div>

      <div className="flex flex-col gap-gutter-sm">
        {w.peers.map((p, i) => (
          <div key={i} className="rounded border border-light-outline-variant/50 dark:border-dark-outline-variant/50 bg-light-surface-container-low/50 dark:bg-dark-surface-container p-gutter-md flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between">
              <span className={cx("font-body text-label-lg", T.text)}>Peer {i + 1}</span>
              {w.peers.length > 1 && <IconButton icon="delete" label={`Remover peer ${i + 1}`} onClick={() => set({ peers: w.peers.filter((_, j) => j !== i) })} />}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
              <Field label="Chave pública do peer">
                <Input value={p.public_key} className="font-mono text-mono-sm" onChange={(e) => setPeer(i, { public_key: e.target.value.trim() })} />
              </Field>
              <Field label="Endpoint" hint="host:porta (vazio se o peer é quem conecta)">
                <Input value={p.endpoint} className="font-mono" placeholder="wg.cliente.com:51820" onChange={(e) => setPeer(i, { endpoint: e.target.value })} />
              </Field>
              <Field label="AllowedIPs" hint="Só as sub-redes do cliente; nunca 0.0.0.0/0.">
                <Input value={p.allowed_ips} className="font-mono" placeholder="192.168.100.0/24" onChange={(e) => setPeer(i, { allowed_ips: e.target.value })} />
              </Field>
              <Field label="Keepalive (s)">
                <Input inputMode="numeric" className="font-mono" value={p.keepalive || ""} placeholder="25" onChange={(e) => setPeer(i, { keepalive: Number(e.target.value) || 0 })} />
              </Field>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md items-start">
              <PermToggle title="Chave pré-compartilhada" description="PresharedKey deste peer" on={p.has_psk} onChange={(v) => setPeer(i, { has_psk: v })} />
              {p.has_psk && (
                <SecretInput
                  label="PresharedKey"
                  value={psk[p.public_key] ?? ""}
                  onChange={(v) => setPSK({ ...psk, [p.public_key]: v })}
                  has={editing}
                />
              )}
            </div>
          </div>
        ))}
        <div>
          <Button icon="add" onClick={() => set({ peers: [...w.peers, { public_key: "", endpoint: "", allowed_ips: "", keepalive: 25, has_psk: false }] })}>
            Adicionar peer
          </Button>
        </div>
      </div>
    </>
  );
}

function SNXFields({
  spec,
  setSpec,
  password,
  setPassword,
  hasPassword,
  b64,
  setB64,
}: SpecProps & { password: string; setPassword: (v: string) => void; hasPassword: boolean; b64: boolean; setB64: (v: boolean) => void }) {
  const n = spec.snx!;
  const set = (patch: Partial<typeof n>) => setSpec({ ...spec, snx: { ...n, ...patch } });
  return (
    <Group title="Check Point (snx-rs)">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md items-start">
        <Field label="Servidor">
          <Input value={n.server_name} className="font-mono" placeholder="vpn.cliente.com.br" onChange={(e) => set({ server_name: e.target.value })} />
        </Field>
        <Field
          label="Tipo de login"
          hint={
            <>
              Varia por gateway. Para listar: <span className="font-mono">snx-rs -m info -s &lt;servidor&gt;</span>
            </>
          }
        >
          <Input
            value={n.login_type}
            list="snx-login-types"
            className="font-mono"
            placeholder="vpn_Username_Password"
            onChange={(e) => set({ login_type: e.target.value.trim() })}
          />
          <datalist id="snx-login-types">
            <option value="vpn_Username_Password" />
            <option value="vpn_MFA_Azure" />
            <option value="vpn" />
          </datalist>
        </Field>
        <Field label="Usuário">
          <Input value={n.username} autoComplete="off" onChange={(e) => set({ username: e.target.value })} />
        </Field>
        {(
          <div className="flex flex-col gap-gutter-xs">
            <SecretInput label="Senha" value={password} onChange={setPassword} has={hasPassword} hint="Só para tipos de login com senha." />
            <div className="flex flex-wrap items-center gap-gutter-sm">
              <span className={cx("font-body text-label-md", T.muted)}>Formato</span>
              <Segmented
                label="Formato da senha"
                value={b64 ? "b64" : "plain"}
                onChange={(v) => setB64(v === "b64")}
                options={[
                  { value: "plain", label: "Texto" },
                  { value: "b64", label: "Base64 (do config.toml)" },
                ]}
              />
            </div>
            <span className={cx("font-body text-body-sm", T.muted)}>
              {b64 ? "Cole o valor de password do config.toml; o painel decodifica." : "Digite a senha normal; o painel converte para base64 ao gerar a config."}
            </span>
          </div>
        )}
        <Field label="Sub-redes roteadas (opcional)" hint="Vazio = usa as rotas enviadas pelo gateway. Separadas por vírgula; a rota default nunca é alterada.">
          <Input value={n.routes.join(", ")} className="font-mono" placeholder="10.20.0.0/16, 172.16.5.0/24" onChange={(e) => set({ routes: e.target.value.split(/[,\s]+/).filter(Boolean) })} />
        </Field>
        <Field label="IP do watchdog" hint="Ping a cada 120 s; reinicia o snx-rs se falhar. Vazio desativa.">
          <Input value={n.healthcheck_ip} className="font-mono" placeholder="10.20.0.1" onChange={(e) => set({ healthcheck_ip: e.target.value })} />
        </Field>
      </div>
      <Field label="Opções extras (TOML)" hint="Linhas adicionais do config.toml do snx-rs. Não coloque senhas aqui.">
        <textarea value={n.extra} rows={3} onChange={(e) => set({ extra: e.target.value })} className={cx(T.input, "font-mono text-mono-sm")} />
      </Field>
    </Group>
  );
}

function Forwards({ spec, setSpec, bindIP }: SpecProps & { bindIP: string }) {
  const fw = spec.forwards;
  const setRow = (i: number, patch: Partial<Forward>) => setSpec({ ...spec, forwards: fw.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  return (
    <Group title="Port-forwards">
      <p className={cx("font-body text-body-sm -mt-gutter-sm", T.muted)}>
        Publica uma porta do host ({bindIP || "todas as interfaces"}) que encaminha, pelo túnel, para um serviço do cliente (ex.: RDP, SSH, banco).
        Marque "Só na VPN" para o socat escutar apenas dentro do container (acesso pelo IP da VPN), sem ocupar a porta no host.
      </p>
      {fw.map((f, i) => (
        <div key={i} className="grid grid-cols-[1fr_auto_2fr_1fr_auto_auto] items-end gap-gutter-sm">
          <Field label={i === 0 ? "Porta no host" : ""}>
            <Input inputMode="numeric" className="font-mono" value={f.host_port || ""} onChange={(e) => setRow(i, { host_port: Number(e.target.value) || 0 })} />
          </Field>
          <Icon name="arrow_forward" className={cx("text-title-md pb-2.5", T.muted)} />
          <Field label={i === 0 ? "Destino no cliente" : ""}>
            <Input className="font-mono" value={f.remote_host} placeholder="10.0.0.100" onChange={(e) => setRow(i, { remote_host: e.target.value })} />
          </Field>
          <Field label={i === 0 ? "Porta" : ""}>
            <Input inputMode="numeric" className="font-mono" value={f.remote_port || ""} placeholder="3389" onChange={(e) => setRow(i, { remote_port: Number(e.target.value) || 0 })} />
          </Field>
          <label className="mb-2.5 flex items-center gap-1.5 whitespace-nowrap font-body text-body-sm" title="Não publica a porta no host">
            <input type="checkbox" checked={!!f.no_publish} onChange={(e) => setRow(i, { no_publish: e.target.checked })} />
            Só na VPN
          </label>
          <IconButton icon="delete" label="Remover port-forward" className="mb-1" onClick={() => setSpec({ ...spec, forwards: fw.filter((_, j) => j !== i) })} />
        </div>
      ))}
      <div>
        <Button icon="add" onClick={() => setSpec({ ...spec, forwards: [...fw, { host_port: 0, remote_host: "", remote_port: 0 }] })}>
          Adicionar port-forward
        </Button>
      </div>
    </Group>
  );
}

/** O que o arquivo exportado não traz e precisa ser preenchido de novo. */
function ImportNotice({ t }: { t: ExportedTunnel }) {
  const items: ReactNode[] = [];
  if (t.needs.password) items.push("a senha (o arquivo não traz segredos)");
  if (t.spec.wireguard && t.needs.private_key)
    items.push(
      <>
        a chave privada: cole a original para o outro lado continuar aceitando. Se gerar uma nova, cadastre a nova chave pública no peer remoto
        {t.spec.wireguard.public_key && (
          <>
            {" "}
            (a original era <span className="font-mono break-all">{t.spec.wireguard.public_key}</span>)
          </>
        )}
      </>,
    );
  if (t.needs.psk_peers.length) items.push(`a PresharedKey de ${t.needs.psk_peers.length} peer(s)`);
  if (t.spec.forti?.auth === "saml") items.push("o login e o MFA do Forti SAML: a sessão salva não vem no arquivo");
  if (!items.length) return null;
  return (
    <Alert tone="warning">
      <span>Ao importar, preencha:</span>
      <ul className="list-disc pl-5 mt-1">
        {items.map((it, i) => (
          <li key={i}>{it}</li>
        ))}
      </ul>
    </Alert>
  );
}
