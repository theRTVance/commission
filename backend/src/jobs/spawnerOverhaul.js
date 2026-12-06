/**
 * Repeating chores + linked chores overhaul (2026-04-25).
 *
 * Three daily jobs:
 *   00:00:01 — runDailyMaintenance: top-up to +7 horizon, despawn past-due,
 *                                   sweep yesterday's prereq outcomes
 *   00:01:00 — runLogicCheck: catch-up spawn missing prereq instances
 *   01:00:00 — runVerificationCheck: re-verify the 00:01:00 fixes ran
 *
 * Lifetime: repeating chores live 14 days max
 *   - spawn at -7 (today through today+6 always exist if schedule says so)
 *   - despawn `deadline_enforced=true` at midnight after due date
 *   - despawn anything older than 7 days past due
 *
 * Linking:
 *   - End-of-day sweep converts approved-but-prereq-not-done chores to $0 + reason note
 *   - Catch-up spawn for prereqs whose schedule says today but instance is missing
 */

const cron = require('node-cron');
const db = require('../db');
const config = require('../config');
const { sysLog } = require('../utils/sysLog');
const { logAction } = require('../utils/audit');

const HORIZON_DAYS = 7;
const LIFETIME_PAST_DUE_DAYS = 7;

// ── Date helpers (LOCAL-anchored — see CLAUDE.md: never use getUTCDay()) ─────
// Bugs that regressed 3× when UTC was used: weekly chores landed on wrong day
// because UTC midnight crosses the day boundary in negative-UTC timezones.
function localMidnight(d = config.getNow()) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function sameLocalDay(a, b) {
  if (!a || !b) return false;
  const da = new Date(a), dbb = new Date(b);
  return da.getFullYear() === dbb.getFullYear() &&
         da.getMonth() === dbb.getMonth() &&
         da.getDate() === dbb.getDate();
}

// ── Schedule predicate: does template's schedule include this date? ──────────
function scheduleIncludes(template, targetLocal) {
  if (!template.repeat_type || template.repeat_type === 'none') return false;
  if (template.repeat_type === 'daily') return true;

  if (template.repeat_type === 'weekly') {
    const days = Array.isArray(template.repeat_days) ? template.repeat_days.map(Number) : [];
    if (!days.length) return false;
    return days.includes(targetLocal.getDay());
  }

  if (template.repeat_type === 'monthly') {
    const dayOfMonth = template.repeat_day_of_month;
    const days = Array.isArray(template.repeat_days) && template.repeat_days.length
      ? template.repeat_days.map(Number)
      : (dayOfMonth ? [dayOfMonth] : []);
    if (!days.length) return false;
    return days.includes(targetLocal.getDate());
  }

  return false;
}

// Build the due_date timestamp for a given target date.
// Time-of-day priority: repeat_time → template's existing due_date hour/minute → 23:59 (default deadline).
function dueAtFor(template, targetLocal) {
  const base = localMidnight(targetLocal);
  if (template.repeat_time) {
    const [h, m, s] = String(template.repeat_time).split(':').map(Number);
    base.setHours(h || 0, m || 0, s || 0, 0);
  } else if (template.due_date) {
    const t = new Date(template.due_date);
    base.setHours(t.getHours(), t.getMinutes(), t.getSeconds(), 0);
  } else {
    base.setHours(23, 59, 0, 0);
  }
  return base;
}

