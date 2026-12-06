#!/usr/bin/env bash
# =============================================================================
#  Choreboard — Startup & Setup Script
#
#  Checks prerequisites, configures environment, installs dependencies,
#  sets up the database, builds the frontend, and launches the app.
#  Safe to run repeatedly — all steps are idempotent.
#
#  Usage:
#    bash start.sh              # Normal startup
#    bash start.sh --rebuild    # Force React frontend rebuild
#    bash start.sh --reset-db   # Re-run full database initialisation
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
FRONTEND_DIR="$SCRIPT_DIR/frontend"
SCRIPTS_DIR="$SCRIPT_DIR/scripts"
LOG_FILE="/tmp/choreboard.log"
PID_FILE="/tmp/choreboard.pid"

REBUILD=false
RESET_DB=false
WARNINGS=0

for arg in "$@"; do
  case "$arg" in
    --rebuild)  REBUILD=true  ;;
    --reset-db) RESET_DB=true ;;
    --help|-h)
      echo "Usage: bash start.sh [--rebuild] [--reset-db]"
      echo "  --rebuild    Force rebuild of the React frontend"
      echo "  --reset-db   Re-run full database initialisation"
      exit 0 ;;
  esac
done

# ── Colours (only when outputting to a terminal) ──────────────────────────────
if [[ -t 1 ]]; then
  R='\033[0;31m' G='\033[0;32m' Y='\033[1;33m'
  B='\033[0;34m' C='\033[0;36m' W='\033[1;37m' N='\033[0m'
else
  R='' G='' Y='' B='' C='' W='' N=''
fi

step()  { echo -e "\n${B}[ $* ]${N}"; }
ok()    { echo -e "  ${G}OK${N}   $*"; }
warn()  { echo -e "  ${Y}WARN${N} $*"; (( WARNINGS++ )) || true; }
info()  { echo -e "  ${C}--${N}   $*"; }
die()   { echo -e "\n${R}FATAL: $*${N}\n"; exit 1; }

echo -e "${C}"
cat << 'BANNER'
  ┌──────────────────────────────────────────────┐
  │        C H O R E B O A R D                  │
  │        Family Chore Tracker  —  start.sh     │
  └──────────────────────────────────────────────┘
BANNER
echo -e "${N}"

# =============================================================================
# 1. Prerequisites
# =============================================================================
step "Checking prerequisites"

# Node.js
if ! command -v node &>/dev/null; then
  die "Node.js not found. Install:\n  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -\n  sudo apt-get install -y nodejs"
fi
ok "Node.js $(node --version)"

# npm
command -v npm &>/dev/null || die "npm not found (expected alongside Node.js)"
ok "npm $(npm --version)"

# psql client (needed for migrations)
if ! command -v psql &>/dev/null; then
  die "psql client not found.\n  Install: sudo apt-get install -y postgresql-client"
fi
ok "psql client"

# PostgreSQL server
if ! pg_isready -h 127.0.0.1 -q 2>/dev/null; then
  warn "PostgreSQL not responding — attempting to start..."
  sudo systemctl start postgresql 2>/dev/null || die "Cannot start PostgreSQL. Run: sudo systemctl start postgresql"
  sleep 3
  pg_isready -h 127.0.0.1 -q 2>/dev/null || die "PostgreSQL still not ready after start attempt."
fi
ok "PostgreSQL running"

# =============================================================================
# 2. Environment file
# =============================================================================
step "Environment configuration"

ENV_FILE="$BACKEND_DIR/.env"
ENV_EXAMPLE="$BACKEND_DIR/.env.example"

if [[ ! -f "$ENV_FILE" ]]; then
  [[ ! -f "$ENV_EXAMPLE" ]] && die "Missing backend/.env.example — project files may be incomplete."
  cp "$ENV_EXAMPLE" "$ENV_FILE"
  # Generate a secure random DB password so we don't use the default "changeme"
  RAND_PW=$(openssl rand -hex 16 2>/dev/null || tr -dc 'a-f0-9' </dev/urandom | head -c 32)
  sed -i "s|^DB_PASSWORD=.*|DB_PASSWORD=$RAND_PW|" "$ENV_FILE"
  ok ".env created with a generated database password"
  info "Review backend/.env for any other settings you want to change."
  RESET_DB=true   # fresh install — database must be initialised
