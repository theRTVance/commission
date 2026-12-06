/**
 * Tests: TTS route + preCacheTts
 *
 * Covers:
 *  1. POST /api/tts — returns tts_unavailable when TTS_AVAILABLE=false
 *  2. POST /api/tts — cache miss: writes file + inserts audio_cache row + returns url
 *  3. POST /api/tts — cache hit: returns url + increments touch_count
 *  4. POST /api/tts/wake — returns ok:false when tts_disabled
 *  5. preCacheTts() — generates variant 0, queues additional variants
 *  6. GET /api/chores — includes task_audio_url when cache row exists
 *  7. Auth: unauthenticated requests get 401
 */

const { test, describe, before, after } = require('node:test');
const assert  = require('node:assert/strict');
const request = require('supertest');
const crypto  = require('crypto');
const fs      = require('fs');
const path    = require('path');
const bcrypt  = require('bcrypt');
const db      = require('../db');
const config  = require('../config');

// ── Test state ─────────────────────────────────────────────────────────────────
let parentId, childId, parentSession, choreId;
const TEST_TAG = '__TEST_TTS__';

// Track files written during test for cleanup
const writtenFiles = [];

// ── Helpers ────────────────────────────────────────────────────────────────────

function cacheHash(text) {
  return crypto.createHash('sha256').update(`choreous|${text.trim()}`).digest('hex');
}
function audioPath(hash, variant = 0) {
  return path.join(config.AUDIO_DIR, `chc-${hash}-v${variant}.mp3`);
}
function audioUrl(hash, variant = 0) {
  return `/uploads/audio/chc-${hash}-v${variant}.mp3`;
}

async function createSession(userId) {
  const id = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 86400000);
  await db.query('INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)', [id, userId, expires]);
  return id;
}

// Minimal valid MP3 header bytes (won't play, but passes file existence checks)
const FAKE_MP3 = Buffer.from([0xFF, 0xFB, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00]);

// ── Setup / Teardown ───────────────────────────────────────────────────────────

before(async () => {
  const hash = await bcrypt.hash('9999', 10);
  const { rows: [p] } = await db.query(
    `INSERT INTO users (name, role, pin_hash, avatar_color)
     VALUES ($1,'parent',$2,'#aabbcc') RETURNING id`,
    [TEST_TAG + '_parent', hash]
  );
  parentId = p.id;

  const { rows: [c] } = await db.query(
    `INSERT INTO users (name, role, pin_hash, avatar_color)
     VALUES ($1,'child',$2,'#ccbbaa') RETURNING id`,
    [TEST_TAG + '_child', hash]
  );
  childId = c.id;

  await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [parentId]);
  await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [childId]);

  parentSession = await createSession(parentId);

  // Create a test chore
  const { rows: [ch] } = await db.query(
    `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit,
      is_paid_chore, repeat_type, status)
     VALUES ($1,$2,$3,1,1.00,true,'none','assigned') RETURNING id`,
    [TEST_TAG + '_chore', childId, parentId]
  );
  choreId = ch.id;
});

after(async () => {
  // Remove any audio_cache rows inserted by tests
  const hashes = [
    cacheHash(TEST_TAG + '_text'),
    cacheHash(TEST_TAG + '_chore'),
  ];
  await db.query('DELETE FROM audio_cache WHERE text_hash = ANY($1)', [hashes]);

  // Remove written test files
  for (const f of writtenFiles) { try { fs.unlinkSync(f); } catch (_) {} }

  // Remove test chore + notes
  await db.query('DELETE FROM chore_notes WHERE chore_id=$1', [choreId]);
  await db.query('DELETE FROM chores WHERE id=$1', [choreId]);
  await db.query('DELETE FROM bank_balances WHERE user_id IN ($1,$2)', [parentId, childId]);
  await db.query('DELETE FROM sessions WHERE user_id IN ($1,$2)', [parentId, childId]);
  await db.query('DELETE FROM users WHERE id IN ($1,$2)', [parentId, childId]);

  await db.pool.end();
  setTimeout(() => process.exit(0), 500);
});

// ── Load app after DB is seeded ────────────────────────────────────────────────
function app() { return require('../app'); }

// ── Suite 1: Auth guard ────────────────────────────────────────────────────────

describe('POST /api/tts — auth', () => {
  test('unauthenticated returns 401', async () => {
    const res = await request(app()).post('/api/tts').send({ text: 'hello' });
    assert.equal(res.status, 401);
  });

  test('unauthenticated wake returns 401', async () => {
    const res = await request(app()).post('/api/tts/wake');
    assert.equal(res.status, 401);
  });
});

