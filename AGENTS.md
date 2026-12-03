# AGENTS.md — Guia Técnico para Agentes de IA

Referência rápida para trabalhar neste projeto. Evita ler README/DEPLOY na íntegra.

## Visão Geral

Container Podman unificado com 3 VPNs simultâneas:
- **openfortivpn** — SAML/MFA via Playwright/Chromium headless → interface `ppp0`
- **snx-rs** — Check Point VPN → interface `snx0` (nos túneis do painel; `snx-xfrm` em configs antigas sem `if-name`)
- **WireGuard** → interfaces `wg*` (uma por arquivo .conf)

Cada VPN rota apenas as sub-redes do seu cliente (sem conflito).

**Painel web (recomendado):** cria/edita/monitora as VPNs, um container por VPN, com credenciais em Podman secrets
(veja "Painel web" abaixo). O compose fica só para o próprio painel (`compose.panel.example.yaml`).

**Modo compose (alternativa sem painel):** `compose.example.yaml` → `compose.yaml` (gitignored).
Um container por VPN (netns isolado), mesma imagem; o entrypoint sobe só o que a config montada ativa.
openfortivpn tem dois modos via `FORTI_AUTH`: `saml` (padrão, `vpn_daemon.py`) ou `password` (`start-forti-password.sh`).

## Estrutura

```
vpners/
├── Dockerfile                    # Build multi-stage: snx-rs (Rust) + openfortivpn (C) + imagem final
├── entrypoint.sh                 # Orchestrador: sobe VPNs + socat, mantém container vivo
├── start.sh                      # LOCAL: build + run (gitignored)
├── scripts/
│   ├── start-forti-daemon.sh     # Executa vpn_daemon.py como vpndaemon via gosu (SAML)
│   ├── start-forti-password.sh   # openfortivpn usuário/senha (FORTI_AUTH=password), loop de reconexão
│   ├── start-snx.sh              # snx-rs (sem exec — watchdog pode gerenciar)
│   ├── snx-watchdog.sh           # Watchdog: ping healthcheck, restart com limite
│   ├── start-wireguard.sh        # wg-quick up por config + monitoramento
│   └── healthcheck.sh            # Verifica interfaces ativas
├── vpn-daemon/                   # Clonado via CI de moonlipe/openforti-saml-resolver (gitignored)
│   └── vpn_daemon.py             # Daemon Python: Playwright + openfortivpn SAML
├── compose.example.yaml          # Template compose: um serviço por VPN
├── compose.panel.example.yaml    # Template compose do painel web (projeto separado)
├── Dockerfile.panel              # Imagem do painel: React (Vite) → embed no binário Go
├── cmd/vpnhub-panel/             # main do painel (config só por env; PANEL_PORT obrigatória)
├── internal/
│   ├── podman/                   # cliente mínimo da API libpod (socket unix, sem cgo)
│   ├── store/                    # SQLite (modernc): users, sessions, vpns, grants, audit
│   ├── auth/                     # bcrypt, sessões (cookie, hash no banco), rate limit
│   ├── inventory/                # adota containers de VPN (label vpnhub.type ou imagem)
│   ├── monitor/                  # sonda via podman exec, eventos, auto-restart, webhook, captura do MFA
│   ├── tunnels/                  # Spec/Secrets das VPNs, render de wg0.conf/config.toml, Apply/Import/Remove
│   ├── config/                   # variáveis PANEL_* (env)
│   └── api/                      # REST JSON + SSE de logs, RBAC por VPN
├── web/                          # front React+TS (Vite); web/dist embutido via go:embed
├── .env.example                  # VPN_HUB_IMAGE para o compose
├── forti-daemon.env.example      # Template: VPN_GATEWAY, VPN_USERNAME, VPN_PASSWORD, FORTI_AUTH
├── snx-config.example.toml       # Template config snx-rs
├── wireguard.conf.example       # Template config WireGuard
└── .github/workflows/build-push.yml  # CI: build → ghcr.io/moonlipe/vpn-hub:latest
```

## Arquivos Críticos

### `entrypoint.sh`
- Cria `/etc/resolv.conf` gravável (com `--dns=none`)
- Sobe VPNs condicionalmente (só se config existir)
- Watchdog snx-rs condicional (só se `SNX_HEALTHCHECK_IP` definido)
- socat forwards via `SOCAT_FORWARDS` (formato: `porta:ip:porta,...`)
- `wait` mantém container vivo; cleanup mata processos filhos

### `vpn-daemon/vpn_daemon.py`
- Abre Chromium headless, navega para gateway SAML
- Microsoft MFA number-matching: seletor `#idRichContext_DisplaySign` (LINHA 288)
- Regex fallback: `(?:número|number|digite|enter)\s+(\d{2,3})` (LINHA 294)
- Volume `vpn-daemon-state` persiste sessão Azure AD (evita MFA a cada restart)
- Logs em `/var/log/vpn-hub/forti.log`