else
  ok ".env exists"
fi

# Read key values from .env
_env() { grep "^${1}=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d'=' -f2- | xargs; }
DB_PASSWORD=$(_env DB_PASSWORD)
VAPID_PUBLIC=$(_env VAPID_PUBLIC_KEY)
APP_PORT=$(_env PORT)
APP_PORT=${APP_PORT:-3001}

[[ -z "$DB_PASSWORD" ]] && die "DB_PASSWORD is empty in backend/.env — check the file."
[[ "$DB_PASSWORD" == "changeme" ]] && warn "DB_PASSWORD is still 'changeme' — update backend/.env before exposing this to your network."

# =============================================================================
# 3. Node.js dependencies
# =============================================================================
step "Installing dependencies"

if [[ ! -d "$BACKEND_DIR/node_modules" ]]; then
  info "Installing backend packages (this may take a minute)..."
  ( cd "$BACKEND_DIR" && npm install --silent ) || die "npm install failed in backend/"
  ok "Backend dependencies installed"
else
  ok "Backend node_modules present"
fi

if [[ ! -d "$FRONTEND_DIR/node_modules" ]]; then
  info "Installing frontend packages (this may take a minute)..."
  ( cd "$FRONTEND_DIR" && npm install --silent ) || die "npm install failed in frontend/"
  ok "Frontend dependencies installed"
else
  ok "Frontend node_modules present"
fi

# =============================================================================
# 4. VAPID push notification keys
# =============================================================================
step "Push notification keys (VAPID)"

if [[ -z "$VAPID_PUBLIC" ]]; then
  info "Generating VAPID keys..."
  VAPID_OUT=$(cd "$BACKEND_DIR" && node -e "
    const wl = require('web-push');
    const k = wl.generateVAPIDKeys();
    console.log('PUB=' + k.publicKey);
    console.log('PRV=' + k.privateKey);
  " 2>/dev/null) || die "VAPID generation failed. Ensure web-push installed correctly."
  VAPID_PUB=$(echo "$VAPID_OUT" | grep '^PUB=' | cut -d'=' -f2-)
  VAPID_PRV=$(echo "$VAPID_OUT" | grep '^PRV=' | cut -d'=' -f2-)
  sed -i "s|^VAPID_PUBLIC_KEY=.*|VAPID_PUBLIC_KEY=$VAPID_PUB|"   "$ENV_FILE"
  sed -i "s|^VAPID_PRIVATE_KEY=.*|VAPID_PRIVATE_KEY=$VAPID_PRV|" "$ENV_FILE"
  ok "VAPID keys generated and saved to backend/.env"
else
  ok "VAPID keys already configured"
fi

# =============================================================================
# 5. Database setup
# =============================================================================
step "Database"

CAN_CONNECT=false
PGPASSWORD="$DB_PASSWORD" psql -h 127.0.0.1 -U choreuser -d choreboard \
  -c "SELECT 1" &>/dev/null && CAN_CONNECT=true

if [[ "$RESET_DB" == true || "$CAN_CONNECT" == false ]]; then
  info "Initialising database — sudo required for pg_hba.conf..."
  export CHOREBOARD_DB_PASSWORD="$DB_PASSWORD"
  bash "$SCRIPTS_DIR/setup-db.sh" || die "Database setup failed. Ensure PostgreSQL is running and you have sudo access."
  ok "Database initialised"
else
  ok "Database 'choreboard' reachable"
  info "Running schema migration (safe to repeat)..."
  DB_PASSWORD="$DB_PASSWORD" node "$SCRIPTS_DIR/migrate.js" &>/dev/null && \
    ok "Schema up to date" || \
    warn "Migration had issues — run manually: node scripts/migrate.js"
fi

# =============================================================================
# 6. Admin user
# =============================================================================
step "Admin user"

SEED_OUT=$(DB_PASSWORD="$DB_PASSWORD" node "$SCRIPTS_DIR/seed-admin.js" 2>&1)
if echo "$SEED_OUT" | grep -q "created"; then
  ok "Admin user seeded (PIN: 1234 — change it after first login)"
elif echo "$SEED_OUT" | grep -q "already exist"; then
  ok "Users already present — skipping seed"
else
  warn "Unexpected seed output: $SEED_OUT"
fi

# Check whether the admin PIN is still the factory default (bcrypt compare)
PIN_STATUS=$(cd "$BACKEND_DIR" && DB_PASS="$DB_PASSWORD" node --no-warnings -e "
  const bcrypt = require('bcrypt');
  const { Pool } = require('pg');
  const pool = new Pool({
    user: 'choreuser', host: '127.0.0.1', database: 'choreboard',
    password: process.env.DB_PASS, port: 5432,
  });
  pool.query(\"SELECT pin_hash, name FROM users WHERE role='admin' LIMIT 1\")
    .then(({ rows }) => {
      if (!rows.length) { process.stdout.write('NO_ADMIN'); return; }
      return bcrypt.compare('1234', rows[0].pin_hash).then(match =>
        process.stdout.write((match ? 'DEFAULT' : 'CUSTOM') + ':' + rows[0].name)
      );
    })
    .catch(() => process.stdout.write('UNKNOWN'))
    .finally(() => pool.end());
" 2>/dev/null || echo "UNKNOWN")

# =============================================================================
# 7. Frontend build
# =============================================================================
step "Frontend"

DIST_INDEX="$FRONTEND_DIR/dist/index.html"

if [[ "$REBUILD" == true || ! -f "$DIST_INDEX" ]]; then
  info "Building React app (may take ~30 seconds)..."
  BUILD_OUT=$( cd "$FRONTEND_DIR" && npm run build 2>&1 )
  if [[ $? -eq 0 ]]; then
    ok "Frontend built  →  frontend/dist/"
  else
    echo "$BUILD_OUT"
    die "Frontend build failed."
  fi
else
  BUILD_DATE=$(date -r "$DIST_INDEX" '+%Y-%m-%d %H:%M' 2>/dev/null || echo "unknown date")
  ok "Frontend already built ($BUILD_DATE) — pass --rebuild to force a fresh build"
fi

# =============================================================================
# 8. Launch backend
# =============================================================================
step "Launching backend"

USING_SYSTEMD=false

# Prefer systemd if the service is installed
if systemctl list-unit-files 2>/dev/null | grep -q 'choreboard-backend'; then
  if sudo systemctl restart choreboard-backend 2>/dev/null; then
    sleep 2
    if systemctl is-active --quiet choreboard-backend 2>/dev/null; then
      USING_SYSTEMD=true
      ok "Backend running via systemd (choreboard-backend.service)"
    else
      warn "systemd service failed to start — falling back to direct launch"
    fi
  else
    warn "systemd restart failed — falling back to direct launch"
  fi
fi

if [[ "$USING_SYSTEMD" == false ]]; then
  # Stop any previously launched instance
  if [[ -f "$PID_FILE" ]]; then
    OLD_PID=$(cat "$PID_FILE" 2>/dev/null || true)
    [[ -n "$OLD_PID" ]] && kill "$OLD_PID" 2>/dev/null || true
    rm -f "$PID_FILE"
  fi
  pkill -f "choreboard.*server\.js" 2>/dev/null || true
  sleep 1

  info "Launching node src/server.js in background..."
  ( cd "$BACKEND_DIR" && nohup node src/server.js >>"$LOG_FILE" 2>&1 & echo $! >"$PID_FILE" )

  # Wait up to 15 s for the port to open
  READY=false
  for i in $(seq 1 15); do
    if nc -z -w 1 127.0.0.1 "$APP_PORT" 2>/dev/null; then
      READY=true; break
    fi
    sleep 1
  done

  BACKEND_PID=$(cat "$PID_FILE" 2>/dev/null || echo "?")
  $READY && ok "Backend running  (PID: $BACKEND_PID)" || \
            warn "Backend still starting — check: tail -f $LOG_FILE"
fi

# =============================================================================
# 9. nginx check (optional — backend already serves the full app on port 3001)
# =============================================================================
step "nginx (optional reverse proxy)"

NGINX_ACTIVE=false
NGINX_CHOREBOARD=false

if command -v nginx &>/dev/null; then
  if systemctl is-active --quiet nginx 2>/dev/null; then
    NGINX_ACTIVE=true
    if [[ -L "/etc/nginx/sites-enabled/choreboard" || -f "/etc/nginx/sites-enabled/choreboard" ]]; then
      NGINX_CHOREBOARD=true
      ok "nginx running with choreboard site enabled (port 80)"
    else
      info "nginx is running but the choreboard site is not enabled."
      info "To expose on port 80:"
      info "  sudo cp $SCRIPT_DIR/install/nginx.conf /etc/nginx/sites-available/choreboard"
      info "  sudo ln -s /etc/nginx/sites-available/choreboard /etc/nginx/sites-enabled/"
      info "  sudo nginx -t && sudo systemctl reload nginx"
    fi
  else
    info "nginx installed but not running (optional — app works without it on port $APP_PORT)"
  fi
else
  info "nginx not installed — app is accessible directly on port $APP_PORT"
fi

# =============================================================================
# 10. Access summary
# =============================================================================

# Detect non-loopback, non-link-local IPv4 addresses
mapfile -t IPS < <(hostname -I | tr ' ' '\n' | \
  grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | \
  grep -v '^127\.' | grep -v '^169\.254\.')

IP1="${IPS[0]:-127.0.0.1}"
IP2="${IPS[1]:-}"   # may be empty if only one interface

# URL format depends on whether nginx is serving port 80
if $NGINX_CHOREBOARD; then
  make_url() { echo "http://$1"; }
  PORT_NOTE="port 80 via nginx"
else
  make_url() { echo "http://$1:$APP_PORT"; }
  PORT_NOTE="port $APP_PORT (direct)"
fi

URL1=$(make_url "$IP1")
if [[ -n "$IP2" ]]; then
  URL2=$(make_url "$IP2")
  IP2_LABEL="$IP2"
else
  URL2=$(make_url "localhost")
  IP2_LABEL="localhost (this machine)"
fi

# Credential line
case "${PIN_STATUS%%:*}" in
  DEFAULT)
    ADMIN_NAME="${PIN_STATUS#*:}"
    CRED_COLOR="$Y"
    CRED_MSG="Name: $ADMIN_NAME   |   PIN: 1234   <<< change this via the Users tab"
    ;;
  CUSTOM)
    ADMIN_NAME="${PIN_STATUS#*:}"
    CRED_COLOR="$G"
    CRED_MSG="Name: $ADMIN_NAME   |   PIN: (has been changed from default)"
    ;;
  NO_ADMIN)
    CRED_COLOR="$R"
    CRED_MSG="No admin user found — check setup logs above"
    ;;
  *)
    CRED_COLOR="$Y"
    CRED_MSG="Could not determine (check DB connection)"
    ;;
esac

echo ""
echo -e "${C}══════════════════════════════════════════════════════${N}"
echo -e "${W}  Choreboard is running!${N}   ($PORT_NOTE)"
echo -e "${C}══════════════════════════════════════════════════════${N}"
echo ""
echo -e "  ${W}Access:${N}"
echo -e "  ${G}$URL1${N}   ($IP1)"
echo -e "  ${G}$URL2${N}   ($IP2_LABEL)"
echo ""
echo -e "  ${W}Login:${N}  ${CRED_COLOR}${CRED_MSG}${N}"
echo ""
if $USING_SYSTEMD; then
  echo -e "  ${W}Logs:${N}  journalctl -u choreboard-backend -f"
  echo -e "  ${W}Stop:${N}  sudo systemctl stop choreboard-backend"
else
  echo -e "  ${W}Logs:${N}  tail -f $LOG_FILE"
  echo -e "  ${W}Stop:${N}  kill \$(cat $PID_FILE)"
fi
if [[ $WARNINGS -gt 0 ]]; then
  echo ""
  echo -e "  ${Y}$WARNINGS warning(s) above — review before sharing with family.${N}"
fi
echo ""
echo -e "${C}══════════════════════════════════════════════════════${N}"
echo ""
