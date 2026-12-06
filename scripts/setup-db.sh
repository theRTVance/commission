#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Choreboard — one-time PostgreSQL setup
# Run once as a user with sudo access:
#   bash scripts/setup-db.sh
# ─────────────────────────────────────────────────────────────────────────────
set -e

DB_USER="choreuser"
DB_NAME="choreboard"
DB_PASSWORD="${CHOREBOARD_DB_PASSWORD:-changeme}"

echo "──────────────────────────────────────────────"
echo "  Choreboard DB Setup"
echo "──────────────────────────────────────────────"
echo "  DB user     : $DB_USER"
echo "  DB name     : $DB_NAME"
echo ""

# ── 1. Create PostgreSQL role if not exists ───────────────────────────────────
echo "→ Creating PostgreSQL role '$DB_USER'..."
sudo -u postgres psql -v ON_ERROR_STOP=0 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '$DB_USER') THEN
    CREATE ROLE $DB_USER LOGIN PASSWORD '$DB_PASSWORD';
    RAISE NOTICE 'Role $DB_USER created.';
  ELSE
    ALTER ROLE $DB_USER WITH PASSWORD '$DB_PASSWORD';
    RAISE NOTICE 'Role $DB_USER already exists — password updated.';
  END IF;
END
\$\$;
SQL

# ── 2. Create database if not exists ─────────────────────────────────────────
echo "→ Creating database '$DB_NAME'..."
sudo -u postgres psql -v ON_ERROR_STOP=0 <<SQL
SELECT 'CREATE DATABASE $DB_NAME OWNER $DB_USER'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$DB_NAME')\gexec
SQL

# ── 3. Ensure pg_hba.conf allows password auth on localhost ──────────────────
PG_HBA=$(sudo -u postgres psql -tAc "SHOW hba_file;")
echo "→ pg_hba.conf: $PG_HBA"

# Check if md5/scram rule for choreuser already exists
if sudo grep -q "choreuser" "$PG_HBA" 2>/dev/null; then
  echo "  ✓ pg_hba entry for $DB_USER already present"
else
  echo "→ Adding md5 auth rule for $DB_USER to $PG_HBA ..."
  echo "host    $DB_NAME    $DB_USER    127.0.0.1/32    md5" | sudo tee -a "$PG_HBA"
  echo "host    $DB_NAME    $DB_USER    ::1/128          md5" | sudo tee -a "$PG_HBA"
  sudo -u postgres pg_ctlcluster $(pg_lsclusters -h | awk 'NR==1{print $1, $2}') reload 2>/dev/null || \
  sudo systemctl reload postgresql 2>/dev/null || true
  echo "  ✓ pg_hba updated and PostgreSQL reloaded"
fi

# ── 4. Run migration (skipped when install.sh drives: it runs all migrations itself) ──
if [ -z "${SKIP_SCHEMA:-}" ]; then
echo "→ Running schema migration..."
PGPASSWORD="$DB_PASSWORD" psql \
  -h 127.0.0.1 \
  -U "$DB_USER" \
  -d "$DB_NAME" \
  -f "$(dirname "$0")/../backend/src/migrations/001_init.sql"
fi

echo ""
echo "  ✅ Database setup complete!"
echo ""
echo "  Next: copy .env.example to backend/.env and set:"
echo "     DB_PASSWORD=$DB_PASSWORD"
echo "     VAPID_PUBLIC_KEY=..."
echo "     VAPID_PRIVATE_KEY=..."
