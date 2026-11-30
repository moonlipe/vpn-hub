import { useEffect, useMemo, useState } from "react";
import { api, errMsg, type Profile, type User } from "../api";
import { useApp } from "../app-context";
import { PermToggle, checkboxCls } from "../components/PermToggle";
import { ThemeToggle } from "../components/ThemeToggle";
import { Alert, Avatar, Button, Card, Chip, Empty, Field, Input, Modal, PageHeader, SearchInput, Spinner, T, cx } from "../components/ui";
import { fmtDateTime, initials } from "../format";

type U = User & { profile_ids: number[] };

function randomPassword() {
  const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const buf = new Uint32Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => alphabet[n % alphabet.length]).join("");
}

export function Users() {
  const { me, toast, reloadMe } = useApp();
  const [users, setUsers] = useState<U[] | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<U | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [resetPw, setResetPw] = useState<string | null>(null);

  const load = (selectId?: number) =>
    Promise.all([api.users(), api.profiles()])
      .then(([u, p]) => {
        setUsers(u.users);
        setProfiles(p.profiles);
        const id = selectId ?? selectedId ?? u.users[0]?.id ?? null;
        setSelectedId(id);
        setDraft(structuredClone(u.users.find((x) => x.id === id) ?? null));
      })
      .catch((e) => setError(errMsg(e)));

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = users?.find((u) => u.id === selectedId);
  const dirty =
    !!draft &&
    !!current &&
    (draft.display_name !== current.display_name ||
      draft.email !== current.email ||
      draft.is_admin !== current.is_admin ||
      draft.disabled !== current.disabled ||
      [...draft.profile_ids].sort().join() !== [...current.profile_ids].sort().join());

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (users ?? []).filter((u) => !q || [u.username, u.display_name, u.email].some((s) => s.toLowerCase().includes(q)));
  }, [users, query]);

  const select = (u: U) => {
    if (dirty && !confirm("Descartar as alterações não salvas deste usuário?")) return;
    setSelectedId(u.id);
    setDraft(structuredClone(u));
    setError("");
  };

  const save = async () => {
    if (!draft || !current) return;
    setSaving(true);
    setError("");
    try {
      const patch: Parameters<typeof api.updateUser>[1] = {
        display_name: draft.display_name,
        email: draft.email,
        profile_ids: draft.profile_ids,
      };
      if (draft.is_admin !== current.is_admin) patch.is_admin = draft.is_admin;
      if (draft.disabled !== current.disabled) patch.disabled = draft.disabled;
      await api.updateUser(draft.id, patch);
      toast("Usuário salvo.");
      await load(draft.id);
      if (draft.id === me.user.id) reloadMe();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  const doReset = async () => {
    if (!draft) return;
    const pw = randomPassword();
    try {
      await api.updateUser(draft.id, { password: pw });
      setResetPw(pw);
      load(draft.id);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const remove = async () => {
    if (!draft) return;
    try {
      await api.deleteUser(draft.id);
      toast("Usuário excluído.");
      setDeleting(false);
      setSelectedId(null);
      await load(users?.find((u) => u.id !== draft.id)?.id);
    } catch (e) {
      toast(errMsg(e), "error");
      setDeleting(false);
    }
  };

  if (!users) return error ? <Alert>{error}</Alert> : <Spinner />;

  const self = draft?.id === me.user.id;
  const lockedAdmin = !!draft?.is_admin && !me.access.admin; // não-superadmin não mexe em superadmin

  return (
    <>
      <PageHeader title="Usuários" description="Contas do painel, papel de superadministrador e perfis de acesso de cada pessoa.">
        <SearchInput value={query} onChange={setQuery} placeholder="Buscar nome, login ou e-mail..." />
        <ThemeToggle />
        <Button variant="primary" icon="person_add" onClick={() => setCreating(true)}>
          Novo usuário
        </Button>
      </PageHeader>

      <section className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-lg items-start">
        <div className="xl:col-span-4 flex flex-col gap-gutter-sm">
          <h2 className={cx("font-body text-label-md px-gutter-xs", T.muted)}>Usuários cadastrados ({users.length})</h2>
          {shown.map((u) => {
            const sel = u.id === selectedId;
            const name = u.display_name || u.username;
            return (
              <button
                key={u.id}
                type="button"
                onClick={() => select(u)}
                aria-pressed={sel}
                className={cx(
                  "text-left w-full rounded-lg p-gutter-md shadow-sm flex items-center gap-gutter-sm transition-colors duration-state-change",
                  sel
                    ? "bg-light-surface-container-lowest dark:bg-dark-surface-container-high border-2 border-light-primary dark:border-dark-primary"
                    : "bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant/60 dark:border-dark-outline-variant/60 hover:border-light-outline dark:hover:border-dark-outline",
                  u.disabled && "opacity-60",
                )}
              >
                <Avatar text={initials(name)} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-gutter-sm">
                    <span className={cx("font-title text-label-lg truncate", T.text)}>{name}</span>
                    {u.is_admin ? (
                      <Chip tone="warning">Superadmin</Chip>
                    ) : (
                      <span className={cx("font-mono text-label-sm px-gutter-sm py-0.5 rounded-full tabular-nums whitespace-nowrap bg-light-surface-container dark:bg-dark-surface-container-high", T.muted)}>
                        {u.profile_ids.length} {u.profile_ids.length === 1 ? "perfil" : "perfis"}
                      </span>
                    )}
                  </div>
                  <p className={cx("font-mono text-mono-sm truncate", T.muted)}>
                    {u.username}
                    {u.disabled ? " · desativado" : u.must_change_password ? " · senha provisória" : ""}
                  </p>
                </div>
              </button>
            );
          })}
          {shown.length === 0 && (
            <Card>
              <Empty icon="person_search" title="Nenhum usuário encontrado" />
            </Card>
          )}
        </div>

        <div className="xl:col-span-8">
          {draft ? (
            <Card className="flex flex-col gap-gutter-lg">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-gutter-md pb-gutter-md border-b border-light-outline-variant/40 dark:border-dark-outline-variant/40">
                <div className="flex items-center gap-gutter-md min-w-0">
                  <Avatar text={initials(draft.display_name || draft.username)} />
                  <div className="min-w-0">
                    <h2 className={cx("font-headline text-headline-md truncate", T.text)}>{draft.display_name || draft.username}</h2>
                    <p className={cx("font-mono text-mono-sm", T.muted)}>
                      {draft.username} · desde {fmtDateTime(draft.created_at)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-gutter-sm shrink-0">
                  <Button variant="danger" icon="delete" disabled={self || lockedAdmin} onClick={() => setDeleting(true)}>
                    Excluir
                  </Button>
                  <Button variant="primary" icon="save" busy={saving} disabled={!dirty || lockedAdmin} onClick={save}>
                    Salvar usuário
                  </Button>
                </div>
              </div>

              {error && <Alert onClose={() => setError("")}>{error}</Alert>}
              {lockedAdmin && <Alert tone="warning">Só superadministradores podem alterar outro superadministrador.</Alert>}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-lg">
                <Field label="Nome de exibição">
                  <Input value={draft.display_name} maxLength={80} disabled={lockedAdmin} onChange={(e) => setDraft({ ...draft, display_name: e.target.value })} />
                </Field>
                <Field label="E-mail">
                  <Input type="email" value={draft.email} disabled={lockedAdmin} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
                </Field>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
                <PermToggle
                  title="Conta ativa"
                  description={self ? "Você não pode desativar a própria conta" : "Contas desativadas não conseguem entrar"}
                  on={!draft.disabled}
                  disabled={self || lockedAdmin}
                  onChange={(v) => setDraft({ ...draft, disabled: !v })}
                />
                <PermToggle
                  title="Superadministrador"
                  description={me.access.admin ? "Acesso total, independente de perfis" : "Só superadministradores concedem este papel"}
                  on={draft.is_admin}
                  disabled={!me.access.admin || (self && draft.is_admin)}
                  onChange={(v) => setDraft({ ...draft, is_admin: v })}
                />
              </div>

              <div className="flex flex-col gap-gutter-md pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
                <div>
                  <h3 className={cx("font-headline text-title-md", T.text)}>Perfis de acesso</h3>
                  <p className={cx("font-body text-body-sm", T.muted)}>
                    {draft.is_admin ? "Superadministradores já têm acesso total; perfis só valem se o papel for removido." : "As permissões e os túneis dos perfis marcados se somam."}
                  </p>
                </div>
                {profiles.length === 0 ? (
                  <p className={cx("font-body text-body-sm", T.muted)}>
                    Nenhum perfil criado. <a href="#/perfis" className={cx("hover:underline", T.primary)}>Criar perfis</a>
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-sm">
                    {profiles.map((p) => (
                      <label
                        key={p.id}
                        className="flex items-center gap-gutter-sm p-3 rounded border border-light-outline-variant/50 dark:border-dark-outline-variant/50 hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          className={checkboxCls}
                          disabled={lockedAdmin}
                          checked={draft.profile_ids.includes(p.id)}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              profile_ids: e.target.checked ? [...draft.profile_ids, p.id] : draft.profile_ids.filter((x) => x !== p.id),
                            })
                          }
                        />
                        <span className="min-w-0">
                          <span className={cx("font-body text-label-md block truncate", T.text)}>{p.name}</span>
                          <span className={cx("font-body text-body-sm block truncate", T.muted)}>
                            {p.all_vpns ? "Todos os túneis" : `${p.vpn_ids.length} túneis`} ·{" "}
                            {[p.perms.power && "ligar/desligar", p.perms.edit && "editar", p.perms.reveal && "revelar", p.perms.settings && "configurações"]
                              .filter(Boolean)
                              .join(", ") || "somente leitura"}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {!self && (
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-gutter-md pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
                  <div>
                    <h3 className={cx("font-headline text-title-md", T.text)}>Redefinir senha</h3>
                    <p className={cx("font-body text-body-sm", T.muted)}>Gera uma senha provisória, encerra as sessões do usuário e exige troca no próximo login.</p>
                  </div>
                  <Button icon="key" disabled={lockedAdmin} onClick={doReset}>
                    Gerar senha provisória
                  </Button>
                </div>
              )}
            </Card>
          ) : (
            <Card>
              <Empty icon="group" title="Selecione um usuário" />
            </Card>
          )}
        </div>
      </section>

      {creating && (
        <CreateUserModal
          profiles={profiles}
          canAdmin={me.access.admin}
          onClose={() => setCreating(false)}
          onCreated={(u, pw) => {
            setCreating(false);
            setResetPw(pw);
            load(u.id);
          }}
        />
      )}
      {resetPw && (
        <Modal
          title="Senha provisória"
          onClose={() => setResetPw(null)}
          footer={
            <Button variant="primary" onClick={() => setResetPw(null)}>
              Concluir
            </Button>
          }
        >
          <p className={cx("font-body text-body-md", T.muted)}>Envie esta senha ao usuário por um canal seguro. Ela não será exibida novamente e precisará ser trocada no primeiro login.</p>
          <div className="flex items-center gap-gutter-sm">
            <code className="flex-1 p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container border border-light-outline-variant/50 dark:border-dark-outline-variant/50 font-mono text-mono-md text-light-on-surface dark:text-dark-on-surface select-all break-all">
              {resetPw}
            </code>
            <Button
              icon="content_copy"
              onClick={() =>
                navigator.clipboard
                  .writeText(resetPw)
                  .then(() => toast("Senha copiada."))
                  .catch(() => toast("Não foi possível copiar.", "error"))
              }
            >
              Copiar
            </Button>
          </div>
        </Modal>
      )}
      {deleting && draft && (
        <Modal
          title="Excluir usuário"
          onClose={() => setDeleting(false)}
          footer={
            <>
              <Button variant="outline" onClick={() => setDeleting(false)}>
                Cancelar
              </Button>
              <Button variant="danger" icon="delete" onClick={remove}>
                Excluir usuário
              </Button>
            </>
          }
        >
          <p className={cx("font-body text-body-md", T.muted)}>
            <strong className={T.text}>{draft.username}</strong> perde o acesso imediatamente. O histórico de auditoria é mantido. Para bloquear temporariamente, prefira desativar a conta.
          </p>
        </Modal>
      )}
    </>
  );
}

function CreateUserModal({
  profiles,
  canAdmin,
  onClose,
  onCreated,
}: {
  profiles: Profile[];
  canAdmin: boolean;
  onClose: () => void;
  onCreated: (u: User, password: string) => void;
}) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [profileIds, setProfileIds] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError("");
    const password = randomPassword();
    try {
      const u = await api.createUser({ username, display_name: displayName, email, password, is_admin: isAdmin, profile_ids: profileIds });
      onCreated(u, password);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Novo usuário"
      wide
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" icon="person_add" busy={busy} disabled={!username.trim()} onClick={submit}>
            Criar usuário
          </Button>
        </>
      }
    >
      {error && <Alert>{error}</Alert>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
        <Field label="Login">
          <Input value={username} autoComplete="off" className="font-mono" placeholder="ex.: maria.souza" onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label="Nome de exibição">
          <Input value={displayName} maxLength={80} onChange={(e) => setDisplayName(e.target.value)} />
        </Field>
        <Field label="E-mail" className="sm:col-span-2">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
      </div>
      {profiles.length > 0 && (
        <div className="flex flex-col gap-gutter-xs">
          <span className={cx("font-body text-label-md", T.text)}>Perfis de acesso</span>
          <div className="flex flex-col gap-gutter-xs max-h-48 overflow-y-auto">
            {profiles.map((p) => (
              <label key={p.id} className={cx("flex items-center gap-gutter-sm font-body text-body-md cursor-pointer", T.text)}>
                <input
                  type="checkbox"
                  className={checkboxCls}
                  checked={profileIds.includes(p.id)}
                  onChange={(e) => setProfileIds(e.target.checked ? [...profileIds, p.id] : profileIds.filter((x) => x !== p.id))}
                />
                {p.name}
              </label>
            ))}
          </div>
        </div>
      )}
      {canAdmin && (
        <PermToggle title="Superadministrador" description="Acesso total, independente de perfis" on={isAdmin} onChange={setIsAdmin} />
      )}
      <p className={cx("font-body text-body-sm", T.muted)}>Uma senha provisória será gerada e exibida em seguida; o usuário define a própria senha no primeiro login.</p>
    </Modal>
  );
}
