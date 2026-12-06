const express = require('express');
const bcrypt = require('bcrypt');
const db = require('../db');
const { requireAuth, requireParent, requireAdmin, blockKiosk } = require('../middleware/auth');

const router = express.Router();

// GET /api/users  — list all users (parents see all, children see only themselves)
router.get('/', requireAuth, requireParent, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT u.id, u.name, u.email, u.role, u.avatar_color, u.is_active,
              u.notification_settings, u.preferred_payday,
              COUNT(DISTINCT c.id) FILTER (WHERE c.status NOT IN ('paid')) AS active_chores
         FROM users u
    LEFT JOIN chores c ON c.assigned_user_id = u.id
     GROUP BY u.id
     ORDER BY u.role DESC, u.name`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// GET /api/users/:id
router.get('/:id', requireAuth, blockKiosk, async (req, res) => {
  // Children can only see their own profile
  if (req.user.role === 'child' && parseInt(req.params.id) !== req.user.id) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const { rows } = await db.query(
      'SELECT id, name, email, role, avatar_color, is_active, notification_settings, preferred_payday, created_at FROM users WHERE id=$1',
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/users  — admin creates new user
router.post('/', requireAuth, requireAdmin, async (req, res) => {
  const { name, email, role, pin, avatar_color } = req.body;
  if (!name || !pin || !role) return res.status(400).json({ error: 'name, pin, and role are required' });
  if (!['child', 'parent', 'admin', 'kiosk'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (!/^[0-9]{4}$/.test(String(pin))) return res.status(400).json({ error: 'PIN must be exactly 4 digits' });

  try {
    const pin_hash = await bcrypt.hash(String(pin), 10);
    const { rows } = await db.query(
      `INSERT INTO users (name, email, role, pin_hash, avatar_color)
       VALUES ($1,$2,$3,$4,$5) RETURNING id, name, email, role, avatar_color, is_active`,
      [name.trim(), email || null, role, pin_hash, avatar_color || '#7c3aed']
    );
    const user = rows[0];
    // Create bank balance row
    await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
    res.status(201).json(user);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already in use' });
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
function validateNotificationSettings(ns) {
  if (!ns || typeof ns !== 'object' || Array.isArray(ns)) return 'notification_settings must be an object';
  if (ns.school_windows !== undefined) {
    if (!Array.isArray(ns.school_windows) || ns.school_windows.length > 14) return 'school_windows must be an array (max 14)';
    for (const w of ns.school_windows) {
      if (!w || !Array.isArray(w.days) || !w.days.length || !w.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6))
        return 'each school window needs days (0-6)';
      if (!HHMM.test(w.start || '') || !HHMM.test(w.end || '') || w.start >= w.end)
        return 'each school window needs start < end as HH:MM';
    }
  }
  if (ns.school_exceptions !== undefined) {
    if (!Array.isArray(ns.school_exceptions) || ns.school_exceptions.length > 400 || !ns.school_exceptions.every(d => YMD.test(d)))
      return 'school_exceptions must be an array of YYYY-MM-DD';
  }
  if (ns.school_year_end != null && ns.school_year_end !== '' && !YMD.test(ns.school_year_end))
    return 'school_year_end must be YYYY-MM-DD';
  return null;
}

// PATCH /api/users/:id  — admin edits all fields; parent edits notification_settings only (sleep/school times)
router.patch('/:id', requireAuth, blockKiosk, async (req, res) => {
  if (req.user.role === 'child') return res.status(403).json({ error: 'Forbidden' });

  const { name, email, role, pin, avatar_color, is_active, notification_settings, preferred_payday } = req.body;
  const updates = [];
  const params = [];
  let p = 1;

  if (req.user.role === 'parent') {
    // Parents may only update notification_settings (sleep/school times)
    if (notification_settings === undefined)
      return res.status(403).json({ error: 'Parents may only edit sleep and school time settings' });
    const nsErr = validateNotificationSettings(notification_settings);
    if (nsErr) return res.status(400).json({ error: nsErr });
    updates.push(`notification_settings=COALESCE(notification_settings,'{}'::jsonb) || $${p++}::jsonb`);
    params.push(JSON.stringify(notification_settings));
  } else {
    // Admin: all fields
    if (name !== undefined) { updates.push(`name=$${p++}`); params.push(name); }
    if (email !== undefined) { updates.push(`email=$${p++}`); params.push(email || null); }
    if (role !== undefined) {
      if (!['child', 'parent', 'admin', 'kiosk'].includes(role))
        return res.status(400).json({ error: 'Invalid role' });
      updates.push(`role=$${p++}`); params.push(role);
    }
    if (avatar_color !== undefined) { updates.push(`avatar_color=$${p++}`); params.push(avatar_color); }
    if (is_active !== undefined) { updates.push(`is_active=$${p++}`); params.push(is_active); }
    if (notification_settings !== undefined) {
      const nsErr = validateNotificationSettings(notification_settings);
      if (nsErr) return res.status(400).json({ error: nsErr });
      // Merge, don't replace: the PWA form sends only some keys, and a replace
      // wipes the per-type toggles and school_windows.
      updates.push(`notification_settings=COALESCE(notification_settings,'{}'::jsonb) || $${p++}::jsonb`);
      params.push(JSON.stringify(notification_settings));
    }
    if (preferred_payday !== undefined) {
      const val = preferred_payday === null ? null : parseInt(preferred_payday);
      if (val !== null && (val < 0 || val > 6)) return res.status(400).json({ error: 'preferred_payday must be 0-6 or null' });
      updates.push(`preferred_payday=$${p++}`);
      params.push(val);
    }
    if (pin) {
      if (!/^[0-9]{4}$/.test(String(pin))) return res.status(400).json({ error: 'PIN must be exactly 4 digits' });
      const pin_hash = await bcrypt.hash(String(pin), 10);
      updates.push(`pin_hash=$${p++}`, `pin_attempts=0`, `locked_until=NULL`);
      params.push(pin_hash);
    }
  }

  if (!updates.length) return res.status(400).json({ error: 'No fields to update' });

  params.push(req.params.id);
  try {
    const { rows } = await db.query(
      `UPDATE users SET ${updates.join(',')} WHERE id=$${p} RETURNING id, name, email, role, avatar_color, is_active, notification_settings, preferred_payday`,
      params
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// PATCH /api/users/:id/preferred-payday  — admin only
router.patch('/:id/preferred-payday', requireAuth, requireAdmin, async (req, res) => {
  const targetId = parseInt(req.params.id);
  const { preferred_payday } = req.body;
  const val = preferred_payday === null || preferred_payday === undefined ? null : parseInt(preferred_payday);
  if (val !== null && (isNaN(val) || val < 0 || val > 6)) {
    return res.status(400).json({ error: 'preferred_payday must be 0-6 or null' });
  }
  try {
    const { rows } = await db.query(
      'UPDATE users SET preferred_payday=$1 WHERE id=$2 RETURNING preferred_payday',
      [val, targetId]
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// PATCH /api/users/:id/notifications  — user updates their own notification settings
router.patch('/:id/notifications', requireAuth, blockKiosk, async (req, res) => {
  // Only self or admin
  if (req.user.role !== 'admin' && req.user.id !== parseInt(req.params.id)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const { rows } = await db.query(
      `UPDATE users SET notification_settings = notification_settings || $1::jsonb WHERE id=$2
       RETURNING notification_settings`,
      [JSON.stringify(req.body), req.params.id]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// GET /api/users/:id/bank
router.get('/:id/bank', requireAuth, blockKiosk, async (req, res) => {
  const targetId = parseInt(req.params.id);
  if (req.user.role === 'child' && req.user.id !== targetId)
    return res.status(403).json({ error: 'Forbidden' });

  try {
    const { rows: balRows } = await db.query(
      'SELECT balance FROM bank_balances WHERE user_id=$1', [targetId]
    );
    const balance = balRows.length ? parseFloat(balRows[0].balance) : 0;

    const { rows: txRows } = await db.query(
      `SELECT bt.*, c.task_name FROM bank_transactions bt
    LEFT JOIN chores c ON c.id = bt.chore_id
        WHERE bt.user_id=$1
     ORDER BY bt.created_at DESC LIMIT 100`,
      [targetId]
    );

    // Pending chores
    const { rows: pendingRows } = await db.query(
      `SELECT id, task_name, status, base_units, rate_per_unit, submitted_units, adjusted_units, is_paid_chore
         FROM chores
        WHERE assigned_user_id=$1 AND status IN ('submitted','approved') AND is_paid_chore=TRUE`,
      [targetId]
    );

    res.json({ balance, transactions: txRows, pendingChores: pendingRows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

module.exports = router;
