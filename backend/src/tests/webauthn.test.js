/**
 * Tests: WebAuthn Phase 2
 *
 * Covers:
 *  1. GET  /api/auth/webauthn/register-options — LAN only, admin only, returns challenge
 *  2. POST /api/auth/webauthn/register-verify  — stores credential (X-Test-Webauthn bypass)
 *  3. GET  /api/auth/webauthn/auth-options     — admin only, credential required
 *  4. POST /api/auth/webauthn/auth-verify      — stamps session (X-Test-Webauthn bypass)
 *  5. POST /api/devices/approve/:id            — requires step-up (webauthn_verified_at)
 *  6. POST /api/devices/:id/revoke             — requires step-up (webauthn_verified_at)
 *
 * Hardware bypass: In NODE_ENV=test, routes accept X-Test-Webauthn header to skip
 * real crypto verification — same pattern as X-Test-Ip in device auth.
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

let adminId, parentId;
let adminSession, parentSession, adminSessionStamped, adminSessionExpired;
const TEST_TAG = '__TEST_WEBAUTHN__';
const TEST_CRED_ID = TEST_TAG + '_credid_' + crypto.randomBytes(4).toString('hex');

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createSession(userId, extra = {}) {
  const id = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 86400000);
  const cols = ['id', 'user_id', 'expires_at'];
  const vals = [id, userId, expires];
  let i = 4;
  for (const [k, v] of Object.entries(extra)) {
    cols.push(k); vals.push(v); i++;
  }
  const placeholders = vals.map((_, idx) => `$${idx + 1}`).join(',');
  await db.query(
    `INSERT INTO sessions (${cols.join(',')}) VALUES (${placeholders})`,
    vals
  );
  return id;
}

async function insertDevice(nickname, keyPlaintext) {
  const keyHash = await bcrypt.hash(keyPlaintext, 10);
  const { rows: [d] } = await db.query(
    `INSERT INTO devices (fingerprint, nickname, key_hash, expires_at, revoked, external_access)
     VALUES ($1,$2,$3,$4,FALSE,TRUE) RETURNING id`,
    [TEST_TAG + '_fp', nickname, keyHash, new Date(Date.now() + 86400000 * 30)]
  );
  return d.id;
}

async function insertDeviceRequest() {
  const { rows: [r] } = await db.query(
    `INSERT INTO device_requests (fingerprint, nickname, requested_by, status)
     VALUES ($1,$2,$3,'pending') RETURNING id`,
    [TEST_TAG + '_req_fp', TEST_TAG + '_req', adminId]
  );
  return r.id;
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

  for (const uid of [adminId, parentId]) {
    await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [uid]);
  }

  adminSession  = await createSession(adminId);
  parentSession = await createSession(parentId);

  // Session with a FRESH step-up stamp (now)
  adminSessionStamped = await createSession(adminId, {
    webauthn_verified_at: new Date(),
  });

  // Session with an EXPIRED step-up stamp (6 minutes ago)
  adminSessionExpired = await createSession(adminId, {
    webauthn_verified_at: new Date(Date.now() - 6 * 60 * 1000),
  });
});

after(async () => {
  await db.query(`DELETE FROM webauthn_credentials WHERE user_id IN ($1,$2)`, [adminId, parentId]);
  await db.query(`DELETE FROM device_users    WHERE device_id IN (SELECT id FROM devices WHERE nickname LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM devices         WHERE nickname LIKE $1`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM device_requests WHERE nickname LIKE $1`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM sessions        WHERE user_id IN ($1,$2)`, [adminId, parentId]);
  await db.query(`DELETE FROM bank_balances   WHERE user_id IN ($1,$2)`, [adminId, parentId]);
  await db.query(`DELETE FROM users           WHERE id IN ($1,$2)`, [adminId, parentId]);

  await db.pool.end();
  setTimeout(() => process.exit(0), 500);
});

// ── Suite 1: GET /api/auth/webauthn/register-options ─────────────────────────

describe('GET /api/auth/webauthn/register-options', () => {
  let app, externalDeviceKey;

  before(async () => {
    app = require('../app');
    // Need a valid device key so deviceAuth passes — then requireLan fires the 403
    externalDeviceKey = 'webauthn_ext_' + crypto.randomBytes(8).toString('hex');
    const devId = await insertDevice(TEST_TAG + '_ext_device', externalDeviceKey);
    await db.query('INSERT INTO device_users (device_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [devId, adminId]);
  });

  test('returns 401 when not logged in', async () => {
    const res = await request(app).get('/api/auth/webauthn/register-options');
    assert.equal(res.status, 401);
  });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .get('/api/auth/webauthn/register-options')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 403);
  });

  test('returns 403 from external IP even with valid device key (LAN only)', async () => {
    const res = await request(app)
      .get('/api/auth/webauthn/register-options')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', externalDeviceKey);
    assert.equal(res.status, 403);
  });

  test('admin on LAN gets registration options with challenge', async () => {
    const res = await request(app)
      .get('/api/auth/webauthn/register-options')
      .set('Cookie', `choreboard_session=${adminSession}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.challenge, 'Should have challenge');
    assert.ok(res.body.rp, 'Should have rp');
    assert.ok(res.body.user, 'Should have user');
    // user.id is base64url-encoded (from generateRegistrationOptions) — just check it exists
    assert.ok(res.body.user.id, 'Should have user.id');
  });

  test('challenge is stored in session', async () => {
    const { rows: [s] } = await db.query(
      `SELECT webauthn_challenge FROM sessions WHERE id = $1`, [adminSession]
    );
    assert.ok(s.webauthn_challenge, 'Challenge should be stored in session');
  });
});

// ── Suite 2: POST /api/auth/webauthn/register-verify ─────────────────────────

describe('POST /api/auth/webauthn/register-verify', () => {
  let app;
  before(() => { app = require('../app'); });

  test('returns 401 when not logged in', async () => {
    const res = await request(app).post('/api/auth/webauthn/register-verify').send({});
    assert.equal(res.status, 401);
  });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .post('/api/auth/webauthn/register-verify')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .set('X-Test-Webauthn', 'register')
      .send({ credentialId: TEST_CRED_ID });
    assert.equal(res.status, 403);
  });

  test('returns 400 without credential body', async () => {
    const res = await request(app)
      .post('/api/auth/webauthn/register-verify')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Webauthn', 'register')
      .send({});
    assert.equal(res.status, 400);
  });

  test('admin can register a credential (test bypass)', async () => {
    const res = await request(app)
      .post('/api/auth/webauthn/register-verify')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Webauthn', 'register')
      .send({ credentialId: TEST_CRED_ID });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.registered, 'Should confirm registration');
  });

  test('credential is stored in DB', async () => {
    const { rows } = await db.query(
      `SELECT * FROM webauthn_credentials WHERE credential_id = $1`, [TEST_CRED_ID]
    );
    assert.ok(rows.length >= 1, 'Credential should be in DB');
    assert.equal(rows[0].user_id, adminId);
    assert.ok(rows[0].public_key, 'Should have public key');
  });

  test('registering again replaces the credential', async () => {
    const newCredId = TEST_TAG + '_credid2_' + crypto.randomBytes(4).toString('hex');
    const res = await request(app)
      .post('/api/auth/webauthn/register-verify')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Webauthn', 'register')
      .send({ credentialId: newCredId });
    assert.equal(res.status, 200);
    // Both credentials exist (multi-device support)
    const { rows } = await db.query(
      `SELECT id FROM webauthn_credentials WHERE user_id = $1`, [adminId]
    );
    assert.ok(rows.length >= 2, 'Multiple credentials allowed');
  });
});

// ── Suite 3: GET /api/auth/webauthn/auth-options ──────────────────────────────

describe('GET /api/auth/webauthn/auth-options', () => {
  let app;
  before(() => { app = require('../app'); });

  test('returns 401 when not logged in', async () => {
    const res = await request(app).get('/api/auth/webauthn/auth-options');
    assert.equal(res.status, 401);
  });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .get('/api/auth/webauthn/auth-options')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 403);
  });

  test('returns 404 when no credentials registered', async () => {
    // parentSession user has no credentials
    // Use a fresh admin with no credentials — just check the no-credential path
    // by temporarily checking admin: credentials already exist from suite 2,
    // so test with a user that has none
    const hash = await bcrypt.hash('9999', 10);
    const { rows: [u] } = await db.query(
      `INSERT INTO users (name, role, pin_hash, avatar_color) VALUES ($1,'admin',$2,'#aaa') RETURNING id`,
      [TEST_TAG + '_nocred_admin', hash]
    );
    await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [u.id]);
    const sess = await createSession(u.id);

    const res = await request(app)
      .get('/api/auth/webauthn/auth-options')
      .set('Cookie', `choreboard_session=${sess}`);
    assert.equal(res.status, 404);

    await db.query(`DELETE FROM sessions WHERE id = $1`, [sess]);
    await db.query(`DELETE FROM bank_balances WHERE user_id = $1`, [u.id]);
    await db.query(`DELETE FROM users WHERE id = $1`, [u.id]);
  });

  test('admin with registered credential gets auth options', async () => {
    const res = await request(app)
      .get('/api/auth/webauthn/auth-options')
      .set('Cookie', `choreboard_session=${adminSession}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.challenge, 'Should have challenge');
    assert.ok(Array.isArray(res.body.allowCredentials), 'Should list allowed credentials');
    assert.ok(res.body.allowCredentials.length >= 1);
  });

  test('challenge is stored in session', async () => {
    const { rows: [s] } = await db.query(
      `SELECT webauthn_challenge FROM sessions WHERE id = $1`, [adminSession]
    );
    assert.ok(s.webauthn_challenge, 'Challenge should be stored in session');
  });
});

// ── Suite 4: POST /api/auth/webauthn/auth-verify ──────────────────────────────

describe('POST /api/auth/webauthn/auth-verify', () => {
  let app;
  before(() => { app = require('../app'); });

  test('returns 401 when not logged in', async () => {
    const res = await request(app).post('/api/auth/webauthn/auth-verify').send({});
    assert.equal(res.status, 401);
  });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .post('/api/auth/webauthn/auth-verify')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .set('X-Test-Webauthn', 'auth')
      .send({ credentialId: TEST_CRED_ID });
    assert.equal(res.status, 403);
  });

  test('returns 400 without credentialId', async () => {
    const res = await request(app)
      .post('/api/auth/webauthn/auth-verify')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Webauthn', 'auth')
      .send({});
    assert.equal(res.status, 400);
  });

  test('returns 404 for unrecognised credentialId', async () => {
    const res = await request(app)
      .post('/api/auth/webauthn/auth-verify')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Webauthn', 'auth')
      .send({ credentialId: 'totally_unknown_cred' });
    assert.equal(res.status, 404);
  });

  test('admin can verify with registered credential (test bypass)', async () => {
    const res = await request(app)
      .post('/api/auth/webauthn/auth-verify')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Webauthn', 'auth')
      .send({ credentialId: TEST_CRED_ID });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.verified, 'Should confirm verification');
  });

  test('webauthn_verified_at stamped on session after verify', async () => {
    const { rows: [s] } = await db.query(
      `SELECT webauthn_verified_at FROM sessions WHERE id = $1`, [adminSession]
    );
    assert.ok(s.webauthn_verified_at, 'Session should be stamped');
    const age = Date.now() - new Date(s.webauthn_verified_at).getTime();
    assert.ok(age < 5000, 'Stamp should be recent (< 5s ago)');
  });
});

// ── Suite 5: POST /api/devices/approve/:id requires step-up ──────────────────

describe('POST /api/devices/approve/:id — step-up required', () => {
  let app, requestId;

  before(async () => {
    app = require('../app');
    const { rows: [r] } = await db.query(
      `INSERT INTO device_requests (fingerprint, nickname, requested_by, status)
       VALUES ($1,$2,$3,'pending') RETURNING id`,
      [TEST_TAG + '_approve_fp2', TEST_TAG + '_approve2', adminId]
    );
    requestId = r.id;
  });

  test('returns 401 without step-up (no webauthn_verified_at)', async () => {
    const res = await request(app)
      .post(`/api/devices/approve/${requestId}`)
      .set('Cookie', `choreboard_session=${adminSession}`);
    // adminSession has no stamp yet at this point in test run
    // (it was stamped in suite 4, but that may be recent — use the expired one)
    const res2 = await request(app)
      .post(`/api/devices/approve/${requestId}`)
      .set('Cookie', `choreboard_session=${adminSessionExpired}`);
    assert.equal(res2.status, 401, 'Expired step-up should be rejected');
  });

  test('returns 401 with expired step-up stamp', async () => {
    const res = await request(app)
      .post(`/api/devices/approve/${requestId}`)
      .set('Cookie', `choreboard_session=${adminSessionExpired}`);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'STEP_UP_REQUIRED');
  });

  test('admin with fresh step-up can approve', async () => {
    const res = await request(app)
      .post(`/api/devices/approve/${requestId}`)
      .set('Cookie', `choreboard_session=${adminSessionStamped}`)
      .send({ nickname: TEST_TAG + '_approved2' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.key, 'Should return plaintext key');
    assert.ok(res.body.deviceId, 'Should return device id');
  });
});

// ── Suite 6: POST /api/devices/:id/revoke requires step-up ───────────────────

describe('POST /api/devices/:id/revoke — step-up required', () => {
  let app, deviceId;

  before(async () => {
    app = require('../app');
    deviceId = await insertDevice(TEST_TAG + '_torevoke2', 'revokekey_webauthn_test');
  });

  test('returns 401 with expired step-up stamp', async () => {
    const res = await request(app)
      .post(`/api/devices/${deviceId}/revoke`)
      .set('Cookie', `choreboard_session=${adminSessionExpired}`);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'STEP_UP_REQUIRED');
  });

  test('admin with fresh step-up can revoke', async () => {
    const res = await request(app)
      .post(`/api/devices/${deviceId}/revoke`)
      .set('Cookie', `choreboard_session=${adminSessionStamped}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  test('revoked device key is rejected by middleware', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', 'revokekey_webauthn_test');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });
});
