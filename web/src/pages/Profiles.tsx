import { useEffect, useMemo, useState } from "react";
import { api, errMsg, type Perms, type Profile, type UserRef, type VPNRef } from "../api";
import { useApp } from "../app-context";
import { PermToggle, checkboxCls } from "../components/PermToggle";
import { ThemeToggle } from "../components/ThemeToggle";
import { Alert, Avatar, Button, Card, Empty, Field, Input, Modal, PageHeader, Spinner, T, Toggle, cx } from "../components/ui";
import { engineLabel, initials } from "../format";

const permDefs: { key: keyof Perms; title: string; description: string }[] = [
  { key: "power", title: "Ligar / desligar túneis", description: "Ligar, desligar e reiniciar containers" },
  { key: "edit", title: "Editar túneis", description: "Nome de exibição e alvo de latência" },
  { key: "reveal", title: "Revelar endpoints e chaves", description: "Desmascarar gateways, IPs públicos e chaves" },
  { key: "settings", title: "Configurações globais", description: "SLA, notificações, perfis e usuários" },
];

export function Profiles() {
  const { me, toast, reloadMe } = useApp();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [vpns, setVpns] = useState<VPNRef[]>([]);
  const [users, setUsers] = useState<UserRef[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Profile | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [memberInput, setMemberInput] = useState("");

  const load = (selectId?: number) =>
    api
      .profiles()
      .then((r) => {
        setProfiles(r.profiles);
        setVpns(r.vpns);
        setUsers(r.users);
        const id = selectId ?? selectedId ?? r.profiles[0]?.id ?? null;
        setSelectedId(id);
        setDraft(structuredClone(r.profiles.find((p) => p.id === id) ?? r.profiles[0] ?? null));
      })
      .catch((e) => setError(errMsg(e)));

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = profiles?.find((p) => p.id === selectedId);
  const dirty = useMemo(() => !!draft && !!current && JSON.stringify(normalize(draft)) !== JSON.stringify(normalize(current)), [draft, current]);

  const select = (p: Profile) => {
    if (dirty && !confirm("Descartar as alterações não salvas deste perfil?")) return;
    setSelectedId(p.id);
    setDraft(structuredClone(p));
    setError("");
    setMemberInput("");
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      await api.saveProfile(draft);
      toast("Perfil salvo.");
      await load(draft.id);
      if (draft.member_ids.includes(me.user.id)) reloadMe();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!draft) return;
    try {
      await api.deleteProfile(draft.id);
      toast("Perfil excluído.");
      setDeleting(false);
      setSelectedId(null);
      await load(profiles?.find((p) => p.id !== draft.id)?.id);
    } catch (e) {
      setError(errMsg(e));
      setDeleting(false);
    }
  };

  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const candidates = users.filter((u) => draft && !draft.member_ids.includes(u.id));
  const addMember = () => {
    const q = memberInput.trim().toLowerCase();
    if (!q || !draft) return;
    const u = candidates.find((c) => c.username.toLowerCase() === q || c.email.toLowerCase() === q) ??
      (candidates.filter((c) => (c.display_name + " " + c.username + " " + c.email).toLowerCase().includes(q)).length === 1
        ? candidates.find((c) => (c.display_name + " " + c.username + " " + c.email).toLowerCase().includes(q))
        : undefined);
    if (!u) {
      setError("Usuário não encontrado. Use o login ou e-mail exato; para criar usuários, acesse a tela Usuários.");
      return;
    }
    setError("");
    setDraft({ ...draft, member_ids: [...draft.member_ids, u.id] });
    setMemberInput("");
  };

  if (!profiles) return error ? <Alert>{error}</Alert> : <Spinner />;

  const lockSettings = !me.access.admin; // só superadmin mexe na permissão de configurações globais

  return (
    <>
      <PageHeader title="Perfis de acesso" description="Defina o que cada grupo de pessoas pode fazer e em quais túneis.">
        <ThemeToggle />
        <Button variant="primary" icon="add" onClick={() => setCreating(true)}>
          Novo perfil
        </Button>
      </PageHeader>

      <section className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-lg items-start">
        <div className="xl:col-span-4 flex flex-col gap-gutter-sm">
          <div className="flex items-center justify-between px-gutter-xs">
            <h2 className={cx("font-body text-label-md", T.muted)}>Perfis cadastrados ({profiles.length})</h2>
          </div>
          {profiles.length === 0 && (
            <Card>
              <Empty icon="admin_panel_settings" title="Nenhum perfil">
                Crie um perfil para dar acesso aos túneis a usuários que não são superadministradores.
              </Empty>
            </Card>
          )}
          {profiles.map((p) => {
            const sel = p.id === selectedId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => select(p)}
                aria-pressed={sel}
                className={cx(
                  "text-left w-full rounded-lg p-gutter-md shadow-sm flex flex-col gap-gutter-xs transition-colors duration-state-change",
                  sel
                    ? "bg-light-surface-container-lowest dark:bg-dark-surface-container-high border-2 border-light-primary dark:border-dark-primary"
                    : "bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant/60 dark:border-dark-outline-variant/60 hover:border-light-outline dark:hover:border-dark-outline",
                )}
              >
                <div className="flex items-center justify-between gap-gutter-sm">
                  <span className={cx("font-title text-title-md", T.text)}>{p.name}</span>
                  <span
                    className={cx(
                      "font-mono text-label-sm px-gutter-sm py-0.5 rounded-full tabular-nums whitespace-nowrap",
                      p.all_vpns || p.vpn_ids.length
                        ? "bg-success-container text-on-success-container dark:bg-dark-primary-container dark:text-dark-on-primary-container"
                        : "bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface-variant dark:text-dark-on-surface",
                    )}
                  >
                    {p.all_vpns ? "Todas" : `${p.vpn_ids.length} VPNs`}
                  </span>
                </div>
                {p.description && <p className={cx("font-body text-body-sm", T.muted)}>{p.description}</p>}
                <div className="flex items-center gap-gutter-sm pt-gutter-xs">
                  <span className={cx("font-body text-label-sm", T.muted)}>
                    {p.member_ids.length} {p.member_ids.length === 1 ? "membro atribuído" : "membros atribuídos"}
                  </span>
                  {p.perms.settings && <span className={cx("font-body text-label-sm", "text-light-secondary dark:text-dark-secondary")}>· configurações globais</span>}
                </div>
              </button>
            );
          })}
        </div>

        <div className="xl:col-span-8 flex flex-col gap-gutter-lg">
          {draft ? (
            <Card className="flex flex-col gap-gutter-lg" aria-label="Detalhes do perfil">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-gutter-md pb-gutter-md border-b border-light-outline-variant/40 dark:border-dark-outline-variant/40">
                <div className="flex-1 min-w-0 flex flex-col gap-gutter-sm">
                  <input
                    aria-label="Nome do perfil"
                    value={draft.name}
                    maxLength={60}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    className={cx(
                      "font-headline text-headline-md bg-transparent border-0 border-b border-transparent hover:border-light-outline-variant dark:hover:border-dark-outline-variant focus:border-light-primary dark:focus:border-dark-primary focus:ring-0 px-0 py-0.5 w-full",
                      T.text,
                    )}
                  />
                  <input
                    aria-label="Descrição do perfil"
                    value={draft.description}
                    maxLength={200}
                    placeholder="Descrição do escopo e responsabilidades"
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    className={cx(
                      "font-body text-body-md bg-transparent border-0 border-b border-transparent hover:border-light-outline-variant dark:hover:border-dark-outline-variant focus:border-light-primary dark:focus:border-dark-primary focus:ring-0 px-0 py-0.5 w-full",
                      T.muted,
                    )}
                  />
                </div>
                <div className="flex items-center gap-gutter-sm shrink-0">
                  <Button variant="danger" icon="delete" onClick={() => setDeleting(true)} disabled={lockSettings && draft.perms.settings}>
                    Excluir perfil
                  </Button>
                  <Button variant="primary" icon="save" busy={saving} disabled={!dirty} onClick={save}>
                    Salvar perfil
                  </Button>
                </div>
              </div>

              {error && <Alert onClose={() => setError("")}>{error}</Alert>}

              <div className="flex flex-col gap-gutter-md">
                <h3 className={cx("font-headline text-title-md", T.text)}>Permissões operacionais</h3>
                <p className={cx("font-body text-body-sm -mt-gutter-sm", T.muted)}>
                  Todo membro pode visualizar status, métricas e logs dos túneis permitidos abaixo.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                  {permDefs.map((d) => (
                    <PermToggle
                      key={d.key}
                      title={d.title}
                      description={d.key === "settings" && lockSettings ? "Só superadministradores alteram esta permissão" : d.description}
                      on={draft.perms[d.key]}
                      disabled={d.key === "settings" && lockSettings}
                      onChange={(v) => setDraft({ ...draft, perms: { ...draft.perms, [d.key]: v } })}
                    />
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-gutter-md pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-gutter-sm">
                  <div>
                    <h3 className={cx("font-headline text-title-md", T.text)}>VPNs permitidas para este perfil</h3>
                    <p className={cx("font-body text-body-sm", T.muted)}>Selecione exatamente quais túneis os membros deste perfil podem visualizar e operar.</p>
                  </div>
                  {!draft.all_vpns && (
                    <div className="flex items-center gap-gutter-sm shrink-0">
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, vpn_ids: vpns.map((v) => v.id) })}
                        className={cx("text-label-md font-body hover:underline whitespace-nowrap", T.primary)}
                      >
                        Marcar todas
                      </button>
                      <button type="button" onClick={() => setDraft({ ...draft, vpn_ids: [] })} className={cx("text-label-md font-body hover:underline whitespace-nowrap", T.muted)}>
                        Limpar
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between gap-gutter-sm p-3 rounded border border-light-outline-variant/50 dark:border-dark-outline-variant/50">
                  <div>
                    <p className={cx("font-body text-label-md", T.text)}>Todos os túneis, inclusive os descobertos no futuro</p>
                    <p className={cx("font-body text-body-sm", T.muted)}>Novos containers de VPN entram automaticamente no escopo.</p>
                  </div>
                  <Toggle on={draft.all_vpns} label="Todos os túneis" onChange={(v) => setDraft({ ...draft, all_vpns: v })} />
                </div>
                {!draft.all_vpns &&
                  (vpns.length === 0 ? (
                    <p className={cx("font-body text-body-sm", T.muted)}>Nenhum túnel descoberto ainda.</p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-sm">
                      {vpns.map((v) => (
                        <label
                          key={v.id}
                          className="flex items-center gap-gutter-sm p-3 rounded border border-light-outline-variant/50 dark:border-dark-outline-variant/50 hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            className={checkboxCls}
                            checked={draft.vpn_ids.includes(v.id)}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                vpn_ids: e.target.checked ? [...draft.vpn_ids, v.id] : draft.vpn_ids.filter((x) => x !== v.id),
                              })
                            }
                          />
                          <span className="min-w-0">
                            <span className={cx("font-body text-label-md block truncate", T.text)}>{v.display_name}</span>
                            <span className={cx("font-mono text-mono-sm block truncate", T.muted)}>
                              podman: {v.container_name} · {engineLabel[v.type]}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  ))}
              </div>

              <div className="flex flex-col gap-gutter-md pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
                <div>
                  <h3 className={cx("font-headline text-title-md", T.text)}>Membros vinculados</h3>
                  <p className={cx("font-body text-body-sm", T.muted)}>Um usuário pode estar em vários perfis; as permissões se somam.</p>
                </div>
                <form
                  className="flex gap-gutter-sm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addMember();
                  }}
                >
                  <Input
                    list="profile-member-candidates"
                    value={memberInput}
                    onChange={(e) => setMemberInput(e.target.value)}
                    placeholder="Login ou e-mail do usuário"
                    aria-label="Adicionar membro"
                    className="flex-1 min-w-0"
                  />
                  <datalist id="profile-member-candidates">
                    {candidates.map((u) => (
                      <option key={u.id} value={u.username}>
                        {u.display_name || u.username}
                        {u.email ? ` · ${u.email}` : ""}
                      </option>
                    ))}
                  </datalist>
                  <Button type="submit" icon="person_add" disabled={!memberInput.trim()}>
                    Adicionar
                  </Button>
                </form>
                {draft.member_ids.length === 0 ? (
                  <p className={cx("font-body text-body-sm", T.muted)}>Nenhum membro neste perfil.</p>
                ) : (
                  <ul className={cx("divide-y rounded border", T.divide, "border-light-outline-variant/50 dark:border-dark-outline-variant/50")}>
                    {draft.member_ids.map((id) => {
                      const u = userById.get(id);
                      if (!u) return null;
                      const name = u.display_name || u.username;
                      return (
                        <li key={id} className="flex items-center justify-between gap-gutter-sm px-gutter-md py-gutter-sm">
                          <div className="flex items-center gap-gutter-sm min-w-0">
                            <Avatar text={initials(name)} size="sm" />
                            <div className="min-w-0">
                              <p className={cx("font-body text-label-md truncate", T.text)}>
                                {name}
                                {u.disabled && <span className={cx("ml-gutter-sm font-body text-label-sm", T.muted)}>(desativado)</span>}
                                {u.is_admin && <span className={cx("ml-gutter-sm font-body text-label-sm", "text-light-secondary dark:text-dark-secondary")}>superadmin</span>}
                              </p>
                              <p className={cx("font-mono text-mono-sm truncate", T.muted)}>{u.email || u.username}</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setDraft({ ...draft, member_ids: draft.member_ids.filter((x) => x !== id) })}
                            className={cx("font-body text-label-md hover:underline shrink-0", T.error)}
                          >
                            Remover
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </Card>
          ) : (
            <Card>
              <Empty icon="admin_panel_settings" title="Selecione um perfil" />
            </Card>
          )}
        </div>
      </section>

      {creating && (
        <CreateModal
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false);
            toast("Perfil criado. Ajuste permissões, túneis e membros.");
            load(p.id);
          }}
        />
      )}
      {deleting && draft && (
        <Modal
          title="Excluir perfil"
          onClose={() => setDeleting(false)}
          footer={
            <>
              <Button variant="outline" onClick={() => setDeleting(false)}>
                Cancelar
              </Button>
              <Button variant="danger" icon="delete" onClick={remove}>
                Excluir perfil
              </Button>
            </>
          }
        >
          <p className={cx("font-body text-body-md", T.muted)}>
            Os {draft.member_ids.length} membros de <strong className={T.text}>{current?.name}</strong> perdem as permissões concedidas por ele. Os usuários não são excluídos.
          </p>
        </Modal>
      )}
    </>
  );
}

function normalize(p: Profile) {
  return {
    name: p.name.trim(),
    description: p.description.trim(),
    perms: p.perms,
    all_vpns: p.all_vpns,
    vpn_ids: [...p.vpn_ids].sort((a, b) => a - b),
    member_ids: [...p.member_ids].sort((a, b) => a - b),
  };
}

function CreateModal({ onClose, onCreated }: { onClose: () => void; onCreated: (p: Profile) => void }) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      onCreated(await api.createProfile(name, desc));
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Criar novo perfil de acesso"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" busy={busy} disabled={!name.trim()} onClick={submit}>
            Criar perfil
          </Button>
        </>
      }
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Nome do perfil">
        <Input value={name} maxLength={60} placeholder="Ex.: Operador Filial Sul" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && submit()} />
      </Field>
      <Field label="Descrição">
        <Input value={desc} maxLength={200} placeholder="Escopo de atuação e responsabilidades" onChange={(e) => setDesc(e.target.value)} />
      </Field>
    </Modal>
  );
}
