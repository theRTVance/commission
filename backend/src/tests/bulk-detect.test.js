/**
 * Tests: Bulk Chore Detection feature
 *
 * Covers:
 *  1. claudeVision.detectChoresInImage() — unit tests with mocked Anthropic API
 *  2. POST /api/chores/bulk-detect — integration tests via HTTP
 *  3. Graceful degradation — no API key configured
 *  4. Input validation and security
 *
 * Runs against the real DB — all test records cleaned up in after().
 */

const { test, describe, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt  = require('bcrypt');
const path    = require('path');
const fs      = require('fs');
const db      = require('../db');
const config  = require('../config');

// ── Test state ────────────────────────────────────────────────────────────────

let parentId, childId, parentSession, childSession;
const TEST_TAG = '__TEST_BULK__';

// A 1x1 red PNG — valid image buffer for tests
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64'
);

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createSession(userId) {
  const id = require('crypto').randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 86400000);
  await db.query('INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)', [id, userId, expires]);
  return id;
}

// ── Setup / Teardown ──────────────────────────────────────────────────────────

before(async () => {
  const hash = await bcrypt.hash('9999', 10);

  const { rows: [p] } = await db.query(
    `INSERT INTO users (name, role, pin_hash, avatar_color)
     VALUES ($1,'parent',$2,'#111111') RETURNING id`,
    [TEST_TAG + '_parent', hash]
  );
  parentId = p.id;

  const { rows: [c] } = await db.query(
    `INSERT INTO users (name, role, pin_hash, avatar_color)
     VALUES ($1,'child',$2,'#222222') RETURNING id`,
    [TEST_TAG + '_child', hash]
  );
  childId = c.id;

  await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [parentId]);
  await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [childId]);

  parentSession = await createSession(parentId);
  childSession  = await createSession(childId);
});

after(async () => {
  config.setFakeNow(null);

  // Clean up test data — catch all chores created by test users OR matching test tag
  const choreFilter = `(task_name LIKE '${TEST_TAG}%' OR created_by_user_id IN (${parentId},${childId}))`;
  await db.query(`DELETE FROM chore_images   WHERE chore_id IN (SELECT id FROM chores WHERE ${choreFilter})`);
  await db.query(`DELETE FROM chore_notes    WHERE chore_id IN (SELECT id FROM chores WHERE ${choreFilter})`);
  await db.query(`DELETE FROM chore_reminders WHERE chore_id IN (SELECT id FROM chores WHERE ${choreFilter})`);
  await db.query(`DELETE FROM audit_log      WHERE chore_id IN (SELECT id FROM chores WHERE ${choreFilter})`);
  await db.query(`DELETE FROM chores         WHERE ${choreFilter}`);
  await db.query(`DELETE FROM sessions       WHERE user_id IN ($1,$2)`, [parentId, childId]);
  await db.query(`DELETE FROM bank_balances  WHERE user_id IN ($1,$2)`, [parentId, childId]);
  await db.query(`DELETE FROM users          WHERE id IN ($1,$2)`, [parentId, childId]);

  await db.pool.end();
  // Force exit — node test runner hangs waiting for event loop to drain
  setTimeout(() => process.exit(0), 500);
});

// ── Suite 1: claudeVision utility — unit tests ──────────────────────────────

