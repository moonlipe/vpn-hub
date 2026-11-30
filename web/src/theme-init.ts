// Aplica o tema salvo antes do React montar (padrão do design: escuro).
try {
  if (localStorage.getItem("vpnhub-theme") === "light") document.documentElement.classList.remove("dark");
} catch {
  /* armazenamento indisponível: mantém o escuro */
}