// ── Active templates: the ONE definition ────────────────────────────────────
// A repeating chore's root row does double duty: it is both the schedule template
// and a real, assignable chore. That means its `status` follows the CHORE lifecycle
// (assigned → approved → paid) and says nothing about whether the SCHEDULE is still
// running. Keying template liveness off `status` is what silently killed every
// repeating chore in the app (found 2026-08-29 — five straight nights of
// "Top-up: 0 new instances across 0 templates"):
//
//   kid does the chore   → root goes status='paid'    → excluded → weekday dead
//   kid skips the chore  → cleanupPastDue soft-deletes → excluded → weekday dead
//
// Both outcomes killed the series, so every weekday chain died within ~a week of
// being created. Liveness is `repeat_stopped_at` ("delete this and all future") and
// `deleted_at` (row is gone) — nothing else. Do NOT add a status filter here.
//
// All three nightly jobs call this. Previously each inlined its own copy of the
// query, which is the same "competing definitions of one concept" trap that
// migration 022 was written to kill — see 022_chore_series.sql.
//
// NEWEST ROOT WINS. A "slot" is one repeating position: series + user + the exact
// schedule (weekday set / day-of-month). A slot may only have ONE template. When a
// chore is rebuilt, the old root often survives with repeat_stopped_at still NULL —
// School had two Monday roots, two Tuesday roots and three Friday roots in one
// series (April's #1124/#1125/#881 alongside August's #1605/#1606/#1608). Spawning
// from all of them is the "same chore appears 3x" bug from 022_chore_series.sql.
// Only the most recently created root in a slot is the live template.
async function getActiveTemplates() {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (series_id, assigned_user_id, repeat_type, slot_days, slot_dom) *
       FROM (
         SELECT *,
                COALESCE(repeat_days::text, '')         AS slot_days,
                COALESCE(repeat_day_of_month::text, '') AS slot_dom
           FROM chores
          WHERE repeat_type IN ('daily','weekly','monthly')
            AND parent_chore_id IS NULL
            AND repeat_stopped_at IS NULL
            AND deleted_at IS NULL
       ) t
      ORDER BY series_id, assigned_user_id, repeat_type, slot_days, slot_dom,
               created_at DESC, id DESC`
  );
  return rows;
}

// ── Top-up: ensure instances exist for today through today+6 ────────────────
async function ensureSpawnedToHorizon(template, days = HORIZON_DAYS) {
  if (!template.repeat_type || template.repeat_type === 'none') return 0;
  if (template.deleted_at) return 0;            // row is gone
  // NOT `status === 'paid'` — a paid root just means the kid did that day's chore.
  if (template.repeat_stopped_at) return 0; // "delete this and all future" — chain is dead

  const today = localMidnight();
  let spawned = 0;

  for (let d = 0; d < days; d++) {
    const targetDate = addDays(today, d);
    if (!scheduleIncludes(template, targetDate)) continue;

    // Template itself counts if its due_date matches.
    if (sameLocalDay(template.due_date, targetDate)) continue;

    // SERIES dedup: skip if any row in this chore's series already occupies this
    // date — INCLUDING deleted rows. A user-deleted instance means "don't recreate
    // this date," not "this date is empty." (Regression fixed 2026-07-17: excluding
    // status='deleted' here made every deletion get silently respawned by the next
    // horizon top-up — the "School keeps coming back" bug.)
    //
    // Keyed on series_id (migration 022), not assigned_user_id + task_name. The
    // string match was one of eight competing definitions of "same chore family"
    // and disagreed with the others — see 022_chore_series.sql.
    const { rows: existing } = await db.query(
      `SELECT 1 FROM chores
        WHERE series_id = $1
          AND due_date::date = $2::date
        LIMIT 1`,
      [template.series_id, targetDate]
    );
    if (existing.length) continue;

    const newDue = dueAtFor(template, targetDate);

    // Defense-in-depth (should never trigger post-022/post-2026-10 fix): a weekly
    // template's repeat_days should always be single-day. If it's ever multi-day
    // again, only the day matching the template's OWN slot continues this chain —
    // every other matching day gets its own independent root instead of being
    // chained under an unrelated weekday's template. Mirrors payments.js:457-458
    // (`parentId = (day === nextDow) ? tmpl.id : null`). Without this guard, a
    // corrupted multi-day root spawns every other weekday as its child, which
    // permanently excludes that weekday from getActiveTemplates() (parent_chore_id
    // IS NULL) the moment its tail is ever deleted — this is how Shower's Thursday
    // chain died forever on 2026-07-30.
    const isMultiDayWeekly = template.repeat_type === 'weekly' &&
      Array.isArray(template.repeat_days) && template.repeat_days.length > 1;
    const targetDow = targetDate.getDay();
    const ownDay = Array.isArray(template.repeat_days) && template.repeat_days.length
      ? Number(template.repeat_days[0]) : targetDow;
    const spawnParentId = isMultiDayWeekly && targetDow !== ownDay ? null : template.id;
    const spawnRepeatDays = isMultiDayWeekly ? [targetDow] : template.repeat_days;

    const { rows: newRows } = await db.query(
      `INSERT INTO chores (
         task_name, assigned_user_id, created_by_user_id, predefined_chore_id,
         base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
         status, due_date, deadline_enforced,
         repeat_type, repeat_days, repeat_day_of_month, repeat_time, repeat_interval, parent_chore_id,
         window_start, window_end, require_proof, ai_assisted, series_id, nag_interval_minutes, nag_escalate
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'assigned',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
       RETURNING id`,
      [
        template.task_name, template.assigned_user_id, template.created_by_user_id, template.predefined_chore_id,
        template.base_units, template.rate_per_unit, template.is_paid_chore, template.unpaid_reason, template.pay_immediately,
        newDue, template.deadline_enforced,
        template.repeat_type, spawnRepeatDays, template.repeat_day_of_month, template.repeat_time, template.repeat_interval, spawnParentId,
        template.window_start, template.window_end, template.require_proof, template.ai_assisted,
        // Instances inherit the series verbatim — never mint a new one here.
        template.series_id,
        template.nag_interval_minutes,
        template.nag_escalate
      ]
    );
    if (template.late_unpaid) {
      await db.query('UPDATE chores SET late_unpaid=TRUE WHERE id=$1', [newRows[0].id]);
    }
    spawned++;
    await sysLog('spawner', 'info',
      `Spawned ${template.task_name} for ${targetDate.toISOString().slice(0,10)} (template #${template.id} → instance #${newRows[0].id})`,
      newRows[0].id, { template_id: template.id, due_date: newDue });
  }
  return spawned;
}