describe('claudeVision.detectChoresInImage()', () => {

  test('parses valid JSON array from Claude response', async (t) => {
    // Mock the Anthropic SDK at the module level
    const mockResponse = {
      content: [{
        type: 'text',
        text: JSON.stringify([
          { task_name: 'Pick up toys', notes: 'Toys scattered on floor', box: { left: 100, top: 200, right: 400, bottom: 500 } },
          { task_name: 'Make bed', notes: 'Bed is unmade', box: { left: 500, top: 100, right: 900, bottom: 600 } },
        ])
      }],
      usage: { input_tokens: 100, output_tokens: 50 }
    };

    // We need to test the parsing logic — mock the client
    const claudeVision = require('../utils/claudeVision');
    const original = claudeVision._client;
    claudeVision._client = {
      messages: { create: async () => mockResponse }
    };

    try {
      const results = await claudeVision.detectChoresInImage(TINY_PNG, 'image/png');
      assert.ok(Array.isArray(results), 'Should return an array');
      assert.equal(results.length, 2, 'Should detect 2 items');
      assert.equal(results[0].task_name, 'Pick up toys');
      // box is 0-1000 named fields -> [x, y, w, h] fractions (2026-11-15 engine)
      const want = [0.1, 0.2, 0.3, 0.3];
      results[0].bbox.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-9, `bbox[${i}] ${v} != ${want[i]}`));
      assert.equal(results[1].task_name, 'Make bed');
    } finally {
      claudeVision._client = original;
    }
  });

  test('handles markdown-wrapped JSON response', async (t) => {
    const mockResponse = {
      content: [{
        type: 'text',
        text: '```json\n[{"task_name":"Wash dishes","notes":"Sink full","box":{"left":200,"top":300,"right":600,"bottom":700}}]\n```'
      }],
      usage: { input_tokens: 100, output_tokens: 50 }
    };

    const claudeVision = require('../utils/claudeVision');
    const original = claudeVision._client;
    claudeVision._client = {
      messages: { create: async () => mockResponse }
    };

    try {
      const results = await claudeVision.detectChoresInImage(TINY_PNG, 'image/png');
      assert.equal(results.length, 1);
      assert.equal(results[0].task_name, 'Wash dishes');
    } finally {
      claudeVision._client = original;
    }
  });

  test('returns empty array when no tasks found', async (t) => {
    const mockResponse = {
      content: [{ type: 'text', text: '[]' }],
      usage: { input_tokens: 100, output_tokens: 10 }
    };

    const claudeVision = require('../utils/claudeVision');
    const original = claudeVision._client;
    claudeVision._client = {
      messages: { create: async () => mockResponse }
    };

    try {
      const results = await claudeVision.detectChoresInImage(TINY_PNG, 'image/png');
      assert.ok(Array.isArray(results));
      assert.equal(results.length, 0);
    } finally {
      claudeVision._client = original;
    }
  });

  test('throws on invalid JSON from Claude', async (t) => {
    const mockResponse = {
      content: [{ type: 'text', text: 'Sorry, I cannot process this image.' }],
      usage: { input_tokens: 100, output_tokens: 20 }
    };

    const claudeVision = require('../utils/claudeVision');
    const original = claudeVision._client;
    claudeVision._client = {
      messages: { create: async () => mockResponse }
    };

    try {
      await assert.rejects(
        () => claudeVision.detectChoresInImage(TINY_PNG, 'image/png'),
        (err) => {
          assert.ok(err.message.includes('parse') || err.message.includes('JSON') || err instanceof SyntaxError,
            'Should throw a parse/JSON error');
          return true;
        }
      );
    } finally {
      claudeVision._client = original;
    }
  });

  test('isConfigured() returns false when no API key', (t) => {
    const claudeVision = require('../utils/claudeVision');
    const origKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;

    try {
      // Re-require to pick up env change — but module is cached.
      // Test the exported function directly instead.
      assert.equal(typeof claudeVision.isConfigured, 'function');
      // Save and clear internal key
      const origClient = claudeVision._client;
      claudeVision._client = null;
      assert.equal(claudeVision.isConfigured(), false);
      claudeVision._client = origClient;
    } finally {
      if (origKey) process.env.ANTHROPIC_API_KEY = origKey;
    }
  });
});

// ── Suite 2: POST /api/chores/bulk-detect — integration ─────────────────────

