import { useEffect, useState } from "react";
import { api, errMsg, type Settings } from "../api";
import { useApp } from "../app-context";
import { PermToggle } from "../components/PermToggle";
import { ThemeToggle } from "../components/ThemeToggle";
import { Alert, Button, Field, Input, Modal, PageHeader, SectionTitle, Spinner, T, cx } from "../components/ui";

const mono = "font-mono text-mono-md";

export function SettingsPage() {
  const { toast, reloadMe } = useApp();
  const [saved, setSaved] = useState<Settings | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    api
      .settings()
      .then((r) => {
        setSaved(r);
        setS(r);
      })
      .catch((e) => setError(errMsg(e)));
  }, []);

  if (!s || !saved) return error ? <Alert>{error}</Alert> : <Spinner />;
  const dirty = JSON.stringify(s) !== JSON.stringify(saved);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  const numField = (k: "sla_latency_ms" | "handshake_max_s" | "auto_restart_min" | "sla_loss_pct") => ({
    value: Number.isNaN(s[k]) ? "" : String(s[k]),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(k, e.target.value === "" ? NaN : Number(e.target.value.replace(",", "."))),
  });

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await api.saveSettings(s);
      setSaved(r);
      setS(r);
      toast("Configurações salvas.");
      reloadMe();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      await api.testWebhook(s.webhook_url);
      toast("Notificação de teste enviada.");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setTesting(false);
    }
  };

  const revoke = async () => {
    try {
      const r = await api.revokeSessions();
      toast(`${r.revoked} ${r.revoked === 1 ? "sessão encerrada" : "sessões encerradas"}.`);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setRevoking(false);
    }
  };

  const section = cx(T.card, "p-gutter-lg flex flex-col gap-gutter-lg");

  return (
    <>
      <PageHeader title="Configurações" description="Identidade do painel, limiares de SLA, notificações e recuperação automática.">
        <ThemeToggle />
        <Button onClick={() => setS(saved)} disabled={!dirty || busy}>
          Descartar
        </Button>
        <Button variant="primary" icon="save" busy={busy} disabled={!dirty} onClick={save}>
          Salvar alterações
        </Button>
      </PageHeader>

      {error && <Alert onClose={() => setError("")}>{error}</Alert>}

      <section className={section} aria-label="Organização">
        <SectionTitle title="Organização" description="Exibido na barra lateral e no título das páginas." />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-lg">
          <Field label="Nome da organização">
            <Input value={s.org_name} maxLength={40} onChange={(e) => set("org_name", e.target.value)} />
          </Field>
          <Field label="Subtítulo">
            <Input value={s.org_subtitle} maxLength={40} onChange={(e) => set("org_subtitle", e.target.value)} />
          </Field>
        </div>
      </section>

      <section className={section} aria-label="Alertas e SLA">
        <SectionTitle title="Alertas e SLA" description="Limiares que colocam um túnel no estado Degradada. A medição usa o alvo de latência de cada túnel." />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg">
          <Field label="Latência máxima (ms)">
            <Input inputMode="numeric" className={mono} {...numField("sla_latency_ms")} />
          </Field>
          <Field label="Perda de pacotes (%)">
            <Input inputMode="decimal" className={mono} {...numField("sla_loss_pct")} />
          </Field>
          <Field label="Handshake WireGuard máximo (s)" hint="Sem handshake há mais tempo que isto, o túnel é considerado degradado.">
            <Input inputMode="numeric" className={mono} {...numField("handshake_max_s")} />
          </Field>
        </div>
      </section>

      <section className={section} aria-label="Notificações">
        <SectionTitle title="Notificações" description="O painel envia um POST JSON quando um túnel cai, volta ou o container encerra com erro." />
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-gutter-sm items-end">
          <Field label="Webhook" hint="Compatível com Slack, Discord, Teams (incoming webhook) ou qualquer endpoint HTTP. Vazio desativa.">
            <Input value={s.webhook_url} type="url" placeholder="https://hooks.exemplo.com/..." className={mono} onChange={(e) => set("webhook_url", e.target.value)} />
          </Field>
          <Button icon="send" busy={testing} disabled={!s.webhook_url.trim()} onClick={test} className="md:mb-[22px]">
            Enviar teste
          </Button>
        </div>
        <div className={cx("divide-y border-t", T.divide, "border-light-outline-variant/40 dark:border-dark-outline-variant/40")}>
          <PermToggle
            boxed={false}
            title="Notificar degradação"
            description="Além de quedas, avisa quando um túnel passa a Degradada (latência, perda ou handshake)."
            on={s.notify_warnings}
            onChange={(v) => set("notify_warnings", v)}
          />
        </div>
      </section>

      <section className={section} aria-label="Recuperação automática">
        <SectionTitle title="Recuperação automática" description="O monitor pode reiniciar sozinho containers de túneis que ficarem fora do ar." />
        <div className={cx("divide-y", T.divide)}>
          <PermToggle
            boxed={false}
            title="Reiniciar túneis caídos"
            description="Não se aplica a túneis desligados pelo painel. Cada reinício fica registrado em Logs & Auditoria."
            on={s.auto_restart}
            onChange={(v) => set("auto_restart", v)}
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg">
          <Field label="Aguardar antes de reiniciar (min)">
            <Input inputMode="numeric" className={mono} disabled={!s.auto_restart} {...numField("auto_restart_min")} />
          </Field>
        </div>
      </section>

      <section aria-label="Sessões" className={cx(T.card, "p-gutter-lg flex flex-col md:flex-row md:items-center md:justify-between gap-gutter-md border-light-error/40 dark:border-dark-error/40")}>
        <div>
          <h2 className={cx("font-headline text-headline-sm", T.error)}>Encerrar todas as sessões</h2>
          <p className={cx("font-body text-body-sm mt-gutter-xs", T.muted)}>
            Desconecta imediatamente todos os usuários do painel, exceto você. Use após suspeita de vazamento de credenciais.
          </p>
        </div>
        <Button variant="danger" icon="logout" onClick={() => setRevoking(true)} className="shrink-0">
          Encerrar sessões
        </Button>
      </section>

      {revoking && (
        <Modal
          title="Encerrar todas as sessões"
          onClose={() => setRevoking(false)}
          footer={
            <>
              <Button variant="outline" onClick={() => setRevoking(false)}>
                Cancelar
              </Button>
              <Button variant="danger" icon="logout" onClick={revoke}>
                Encerrar sessões
              </Button>
            </>
          }
        >
          <p className={cx("font-body text-body-md", T.muted)}>Todos os outros usuários precisarão entrar novamente. Os túneis não são afetados.</p>
        </Modal>
      )}
    </>
  );
}
