const webpush = require('web-push');
const db = require('../db');
const config = require('../config');
const { sendFcmToUser } = require('./fcm');

/**
 * Is `now` inside one of the child's school windows?
 * settings.school_windows = [{days:[1..5] (0=Sun), start:"HH:MM", end:"HH:MM"}, ...]
 * Legacy fallback: school_start/school_end apply Mon-Fri.
 * settings.school_exceptions = ["YYYY-MM-DD", ...] — no-school days, never blocked.
 * settings.school_year_end (optional "YYYY-MM-DD") — blocking stops after it.
 * Local time, getDay() (never getUTCDay — see CLAUDE.md).
 */
function isSchoolTime(settings, now, currentMinutes, parseTime) {
  if (!settings.school_notifications_blocked) return false;
  if (now < new Date(config.SCHOOL_YEAR_START)) return false;

  const ymd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (settings.school_year_end && ymd > settings.school_year_end) return false;
  if (Array.isArray(settings.school_exceptions) && settings.school_exceptions.includes(ymd)) return false;

  let windows = settings.school_windows;
  if (!Array.isArray(windows)) {
    windows = (settings.school_start && settings.school_end)
      ? [{ days: [1, 2, 3, 4, 5], start: settings.school_start, end: settings.school_end }]
      : [];
  }
  const dow = now.getDay();
  return windows.some(w => {
    if (!Array.isArray(w.days) || !w.days.includes(dow)) return false;
    const a = parseTime(w.start), b = parseTime(w.end);
    return a !== null && b !== null && currentMinutes >= a && currentMinutes < b;
  });
}

/**
 * Check if current time falls within a user's quiet hours.
 * Returns true if notification should be held.
 */
function isQuietHours(settings) {
  if (!settings) return false;
  const now = new Date();
  const hour = now.getHours();
  const minute = now.getMinutes();
  const currentMinutes = hour * 60 + minute;

  function parseTime(t) {
    if (!t) return null;
    const [h, m] = t.split(':').map(Number);
    return h * 60 + (m || 0);
  }

  const sleepStart = parseTime(settings.sleep_start);
  const sleepEnd = parseTime(settings.sleep_end);

  if (sleepStart !== null && sleepEnd !== null) {
    if (sleepStart > sleepEnd) {
      // Crosses midnight (e.g., 21:00 → 07:00)
      if (currentMinutes >= sleepStart || currentMinutes < sleepEnd) return true;
    } else {
      if (currentMinutes >= sleepStart && currentMinutes < sleepEnd) return true;
    }
  }

  if (isSchoolTime(settings, now, currentMinutes, parseTime)) return true;

  return false;
}

/**
 * Send a Web Push notification to a specific user.
 * Silently fails per-subscription on expired/invalid endpoints.
 *
 * @param {number} userId
 * @param {object} payload
 * @param {object} [opts]
 * @param {boolean} [opts.urgent=false]  — if true, bypass sleep-hour blocking (school time still blocks).
 *   Use for workflow events (submit, approve, reject) that the user must see.
 */
async function sendNotificationToUser(userId, payload, { urgent = false } = {}) {
  try {
    // Web Push (PWA) needs VAPID; FCM (Android app) does not. Either may be absent.
    const vapidOk = !!(config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY);
    const subs = vapidOk
      ? (await db.query('SELECT * FROM push_subscriptions WHERE user_id=$1', [userId])).rows
      : [];
    const { rows: tok } = await db.query(
      'SELECT 1 FROM push_tokens WHERE user_id=$1 LIMIT 1', [userId]
    );
    if (!subs.length && !tok.length) return;

    // Check user notification settings + role (role drives tag collapsing)
    const { rows: userRows } = await db.query(
      'SELECT notification_settings, role FROM users WHERE id=$1', [userId]
    );
    const settings = userRows.length ? userRows[0].notification_settings : null;
    const role     = userRows.length ? userRows[0].role : null;
    // Urgent notifications (submit/approve/reject) bypass SLEEP hours only.
    // School time never notifies, urgent or not (user rule, A6 2026-11-06).
    // Dropped sends are not queued.
    if (settings) {
      const n = new Date();
      const pt = t => { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };
      if (isSchoolTime(settings, n, n.getHours() * 60 + n.getMinutes(), pt)) return;
    }
    if (!urgent && isQuietHours(settings)) return;

    // Parents/admins collapse per-id tags to category tags so Android stops
    // producing one dismissible banner per notification. `chore-assigned-45`
    // becomes `chore-assigned`, so the latest in each category replaces the
    // prior one. Kids keep unique per-chore tags and still see all theirs.
    let outTag = payload.tag;
    if ((role === 'parent' || role === 'admin') && typeof outTag === 'string') {
      outTag = outTag.replace(/-\d+(?:-\d+)*$/, '');
    }

    // Android app (FCM): same payload, tag already collapsed for parents/admins.
    if (tok.length) {
      await sendFcmToUser(userId, {
        title: payload.title, body: payload.body, tag: outTag,
        data: payload.data, actions: payload.actions, renotify: payload.renotify,
      });
    }

    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      tag: outTag,
      data: payload.data || {},
      actions: payload.actions || [],
      renotify: !!payload.renotify,   // re-alert (sound/vibrate) when replacing a same-tag notification
      icon: '/icon-192.png',
      badge: '/badge-72.png',
    });

    for (const sub of subs) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body
        );
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404) {
          // Subscription gone – clean up
          await db.query('DELETE FROM push_subscriptions WHERE id=$1', [sub.id]);
        }
      }
    }
  } catch (err) {
    console.error('Push notification error (non-fatal):', err.message);
  }
}

/**
 * Send a notification to all users with the given role.
 * @param {string} role
 * @param {object} payload
 * @param {object} [opts]  — forwarded to sendNotificationToUser (e.g. { urgent: true })
 */
async function sendNotificationToRole(role, payload, opts = {}) {
  try {
    const { rows } = await db.query(
      "SELECT id FROM users WHERE role=$1 AND is_active=TRUE",
      [role]
    );
    // Also include admin for parent-targeted notifications
    let extraAdmins = [];
    if (role === 'parent') {
      const { rows: admins } = await db.query(
        "SELECT id FROM users WHERE role='admin' AND is_active=TRUE"
      );
      extraAdmins = admins;
    }
    const allIds = [...new Set([...rows, ...extraAdmins].map(r => r.id))].filter(id => id !== opts.excludeUserId);
    for (const id of allIds) {
      await sendNotificationToUser(id, payload, opts);
    }
  } catch (err) {
    console.error('Role notification error (non-fatal):', err.message);
  }
}

/**
 * Which of these moments fall inside the user's school windows?
 * Returns the subset of `whens` (Dates) that would be silenced/in class.
 */
async function schoolConflicts(userId, whens) {
  const { rows } = await db.query('SELECT notification_settings FROM users WHERE id=$1', [userId]);
  const settings = rows.length ? rows[0].notification_settings : null;
  if (!settings) return [];
  const pt = t => { if (!t) return null; const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };
  return whens.filter(d => d instanceof Date && !isNaN(d) &&
    isSchoolTime(settings, d, d.getHours() * 60 + d.getMinutes(), pt));
}

module.exports = { sendNotificationToUser, sendNotificationToRole, isQuietHours, isSchoolTime, schoolConflicts };
