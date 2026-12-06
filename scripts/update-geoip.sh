#!/usr/bin/env bash
# Downloads/updates the DB-IP country lite mmdb (free, no account required).
# Run manually or via monthly cron (adjust the path to wherever you cloned this repo):
#   0 3 1 * * /path/to/choreboard/scripts/update-geoip.sh >> /var/log/update-geoip.log 2>&1

set -euo pipefail

DEST=/usr/share/GeoIP/dbip-country-lite.mmdb
YEAR=$(date +%Y)
MONTH=$(date +%m)
URL="https://download.db-ip.com/free/dbip-country-lite-${YEAR}-${MONTH}.mmdb.gz"
TMP=$(mktemp /tmp/dbip-XXXXXX.mmdb.gz)

echo "[$(date)] Downloading $URL"
curl -fsSL "$URL" -o "$TMP"
gunzip -f "$TMP"
mv "${TMP%.gz}" "$DEST"
chmod 644 "$DEST"
echo "[$(date)] Updated $DEST"

# Reload nginx to pick up new DB
nginx -t && systemctl reload nginx
echo "[$(date)] nginx reloaded"
