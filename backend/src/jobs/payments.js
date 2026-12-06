/**
 * Payment cron jobs:
 * 1. Weekly payout (Friday 23:59) — regular chores
 * 2. Hourly payout — "pay_immediately" chores
 * 3. Daily cleanup — delete paid chores older than retention period
 * 4. Repeating chore spawner — runs every minute, checks for due repeating chores
 */

const cron = require('node-cron');
const db = require('../db');
const config = require('../config');
const { logAction } = require('../utils/audit');
const { sendNotificationToUser } = require('../utils/notifications');

// Returns true when a chore's submission window has closed for its due date.
// Mirrors the child-side window check in chores.js POST /:id/submit so that
// payout-time prereq evaluation matches what the child actually experienced.
function isWindowClosed(chore, now) {
  if (!chore.due_date) return false;
  const d = new Date(chore.due_date);
  const dueDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (today > dueDay) return true;
  if (today.getTime() === dueDay.getTime() && chore.window_end) {
    const toMins = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const endMins = toMins(chore.window_end);
    const startMins = chore.window_start ? toMins(chore.window_start) : 0;
    if (endMins < startMins) {
      // overnight window — closed only when outside both halves
      return !(nowMins >= startMins || nowMins <= endMins);
    }
    return nowMins > endMins;
  }
  return false;
}

// Family-wide fallback payday for any user with no personal preferred_payday
// override — set via Settings (admin) → PUT /api/admin/default-payday, stored
// in app_settings so it's a real server-side value instead of the old
// Settings-tab control, which only wrote to one browser's localStorage and
// never reached the server at all.
async function getDefaultPaydayDow() {
  try {
    const { rows } = await db.query("SELECT value FROM app_settings WHERE key='default_payday'");
    if (rows.length && rows[0].value !== null) return rows[0].value;
  } catch {}
  return config.PAYDAY_DOW;
}

// ── Weekly Payout (nightly 23:59 — pays each user on their preferred_payday) ──
// Runs EVERY night on purpose. runPayout() below filters to the users whose
// preferred_payday === todayDow, so the job must actually execute on those days.
// This was '59 23 * * 5' (Friday only) until 2026-08-15, which meant todayDow was
// always 5 and any user with a non-Friday payday was NEVER paid — their approved
// chores just accumulated, silently, with nothing logged. (audit F-01.)
// ⚠️ Do not narrow this back to a single weekday.
cron.schedule('59 23 * * *', async () => {
  const todayDow = config.getNow().getDay(); // 0=Sun … 6=Sat
  console.log('[CRON] Running weekly payout (DOW=' + todayDow + ')...');
  await runPayout(false, todayDow);
});

// ── Immediate Payout (every hour) ───────────────────────────────────────────
cron.schedule('0 * * * *', async () => {
  console.log('[CRON] Running immediate payout...');
  await runPayout(true);
});

// ── Daily Cleanup (midnight) ─────────────────────────────────────────────────
async function cleanupOldPaidChores() {
  {
    const retentionDate = config.getNow();
    retentionDate.setDate(retentionDate.getDate() - config.PAID_CHORE_RETENTION_DAYS);

    // ⚠️ Two exclusions, both load-bearing (added 2026-08-29):
    //
    // 1. A repeating chore's ROOT row is the schedule template. Hard-deleting it
    //    destroys every future occurrence — the same "status kills the schedule"
    //    bug that wiped out every repeating chore in the app. Templates are retired
    //    with repeat_stopped_at, never by retention.
    // 2. Any row with children. chores_parent_chore_id_fkey has no ON DELETE, so
    //    deleting a parent throws — and because this loop had no per-row try/catch,
    //    ONE such row aborted the entire cleanup. Chore #881 (School, 4 children)
    //    sat at the front of the queue and this job threw
    //    "violates foreign key constraint chores_parent_chore_id_fkey" every night
    //    for months. Nothing was ever reaped.
    const { rows } = await db.query(
      `SELECT c.id FROM chores c
        WHERE c.status='paid' AND c.paid_at < $1
          AND NOT (c.parent_chore_id IS NULL
                   AND c.repeat_type IN ('daily','weekly','monthly'))
          AND NOT EXISTS (SELECT 1 FROM chores k WHERE k.parent_chore_id = c.id)`,
      [retentionDate]
    );

    let deleted = 0;
    for (const row of rows) {
      // Per-row guard: one undeletable chore must never abort the whole sweep.
      try {
        await db.query('DELETE FROM chores WHERE id=$1', [row.id]);
        deleted++;
      } catch (rowErr) {
        console.error(`[CRON] Cleanup: could not delete chore #${row.id}:`, rowErr.message);
      }
    }

    if (deleted) console.log(`[CRON] Deleted ${deleted} old paid chores`);
    return deleted;
  }
}

