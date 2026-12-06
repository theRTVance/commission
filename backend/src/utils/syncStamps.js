// In-memory per-user change stamps for GET /api/sync/stamps (job A3).
// Postgres triggers (migration 027) NOTIFY 'sync_stamp' with a user id on every
// chore / bank change; we keep the latest time per user in a Map so a poll
// costs zero database queries. Stamps reset to "now" on boot and after any
// listener reconnect, so a client at worst reloads once.
const { Client } = require('pg');
const db = require('../db');

const stamps = new Map();           // userId(string) -> ISO timestamp
let started = false;

function bump(userId) {
  if (userId == null || userId === '') return;
  stamps.set(String(userId), new Date().toISOString());
}
function bumpAll() {
  for (const k of stamps.keys()) bump(k);
}

async function connectListener() {
  const client = new Client(db.pool.options);
  let dead = false;
  const retry = () => {
    if (dead) return;
    dead = true;
    client.removeAllListeners();
    client.end().catch(() => {});
    setTimeout(connectListener, 5000);
  };
  client.on('error', (err) => { console.error('[sync] listener error:', err.message); retry(); });
  client.on('end', retry);
  client.on('notification', (msg) => bump(msg.payload));
  try {
    await client.connect();
    await client.query('LISTEN sync_stamp');
    bumpAll();      // may have missed events while disconnected
    console.log('[sync] listening for change notifications');
  } catch (err) {
    console.error('[sync] listener connect failed:', err.message);
    retry();
  }
}

async function startSyncStamps() {
  if (started) return;
  started = true;
  try {
    const { rows } = await db.query('SELECT id FROM users WHERE is_active = TRUE');
    rows.forEach(r => bump(r.id));
  } catch (err) {
    console.error('[sync] could not load users:', err.message);
  }
  connectListener();
}

// child -> only their own entry; parent/admin/kiosk -> every user
function stampsFor(user) {
  if (user.role === 'child') {
    const k = String(user.id);
    if (!stamps.has(k)) bump(k);
    return { [k]: stamps.get(k) };
  }
  return Object.fromEntries(stamps);
}

module.exports = { startSyncStamps, stampsFor };
