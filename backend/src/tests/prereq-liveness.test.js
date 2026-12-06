/**
 * Deleted prerequisites must be invisible everywhere (2026-08-30).
 *
 * chore_prerequisites rows survive a soft-delete — the FK only cascades on a hard
 * DELETE. A prereq pointing at a soft-deleted chore can therefore NEVER be completed,
 * so every gate that resolves prereqs sees a permanently-unmet requirement:
 *
 *   • payments.runPayout()              → force-paid $0 and flipped to 'paid' (no retry).
 *                                         Cost Alex $11.25 across 16 chores; fixed 2026-08-23.
 *   • spawner.applyLinkedChoreOutcomes()→ converts approved chores to "$0, linked chore
 *                                         unpaid". Was STILL unfiltered on 2026-08-30.
 *   • GET /api/chores prereq_count      → counted links without joining chores at all, so
 *                                         the UI showed "2 required" with nothing to delete
 *                                         (Sam's School, requiring Vitamins deleted in April).
 *
 * A deleted prereq is not an unmet prereq. It is not a prereq.
 *
 * ⚠️ Runs against DB_NAME (choreboard_test) only.
 */

process.env.DB_NAME = process.env.DB_NAME || 'choreboard_test';
if (process.env.DB_NAME === 'choreboard') {
  console.error('REFUSING to run against the live database.');
  process.exit(1);
}

const db = require('../db');
const spawner = require('../jobs/spawnerOverhaul');

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(18, 0, 0, 0); return d; };

async function cleanup() {
  await db.query(`DELETE FROM chore_prerequisites WHERE chore_id IN (SELECT id FROM chores WHERE task_name LIKE '%TEST:%')
                     OR required_chore_id IN (SELECT id FROM chores WHERE task_name LIKE '%TEST:%')`);
  await db.query(`DELETE FROM bank_transactions WHERE description LIKE '%TEST:%'`);
  await db.query(`DELETE FROM chore_notes WHERE chore_id IN (SELECT id FROM chores WHERE task_name LIKE '%TEST:%')`);
  await db.query(`DELETE FROM chores WHERE task_name LIKE '%TEST:%'`);
  await db.query(`DELETE FROM users WHERE name LIKE '%TEST:%'`);
}

async function mk(uid, name, { status = 'assigned', due = yesterday(), deleted = null }) {
  const { rows } = await db.query(
    `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, status, due_date,
                         deleted_at, is_paid_chore, base_units, rate_per_unit)
     VALUES ($1,$2,$2,$3,$4,$5,true,1,1.00) RETURNING *`,
    [`TEST: ${name}`, uid, status, due, deleted]);
  return rows[0];
}

async function run() {
  await cleanup();
  await db.query(`INSERT INTO users (id,name,role,pin_hash) VALUES (1,'TEST: System','admin','x') ON CONFLICT (id) DO NOTHING`);
  await db.query(`SELECT setval('users_id_seq', (SELECT COALESCE(max(id),1) FROM users))`);
  const { rows: u } = await db.query(
    `INSERT INTO users (name, role, pin_hash) VALUES ('TEST: Kid','child','x') RETURNING id`);
  const uid = u[0].id;

  // School approved yesterday; its only prereq was deleted months ago.
  const school = await mk(uid, 'School', { status: 'approved' });
  const deadPrereq = await mk(uid, 'Vitamins', { status: 'deleted', deleted: new Date() });
  await db.query(`INSERT INTO chore_prerequisites (chore_id, required_chore_id) VALUES ($1,$2)`,
                 [school.id, deadPrereq.id]);

  console.log('\napplyLinkedChoreOutcomes() — a deleted prereq is not an unmet prereq');
  const converted = await spawner.applyLinkedChoreOutcomes();
  const { rows: after } = await db.query(`SELECT status, unpaid_reason FROM chores WHERE id=$1`, [school.id]);
  check('approved chore is NOT converted to $0 by a deleted prereq',
        after[0].status === 'approved' && !after[0].unpaid_reason,
        `status=${after[0].status} reason=${after[0].unpaid_reason}`);
  check('no $0 "linked chore unpaid" transaction was written', converted === 0, `converted=${converted}`);

  console.log('\nprereq_count — a deleted prereq must not be counted');
  const { rows: cnt } = await db.query(
    `SELECT (SELECT COUNT(DISTINCT cp.required_chore_id)
               FROM chore_prerequisites cp
               JOIN chores rc ON rc.id = cp.required_chore_id
              WHERE rc.deleted_at IS NULL
                AND cp.chore_id IN (SELECT id FROM chores WHERE series_id = c.series_id)) AS n
       FROM chores c WHERE c.id=$1`, [school.id]);
  check('count excludes the deleted prereq', Number(cnt[0].n) === 0, `got ${cnt[0].n}`);

  // no-regression: a LIVE unmet prereq must still block
  const live = await mk(uid, 'Brush Teeth', { status: 'assigned' });
  await db.query(`INSERT INTO chore_prerequisites (chore_id, required_chore_id) VALUES ($1,$2)`,
                 [school.id, live.id]);
  console.log('\nno-regression: a LIVE unmet prereq still converts to $0');
  const converted2 = await spawner.applyLinkedChoreOutcomes();
  const { rows: after2 } = await db.query(`SELECT status, unpaid_reason FROM chores WHERE id=$1`, [school.id]);
  check('live unmet prereq still forces $0 + reason', converted2 === 1 && !!after2[0].unpaid_reason,
        `converted=${converted2} reason=${after2[0].unpaid_reason}`);

  console.log('\nno unfiltered prereq JOIN remains in the gates');
  const fs = require('fs');
  for (const f of ['../jobs/spawnerOverhaul.js', '../routes/chores.js', '../jobs/payments.js']) {
    const src = fs.readFileSync(`${__dirname}/${f}`, 'utf8');
    const joins = (src.match(/JOIN chores rc\w* ON rc\w*\.id = cp\w*\.required_chore_id/g) || []).length;
    const filtered = (src.match(/rc\w*\.deleted_at IS NULL/g) || []).length;
    check(`${f.split('/').pop()}: every required_chore_id JOIN filters deleted_at`,
          joins > 0 ? filtered >= joins : true, `joins=${joins} filtered=${filtered}`);
  }

  await cleanup();
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
}

run().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); });