// ── Cleanup: despawn past-due assigned chores per the rules ─────────────────
async function cleanupPastDue() {
  const now = config.getNow();

  // Rule 1: deadline_enforced=true past their due date — forfeit, soft-delete (status='deleted')
  const { rows: enforced } = await db.query(
    `SELECT id, task_name, due_date, parent_chore_id FROM chores
      WHERE status = 'assigned'
        AND deadline_enforced = TRUE
        AND due_date < $1
        -- A repeating chore's ROOT row is the schedule itself. Expiring or
        -- forfeiting it deletes every future occurrence of that weekday, silently
        -- and 7 days after the fact. It killed School Wed/Thu/Fri on 2026-08-20..22
        -- ("Lifetime expired: ... never completed within 7 days" — which was true of
        -- the chore and fatal to the schedule). Only spawned INSTANCES and one-off
        -- chores may be cleaned up here. Ending a series is repeat_stopped_at.
        AND NOT (parent_chore_id IS NULL AND repeat_type IN ('daily','weekly','monthly'))`,
    [now]
  );
  for (const c of enforced) {
    await db.query(
      `UPDATE chores SET status='deleted', deleted_at=NOW(), updated_at=NOW() WHERE id=$1`,
      [c.id]
    );
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type)
       VALUES ($1, 1, $2, 'delete_reason')`,
      [c.id, `Forfeit: deadline (${new Date(c.due_date).toISOString()}) passed without submission.`]
    );
    await logAction(c.id, null, 'System', 'forfeit', 'Deadline missed — chore forfeited');
    await sysLog('cleanup', 'info', `Forfeit ${c.task_name} (#${c.id}) — deadline_enforced past due`, c.id);
  }

  // Rule 2: anything past due longer than its lifetime — expired. Per-chore
  // `auto_remove_days` overrides the global LIFETIME_PAST_DUE_DAYS default when set
  // (e.g. a parent wants "tubby"/"shower" gone the day after due, not a week later).
  const { rows: expired } = await db.query(
    `SELECT id, task_name, due_date FROM chores
      WHERE status = 'assigned'
        AND due_date + (COALESCE(auto_remove_days, $2) * INTERVAL '1 day') < $1
        -- A repeating chore's ROOT row is the schedule itself. Expiring or
        -- forfeiting it deletes every future occurrence of that weekday, silently
        -- and 7 days after the fact. It killed School Wed/Thu/Fri on 2026-08-20..22
        -- ("Lifetime expired: ... never completed within 7 days" — which was true of
        -- the chore and fatal to the schedule). Only spawned INSTANCES and one-off
        -- chores may be cleaned up here. Ending a series is repeat_stopped_at.
        AND NOT (parent_chore_id IS NULL AND repeat_type IN ('daily','weekly','monthly'))`,
    [now, LIFETIME_PAST_DUE_DAYS]
  );
  for (const c of expired) {
    await db.query(
      `UPDATE chores SET status='deleted', deleted_at=NOW(), updated_at=NOW() WHERE id=$1`,
      [c.id]
    );
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type)
       VALUES ($1, 1, $2, 'delete_reason')`,
      [c.id, `Lifetime expired: chore was due ${new Date(c.due_date).toISOString().slice(0,10)} and was never completed within 7 days.`]
    );
    await logAction(c.id, null, 'System', 'expired', 'Lifetime expired (>7 days past due)');
    await sysLog('cleanup', 'info', `Expired ${c.task_name} (#${c.id}) — over 7 days past due`, c.id);
  }

  return { forfeit: enforced.length, expired: expired.length };
}

