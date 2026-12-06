#!/bin/bash
# setup-https-finish.sh — Complete HTTPS setup after Tailscale HTTPS certs are enabled
# Run as: sudo bash scripts/setup-https-finish.sh
set -e

TAILNET_HOST="${1:-${TAILNET_HOST:-}}"   # e.g. myhost.tailnet-name.ts.net
[ -n "$TAILNET_HOST" ] || { echo "Usage: sudo bash $0 <your-host.ts.net>"; exit 1; }
CERT_DIR="/etc/ssl/choreboard"
NGINX_CONF="/etc/nginx/sites-available/choreboard"

echo "==> Getting Tailscale cert for $TAILNET_HOST..."
mkdir -p "$CERT_DIR"
tailscale cert \
  --cert-file "$CERT_DIR/fullchain.pem" \
  --key-file  "$CERT_DIR/privkey.pem" \
  "$TAILNET_HOST"
chown -R www-data:www-data "$CERT_DIR"
echo "    Cert OK: $(ls -lh $CERT_DIR)"

echo "==> Deploying nginx config..."
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
rm -f /etc/nginx/sites-enabled/default
cp "$SCRIPT_DIR/../install/nginx.conf" "$NGINX_CONF"
ln -sf "$NGINX_CONF" /etc/nginx/sites-enabled/choreboard

echo "==> Testing nginx config..."
nginx -t

echo "==> Enabling and starting nginx..."
systemctl enable nginx
systemctl start nginx

echo "==> Installing systemd backend service..."
cp "$SCRIPT_DIR/../install/choreboard-backend.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable choreboard-backend
systemctl start choreboard-backend || systemctl restart choreboard-backend

echo "==> Installing cert renewal cron..."
cat > /etc/cron.weekly/tailscale-cert-renew << 'EOF'
#!/bin/bash
tailscale cert \
  --cert-file /etc/ssl/choreboard/fullchain.pem \
  --key-file  /etc/ssl/choreboard/privkey.pem \
  __TAILNET_HOST__
nginx -s reload
EOF
sed -i "s/__TAILNET_HOST__/$TAILNET_HOST/" /etc/cron.weekly/tailscale-cert-renew
chmod +x /etc/cron.weekly/tailscale-cert-renew

echo ""
echo "==> Done! Status:"
systemctl --no-pager status nginx | head -5
echo ""
systemctl --no-pager status choreboard-backend | head -5
echo ""
echo "==> Test HTTPS:"
echo "    curl -sk https://<your-tailscale-ip>/api/auth/me"
echo "    curl -sk https://$TAILNET_HOST/api/auth/me"
