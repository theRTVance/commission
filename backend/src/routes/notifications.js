const express = require('express');
const webpush = require('web-push');
const db = require('../db');
const config = require('../config');
const { requireAuth, blockKiosk } = require('../middleware/auth');

const router = express.Router();

// Configure VAPID if keys exist
if (config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    config.VAPID_SUBJECT,
    config.VAPID_PUBLIC_KEY,
    config.VAPID_PRIVATE_KEY
  );
}

// GET /api/notifications/vapid-key  — return public VAPID key for SW subscription
router.get('/vapid-key', (req, res) => {
  res.json({ publicKey: config.VAPID_PUBLIC_KEY });
});

// POST /api/notifications/subscribe  — save push subscription
router.post('/subscribe', requireAuth, blockKiosk, async (req, res) => {
  const { endpoint, keys } = req.body;
  if (!endpoint || !keys) return res.status(400).json({ error: 'Invalid subscription object' });

  try {
    await db.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (user_id, endpoint) DO UPDATE SET p256dh=$3, auth=$4`,
      [req.user.id, endpoint, keys.p256dh, keys.auth, req.headers['user-agent'] || null]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// DELETE /api/notifications/unsubscribe
router.delete('/unsubscribe', requireAuth, blockKiosk, async (req, res) => {
  const { endpoint } = req.body;
  try {
    await db.query('DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2', [req.user.id, endpoint]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/notifications/fcm-token  — register/refresh the Android app's FCM token
router.post('/fcm-token', requireAuth, blockKiosk, async (req, res) => {
  const { token, deviceName } = req.body || {};
  if (!token || typeof token !== 'string' || token.length > 4096) {
    return res.status(400).json({ error: 'token required' });
  }
  try {
    // A token belongs to one phone; if another user logged in there, it moves.
    await db.query(
      `INSERT INTO push_tokens (user_id, token, platform, device_name)
       VALUES ($1,$2,'android',$3)
       ON CONFLICT (token) DO UPDATE SET user_id=$1, device_name=$3, last_seen_at=NOW()`,
      [req.user.id, token, deviceName || null]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// DELETE /api/notifications/fcm-token  — call on logout so a shared phone stops receiving
router.delete('/fcm-token', requireAuth, blockKiosk, async (req, res) => {
  const { token } = req.body || {};
  try {
    await db.query('DELETE FROM push_tokens WHERE user_id=$1 AND token=$2', [req.user.id, token]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// GET /api/notifications/status  — check subscription + VAPID config for current user
router.get('/status', requireAuth, blockKiosk, async (req, res) => {
  try {
    const { rows: subs } = await db.query(
      'SELECT id, endpoint, user_agent, created_at FROM push_subscriptions WHERE user_id=$1',
      [req.user.id]
    );
    res.json({
      vapidConfigured: !!(config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY),
      subscriptions: subs.length,
      subscriptionDetails: subs.map(s => ({
        id: s.id,
        userAgent: s.user_agent,
        createdAt: s.created_at,
        endpointPrefix: s.endpoint.slice(0, 40) + '…',
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/notifications/test  — send a test push to the current user
router.post('/test', requireAuth, blockKiosk, async (req, res) => {
  // School time never notifies — not even a test (user rule 2026-11-06).
  const _held = await require('../utils/notifications').schoolConflicts(req.user.id, [new Date()]);
  if (_held.length) return res.status(409).json({ error: 'School hours: notifications are blocked right now', school: true });
  if (!config.VAPID_PUBLIC_KEY || !config.VAPID_PRIVATE_KEY) {
    return res.status(400).json({ error: 'VAPID keys not configured on server' });
  }

  try {
    const { rows: subs } = await db.query(
      'SELECT * FROM push_subscriptions WHERE user_id=$1',
      [req.user.id]
    );

    const { rows: toks } = await db.query('SELECT 1 FROM push_tokens WHERE user_id=$1', [req.user.id]);
    if (!subs.length && !toks.length) {
      return res.status(400).json({ error: 'No push subscriptions found for your account. Enable notifications first.' });
    }
    let fcmSent = 0;
    if (toks.length) {
      fcmSent = await require('../utils/fcm').sendFcmToUser(req.user.id, {
        title: '🔔 Test Notification', body: 'Push notifications are working correctly!',
        tag: 'test-' + Date.now(), data: { type: 'test' },
      });
    }

    const body = JSON.stringify({
      title: '🔔 Test Notification',
      body:  'Push notifications are working correctly!',
      tag:   'test-' + Date.now(),
      data:  { type: 'test' },
      icon:  '/icon-192.png',
      badge: '/badge-72.png',
    });

    let sent = 0;
    const errors = [];
    for (const sub of subs) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body
        );
        sent++;
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404) {
          await db.query('DELETE FROM push_subscriptions WHERE id=$1', [sub.id]);
          errors.push('Expired subscription removed');
        } else {
          errors.push(err.message);
        }
      }
    }

    sent += fcmSent;
    if (sent === 0) {
      return res.status(500).json({ error: 'Failed to send', details: errors });
    }

    res.json({ ok: true, sent, errors: errors.length ? errors : undefined });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error: ' + err.message });
  }
});

// POST /api/notifications/report-status — client reports whether push is enabled/disabled
// Used when a child loads the app and has no active subscription; the daily cron handles alerting.
router.post('/report-status', requireAuth, blockKiosk, async (req, res) => {
  // Just acknowledge — server-side cron queries push_subscriptions directly
  res.json({ ok: true });
});

// GET /api/notifications/children-status — list children with no push subscriptions (parent/admin only)
router.get('/children-status', requireAuth, blockKiosk, async (req, res) => {
  if (req.user.role === 'child') return res.json([]);
  try {
    const { rows } = await db.query(
      `SELECT u.id, u.name, u.avatar_color
         FROM users u
         LEFT JOIN push_subscriptions ps ON ps.user_id = u.id
        WHERE u.role = 'child' AND u.is_active = TRUE
        GROUP BY u.id, u.name, u.avatar_color
       HAVING COUNT(ps.id) = 0`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/notifications/summary — notification counts for the current user
router.get('/summary', requireAuth, blockKiosk, async (req, res) => {
  const userId = req.user.id;
  const role   = req.user.role;
  try {
    const [pendRow, progRow, punishRow] = await Promise.all([
      db.query(
        `SELECT COUNT(*) FROM chores
          WHERE assigned_user_id=$1 AND status='assigned' AND (release_after IS NULL OR release_after <= NOW())`,
        [userId]
      ),
      db.query(
        `SELECT COUNT(*) FROM chores
          WHERE assigned_user_id=$1 AND status IN ('submitted','approved')`,
        [userId]
      ),
      db.query(
        `SELECT COUNT(*) FROM bank_transactions
          WHERE user_id=$1 AND transaction_type='punishment' AND status IN ('pending','disputed')`,
        [userId]
      ),
    ]);

    const result = {
      pending:     parseInt(pendRow.rows[0].count),
      progress:    parseInt(progRow.rows[0].count),
      punishments: parseInt(punishRow.rows[0].count),
    };

    if (role !== 'child') {
      const { rows: [aw] } = await db.query(
        `SELECT COUNT(*) FROM chores WHERE status='submitted'`
      );
      result.awaiting_approval = parseInt(aw.count);
    }

    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