### `scripts/snx-watchdog.sh`
- Ping a cada 120s no `SNX_HEALTHCHECK_IP`
- Restart automático se falhar, limite 5 em 10min
- Logs em `/var/log/vpn-hub/snx-watchdog.log`

## Configuração

### Diretórios no servidor (`~/vpn-hub/`)
```
vpn-configs/
├── forti-daemon.env          # Credenciais openfortivpn
├── snx/config.toml           # Config snx-rs
└── wireguard/wg0.conf        # Config WireGuard
```

### Variáveis de Ambiente

| Variável | Obrigatória | Descrição |
|----------|-------------|-----------|
| `VPN_GATEWAY` | openfortivpn | URL do gateway |
| `VPN_USERNAME` | openfortivpn | Usuário |
| `VPN_PASSWORD` | openfortivpn | Senha |
| `FORTI_AUTH` | optional | `saml` (padrão) ou `password` |
| `FORTI_TRUSTED_CERT` | optional | sha256 do cert do gateway (modo password) |
| `SNX_HEALTHCHECK_IP` | snx-rs watchdog | IP para ping (ativa watchdog) |
| `SOCAT_FORWARDS` | optional | Port-forwards (`4000:10.0.0.100:3389,...`) |
| `VPN_DEBUG` | optional | Logs detalhados |
| `VPN_SCREENSHOTS` | optional | Salva screenshots do Chromium |

### Flags Podman (OBRIGATÓRIAS)

```
--privileged          # snx-rs escreve em /proc/sys (XFRM)
--device /dev/net/tun # interfaces tuneladas
--device /dev/ppp     # openfortivpn usa pppd
--dns=none            # resolv.conf gravável (snx-rs escreve nele)
--env-file            # credenciais nunca na imagem
```

## Servidor vs Local

| | Local | Servidor (Oracle) |
|---|---|---|
| Script | `start.sh` (build + run) | `start-gateway.sh` (pull + run) |
| Imagem | `vpn-hub:local` | `ghcr.io/moonlipe/vpn-hub:latest` |
| Config | `./vpn-config/` | `~/vpn-configs/` |
| Env file | `./vpn-config/forti-daemon.env` | `~/vpn-configs/forti-daemon.env` |

## Painel web

- Compose próprio (`-p vpnhub-panel`), fala com o Podman via socket montado. Se a WG de administração roda num container,
  o painel usa `network_mode: container:<wg>` + `PANEL_LISTEN_HOST` (não gerenciar essa VPN pelo painel).
- Adota containers existentes (label `vpnhub.type` ou imagem; ignora `--rm`); ações = start/stop/restart; logs via SSE.
- Acesso por perfis (`internal/store/profiles.go`): perms power/edit/reveal/settings + escopo de VPNs;
  `users.is_admin` = superadmin. VPN fora do escopo → 404.
- `internal/monitor`: sonda via `podman exec` (sem mudar a imagem), status com histerese de 2 coletas,
  amostras por minuto (`samples`), eventos (`events`) do monitor + `podman events` + auditoria, webhook, auto-restart.
- Chave privada WG nunca é lida (`wg show` só de public-key/endpoints/handshakes); endpoint/chave pública
  só via `GET /api/vpns/{id}/secrets` (perm reveal, auditado).
- Front: Tailwind v4 com os tokens do design Hub VPN em `web/src/styles.css`; fontes/ícones self-hosted (CSP `'self'`).
- `Config.Env` do inspect contém senhas: **nunca** devolver pela API.
- Logs de arquivo usam `podman exec tail -F`; o PID é morto ao fim do stream
  (o Podman não fecha o pipe do exec quando o cliente desconecta).
- `web/dist/.gitkeep` precisa existir para o `go build` sem rodar o npm.
- Túneis gerenciados (`internal/tunnels`, `internal/api/handlers_tunnels.go`): só superadmin (`adminOnly`).
  Spec sem segredos em `vpns.spec`; segredos em Podman secrets `vpnhub.<container>.{store,password,wgconf,snxconf}`
  (`store` = JSON com tudo, nunca montado). `Apply` grava secrets antes de remover o container. Labels `vpnhub.managed=true`.
  "Assumir gerenciamento" (`Import`) lê env/config de um container do compose e o recria gerenciado.
- Export/import (`handlers_tunnels.go`, `web/src/components/TunnelImport.tsx`): `GET /api/tunnels/export` e
  `/api/tunnels/{id}/export` (só superadmin, auditado `tunnel.export`), formato `vpnhub-tunnels` v1 = Spec sem `state_volume`
  + `needs` (quais segredos existiam). **Nunca** incluir valores de segredos. A importação não tem endpoint: o front sanitiza o
  arquivo e chama `POST /api/tunnels` por túnel (o `decodeJSON` rejeita campos extras).
