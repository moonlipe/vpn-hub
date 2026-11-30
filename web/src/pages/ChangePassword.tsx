import { api } from "../api";
import { AuthShell } from "../components/AuthShell";
import { PasswordForm } from "../components/PasswordForm";
import { Button } from "../components/ui";

export function ChangePassword({ onDone }: { forced?: boolean; onDone: () => void }) {
  return (
    <AuthShell title="Defina sua senha" description="Sua senha atual é provisória. Escolha uma nova senha para continuar.">
      <PasswordForm onDone={onDone} submitLabel="Salvar e continuar" />
      <Button
        variant="ghost"
        icon="logout"
        onClick={() => api.logout().finally(() => location.reload())}
        className="self-start"
      >
        Sair
      </Button>
    </AuthShell>
  );
}
