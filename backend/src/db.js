// Load .env if it exists (no hard dependency on dotenv — fall back gracefully)
try {
  require('fs').readFileSync(`${__dirname}/../.env`, 'utf8')
    .split('\n')
    .filter(l => l && !l.startsWith('#') && l.includes('='))
    .forEach(l => {
      const [k, ...v] = l.split('=');
      process.env[k.trim()] = process.env[k.trim()] ?? v.join('=').trim();
    });
} catch {}

const { Pool } = require('pg');

const pool = new Pool({
  user:     'choreuser',
  host:     '127.0.0.1',     // TCP — bypasses peer auth, uses password
  // Overridable so tests can point at a scratch DB. It was hardcoded, which meant
  // every test file ran against LIVE data — that is how cleanupPastDue() got run
  // against real chores. Default is unchanged; only DB_NAME redirects it.
  database: process.env.DB_NAME || 'choreboard',
  password: process.env.DB_PASSWORD || (() => { throw new Error('DB_PASSWORD not set in backend/.env'); })(),
  port:     5432,
  max:      10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('[DB] Unexpected pool error:', err.message);
});

// Test connection on startup and give a useful error
pool.connect((err, client, release) => {
  if (err) {
    console.error('──────────────────────────────────────────────');
    console.error('  ❌ Cannot connect to PostgreSQL');
    console.error('  Host: 127.0.0.1:5432  DB: choreboard  User: choreuser');
    console.error('  Error:', err.message);
    console.error('');
    console.error('  Fix: run   bash scripts/setup-db.sh');
    console.error('  Then set   DB_PASSWORD=...  in backend/.env');
    console.error('──────────────────────────────────────────────');
    // Don't exit — let the server start so it can serve useful errors
    return;
  }
  release();
  console.log(`[DB] ✅ Connected to PostgreSQL (${process.env.DB_NAME || 'choreboard'})`);
});

/**
 * Run fn(client) inside a BEGIN/COMMIT transaction, rolling back on error.
 * Use for any multi-query money movement (payouts, approvals, refunds) so a
 * crash mid-sequence can't credit a balance without its ledger row (2026-07-11 audit).
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  query: (text, params) => pool.query(text, params),
  withTransaction,
  pool,
};
