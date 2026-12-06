const express = require('express');
const bcrypt = require('bcrypt');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// Helper: set session cookie
function setSessionCookie(res, sessionId, req) {
  const secure = !!(req && (req.secure || req.headers['x-forwarded-proto'] === 'https'));
  res.cookie('choreboard_session', sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: config.SESSION_MAX_AGE_MS,
    path: '/',
  });
}

// GET /api/auth/users  — profile picker list (name + avatar only, no PIN)
router.get('/users', async (req, res) => {
  try {
    const { rows } = await db.query(
      'SELECT id, name, role, avatar_color FROM users WHERE is_active = TRUE ORDER BY role DESC, name'
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/auth/login  — PIN login
router.post('/login', async (req, res) => {
  const { userId, pin } = req.body;
  if (!userId || !pin) return res.status(400).json({ error: 'userId and pin required' });

  try {
    const { rows } = await db.query(
      'SELECT id, name, role, avatar_color, pin_hash, pin_attempts, locked_until, is_active FROM users WHERE id = $1',
      [userId]
    );
    if (!rows.length) return res.status(401).json({ error: 'Invalid credentials' });

    const user = rows[0];

    if (!user.is_active) return res.status(403).json({ error: 'Account disabled' });

    // Check lockout
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      const remaining = Math.ceil((new Date(user.locked_until) - Date.now()) / 60000);
      return res.status(429).json({ error: `Account locked. Try again in ${remaining} minute(s).` });
    }

    const valid = await bcrypt.compare(String(pin), user.pin_hash);
    if (!valid) {
      const newAttempts = (user.pin_attempts || 0) + 1;
      let lockedUntil = null;
      if (newAttempts >= config.PIN_LOCKOUT_ATTEMPTS) {
        lockedUntil = new Date(Date.now() + config.PIN_LOCKOUT_MINUTES * 60000);
      }
      await db.query(
        'UPDATE users SET pin_attempts = $1, locked_until = $2 WHERE id = $3',
        [newAttempts, lockedUntil, userId]
      );
      return res.status(401).json({ error: 'Incorrect PIN' });
    }

    // Reset failed attempts
    await db.query('UPDATE users SET pin_attempts = 0, locked_until = NULL WHERE id = $1', [userId]);

    // Create session
    const sessionId = uuidv4().replace(/-/g, '') + uuidv4().replace(/-/g, ''); // 64 chars
    const expiresAt = new Date(Date.now() + config.SESSION_MAX_AGE_MS);
    await db.query(
      'INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
      [sessionId, user.id, expiresAt]
    );

    setSessionCookie(res, sessionId, req);

    // [Eudora_claude BEGIN]
    res.json({
      id: user.id,
      name: user.name,
      role: user.role,
      avatar_color: user.avatar_color,
      tts_available: require('./tts').ttsAvailable(),
    });
    // [Eudora_claude END]
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/auth/logout
router.post('/logout', requireAuth, async (req, res) => {
  const sessionId = req.cookies.choreboard_session;
  try {
    await db.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
    res.clearCookie('choreboard_session');
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// GET /api/auth/me  — current session user
router.get('/me', requireAuth, (req, res) => {
  const config = require('../config');
  res.json({ ...req.user, tts_available: require('./tts').ttsAvailable() });
});

module.exports = router;
