/**
 * Tests: window + deadline chore behaviour
 *
 * Covers:
 *  1. effectiveDeadline() pure unit tests
 *  2. Submit blocked outside window
 *  3. Submit allowed inside window (reaches image-check, proving window passed)
 *  4. Overdue job: deadline-enforced chore NOT deleted while window is still open
 *  5. Overdue job: deadline-enforced chore IS deleted after window closes
 *  6. Daily repeat chore: next instance spawned on submit
 *  7. Repeat chore: next instance carries forward window_start / window_end
 *
 * Runs against the real DB — all test records are cleaned up in after().
 * Uses config.setFakeNow() to control "now" for time-sensitive logic.
 */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt  = require('bcrypt');
const db      = require('../db');
const config  = require('../config');
const app     = require('../app');
const { effectiveDeadline, processOverdueChores } = require('../jobs/overdueNotifications');
const { spawnNextInstance } = require('../jobs/payments');

// ── Test state ────────────────────────────────────────────────────────────────

let parentId, childId, parentSession, childSession;
const TEST_TAG = '__TEST_WINDOW__';

// ── Helpers ───────────────────────────────────────────────────────────────────

async function createSession(userId) {
  const id = require('crypto').randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 86400000);
  await db.query('INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)', [id, userId, expires]);
  return id;
}

/** Build a minimal fake chore object (no DB write) for unit-testing pure functions. */
function fakeChore(overrides) {
  return {
    id: 0,
    task_name: 'Test',
    assigned_user_id: 0,
    status: 'assigned',
    due_date: new Date('2026-03-21T00:00:00Z'), // UTC midnight = calendar day Mar 21
    window_start: null,
    window_end: null,
    deadline_enforced: false,
    is_paid_chore: true,
    base_units: 1,
    rate_per_unit: 5,
    overdue_notification_count: 0,
    child_name: 'Kid',
    ...overrides,
  };
}