- Estado após reboot (`internal/bootstate`): `vpns.desired_state` (`running`/`stopped`) é gravado pelas ações
  start/stop/restart e pelo `Apply`; o inventário preenche o vazio com o estado atual. Ao subir, se o `boot_id` do kernel
  mudou (salvo em `settings` como `meta.boot_id`), o painel liga/desliga os túneis (duas passadas, 45 s entre elas).
  Túneis gerenciados usam `restart=on-failure` (o `podman-restart.service` não os liga; com `always` ligaria até os
  desligados). Não atualizar o estado por `podman events`: o `stop --all` do shutdown marcaria tudo como desligado.
- Criação que falha no Podman é desfeita (container, secrets e linha do banco); o volume `<nome>-state` fica.
- MFA do Forti SAML (`internal/monitor/mfa.go`): `tail -F` do `vpn_daemon.log` por container; `GET /api/mfa` + banner global no front.

### Chaves do config.toml do snx-rs (não inventar nomes)

As chaves são as opções longas de `snx-rs --help`: `server-name`, `login-type` (ex.: `vpn_Username_Password`;
`snx-rs -m info -s <servidor>` lista os do gateway), `user-name`, `password` (**em base64**), `if-name`,
`default-route = false`, `add-routes = "a,b"` (string separada por vírgula), `ignore-server-cert`, `tunnel-type`.
`auth-type`, `routes` e `no-default-route` **não existem** e causam
`Missing required parameters: server name and/or login type`. O painel guarda a senha em texto no secret
e converte para base64 ao gerar o toml; `Import` faz o caminho inverso.

## Correções Aplicadas (não reverter)

1. **MFA selector**: `#idRichContext_DisplaySignNumber` → `#idRichContext_DisplaySign` (Microsoft mudou o DOM)
2. **Regex MFA**: `[^\d]{0,40}` → `\s` (pula newline entre label e número)
3. **snx-watchdog**: sem `tee -a` (evita log duplicado)
4. **PPP no Oracle**: `modprobe ppp_generic` + `chmod 666` (NÃO precisa trocar kernel)
5. **start-snx.sh**: sem `exec` (watchdog precisa controlar o processo)
6. **Painel/snx**: chaves e senha base64 do toml (seção acima); a sonda lê `server-name` (com hífen)
7. **Modal do front**: `onClose` fica num ref; um efeito com `onClose` nas deps roubava o foco a cada tecla

## Comandos Úteis

```bash
# Status
podman exec vpn-hub ip -brief addr show    # interfaces ativas
podman exec vpn-hub ip route show          # rotas
podman exec vpn-hub tail -f /var/log/vpn-hub/forti.log  # openfortivpn
podman exec vpn-hub tail -f /opt/vpn-daemon/.local/share/vpn-daemon/openfortivpn_saml.log

# Debug
podman exec vpn-hub cat /opt/vpn-daemon/.local/share/vpn-daemon/openfortivpn_saml.log

# Reiniciar
podman rm -f vpn-hub && bash start-gateway.sh  # servidor
podman rm -f vpn-hub && bash start.sh          # local

# PPP (servidor)
sudo modprobe ppp_generic
sudo chmod 666 /dev/ppp
```

## Troubleshooting Rápido

| Erro | Solução |
|------|---------|
| `Module ppp not found` | `sudo modprobe ppp_generic` |
| `/dev/ppp: Permission denied` | `sudo chmod 666 /dev/ppp` |
| `pppd: The kernel does not support PPP` | `sudo modprobe ppp_generic` |
| `VPN não subiu — ppp0` | Verificar openfortivpn_saml.log |
| `chrome-error://` | Sessão expirada, deletar volume vpn-daemon-state |
| MFA `500` em vez de número | Selector antigo, rebuildar imagem |
| snx-xfrm cai | Verificar config: `vpn_Username_Password` (case-sensitive) |
| snx-rs `Missing required parameters` | Chaves inválidas no toml: usar `login-type`/`add-routes` |
| snx-rs `Invalid symbol N, offset M` | `password` no toml fora de base64 |

## CI/CD

Push no `main` → GitHub Actions → `ghcr.io/moonlipe/vpn-hub:latest`
- CI clona `vpn-daemon` de `moonlipe/openforti-saml-resolver`
- Local: `vpn-daemon/` é gitignored, clonar manualmente para build

## Azure AD

- Sessão salva em `vpn-daemon-state` (volume persistente)
- Janela MFA: ~14 dias sem pedir novamente