describe('POST /api/chores/bulk-detect', () => {

  // We need to mock claudeVision for integration tests to avoid real API calls
  let app;
  let mockDetect;

  before(() => {
    // Set up mock before loading app
    const claudeVision = require('../utils/claudeVision');
    mockDetect = [
      { task_name: TEST_TAG + '_dishes', notes: 'Dirty dishes in sink', bbox: [0.1, 0.2, 0.3, 0.3] },
      { task_name: TEST_TAG + '_toys', notes: 'Toys on the floor', bbox: [0.5, 0.5, 0.3, 0.3] },
    ];
    // Replace the detect function
    claudeVision._originalDetect = claudeVision.detectChoresInImage;
    claudeVision.detectChoresInImage = async () => mockDetect;
    // Force isConfigured to return true
    claudeVision._originalIsConfigured = claudeVision.isConfigured;
    claudeVision.isConfigured = () => true;

    // Now load app (it will use the mocked module)
    app = require('../app');
  });

  after(() => {
    // Restore originals
    const claudeVision = require('../utils/claudeVision');
    if (claudeVision._originalDetect) {
      claudeVision.detectChoresInImage = claudeVision._originalDetect;
      delete claudeVision._originalDetect;
    }
    if (claudeVision._originalIsConfigured) {
      claudeVision.isConfigured = claudeVision._originalIsConfigured;
      delete claudeVision._originalIsConfigured;
    }
  });

  test('creates multiple chores from one image', async () => {
    const res = await request(app)
      .post('/api/chores/bulk-detect')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .field('assigned_user_id', String(childId))
      .field('base_units', '1')
      .field('rate_per_unit', '5')
      .field('is_paid_chore', 'true')
      .field('pay_immediately', 'false')
      .attach('images', TINY_PNG, 'test-room.png');

    assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.ok(Array.isArray(res.body), 'Response should be an array');
    assert.equal(res.body.length, 2, 'Should create 2 chores from mock detection');

    // Verify chore properties
    assert.equal(res.body[0].task_name, TEST_TAG + '_dishes');
    assert.equal(res.body[1].task_name, TEST_TAG + '_toys');
    assert.equal(res.body[0].assigned_user_id, childId);
    assert.equal(res.body[0].is_paid_chore, true);
    assert.ok(res.body[0].id, 'Should have a chore ID');
    assert.ok(res.body[0].bbox, 'Should include bbox');
    assert.ok(res.body[0].image_path, 'Should include image_path');

    // Verify in DB
    const { rows } = await db.query(
      `SELECT * FROM chores WHERE task_name LIKE $1 ORDER BY task_name`,
      [TEST_TAG + '_%']
    );
    assert.ok(rows.length >= 2, 'Chores should exist in DB');
  });

  test('sets chore status to assigned', async () => {
    const { rows } = await db.query(
      `SELECT status FROM chores WHERE task_name = $1`,
      [TEST_TAG + '_dishes']
    );
    assert.ok(rows.length > 0);
    assert.equal(rows[0].status, 'assigned');
  });

  test('saves reference image for each chore', async () => {
    const { rows: chores } = await db.query(
      `SELECT id FROM chores WHERE task_name = $1`,
      [TEST_TAG + '_dishes']
    );
    assert.ok(chores.length > 0);

    const { rows: images } = await db.query(
      `SELECT * FROM chore_images WHERE chore_id = $1 AND image_type = 'reference'`,
      [chores[0].id]
    );
    assert.ok(images.length >= 1, 'Each bulk chore should have a reference image');
  });

  test('returns 401 for unauthenticated request', async () => {
    const res = await request(app)
      .post('/api/chores/bulk-detect')
      .attach('images', TINY_PNG, 'test.png');

    assert.equal(res.status, 401);
  });

  test('returns 403 for child users', async () => {
    const res = await request(app)
      .post('/api/chores/bulk-detect')
      .set('Cookie', `choreboard_session=${childSession}`)
      .field('assigned_user_id', String(childId))
      .attach('images', TINY_PNG, 'test.png');

    assert.equal(res.status, 403);
  });

  test('returns 400 when no images attached', async () => {
    const res = await request(app)
      .post('/api/chores/bulk-detect')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .field('assigned_user_id', String(childId));

    assert.equal(res.status, 400);
    assert.ok(res.body.error.includes('image'), `Expected image error, got: ${res.body.error}`);
  });

  test('returns 400 when assigned_user_id missing', async () => {
    const res = await request(app)
      .post('/api/chores/bulk-detect')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .attach('images', TINY_PNG, 'test.png');

    assert.equal(res.status, 400);
    assert.ok(res.body.error.includes('assigned_user_id') || res.body.error.includes('assign'),
      `Expected assignment error, got: ${res.body.error}`);
  });

  test('handles detection returning empty array', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origMock = claudeVision.detectChoresInImage;
    claudeVision.detectChoresInImage = async () => [];

    try {
      const res = await request(app)
        .post('/api/chores/bulk-detect')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .field('assigned_user_id', String(childId))
        .attach('images', TINY_PNG, 'test-empty.png');

      assert.equal(res.status, 200);
      assert.ok(Array.isArray(res.body));
      assert.equal(res.body.length, 0, 'Should return empty array when nothing detected');
    } finally {
      claudeVision.detectChoresInImage = origMock;
    }
  });

  test('enforces max 21 images', async () => {
    const req = request(app)
      .post('/api/chores/bulk-detect')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .field('assigned_user_id', String(childId));

    // Attach 22 images
    for (let i = 0; i < 22; i++) {
      req.attach('images', TINY_PNG, `test-${i}.png`);
    }

    const res = await req;
    // multer limit is 21, should reject
    assert.ok(res.status === 400 || res.status === 413 || res.status === 500,
      `Expected rejection for too many images, got ${res.status}`);
  });

  test('parent chore forces $0 pay', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origMock = claudeVision.detectChoresInImage;
    claudeVision.detectChoresInImage = async () => [
      { task_name: TEST_TAG + '_parent_task', notes: 'Parent task', bbox: [0.1, 0.1, 0.3, 0.3] }
    ];

    try {
      const res = await request(app)
        .post('/api/chores/bulk-detect')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .field('assigned_user_id', String(parentId))  // assign to parent
        .field('base_units', '1')
        .field('rate_per_unit', '10')
        .field('is_paid_chore', 'true')
        .attach('images', TINY_PNG, 'test-parent.png');

      assert.equal(res.status, 200);
      if (res.body.length > 0) {
        const { rows: [chore] } = await db.query(
          'SELECT * FROM chores WHERE id=$1', [res.body[0].id]
        );
        assert.equal(parseFloat(chore.base_units), 0, 'Parent chore should have 0 base_units');
        assert.equal(parseFloat(chore.rate_per_unit), 0, 'Parent chore should have 0 rate_per_unit');
        assert.equal(chore.is_paid_chore, false, 'Parent chore should not be paid');
      }
    } finally {
      claudeVision.detectChoresInImage = origMock;
    }
  });
});