/** Insert a real chore row into the DB and return it. */
async function insertChore(overrides) {
  const defaults = {
    task_name: TEST_TAG,
    assigned_user_id: childId,
    created_by_user_id: parentId,
    base_units: 1,
    rate_per_unit: 5,
    is_paid_chore: true,
    pay_immediately: false,
    status: 'assigned',
    due_date: new Date('2026-03-21T00:00:00Z'),
    deadline_enforced: false,
    repeat_type: 'none',
    window_start: null,
    window_end: null,
  };
  const c = { ...defaults, ...overrides };
  const { rows } = await db.query(
    `INSERT INTO chores
       (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit,
        is_paid_chore, pay_immediately, status, due_date, deadline_enforced,
        repeat_type, window_start, window_end)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [c.task_name, c.assigned_user_id, c.created_by_user_id, c.base_units,
     c.rate_per_unit, c.is_paid_chore, c.pay_immediately, c.status,
     c.due_date, c.deadline_enforced, c.repeat_type, c.window_start, c.window_end]
  );
  return rows[0];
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

  // Create bank balance rows (required for some queries)
  await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [parentId]);
  await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [childId]);

  parentSession = await createSession(parentId);
  childSession  = await createSession(childId);
});

after(async () => {
  // Reset fake time
  config.setFakeNow(null);

  // Clean up test data (order matters for FK constraints)
  await db.query(`DELETE FROM chore_images  WHERE chore_id IN (SELECT id FROM chores WHERE task_name LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM chore_notes   WHERE chore_id IN (SELECT id FROM chores WHERE task_name LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM chore_reminders WHERE chore_id IN (SELECT id FROM chores WHERE task_name LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM audit_log     WHERE chore_id IN (SELECT id FROM chores WHERE task_name LIKE $1)`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM chores        WHERE task_name LIKE $1`, [TEST_TAG + '%']);
  await db.query(`DELETE FROM sessions      WHERE user_id IN ($1,$2)`, [parentId, childId]);
  await db.query(`DELETE FROM bank_balances WHERE user_id IN ($1,$2)`, [parentId, childId]);
  await db.query(`DELETE FROM users         WHERE id IN ($1,$2)`, [parentId, childId]);

  await db.pool.end();
});

// ── Suite 1: effectiveDeadline() — pure unit ─────────────────────────────────

describe('effectiveDeadline()', () => {

  test('no window_end → returns due_date unchanged', () => {
    const due = new Date('2026-03-21T00:00:00Z');
    const result = effectiveDeadline(fakeChore({ due_date: due, window_end: null }));
    assert.equal(result.getTime(), due.getTime());
  });

  test('window_end="21:00" → date at 9 PM local on the UTC calendar day', () => {
    const due = new Date('2026-03-21T00:00:00Z'); // UTC midnight → calendar day is March 21
    const chore = fakeChore({ due_date: due, window_end: '21:00:00' });
    const result = effectiveDeadline(chore);

    // Should be March 21 at 21:00 LOCAL time
    assert.equal(result.getFullYear(), 2026);
    assert.equal(result.getMonth(), 2); // March = index 2
    assert.equal(result.getDate(),  21);
    assert.equal(result.getHours(), 21);
    assert.equal(result.getMinutes(), 0);
  });

  test('window_end="09:30" → 9:30 AM local on the correct calendar day', () => {
    const due = new Date('2026-06-15T00:00:00Z');
    const result = effectiveDeadline(fakeChore({ due_date: due, window_end: '09:30' }));
    assert.equal(result.getDate(), 15);
    assert.equal(result.getHours(), 9);
    assert.equal(result.getMinutes(), 30);
  });

  test('deadline after window → window_end is after due_date', () => {
    // A chore due at midnight with a 9pm window_end — effective deadline is 9pm same day
    const due = new Date('2026-03-21T00:00:00Z');
    const effective = effectiveDeadline(fakeChore({ due_date: due, window_end: '21:00' }));
    // The effective deadline should be LATER than the raw due_date
    // (9pm local is later than midnight UTC, regardless of timezone as long as UTC offset < 21h)
    const localMidnight = new Date(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate(), 0, 0, 0);
    assert.ok(effective > localMidnight, 'effective deadline should be after local midnight');
  });
});

// ── Suite 2: Window enforcement via HTTP ─────────────────────────────────────

describe('window submission enforcement', () => {

  test('submit OUTSIDE window → 400 with window error', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_window_block',
      // Window: 14:00–16:00 local time
      window_start: '14:00',
      window_end:   '16:00',
      due_date: new Date('2026-03-21T00:00:00Z'),
    });

    // Set fake time to 10:00 AM local on March 21 (before window)
    // Use local-time constructor to match how effectiveDeadline works
    config.setFakeNow(new Date(2026, 2, 21, 10, 0, 0, 0));

    const res = await request(app)
      .post(`/api/chores/${chore.id}/submit`)
      .set('Cookie', `choreboard_session=${childSession}`)
      .field('units', '1');
    // No image attached — but window check fires BEFORE the image check

    assert.equal(res.status, 400);
    assert.ok(
      res.body.error.includes('Only available from'),
      `Expected window error, got: ${res.body.error}`
    );

    config.setFakeNow(null);
    await db.query('DELETE FROM chores WHERE id=$1', [chore.id]);
  });

  test('submit AFTER window closes → 400 with window error', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_window_after',
      window_start: '14:00',
      window_end:   '16:00',
      due_date: new Date('2026-03-21T00:00:00Z'),
    });

    // 17:30 local — after window
    config.setFakeNow(new Date(2026, 2, 21, 17, 30, 0, 0));

    const res = await request(app)
      .post(`/api/chores/${chore.id}/submit`)
      .set('Cookie', `choreboard_session=${childSession}`)
      .field('units', '1');

    assert.equal(res.status, 400);
    assert.ok(res.body.error.includes('Only available from'));

    config.setFakeNow(null);
    await db.query('DELETE FROM chores WHERE id=$1', [chore.id]);
  });

  test('submit INSIDE window → passes window check (gets image-required error, not window error)', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_window_pass',
      window_start: '14:00',
      window_end:   '16:00',
      due_date: new Date('2026-03-21T00:00:00Z'),
    });

    // 15:00 local — inside window
    config.setFakeNow(new Date(2026, 2, 21, 15, 0, 0, 0));

    const res = await request(app)
      .post(`/api/chores/${chore.id}/submit`)
      .set('Cookie', `choreboard_session=${childSession}`)
      .field('units', '1');
    // No image — but we expect the image-required error, NOT the window error
    // This proves the window check passed

    assert.equal(res.status, 400);
    assert.ok(
      res.body.error.includes('proof photo') || res.body.error.includes('image'),
      `Window check should have passed; expected image error but got: ${res.body.error}`
    );

    config.setFakeNow(null);
    await db.query('DELETE FROM chores WHERE id=$1', [chore.id]);
  });

  test('submit EXACTLY at window_start → allowed', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_window_start_exact',
      window_start: '14:00',
      window_end:   '16:00',
      due_date: new Date('2026-03-21T00:00:00Z'),
    });

    config.setFakeNow(new Date(2026, 2, 21, 14, 0, 0, 0)); // exactly 14:00 local

    const res = await request(app)
      .post(`/api/chores/${chore.id}/submit`)
      .set('Cookie', `choreboard_session=${childSession}`)
      .field('units', '1');

    // Should pass window, fail on missing image
    assert.notEqual(res.body.error, expect => expect?.includes('Only available from'),
      'Should not get a window error at window_start');
    assert.ok(res.body.error?.includes('proof photo') || res.body.error?.includes('image'));

    config.setFakeNow(null);
    await db.query('DELETE FROM chores WHERE id=$1', [chore.id]);
  });
});

