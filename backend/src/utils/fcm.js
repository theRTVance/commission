// FCM sender for the native Android app. Web Push (PWA) lives in notifications.js.
// Lazy + optional: if firebase-admin or the service account is missing, every
// call is a silent no-op so the PWA path is never affected.
const path = require('path');
const fs = require('fs');
const db = require('../db');

const KEY_PATH = process.env.FIREBASE_SERVICE_ACCOUNT
  || path.join(__dirname, '..', '..', 'firebase-service-account.json');

let messaging = null;
let tried = false;
function getMessaging() {
  if (tried) return messaging;
  tried = true;
  try {
    if (!fs.existsSync(KEY_PATH)) return null;
    const admin = require('firebase-admin');
    admin.initializeApp({ credential: admin.credential.cert(require(KEY_PATH)) });
    messaging = admin.messaging();
  } catch (err) {
    console.error('FCM disabled:', err.message);
  }
  return messaging;
}

// FCM data values must all be strings.
function stringifyData(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v == null) continue;
    out[k] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return out;
}

/**
 * Send a DATA-ONLY message to every token of a user (the app builds the
 * notification itself: channels, nag sound, action buttons).
 * `msg` is the same shape the Web Push path uses: {title,body,tag,data,actions,renotify}.
 */
async function sendFcmToUser(userId, msg) {
  const m = getMessaging();
  if (!m) return 0;
  const { rows } = await db.query('SELECT id, token FROM push_tokens WHERE user_id=$1', [userId]);
  if (!rows.length) return 0;

  const data = stringifyData({
    title: msg.title,
    body: msg.body,
    tag: msg.tag,
    type: (msg.data && msg.data.type) || '',
    choreId: msg.data && msg.data.choreId,
    audio_url: msg.data && msg.data.audio_url,   // A12: top-level like task_audio_url; omitted when absent
    data: msg.data || {},
    actions: msg.actions || [],
    renotify: msg.renotify ? '1' : '0',
  });

  let sent = 0;
  for (const row of rows) {
    try {
      await m.send({
        token: row.token,
        data,
        android: { priority: 'high' },
      });
      sent++;
    } catch (err) {
      const code = err.code || '';
      if (code === 'messaging/registration-token-not-registered'
          || code === 'messaging/invalid-registration-token') {
        await db.query('DELETE FROM push_tokens WHERE id=$1', [row.id]);
      } else {
        console.error('FCM send error (non-fatal):', code || err.message);
      }
    }
  }
  return sent;
}

module.exports = { sendFcmToUser, fcmEnabled: () => !!getMessaging() };
