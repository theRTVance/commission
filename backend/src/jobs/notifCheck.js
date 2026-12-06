/**
 * Notification health check cron:
 * Daily at 10am — alert parents if any child has no push subscriptions.
 * Throttled to once per 7 days per child.
 */

const cron = require('node-cron');
const db   = require('../db');
const { sendNotificationToRole } = require('../utils/notifications');

const ALERT_INTERVAL_DAYS = 7;

async function runNotifCheck() {
  const { rows: children } = await db.query(
    `SELECT u.id, u.name, COUNT(ps.id) AS sub_count
       FROM users u
       LEFT JOIN push_subscriptions ps ON ps.user_id = u.id
      WHERE u.role = 'child' AND u.is_active = TRUE
        AND (
          u.last_notif_alert_sent IS NULL
          OR u.last_notif_alert_sent < NOW() - INTERVAL '${ALERT_INTERVAL_DAYS} days'
        )
      GROUP BY u.id, u.name
     HAVING COUNT(ps.id) = 0`
  );

  for (const child of children) {
    await sendNotificationToRole('parent', {
      title: `⚠️ ${child.name} has notifications turned off`,
      body:  'They may miss chore reminders. Open Commission → their Settings → Notifications → Enable.',
      tag:   `notif-disabled-${child.id}`,
      data:  { type: 'child_notif_disabled', childId: child.id, childName: child.name },
    });
    await db.query(
      'UPDATE users SET last_notif_alert_sent = NOW() WHERE id = $1',
      [child.id]
    );
    console.log(`[CRON] Alerted parents: ${child.name} (id=${child.id}) has notifications off`);
  }
}

cron.schedule('0 10 * * *', async () => {
  try {
    await runNotifCheck();
  } catch (err) {
    console.error('[CRON] notifCheck error:', err);
  }
});

module.exports = { runNotifCheck };
