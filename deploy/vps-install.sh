#!/usr/bin/env bash
set -euo pipefail

echo "========================================================"
echo "  iDroidStack — 24/7 Cloud Android + Permanent HTTPS"
echo "========================================================"

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run as root: sudo bash deploy/vps-install.sh"
  exit 1
fi

# 1. Install Docker, Compose plugin, and Linux kernel binder modules
apt-get update -y
apt-get install -y docker.io docker-compose-v2 curl ca-certificates "linux-modules-extra-$(uname -r)" || true
systemctl enable --now docker

# 2. Load Android binder kernel module & persist across VPS reboots
modprobe binder_linux devices="binder,hwbinder,vndbinder" || true
mkdir -p /etc/modules-load.d /etc/modprobe.d
echo "binder_linux" > /etc/modules-load.d/redroid.conf
echo 'options binder_linux devices="binder,hwbinder,vndbinder"' > /etc/modprobe.d/redroid.conf

# 3. Open ports 80 & 443 (handles both UFW and Oracle Cloud iptables)
if command -v ufw >/dev/null 2>&1; then
  ufw allow 80/tcp || true
  ufw allow 443/tcp || true
fi
if command -v iptables >/dev/null 2>&1; then
  iptables -I INPUT -p tcp --dport 80 -j ACCEPT || true
  iptables -I INPUT -p tcp --dport 443 -j ACCEPT || true
fi

# 4. Detect public IP for a FREE, permanent, auto-renewing HTTPS URL (no domain needed!)
PUBLIC_IP=$(curl -4 -fsSL https://api.ipify.org)
DOMAIN="${1:-${PUBLIC_IP//./-}.sslip.io}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
echo "SITE_ADDRESS=${DOMAIN}" > .env

# 5. Build and start 24/7 Android + Backend + Permanent HTTPS
docker compose up -d --build

echo ""
echo "========================================================"
echo "  ✅ 24/7 CLOUD ANDROID IS LIVE!"
echo "  Permanent HTTPS URL: https://${DOMAIN}"
echo "  (Never expires, stays online 24/7 even when PC is OFF)"
echo "========================================================"
