#!/usr/bin/env bash
# Store OPENROUTER_API_KEY in backend/.env without it touching chat, history or logs.
# Run it yourself:   ! backend/scripts/set-openrouter-key.sh
# Paste the key when prompted (input is hidden), press Enter. Needs a backend restart after.
set -euo pipefail
ENV="$(cd "$(dirname "$0")/.." && pwd)/.env"
read -rsp "OpenRouter API key (hidden): " KEY; echo
[ -n "$KEY" ] || { echo "empty, nothing changed"; exit 1; }
case "$KEY" in *[[:space:]]*|*\"*|*\'*) echo "key has spaces/quotes, nothing changed"; exit 1;; esac
umask 077
TMP="$(mktemp)"
grep -v '^OPENROUTER_API_KEY=' "$ENV" > "$TMP" || true
printf 'OPENROUTER_API_KEY=%s\n' "$KEY" >> "$TMP"
cat "$TMP" > "$ENV"; rm -f "$TMP"
unset KEY
echo "Saved. Restart the backend to load it."