// ── Suite 3: Deadline + window — overdue job ──────────────────────────────────

describe('overdue job: deadline_enforced + window_end', () => {

  test('before window_end: deadline-enforced chore is NOT deleted', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_deadline_open',
      deadline_enforced: true,
      window_end: '21:00',
      // due_date is UTC midnight so due_date < NOW() after midnight
      due_date: new Date('2026-03-21T00:00:00Z'),
    });

    // Fake time: 20:00 local on March 21 — window not yet closed
    const fakeTime = new Date(2026, 2, 21, 20, 0, 0, 0);
    config.setFakeNow(fakeTime);

    await processOverdueChores([{ ...chore, child_name: 'Kid' }], fakeTime);

    const { rows } = await db.query('SELECT status FROM chores WHERE id=$1', [chore.id]);
    assert.equal(rows[0].status, 'assigned', 'Chore should still be assigned while window is open');

    config.setFakeNow(null);
    await db.query('DELETE FROM audit_log WHERE chore_id=$1', [chore.id]);
    await db.query('DELETE FROM chores WHERE id=$1', [chore.id]);
  });

  test('after window_end: deadline-enforced chore IS deleted', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_deadline_closed',
      deadline_enforced: true,
      window_end: '21:00',
      due_date: new Date('2026-03-21T00:00:00Z'),
    });

    // Fake time: 22:00 local on March 21 — window has closed
    const fakeTime = new Date(2026, 2, 21, 22, 0, 0, 0);
    config.setFakeNow(fakeTime);

    await processOverdueChores([{ ...chore, child_name: 'Kid' }], fakeTime);

    const { rows } = await db.query('SELECT status FROM chores WHERE id=$1', [chore.id]);
    assert.equal(rows[0].status, 'deleted', 'Chore should be deleted after window closes with deadline_enforced');

    config.setFakeNow(null);
    await db.query('DELETE FROM audit_log WHERE chore_id=$1', [chore.id]);
    await db.query('DELETE FROM chores WHERE id=$1', [chore.id]);
  });

  test('no deadline_enforced: chore is NOT deleted even after window closes', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_no_deadline',
      deadline_enforced: false,
      window_end: '21:00',
      due_date: new Date('2026-03-21T00:00:00Z'),
    });

    const fakeTime = new Date(2026, 2, 21, 23, 0, 0, 0); // 23:00 local — well past window
    config.setFakeNow(fakeTime);

    await processOverdueChores([{ ...chore, child_name: 'Kid' }], fakeTime);

    const { rows } = await db.query('SELECT status FROM chores WHERE id=$1', [chore.id]);
    assert.notEqual(rows[0].status, 'deleted', 'Chore without deadline_enforced should not be deleted');

    config.setFakeNow(null);
    await db.query('DELETE FROM audit_log WHERE chore_id=$1', [chore.id]);
    await db.query('DELETE FROM chores WHERE id=$1', [chore.id]);
  });
});