cron.schedule('0 0 * * *', async () => {
  console.log('[CRON] Running paid chore cleanup...');
  try {
    await cleanupOldPaidChores();
  } catch (err) {
    console.error('[CRON] Cleanup error:', err);
  }
});

// ── Release Scheduled Chores (every minute) ──────────────────────────────────
// Flips status='scheduled' → 'assigned' when release_after <= NOW()
cron.schedule('* * * * *', async () => {
  try {
    const { rows } = await db.query(
      `UPDATE chores SET status='assigned', updated_at=NOW()
        WHERE status='scheduled' AND release_after IS NOT NULL AND release_after <= NOW()
        RETURNING id, task_name, assigned_user_id`
    );
    for (const c of rows) {
      await logAction(c.id, null, 'System', 'released', 'Chore released after sleep schedule');
      await sendNotificationToUser(c.assigned_user_id, {
        title: '📋 New Chore Assigned',
        body: c.task_name,
        tag: `chore-assigned-${c.id}`,
        data: { choreId: c.id, type: 'chore_assigned' },
      });
    }
  } catch (err) {
    console.error('[CRON] Release scheduled chores error:', err);
  }
});

// ── Spawning consolidated into jobs/spawnerOverhaul.js (2026-07-17) ──────────
// This file used to run TWO of its own automatic spawn crons here (weekly Saturday
// 00:00, daily/monthly 6am), plus chores.js had a third spawn-on-submit path, plus
// spawnerOverhaul.js ran a fourth. All four decided independently whether to create
// the next instance, and none of them treated a user-deleted instance as final — the
// direct cause of repeating chores (e.g. "School") coming back after every deletion.
// spawnerOverhaul.js is now the single spawn authority (00:00/00:01/01:00 daily,
// local-time-correct, with a fixed dedup that respects deletions). The functions below
// (runWeeklyChoreSpawner, spawnNextInstance, runRepeatJob) are kept only for admin.js's
// manual trigger-job dispatcher (dev/testing) — they no longer run automatically.
// Do not re-add a cron.schedule() call here; extend spawnerOverhaul.js instead.

// ── Helpers ──────────────────────────────────────────────────────────────────