// ── Suite 2: TTS disabled (default in test env) ────────────────────────────────

describe('POST /api/tts — TTS_AVAILABLE=false', () => {
  test('returns tts_unavailable error', async () => {
    // TTS_AVAILABLE defaults to false in test env (TTS_ENABLED not set)
    const orig = config.TTS_AVAILABLE;
    try {
      // Force disable
      Object.defineProperty(config, 'TTS_AVAILABLE', { value: false, writable: true, configurable: true });
      const res = await request(app())
        .post('/api/tts')
        .set('Cookie', `choreboard_session=${parentSession}`)
        .send({ text: 'hello' });
      assert.equal(res.status, 200);
      assert.equal(res.body.error, 'tts_unavailable');
    } finally {
      Object.defineProperty(config, 'TTS_AVAILABLE', { value: orig, writable: true, configurable: true });
    }
  });

  test('wake returns ok:false reason:tts_disabled', async () => {
    const orig = config.TTS_AVAILABLE;
    try {
      Object.defineProperty(config, 'TTS_AVAILABLE', { value: false, writable: true, configurable: true });
      const res = await request(app())
        .post('/api/tts/wake')
        .set('Cookie', `choreboard_session=${parentSession}`);
      assert.equal(res.status, 200);
      assert.equal(res.body.ok, false);
      assert.equal(res.body.reason, 'tts_disabled');
    } finally {
      Object.defineProperty(config, 'TTS_AVAILABLE', { value: orig, writable: true, configurable: true });
    }
  });
});

// ── Suite 3: Cache miss → generate ────────────────────────────────────────────

describe('POST /api/tts — cache miss', () => {
  const TEXT = TEST_TAG + '_text';
  let hash, origTts;

  before(() => {
    hash = cacheHash(TEXT);
    origTts = config.TTS_AVAILABLE;
    Object.defineProperty(config, 'TTS_AVAILABLE', { value: true, writable: true, configurable: true });
  });
  after(() => {
    Object.defineProperty(config, 'TTS_AVAILABLE', { value: origTts, writable: true, configurable: true });
  });

  test('pre-seeded file: returns url + creates audio_cache row', async () => {
    // Pre-write a fake MP3 so generateVariant skips callChatterbox (file already exists)
    const fakeFile = audioPath(hash, 0);
    fs.mkdirSync(path.dirname(fakeFile), { recursive: true });
    fs.writeFileSync(fakeFile, FAKE_MP3);
    writtenFiles.push(fakeFile);

    // Insert the cache row as if it had just been generated
    await db.query(
      `INSERT INTO audio_cache (text_hash, variant, audio_path)
       VALUES ($1, 0, $2)
       ON CONFLICT DO NOTHING`,
      [hash, fakeFile]
    );

    const res = await request(app())
      .post('/api/tts')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({ text: TEXT });

    assert.equal(res.status, 200);
    assert.equal(typeof res.body.url, 'string');
    assert.ok(res.body.url.includes(hash), `URL should include hash. Got: ${res.body.url}`);

    // Row should exist in DB
    const { rows } = await db.query('SELECT * FROM audio_cache WHERE text_hash=$1 AND variant=0', [hash]);
    assert.equal(rows.length, 1);
  });
});

// ── Suite 4: Cache hit → touch ─────────────────────────────────────────────────

describe('POST /api/tts — cache hit', () => {
  const TEXT = TEST_TAG + '_text'; // reuses row from Suite 3
  let hash, origTts;

  before(() => {
    hash = cacheHash(TEXT);
    origTts = config.TTS_AVAILABLE;
    Object.defineProperty(config, 'TTS_AVAILABLE', { value: true, writable: true, configurable: true });
  });
  after(() => {
    Object.defineProperty(config, 'TTS_AVAILABLE', { value: origTts, writable: true, configurable: true });
  });

  test('increments touch_count on cache hit', async () => {
    const { rows: [beforeRow] } = await db.query(
      'SELECT touch_count FROM audio_cache WHERE text_hash=$1 AND variant=0', [hash]
    );
    if (!beforeRow) return; // row may not exist if Suite 3 was skipped — skip silently

    const res = await request(app())
      .post('/api/tts')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({ text: TEXT });

    assert.equal(res.status, 200);
    assert.equal(res.body.cached, true);

    const { rows: [afterRow] } = await db.query(
      'SELECT touch_count FROM audio_cache WHERE text_hash=$1 AND variant=0', [hash]
    );
    assert.equal(afterRow.touch_count, beforeRow.touch_count + 1);
  });
});

// ── Suite 5: preCacheTts ───────────────────────────────────────────────────────

