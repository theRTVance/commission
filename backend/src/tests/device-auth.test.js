/**
 * Tests: Device Auth — Phase 1
 *
 * Covers:
 *  1. isLanIp() — pure unit tests, no DB
 *  2. deviceAuth middleware — via HTTP with real DB sessions
 *  3. POST /api/devices/request — submit a device access request
 *  4. GET  /api/devices/requests — admin lists pending requests
 *  5. POST /api/devices/approve/:id — generates key, returns it once
 *  6. POST /api/devices/:id/revoke — revokes device, middleware rejects it
 *  7. POST /api/devices/refresh — LAN only, updates expiry + returns new key
 *
 * Runs against the real DB. All test records cleaned up in after().
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt  = require('bcrypt');
const crypto  = require('crypto');
const db      = require('../db');

// ── Test state ────────────────────────────────────────────────────────────────

let adminId, parentId, childId;
let adminSession, parentSession, childSession;
const TEST_TAG = '__TEST_DEVAUTH__';

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createSession(userId) {
  const id = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 86400000);
  await db.query('INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)', [id, userId, expires]);
  return id;
}

async function insertDevice({ fingerprint, keyPlaintext, expiresAt, revoked = false, externalAccess = true }) {
  const keyHash = await bcrypt.hash(keyPlaintext, 10);
  const { rows: [d] } = await db.query(
    `INSERT INTO devices (fingerprint, nickname, key_hash, expires_at, revoked, external_access)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [fingerprint, TEST_TAG + '_device', keyHash, expiresAt, revoked, externalAccess]
  );
  return d.id;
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

  // bank_balances required by some middleware
  for (const uid of [adminId, parentId, childId]) {
    await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [uid]);
  }

  adminSession  = await createSession(adminId);
  parentSession = await createSession(parentId);
  childSession  = await createSession(childId);

  // Stamp adminSession with a fresh step-up so approve/revoke tests pass
  await db.query(
    `UPDATE sessions SET webauthn_verified_at = NOW() WHERE id = $1`, [adminSession]
  );
});

after(async () => {
  // Clean device-related test data
  await db.query(`DELETE FROM device_users    WHERE device_id IN (SELECT id FROM devices WHERE nickname LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM devices         WHERE nickname LIKE $1`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM device_requests WHERE nickname LIKE $1 OR fingerprint LIKE $1`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM sessions        WHERE user_id IN ($1,$2,$3)`, [adminId, parentId, childId]);
  await db.query(`DELETE FROM bank_balances   WHERE user_id IN ($1,$2,$3)`, [adminId, parentId, childId]);
  await db.query(`DELETE FROM users           WHERE id IN ($1,$2,$3)`, [adminId, parentId, childId]);

  await db.pool.end();
  setTimeout(() => process.exit(0), 500);
});

// ── Suite 1: isLanIp() — pure unit tests ─────────────────────────────────────

describe('isLanIp()', () => {
  let isLanIp;

  before(() => {
    // Load after middleware file exists
    ({ isLanIp } = require('../middleware/deviceAuth'));
  });

  // LAN — should return true
  const lanIps = [
    '127.0.0.1',
    '127.0.0.2',
    '::1',
    '192.168.0.1',
    '192.168.1.50',
    '192.168.255.255',
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    'fe80::1',
    'fc00::1',
    'fd00::1',
  ];

  for (const ip of lanIps) {
    test(`isLanIp("${ip}") === true`, () => {
      assert.equal(isLanIp(ip), true, `Expected ${ip} to be LAN`);
    });
  }

  // External — should return false
  const externalIps = [
    '8.8.8.8',
    '1.1.1.1',
    '203.0.113.1',
    '185.220.101.1',
    '100.64.0.1',       // old Tailscale range — external now
    '172.15.255.255',   // just below 172.16
    '172.32.0.0',       // just above 172.31
    '192.169.0.1',      // just above 192.168
    '11.0.0.1',
  ];

  for (const ip of externalIps) {
    test(`isLanIp("${ip}") === false`, () => {
      assert.equal(isLanIp(ip), false, `Expected ${ip} to be external`);
    });
  }
});

// ── Suite 2: deviceAuth middleware (via HTTP) ─────────────────────────────────

describe('deviceAuth middleware', () => {
  let app;

  before(() => {
    app = require('../app');
  });

  test('LAN request with no device key passes through (gets 401 from auth, not device middleware)', async () => {
    // localhost = LAN → deviceAuth skips, requireAuth fires → 401 (no session)
    const res = await request(app)
      .get('/api/auth/me');
    assert.equal(res.status, 401);
    assert.ok(!res.body.code || res.body.code !== 'DEVICE_REQUIRED',
      'Should not be a device-required rejection');
  });

  test('LAN request with valid session works normally', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `choreboard_session=${adminSession}`);
    assert.equal(res.status, 200);
  });

  test('external request with no device key returns 401 with DEVICE_REQUIRED code', async () => {
    // Simulate external by setting X-Test-Ip header (middleware checks this in test mode)
    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });

  test('external request with invalid device key returns 401', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', 'totallywrongkey');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });

  test('external request with expired device key returns 401', async () => {
    const key = 'expiredkey_' + crypto.randomBytes(8).toString('hex');
    await insertDevice({
      fingerprint: TEST_TAG + '_expired',
      keyPlaintext: key,
      expiresAt: new Date(Date.now() - 1000), // already expired
      externalAccess: true,
    });

    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', key);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });

  test('external request with revoked device key returns 401', async () => {
    const key = 'revokedkey_' + crypto.randomBytes(8).toString('hex');
    await insertDevice({
      fingerprint: TEST_TAG + '_revoked',
      keyPlaintext: key,
      expiresAt: new Date(Date.now() + 86400000 * 30),
      revoked: true,
      externalAccess: true,
    });

    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', key);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });

  test('external request with external_access=false key returns 401', async () => {
    const key = 'noaccesskey_' + crypto.randomBytes(8).toString('hex');
    await insertDevice({
      fingerprint: TEST_TAG + '_noaccess',
      keyPlaintext: key,
      expiresAt: new Date(Date.now() + 86400000 * 30),
      externalAccess: false,
    });

    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', key);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });

  test('external request with valid device key passes middleware (gets 401 from auth, not device)', async () => {
    const key = 'validkey_' + crypto.randomBytes(8).toString('hex');
    await insertDevice({
      fingerprint: TEST_TAG + '_valid',
      keyPlaintext: key,
      expiresAt: new Date(Date.now() + 86400000 * 30),
      externalAccess: true,
    });

    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', key);
    // Middleware passes, but no session → requireAuth fires → 401 without DEVICE_REQUIRED
    assert.equal(res.status, 401);
    assert.ok(!res.body.code || res.body.code !== 'DEVICE_REQUIRED',
      'Should reach auth middleware, not device middleware');
  });

  test('valid device key + valid session from external IP succeeds', async () => {
    const key = 'fullvalid_' + crypto.randomBytes(8).toString('hex');
    const devId = await insertDevice({
      fingerprint: TEST_TAG + '_fullvalid',
      keyPlaintext: key,
      expiresAt: new Date(Date.now() + 86400000 * 30),
      externalAccess: true,
    });
    // Link session user to device
    await db.query('INSERT INTO device_users (device_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [devId, adminId]);

    const res = await request(app)
      .get('/api/auth/me')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', key);
    assert.equal(res.status, 200);
    assert.equal(res.body.id, adminId);
  });
});

// ── Suite 3: POST /api/devices/request ───────────────────────────────────────

describe('POST /api/devices/request', () => {
  let app;
  before(() => { app = require('../app'); });

  test('returns 401 when not logged in', async () => {
    const res = await request(app)
      .post('/api/devices/request')
      .send({ fingerprint: TEST_TAG + '_fp1', nickname: TEST_TAG + '_phone' });
    assert.equal(res.status, 401);
  });

  test('logged-in user can submit a device request', async () => {
    const res = await request(app)
      .post('/api/devices/request')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({ fingerprint: TEST_TAG + '_fp2', nickname: TEST_TAG + '_parent_phone' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.id, 'Should return request id');
  });

  test('request is stored in device_requests table', async () => {
    const { rows } = await db.query(
      `SELECT * FROM device_requests WHERE nickname = $1`,
      [TEST_TAG + '_parent_phone']
    );
    assert.ok(rows.length >= 1, 'Request should be in DB');
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].requested_by, parentId);
  });

  test('returns 400 when fingerprint missing', async () => {
    const res = await request(app)
      .post('/api/devices/request')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({ nickname: TEST_TAG + '_no_fp' });
    assert.equal(res.status, 400);
  });
});

// ── Suite 4: GET /api/devices/requests ───────────────────────────────────────

describe('GET /api/devices/requests', () => {
  let app;
  before(() => { app = require('../app'); });

  test('returns 401 when not logged in', async () => {
    const res = await request(app).get('/api/devices/requests');
    assert.equal(res.status, 401);
  });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .get('/api/devices/requests')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 403);
  });

  test('admin can list pending requests', async () => {
    const res = await request(app)
      .get('/api/devices/requests')
      .set('Cookie', `choreboard_session=${adminSession}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body));
  });
});

// ── Suite 5: POST /api/devices/approve/:id ───────────────────────────────────

describe('POST /api/devices/approve/:id', () => {
  let app, requestId;
  before(async () => {
    app = require('../app');
    // Create a pending request to approve
    const { rows: [r] } = await db.query(
      `INSERT INTO device_requests (fingerprint, nickname, requested_by, status)
       VALUES ($1,$2,$3,'pending') RETURNING id`,
      [TEST_TAG + '_approve_fp', TEST_TAG + '_approve_device', childId]
    );
    requestId = r.id;
  });

  test('returns 401 when not logged in', async () => {
    const res = await request(app).post(`/api/devices/approve/${requestId}`);
    assert.equal(res.status, 401);
  });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .post(`/api/devices/approve/${requestId}`)
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 403);
  });

  test('admin can approve a request and receives a plaintext key', async () => {
    const res = await request(app)
      .post(`/api/devices/approve/${requestId}`)
      .set('Cookie', `choreboard_session=${adminSession}`)
      .send({ nickname: TEST_TAG + '_approved_device' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.key, 'Should return plaintext key');
    assert.ok(res.body.key.length >= 32, 'Key should be at least 32 chars');
    assert.ok(res.body.deviceId, 'Should return device id');
  });

  test('device is created in DB with key_hash', async () => {
    const { rows } = await db.query(
      `SELECT * FROM devices WHERE nickname = $1`,
      [TEST_TAG + '_approved_device']
    );
    assert.ok(rows.length >= 1, 'Device should exist in DB');
    assert.ok(rows[0].key_hash, 'Should have key_hash stored');
    assert.ok(rows[0].expires_at > new Date(), 'Should have future expiry');
  });

  test('request status updated to approved', async () => {
    const { rows } = await db.query(
      `SELECT status FROM device_requests WHERE id = $1`, [requestId]
    );
    assert.equal(rows[0].status, 'approved');
  });

  test('returns 404 for non-existent request', async () => {
    const res = await request(app)
      .post('/api/devices/approve/999999')
      .set('Cookie', `choreboard_session=${adminSession}`);
    assert.equal(res.status, 404);
  });
});

// ── Suite 6: POST /api/devices/:id/revoke ────────────────────────────────────

describe('POST /api/devices/:id/revoke', () => {
  let app, deviceId, deviceKey;
  before(async () => {
    app = require('../app');
    deviceKey = 'torevoke_' + crypto.randomBytes(8).toString('hex');
    deviceId = await insertDevice({
      fingerprint: TEST_TAG + '_torevoke',
      keyPlaintext: deviceKey,
      expiresAt: new Date(Date.now() + 86400000 * 30),
      externalAccess: true,
    });
  });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .post(`/api/devices/${deviceId}/revoke`)
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 403);
  });

  test('admin can revoke a device', async () => {
    const res = await request(app)
      .post(`/api/devices/${deviceId}/revoke`)
      .set('Cookie', `choreboard_session=${adminSession}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  test('revoked device key is rejected by middleware', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', deviceKey);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });
});

// ── Suite 7: GET /api/devices ─────────────────────────────────────────────────

describe('GET /api/devices', () => {
  let app;
  before(() => { app = require('../app'); });

  test('returns 403 for non-admin', async () => {
    const res = await request(app)
      .get('/api/devices')
      .set('Cookie', `choreboard_session=${childSession}`);
    assert.equal(res.status, 403);
  });

  test('admin gets device list with user and status info', async () => {
    const res = await request(app)
      .get('/api/devices')
      .set('Cookie', `choreboard_session=${adminSession}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body));
    if (res.body.length > 0) {
      const d = res.body[0];
      assert.ok('id' in d);
      assert.ok('nickname' in d);
      assert.ok('expires_at' in d);
      assert.ok('revoked' in d);
      assert.ok('external_access' in d);
    }
  });
});

// ── Suite 8: POST /api/devices/refresh ───────────────────────────────────────

describe('POST /api/devices/refresh', () => {
  let app, deviceId, originalKey;
  before(async () => {
    app = require('../app');
    originalKey = 'torefresh_' + crypto.randomBytes(8).toString('hex');
    deviceId = await insertDevice({
      fingerprint: TEST_TAG + '_torefresh',
      keyPlaintext: originalKey,
      expiresAt: new Date(Date.now() + 86400000 * 3), // 3 days — within 7-day refresh window
      externalAccess: true,
    });
    await db.query('INSERT INTO device_users (device_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [deviceId, adminId]);
  });

  test('returns 401 when not logged in', async () => {
    const res = await request(app)
      .post('/api/devices/refresh')
      .send({ fingerprint: TEST_TAG + '_torefresh' });
    assert.equal(res.status, 401);
  });

  test('LAN request with expiring key returns new key', async () => {
    // supertest goes through loopback = LAN
    const res = await request(app)
      .post('/api/devices/refresh')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .send({ fingerprint: TEST_TAG + '_torefresh' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.key, 'Should return new plaintext key');
    assert.ok(res.body.key !== originalKey, 'New key should differ from old');
  });

  test('old key no longer works after refresh', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('X-Test-Ip', '8.8.8.8')
      .set('X-Device-Key', originalKey);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'DEVICE_REQUIRED');
  });

  test('external request cannot call refresh endpoint', async () => {
    const res = await request(app)
      .post('/api/devices/refresh')
      .set('X-Test-Ip', '8.8.8.8')
      .set('Cookie', `choreboard_session=${adminSession}`)
      .send({ fingerprint: TEST_TAG + '_torefresh' });
    assert.equal(res.status, 403, 'Refresh must be LAN-only');
  });
});