// forceAll=true → pay every approved chore regardless of preferred_payday (used by manual admin trigger)
async function runPayout(immediateOnly, todayDow, forceAll = false) {
  try {
    const defaultDow = (immediateOnly || forceAll) ? null : await getDefaultPaydayDow();
    const whereExtra = immediateOnly ? 'AND c.pay_immediately = TRUE' : 'AND c.pay_immediately = FALSE';
    const { rows: chores } = await db.query(
      `SELECT c.*, u.name AS child_name, u.preferred_payday
         FROM chores c
         JOIN users u ON u.id = c.assigned_user_id
        WHERE c.status = 'approved' AND c.is_paid_chore = TRUE ${whereExtra}`
    );

    // For weekly payouts, only pay users whose payday matches today (unless forced)
    const payable = immediateOnly || forceAll
      ? chores
      : chores.filter(c => (c.preferred_payday !== null ? c.preferred_payday : defaultDow) === todayDow);

    for (const chore of payable) {
      // Prerequisite check — for each prereq of this chore, look up the same-date
      // instance for the same user. If a prereq is unfinished but its window is
      // still open, DEFER this chore (skip this run). If a prereq is unfinished
      // and its window has closed (or no same-date instance exists), pay $0 with
      // an explanation. Bundle satisfied → pay normally.
      // Prereq links may be attached to any row of this chore's series (the
      // template, a sibling weekday chain, or the instance itself) — match on
      // series_id so all of them are found. Migration 022.
      // ⚠️ Both queries below MUST filter `deleted_at IS NULL`. chore_prerequisites
      // rows survive a soft-delete (the FK only cascades on a hard DELETE), so a
      // deleted prereq can never reach approved/paid — it falls through to the
      // prereqMissing branch and force-pays $0, permanently, with no retry. This
      // silently stiffed Alex on 16 chores ($11.25, back-paid 2026-08-23) because
      // Shower/Feedo Doggo/Vitamins/Brush Teeth had been deleted months earlier.
      const choreTemplateId = chore.parent_chore_id ?? chore.id;
      const { rows: prereqLinks } = await db.query(
        `SELECT DISTINCT cp.required_chore_id
           FROM chore_prerequisites cp
           JOIN chores rc ON rc.id = cp.required_chore_id
          WHERE rc.deleted_at IS NULL
            AND (cp.chore_id = $1 OR cp.chore_id = $2
             OR cp.chore_id IN (SELECT id FROM chores WHERE series_id = $3))`,
        [choreTemplateId, chore.id, chore.series_id]
      );

      let prereqDefer = false;
      const prereqMissing = [];
      const nowForCheck = config.getNow();

      for (const { required_chore_id } of prereqLinks) {
        // Series-scoped: `id = $1 OR parent_chore_id = $1` only reached ONE
        // weekday chain of a multi-day prereq, so on every other weekday this
        // found nothing, fell into the !prereqRows.length branch, and paid $0.
        const { rows: prereqRows } = await db.query(`
          SELECT id, task_name, status, due_date, submitted_at, window_start, window_end, deadline_enforced
            FROM chores
           WHERE series_id = (SELECT series_id FROM chores WHERE id = $1)
             AND assigned_user_id = $2
             AND due_date::date = $3::date
             AND deleted_at IS NULL
           ORDER BY due_date DESC LIMIT 1
        `, [required_chore_id, chore.assigned_user_id, chore.due_date]);

        if (!prereqRows.length) {
          // NOT a refusal, and NOT the child's fault: there is simply no live prereq
          // instance for this date. Two ways to land here, both blameless:
          //   1. the prereq never spawned. The dead-spawner week (fixed 2026-08-29)
          //      left Feedo Doggo and Shower with ZERO instances for Aug 24-28, so
          //      Alex's School was gated on chores she was never given.
          //   2. the instance was soft-deleted, so the deleted_at filter above hides
          //      it. This is the exact case the trap comment at the top warns about;
          //      filtering the LINK query was not enough to close it.
          // Either way the old code pushed onto prereqMissing, which force-pays $0 AND
          // stamps the chore 'paid', so it never retries. That cost Alex $5.00 on
          // School (2026-08-30) and $11.25 earlier the same way.
          // Do NOT change this back to prereqMissing.push(). A prereq the child was
          // never given cannot gate the child's pay. A prereq that EXISTS and was left
          // undone still blocks payment - that path is untouched, below.
          const { rows: tmplRow } = await db.query(
            'SELECT task_name FROM chores WHERE id = $1',
            [required_chore_id]
          );
          const missingName = tmplRow[0]?.task_name || ('#' + required_chore_id);
          console.log(`[CRON] Chore ${chore.id} (${chore.task_name}): prereq ${missingName} has no live instance for this due date - treating as not applicable, not as unmet`);
          continue;
        }

        const prereq = prereqRows[0];
        if (['approved', 'paid'].includes(prereq.status)) continue;
        // ⚠️ PAY IS BASED ON SUBMIT TIME, NEVER APPROVAL TIME (owner rule, 2026-11-08).
        // A prereq submitted by the end of its due day counts even if not yet approved.
        if (['submitted', 'payment_adjusted'].includes(prereq.status) && prereq.submitted_at) {
          const d = new Date(prereq.due_date);
          const endOfDueDay = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);   // local, never UTC
          if (new Date(prereq.submitted_at) < endOfDueDay) continue;
        }

        if (!isWindowClosed(prereq, nowForCheck)) {
          prereqDefer = true;
          console.log(`[CRON] Deferring chore ${chore.id} (${chore.task_name}) — prereq ${prereq.task_name} still has open window`);
          break;
        }
        prereqMissing.push(prereq.task_name);
      }

      if (prereqDefer) continue;

      if (prereqMissing.length) {
        const zeroDesc = `Linked chore unpaid: ${prereqMissing.join(', ')} not completed`;
        // Status guard + transaction: only one concurrent run can flip
        // approved→paid; the ledger row commits atomically with it (2026-07-11 audit).
        const claimed = await db.withTransaction(async (client) => {
          const { rowCount } = await client.query(
            `UPDATE chores SET status='paid', paid_at=NOW(), updated_at=NOW()
              WHERE id=$1 AND status='approved'`,
            [chore.id]
          );
          if (!rowCount) return false;
          await client.query(
            `INSERT INTO bank_transactions
               (user_id, chore_id, amount, transaction_type, description, status, created_by_user_id, approved_by_user_id, approved_at, auto_approved)
             VALUES ($1,$2,0,'earnings',$3,'approved',NULL,NULL,NOW(),TRUE)`,
            [chore.assigned_user_id, chore.id, zeroDesc]
          );
          return true;
        });
        if (!claimed) continue; // another run already paid this chore
        await logAction(chore.id, null, 'System', 'paid_out', zeroDesc);
        await sendNotificationToUser(chore.assigned_user_id, {
          title: 'Linked chore unpaid',
          body: `${chore.task_name}: ${prereqMissing.join(', ')} was not completed`,
          tag: `unpaid-${chore.id}`,
          data: { choreId: chore.id, type: 'linked_chore_unpaid' },
        });
        console.log(`[CRON] Chore ${chore.id} (${chore.task_name}) paid $0 — missing prereqs: ${prereqMissing.join(', ')}`);
        continue;
      }

      // Honor adjusted_units if a parent adjusted the payment — otherwise the
      // payout would use the original base_units and overpay (fixed 2026-04-08:
      // a half-mowed lawn paid $15 instead of $7.50).
      const units = chore.adjusted_units != null
        ? parseFloat(chore.adjusted_units)
        : parseFloat(chore.base_units);
      // Per-chore toggle (2026-11-06): submitted after the window end on the due day
      // AND the chore has late_unpaid -> $0. The ledger row is still written.
      const lateZero = !!(chore.late_unpaid && chore.submitted_late);
      const amount = lateZero ? 0 : units * parseFloat(chore.rate_per_unit);

      // Status guard + transaction: `AND status='approved'` makes overlapping
      // runs (cron + manual trigger-job) idempotent — only one claims the chore.
      // Balance credit and ledger row commit atomically with it (2026-07-11 audit:
      // crash between these queries used to credit money with no transaction record).
      const claimed = await db.withTransaction(async (client) => {
        const { rowCount } = await client.query(
          `UPDATE chores SET status='paid', paid_at=NOW(), updated_at=NOW()
            WHERE id=$1 AND status='approved'`,
          [chore.id]
        );
        if (!rowCount) return false;

        // Update bank balance (includes total_earned tracking)
        await client.query(
          `INSERT INTO bank_balances (user_id, balance, total_earned, total_spent, last_updated)
           VALUES ($1, $2, $2, 0, NOW())
           ON CONFLICT (user_id) DO UPDATE SET
             balance      = bank_balances.balance + $2,
             total_earned = bank_balances.total_earned + $2,
             last_updated = NOW()`,
          [chore.assigned_user_id, amount]
        );

        // Record transaction (new schema: type=earnings, status=approved)
        await client.query(
          `INSERT INTO bank_transactions
             (user_id, chore_id, amount, transaction_type, description, status, created_by_user_id, approved_by_user_id, approved_at, auto_approved)
           VALUES ($1,$2,$3,'earnings',$4,'approved',NULL,NULL,NOW(),TRUE)`,
          [chore.assigned_user_id, chore.id, amount,
           lateZero
             ? `Late submission unpaid: ${chore.task_name}`
             : `Paid for: ${chore.task_name}${immediateOnly ? ' (Immediate)' : ''}`]
        );
        return true;
      });
      if (!claimed) continue; // another run already paid this chore

      const desc = `System Paid Out ${config.CURRENCY_SYMBOL}${amount.toFixed(2)}${immediateOnly ? ' (Immediate)' : ''}`;
      await logAction(chore.id, null, 'System', 'paid_out', desc);

      // Get new balance for notification
      const { rows: balRows } = await db.query('SELECT balance FROM bank_balances WHERE user_id=$1', [chore.assigned_user_id]);
      const newBalance = balRows.length ? parseFloat(balRows[0].balance).toFixed(2) : amount.toFixed(2);

      await sendNotificationToUser(chore.assigned_user_id, {
        title: "You've Been Paid!",
        body: `${config.CURRENCY_SYMBOL}${amount.toFixed(2)} for ${chore.task_name} - New balance: ${config.CURRENCY_SYMBOL}${newBalance}`,
        tag: `paid-${chore.id}`,
        data: { choreId: chore.id, type: 'payment_received', amount },
        actions: [{ action: 'open', title: 'View Bank' }],
      });

      console.log(`[CRON] Paid ${config.CURRENCY_SYMBOL}${amount} to user ${chore.assigned_user_id} for chore ${chore.id}`);
    }

    // Close out non-monetary approved chores for all users being paid today
    // (independent of whether they also had monetary chores)
    if (!immediateOnly) {
      const { rows: nonMonetary } = await db.query(
        `SELECT c.*, u.preferred_payday
           FROM chores c
           JOIN users u ON u.id = c.assigned_user_id
          WHERE c.status = 'approved' AND c.is_paid_chore = FALSE AND c.pay_immediately = FALSE`
      );

      const nonMonetaryPayable = forceAll
        ? nonMonetary
        : nonMonetary.filter(c =>
            (c.preferred_payday !== null ? c.preferred_payday : defaultDow) === todayDow
          );

      for (const chore of nonMonetaryPayable) {
        // Same status-guard + transaction pattern as the monetary path above —
        // this loop was missing it, which could mark a chore paid with no ledger
        // row if the process died between the two queries (2026-07-11 audit gap).
        const claimed = await db.withTransaction(async (client) => {
          const { rowCount } = await client.query(
            `UPDATE chores SET status='paid', paid_at=NOW(), updated_at=NOW() WHERE id=$1 AND status='approved'`,
            [chore.id]
          );
          if (!rowCount) return false;
          await client.query(
            `INSERT INTO bank_transactions
               (user_id, chore_id, amount, transaction_type, description, status, created_by_user_id, approved_by_user_id, approved_at, auto_approved)
             VALUES ($1,$2,0,'earnings',$3,'approved',NULL,NULL,NOW(),TRUE)`,
            [chore.assigned_user_id, chore.id, `Completed: ${chore.task_name}`]
          );
          return true;
        });
        if (!claimed) continue;

        await logAction(chore.id, null, 'System', 'paid_out', 'Marked complete (non-monetary)');
      }

      if (nonMonetaryPayable.length > 0) {
        console.log(`[CRON] Closed out ${nonMonetaryPayable.length} non-monetary chores`);
      }
    }
  } catch (err) {
    console.error('[CRON] Payout error:', err);
  }
}