// ── End-of-day prereq sweep: convert approved-but-prereq-not-done to $0 ─────
// Runs at 00:00:01 looking back at "yesterday" — find approved chores whose due_date
// was yesterday but whose prereqs weren't completed by their own deadlines.
async function applyLinkedChoreOutcomes() {
  const now = config.getNow();
  const yesterday = addDays(localMidnight(now), -1);

  const { rows: candidates } = await db.query(
    `SELECT c.id, c.task_name, c.due_date, c.assigned_user_id, c.parent_chore_id, c.unpaid_reason, c.is_paid_chore
       FROM chores c
      WHERE c.status = 'approved'
        AND c.due_date::date = $1::date`,
    [yesterday]
  );

  let converted = 0;
  for (const chore of candidates) {
    const templateId = chore.parent_chore_id ?? chore.id;
    const { rows: prereqs } = await db.query(
      // ⚠️ rc.deleted_at IS NULL is load-bearing. chore_prerequisites rows survive a
      // soft-delete, so a deleted prereq is a requirement that can never be met — this
      // job would convert the chore to "$0, linked chore unpaid" forever. A deleted
      // prereq is not an unmet prereq; it is not a prereq. See CLAUDE.md.
      `SELECT cp.required_chore_id, rc.task_name, rc.repeat_type
         FROM chore_prerequisites cp
         JOIN chores rc ON rc.id = cp.required_chore_id
        WHERE rc.deleted_at IS NULL
          AND (cp.chore_id = $1 OR cp.chore_id = $2)`,
      [templateId, chore.id]
    );
    if (!prereqs.length) continue;

    const missing = [];
    const seenMissing = new Set();
    // Pull full prereq rows so we can check schedule_days
    const { rows: prFull } = prereqs.length
      ? await db.query(
          `SELECT id, task_name, repeat_type, repeat_days, repeat_day_of_month, series_id
             FROM chores WHERE id = ANY($1::int[])`,
          [prereqs.map(p => p.required_chore_id)])
      : { rows: [] };
      // ⚠️ PAY IS BASED ON SUBMIT TIME, NEVER APPROVAL TIME (owner rule, restated 2026-11-08).
      // A prereq the child SUBMITTED by the end of the due day is satisfied even if a
      // parent has not approved it yet. This sweep runs at midnight, so gating on
      // approved/paid zeroed Alex's School on Thu 11-05: bathroom submitted 22:00 the
      // same day, approved Fri 22:23, after the sweep. Cost her $1.
      const SATISFIED = `(status IN ('approved','paid')
               OR (status IN ('submitted','payment_adjusted') AND submitted_at IS NOT NULL
                   AND submitted_at < (due_date::date + 1)))`;
    for (const pr of prFull) {
      const isRepeating = pr.repeat_type && pr.repeat_type !== 'none';
      // Schedule-aware: if prereq's schedule excludes this date, skip ("I'm single today")
      if (isRepeating && !scheduleIncludes(pr, new Date(chore.due_date))) continue;
      let inst;
      if (isRepeating) {
        // Series-scoped (migration 022): `id = $1 OR parent_chore_id = $1` only
        // reached ONE weekday chain of a multi-day prereq, so on every other
        // weekday this found nothing and the chore was scored as "prereq missing".
        const { rows } = await db.query(
          `SELECT status FROM chores
            WHERE series_id = $1
              AND assigned_user_id = $2
              AND due_date::date = $3::date
              AND ${SATISFIED}
            LIMIT 1`,
          [pr.series_id, chore.assigned_user_id, chore.due_date]
        );
        inst = rows[0];
      } else {
        const { rows } = await db.query(
          `SELECT status FROM chores WHERE id = $1 AND ${SATISFIED} LIMIT 1`,
          [pr.id]
        );
        inst = rows[0];
      }
      if (!inst && !seenMissing.has(pr.task_name)) {
        seenMissing.add(pr.task_name);
        missing.push(pr.task_name);
      }
    }

    if (missing.length) {
      const reason = `Required chore${missing.length > 1 ? 's' : ''} not completed: ${missing.join(', ')}`;
      // Keep status='approved' (child gets credit), zero out payment via unpaid_reason + flip is_paid_chore
      // The payout cron uses is_paid_chore + unpaid_reason to decide $0 ledger entry.
      await db.query(
        `UPDATE chores SET unpaid_reason=$1, is_paid_chore=FALSE, updated_at=NOW() WHERE id=$2`,
        [reason, chore.id]
      );
      await db.query(
        `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type)
         VALUES ($1, 1, $2, 'comment')`,
        [chore.id, `NOT PAID — ${reason}`]
      );
      await logAction(chore.id, null, 'System', 'prereq_unpaid', reason);
      await sysLog('linked-sweep', 'info',
        `Hey retard, ${chore.task_name} (#${chore.id}) is paid $0 — ${reason}`,
        chore.id, { missing });
      converted++;
    }
  }
  return converted;
}

