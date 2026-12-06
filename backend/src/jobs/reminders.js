/**
 * Chore reminder job — runs every minute.
 * Sends push notifications for pending chore_reminders where remind_at <= NOW().
 */

const cron = require('node-cron');
const db   = require('../db');
const config = require('../config');
const { sendNotificationToUser } = require('../utils/notifications');

async function runReminderJob() {
  const now = config.getNow();
  const { rows } = await db.query(
    `SELECT cr.*, c.task_name, c.assigned_user_id, c.due_date
       FROM chore_reminders cr
       JOIN chores c ON c.id = cr.chore_id
      WHERE cr.sent = false AND cr.remind_at <= $1
        AND c.status NOT IN ('paid','deleted','approved')
      ORDER BY cr.remind_at ASC`,
    [now]
  );

  for (const reminder of rows) {
    const dueStr = reminder.due_date
      ? new Date(reminder.due_date).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : 'soon';

    await sendNotificationToUser(reminder.assigned_user_id, {
      title: `⏰ Reminder: ${reminder.task_name}`,
      body: `Due ${dueStr}`,
      tag: `reminder-${reminder.id}`,
      data: { choreId: reminder.chore_id, type: 'chore_reminder' },
    });

    await db.query(
      `UPDATE chore_reminders SET sent=TRUE, sent_at=NOW() WHERE id=$1`,
      [reminder.id]
    );
  }

  if (rows.length) {
    console.log(`[CRON] Sent ${rows.length} chore reminder(s)`);
  }
}

cron.schedule('* * * * *', async () => {
  try {
    await runReminderJob();
  } catch (err) {
    console.error('[CRON] Reminder job error:', err);
  }
});

module.exports = { runReminderJob };
