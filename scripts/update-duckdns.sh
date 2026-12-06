#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# DuckDNS WAN IP updater
# Checks current WAN IP every run; updates DuckDNS only if it changed.
# Cron: */120 * * * * (every 2 hours) — see /etc/cron.d/duckdns-update
#
# Configure per-install: copy scripts/duckdns.env.example to scripts/duckdns.env
# (gitignored) and fill in DOMAIN/TOKEN there, or export them before calling this.
# ─────────────────────────────────────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -f "$SCRIPT_DIR/duckdns.env" ] && source "$SCRIPT_DIR/duckdns.env"

if [ -z "$DOMAIN" ] || [ -z "$TOKEN" ]; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') ERROR: DOMAIN/TOKEN not set — copy scripts/duckdns.env.example to scripts/duckdns.env and fill in your values" >&2
  exit 1
fi

IP_CACHE="/var/lib/duckdns-last-ip"
LOG="/var/log/duckdns-update.log"

# Get current WAN IP (try two providers for resilience)
CURRENT_IP=$(curl -sf --max-time 10 https://api.ipify.org || curl -sf --max-time 10 https://ifconfig.me)

if [ -z "$CURRENT_IP" ]; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') ERROR: Could not determine WAN IP" >> "$LOG"
  exit 1
fi

# Read last known IP
LAST_IP=""
[ -f "$IP_CACHE" ] && LAST_IP=$(cat "$IP_CACHE")

if [ "$CURRENT_IP" = "$LAST_IP" ]; then
  # No change — silent exit
  exit 0
fi

# IP changed — update DuckDNS
RESPONSE=$(curl -sf --max-time 15 \
  "https://www.duckdns.org/update?domains=${DOMAIN}&token=${TOKEN}&ip=${CURRENT_IP}")

if [ "$RESPONSE" = "OK" ]; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') Updated: ${LAST_IP:-none} → ${CURRENT_IP}" >> "$LOG"
  echo "$CURRENT_IP" > "$IP_CACHE"
else
  echo "$(date '+%Y-%m-%d %H:%M:%S') ERROR: DuckDNS update failed (response: ${RESPONSE})" >> "$LOG"
  exit 1
fi
