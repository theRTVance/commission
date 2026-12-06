/**
 * WebAuthn routes — Phase 2
 *
 * GET  /api/auth/webauthn/register-options  — LAN + admin, generate registration challenge
 * POST /api/auth/webauthn/register-verify   — verify & store credential
 * GET  /api/auth/webauthn/auth-options      — admin, generate authentication challenge
 * POST /api/auth/webauthn/auth-verify       — verify & stamp session (step-up)
 *
 * Test bypass: X-Test-Webauthn: register|auth header skips hardware crypto in NODE_ENV=test.
 */

const router = require('express').Router();
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');

const db           = require('../db');
const config       = require('../config');
const { requireAuth, requireAdmin, blockKiosk } = require('../middleware/auth');
const { requireLan }                = require('../middleware/deviceAuth');

const RP_NAME = 'Commission';

// ── GET /register-options ─────────────────────────────────────────────────────

router.get('/register-options', requireAuth, blockKiosk, requireLan, async (req, res) => {
  try {
    const { rows: existing } = await db.query(
      `SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = $1`,
      [req.user.id]
    );

    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID:   config.WEBAUTHN_RP_ID,
      userID: Buffer.from(String(req.user.id)),
      userName: req.user.name,
      attestationType: 'none',
      authenticatorSelection: {
        residentKey:              'preferred',
        userVerification:         'preferred',
        authenticatorAttachment:  'platform',
      },
      excludeCredentials: existing.map(c => ({
        id:         c.credential_id,
        transports: c.transports || [],
      })),
    });

    // Store challenge in session for verification step
    await db.query(
      `UPDATE sessions SET webauthn_challenge = $1 WHERE id = $2`,
      [options.challenge, req.cookies.choreboard_session]
    );

    res.json(options);
  } catch (err) {
    console.error('register-options error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /register-verify ─────────────────────────────────────────────────────

router.post('/register-verify', requireAuth, blockKiosk, async (req, res) => {
  const { credentialId } = req.body;
  if (!credentialId) return res.status(400).json({ error: 'credentialId required' });

  try {
    const sessionId = req.cookies.choreboard_session;

    // ── Test bypass ──────────────────────────────────────────────────────────
    if (process.env.NODE_ENV === 'test' && req.headers['x-test-webauthn'] === 'register') {
      const testPublicKey = Buffer.from('test-public-key-' + credentialId).toString('base64');
      await db.query(
        `INSERT INTO webauthn_credentials (user_id, credential_id, public_key, counter, device_type, transports)
         VALUES ($1, $2, $3, 0, 'platform', ARRAY['internal'])
         ON CONFLICT (credential_id) DO UPDATE SET public_key = EXCLUDED.public_key, last_used = NOW()`,
        [req.user.id, credentialId, testPublicKey]
      );
      await db.query(`UPDATE sessions SET webauthn_challenge = NULL WHERE id = $1`, [sessionId]);
      return res.json({ registered: true });
    }

    // ── Production path ──────────────────────────────────────────────────────
    const { rows: [session] } = await db.query(
      `SELECT webauthn_challenge FROM sessions WHERE id = $1`, [sessionId]
    );
    if (!session?.webauthn_challenge) {
      return res.status(400).json({ error: 'No pending registration challenge' });
    }

    const verification = await verifyRegistrationResponse({
      response:         req.body,
      expectedChallenge: session.webauthn_challenge,
      expectedOrigin:   config.WEBAUTHN_ORIGINS,
      expectedRPID:     config.WEBAUTHN_RP_ID,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ error: 'Registration verification failed' });
    }

    const { credential } = verification.registrationInfo;
    const publicKeyB64   = Buffer.from(credential.publicKey).toString('base64');

    await db.query(
      `INSERT INTO webauthn_credentials
         (user_id, credential_id, public_key, counter, device_type, transports)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (credential_id) DO UPDATE
         SET public_key = EXCLUDED.public_key,
             counter    = EXCLUDED.counter,
             last_used  = NOW()`,
      [
        req.user.id,
        credential.id,
        publicKeyB64,
        credential.counter,
        credential.deviceType || 'platform',
        credential.transports || [],
      ]
    );

    await db.query(`UPDATE sessions SET webauthn_challenge = NULL WHERE id = $1`, [sessionId]);
    res.json({ registered: true });
  } catch (err) {
    console.error('register-verify error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── GET /admin-list ── all users with their passkey counts (admin only) ──────

router.get('/admin-list', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT u.id AS user_id, u.name AS user_name, u.role,
             COALESCE(json_agg(
               json_build_object(
                 'id', w.id,
                 'credential_id', w.credential_id,
                 'created_at', w.created_at,
                 'last_used', w.last_used
               ) ORDER BY w.created_at
             ) FILTER (WHERE w.id IS NOT NULL), '[]') AS credentials
        FROM users u
        LEFT JOIN webauthn_credentials w ON w.user_id = u.id
       GROUP BY u.id, u.name, u.role
       ORDER BY u.id
    `);
    res.json(rows);
  } catch (err) {
    console.error('admin-list error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── DELETE /admin-revoke/:credId ──────────────────────────────────────────────

router.delete('/admin-revoke/:credId', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.credId, 10);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
    const { rowCount } = await db.query('DELETE FROM webauthn_credentials WHERE id = $1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'Not found' });
    res.json({ revoked: true });
  } catch (err) {
    console.error('admin-revoke error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── GET /auth-options ─────────────────────────────────────────────────────────

router.get('/auth-options', requireAuth, blockKiosk, async (req, res) => {
  try {
    const { rows: creds } = await db.query(
      `SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = $1`,
      [req.user.id]
    );

    if (!creds.length) {
      return res.status(404).json({ error: 'No WebAuthn credentials registered' });
    }

    const options = await generateAuthenticationOptions({
      rpID: config.WEBAUTHN_RP_ID,
      allowCredentials: creds.map(c => ({
        id:         c.credential_id,
        transports: c.transports || [],
      })),
      userVerification: 'preferred',
    });

    await db.query(
      `UPDATE sessions SET webauthn_challenge = $1 WHERE id = $2`,
      [options.challenge, req.cookies.choreboard_session]
    );

    res.json(options);
  } catch (err) {
    console.error('auth-options error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ── POST /auth-verify ─────────────────────────────────────────────────────────

router.post('/auth-verify', requireAuth, blockKiosk, async (req, res) => {
  const { credentialId } = req.body;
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

      await db.query(
        `UPDATE sessions SET webauthn_verified_at = NOW(), webauthn_challenge = NULL WHERE id = $1`,
        [sessionId]
      );
      await db.query(
        `UPDATE webauthn_credentials SET last_used = NOW() WHERE credential_id = $1`,
        [credentialId]
      );
      return res.json({ verified: true });
    }

    // ── Production path ──────────────────────────────────────────────────────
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
      return res.status(401).json({ error: 'Authentication verification failed' });
    }

    // Update counter (replay protection)
    await db.query(
      `UPDATE webauthn_credentials SET counter = $1, last_used = NOW() WHERE credential_id = $2`,
      [verification.authenticationInfo.newCounter, credentialId]
    );

    // Stamp session
    await db.query(
      `UPDATE sessions SET webauthn_verified_at = NOW(), webauthn_challenge = NULL WHERE id = $1`,
      [sessionId]
    );

    res.json({ verified: true });
  } catch (err) {
    console.error('auth-verify error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
