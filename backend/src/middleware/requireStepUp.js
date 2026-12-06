/**
 * Step-up auth middleware — requires a recent WebAuthn verification on the session.
 * Applied to sensitive device management actions (approve, revoke).
 * Window: 5 minutes (WEBAUTHN_STEP_UP_WINDOW_MS in config).
 */

const db     = require('../db');
const config = require('../config');

async function requireStepUp(req, res, next) {
  const sessionId = req.cookies?.choreboard_session;
  if (!sessionId) {
    return res.status(401).json({ error: 'Not authenticated', code: 'STEP_UP_REQUIRED' });
  }

  try {
    const { rows: [s] } = await db.query(
      `SELECT webauthn_verified_at FROM sessions WHERE id = $1 AND expires_at > NOW()`,
      [sessionId]
    );

    if (!s || !s.webauthn_verified_at) {
      return res.status(401).json({ error: 'Step-up authentication required', code: 'STEP_UP_REQUIRED' });
    }

    const age = Date.now() - new Date(s.webauthn_verified_at).getTime();
    if (age > config.WEBAUTHN_STEP_UP_WINDOW_MS) {
      return res.status(401).json({ error: 'Step-up authentication expired', code: 'STEP_UP_REQUIRED' });
    }

    next();
  } catch (err) {
    console.error('requireStepUp error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = requireStepUp;