async function processRepeatingChore(tmpl) {
  const now = config.getNow();
  if (!tmpl.due_date) return;

  const dueDate = new Date(tmpl.due_date);
  if (dueDate > now) return; // Not due yet

  // Always spawn the next instance regardless of whether the prior was completed.
  // The old instance stays in whatever status it's in (assigned/submitted/approved).
  await spawnNextInstance(tmpl);
}

/**
 * Spawn the next instance(s) of a repeating chore.
 *
 * Weekly + multi-day (repeat_days.length > 1):
 *   Spawns one independent chain per selected weekday in the same ISO week as nextDue.
 *   The same-day chain keeps parent_chore_id=tmpl.id for continuity; other days are
 *   new roots (parent_chore_id=null). Deduplicates against existing non-paid chores.
 *
 * Weekly + single-day / daily / monthly:
 *   Spawns one chore as before.
 */
async function spawnNextInstance(tmplIn) {
  // Re-fetch from DB to avoid using stale in-memory values (e.g. rate edited after job fetched templates)
  const { rows: [tmpl] } = await db.query('SELECT * FROM chores WHERE id=$1', [tmplIn.id]);
  if (!tmpl) return;
  if (tmpl.status === 'deleted' || tmpl.repeat_stopped_at) return; // chain is dead — see spawnerOverhaul.js
  let nextDue = computeNextDue(tmpl);
  if (!nextDue) return;

  // ⚠️ NEVER spawn a past-dated chore. If the template's due_date is weeks old
  // (e.g. chore was paused, server was down, or root was never advanced),
  // advance by intervals until nextDue >= today.
  const today = new Date(config.getNow());
  today.setHours(0, 0, 0, 0); // local midnight — see computeNextDue trap comment
  while (nextDue < today) {
    nextDue = computeNextDue({ ...tmpl, due_date: nextDue });
    if (!nextDue) return;
  }

  const isMultiDayWeekly = tmpl.repeat_type === 'weekly' &&
    Array.isArray(tmpl.repeat_days) && tmpl.repeat_days.length > 1;

  if (isMultiDayWeekly) {
    // Anchor to Monday of nextDue's week so all days land in the right week
    // regardless of which day's chain triggered the spawn.
    const nextDow = nextDue.getDay(); // 0=Sun..6=Sat — LOCAL, never getUTCDay()
    const daysToMon = nextDow === 0 ? 6 : nextDow - 1;
    const weekMon = new Date(nextDue);
    weekMon.setDate(nextDue.getDate() - daysToMon);

    for (const day of tmpl.repeat_days) {
      const daysFromMon = day === 0 ? 6 : day - 1; // Mon=0 .. Sun=6
      const dayDue = new Date(weekMon);
      dayDue.setDate(weekMon.getDate() + daysFromMon);

      // Dedup: skip if a chore already exists on this date — INCLUDING deleted ones.
      // A user-deleted instance means "don't recreate this date," matching
      // spawnerOverhaul.js's dedup (this manual/admin-only path used to disagree
      // with it, which could resurrect a deleted chore if an admin ran it — 2026-07-17).
      const { rows: dup } = await db.query(
        `SELECT id FROM chores
          WHERE series_id=$1
            AND due_date::date = $2::date
            AND status <> 'paid'
          LIMIT 1`,
        [tmpl.series_id, dayDue]
      );
      if (dup.length) {
        console.log(`[REPEAT] Dup skip "${tmpl.task_name}" DOW ${day} ${dayDue.toISOString().slice(0,10)}`);
        continue;
      }

      // Same-day chain continues with parent link; other days start independent roots
      const parentId = (day === nextDow) ? tmpl.id : null;

      await db.query(
        `INSERT INTO chores
           (task_name, assigned_user_id, created_by_user_id, predefined_chore_id,
            base_units, rate_per_unit, is_paid_chore, pay_immediately,
            due_date, repeat_type, repeat_days, repeat_day_of_month, repeat_time,
            window_start, window_end, parent_chore_id, series_id, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'assigned')`,
        [
          tmpl.task_name, tmpl.assigned_user_id, tmpl.created_by_user_id,
          tmpl.predefined_chore_id, tmpl.base_units, tmpl.rate_per_unit,
          tmpl.is_paid_chore, tmpl.pay_immediately,
          dayDue, 'weekly', [day], null, tmpl.repeat_time,
          tmpl.window_start || null, tmpl.window_end || null,
          parentId,
          // Sibling weekday chains stay in the SAME series as their template.
          tmpl.series_id,
        ]
      );
      console.log(`[REPEAT] Spawned "${tmpl.task_name}" DOW ${day} due ${dayDue.toISOString().slice(0,10)}`);
    }
  } else {
    // Single-day chain (daily / monthly / single-day weekly): one chore, same chain.
    // Same "deleted counts as handled" fix as the multi-day branch above.
    const { rows: dup } = await db.query(
      `SELECT id FROM chores
        WHERE series_id=$1
          AND due_date::date = $2::date
          AND status <> 'paid'
        LIMIT 1`,
      [tmpl.series_id, nextDue]
    );
    if (dup.length) {
      // Advance template to the dup date so next run spawns the correct following date
      await db.query(`UPDATE chores SET due_date=$1 WHERE id=$2`, [nextDue, tmpl.id]);
      console.log(`[REPEAT] Dup skip "${tmpl.task_name}" due ${nextDue.toISOString().slice(0,10)} — template advanced`);
      return;
    }
    await db.query(
      `INSERT INTO chores
         (task_name, assigned_user_id, created_by_user_id, predefined_chore_id,
          base_units, rate_per_unit, is_paid_chore, pay_immediately,
          due_date, repeat_type, repeat_days, repeat_day_of_month, repeat_time,
          window_start, window_end, parent_chore_id, series_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'assigned')`,
      [
        tmpl.task_name, tmpl.assigned_user_id, tmpl.created_by_user_id,
        tmpl.predefined_chore_id, tmpl.base_units, tmpl.rate_per_unit,
        tmpl.is_paid_chore, tmpl.pay_immediately,
        nextDue, tmpl.repeat_type,
        tmpl.repeat_type === 'weekly' ? [nextDue.getDay()] : tmpl.repeat_days,
        tmpl.repeat_day_of_month, tmpl.repeat_time,
        tmpl.window_start || null, tmpl.window_end || null,
        tmpl.id,
        // Instances inherit the series verbatim — never mint a new one here.
        tmpl.series_id,
      ]
    );
    console.log(`[REPEAT] Spawned next instance of "${tmpl.task_name}" due ${nextDue.toISOString()}`);
  }
}

