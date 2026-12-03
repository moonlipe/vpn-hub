# VPN Hub Unificado — Podman

Imagem container com **openfortivpn** (SAML/MFA via Playwright/Chromium headless), **snx-rs** (Check Point) e **WireGuard** — túneis simultâneos, cada um roteando apenas as sub-redes do cliente.

Há três jeitos de usar, do mais completo ao mais simples:

| Modo | Para quê | Onde |
|---|---|---|
| **Painel web** (recomendado) | Criar, editar e monitorar as VPNs pelo navegador, com login, perfis, MFA ao vivo e senhas em Podman secrets | [Painel web](#painel-web-vpnhub-panel) |
| **Compose** | Um container por VPN, definido em arquivos | [Compose](#compose--um-container-por-vpn-várias-instâncias) |
| **Container único** (legado) | Todas as VPNs no mesmo container | [Rodar](#rodar-container-único--legado) |

No servidor Oracle Cloud, veja também o [DEPLOY-ORACLE.md](DEPLOY-ORACLE.md).

## Estrutura do projeto

```
vpners/
├── Dockerfile                    # Build multi-stage (snx-rs, openfortivpn, imagem final)
├── entrypoint.sh                 # Inicia todos os túneis + socat forwards
├── scripts/
│   ├── start-forti-daemon.sh     # Daemon Python (SAML/Chromium) como vpndaemon
│   ├── start-snx.sh              # snx-rs com config.toml
│   ├── snx-watchdog.sh           # Watchdog: monitora VPN e reinicia snx-rs
│   ├── start-wireguard.sh        # wg-quick up por config + monitoramento
│   └── healthcheck.sh            # Verifica interfaces ativas
├── vpn-daemon/                   # Clonado via CI (não versionado neste repo)
├── forti-daemon.env.example      # Template de credenciais openfortivpn
├── snx-config.example.toml       # Template config snx-rs
├── wireguard.conf.example        # Template config WireGuard
├── compose.example.yaml          # Template compose: um container por VPN
├── compose.panel.example.yaml    # Template compose do painel web
├── panel.env.example             # Variáveis do painel
├── .env.example                  # Imagens e porta do painel para os composes
├── deploy/                       # Scripts de migração e start-server.sh (servidor)
├── Dockerfile.panel              # Imagem do painel (front React embutido no binário Go)
├── cmd/vpnhub-panel/             # main do painel
├── internal/                     # painel: api, auth, store, podman, monitor, tunnels, inventory
└── web/                          # front do painel (React + TypeScript + Tailwind)
```

## Pré-requisitos no host

- **Podman** (ou Docker)
- **`/dev/net/tun`** disponível
- **`/dev/ppp`** com permissão adequada

```bash
# Verificar e configurar PPP (necessário para openfortivpn)
sudo modprobe ppp_generic
sudo chmod 666 /dev/ppp

# Verificar
ls -la /dev/net/tun /dev/ppp
```

> **Rootless Podman**: o snx-rs precisa de `--privileged` porque escreve em `/proc/sys` para configurar XFRM. O entrypoint também lida com `/etc/resolv.conf` read-only usando `--dns=none`.

## Build da imagem

```bash
# Clone o vpn-daemon (repo público) na pasta do projeto
git clone https://github.com/moonlipe/openforti-saml-resolver.git vpn-daemon

# Build
podman build -t vpn-hub:latest .
```

Ou faça push no branch `main` — o GitHub Actions builda e publica em `ghcr.io/moonlipe/vpn-hub:latest` automaticamente.

## Configuração

### openfortivpn (SAML)

```bash
cp forti-daemon.env.example forti-daemon.env
chmod 600 forti-daemon.env
# Preencha VPN_GATEWAY, VPN_USERNAME, VPN_PASSWORD
```

#### openfortivpn só com usuário/senha (sem SAML)

Para gateways sem SAML, adicione `FORTI_AUTH=password` no mesmo env file. O container roda o `openfortivpn` direto (sem Chromium), com reconexão automática.

| Variável | Descrição |
|----------|-----------|
| `FORTI_AUTH` | `saml` (padrão) ou `password` |
| `FORTI_TRUSTED_CERT` | sha256 do certificado do gateway (se não for de CA pública) |
| `FORTI_REALM` | Realm de autenticação (opcional) |
| `FORTI_SET_DNS` | `1` (padrão) aplica o DNS do gateway, `0` não aplica |
| `FORTI_EXTRA_ARGS` | Flags extras para o `openfortivpn` |

### snx-rs (Check Point)

```bash
mkdir -p ~/vpn-configs/snx
cp snx-config.example.toml ~/vpn-configs/snx/config.toml
# Edite server-name, login-type (veja `snx-rs -m info -s <servidor>`) e, se usar senha, user-name/password (base64)
```

### WireGuard

```bash
mkdir -p ~/vpn-configs/wireguard
cp wireguard.conf.example ~/vpn-configs/wireguard/wg0.conf
chmod 600 ~/vpn-configs/wireguard/wg0.conf

# Para múltiplos túneis, copie com nomes diferentes:
cp wireguard.conf.example ~/vpn-configs/wireguard/cliente-a.conf
cp wireguard.conf.example ~/vpn-configs/wireguard/cliente-b.conf
```

## Compose — um container por VPN (várias instâncias)

> Com o painel web, prefira criar os túneis por ele (seção [Túneis gerenciados](#túneis-gerenciados-pelo-painel)); o compose passa a ser só do painel. Este modo continua valendo para quem não usa o painel.

Para subir **vários** openfortivpn, WireGuard ou snx-rs ao mesmo tempo, use o compose: cada VPN roda num container próprio, com namespace de rede isolado (todos podem usar `ppp0`/`wg0` sem conflito).

```bash
cp compose.example.yaml compose.yaml   # gitignored — edite os serviços
cp .env.example .env                   # VPN_HUB_IMAGE

# Uma config por instância
vpn-config/
├── forti/cliente-a.env        # SAML
├── forti/cliente-b.env        # FORTI_AUTH=password
├── snx/cliente-c.toml
└── wireguard/cliente-d.conf

podman compose up -d                     # tudo
podman compose up -d forti-cliente-a     # uma VPN só
podman compose logs -f forti-cliente-a
podman compose exec forti-cliente-a tail -f /var/log/vpn-hub/forti.log
```

Para adicionar uma instância, copie um bloco de serviço e troque nome, arquivo de config, volume de estado (forti SAML) e portas do socat. Cada instância forti SAML precisa de **seu próprio volume** de estado (sessão Azure AD).

Build local: `podman build -t vpn-hub:local .` e `VPN_HUB_IMAGE=vpn-hub:local` no `.env`.

## Painel web (vpnhub-panel)

Painel em Go (API + React embutido no binário) para ver e operar as VPNs pelo navegador, com login e permissões por VPN. Roda num **compose separado** e fala com o Podman pelo socket da API.

**O que faz:** adota os containers de VPN que já existem (label `vpnhub.type` ou imagem `vpn-hub`; containers `--rm` são ignorados) e oferece:

- **Dashboard** — KPIs (containers no ar, tráfego atual e pico, latência vs. SLA, alertas) e gráfico de tráfego RX/TX de 24h/7d/30d.
- **Túneis VPN** — tabela com status real do túnel (ativa, degradada, offline, desligada), liga/desliga/reinicia, inspetor com IP no túnel, sub-redes roteadas, MTU, handshake e latência. Endpoints e chaves públicas ficam mascarados e só aparecem para quem pode revelá-los (cada revelação é auditada).
- **Logs & Auditoria** — eventos do monitor (queda, degradação, retorno), do Podman (start, stop, encerramento com erro, OOM) e ações de usuários, mais um console ao vivo do container e dos arquivos em `/var/log/vpn-hub/`.
- **Perfis de acesso**, **Usuários**, **Configurações** (SLA, webhook de notificação, reinício automático de túneis caídos, encerrar sessões) e **Minha conta**.

As métricas vêm de uma sonda executada a cada `PANEL_METRICS_INTERVAL` via `podman exec` (contadores de `/proc/net/dev`, `ip`, `wg show` e ping no alvo de latência); a imagem das VPNs não muda. A chave privada do WireGuard e as variáveis de ambiente dos containers nunca saem do servidor.

```bash
systemctl --user enable --now podman.socket   # API do Podman (rootless)
cp compose.panel.example.yaml compose.panel.yaml
cp panel.env.example panel.env
# no .env: PANEL_PORT e PANEL_BIND_IP (IP do host na VPN WireGuard de administração)
podman compose -p vpnhub-panel -f compose.panel.yaml up -d
podman logs vpnhub-panel        # senha inicial do admin, se não definida em panel.env
```

A porta só é publicada em `PANEL_BIND_IP`, então o painel não fica exposto na interface pública. Não é preciso abrir a porta no firewall.
Se a VPN de administração roda num container (o IP dela não existe no host e o `up` falha com `cannot assign requested address`), veja [VPN de administração dentro de um container](DEPLOY-ORACLE.md#vpn-de-administração-dentro-de-um-container).

**Permissões:** o acesso é dado por **perfis**. Cada perfil tem um escopo de túneis (lista explícita ou "todos, inclusive futuros"), membros e permissões que se somam quando o usuário está em mais de um perfil:

| Permissão | Pode |
|---|---|
| (membro) | ver status, métricas, eventos e logs dos túneis do escopo |
| Ligar / desligar túneis | ligar, desligar e reiniciar containers |
| Editar túneis | nome de exibição e alvo de latência |
| Revelar endpoints e chaves | desmascarar gateway/endpoint e chaves públicas |
| Configurações globais | SLA, notificações, perfis e usuários (vê também eventos do painel) |
| (só superadmin) | criar, editar, importar e excluir túneis |

Superadministradores ignoram perfis e são os únicos que concedem o papel de superadmin ou a permissão de configurações globais. Túneis fora do escopo não aparecem. Senhas criadas ou redefinidas por terceiros são provisórias (troca obrigatória no primeiro login). Eventos ficam 90 dias; métricas, 31.

### Túneis gerenciados pelo painel

Superadministradores criam, editam e excluem túneis pela tela **Túneis VPN** (botão **Novo túnel**). Nenhum outro perfil pode, porque criar containers privilegiados equivale a ter acesso ao Podman do host. Com o painel, ele passa a ser a fonte da verdade das VPNs; o compose fica só para o próprio painel.

- **Engines:** FortiGate (SAML ou usuário/senha), WireGuard (gera a chave no servidor ou aceita uma existente; dá para colar um `.conf`) e Check Point (snx-rs). Port-forwards, DNS e debug são comuns a todas.
- **Segredos:** senhas, chave privada e PSKs viram **Podman secrets** (`vpnhub.<container>.*`), montados com modo 0400 ou injetados como variável. Não aparecem no `podman inspect` nem na API; o editor só mostra "mantida" e campo em branco preserva o valor.
- **Container:** a imagem vem de `PANEL_VPN_IMAGE`; labels `vpnhub.type` e `vpnhub.managed=true`; `restart=on-failure` (quem religa no boot é o painel, veja abaixo). A porta de escuta do WireGuard é publicada em UDP e os port-forwards em TCP, no IP definido por `PANEL_FORWARD_BIND_IP` (vazio = todas as interfaces). Forti ganha o volume `<container>-state` com a sessão SAML.
- **Editar** recria o container (o túnel cai por alguns segundos). **Excluir** remove o container e os secrets; o volume de sessão do Forti só sai se você marcar a opção.
- **MFA ao vivo:** quando um Forti SAML pede aprovação, o número aparece num banner no topo de todas as telas, para quem vê aquele túnel, e é enviado ao webhook, se configurado.
- **Containers do compose:** no inspetor, **Assumir gerenciamento** lê a configuração atual (variáveis, config montada, volume de sessão), grava os segredos como secrets e recria o container. Depois, tire o serviço do `compose.yaml`.

#### Como criar uma VPN pelo painel

1. Entre como superadministrador, abra **Túneis VPN** e clique em **Novo túnel**.
2. Escolha a engine e preencha **Identificação**: nome do container (minúsculas, números, `.` `_` `-`; não muda depois), nome de exibição e, opcionalmente, o alvo de latência (IP do outro lado, usado no ping de saúde).
3. Preencha os campos da engine (tabela abaixo), os **port-forwards** e, se precisar, o **Avançado** (DNS do container e logs detalhados).
4. **Criar túnel.** Na primeira vez a imagem é baixada, o que pode levar alguns minutos. O painel abre o inspetor do novo túnel.

| Engine | Campos principais |
|---|---|
| **FortiGate** | Gateway (`host:porta`), usuário, senha e autenticação. **SAML**: a sessão Microsoft fica no volume `<container>-state` (~14 dias sem novo MFA) e o número do MFA aparece no banner. **Usuário/senha**: aceita certificado confiável (sha256), realm e flags extras. |
| **WireGuard** | Chave privada (gerar no servidor ou usar uma existente), endereço, DNS, MTU, porta de escuta e peers (chave pública, endpoint, AllowedIPs, keepalive, PSK opcional). **Importar .conf** preenche tudo a partir de um arquivo colado. AllowedIPs `0.0.0.0/0` é recusado. |
| **Check Point** | Servidor, **tipo de login** do gateway, usuário e senha, IP do watchdog e opções extras do TOML. Para ver os tipos de login do gateway: `snx-rs -m info -s <servidor>` (ex.: `vpn_Username_Password`). A senha pode ser digitada em texto ou colada em base64, de um `config.toml` antigo; o painel converte. Sub-redes são opcionais: vazio usa as rotas do gateway. |

**Port-forwards:** cada linha publica uma porta do host que encaminha, pelo túnel, para um serviço do cliente (por exemplo `4000 → 10.0.0.100:3389` para RDP). Só essas portas saem do container; o host não alcança as sub-redes do cliente diretamente, o que mantém as VPNs isoladas entre si.

**Depois de criado:** o inspetor tem **Editar configuração**, **Exportar configuração**, **Excluir túnel** e **Assumir gerenciamento** (para containers que vieram do compose). Para testar o caminho de um port-forward, use `podman exec <container> ping <ip-do-cliente>`.

#### Exportar e importar túneis

Só superadministradores. **Exportar** (no inspetor, um túnel; no topo da tela, **Exportar todos**) baixa um JSON com a configuração dos túneis gerenciados: engine, gateway, usuário, peers, rotas, port-forwards, DNS e alvo de latência. **Importar** lê esse arquivo e abre cada túnel no formulário de criação, já preenchido, para você conferir e criar. Serve para migrar de servidor, clonar um túnel ou guardar a configuração.

O arquivo **nunca traz segredos**: senhas, chave privada do WireGuard e PSKs ficam de fora (o arquivo só indica quais existiam) e precisam ser preenchidos de novo ao importar. Consequências:

- **WireGuard:** a chave privada gerada pelo painel não sai dele. Para o outro lado continuar aceitando, cole a chave original; se gerar uma nova, cadastre a nova chave pública no peer remoto.
- **Forti SAML:** a sessão salva não vai no arquivo; o primeiro acesso pede login e MFA.
- **Backup:** o export guarda só a configuração. Um backup completo precisa também dos Podman secrets (`~/.local/share/containers/storage/secrets`) e do volume do painel.

O arquivo não tem senhas, mas tem gateways, usuários e IPs dos clientes: trate como documento interno. Cada exportação fica registrada na auditoria (`tunnel.export`).

**Limites conhecidos:** dois túneis WireGuard no mesmo host se alcançam por `host.containers.internal:<porta>`, não pelo IP da LAN do host. Os segredos ficam em Podman secrets, protegidos por permissão de arquivo (`600`) e sem criptografia em repouso; para proteger discos e backups, use criptografia de disco no servidor.

**Reboot do servidor:** o painel guarda se cada túnel está ligado ou desligado (muda ao ligar/desligar/reiniciar pelo painel e ao criar ou reconfigurar um túnel). Ao subir depois de um reboot do host, liga os que estavam ligados e desliga os que estavam desligados; os eventos aparecem como `boot.start`/`boot.stop`. Reiniciar só o painel não mexe nos túneis. Ligar ou desligar pela linha de comando (`podman start/stop`) não altera esse estado.

O painel (`restart: always`) precisa subir sozinho no boot (Podman rootless):

```bash
systemctl --user enable podman-restart.service
loginctl enable-linger "$USER"
```

Túneis gerenciados criados antes dessa versão ainda têm `restart=always`: sobem sozinhos no boot e, se estavam desligados, o painel os desliga logo depois. Reconfigurar (salvar) o túnel recria o container com `on-failure`.

#### Variáveis do painel

Definidas em `panel.env` (e `PANEL_PORT`/`PANEL_BIND_IP` no `.env` ao lado do compose). Só `PANEL_PORT` é obrigatória.

| Variável | Padrão | Descrição |
|---|---|---|
| `PANEL_PORT` | *(obrigatória)* | Porta HTTP do painel |
| `PANEL_BIND_IP` | *(obrigatória no compose)* | IP do host onde a porta é publicada (o da VPN de administração) |
| `PANEL_LISTEN_HOST` | *(todas as interfaces)* | IP em que o processo escuta dentro do container; usado quando o painel compartilha a rede do container da WireGuard de administração ([DEPLOY-ORACLE.md](DEPLOY-ORACLE.md#vpn-de-administração-dentro-de-um-container)) |
| `PANEL_ADMIN_USER` | `admin` | Nome do primeiro superadmin (só com o banco vazio) |
| `PANEL_ADMIN_PASSWORD` | *(gerada)* | Senha inicial (mín. 10 caracteres); sem ela, uma é gerada e mostrada uma vez em `podman logs` |
| `PANEL_SESSION_TTL` | `12h` | Expiração da sessão por inatividade (máximo absoluto: 7 dias) |
| `PANEL_COOKIE_SECURE` | `false` | `true` só se servido via HTTPS |
| `PANEL_SYNC_INTERVAL` | `15s` | Descoberta de containers de VPN |
| `PANEL_METRICS_INTERVAL` | `15s` | Coleta de métricas e status dos túneis |
| `PANEL_IMAGE_MATCH` | `vpn-hub` | Texto que a imagem deve conter para o container ser adotado |
| `PANEL_VPN_IMAGE` | `ghcr.io/moonlipe/vpn-hub:latest` | Imagem dos túneis criados pelo painel |
| `PANEL_FORWARD_BIND_IP` | *(todas as interfaces)* | IP do host onde port-forwards e a porta de escuta do WireGuard são publicados |
| `PANEL_DATA_DIR` / `PODMAN_SOCKET` | `/data` / `/run/podman/podman.sock` | Ajustados no compose; só mude em desenvolvimento |

**Desenvolvimento:**

```bash
PANEL_PORT=8080 PANEL_DATA_DIR=./.panel-data \
  PODMAN_SOCKET=$XDG_RUNTIME_DIR/podman/podman.sock go run ./cmd/vpnhub-panel
cd web && npm install && npm run dev       # Vite com proxy de /api para :8080
```

Build da imagem: `podman build -f Dockerfile.panel -t vpn-hub-panel:local .` (o CI publica `ghcr.io/moonlipe/vpn-hub-panel:latest`).

## Rodar (container único — legado)

> Mantido por compatibilidade. Para novas instalações, use o painel ou o compose: no container único todas as VPNs dividem a mesma rede, e um `pkill` ou uma rota conflitante em uma afeta as outras.

### Local (build + execução)

```bash
# Build e execução em um comando
./start.sh

# Ou manualmente
podman build -t vpn-hub:local .
podman run -d \
  --name vpn-hub \
  --privileged \
  --device /dev/net/tun \
  --device /dev/ppp \
  --sysctl net.ipv4.ip_forward=1 \
  --dns=none \
  --env-file forti-daemon.env \
  -e SOCAT_FORWARDS="4000:10.0.0.100:3389" \
  -v ~/vpn-configs/snx:/etc/vpn-hub/snx:Z \
  -v ~/vpn-configs/wireguard:/etc/vpn-hub/wireguard:Z \
  -v vpn-daemon-state:/opt/vpn-daemon/.local:Z \
  -p 4000:4000 \
  --restart unless-stopped \
  vpn-hub:local
```

### Servidor (Oracle Cloud)

```bash
# Usar start-gateway.sh (já configurado com paths do servidor)
./start-gateway.sh

# Ou manualmente
podman pull ghcr.io/moonlipe/vpn-hub:latest
podman run -d \
  --name vpn-hub \
  --privileged \
  --device /dev/net/tun \
  --device /dev/ppp \
  --sysctl net.ipv4.ip_forward=1 \
  --dns=none \
  --env-file ~/vpn-configs/forti-daemon.env \
  -e SOCAT_FORWARDS="4000:10.0.0.100:3389" \
  -v ~/vpn-configs/snx:/etc/vpn-hub/snx:Z \
  -v ~/vpn-configs/wireguard:/etc/vpn-hub/wireguard:Z \
  -v vpn-daemon-state:/opt/vpn-daemon/.local:Z \
  -p 4000:4000 \
  --restart unless-stopped \
  ghcr.io/moonlipe/vpn-hub:latest
```

Flags obrigatórias:
- `--privileged`: necessário para snx-rs escrever em `/proc/sys` (XFRM)
- `--device /dev/net/tun`: para criar interfaces de rede
- `--device /dev/ppp`: para o openfortivpn usar pppd
- `--dns=none`: evita que o Podman monte `/etc/resolv.conf` read-only (snx-rs tenta escrever nele)
- `--env-file`: credenciais nunca entram na imagem
- `vpn-daemon-state`: persiste sessão do navegador (evita MFA a cada restart)

## Port-forwards com socat

Exponha serviços de sub-redes atrás dos túneis:

```bash
# formato: porta_local:ip_destino:porta_destino (separados por vírgula)
-e SOCAT_FORWARDS="4000:10.0.0.100:3389,4010:10.0.0.200:3389"
-p 4000:4000 -p 4010:4010
```

## Watchdog snx-rs (auto-restart)

O snx-rs pode perder conectividade mesmo mantendo o processo ativo. O watchdog monitora a VPN via ping e reinicia automaticamente quando a conexão cai.

### Como funciona

1. A cada 120s, faz `ping` para um IP interno da VPN (`SNX_HEALTHCHECK_IP`)
2. Se o ping falhar ou o processo snx-rs morrer, reinicia automaticamente
3. Limite de 5 restarts em 10 minutos (evita loop infinito)
4. Logs em `/var/log/vpn-hub/snx-watchdog.log`

### Ativar

```bash
podman run -d \
  --name vpn-hub \
  --privileged \
  --device /dev/net/tun \
  --device /dev/ppp \
  --dns=none \
  -e SNX_HEALTHCHECK_IP="10.20.0.1" \
  -v ~/vpn-configs/snx:/etc/vpn-hub/snx:Z \
  ...
```

### Variáveis de ambiente

| Variável | Padrão | Descrição |
|---|---|---|
| `SNX_HEALTHCHECK_IP` | *(vazio)* | IP interno da VPN para ping. Se não definido, watchdog desabilitado |
| `SNX_CHECK_INTERVAL` | `120` | Intervalo entre checks (segundos) |
| `SNX_RESTART_LIMIT` | `5` | Máximo de restarts em 10 minutos |

### Sem watchdog

Se `SNX_HEALTHCHECK_IP` não estiver definido, o snx-rs roda normalmente sem monitoramento (comportamento anterior).

## Primeira execução (MFA)

1. Acompanhe os logs: `podman logs -f vpn-hub`
2. O daemon abre Chromium headless, navega para o gateway e aguarda MFA
3. Aprovação acontece no **celular** (Microsoft Authenticator) — confirme o número exibido no log
4. Após aprovação, sessão fica salva no volume `vpn-daemon-state`
5. Próximas reconexões (dentro da janela de 14 dias) não pedem MFA

> **Nota**: O seletor Microsoft para number-matching foi atualizado para `#idRichContext_DisplaySign` (a Microsoft mudou o DOM). Isso já está corrigido na versão mais recente da imagem.

### Modo debug (com screenshots)

```bash
podman run --rm -it \
  --privileged \
  --device /dev/net/tun \
  --device /dev/ppp \
  --dns=none \
  --env-file forti-daemon.env \
  -e VPN_SCREENSHOTS=1 -e VPN_DEBUG=1 \
  -v vpn-daemon-state:/opt/vpn-daemon/.local:Z \
  ghcr.io/moonlipe/vpn-hub:latest
```

Screenshots ficam em `/opt/vpn-daemon/.local/share/vpn-daemon/screenshots/` dentro do container.

## Verificar túneis

```bash
# Ver interfaces ativas (deve mostrar ppp0, snx0/snx-xfrm, wg*)
podman exec vpn-hub ip -brief addr show

# Verificar interface ppp0 especificamente
podman exec vpn-hub ip addr show ppp0

# Ver rotas ativas
podman exec vpn-hub ip route show

# Verificar logs do openfortivpn para confirmar tunnel
podman exec vpn-hub tail -f /opt/vpn-daemon/.local/share/vpn-daemon/openfortivpn_saml.log
```

## Logs

```bash
podman exec vpn-hub tail -f /var/log/vpn-hub/forti.log
podman exec vpn-hub tail -f /var/log/vpn-hub/snx.log
podman exec vpn-hub tail -f /var/log/vpn-hub/snx-watchdog.log
podman exec vpn-hub tail -f /var/log/vpn-hub/wireguard-wg0.log
podman exec vpn-hub tail -f /var/log/vpn-hub/socat.log
```

## Roteamento simultâneo

Cada VPN roteia **apenas** as sub-redes do seu cliente (`default-route = false` / `AllowedIPs` restrito), então as interfaces coexistem sem conflito. Se algum cliente exigir 0.0.0.0/0, será necessário policy routing com tabelas separadas + `ip rule`.

## Segurança

- Credenciais nunca entram na imagem — via `--env-file` ou, nos túneis criados pelo painel, via Podman secrets
- O painel nunca deve ser exposto na internet: publique-o só no IP da VPN de administração (`PANEL_BIND_IP`)
- Daemon roda como `vpndaemon` (não-root) com sudo restrito ao `openfortivpn`
- `NET_ADMIN` é privilégio elevado — trate o host como perímetro de confiança
- Volume `vpn-daemon-state` guarda sessão de auth — trate como credencial

## Variáveis de ambiente

| Variável | Padrão | Descrição |
|----------|--------|-----------|
| `VPN_GATEWAY` | *(obrigatório)* | URL do gateway VPN (openfortivpn) |
| `VPN_USERNAME` | *(obrigatório)* | Usuário VPN |
| `VPN_PASSWORD` | *(obrigatório)* | Senha VPN |
| `VPN_HEADLESS` | `1` | Executar Chromium em modo headless |
| `VPN_DEBUG` | `0` | Ativar logs detalhados |
| `VPN_SCREENSHOTS` | `0` | Salvar screenshots do processo |
| `SNX_HEALTHCHECK_IP` | *(vazio)* | IP para ping de healthcheck (ativa watchdog) |
| `SNX_CHECK_INTERVAL` | `120` | Intervalo entre checks (segundos) |
| `SNX_RESTART_LIMIT` | `5` | Máximo de restarts em 10 minutos |
| `SOCAT_FORWARDS` | *(vazio)* | Port-forwards via socat (formato: `porta:ip:porta,...`) |

## Troubleshooting

| Erro | Causa | Solução |
|------|-------|---------|
| `Module ppp not found` | Módulo não carregado | `sudo modprobe ppp_generic` |
| `/dev/ppp: Permission denied` | Rootless mapeia como nobody | `sudo chmod 666 /dev/ppp` no host |
| `Couldn't open /dev/ppp` | Device não existe | `sudo modprobe ppp_generic` geralmente cria |
| `pppd: The kernel does not support PPP` | Módulo ppp_generic não carregado | `sudo modprobe ppp_generic` |
| MFA pede toda vez | Volume de sessão não persistente | Usar `-v vpn-daemon-state:/opt/vpn-daemon/.local:Z` |
| snx-xfrm cai | Config com login-type errado | Usar `vpn_Username_Password` (case-sensitive) |
| ppp0 não sobe | Permissão ou módulo | Verificar `modprobe` + `chmod` |
| chrome-error:// | Sessão SAML expirada | Deletar volume `vpn-daemon-state` e reiniciar |
| `Missing required parameters: server name and/or login type` (snx-rs) | `config.toml` com chaves que o snx-rs não conhece (`auth-type`, `routes`) | Usar `login-type` e `add-routes`; veja `snx-config.example.toml` |
| `Invalid symbol ..., offset ...` (snx-rs) | `password` do toml em texto puro | O snx-rs exige base64: `printf '%s' 'senha' \| base64` (o painel converte sozinho) |
| Porta publicada (`4000`) não abre | Destino do forward sem resposta (firewall do cliente) ou porta errada | `podman exec <container> ping <ip>` e teste a porta do destino de dentro do container |

## CI/CD

Push no branch `main` dispara build automático via GitHub Actions → publica em `ghcr.io/moonlipe/vpn-hub:latest`. No servidor, basta:

```bash
podman pull ghcr.io/moonlipe/vpn-hub:latest
podman rm -f vpn-hub
bash start-gateway.sh
```