// ── Suite 3: Graceful degradation — no API key ──────────────────────────────

describe('bulk-detect without API key', () => {

  test('returns 503 when API key not configured', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origIsConfigured = claudeVision.isConfigured;
    claudeVision.isConfigured = () => false;

    const app = require('../app');

    try {
      const res = await request(app)
        .post('/api/chores/bulk-detect')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .field('assigned_user_id', String(childId))
        .attach('images', TINY_PNG, 'test.png');

      assert.equal(res.status, 503);
      assert.ok(res.body.error.includes('not_configured') || res.body.error.includes('configured'),
        `Expected configuration error, got: ${res.body.error}`);
    } finally {
      claudeVision.isConfigured = origIsConfigured;
    }
  });

  test('GET /api/chores/bulk-detect/status returns configured state', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origIsConfigured = claudeVision.isConfigured;

    const app = require('../app');

    // Test when configured
    claudeVision.isConfigured = () => true;
    let res = await request(app)
      .get('/api/chores/bulk-detect/status')
      .set('Cookie', `choreboard_session=${parentSession}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.configured, true);

    // Test when not configured
    claudeVision.isConfigured = () => false;
    res = await request(app)
      .get('/api/chores/bulk-detect/status')
      .set('Cookie', `choreboard_session=${parentSession}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.configured, false);

    claudeVision.isConfigured = origIsConfigured;
  });
});