/**
 * Spawn next week's instances for all weekly repeating chores.
 * Runs Friday at 5:05pm (after payday). Finds every weekly chore at the
 * frontier — no pending/active child — and spawns its next occurrence.
 */
async function runWeeklyChoreSpawner() {
  try {
    const { rows } = await db.query(
      `SELECT c.* FROM chores c
        WHERE c.repeat_type = 'weekly'
          AND c.status NOT IN ('deleted')
          AND c.repeat_stopped_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM chores child
             WHERE child.parent_chore_id = c.id
               AND child.status <> 'paid'
          )`
    );

    const now = config.getNow();
    let spawned = 0;
    for (const chore of rows) {
      // ⚠️ REGRESSION TRAP: spawnNextInstance now advances past-dated results to
      // today-or-later internally, so a stale frontier chore will spawn the correct
      // next future date rather than a weeks-old one. Just let it run.
      // Old comment: used to skip here — but that left stale chores stuck forever.
      await spawnNextInstance(chore);
      spawned++;
    }
    console.log(`[CRON] Weekly spawn — ${rows.length} frontier chore(s) found, ${spawned} spawned`);
    return { templates: rows.length, spawned };
  } catch (err) {
    console.error('[CRON] Weekly chore spawner error:', err);
    return { error: err.message };
  }
}

