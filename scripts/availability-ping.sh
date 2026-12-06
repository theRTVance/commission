#!/bin/bash
# Availability pinger — runs from cron every minute, records latency + status.
# Logs three probes: backend direct, nginx loopback, nginx via public DNS.
# Set PUBLIC_DOMAIN to your real domain (e.g. export in crontab, or edit below).
LOG=/var/log/commission-availability.log
TS=$(date '+%Y-%m-%d %H:%M:%S')
PUBLIC_DOMAIN="${PUBLIC_DOMAIN:-}"

probe() {
  # $1=label $2=curl args
  local label="$1"; shift
  # Format: code|time_total|time_connect|time_starttransfer
  local out
  out=$(timeout 8 curl -sk -o /dev/null -w '%{http_code}|%{time_total}|%{time_connect}|%{time_starttransfer}' "$@" 2>/dev/null)
  if [ -z "$out" ]; then out="000|TIMEOUT|-|-"; fi
  echo "$TS $label $out"
}

{
  probe "backend  " http://127.0.0.1:3001/api/auth/me
  if [ -n "$PUBLIC_DOMAIN" ]; then
    probe "nginx-lb " --resolve "${PUBLIC_DOMAIN}:443:127.0.0.1" "https://${PUBLIC_DOMAIN}/"
    probe "nginx-pub" "https://${PUBLIC_DOMAIN}/"
  fi
} >> "$LOG"
