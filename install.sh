#!/usr/bin/env bash
# =============================================================================
#  Commission — one-command installer (Ubuntu / Debian)
#
#    bash install.sh                      interactive: asks every question first, then runs unattended
#    bash install.sh --answers FILE       non-interactive (used by CI); FILE is KEY=value lines
#    bash install.sh --no-systemd         don't install/start the systemd service (CI, containers)
#
#  Safe to re-run: existing .env secrets are kept, the database is only created/migrated,
#  the admin is only seeded when no users exist.
#
#  Answers-file keys (all optional except where noted; anything missing is asked):
#    APP_DOMAIN       hostname people will use, no https://   (default: localhost)
#    APP_PORT         backend port                             (default: 3001)
#    ADMIN_NAME       first admin's name                       (default: Admin)
#    ADMIN_PIN        first admin's PIN, exactly 4 digits      (default: random, printed once)
#    AI_MODE          openrouter | selfhost | anthropic | none (default: none)
#    OPENROUTER_API_KEY / ANTHROPIC_API_KEY
#    SELFHOST_BASE_URL  OpenAI-compatible URL for photo detection, e.g. http://localhost:11434/v1
#    SELFHOST_MODEL     vision model name on that server
#    VOICE_MODE       openrouter | selfhost | off              (default: off, or openrouter when AI_MODE=openrouter)
#    VOICE_BASE_URL / VOICE_MODEL / VOICE_API_KEY   for VOICE_MODE=selfhost
#    HTTPS_MODE       selfsigned | none   (default: selfsigned unless APP_DOMAIN is localhost)
# =============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$ROOT/backend/.env"
ANSWERS=""; USE_SYSTEMD=1
while [ $# -gt 0 ]; do
  case "$1" in
    --answers) ANSWERS="$2"; shift 2 ;;
    --no-systemd) USE_SYSTEMD=0; shift ;;
    -h|--help) sed -n 2,26p "$0"; exit 0 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done
