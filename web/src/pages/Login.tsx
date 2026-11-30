import { useState, type FormEvent } from "react";
import { api, errMsg } from "../api";
import { AuthShell } from "../components/AuthShell";
import { Alert, Button, Field, Input } from "../components/ui";

export function Login({ onLogin }: { onLogin: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.login(username, password);
      onLogin();
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Entrar" description="Use suas credenciais do painel para gerenciar os túneis.">
      <form onSubmit={submit} className="flex flex-col gap-gutter-md">
        {error && <Alert>{error}</Alert>}
        <Field label="Usuário">
          <Input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
        </Field>
        <Field label="Senha">
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <Button type="submit" variant="primary" icon="login" busy={busy} className="w-full mt-gutter-xs">
          Entrar
        </Button>
      </form>
    </AuthShell>
  );
}
