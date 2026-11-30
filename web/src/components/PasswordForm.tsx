import { useState, type FormEvent } from "react";
import { api, errMsg } from "../api";
import { Alert, Button, Field, Input } from "./ui";

export function PasswordForm({ onDone, submitLabel = "Alterar senha" }: { onDone: () => void; submitLabel?: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) {
      setError("A confirmação não confere com a nova senha.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      onDone();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-gutter-md">
      {error && <Alert>{error}</Alert>}
      <Field label="Senha atual">
        <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </Field>
      <Field label="Nova senha" hint="Mínimo de 10 caracteres.">
        <Input type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
      </Field>
      <Field label="Confirmar nova senha">
        <Input type="password" autoComplete="new-password" minLength={10} value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
      </Field>
      <div>
        <Button type="submit" variant="primary" icon="key" busy={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