# Read KEY=value lines (never sourced, so spaces and quotes in values are safe and nothing executes)
if [ -n "$ANSWERS" ]; then
  [ -f "$ANSWERS" ] || { echo "Answers file not found: $ANSWERS" >&2; exit 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line#"${line%%[![:space:]]*}"}"
    case "$line" in ''|\#*) continue ;; esac
    key="${line%%=*}"; val="${line#*=}"
    [[ "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] || { echo "Bad answers line: $line" >&2; exit 1; }
    val="${val%\"}"; val="${val#\"}"
    export "$key=$val"
  done < "$ANSWERS"
fi
INTERACTIVE=1; [ -n "$ANSWERS" ] && INTERACTIVE=0

say()  { printf '\n==> %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*" >&2; }
die()  { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
rand() { head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }

# ask VAR "Question" "default"  — uses an existing value (answers file / env) without asking
ask() {
  local var="$1" q="$2" def="${3:-}"
  if [ -n "${!var:-}" ]; then return; fi
  if [ "$INTERACTIVE" = 1 ]; then
    read -r -p "$q${def:+ [$def]}: " REPLY || true
    printf -v "$var" '%s' "${REPLY:-$def}"
  else
    printf -v "$var" '%s' "$def"
  fi
}
ask_secret() {
  local var="$1" q="$2"
  if [ -n "${!var:-}" ]; then return; fi
  if [ "$INTERACTIVE" = 1 ]; then read -r -s -p "$q: " REPLY || true; echo; printf -v "$var" '%s' "$REPLY"; fi
}

# ── 1. Questions (everything is asked here, before anything is changed) ───────
say "Commission installer"
if [ "$INTERACTIVE" = 1 ]; then
cat <<'TXT'

  Commission works with no AI at all. AI adds: photo-based chore detection, an AI review of
  proof photos, and spoken voice (Grandpa reads chores aloud). Pick one way to get it:

    OpenRouter (recommended)  Usually FREE: free models, rate-limited. Needs an account + key,
                              internet. One key covers photo detection AND voice. You can add
                              credit later (about $0.0014 per photo) without reinstalling.
    Self-hosted               $0 per use, but you run the models yourself: needs 16 GB RAM plus
                              8 GB swap, and is slow without a GPU. Advanced; accuracy untested by us.
    Your own Anthropic key    Pay per use (about $0.0014 per photo). No voice.
    None                      $0. Chores, banking and approvals only.

  Prices and free limits can change; check openrouter.ai for current terms.
TXT
fi
ask APP_DOMAIN "Hostname people will use (no https://)" "localhost"
ask APP_PORT   "Backend port" "3001"
ask ADMIN_NAME "First admin's name" "Admin"
ADMIN_PIN_GENERATED=0
if [ -z "${ADMIN_PIN:-}" ]; then
  if [ "$INTERACTIVE" = 1 ]; then ask_secret ADMIN_PIN "Admin PIN (exactly 4 digits, blank = random)"; fi
  if [ -z "${ADMIN_PIN:-}" ]; then ADMIN_PIN="$(( (RANDOM % 9000) + 1000 ))"; ADMIN_PIN_GENERATED=1; fi
fi
[[ "$ADMIN_PIN" =~ ^[0-9]{4}$ ]] || die "ADMIN_PIN must be exactly 4 digits (the app's PIN pad takes 4)"

if [ "$APP_DOMAIN" = localhost ]; then DEF_HTTPS=none; else DEF_HTTPS=selfsigned; fi
if [ "$INTERACTIVE" = 1 ]; then cat <<'TXT'

  HTTPS: phones need it for passkeys, the camera and "install to home screen".
    selfsigned  The installer sets up nginx with its own certificate. Works at once on your home
                network; each phone shows a one-time "not private" warning you accept.
    none        You bring your own HTTPS (Tailscale, Caddy, your own nginx) — see INSTALL.md.
TXT
fi
ask HTTPS_MODE "HTTPS: selfsigned / none" "$DEF_HTTPS"
case "$HTTPS_MODE" in selfsigned|none) ;; *) die "HTTPS_MODE must be selfsigned or none" ;; esac

ask AI_MODE "AI: openrouter / selfhost / anthropic / none" "none"
case "$AI_MODE" in openrouter|selfhost|anthropic|none) ;; *) die "AI_MODE must be openrouter, selfhost, anthropic or none" ;; esac

if [ "$AI_MODE" = openrouter ]; then
  if [ "$INTERACTIVE" = 1 ] && [ -z "${OPENROUTER_API_KEY:-}" ]; then
    cat <<'TXT'

  Getting an OpenRouter key (free):
    1. Go to https://openrouter.ai and create an account.
    2. Open https://openrouter.ai/keys and click "Create Key". Copy it (starts with sk-or-).
    3. Free models work with $0 credit but are rate-limited. If you hit limits, add a few
       dollars of credit at https://openrouter.ai/credits.
TXT
  fi
  ask_secret OPENROUTER_API_KEY "Paste your OpenRouter key"
  [ -n "${OPENROUTER_API_KEY:-}" ] || die "OPENROUTER_API_KEY is required for AI_MODE=openrouter"
elif [ "$AI_MODE" = anthropic ]; then
  ask_secret ANTHROPIC_API_KEY "Paste your Anthropic API key"
  [ -n "${ANTHROPIC_API_KEY:-}" ] || die "ANTHROPIC_API_KEY is required for AI_MODE=anthropic"
elif [ "$AI_MODE" = selfhost ]; then
  ask SELFHOST_BASE_URL "OpenAI-compatible URL of your vision server (e.g. http://localhost:11434/v1)" ""
  ask SELFHOST_MODEL    "Vision model name on that server" ""
  [ -n "${SELFHOST_BASE_URL:-}" ] && [ -n "${SELFHOST_MODEL:-}" ] || die "SELFHOST_BASE_URL and SELFHOST_MODEL are required for AI_MODE=selfhost"
fi

DEFAULT_VOICE=off; [ "$AI_MODE" = openrouter ] && DEFAULT_VOICE=openrouter
ask VOICE_MODE "Voice: openrouter / selfhost / off" "$DEFAULT_VOICE"
case "$VOICE_MODE" in openrouter|selfhost|off) ;; *) die "VOICE_MODE must be openrouter, selfhost or off" ;; esac
if [ "$VOICE_MODE" = openrouter ] && [ -z "${OPENROUTER_API_KEY:-}" ]; then
  ask_secret OPENROUTER_API_KEY "Voice via OpenRouter needs a key — paste it (or blank to switch voice off)"
  [ -n "${OPENROUTER_API_KEY:-}" ] || VOICE_MODE=off
