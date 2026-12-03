# Deploy na Oracle Cloud — Guia Específico

Guia completo para rodar o VPN Gateway em instâncias Oracle Cloud (E2 Micro, Ubuntu).

Ordem recomendada num servidor novo: [PPP](#ppp-no-oracle-cloud) → [painel web](#painel-web-no-servidor) (cria as VPNs). Quem já tem o container único ou o compose pode migrar pelas seções abaixo.


## Migrar do container único para compose

Em `~/vpn-hub`, com o container antigo `vpn-hub` ainda rodando e as VPNs conectadas:

```bash
sudo apt install -y podman-compose          # provider do `podman compose`
cp start-server.sh start-server.sh.old      # backup do script antigo

# copiar os scripts do repo (deploy/) para ~/vpn-hub
curl -fsSLo migrate-to-compose.sh https://raw.githubusercontent.com/moonlipe/vpn-hub/main/deploy/migrate-to-compose.sh
curl -fsSLo start-server.sh       https://raw.githubusercontent.com/moonlipe/vpn-hub/main/deploy/start-server.sh

OLD_SCRIPT=./start-server.sh.old bash migrate-to-compose.sh
cat compose.yaml             # revisar
bash start-server.sh         # remove o vpn-hub antigo e sobe um container por VPN
```

O `migrate-to-compose.sh` pergunta ao container antigo por qual interface cada destino do
`SOCAT_FORWARDS` sai (`ip route get`) e coloca cada forward no serviço da VPN certa
(`ppp*` → forti, `wg*` → wireguard, resto → snx). Reaproveita `vpn-configs/` como está e o
volume `vpn-daemon-state` (sem novo MFA). Se o script antigo tiver outro nome:
`OLD_SCRIPT=./start-server.sh.old bash migrate-to-compose.sh`.

Depois: `bash start-server.sh` para atualizar (pull + recria só o que mudou).

## Migrar o compose de rootful (sudo) para rootless

Em `~/vpn-hub`, como usuário normal (**sem sudo**):

```bash
curl -fsSLo migrate-to-rootless.sh https://raw.githubusercontent.com/moonlipe/vpn-hub/main/deploy/migrate-to-rootless.sh
curl -fsSLo start-server.sh        https://raw.githubusercontent.com/moonlipe/vpn-hub/main/deploy/start-server.sh
bash migrate-to-rootless.sh
```

O script instala pré-requisitos, copia os volumes do root (sessão Azure AD, sem novo MFA),
derruba o rootful, libera no firewall do host (`firewalld`, `ufw` ou `iptables`) as portas do
`compose.yaml` (rootless escuta direto no host e passa pelo filtro de entrada), habilita linger +
`podman-restart.service` de usuário e sobe tudo. Depois, use sempre `bash start-server.sh` sem sudo.

Ao adicionar portas novas no `compose.yaml`, libere-as também (e na Security List/NSG da VCN):
- firewalld: `sudo firewall-cmd --permanent --add-port=<porta>/tcp && sudo firewall-cmd --reload`
- ufw: `sudo ufw allow <porta>/tcp`
- iptables: `sudo iptables -I INPUT -p tcp --dport <porta> -j ACCEPT && sudo netfilter-persistent save`

## PPP no Oracle Cloud

O kernel Oracle (`linux-oracle`) **já inclui** o módulo `ppp_generic`, mas ele precisa ser carregado manualmente. Não é necessário trocar de kernel.

### 1. Carregar módulo e liberar permissão

```bash
# Carregar módulo PPP
sudo modprobe ppp_generic

# Liberar permissão (o device /dev/ppp já existe após o modprobe)
sudo chmod 666 /dev/ppp

# Verificar
ls -la /dev/ppp
```

### 2. Persistir no boot

```bash
# Carregar módulo automaticamente
echo ppp_generic | sudo tee /etc/modules-load.d/ppp.conf

# Service para garantir permissão do /dev/ppp no boot
sudo tee /etc/systemd/system/dev-ppp-permissions.service << 'EOF'
[Unit]
Description=Fix /dev/ppp permissions for rootless podman
After=local-fs.target

[Service]
Type=oneshot
ExecStart=/bin/chmod 666 /dev/ppp
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl enable dev-ppp-permissions.service
```

### 3. Verificar

```bash
uname -r                          # kernel Oracle (ex: 6.17.0-xxx-oracle)
sudo modprobe ppp_generic          # deve funcionar sem erro
ls -la /dev/ppp                    # deve existir com permissão 666
```

## Painel web no servidor

O painel cria e monitora as VPNs (cada uma num container próprio) e é a forma recomendada de gerenciá-las. Detalhes de uso no [README](README.md#painel-web-vpnhub-panel).

Como usuário normal (**sem sudo**, exceto o linger), em `~/vpn-hub`:

```bash
systemctl --user enable --now podman.socket           # API do Podman do usuário
sudo loginctl enable-linger "$USER"                   # roda sem sessão aberta
systemctl --user enable --now podman-restart.service  # religa containers restart=always no boot

curl -fsSLo compose.panel.yaml https://raw.githubusercontent.com/moonlipe/vpn-hub/main/compose.panel.example.yaml
curl -fsSLo panel.env          https://raw.githubusercontent.com/moonlipe/vpn-hub/main/panel.env.example
printf 'PANEL_PORT=8443\nPANEL_BIND_IP=10.99.0.1\n' > .env   # IP do servidor na VPN WireGuard de administração
nano panel.env                                        # PANEL_ADMIN_USER, PANEL_FORWARD_BIND_IP etc.
podman compose -p vpnhub-panel -f compose.panel.yaml up -d
podman logs vpnhub-panel                              # senha inicial do admin, se não definida
```

Pontos específicos da Oracle:
- **Acesso só pela VPN de administração:** a porta é publicada apenas em `PANEL_BIND_IP`. Não abra `PANEL_PORT` na Security List/NSG nem no firewall do host.
- **Portas dos túneis:** os port-forwards criados pelo painel (ex.: `4000`) e a porta de escuta de um WireGuard são publicados no host. Libere cada uma no firewall do host e na Security List/NSG (comandos na seção de migração para rootless), preferindo `PANEL_FORWARD_BIND_IP` com o IP da VPN de administração para não expor RDP na internet.
- **Primeiro login:** a senha provisória deve ser trocada no primeiro acesso (mínimo de 10 caracteres).
- **Containers que já existem:** no painel, abra o túnel e use **Assumir gerenciamento**; depois remova o serviço do `compose.yaml` para o compose não recriá-lo.
- **Atualizar:** `podman compose -p vpnhub-panel -f compose.panel.yaml pull && podman compose -p vpnhub-panel -f compose.panel.yaml up -d`. Atualizar o painel não reinicia nenhum túnel.
- **Backup:** o estado do painel está no volume `vpnhub-panel-data`. Os segredos das VPNs ficam em `~/.local/share/containers/storage/secrets`, só em base64 com permissão `600`; trate qualquer backup da home como sensível.

### VPN de administração dentro de um container

Se a WireGuard por onde você acessa o servidor roda num container (por exemplo, um serviço do compose das VPNs), o IP dela só existe no namespace de rede desse container. Publicar o painel nesse IP falha com `rootlessport listen tcp <IP>:<porta>: bind: cannot assign requested address`.

Nesse caso o painel entra na rede do container da WireGuard, sem publicar porta no host. No `compose.panel.yaml`, troque o bloco `ports:` por:

```yaml
    network_mode: "container:<nome-do-container-wg>"   # veja com: podman ps --format '{{.Names}}'
```

No `panel.env`, faça o painel escutar só no IP da VPN (não nas outras interfaces do container):

```bash
PANEL_LISTEN_HOST=<IP do servidor na VPN>
```

Sem `ports:`, o `PANEL_BIND_IP` deixa de ser usado. Depois, `podman compose -p vpnhub-panel -f compose.panel.yaml down && podman compose -p vpnhub-panel -f compose.panel.yaml up -d`, e o painel atende em `http://<IP da VPN>:<PANEL_PORT>`.

Cuidados:
- **O painel depende desse container.** Se a WireGuard for recriada (update do compose, troca de imagem), o painel perde a rede: rode de novo o `up -d` do painel depois que a VPN voltar.
- **Não gerencie essa VPN pelo painel.** "Assumir gerenciamento", editar ou parar o túnel derruba ao mesmo tempo a VPN, o SSH e o próprio painel. Deixe-a no compose, só monitorada, ou garanta antes outro acesso (console serial da Oracle).
- **`PANEL_FORWARD_BIND_IP`** também não pode ser esse IP (ele não existe no host); deixe vazio e controle a exposição dos port-forwards no firewall e na Security List.

## Container auto-start no reboot

> Com o painel ou o compose isso já está resolvido: o `podman-restart.service` religa no boot os containers `restart=always` (o painel e os do compose); o painel então restaura o estado ligado/desligado de cada túnel. As opções abaixo valem para o container único.

### Opção 1: `--restart unless-stopped` (mais simples)

Adicione `--restart unless-stopped` no `podman run`. O podman gerencia o restart automaticamente.

### Opção 2: systemd user service (mais robusto)

```bash
mkdir -p ~/.config/systemd/user/

cat > ~/.config/systemd/user/vpn-hub.service << 'EOF'
[Unit]
Description=VPN Gateway Container
After=network-online.target

[Service]
Restart=always
ExecStart=/usr/bin/podman start -a vpn-hub
ExecStop=/usr/bin/podman stop vpn-hub
TimeoutStopSec=30

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable vpn-hub.service

# Habilitar lingering (pra rodar sem estar logado)
sudo loginctl enable-linger ubuntu
```

## start-gateway.sh completo (servidor)

```bash
#!/bin/bash
set -euo pipefail

# ============================================================
# start-gateway.sh — Execução no servidor (Oracle Cloud)
# ============================================================

CONTAINER_NAME="vpn-hub"
IMAGE="ghcr.io/moonlipe/vpn-hub:latest"

SOCAT_FORWARDS="4000:10.0.0.100:3389,4001:10.0.0.100:19990,4002:10.0.0.100:18766,4010:10.0.0.200:3389,4020:10.0.0.201:3389"

# Puxar imagem mais recente
echo "[$(date '+%H:%M:%S')] Pulling $IMAGE ..."
podman pull "$IMAGE"

# Parar container antigo se existir
podman rm -f "$CONTAINER_NAME" 2>/dev/null || true

# Subir container
echo "[$(date '+%H:%M:%S')] Iniciando container..."
podman run -d \
  --name "$CONTAINER_NAME" \
  --privileged \
  --device /dev/net/tun \
  --device /dev/ppp \
  --sysctl net.ipv4.ip_forward=1 \
  --dns=none \
  --env-file ~/vpn-configs/forti-daemon.env \
  -e SOCAT_FORWARDS="$SOCAT_FORWARDS" \
  -v ~/vpn-configs/snx:/etc/vpn-hub/snx:Z \
  -v ~/vpn-configs/wireguard:/etc/vpn-hub/wireguard:Z \
  -v vpn-daemon-state:/opt/vpn-daemon/.local:Z \
  -p 4000:4000 \
  -p 4001:4001 \
  -p 4002:4002 \
  -p 4010:4010 \
  -p 4020:4020 \
  --restart unless-stopped \
  "$IMAGE"

echo "[$(date '+%H:%M:%S')] OK."
echo "  podman logs -f $CONTAINER_NAME"
echo "  podman exec $CONTAINER_NAME tail -f /var/log/vpn-hub/snx-watchdog.log"
```

## Flags obrigatórias

| Flag | Motivo |
|------|--------|
| `--privileged` | snx-rs escreve em `/proc/sys` para configurar XFRM (rootless Podman) |
| `--device /dev/net/tun` | Interfaces de rede tuneladas |
| `--device /dev/ppp` | openfortivpn usa pppd para criar ppp0 |
| `--dns=none` | Evita que o Podman monte `/etc/resolv.conf` read-only (snx-rs tenta escrever) |
| `--env-file` | Credenciais nunca entram na imagem |
| `-v vpn-daemon-state:...` | Persiste sessão do navegador (evita MFA a cada restart) |

## Troubleshooting rápido

| Erro | Causa | Solução |
|------|-------|---------|
| `Module ppp not found` | Módulo não carregado | `sudo modprobe ppp_generic` |
| `/dev/ppp: Permission denied` | Rootless mapeia como nobody | `sudo chmod 666 /dev/ppp` no host |
| `Couldn't open /dev/ppp: No such file` | Device não existe | `sudo modprobe ppp_generic` (geralmente cria o device) |
| `pppd: The kernel does not support PPP` | Módulo ppp_generic não carregado | `sudo modprobe ppp_generic` |
| MFA pede toda vez | Volume de sessão não persistente | Usar `-v vpn-daemon-state:/opt/vpn-daemon/.local:Z` |
| snx-xfrm cai | Config com login-type errado | Usar `vpn_Username_Password` (case-sensitive) |
| snx-rs: `Missing required parameters` / `Invalid symbol` | Chaves erradas ou senha fora de base64 no `config.toml` | Usar `login-type`, `add-routes` e `password` em base64 (veja `snx-config.example.toml`) |
| ppp0 não sobe | Permissão ou módulo | Verificar `modprobe` + `chmod` |