// ── Suite 4: Repeat chore — next instance spawning ───────────────────────────

describe('repeat chore spawn', () => {

  test('daily repeat: spawnNextInstance creates next-day chore', async () => {
    const chore = await insertChore({
      task_name: TEST_TAG + '_daily_repeat',
      due_date: new Date('2026-03-21T00:00:00Z'),
      repeat_type: 'daily',
      window_start: '14:00',
      window_end:   '16:00',
    });

    // Insert repeat_days and repeat_interval directly — the INSERT above doesn't include them
    await db.query(
      `UPDATE chores SET repeat_days=NULL, repeat_interval=1 WHERE id=$1`,
      [chore.id]
    );
    const { rows: [full] } = await db.query('SELECT * FROM chores WHERE id=$1', [chore.id]);

    await spawnNextInstance(full);

    const { rows: spawned } = await db.query(
      `SELECT * FROM chores WHERE task_name=$1 AND parent_chore_id=$2`,
      [TEST_TAG + '_daily_repeat', chore.id]
    );

    assert.equal(spawned.length, 1, 'Should spawn exactly one next instance');

    const nextDue = new Date(spawned[0].due_date);
    const origDue = new Date(full.due_date);
    const diffDays = Math.round((nextDue - origDue) / 86400000);
    assert.equal(diffDays, 1, 'Next instance should be due exactly 1 day later');
  });

  test('daily repeat: next instance inherits window_start and window_end', async () => {
    const { rows: [spawned] } = await db.query(
      `SELECT * FROM chores WHERE task_name=$1 AND parent_chore_id IS NOT NULL`,
      [TEST_TAG + '_daily_repeat']
    );
    assert.ok(spawned, 'Should have a spawned instance from previous test');

    assert.equal(String(spawned.window_start).slice(0, 5), '14:00',
      'Spawned instance should carry forward window_start');
    assert.equal(String(spawned.window_end).slice(0, 5),   '16:00',
      'Spawned instance should carry forward window_end');
  });

  test('daily repeat: no duplicate spawned if next instance already exists', async () => {
    const { rows: [template] } = await db.query(
      `SELECT * FROM chores WHERE task_name=$1 AND parent_chore_id IS NULL`,
      [TEST_TAG + '_daily_repeat']
    );

    // Call spawnNextInstance again — should be deduped
    await spawnNextInstance(template);

    const { rows: spawned } = await db.query(
      `SELECT * FROM chores WHERE task_name=$1 AND parent_chore_id=$2`,
      [TEST_TAG + '_daily_repeat', template.id]
    );
    assert.equal(spawned.length, 1, 'Should still be exactly one spawned instance (dedup working)');
  });

  test('weekly repeat: spawnNextInstance creates instance 7 days later', async () => {
    const due = new Date('2026-03-20T00:00:00Z'); // Friday
    const chore = await insertChore({
      task_name: TEST_TAG + '_weekly_repeat',
      due_date: due,
      repeat_type: 'weekly',
    });
    await db.query(
      `UPDATE chores SET repeat_days=$1, repeat_interval=1 WHERE id=$2`,
      [[5], chore.id] // DOW 5 = Friday
    );
    const { rows: [full] } = await db.query('SELECT * FROM chores WHERE id=$1', [chore.id]);

    await spawnNextInstance(full);

    const { rows: spawned } = await db.query(
      `SELECT * FROM chores WHERE task_name=$1 AND parent_chore_id=$2`,
      [TEST_TAG + '_weekly_repeat', chore.id]
    );
    assert.equal(spawned.length, 1, 'Should spawn exactly one weekly instance');

    const diffDays = Math.round((new Date(spawned[0].due_date) - due) / 86400000);
    assert.equal(diffDays, 7, 'Weekly spawn should be 7 days later');
  });
});
