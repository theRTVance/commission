/**
 * Template liveness — regression tests for the "repeating chores stop spawning" bug
 * class (found 2026-08-29; the same class had been "fixed" 3+ times before).
 *
 * ROOT CAUSE this file pins down: a repeating chore's ROOT row was doing double duty
 * as both the schedule template AND a live chore instance. Every terminal state of a
 * chore instance removed it from the template pool, so a series died either way:
 *
 *   kid does the chore      → root row goes status='paid'    → old top-up query
 *                                                              excluded it → dead
 *   kid never does it       → cleanupPastDue() soft-deleted   → dead
 *                             the root row after 7 days
 *
 * On 2026-08-29 this had killed every repeating template in the DB — the nightly
 * spawner logged "0 new instances across 0 templates" for five days straight.
 *
 * Liveness now belongs ONLY to repeat_stopped_at / deleted_at. "Stop repeating" is
 * the one thing that stops repeating.
 *
 * ⚠️ Runs against DB_NAME (choreboard_test), NEVER the live DB — cleanupPastDue()
 * mutates every past-due chore it can see.
 */

process.env.DB_NAME = process.env.DB_NAME || 'choreboard_test';
if (process.env.DB_NAME === 'choreboard') {
  console.error('REFUSING to run: this suite calls cleanupPastDue() and would mutate live chores.');
  process.exit(1);
}

const db = require('../db');
const spawner = require('../jobs/spawnerOverhaul');
const payments = require('../jobs/payments');

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(23, 59, 0, 0); return d; };

async function seedUser() {
  // cleanupPastDue writes delete_reason notes as user 1 (System), so that row must exist.
  await db.query(
    `INSERT INTO users (id, name, role, pin_hash) VALUES (1, 'TEST: System', 'admin', 'x')
     ON CONFLICT (id) DO NOTHING`);
  // explicit id=1 above bypasses the sequence, so realign it before the next insert
  await db.query(`SELECT setval('users_id_seq', (SELECT COALESCE(max(id),1) FROM users))`);
  const { rows } = await db.query(
    `INSERT INTO users (name, role, pin_hash) VALUES ('TEST: Kid', 'child', 'x') RETURNING id`);
  return rows[0].id;
}