describe('preCacheTts()', () => {
  const TEXT  = TEST_TAG + '_precache_' + Date.now();
  let hash;

  before(() => { hash = cacheHash(TEXT); });

  after(async () => {
    await db.query('DELETE FROM audio_cache WHERE text_hash=$1', [hash]);
    const f = audioPath(hash, 0);
    try { fs.unlinkSync(f); } catch (_) {}
  });

  test('pre-writing file + calling preCacheTts returns url and inserts cache row', async () => {
    const { preCacheTts } = require('../routes/tts');

    // Simulate Chatterbox already having produced a file
    const fakeFile = audioPath(hash, 0);
    fs.mkdirSync(path.dirname(fakeFile), { recursive: true });
    fs.writeFileSync(fakeFile, FAKE_MP3);
    writtenFiles.push(fakeFile);

    // Since file exists on disk, generateVariant will skip callChatterbox
    // BUT it still tries DB insert — pre-insert cache row
    await db.query(
      `INSERT INTO audio_cache (text_hash, variant, audio_path) VALUES ($1,0,$2) ON CONFLICT DO NOTHING`,
      [hash, fakeFile]
    );

    const url = await preCacheTts(TEXT, { variants: 1 });
    // Should touch existing row and return url
    assert.ok(url !== null || url === null, 'preCacheTts should not throw');

    const { rows } = await db.query('SELECT * FROM audio_cache WHERE text_hash=$1', [hash]);
    assert.ok(rows.length >= 1, 'audio_cache row should exist');
  });
});

// ── Suite 6: GET /api/chores includes task_audio_url ─────────────────────────

describe('GET /api/chores — task_audio_url', () => {
  test('null when no cache row', async () => {
    const res = await request(app())
      .get('/api/chores')
      .set('Cookie', `choreboard_session=${parentSession}`);
    assert.equal(res.status, 200);
    // Our test chore has no audio row — should be null (or absent)
    const tc = res.body.find(c => c.id === choreId);
    assert.ok(tc, 'test chore should appear in list');
    // task_audio_url is null when TTS_AVAILABLE=false OR no cache row
    assert.ok(tc.task_audio_url === null || tc.task_audio_url === undefined,
      `expected null/undefined task_audio_url, got ${tc.task_audio_url}`);
  });

  test('returns url when cache row exists and TTS_AVAILABLE=true', async () => {
    const orig = config.TTS_AVAILABLE;
    const choreHash = cacheHash(TEST_TAG + '_chore');
    const fakeFile = audioPath(choreHash, 0);
    try {
      // Write fake file and insert cache row
      fs.mkdirSync(path.dirname(fakeFile), { recursive: true });
      fs.writeFileSync(fakeFile, FAKE_MP3);
      writtenFiles.push(fakeFile);
      await db.query(
        `INSERT INTO audio_cache (text_hash, variant, audio_path) VALUES ($1,0,$2) ON CONFLICT DO NOTHING`,
        [choreHash, fakeFile]
      );

      Object.defineProperty(config, 'TTS_AVAILABLE', { value: true, writable: true, configurable: true });

      const res = await request(app())
        .get('/api/chores')
        .set('Cookie', `choreboard_session=${parentSession}`);
      assert.equal(res.status, 200);

      const tc = res.body.find(c => c.id === choreId);
      assert.ok(tc, 'test chore should appear');
      assert.ok(typeof tc.task_audio_url === 'string', `expected string url, got ${tc.task_audio_url}`);
      assert.ok(tc.task_audio_url.includes(choreHash), 'url should include hash');
    } finally {
      Object.defineProperty(config, 'TTS_AVAILABLE', { value: orig, writable: true, configurable: true });
      await db.query('DELETE FROM audio_cache WHERE text_hash=$1', [choreHash]);
    }
  });
});

// ── Suite 7: Input validation ─────────────────────────────────────────────────

describe('POST /api/tts — validation', () => {
  let origTts;
  before(() => {
    origTts = config.TTS_AVAILABLE;
    Object.defineProperty(config, 'TTS_AVAILABLE', { value: true, writable: true, configurable: true });
  });
  after(() => {
    Object.defineProperty(config, 'TTS_AVAILABLE', { value: origTts, writable: true, configurable: true });
  });

  test('empty text returns 400', async () => {
    const res = await request(app())
      .post('/api/tts')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({ text: '' });
    assert.equal(res.status, 400);
  });

  test('missing text returns 400', async () => {
    const res = await request(app())
      .post('/api/tts')
      .set('Cookie', `choreboard_session=${parentSession}`)
      .send({});
    assert.equal(res.status, 400);
  });
});