fi
if [ "$VOICE_MODE" = selfhost ]; then
  ask VOICE_BASE_URL "OpenAI-compatible speech URL (e.g. http://localhost:8880/v1)" ""
  ask VOICE_MODEL    "Speech model name" "tts-1"
  [ -n "${VOICE_BASE_URL:-}" ] || die "VOICE_BASE_URL is required for VOICE_MODE=selfhost"
fi

# Self-hosting memory check (16 GB RAM + 8 GB swap)
if [ "$AI_MODE" = selfhost ] || [ "$VOICE_MODE" = selfhost ]; then
  RAM_MB=$(free -m | awk '/^Mem:/{print $2}'); SWAP_MB=$(free -m | awk '/^Swap:/{print $2}')
  if [ "$RAM_MB" -lt 15000 ] || [ "$SWAP_MB" -lt 7500 ]; then
    warn "Self-hosting wants 16 GB RAM + 8 GB swap; this machine has ${RAM_MB} MB RAM + ${SWAP_MB} MB swap."
    warn "It may hang or be killed. OpenRouter (usually free) avoids this."
    if [ "$INTERACTIVE" = 1 ]; then read -r -p "Continue anyway? [y/N] " yn; [[ "$yn" =~ ^[Yy] ]] || die "Aborted. Re-run and choose openrouter."; fi
  fi
fi

# Validate the OpenRouter key live
if [ -n "${OPENROUTER_API_KEY:-}" ] && [ "$AI_MODE" != anthropic ]; then
  say "Checking your OpenRouter key"
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $OPENROUTER_API_KEY" https://openrouter.ai/api/v1/auth/key || echo 000)
  [ "$code" = 200 ] || die "OpenRouter rejected the key (HTTP $code). Check it at https://openrouter.ai/keys"
  echo "  key OK"
fi

# ── 2. Prerequisites ──────────────────────────────────────────────────────────
say "Checking prerequisites"
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
NEED=()
command -v psql >/dev/null || NEED+=(postgresql postgresql-client)
command -v curl >/dev/null || NEED+=(curl)
command -v openssl >/dev/null || NEED+=(openssl)
[ "$HTTPS_MODE" = selfsigned ] && { command -v nginx >/dev/null || NEED+=(nginx); }
command -v ffmpeg >/dev/null || NEED+=(ffmpeg)   # voice clips are converted with ffmpeg
if [ ${#NEED[@]} -gt 0 ]; then
  say "Installing: ${NEED[*]}"
  $SUDO apt-get update -qq
  DEBIAN_FRONTEND=noninteractive $SUDO apt-get install -y -qq "${NEED[@]}"
fi
# Node 20+ is required (the web-app build fails on Ubuntu's packaged Node 18).
NODE_MAJOR=0; command -v node >/dev/null && NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 20 ]; then
  say "Installing Node.js 20 (found: $(command -v node >/dev/null && node -v || echo none))"
  curl -fsSL https://deb.nodesource.com/setup_20.x | ${SUDO:+$SUDO -E} bash - >/dev/null
  DEBIAN_FRONTEND=noninteractive $SUDO apt-get install -y -qq nodejs
  NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
fi
[ "$NODE_MAJOR" -ge 20 ] || die "Node.js 20+ is required (found $(node -v))."
$SUDO systemctl start postgresql 2>/dev/null || $SUDO service postgresql start 2>/dev/null || true

# ── 3. Dependencies ───────────────────────────────────────────────────────────
say "Installing backend dependencies"
(cd "$ROOT/backend" && npm install --omit=dev --no-audit --no-fund --loglevel=error)

# ── 4. .env (existing values are kept) ────────────────────────────────────────
say "Writing backend/.env"
[ -f "$ENV_FILE" ] || cp "$ROOT/backend/.env.example" "$ENV_FILE"
chmod 600 "$ENV_FILE"
getenv() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- || true; }
setenv() {   # setenv KEY VALUE  — replaces or appends
  local k="$1" v="$2"
  if grep -qE "^$k=" "$ENV_FILE"; then
    python3 - "$ENV_FILE" "$k" "$v" <<'PY'
import sys,re
p,k,v=sys.argv[1:4]
s=open(p).read()
s=re.sub(r'(?m)^%s=.*$'%re.escape(k), lambda m:'%s=%s'%(k,v), s, count=1)
open(p,'w').write(s)
PY
  else printf '%s=%s\n' "$k" "$v" >> "$ENV_FILE"; fi
}
DBPW="$(getenv DB_PASSWORD)"
if [ -z "$DBPW" ] || [ "$DBPW" = changeme ]; then DBPW="$(rand 28)"; setenv DB_PASSWORD "$DBPW"; fi
setenv PORT "$APP_PORT"
setenv WEBAUTHN_RP_ID "$APP_DOMAIN"
for k in UPLOAD_DIR:backend/uploads/images AUDIO_DIR:uploads/audio RECEIPTS_DIR:receipts STATEMENTS_DIR:statements ARCHIVES_DIR:archives; do
  setenv "${k%%:*}" "$ROOT/${k#*:}"; mkdir -p "$ROOT/${k#*:}"
