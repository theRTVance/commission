/**
 * Tests: Phase 2 + Phase 3 — remaining work
 *
 * Covers:
 *  1. Fingerprint hash algorithm — pure SHA-256 logic, determinism, sensitivity
 *  2. POST /api/devices/register-user — link logged-in user to device via presented key
 *  3. GET  /api/devices/mine          — user views their own linked devices
 *  4. POST /api/devices/refresh       — not-yet-due path returns { refreshed: false }
 *  5. Phase 3 full key lifecycle      — request → approve → external use → LAN refresh → new key works
 *
 * Runs against the real DB. All test records cleaned up in after().
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const crypto  = require('crypto');
const bcrypt  = require('bcrypt');
const db      = require('../db');

// ── Test state ────────────────────────────────────────────────────────────────

let adminId, parentId, childId;
let adminSession, parentSession, childSession, adminSessionStamped;
const TEST_TAG = '__TEST_P23__';

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createSession(userId, extra = {}) {
  const id = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 86400000);
  const cols = ['id', 'user_id', 'expires_at'];
  const vals = [id, userId, expires];
  for (const [k, v] of Object.entries(extra)) {
    cols.push(k);
    vals.push(v);
  }
  const placeholders = vals.map((_, i) => `$${i + 1}`).join(',');
  await db.query(
    `INSERT INTO sessions (${cols.join(',')}) VALUES (${placeholders})`,
    vals
  );
  return id;
}

async function insertDevice({ fingerprint, keyPlaintext, daysUntilExpiry = 90, revoked = false, externalAccess = true }) {
  const keyHash = await bcrypt.hash(keyPlaintext, 10);
  const exp = new Date(Date.now() + 86400000 * daysUntilExpiry);
  const { rows: [d] } = await db.query(
    `INSERT INTO devices (fingerprint, nickname, key_hash, expires_at, revoked, external_access)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [fingerprint, TEST_TAG + '_device', keyHash, exp, revoked, externalAccess]
  );
  return d.id;
}

async function linkUserToDevice(deviceId, userId) {
  await db.query(
    `INSERT INTO device_users (device_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
    [deviceId, userId]
  );
}

// ── Setup / Teardown ──────────────────────────────────────────────────────────

before(async () => {
  const hash = await bcrypt.hash('9999', 10);

  const { rows: [a] } = await db.query(
    `INSERT INTO users (name, role, pin_hash, avatar_color) VALUES ($1,'admin',$2,'#000') RETURNING id`,
    [TEST_TAG + '_admin', hash]
  );
  adminId = a.id;

  const { rows: [p] } = await db.query(
    `INSERT INTO users (name, role, pin_hash, avatar_color) VALUES ($1,'parent',$2,'#111') RETURNING id`,
    [TEST_TAG + '_parent', hash]
  );
  parentId = p.id;

  const { rows: [c] } = await db.query(
    `INSERT INTO users (name, role, pin_hash, avatar_color) VALUES ($1,'child',$2,'#222') RETURNING id`,
    [TEST_TAG + '_child', hash]
  );
  childId = c.id;

  for (const uid of [adminId, parentId, childId]) {
    await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [uid]);
  }

  adminSession  = await createSession(adminId);
  parentSession = await createSession(parentId);
  childSession  = await createSession(childId);

  // Admin session with a fresh step-up stamp (for approve/revoke tests)
  adminSessionStamped = await createSession(adminId, {
    webauthn_verified_at: new Date(),
  });
});

after(async () => {
  await db.query(`DELETE FROM device_users    WHERE device_id IN (SELECT id FROM devices WHERE nickname LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM devices         WHERE nickname LIKE $1`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM device_requests WHERE nickname LIKE $1 OR fingerprint LIKE $1`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM sessions        WHERE user_id IN (SELECT id FROM users WHERE name LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM bank_balances   WHERE user_id IN (SELECT id FROM users WHERE name LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM users           WHERE name LIKE $1`, [TEST_TAG + '%']);

  await db.pool.end();
  setTimeout(() => process.exit(0), 500);
});

// ── Suite 1: Fingerprint hash algorithm ──────────────────────────────────────
//
// The frontend fingerprint.js exports hashComponents(components) which hashes
// an object of browser properties using SHA-256 (Web Crypto API).
// Node 20 ships globalThis.crypto.subtle, so we can test the algorithm here
// without a browser.  The implementation under test is replicated inline so
// this suite passes before the frontend file exists — it describes the CONTRACT
// that fingerprint.js must satisfy.

describe('fingerprint hash algorithm', () => {
  // Replicate the algorithm that frontend/src/utils/fingerprint.js will implement
  async function hashComponents(components) {
    const raw = Object.values(components).join('|');
    const buf = await globalThis.crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(raw)
    );
    return Array.from(new Uint8Array(buf))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  const sampleComponents = {
    ua:    'Mozilla/5.0 (Linux; Android 10; K)',
    sw:    '390',
    sh:    '844',
    lang:  'en-US',
    cores: '8',
    tz:    'America/Denver',
  };

  test('produces a 64-char lowercase hex string (SHA-256 output)', async () => {
    const fp = await hashComponents(sampleComponents);
    assert.match(fp, /^[0-9a-f]{64}$/, 'Expected 64-char hex string');
  });

  test('same components always produce the same fingerprint (deterministic)', async () => {
    const fp1 = await hashComponents(sampleComponents);
    const fp2 = await hashComponents({ ...sampleComponents });
    assert.equal(fp1, fp2, 'Hash must be deterministic');
  });

  test('different user agent produces a different fingerprint', async () => {
    const fp1 = await hashComponents(sampleComponents);
    const fp2 = await hashComponents({ ...sampleComponents, ua: 'Chrome/100.0' });
    assert.notEqual(fp1, fp2, 'Different ua must change fingerprint');
  });

  test('different screen resolution produces a different fingerprint', async () => {
    const fp1 = await hashComponents(sampleComponents);
    const fp2 = await hashComponents({ ...sampleComponents, sw: '1280', sh: '720' });
    assert.notEqual(fp1, fp2);
  });

  test('different timezone produces a different fingerprint', async () => {
    const fp1 = await hashComponents(sampleComponents);
    const fp2 = await hashComponents({ ...sampleComponents, tz: 'America/New_York' });
    assert.notEqual(fp1, fp2);
  });

  test('handles empty/missing values without throwing', async () => {
    const emptyComponents = { ua: '', sw: '0', sh: '0', lang: '', cores: '0', tz: '' };
    const fp = await hashComponents(emptyComponents);
    assert.match(fp, /^[0-9a-f]{64}$/);
  });

  test('empty components hash differs from populated components', async () => {
    const emptyComponents = { ua: '', sw: '0', sh: '0', lang: '', cores: '0', tz: '' };
    const fp1 = await hashComponents(emptyComponents);
    const fp2 = await hashComponents(sampleComponents);
    assert.notEqual(fp1, fp2);
  });
});

// ── Suite 2: POST /api/devices/register-user ─────────────────────────────────
//
// Links the currently logged-in user to the device whose key was presented.
// req.deviceId is set by deviceAuth middleware — only present when an external
// request presents a valid X-Device-Key.  On LAN, middleware skips key check
// so req.deviceId is never set → route always returns 400 from LAN.

describe('POST /api/devices/register-user', () => {
  let app, deviceKey, deviceId;

  before(async () => {
    app = require('../app');
    deviceKey = TEST_TAG + '_reguser_' + crypto.randomBytes(8).toString('hex');
    deviceId = await insertDevice({
      fingerprint: TEST_TAG + '_reguser_fp',
      keyPlaintext: deviceKey,
      daysUntilExpiry: 30,
    });
  });

  test('returns 401 when not logged in (external with valid key but no session)', async () => {
    const res = await request(app)
      .post('/api/devices/register-user')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', deviceKey);
    assert.equal(res.status, 401);
  });

  test('returns 400 from LAN — no device key means no req.deviceId', async () => {
    // LAN requests skip key check → req.deviceId never set → route returns 400
    const res = await request(app)
      .post('/api/devices/register-user')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 400);
    assert.ok(res.body.error.includes('device key'), JSON.stringify(res.body));
  });

  test('external request with valid key + session links user to device', async () => {
    const res = await request(app)
      .post('/api/devices/register-user')
      .set('Cookie', `choreboard_session=${childSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', deviceKey);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.ok);
  });

  test('device_users row is created in DB', async () => {
    const { rows } = await db.query(
      `SELECT * FROM device_users WHERE device_id = $1 AND user_id = $2`,
      [deviceId, childId]
    );
    assert.ok(rows.length >= 1, 'device_users row should exist');
  });

  test('calling register-user again is idempotent (no error)', async () => {
    // ON CONFLICT DO NOTHING — second call should return 200 without error
    const res = await request(app)
      .post('/api/devices/register-user')
      .set('Cookie', `choreboard_session=${childSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', deviceKey);
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  test('different user can register to the same device', async () => {
    const res = await request(app)
      .post('/api/devices/register-user')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', deviceKey);
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const { rows } = await db.query(
      `SELECT user_id FROM device_users WHERE device_id = $1`, [deviceId]
    );
    const userIds = rows.map(r => r.user_id);
    assert.ok(userIds.includes(childId), 'child should be linked');
    assert.ok(userIds.includes(parentId), 'parent should be linked');
  });
});

// ── Suite 3: GET /api/devices/mine ───────────────────────────────────────────
//
// Non-admin endpoint: returns the calling user's own linked devices.
// Needed by the Phase 2 UI so users can see which of their devices are active,
// expiring, or revoked — without exposing other users' device data.
//
// Route to implement:
//   GET /api/devices/mine  — requireAuth; returns devices linked to req.user.id

describe('GET /api/devices/mine', () => {
  let app, myDeviceId, otherDeviceId, noDeviceSession;

  before(async () => {
    app = require('../app');

    // A fresh user with no devices (can't use childId — it gets a device in Suite 2)
    const hash = await bcrypt.hash('9999', 10);
    const { rows: [u] } = await db.query(
      `INSERT INTO users (name, role, pin_hash, avatar_color) VALUES ($1,'child',$2,'#333') RETURNING id`,
      [TEST_TAG + '_nodev', hash]
    );
    await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [u.id]);
    noDeviceSession = await createSession(u.id);

    // A device linked to parentId
    myDeviceId = await insertDevice({
      fingerprint: TEST_TAG + '_mine_fp',
      keyPlaintext: TEST_TAG + '_mine_key_' + crypto.randomBytes(4).toString('hex'),
      daysUntilExpiry: 45,
    });
    await linkUserToDevice(myDeviceId, parentId);

    // A device linked to adminId only (should NOT appear in parent's list)
    otherDeviceId = await insertDevice({
      fingerprint: TEST_TAG + '_other_fp',
      keyPlaintext: TEST_TAG + '_other_key_' + crypto.randomBytes(4).toString('hex'),
      daysUntilExpiry: 30,
    });
    await linkUserToDevice(otherDeviceId, adminId);
  });

  test('returns 401 when not logged in', async () => {
    const res = await request(app).get('/api/devices/mine');
    assert.equal(res.status, 401);
  });

  test('returns an array for a user with no linked devices', async () => {
    const res = await request(app)
      .get('/api/devices/mine')
      .set('Cookie', `choreboard_session=${noDeviceSession}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(Array.isArray(res.body));
    assert.equal(res.body.length, 0);
  });

  test('returns only the calling user\'s own devices', async () => {
    const res = await request(app)
      .get('/api/devices/mine')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(Array.isArray(res.body));
    const ids = res.body.map(d => d.id);
    assert.ok(ids.includes(myDeviceId), 'Should include own device');
    assert.ok(!ids.includes(otherDeviceId), 'Should NOT include other user\'s device');
  });

  test('each device record has expected fields', async () => {
    const res = await request(app)
      .get('/api/devices/mine')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 200);
    const d = res.body.find(x => x.id === myDeviceId);
    assert.ok(d, 'Device should be in list');
    assert.ok('id'              in d, 'Missing id');
    assert.ok('nickname'        in d, 'Missing nickname');
    assert.ok('expires_at'      in d, 'Missing expires_at');
    assert.ok('revoked'         in d, 'Missing revoked');
    assert.ok('external_access' in d, 'Missing external_access');
    assert.ok('last_seen'       in d, 'Missing last_seen');
  });

  test('revoked devices still appear (user should see them, with revoked=true)', async () => {
    const revokedKey = TEST_TAG + '_revoked_mine_' + crypto.randomBytes(4).toString('hex');
    const revokedId = await insertDevice({
      fingerprint: TEST_TAG + '_revoked_mine_fp',
      keyPlaintext: revokedKey,
      daysUntilExpiry: 10,
      revoked: true,
    });
    await linkUserToDevice(revokedId, parentId);

    const res = await request(app)
      .get('/api/devices/mine')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 200);
    const d = res.body.find(x => x.id === revokedId);
    assert.ok(d, 'Revoked device should still appear in list');
    assert.equal(d.revoked, true);
  });

  // Works from external IP too (LAN-only restriction does not apply here)
  test('works for an external request with a valid device key', async () => {
    const extKey = TEST_TAG + '_ext_mine_' + crypto.randomBytes(4).toString('hex');
    const extDevId = await insertDevice({
      fingerprint: TEST_TAG + '_ext_mine_fp',
      keyPlaintext: extKey,
      daysUntilExpiry: 30,
    });
    await linkUserToDevice(extDevId, parentId);

    const res = await request(app)
      .get('/api/devices/mine')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', extKey);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const ids = res.body.map(d => d.id);
    assert.ok(ids.includes(extDevId));
  });
});

// ── Suite 4: POST /api/devices/refresh — not-yet-due path ────────────────────
//
// When a key has > REFRESH_WINDOW_DAYS (7) days left, refresh returns
// { ok: true, refreshed: false } and does NOT generate a new key.
// The client calls refresh on every LAN load — this is the normal path.

describe('POST /api/devices/refresh — not-yet-due', () => {
  let app, deviceId, originalKey;

  before(async () => {
    app = require('../app');
    originalKey = TEST_TAG + '_norefresh_' + crypto.randomBytes(8).toString('hex');
    deviceId = await insertDevice({
      fingerprint: TEST_TAG + '_norefresh_fp',
      keyPlaintext: originalKey,
      daysUntilExpiry: 30, // 30 days left — well outside the 7-day refresh window
    });
    await db.query(
      'INSERT INTO device_users (device_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [deviceId, parentId]
    );
  });

  test('returns { refreshed: false } when key is not yet within refresh window', async () => {
    const res = await request(app)
      .post('/api/devices/refresh')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({ fingerprint: TEST_TAG + '_norefresh_fp' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.refreshed, false, 'Should NOT refresh a key that has 30 days left');
    assert.ok(!res.body.key, 'Should NOT return a new key');
  });

  test('key_hash in DB is unchanged after a not-due refresh call', async () => {
    const { rows: [before] } = await db.query(
      `SELECT key_hash, updated_at FROM devices WHERE id = $1`, [deviceId]
    );
    await request(app)
      .post('/api/devices/refresh')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({ fingerprint: TEST_TAG + '_norefresh_fp' });
    const { rows: [after] } = await db.query(
      `SELECT key_hash, updated_at FROM devices WHERE id = $1`, [deviceId]
    );
    assert.equal(before.key_hash, after.key_hash, 'key_hash should not change');
  });

  test('old key still works externally after a not-due refresh', async () => {
    // Original key should still be valid
    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', originalKey);
    // Passes device middleware → falls through to requireAuth → 401 (no session), NOT DEVICE_REQUIRED
    assert.equal(res.status, 401);
    assert.ok(!res.body.code || res.body.code !== 'DEVICE_REQUIRED',
      'Key should still be accepted by deviceAuth middleware');
  });
});

// ── Suite 5: Full Phase 3 lifecycle ──────────────────────────────────────────
//
// End-to-end flow: a user on a PWA submits a device request (with fingerprint),
// admin approves it (step-up required), user registers themselves to the device,
// user uses the key from an external IP, comes home and the LAN refresh
// generates a new key, new key works externally, old key does not.

describe('Phase 3 full key lifecycle', () => {
  let app;
  let requestId, deviceId, firstKey, refreshedKey;
  const lifecycleFp = TEST_TAG + '_lifecycle_' + crypto.randomBytes(4).toString('hex');

  before(() => {
    app = require('../app');
  });

  test('1. User submits a device request with fingerprint + nickname', async () => {
    const res = await request(app)
      .post('/api/devices/request')
      .set('Cookie', `choreboard_session=${childSession}`)
      .send({ fingerprint: lifecycleFp, nickname: TEST_TAG + '_lifecycle_phone' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.id);
    requestId = res.body.id;
  });

  test('2. Admin approves the request (step-up) and receives the plaintext key once', async () => {
    const res = await request(app)
      .post(`/api/devices/approve/${requestId}`)
      .set('Cookie', `choreboard_session=${adminSessionStamped}`)
      .send({ nickname: TEST_TAG + '_lifecycle_approved' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.key, 'Key must be returned');
    assert.ok(res.body.deviceId, 'deviceId must be returned');
    firstKey = res.body.key;
    deviceId = res.body.deviceId;
  });

  test('3. User registers themselves to the approved device from external IP', async () => {
    const res = await request(app)
      .post('/api/devices/register-user')
      .set('Cookie', `choreboard_session=${childSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', firstKey);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.ok);
  });

  test('4. User can access the app from external IP with the device key', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `choreboard_session=${childSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', firstKey);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.id, childId);
  });

  test('5. LAN refresh with key near expiry issues a new key', async () => {
    // Move the device expiry to 3 days out (within 7-day refresh window)
    await db.query(
      `UPDATE devices SET expires_at = NOW() + INTERVAL '3 days' WHERE id = $1`, [deviceId]
    );

    const res = await request(app)
      .post('/api/devices/refresh')
      .set('Cookie', `choreboard_session=${childSession}`)
      .send({ fingerprint: lifecycleFp });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.refreshed, 'Should have refreshed');
    assert.ok(res.body.key, 'Should return new key');
    assert.notEqual(res.body.key, firstKey, 'New key must differ from old');
    refreshedKey = res.body.key;
  });

  test('6. Old key is rejected after refresh', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', firstKey);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED', 'Old key must be rejected');
  });

  test('7. New key works externally after refresh', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `choreboard_session=${childSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', refreshedKey);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.id, childId);
  });
});
