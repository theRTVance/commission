/**
 * Device management routes — Phase 1
 *
 * POST /api/devices/request        — any logged-in user; submit device access request; returns poll_token
 * GET  /api/devices/poll/:token    — no auth required; poll for approval status; returns key once on approval
 * GET  /api/devices/requests       — admin only; list pending requests (last 24h only)
 * POST /api/devices/requests/:id/dismiss — admin only; clear an abandoned pending request
 * POST /api/devices/approve/:id    — admin only; approve request, generate key, return once
 * GET  /api/devices                — admin only; list all devices with status
 * POST /api/devices/:id/revoke     — admin only; revoke a device
 * POST /api/devices/refresh        — LAN only, any auth'd user; refresh expiring key
 * POST /api/devices/register-user  — any auth'd user with deviceId; link user to device
 */

const router  = require('express').Router();
const crypto  = require('crypto');
const bcrypt  = require('bcrypt');
const db      = require('../db');
const config  = require('../config');
const { verifyAuthenticationResponse } = require('@simplewebauthn/server');
const { requireAuth, requireAdmin, blockKiosk } = require('../middleware/auth');
const { isLanIp }                   = require('../middleware/deviceAuth');
const requireStepUp                 = require('../middleware/requireStepUp');

const KEY_EXPIRY_DAYS    = 90;
const REFRESH_WINDOW_DAYS = 7;

function generateKey() {
  return crypto.randomBytes(32).toString('hex');
}

function expiresAt(days = KEY_EXPIRY_DAYS) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
}

function effectiveIp(req) {
  if (process.env.NODE_ENV === 'test' && req.headers['x-test-ip']) {
    return req.headers['x-test-ip'];
  }
  return req.headers['x-real-ip'] || req.ip || '';
}

// ── POST /api/devices/request ─────────────────────────────────────────────────

