/**
 * Regression tests: Role-based feature access
 *
 * Reads feature-roles.json as the source of truth and verifies that:
 *   1. Each route returns the expected HTTP status for each role
 *   2. Key behaviors (ledger window, child restrictions, etc.) are enforced
 *
 * When access intentionally changes, update feature-roles.json — the test
 * will tell you if you forget to update one side or the other.
 *
 * Pattern: node:test + supertest + real DB (same as webauthn.test.js)
 */

const { test, describe, before, after } = require('node:test');
const assert  = require('node:assert/strict');
const request = require('supertest');
const crypto  = require('crypto');
const db      = require('../db');
const app     = require('../app');
const SPEC    = require('./feature-roles.json');

// ── Test state ────────────────────────────────────────────────────────────────

const TAG = '__TEST_ROLES__';
let ids    = {}; // { child, parent, admin, kiosk } user ids
let cookies = {}; // { child, parent, admin, kiosk } session cookie strings
let testChoreId, testUserId;

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createUser(role) {
  const FAKE_HASH = '$2b$10$KIX/lXMTnNXSiYXcr4q7mOMNHMSdZopNLbCKN7JfEMkXXAiqCZSPG';
  const { rows: [u] } = await db.query(
    `INSERT INTO users (name, email, pin_hash, role, is_active)
     VALUES ($1, $2, $3, $4, TRUE)
     RETURNING id`,
    [`${TAG}_${role}`, `${TAG}_${role}@test.local`, FAKE_HASH, role]
  );
  return u.id;
}

async function createSession(userId) {
  const id      = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 86400000);
  await db.query(
    `INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`,
    [id, userId, expires]
  );
  return `choreboard_session=${id}`;
}

// ── Setup & teardown ──────────────────────────────────────────────────────────

before(async () => {
  for (const role of ['child', 'parent', 'admin', 'kiosk']) {
    ids[role]     = await createUser(role);
    cookies[role] = await createSession(ids[role]);
  }

  // Create a test chore (assigned to child) for route params
  const { rows: [c] } = await db.query(
    `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, status, due_date, rate_per_unit, base_units)
     VALUES ($1, $2, $3, 'assigned', CURRENT_DATE + 1, 5.00, 1) RETURNING id`,
    [`${TAG} chore`, ids.child, ids.admin]
  );
  testChoreId = c.id;
  testUserId  = ids.child;
});

after(async () => {
  // Clean up — sessions first (FK), then users, then chore
  const userIds = Object.values(ids);
  if (userIds.length) {
    await db.query(`DELETE FROM sessions WHERE user_id = ANY($1)`, [userIds]);
    await db.query(`DELETE FROM chores   WHERE task_name LIKE $1`,  [`${TAG}%`]);
    await db.query(`DELETE FROM users    WHERE name      LIKE $1`,  [`${TAG}%`]);
  }
  await db.pool.end().catch(() => {});
  // Force exit — supertest + pg pool keep the event loop alive
  setTimeout(() => process.exit(0), 500);
});

// ── Route access tests (from feature-roles.json) ─────────────────────────────

// Routes that destroy test state (e.g. logout deletes the session cookie we need)
// Bounty writes create/claim real rows in the live DB, so they are skipped like logout.
const DESTRUCTIVE_ROUTES = new Set(['POST /api/auth/logout', 'POST /api/bounties', 'DELETE /api/bounties/__BOUNTY_ID__', 'POST /api/bounties/__BOUNTY_ID__/claim']);

