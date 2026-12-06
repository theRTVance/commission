/**
 * Overdue notification job — runs every hour.
 * Sends reminders to children about overdue chores.
 * For deadline-enforced chores: self-deletes (forfeits) once the effective deadline passes.
 *
 * Effective deadline:
 *   - No window  → due_date timestamp
 *   - window_end → due_date's calendar day (UTC) at window_end local time
 *     e.g. due_date=2026-03-21 UTC midnight, window_end="21:00" → Mar 21 9 PM local
 */

const cron = require('node-cron');
const db = require('../db');
const config = require('../config');
const { sendNotificationToUser } = require('../utils/notifications');
const { logAction } = require('../utils/audit');

/**
 * Returns the effective deadline for a chore.
 * Uses UTC year/month/date from due_date so the calendar day is timezone-safe,
 * then applies window_end as local-time hours/minutes.
 */
function effectiveDeadline(chore) {
  if (chore.window_end) {
    const d = new Date(chore.due_date);
    // window_end comes from PostgreSQL TIME as "HH:MM:SS" or "HH:MM"
    const [h, m] = String(chore.window_end).split(':').map(Number);
    // Build local-time date using the UTC calendar day from due_date
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, 0, 0);
  }
  return new Date(chore.due_date);
}

async function processOverdueChores(rows, now) {
  for (const chore of rows) {
    const deadline = effectiveDeadline(chore);

    if (chore.deadline_enforced && deadline <= now) {
      // Window has closed — forfeit: self-delete, pay is lost
      await db.query(
        `UPDATE chores SET status='deleted', deleted_at=NOW(), updated_at=NOW() WHERE id=$1`,
        [chore.id]
      );
      await logAction(chore.id, null, 'System', 'deleted', 'Deadline missed — task forfeited');
      console.log(`[CRON] Forfeited overdue chore #${chore.id} "${chore.task_name}" (deadline ${deadline.toISOString()})`);
      continue;
    }

    // Send late notification for all overdue chores, including deadline-enforced ones
    // whose window hasn't closed yet (they're late but still have time to submit)
    await sendNotificationToUser(chore.assigned_user_id, {
      title: `Overdue: ${chore.task_name}`,
      // ⚠️ Only paid chores advertise pay (2026-11-22): unpaid chores keep a default $1 rate_per_unit, so this used to say "Pay: $1.00" on chores that pay nothing.
      body: chore.is_paid_chore
        ? `Due ${deadline.toLocaleString()} — Pay: ${config.CURRENCY_SYMBOL}${(chore.base_units * chore.rate_per_unit).toFixed(2)}`
        : `Due ${deadline.toLocaleString()}`,
      tag: `overdue-${chore.id}`,
      data: { choreId: chore.id, type: 'overdue_task' },
      actions: [
        { action: 'tts', title: 'Read Aloud' },
        { action: 'open', title: 'Open Task' },
      ],
    });

    await db.query(
      'UPDATE chores SET overdue_notification_count = overdue_notification_count + 1 WHERE id=$1',
      [chore.id]
    );
  }
}

cron.schedule('30 * * * *', async () => {
  console.log('[CRON] Checking overdue chores...');
  try {
    const now = config.getNow();
    const { rows } = await db.query(
      `SELECT c.*, u.name AS child_name
         FROM chores c
         JOIN users u ON u.id = c.assigned_user_id
        WHERE c.due_date < NOW()
          AND c.status IN ('assigned', 'rejected', 'payment_adjusted')
          AND c.overdue_notification_count < $1
          -- Chores with nagging on get the repeat-reminder job (nagReminders.js) instead.
          AND c.nag_interval_minutes IS NULL`,
      [config.MAX_OVERDUE_NOTIFICATIONS]
    );
    await processOverdueChores(rows, now);
  } catch (err) {
    console.error('[CRON] Overdue notification error:', err);
  }
});

// Export job runner for manual trigger via admin API
async function runOverdueJob() {
  console.log('[CRON] Checking overdue chores (manual trigger)...');
  const now = config.getNow();
  const { rows } = await db.query(
    `SELECT c.*, u.name AS child_name
       FROM chores c
       JOIN users u ON u.id = c.assigned_user_id
      WHERE c.due_date < NOW()
        AND c.status IN ('assigned', 'rejected', 'payment_adjusted')
        AND c.overdue_notification_count < $1
        AND c.nag_interval_minutes IS NULL`,
    [config.MAX_OVERDUE_NOTIFICATIONS]
  );
  await processOverdueChores(rows, now);
}

module.exports = { runOverdueJob, effectiveDeadline, processOverdueChores };