router.post('/request', requireAuth, blockKiosk, async (req, res) => {
  const { fingerprint, nickname } = req.body;
  if (!fingerprint) return res.status(400).json({ error: 'fingerprint required' });

  try {
    const pollToken = crypto.randomBytes(24).toString('hex');
    const { rows: [r] } = await db.query(
      `INSERT INTO device_requests (fingerprint, nickname, requested_by, status, poll_token)
       VALUES ($1, $2, $3, 'pending', $4) RETURNING id, fingerprint, nickname, status, created_at, poll_token`,
      [fingerprint, nickname || '', req.user.id, pollToken]
    );
    res.json(r);
  } catch (err) {
    console.error('POST /devices/request:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── GET /api/devices/poll/:token ──────────────────────────────────────────────
// No auth — device polls this after requesting access. Returns key once on approval.

router.get('/poll/:token', async (req, res) => {
  const { token } = req.params;
  if (!token || token.length < 10) return res.status(400).json({ error: 'Invalid token' });
  try {
    const { rows: [r] } = await db.query(
      `SELECT id, status, approved_key FROM device_requests WHERE poll_token = $1`, [token]
    );
    if (!r) return res.status(404).json({ error: 'Not found' });
    if (r.status === 'pending') return res.json({ status: 'pending' });
    if (r.status === 'approved' && r.approved_key) {
      const key = r.approved_key;
      // Clear key after first read — one-time delivery
      await db.query(`UPDATE device_requests SET approved_key = NULL WHERE id = $1`, [r.id]);
      return res.json({ status: 'approved', key });
    }
    res.json({ status: r.status });
  } catch (err) {
    console.error('GET /devices/poll:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── GET /api/devices/requests ─────────────────────────────────────────────────

router.get('/requests', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT dr.*, u.name AS requested_by_name
         FROM device_requests dr
         LEFT JOIN users u ON u.id = dr.requested_by
        WHERE dr.status = 'pending'
          AND dr.created_at > NOW() - INTERVAL '1 day'
        ORDER BY dr.created_at ASC`
    );
    res.json(rows);
  } catch (err) {
    console.error('GET /devices/requests:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /api/devices/requests/:id/dismiss ────────────────────────────────────
// Clears an abandoned pending request. Grants nothing, so no step-up needed.
// Reuses status 'rejected' (the table's CHECK allows pending/approved/rejected).
router.post('/requests/:id/dismiss', requireAuth, requireAdmin, async (req, res) => {
  const requestId = parseInt(req.params.id, 10);
  if (isNaN(requestId)) return res.status(400).json({ error: 'Invalid id' });
  try {
    const { rowCount } = await db.query(
      `UPDATE device_requests SET status = 'rejected' WHERE id = $1 AND status = 'pending'`,
      [requestId]
    );
    if (!rowCount) return res.status(404).json({ error: 'No pending request with that id' });
    res.json({ ok: true });
  } catch (err) {
    console.error('POST /devices/requests/:id/dismiss:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /api/devices/approve/:id ─────────────────────────────────────────────

router.post('/approve/:id', requireAuth, requireAdmin, requireStepUp, async (req, res) => {
  const requestId = parseInt(req.params.id, 10);
  if (isNaN(requestId)) return res.status(400).json({ error: 'Invalid id' });

  try {
    const { rows: [dr] } = await db.query(
      `SELECT * FROM device_requests WHERE id = $1`, [requestId]
    );
    if (!dr) return res.status(404).json({ error: 'Request not found' });

    const key      = generateKey();
    const keyHash  = await bcrypt.hash(key, 10);
    const nickname = req.body.nickname || dr.nickname || '';
    const exp      = expiresAt();

    const { rows: [device] } = await db.query(
      `INSERT INTO devices (fingerprint, nickname, key_hash, expires_at, external_access)
       VALUES ($1, $2, $3, $4, TRUE) RETURNING id`,
      [dr.fingerprint, nickname, keyHash, exp]
    );

    // Link the requesting user to the device
    if (dr.requested_by) {
      await db.query(
        `INSERT INTO device_users (device_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [device.id, dr.requested_by]
      );
    }

    // Mark request approved + store key for one-time poll pickup
    await db.query(
      `UPDATE device_requests SET status = 'approved', approved_key = $2 WHERE id = $1`,
      [requestId, key]
    );

    res.json({ deviceId: device.id, key, expires_at: exp });
  } catch (err) {
    console.error('POST /devices/approve/:id:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── GET /api/devices/mine ─────────────────────────────────────────────────────

router.get('/mine', requireAuth, blockKiosk, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT d.id, d.nickname, d.expires_at, d.revoked,
              d.external_access, d.last_seen, d.last_ip, d.created_at
         FROM devices d
         JOIN device_users du ON du.device_id = d.id
        WHERE du.user_id = $1
        ORDER BY d.created_at DESC`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    console.error('GET /devices/mine:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── GET /api/devices ──────────────────────────────────────────────────────────

router.get('/', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT d.id, d.fingerprint, d.nickname, d.expires_at, d.revoked,
              d.external_access, d.last_seen, d.last_ip, d.created_at,
              COALESCE(
                json_agg(json_build_object('id', u.id, 'name', u.name))
                  FILTER (WHERE u.id IS NOT NULL),
                '[]'
              ) AS users
         FROM devices d
         LEFT JOIN device_users du ON du.device_id = d.id
         LEFT JOIN users u ON u.id = du.user_id
        GROUP BY d.id
        ORDER BY d.created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error('GET /devices:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── PATCH /api/devices/:id  (rename) ──────────────────────────────────────────

router.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { nickname } = req.body;
  if (isNaN(id) || !nickname?.trim()) return res.status(400).json({ error: 'Invalid id or nickname' });
  try {
    const { rowCount } = await db.query(
      `UPDATE devices SET nickname = $1, updated_at = NOW() WHERE id = $2`,
      [nickname.trim(), id]
    );
    if (!rowCount) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) {
    console.error('PATCH /devices/:id:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /api/devices/:id/revoke ──────────────────────────────────────────────

router.post('/:id/revoke', requireAuth, requireAdmin, requireStepUp, async (req, res) => {
  const deviceId = parseInt(req.params.id, 10);
  if (isNaN(deviceId)) return res.status(400).json({ error: 'Invalid id' });

  try {
    const { rowCount } = await db.query(
      `UPDATE devices SET revoked = TRUE, updated_at = NOW() WHERE id = $1`, [deviceId]
    );
    if (!rowCount) return res.status(404).json({ error: 'Device not found' });
    res.json({ ok: true });
  } catch (err) {
    console.error('POST /devices/:id/revoke:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /api/devices/refresh ─────────────────────────────────────────────────

router.post('/refresh', requireAuth, blockKiosk, async (req, res) => {
  // LAN only
  const ip = effectiveIp(req);
  if (!isLanIp(ip)) {
    return res.status(403).json({ error: 'Refresh is only available on the local network' });
  }

  const { fingerprint } = req.body;
  if (!fingerprint) return res.status(400).json({ error: 'fingerprint required' });

  try {
    const { rows: [device] } = await db.query(
      `SELECT d.id, d.expires_at FROM devices d
         JOIN device_users du ON du.device_id = d.id
        WHERE d.fingerprint = $1
          AND du.user_id = $2
          AND d.revoked = FALSE`,
      [fingerprint, req.user.id]
    );

    if (!device) return res.status(404).json({ error: 'Device not found for this user' });

    const daysUntilExpiry = (new Date(device.expires_at) - Date.now()) / (1000 * 60 * 60 * 24);
    if (daysUntilExpiry > REFRESH_WINDOW_DAYS) {
      return res.status(200).json({ ok: true, refreshed: false, message: 'Key not yet due for refresh' });
    }

    const key     = generateKey();
    const keyHash = await bcrypt.hash(key, 10);
    const exp     = expiresAt();

    await db.query(
      `UPDATE devices SET key_hash = $1, expires_at = $2, updated_at = NOW() WHERE id = $3`,
      [keyHash, exp, device.id]
    );

    res.json({ key, expires_at: exp, refreshed: true });
  } catch (err) {
    console.error('POST /devices/refresh:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /api/devices/register-user ──────────────────────────────────────────

router.post('/register-user', requireAuth, blockKiosk, async (req, res) => {
  if (!req.deviceId) return res.status(400).json({ error: 'No device key presented' });

  try {
    await db.query(
      `INSERT INTO device_users (device_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [req.deviceId, req.user.id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('POST /devices/register-user:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /api/devices/activate ────────────────────────────────────────────────
// Passkey-based device activation: verify WebAuthn + issue device key in one step.
// Used from external devices that have a synced passkey available.

router.post('/activate', requireAuth, blockKiosk, async (req, res) => {
  const credentialId = req.body.credentialId || req.body.id;
  if (!credentialId) return res.status(400).json({ error: 'credentialId required' });

  try {
    const sessionId = req.cookies.choreboard_session;

    // ── Test bypass ──────────────────────────────────────────────────────────
    if (process.env.NODE_ENV === 'test' && req.headers['x-test-webauthn'] === 'auth') {
      const { rows: [cred] } = await db.query(
        `SELECT id FROM webauthn_credentials WHERE credential_id = $1 AND user_id = $2`,
        [credentialId, req.user.id]
      );
      if (!cred) return res.status(404).json({ error: 'Credential not found' });
      // fall through to key generation below
    } else {
      // ── Production path ──────────────────────────────────────────────────
      const { rows: [session] } = await db.query(
        `SELECT webauthn_challenge FROM sessions WHERE id = $1`, [sessionId]
      );
      if (!session?.webauthn_challenge) {
        return res.status(400).json({ error: 'No pending authentication challenge' });
      }

      const { rows: [cred] } = await db.query(
        `SELECT * FROM webauthn_credentials WHERE credential_id = $1 AND user_id = $2`,
        [credentialId, req.user.id]
      );
      if (!cred) return res.status(404).json({ error: 'Credential not found' });

      const verification = await verifyAuthenticationResponse({
        response:          req.body,
        expectedChallenge: session.webauthn_challenge,
        expectedOrigin:    config.WEBAUTHN_ORIGINS,
        expectedRPID:      config.WEBAUTHN_RP_ID,
        credential: {
          id:         cred.credential_id,
          publicKey:  Buffer.from(cred.public_key, 'base64'),
          counter:    Number(cred.counter),
          transports: cred.transports || [],
        },
      });

      if (!verification.verified) {
        return res.status(401).json({ error: 'Passkey verification failed' });
      }

      // Update counter
      await db.query(
        `UPDATE webauthn_credentials SET counter = $1, last_used = NOW() WHERE credential_id = $2`,
        [verification.authenticationInfo.newCounter, credentialId]
      );

      // Clear challenge
      await db.query(
        `UPDATE sessions SET webauthn_challenge = NULL WHERE id = $1`, [sessionId]
      );
    }

    // ── Issue device key ──────────────────────────────────────────────────
    const fingerprint = req.body.fingerprint || '';
    const key     = generateKey();
    const keyHash = await bcrypt.hash(key, 10);
    const exp     = expiresAt();

    const { rows: [device] } = await db.query(
      `INSERT INTO devices (fingerprint, nickname, key_hash, expires_at, external_access)
       VALUES ($1, $2, $3, $4, TRUE) RETURNING id`,
      [fingerprint, req.body.nickname || 'Passkey Device', keyHash, exp]
    );

    // Link user to device
    await db.query(
      `INSERT INTO device_users (device_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [device.id, req.user.id]
    );

    res.json({ key, deviceId: device.id, expires_at: exp });
  } catch (err) {
    console.error('POST /devices/activate:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