// ── Suite 4: Input validation and security ──────────────────────────────────

describe('bulk-detect security', () => {

  test('task_name from Claude is sanitized (no script injection)', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origMock = claudeVision.detectChoresInImage;
    claudeVision.detectChoresInImage = async () => [
      { task_name: '<script>alert("xss")</script>', notes: 'test', bbox: [0.1, 0.1, 0.3, 0.3] }
    ];

    const app = require('../app');

    try {
      const res = await request(app)
        .post('/api/chores/bulk-detect')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .field('assigned_user_id', String(childId))
        .attach('images', TINY_PNG, 'test-xss.png');

      assert.equal(res.status, 200);
      if (res.body.length > 0) {
        assert.ok(!res.body[0].task_name.includes('<script>'),
          'Task name should be sanitized');
      }
    } finally {
      claudeVision.detectChoresInImage = origMock;
    }
  });

  test('task_name is truncated to reasonable length', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origMock = claudeVision.detectChoresInImage;
    claudeVision.detectChoresInImage = async () => [
      { task_name: 'A'.repeat(500), notes: 'test', bbox: [0.1, 0.1, 0.3, 0.3] }
    ];

    const app = require('../app');

    try {
      const res = await request(app)
        .post('/api/chores/bulk-detect')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .field('assigned_user_id', String(childId))
        .attach('images', TINY_PNG, 'test-long.png');

      assert.equal(res.status, 200);
      if (res.body.length > 0) {
        assert.ok(res.body[0].task_name.length <= 100,
          `Task name should be truncated, got ${res.body[0].task_name.length} chars`);
      }
    } finally {
      claudeVision.detectChoresInImage = origMock;
    }
  });

  test('notes field is truncated to reasonable length', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origMock = claudeVision.detectChoresInImage;
    claudeVision.detectChoresInImage = async () => [
      { task_name: TEST_TAG + '_long_note', notes: 'B'.repeat(1000), bbox: [0.1, 0.1, 0.3, 0.3] }
    ];

    const app = require('../app');

    try {
      const res = await request(app)
        .post('/api/chores/bulk-detect')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .field('assigned_user_id', String(childId))
        .attach('images', TINY_PNG, 'test-longnote.png');

      assert.equal(res.status, 200);
      if (res.body.length > 0) {
        // Check in DB that notes were truncated
        const { rows: [chore] } = await db.query(
          'SELECT id FROM chores WHERE task_name=$1', [TEST_TAG + '_long_note']
        );
        if (chore) {
          const { rows: notes } = await db.query(
            'SELECT note_text FROM chore_notes WHERE chore_id=$1', [chore.id]
          );
          if (notes.length > 0) {
            assert.ok(notes[0].note_text.length <= 500,
              `Notes should be truncated, got ${notes[0].note_text.length} chars`);
          }
        }
      }
    } finally {
      claudeVision.detectChoresInImage = origMock;
    }
  });

  test('bbox values are validated (0.0–1.0 range)', async () => {
    const claudeVision = require('../utils/claudeVision');
    const origMock = claudeVision.detectChoresInImage;
    claudeVision.detectChoresInImage = async () => [
      { task_name: TEST_TAG + '_bad_bbox', notes: 'test', bbox: [-0.5, 2.0, 1.5, -0.1] }
    ];

    const app = require('../app');

    try {
      const res = await request(app)
        .post('/api/chores/bulk-detect')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .field('assigned_user_id', String(childId))
        .attach('images', TINY_PNG, 'test-bbox.png');

      assert.equal(res.status, 200);
      if (res.body.length > 0) {
        const bbox = res.body[0].bbox;
        for (const val of bbox) {
          assert.ok(val >= 0.0 && val <= 1.0,
            `bbox values should be clamped to 0.0–1.0, got ${val}`);
        }
      }
    } finally {
      claudeVision.detectChoresInImage = origMock;
    }
  });
});