// ── Catch-up spawn: if a prereq's schedule says today but no instance exists ─
async function catchUpMissingPrereqs() {
  const today = localMidnight();
  const { rows: dueToday } = await db.query(
    `SELECT DISTINCT c.id, c.assigned_user_id, c.due_date, c.parent_chore_id
       FROM chores c
       JOIN chore_prerequisites cp
         ON cp.chore_id = c.id OR cp.chore_id = c.parent_chore_id
      WHERE c.status = 'assigned'
        AND c.due_date::date = $1::date`,
    [today]
  );

  let caught = 0;
  for (const chore of dueToday) {
    const templateId = chore.parent_chore_id ?? chore.id;
    const { rows: prereqs } = await db.query(
      // deleted prereqs must not be caught up — they no longer exist
      `SELECT rc.* FROM chore_prerequisites cp
         JOIN chores rc ON rc.id = cp.required_chore_id
        WHERE rc.deleted_at IS NULL
          AND cp.chore_id = $1`,
      [templateId]
    );
    for (const pr of prereqs) {
      if (!pr.repeat_type || pr.repeat_type === 'none') continue;
      if (!scheduleIncludes(pr, today)) continue;
      // Instance for today must exist — series-scoped (migration 022)
      const { rows: exists } = await db.query(
        `SELECT 1 FROM chores
          WHERE series_id = $1
            AND assigned_user_id = $2
            AND status <> 'deleted'
            AND due_date::date = $3::date
          LIMIT 1`,
        [pr.series_id, pr.assigned_user_id, today]
      );
      if (exists.length) continue;
      // Catch-up: spawn the missing prereq instance
      const spawned = await ensureSpawnedToHorizon(pr, 1);
      if (spawned) {
        caught++;
        await sysLog('logic-check', 'warn',
          `Hey retard, gemini'd the link — caught up missing prereq ${pr.task_name} (template #${pr.id}) for today`,
          pr.id);
      }
    }
  }
  return caught;
}

