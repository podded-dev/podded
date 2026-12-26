#!/usr/bin/env bash
# Brings a fresh Ubuntu 24.04 server to the state of docs/deploy.md steps 2 to 4:
# deploy user, firewall (22, 80, 443), automatic updates, Docker, Caddy and its Caddyfile, the
# deploy-dashboard script and the sweep timer. About 10 minutes. Contains no secret: dashboard.env is
# created by hand.
#
# Run as root, from a checkout of this repo (or after copying deploy/ to the server):
#   sudo DOMAIN=app.podded.dev IMAGE_REPO=ghcr.io/<owner>/<repo>/dashboard deploy/setup-server.sh
# Optional: DEPLOY_PUBKEY='ssh-ed25519 AAAA...' the restricted CI key (see docs/deploy.md); without it
# the CI key is not installed and you add it later.
# Safe to run again.
set -euo pipefail

: "${DOMAIN:?set DOMAIN, like app.podded.dev}"
: "${IMAGE_REPO:?set IMAGE_REPO, like ghcr.io/owner/repo/dashboard (lowercase)}"
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DEBIAN_FRONTEND=noninteractive

echo "== deploy user"
if ! id deploy >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" deploy
  usermod -aG sudo deploy
fi
# The admin's login key comes from root's authorized_keys (the key given at server creation).
if [ -f /root/.ssh/authorized_keys ]; then
  install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
  touch /home/deploy/.ssh/authorized_keys
  while read -r line; do
    [ -z "$line" ] || grep -qxF "$line" /home/deploy/.ssh/authorized_keys || echo "$line" >> /home/deploy/.ssh/authorized_keys
  done < /root/.ssh/authorized_keys
  chown deploy:deploy /home/deploy/.ssh/authorized_keys; chmod 600 /home/deploy/.ssh/authorized_keys
fi
# sudo without a password for the admin: the account has no password and SSH uses keys only.
echo 'deploy ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-deploy
chmod 440 /etc/sudoers.d/90-deploy

echo "== firewall"
apt-get update -qq
apt-get install -y -qq ufw unattended-upgrades curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo "== Docker"
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
usermod -aG docker deploy

echo "== Caddy"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy
fi
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
  reverse_proxy 127.0.0.1:3000
}
CADDY
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

echo "== deploy-dashboard"
install -m 755 "$HERE/deploy-dashboard" /usr/local/bin/deploy-dashboard
install -d -m 755 /etc/dashboard
install -d -m 755 -o deploy -g deploy /var/lib/dashboard-deploy
cat > /etc/dashboard/deploy.conf <<CONF
IMAGE_REPO=$IMAGE_REPO
ENV_FILE=/home/deploy/dashboard.env
HEALTH_URL=https://$DOMAIN/api/health
STATE_DIR=/var/lib/dashboard-deploy
CONF
if [ -n "${DEPLOY_PUBKEY:-}" ]; then
  # Restricted: this key can only run deploy-dashboard, with no shell, no forwarding, no pty.
  line="command=\"/usr/local/bin/deploy-dashboard\",restrict $DEPLOY_PUBKEY"
  grep -qxF "$line" /home/deploy/.ssh/authorized_keys || echo "$line" >> /home/deploy/.ssh/authorized_keys
fi

echo "== the sweep, every minute (docs/deploy.md \"The sweep\")"
install -m 755 "$HERE/dashboard-sweep" /usr/local/bin/dashboard-sweep
cat > /etc/systemd/system/dashboard-sweep.service <<'UNIT'
[Unit]
Description=Dashboard sweep (retries GitHub calls, expires previews)

[Service]
Type=oneshot
User=deploy
ExecStart=/usr/local/bin/dashboard-sweep
UNIT
cat > /etc/systemd/system/dashboard-sweep.timer <<'UNIT'
[Unit]
Description=Run the dashboard sweep every minute

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now dashboard-sweep.timer

echo "== SSH hardening (only when the deploy user has a key)"
if [ -s /home/deploy/.ssh/authorized_keys ]; then
  cat > /etc/ssh/sshd_config.d/00-hardening.conf <<'SSH'
PasswordAuthentication no
PermitRootLogin no
SSH
  sshd -t && systemctl restart ssh
else
  echo "skipped: /home/deploy/.ssh/authorized_keys is empty; add your key, then run this again" >&2
fi

[ -f /var/run/reboot-required ] && echo "A reboot is needed: run 'reboot', wait a minute, reconnect as deploy."
echo "Done. Next: create /home/deploy/dashboard.env (mode 600), then run the Deploy workflow."
