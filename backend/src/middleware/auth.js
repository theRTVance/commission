const db = require('../db');
const config = require('../config');

/**
 * Validates session cookie, refreshes rolling expiry, attaches req.user.
 * Returns 401 if no valid session found.
 */
async function requireAuth(req, res, next) {
  const sessionId = req.cookies && req.cookies.choreboard_session;
  if (!sessionId) return res.status(401).json({ error: 'Not authenticated' });

  try {
    const { rows } = await db.query(
      `SELECT s.id, s.user_id, s.expires_at,
              u.id AS uid, u.name, u.email, u.role, u.is_active, u.notification_settings
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.id = $1 AND s.expires_at > NOW()`,
      [sessionId]
    );

    if (!rows.length) {
      res.clearCookie('choreboard_session');
      return res.status(401).json({ error: 'Session expired' });
    }

    const row = rows[0];
    if (!row.is_active) {
      return res.status(403).json({ error: 'Account disabled' });
    }

    // Rolling expiry – extend by another 30 days on each request
    const newExpiry = new Date(Date.now() + config.SESSION_MAX_AGE_MS);
    await db.query(
      'UPDATE sessions SET expires_at = $1, last_seen = NOW() WHERE id = $2',
      [newExpiry, sessionId]
    );

    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie('choreboard_session', sessionId, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      maxAge: config.SESSION_MAX_AGE_MS,
      path: '/',
    });

    req.user = {
      id: row.uid,
      name: row.name,
      email: row.email,
      role: row.role,
      notificationSettings: row.notification_settings,
    };

    next();
  } catch (err) {
    console.error('Auth middleware error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
}

/** Require parent or admin role — blocks child and kiosk */
function requireParent(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (req.user.role === 'child' || req.user.role === 'kiosk') return res.status(403).json({ error: 'Parents only' });
  next();
}

/** Require admin role */
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admins only' });
  next();
}

/** Block kiosk role — use on requireAuth-only routes that kiosk shouldn't access */
function blockKiosk(req, res, next) {
  if (req.user && req.user.role === 'kiosk') return res.status(403).json({ error: 'Not available in kiosk mode' });
  next();
}

module.exports = { requireAuth, requireParent, requireAdmin, blockKiosk };