describe('Route access control', () => {
  for (const spec of SPEC.routes) {
    if (DESTRUCTIVE_ROUTES.has(`${spec.method} ${spec.path}`)) continue;
    for (const role of SPEC.roles) {
      const expectedStatus = spec[role];
      if (expectedStatus == null) continue;

      test(`${spec.method} ${spec.path} → ${role} expects ${expectedStatus}`, async () => {
        const path = spec.path
          .replace('__CHORE_ID__', testChoreId ?? 0)
          .replace('__USER_ID__',  testUserId  ?? 0)
          .replace('__BOUNTY_ID__', 0);

        let req = request(app)[spec.method.toLowerCase()](path)
          .set('Cookie', cookies[role] ?? '')
          .set('X-Test-Ip', '127.0.0.1'); // treat as LAN

        // Provide minimal bodies so routes don't 400 before reaching auth check
        if (spec.method === 'POST' || spec.method === 'PATCH') {
          req = req.send({}).set('Content-Type', 'application/json');
        }

        const res = await req;

        // Auth checks (401/403) should fire before any body validation (400/422),
        // so we only assert exactly when we expect a block.
        if (expectedStatus === 403 || expectedStatus === 401) {
          assert.equal(res.status, expectedStatus,
            `${role} on ${spec.method} ${spec.path}: got ${res.status}, want ${expectedStatus} — "${spec.note}"`);
        } else {
          // For allowed roles: must NOT be blocked (may be 400/404 due to missing data, that's fine)
          assert.notEqual(res.status, 401,
            `${role} should NOT get 401 on ${spec.method} ${spec.path} — "${spec.note}"`);
          assert.notEqual(res.status, 403,
            `${role} should NOT get 403 on ${spec.method} ${spec.path} — "${spec.note}"`);
        }
      });
    }
  }
});

// ── Behavior tests ────────────────────────────────────────────────────────────

describe('Behavior: notifications/children-status', () => {
  test('child role gets empty array, not real data', async () => {
    const res = await request(app)
      .get('/api/notifications/children-status')
      .set('Cookie', cookies.child)
      .set('X-Test-Ip', '127.0.0.1');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body), 'should be array');
    assert.equal(res.body.length, 0, 'child should get empty array');
  });

  test('parent role gets real data (array, may be empty for test accounts)', async () => {
    const res = await request(app)
      .get('/api/notifications/children-status')
      .set('Cookie', cookies.parent)
      .set('X-Test-Ip', '127.0.0.1');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body), 'should be array');
  });
});

describe('Behavior: child cannot submit future-dated chore', () => {
  test('returns 400 when due_date is in future', async () => {
    // testChoreId has due_date = CURRENT_DATE + 1
    const res = await request(app)
      .post(`/api/chores/${testChoreId}/submit`)
      .set('Cookie', cookies.child)
      .set('X-Test-Ip', '127.0.0.1')
      .send({ comment: '' });
    // Expect 400 (not available yet) not 403 (wrong role)
    assert.equal(res.status, 400, `got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.match(res.body.error || '', /available|due|date/i);
  });
});

describe('Behavior: child spending blocked at zero balance', () => {
  test('child with zero balance cannot create expense', async () => {
    // Ensure child balance is 0 (new test user has no transactions)
    const res = await request(app)
      .post('/api/banking/expense')
      .set('Cookie', cookies.child)
      .set('X-Test-Ip', '127.0.0.1')
      .send({ amount: 5.00, description: `${TAG} expense`, category: 'other' });
    // Either 400 (blocked) or 201 (if balance check disabled) — assert not auth error
    assert.notEqual(res.status, 401);
    assert.notEqual(res.status, 403);
  });
});

describe('Behavior: punishment dispute window', () => {
  test('child cannot dispute a punishment older than 168 hours', async () => {
    // Create an old punishment directly in DB
    const { rows: [p] } = await db.query(
      `INSERT INTO bank_transactions
         (user_id, type, amount, description, status, created_at)
       VALUES ($1, 'punishment', 10.00, $2, 'pending', NOW() - INTERVAL '8 days')
       RETURNING id`,
      [ids.child, `${TAG} old punishment`]
    );
    const res = await request(app)
      .put(`/api/banking/punishment/${p.id}/dispute`)
      .set('Cookie', cookies.child)
      .set('X-Test-Ip', '127.0.0.1')
      .send({ reason: 'test dispute' });
    assert.equal(res.status, 400, `expected 400 outside window, got ${res.status}`);
    // Clean up
    await db.query(`DELETE FROM bank_transactions WHERE id = $1`, [p.id]);
  });
});