done
if [ -z "$(getenv VAPID_PUBLIC_KEY)" ]; then
  out="$(cd "$ROOT/backend" && npm run --silent gen-vapid)"
  setenv VAPID_PUBLIC_KEY  "$(echo "$out" | sed -n 's/^VAPID_PUBLIC_KEY=//p')"
  setenv VAPID_PRIVATE_KEY "$(echo "$out" | sed -n 's/^VAPID_PRIVATE_KEY=//p')"
fi

# AI + voice settings
for f in BULK_DETECT AI_REVIEW; do setenv "${f}_ENABLED" false; done
case "$AI_MODE" in
  openrouter)
    setenv OPENROUTER_API_KEY "$OPENROUTER_API_KEY"
    # Free vision models, verified live 2026-12-06 on a messy-room photo: Nemotron returned 6 chores with boxes
    # in ~19 s; Gemma was often rate-limited upstream, so it is the fallback. Free lists change; see openrouter.ai/models.
    for f in BULK_DETECT AI_REVIEW; do
      setenv "${f}_ENABLED" true; setenv "${f}_PROVIDER" openrouter
      setenv "${f}_MODEL" "nvidia/nemotron-3.5-super-vl:free"
      setenv "${f}_FALLBACK_MODEL" "google/gemma-4-31b-it:free"
    done ;;
  anthropic)
    setenv ANTHROPIC_API_KEY "$ANTHROPIC_API_KEY"
    for f in BULK_DETECT AI_REVIEW; do setenv "${f}_ENABLED" true; setenv "${f}_PROVIDER" anthropic; done ;;
  selfhost)
    setenv OPENAI_COMPAT_BASE_URL "$SELFHOST_BASE_URL"
    for f in BULK_DETECT AI_REVIEW; do setenv "${f}_ENABLED" true; setenv "${f}_PROVIDER" openai_compat; setenv "${f}_MODEL" "$SELFHOST_MODEL"; done
    setenv AI_FALLBACK off ;;
esac
setenv VOICE_MODE "$VOICE_MODE"
case "$VOICE_MODE" in
  openrouter)
    setenv OPENROUTER_API_KEY "$OPENROUTER_API_KEY"
    # Pick a free speech model that currently exists
    TTSM=$(curl -s "https://openrouter.ai/api/v1/models?output_modalities=speech" | python3 -c "
import json,sys
ids=[m['id'] for m in json.load(sys.stdin).get('data',[])]
for pick in ('fish-audio/s2.1-pro-free:free','fish-audio/s3-pro:free'):
    if pick in ids: print(pick); break
" 2>/dev/null || true)
    [ -n "$TTSM" ] && setenv OPENROUTER_TTS_MODEL "$TTSM" ;;
  selfhost)
    setenv VOICE_MODE openai_compat   # the name the server code uses
    setenv TTS_BASE_URL "$VOICE_BASE_URL"; setenv TTS_MODEL "${VOICE_MODEL:-tts-1}"
    [ -n "${VOICE_API_KEY:-}" ] && setenv TTS_API_KEY "$VOICE_API_KEY" ;;
esac