async function mkChore(uid, { status, dueDate, parent = null, stopped = null, deleted = null,
                              repeatType = 'daily', enforced = false, autoRemove = null }) {
  const { rows } = await db.query(
    `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, status, due_date,
                         parent_chore_id, repeat_stopped_at, deleted_at, repeat_type,
                         deadline_enforced, auto_remove_days)
     VALUES ('TEST: Repeating', $1, $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [uid, status, dueDate, parent, stopped, deleted, repeatType, enforced, autoRemove]);
  return rows[0];
}

async function cleanup() {
  await db.query(`DELETE FROM chore_notes WHERE chore_id IN (SELECT id FROM chores WHERE task_name LIKE '%TEST:%')`);
  await db.query(`DELETE FROM chores WHERE task_name LIKE '%TEST:%'`);
  await db.query(`DELETE FROM users WHERE name LIKE '%TEST:%'`);
}

async function run() {
  await cleanup();
  const uid = await seedUser();

  // ── Group 1: which root rows count as active templates ───────────────────
  console.log('\ngetActiveTemplates() — liveness is repeat_stopped_at/deleted_at only');

  const paidRoot    = await mkChore(uid, { status: 'paid',     dueDate: daysAgo(5) });
  const deletedRoot = await mkChore(uid, { status: 'deleted',  dueDate: daysAgo(5), deleted: new Date() });
  const stoppedRoot = await mkChore(uid, { status: 'assigned', dueDate: daysAgo(5), stopped: new Date() });
  const liveRoot    = await mkChore(uid, { status: 'assigned', dueDate: daysAgo(1) });

  const ids = (await spawner.getActiveTemplates()).map(t => t.id);

  check('a PAID root is still an active template', ids.includes(paidRoot.id),
        'this is the bug that killed School, Clean the Upstairs Bathroom, Clean the Toilet');
  check('an ASSIGNED root is an active template', ids.includes(liveRoot.id));
  check('a soft-DELETED root is NOT a template', !ids.includes(deletedRoot.id));
  check('a repeat_stopped_at root is NOT a template', !ids.includes(stoppedRoot.id));

  // one slot = one template: an older duplicate root must never also spawn
  const dupOld = await mkChore(uid, { status: 'paid', dueDate: daysAgo(90), repeatType: 'weekly' });
  await db.query(`UPDATE chores SET repeat_days='{1}', created_at=now() - interval '90 days' WHERE id=$1`, [dupOld.id]);
  const dupNew = await mkChore(uid, { status: 'paid', dueDate: daysAgo(2), repeatType: 'weekly' });
  await db.query(`UPDATE chores SET repeat_days='{1}', series_id=$2, created_at=now() WHERE id=$1`,
                 [dupNew.id, dupOld.series_id]);
  const slotIds = (await spawner.getActiveTemplates()).map(t => t.id);
  check('newest root wins within a slot', slotIds.includes(dupNew.id) && !slotIds.includes(dupOld.id),
        `oldPresent=${slotIds.includes(dupOld.id)} newPresent=${slotIds.includes(dupNew.id)}`);

  // ── Group 2: a paid template actually spawns ─────────────────────────────
  console.log('\nensureSpawnedToHorizon() — a paid template still produces instances');

  const spawned = await spawner.ensureSpawnedToHorizon(paidRoot);
  const { rows: kids } = await db.query(
    `SELECT id, series_id FROM chores WHERE parent_chore_id = $1`, [paidRoot.id]);
  check('paid daily template spawned instances to the horizon', spawned > 0, `spawned=${spawned}`);
  check('spawned instances inherit the template series_id',
        kids.length > 0 && kids.every(k => k.series_id === paidRoot.series_id));

  const stoppedSpawn = await spawner.ensureSpawnedToHorizon(stoppedRoot);
  check('a stopped template spawns nothing', stoppedSpawn === 0, `spawned=${stoppedSpawn}`);

  // ── Group 3: cleanup must not eat the template ───────────────────────────
  console.log('\ncleanupPastDue() — never soft-deletes a repeating root row');

  const staleRoot     = await mkChore(uid, { status: 'assigned', dueDate: daysAgo(30) });
  const staleInstance = await mkChore(uid, { status: 'assigned', dueDate: daysAgo(30), parent: staleRoot.id });
  const enforcedRoot  = await mkChore(uid, { status: 'assigned', dueDate: daysAgo(3), enforced: true });
  const enforcedInst  = await mkChore(uid, { status: 'assigned', dueDate: daysAgo(3), enforced: true, parent: staleRoot.id });
  const oneOff        = await mkChore(uid, { status: 'assigned', dueDate: daysAgo(30), repeatType: 'none' });

  await spawner.cleanupPastDue();

  const stateOf = async (id) => (await db.query(`SELECT status, deleted_at FROM chores WHERE id=$1`, [id])).rows[0];

  const sr = await stateOf(staleRoot.id);
  check('lifetime-expiry does NOT delete a repeating root', sr.deleted_at === null && sr.status !== 'deleted',
        `got status=${sr.status} deleted_at=${sr.deleted_at}`);

  const er = await stateOf(enforcedRoot.id);
  check('deadline-forfeit does NOT delete a repeating root', er.deleted_at === null && er.status !== 'deleted',
        `got status=${er.status} deleted_at=${er.deleted_at}`);

  // no-regression: instances and one-offs must STILL be cleaned up
  const si = await stateOf(staleInstance.id);
  check('lifetime-expiry still deletes a spawned INSTANCE', si.status === 'deleted' && si.deleted_at !== null,
        `got status=${si.status}`);

  const ei = await stateOf(enforcedInst.id);
  check('deadline-forfeit still deletes a spawned INSTANCE', ei.status === 'deleted' && ei.deleted_at !== null,
        `got status=${ei.status}`);

  const oo = await stateOf(oneOff.id);
  check('lifetime-expiry still deletes a non-repeating one-off', oo.status === 'deleted' && oo.deleted_at !== null,
        `got status=${oo.status}`);

  // ── Group 4: the three schedulers must agree ─────────────────────────────
  console.log('\nall three nightly jobs share ONE template definition');
  const src = require('fs').readFileSync(`${__dirname}/../jobs/spawnerOverhaul.js`, 'utf8');
  // The template SELECT is identified by its liveness clause. cleanupPastDue's two
  // guards also mention repeat_type, so match on repeat_stopped_at instead.
  const templateSelects = (src.match(/AND repeat_stopped_at IS NULL/g) || []).length;
  check('template SELECT exists in exactly one place', templateSelects === 1,
        `found ${templateSelects} — top-up, logic-check and verify must not re-derive it separately`);
  check('no job filters templates by status', !/parent_chore_id IS NULL AND status NOT IN/.test(src) &&
        !/status NOT IN \('deleted','paid'\)/.test(src),
        'a status filter on the template query is the bug that killed every repeating chore');

  // ── Group 5: retention cleanup must not hard-delete templates ────────────
  // This cron had thrown chores_parent_chore_id_fkey every night for months on
  // chore #881 (School, 4 children) and reaped nothing at all.
  console.log('\ncleanupOldPaidChores() — retention never hard-deletes a template');

  const oldPaid = (d) => { const x = new Date(); x.setDate(x.getDate() - d); return x; };
  const setPaid = async (id, days) =>
    db.query(`UPDATE chores SET status='paid', paid_at=$2 WHERE id=$1`, [id, oldPaid(days)]);

  const retRoot = await mkChore(uid, { status: 'paid', dueDate: daysAgo(200) });
  const retKid  = await mkChore(uid, { status: 'paid', dueDate: daysAgo(200), parent: retRoot.id });
  const retOneOff = await mkChore(uid, { status: 'paid', dueDate: daysAgo(200), repeatType: 'none' });
  await setPaid(retRoot.id, 200); await setPaid(retKid.id, 200); await setPaid(retOneOff.id, 200);

  let threw = null;
  try { await payments.cleanupOldPaidChores(); } catch (e) { threw = e.message; }

  check('retention sweep completes without throwing', threw === null, threw || '');

  const stillThere = async (id) =>
    (await db.query(`SELECT 1 FROM chores WHERE id=$1`, [id])).rows.length === 1;

  check('retention does NOT hard-delete a repeating template root', await stillThere(retRoot.id));
  check('retention still reaps an old paid one-off', !(await stillThere(retOneOff.id)));

  await cleanup();
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
}

run().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); });
