#!/usr/bin/env bash
# Commission — restart all services
# Usage: bash scripts/restart-all.sh
set -e

echo "Restarting choreboard-backend..."
echo "<sudo password>" | sudo -S systemctl restart choreboard-backend
sleep 3
STATUS=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3001/api/auth/me)
echo "Backend HTTP status: $STATUS (expect 401)"

echo ""
echo "Restarting choreboard-chatterbox (if installed)..."
if systemctl is-enabled --quiet choreboard-chatterbox 2>/dev/null; then
  echo "<sudo password>" | sudo -S systemctl restart choreboard-chatterbox
  echo "Chatterbox restarted."
else
  echo "Chatterbox not installed or not enabled — skipping."
fi

echo ""
echo "Done. Service status:"
systemctl is-active choreboard-backend && echo "  choreboard-backend: active" || echo "  choreboard-backend: INACTIVE"
systemctl is-active choreboard-chatterbox 2>/dev/null && echo "  choreboard-chatterbox: active" || echo "  choreboard-chatterbox: inactive/not installed"