# ── 5. Database ───────────────────────────────────────────────────────────────
say "Setting up the database"
SKIP_SCHEMA=1 CHOREBOARD_DB_PASSWORD="$DBPW" bash "$ROOT/scripts/setup-db.sh" >/dev/null
(cd "$ROOT/backend" && DB_PASSWORD="$DBPW" node "$ROOT/scripts/migrate.js" >/dev/null) || die "Migrations failed — run: cd backend && npm run migrate"
ADMIN_NAME="$ADMIN_NAME" ADMIN_PIN="$ADMIN_PIN" DB_PASSWORD="$DBPW" node "$ROOT/scripts/seed-admin.js" | sed 's/^/  /'

# ── 6. Frontend ───────────────────────────────────────────────────────────────
if [ ! -f "$ROOT/frontend/dist/index.html" ]; then
  say "Building the web app (a few minutes)"
  (cd "$ROOT/frontend" && npm install --no-audit --no-fund --loglevel=error && VITE_EXTRA_CHARACTERS=off npm run build >/dev/null)
fi

# ── 7. Service + health check ─────────────────────────────────────────────────
if [ "$USE_SYSTEMD" = 1 ]; then
  say "Installing the systemd service"
  sed -e "s|__USER__|$(id -un)|g" -e "s|__GROUP__|$(id -gn)|g" -e "s|__APP_DIR__|$ROOT|g" \
    "$ROOT/install/choreboard-backend.service" | $SUDO tee /etc/systemd/system/choreboard-backend.service >/dev/null
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now choreboard-backend
  $SUDO systemctl restart choreboard-backend
else
  say "Starting the server (no systemd)"
  (cd "$ROOT/backend" && nohup node src/server.js >"${TMPDIR:-/tmp}/commission.log" 2>&1 &)
fi
if [ "$HTTPS_MODE" = selfsigned ]; then
  say "Setting up HTTPS (nginx + self-signed certificate)"
  CERT_DIR=/etc/ssl/commission; $SUDO mkdir -p "$CERT_DIR"
  IPS=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9.]+$' | sed 's/^/IP:/' | paste -sd, -)
  SAN="DNS:$APP_DOMAIN,DNS:localhost${IPS:+,$IPS}"
  $SUDO openssl req -x509 -nodes -newkey rsa:2048 -days 825 -keyout "$CERT_DIR/key.pem" -out "$CERT_DIR/cert.pem" \
    -subj "/CN=$APP_DOMAIN" -addext "subjectAltName=$SAN" >/dev/null 2>&1
  $SUDO chmod 600 "$CERT_DIR/key.pem"
  sed -e "s|__DOMAIN__|$APP_DOMAIN|g" -e "s|__PORT__|$APP_PORT|g" -e "s|__CERT__|$CERT_DIR/cert.pem|" -e "s|__KEY__|$CERT_DIR/key.pem|" \
    "$ROOT/install/nginx-simple.conf" | $SUDO tee /etc/nginx/sites-available/commission >/dev/null
  $SUDO ln -sf /etc/nginx/sites-available/commission /etc/nginx/sites-enabled/commission
  $SUDO rm -f /etc/nginx/sites-enabled/default
  $SUDO nginx -t || die "nginx config test failed"
  ($SUDO systemctl enable --now nginx >/dev/null 2>&1 && $SUDO systemctl reload nginx) 2>/dev/null || $SUDO nginx -s reload 2>/dev/null || $SUDO nginx
fi
say "Health check"
ok=0
for i in $(seq 1 30); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$APP_PORT/api/auth/me" || echo 000)
  [ "$code" = 401 ] && { ok=1; break; }; sleep 1
done
[ "$ok" = 1 ] || die "Server did not come up (last HTTP $code). See: journalctl -u choreboard-backend -n 50"

if [ "$HTTPS_MODE" = selfsigned ]; then
  HOSTIP=$(hostname -I 2>/dev/null | awk '{print $1}')
  URL="https://${HOSTIP:-$APP_DOMAIN}"
  NOTE="  Open $URL on a phone or computer on this network. The browser warns the connection is not private
  (our own certificate): choose Advanced → Continue, once per device."
else
  URL="http://localhost:$APP_PORT"
  NOTE="  HTTPS is up to you (see INSTALL.md → HTTPS). Phones need it for passkeys and the camera."
fi
cat <<TXT

  ✅ Commission is running — $URL
     Admin: $ADMIN_NAME   PIN: $([ "$ADMIN_PIN_GENERATED" = 1 ] && echo "$ADMIN_PIN  (generated — change it after logging in)" || echo "(the one you chose)")

$NOTE
TXT