/**
 * Compute the next due date for a repeating chore.
 * Supports:
 *   daily   — +1 day from current due_date
 *   weekly  — +7 days (repeat_days[] used for initial scheduling only)
 *   monthly — repeat_days[] can hold multiple days of month (e.g. [14, 28])
 *             Finds next day in same month, wraps to next month when exhausted.
 *             Falls back to repeat_day_of_month (legacy) if repeat_days is empty.
 */
function computeNextDue(tmpl) {
  // ⚠️ REGRESSION TRAP — this function used UTC methods until 2026-08-15 (audit F-10),
  // justified by a comment claiming "dates stored as UTC midnight". That was FALSE:
  // due_date is TIMESTAMPTZ and only 130 of 330 production rows sit at 00:00 UTC —
  // the rest carry real times (19:35, 23:00, 14:00). 173 of 330 rows (52%) fall on a
  // DIFFERENT calendar day in UTC than in local time, so getUTCDate() returned the
  // wrong day-of-month for half the data.
  // This is the day-of-week/day-of-month bug class that has regressed 4×.
  // Use getDate()/setDate() — local-anchored — exactly as spawnerOverhaul.js does.
  // NEVER reintroduce getUTCDate()/getUTCDay()/setUTCDate() here. See CLAUDE.md.
  const base = tmpl.due_date ? new Date(tmpl.due_date) : config.getNow();

  if (tmpl.repeat_type === 'daily') {
    const next = new Date(base);
    next.setDate(next.getDate() + 1);
    return next;
  }

  if (tmpl.repeat_type === 'weekly') {
    const next = new Date(base);
    next.setDate(next.getDate() + 7);
    return next;
  }

  if (tmpl.repeat_type === 'monthly') {
    const interval = parseInt(tmpl.repeat_interval) || 1;
    const days = (Array.isArray(tmpl.repeat_days) && tmpl.repeat_days.length > 0)
      ? tmpl.repeat_days.map(Number).sort((a, b) => a - b)
      : [tmpl.repeat_day_of_month || base.getDate()];

    const currentDay = base.getDate();

    // For interval=1, we can advance to later day-of-month within same month
    // For multi-month intervals, always jump forward by interval months
    if (interval === 1) {
      const nextInMonth = days.find(d => d > currentDay);
      if (nextInMonth) {
        const next = new Date(base);
        next.setDate(nextInMonth);
        return next;
      }
    }

    const next = new Date(base);
    next.setMonth(next.getMonth() + interval);
    next.setDate(days[0]);
    return next;
  }

  return null;
}

// Export job runners for manual trigger via admin API
async function runRepeatJob() {
  const { rows: templates } = await db.query(
    `SELECT * FROM chores WHERE repeat_type <> 'none' AND parent_chore_id IS NULL AND status <> 'deleted' AND repeat_stopped_at IS NULL`
  );
  let spawned = 0;
  for (const tmpl of templates) {
    const before = await db.query(`SELECT due_date FROM chores WHERE id=$1`, [tmpl.id]);
    await processRepeatingChore(tmpl);
    const after = await db.query(`SELECT due_date FROM chores WHERE id=$1`, [tmpl.id]);
    if (before.rows[0]?.due_date?.toString() !== after.rows[0]?.due_date?.toString()) spawned++;
  }
  return { templates: templates.length, spawned };
}

module.exports = { runPayoutJob: runPayout, runRepeatJob, runWeeklyChoreSpawner, spawnNextInstance, computeNextDue, cleanupOldPaidChores, getDefaultPaydayDow };