// ── Daily maintenance: 00:00:01 ─────────────────────────────────────────────
async function runDailyMaintenance() {
  await sysLog('spawner', 'info', '── Daily maintenance starting ──');
  try {
    // Sweep yesterday's outcomes first (so converted chores are visible in today's view)
    const converted = await applyLinkedChoreOutcomes();
    await sysLog('linked-sweep', 'info', `Converted ${converted} chores to $0 + reason`);

    // Cleanup past-due (forfeit + lifetime expiry)
    const cleanup = await cleanupPastDue();
    await sysLog('cleanup', 'info',
      `Cleanup: ${cleanup.forfeit} forfeit, ${cleanup.expired} lifetime-expired`);

    // Top up every active repeating template to +7 horizon
    const templates = await getActiveTemplates();
    let totalSpawned = 0;
    for (const t of templates) {
      try {
        totalSpawned += await ensureSpawnedToHorizon(t);
      } catch (err) {
        await sysLog('spawner', 'error',
          `Failed top-up for template #${t.id} (${t.task_name}): ${err.message}`,
          t.id, { stack: err.stack });
      }
    }
    await sysLog('spawner', 'info',
      `Top-up: ${totalSpawned} new instances across ${templates.length} templates`);
    await sysLog('spawner', 'info', '── Daily maintenance complete ──');
  } catch (err) {
    await sysLog('spawner', 'error', `Daily maintenance crashed: ${err.message}`, null, { stack: err.stack });
  }
}

// ── Logic check: 00:01:00 ───────────────────────────────────────────────────
async function runLogicCheck() {
  await sysLog('logic-check', 'info', '── Logic check starting ──');
  try {
    // 1) Verify spawning happened: every active template should have today's instance
    //    (if its schedule says so).
    const today = localMidnight();
    const templates = await getActiveTemplates();
    let missingCount = 0;
    for (const t of templates) {
      if (!scheduleIncludes(t, today)) continue;
      // Deleted rows count as "handled" — a deletion is a deliberate cancellation of
      // that date, not a gap to backfill. See dedup note in ensureSpawnedToHorizon.
      const { rows } = await db.query(
        `SELECT 1 FROM chores
          WHERE series_id = $1
            AND assigned_user_id = $2
            AND due_date::date = $3::date
          LIMIT 1`,
        [t.series_id, t.assigned_user_id, today]
      );
      if (!rows.length) {
        missingCount++;
        await sysLog('logic-check', 'warn',
          `Template #${t.id} (${t.task_name}) missing today's instance — re-spawning`, t.id);
        await ensureSpawnedToHorizon(t, 1);
      }
    }
    // 2) Catch-up missing prereqs
    const caught = await catchUpMissingPrereqs();
    await sysLog('logic-check', 'info',
      `Logic check done: ${missingCount} re-spawned, ${caught} prereqs caught up`);
  } catch (err) {
    await sysLog('logic-check', 'error', `Logic check crashed: ${err.message}`, null, { stack: err.stack });
  }
}

// ── Verification: 01:00:00 — re-verify the 00:01:00 fixes ───────────────────
async function runVerificationCheck() {
  await sysLog('verify', 'info', '── Verification check starting ──');
  try {
    const today = localMidnight();
    const templates = await getActiveTemplates();
    let stillBroken = 0;
    for (const t of templates) {
      if (!scheduleIncludes(t, today)) continue;
      const { rows } = await db.query(
        `SELECT 1 FROM chores
          WHERE series_id = $1
            AND assigned_user_id = $2
            AND due_date::date = $3::date
          LIMIT 1`,
        [t.series_id, t.assigned_user_id, today]
      );
      if (!rows.length) {
        stillBroken++;
        await sysLog('verify', 'error',
          `STILL MISSING after logic-check: template #${t.id} (${t.task_name}) — investigate`,
          t.id);
      }
    }
    if (!stillBroken) {
      await sysLog('verify', 'info', 'All templates have today\'s instance ✓');
    }
  } catch (err) {
    await sysLog('verify', 'error', `Verification crashed: ${err.message}`, null, { stack: err.stack });
  }
}

// ── Cron registration ───────────────────────────────────────────────────────
// node-cron uses 6-field syntax with seconds when first field is parsed as such.
// We use 5-field; second offset is implicit (run within first second of the minute).
cron.schedule('0 0 * * *', () => { runDailyMaintenance(); });   // 00:00:00
cron.schedule('1 0 * * *', () => { runLogicCheck(); });          // 00:01:00
cron.schedule('0 1 * * *', () => { runVerificationCheck(); });   // 01:00:00

module.exports = {
  getActiveTemplates,
  ensureSpawnedToHorizon,
  cleanupPastDue,
  applyLinkedChoreOutcomes,
  catchUpMissingPrereqs,
  runDailyMaintenance,
  runLogicCheck,
  runVerificationCheck,
  scheduleIncludes,
};
