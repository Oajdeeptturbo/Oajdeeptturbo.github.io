#!/usr/bin/env bash
set -euo pipefail

# Bootstrap NovaLaunch FastAPI + yt-dlp + FFmpeg + Caddy HTTPS on Ubuntu/Debian e2-micro VM.
# Usage: sudo API_DOMAIN="api.yourdomain.com" bash setup_vm.sh
# If API_DOMAIN is omitted, defaults to <VM_EXTERNAL_IP>.sslip.io for automatic Let's Encrypt TLS.

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ $EUID -ne 0 ]]; then
  echo "Please run as root (sudo bash setup_vm.sh)" >&2
  exit 1
fi

# Add 1 GB swap if not present (protects e2-micro 1 GB RAM during pip/ffmpeg work)
if ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 1G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update
apt-get install -y python3 python3-venv python3-pip ffmpeg nodejs curl debian-keyring debian-archive-keyring apt-transport-https ufw

# Install Caddy (official apt repo)
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
fi

# Create service user
if ! id -u novalaunch >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin novalaunch
fi

mkdir -p /opt/novalaunch/backend /etc/novalaunch /tmp/novalaunch_dl
cp -f "$REPO_DIR/main.py" "$REPO_DIR/requirements.txt" /opt/novalaunch/backend/

if [[ ! -d /opt/novalaunch/venv ]]; then
  python3 -m venv /opt/novalaunch/venv
fi
/opt/novalaunch/venv/bin/pip install --upgrade pip
/opt/novalaunch/venv/bin/pip install --no-cache-dir -r /opt/novalaunch/backend/requirements.txt

if [[ ! -f /etc/novalaunch/backend.env ]]; then
  cp "$REPO_DIR/.env.example" /etc/novalaunch/backend.env
fi
chmod 640 /etc/novalaunch/backend.env
chown -R novalaunch:novalaunch /opt/novalaunch /etc/novalaunch /tmp/novalaunch_dl

# Resolve domain for Caddy HTTPS
if [[ -z "${API_DOMAIN:-}" ]]; then
  EXT_IP="$(curl -sf -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip || true)"
  if [[ -z "$EXT_IP" ]]; then
    echo "Could not auto-detect external IP. Re-run with API_DOMAIN=your.domain.com" >&2
    exit 1
  fi
  API_DOMAIN="${EXT_IP}.sslip.io"
fi

sed "s|{\$API_DOMAIN}|${API_DOMAIN}|g" "$REPO_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
cp -f "$REPO_DIR/deploy/novalaunch-api.service" /etc/systemd/system/novalaunch-api.service

# Configure host firewall (ports 22, 80, 443 only; 8080 stays bound to 127.0.0.1)
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

systemctl daemon-reload
systemctl enable novalaunch-api caddy
systemctl restart novalaunch-api
systemctl restart caddy

sleep 3
curl -sf http://127.0.0.1:8080/api/health
echo ""
echo "Setup complete! HTTPS API endpoint: https://${API_DOMAIN}"
