import { useState } from "react";
import { api, errMsg } from "../api";
import { useApp } from "../app-context";
import { PasswordForm } from "../components/PasswordForm";
import { ThemeToggle } from "../components/ThemeToggle";
import { Alert, Avatar, Button, Card, Chip, Field, Input, PageHeader, SectionTitle, T, cx } from "../components/ui";
import { fmtDateTime, initials } from "../format";

export function Account() {
  const { me, toast, reloadMe } = useApp();
  const [name, setName] = useState(me.user.display_name);
  const [email, setEmail] = useState(me.user.email);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = name !== me.user.display_name || email !== me.user.email;
  const a = me.access;
  const perms = [a.power && "Ligar/desligar túneis", a.edit && "Editar túneis", a.reveal && "Revelar endpoints e chaves", a.settings && "Configurações globais"].filter(Boolean) as string[];

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api.updateMe(name, email);
      toast("Dados atualizados.");
      reloadMe();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Minha conta" description="Seus dados, acessos e senha do painel.">
        <ThemeToggle />
      </PageHeader>
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-gutter-lg items-start">
        <div className="xl:col-span-8 flex flex-col gap-gutter-lg">
          <Card className="flex flex-col gap-gutter-lg">
            <SectionTitle title="Dados pessoais" />
            {error && <Alert>{error}</Alert>}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-lg">
              <Field label="Nome de exibição">
                <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="E-mail">
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
            </div>
            <div>
              <Button variant="primary" icon="save" busy={busy} disabled={!dirty} onClick={save}>
                Salvar
              </Button>
            </div>
          </Card>
          <Card className="flex flex-col gap-gutter-lg">
            <SectionTitle title="Alterar senha" description="As outras sessões abertas com sua conta serão encerradas." />
            <PasswordForm onDone={() => toast("Senha alterada.")} />
          </Card>
        </div>
        <Card as="aside" className="xl:col-span-4 flex flex-col gap-gutter-md">
          <div className="flex items-center gap-gutter-sm">
            <Avatar text={initials(me.user.display_name || me.user.username)} />
            <div className="min-w-0">
              <p className={cx("font-title text-title-md truncate", T.text)}>{me.user.display_name || me.user.username}</p>
              <p className={cx("font-mono text-mono-sm truncate", T.muted)}>{me.user.username}</p>
            </div>
          </div>
          <div className="flex flex-col gap-gutter-xs">
            <span className={cx("font-body text-label-sm", T.muted)}>Perfis</span>
            <div className="flex flex-wrap gap-gutter-xs">
              {a.admin && <Chip tone="warning">Superadministrador</Chip>}
              {me.profiles.map((p) => (
                <Chip key={p} tone="success">
                  {p}
                </Chip>
              ))}
              {!a.admin && me.profiles.length === 0 && <span className={cx("font-body text-body-sm", T.muted)}>Nenhum — peça acesso a um administrador.</span>}
            </div>
          </div>
          <div className="flex flex-col gap-gutter-xs">
            <span className={cx("font-body text-label-sm", T.muted)}>Permissões</span>
            <ul className={cx("font-body text-body-sm list-disc pl-5", T.text)}>
              <li>Visualizar status, métricas e logs</li>
              {perms.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
          <p className={cx("font-body text-body-sm pt-gutter-sm border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40", T.muted)}>
            Conta criada em {fmtDateTime(me.user.created_at)}
          </p>
        </Card>
      </section>
    </>
  );
}
