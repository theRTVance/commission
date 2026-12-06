#!/usr/bin/env node
/**
 * Choreboard — run all DB migrations via TCP connection (bypasses peer auth).
 * Usage: node scripts/migrate.js
 *        DB_PASSWORD=secret node scripts/migrate.js
 *
 * Runs every *.sql file in backend/src/migrations/ in alphabetical order.
 * All migrations use IF NOT EXISTS / IF EXISTS guards so re-running is safe.
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Load .env
let envPassword = process.env.DB_PASSWORD;
if (!envPassword) {
  try {
    const envFile = fs.readFileSync(path.join(__dirname, '../backend/.env'), 'utf8');
    const match = envFile.match(/^DB_PASSWORD=(.+)$/m);
    if (match) envPassword = match[1].trim();
  } catch {}
}
const password = envPassword || 'changeme';

const migrationsDir = path.join(__dirname, '../backend/src/migrations');
const sqlFiles = fs.readdirSync(migrationsDir)
  .filter(f => f.endsWith('.sql'))
  .sort();

console.log('→ Running Choreboard DB migrations...');
console.log('  Host: 127.0.0.1  User: choreuser  DB: choreboard');
console.log(`  Files: ${sqlFiles.join(', ')}`);

let failed = false;
for (const file of sqlFiles) {
  const sqlPath = path.join(migrationsDir, file);
  console.log(`\n  ▸ ${file}`);
  try {
    execSync(
      `psql -h 127.0.0.1 -U choreuser -d choreboard -f "${sqlPath}"`,
      {
        stdio: 'inherit',
        env: { ...process.env, PGPASSWORD: password },
      }
    );
  } catch (err) {
    console.error(`\n❌ Migration failed: ${file}`);
    failed = true;
    break;
  }
}

if (failed) {
  console.error('\n   If this is a fresh install, run first:');
  console.error('   bash scripts/setup-db.sh');
  console.error('');
  console.error('   Common fixes:');
  console.error('   1. Check DB_PASSWORD in backend/.env matches what setup-db.sh used');
  console.error('   2. Confirm PostgreSQL is running: systemctl status postgresql');
  console.error('   3. Confirm pg_hba.conf has md5/scram auth for choreuser on 127.0.0.1');
  process.exit(1);
} else {
  console.log('\n✅ All migrations complete!');
}
