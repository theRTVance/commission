/**
 * Launcher lockout status — open (no auth), LAN-only, names + counts only.
 *
 *   GET /api/launcher/status            -> { "Alex": 2, "Sam": 0 }   (past-due chore count per child)
 *   GET /api/launcher/status?child=Alex -> { "child": "Alex", "pastdue": 2, "locked": true }
 *
 * "Past due" = the SAME definition overdueNotifications.js uses: due_date < now and status
 * assigned/rejected/payment_adjusted, not deleted. Submitted chores do NOT count (the kid did
 * their part; waiting on a parent must not keep a device locked).
 *
 * LAN-only guard: nginx (public vhost) always sets X-Forwarded-For; a direct hit on :3001 never
 * does. So any request carrying it is refused — this route cannot be reached through the public
 * domain. Nothing sensitive is returned either way (no titles, no money).
 */
const express = require('express');
const db = require('../db');

const router = express.Router();

router.get('/status', async (req, res) => {
  if (req.headers['x-forwarded-for']) return res.status(404).json({ error: 'Not found' });
  try {
    const { rows } = await db.query(
      `SELECT u.name, COUNT(c.id)::int AS pastdue
         FROM users u
         LEFT JOIN chores c ON c.assigned_user_id = u.id
              AND c.deleted_at IS NULL
              AND c.due_date < NOW()
              AND c.status IN ('assigned','rejected','payment_adjusted')
        WHERE u.role = 'child' AND u.is_active
        GROUP BY u.id, u.name ORDER BY u.id`);
    const counts = {};
    rows.forEach(r => { counts[r.name] = r.pastdue; });
    const q = req.query.child;
    if (q) {
      const key = Object.keys(counts).find(n => n.toLowerCase() === String(q).toLowerCase());
      if (!key) return res.status(404).json({ error: 'Unknown child' });
      return res.json({ child: key, pastdue: counts[key], locked: counts[key] > 0 });
    }
    res.json(counts);
  } catch (e) {
    console.error('[launcher status]', e.message);
    res.status(500).json({ error: 'Database error' });
  }
});

module.exports = router;
