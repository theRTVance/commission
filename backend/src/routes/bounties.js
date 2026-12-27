const express = require('express');
const db = require('../db');
const config = require('../config');
const { requireAuth, requireParent, blockKiosk } = require('../middleware/auth');
const { sendNotificationToRole } = require('../utils/notifications');

const router = express.Router();

// GET /api/bounties — open bounties for everyone (kiosk may look). Parents/admin also get recent claimed ones.
router.get('/', requireAuth, async (req, res) => {
  try {
    const isParent = req.user.role === 'parent' || req.user.role === 'admin';
    const { rows } = await db.query(
      `SELECT b.*, cu.name AS claimed_by_name
         FROM bounties b LEFT JOIN users cu ON cu.id = b.claimed_by_user_id
        WHERE b.status = 'open' ${isParent ? "OR (b.status = 'claimed' AND b.claimed_at > NOW() - INTERVAL '7 days')" : ''}
        ORDER BY (b.status = 'open') DESC, b.created_at DESC`);
    res.json(rows);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Database error' }); }
});

// POST /api/bounties — parent builds a bounty
router.post('/', requireAuth, requireParent, async (req, res) => {
  const name = String(req.body.task_name || '').replace(/<[^>]*>/g, '').trim().slice(0, 100);
  const notes = String(req.body.notes || '').replace(/<[^>]*>/g, '').trim().slice(0, 500);
  const amount = Number(req.body.amount);
  const days = req.body.days_to_finish === undefined ? 1 : parseInt(req.body.days_to_finish, 10);
  if (!name) return res.status(400).json({ error: 'Task name is required', field: 'task_name' });
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000) return res.status(400).json({ error: 'Pay must be more than 0', field: 'amount' });
  if (!Number.isInteger(days) || days < 0 || days > 30) return res.status(400).json({ error: 'Days to finish must be 0-30', field: 'days_to_finish' });
  try {
    const { rows } = await db.query(
      `INSERT INTO bounties (task_name, notes, amount, require_proof, days_to_finish, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [name, notes || null, amount.toFixed(2), req.body.require_proof !== false && req.body.require_proof !== 'false', days, req.user.id]);
    res.status(201).json(rows[0]);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Database error' }); }
});

// DELETE /api/bounties/:id — parent cancels an OPEN bounty
router.delete('/:id', requireAuth, requireParent, async (req, res) => {
  try {
    const { rowCount } = await db.query(`UPDATE bounties SET status='cancelled' WHERE id=$1 AND status='open'`, [req.params.id]);
    if (!rowCount) return res.status(409).json({ error: 'Bounty is not open (already claimed or cancelled)' });
    res.json({ ok: true });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Database error' }); }
});

// POST /api/bounties/:id/claim — a child takes it. First one wins: the UPDATE ... WHERE status='open' is the lock,
// so two simultaneous taps can only ever produce one chore. The chore is created in the same transaction.
// A14 (2026-12-26): parents/admin may claim too. Like every parent-assigned chore it is UNPAID (units 0, rate 0,
// is_paid_chore false, 'Parent Chore'): parents are never paid for their own chores. Kiosk stays blocked.
router.post('/:id/claim', requireAuth, blockKiosk, async (req, res) => {
  const unpaidClaimer = req.user.role === 'parent' || req.user.role === 'admin';
  try {
    const out = await db.withTransaction(async (client) => {
      const { rows } = await client.query(
        `UPDATE bounties SET status='claimed', claimed_by_user_id=$2, claimed_at=NOW()
          WHERE id=$1 AND status='open' RETURNING *`, [req.params.id, req.user.id]);
      if (!rows.length) return null;
      const b = rows[0];
      const { rows: [chore] } = await client.query(
        `INSERT INTO chores
           (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit, is_paid_chore, pay_immediately,
            due_date, repeat_type, require_proof, bounty_id, unpaid_reason, status)
         VALUES ($1,$2,$3,$8,$4,$9,FALSE,
                 (CURRENT_DATE + $5::int * INTERVAL '1 day' + TIME '18:00'), 'none', $6, $7, $10, 'assigned')
         RETURNING *`,
        [b.task_name, req.user.id, b.created_by_user_id, unpaidClaimer ? 0 : b.amount, b.days_to_finish, b.require_proof, b.id,
         unpaidClaimer ? 0 : 1, !unpaidClaimer, unpaidClaimer ? 'Parent Chore' : null]);
      if (b.notes) {
        await client.query('INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
          [chore.id, b.created_by_user_id, b.notes, 'comment']);
      }
      await client.query('UPDATE bounties SET claimed_chore_id=$2 WHERE id=$1', [b.id, chore.id]);
      return { bounty: b, chore };
    });
    if (!out) return res.status(409).json({ error: 'Someone already took this bounty' });
    sendNotificationToRole('parent', {
      title: `Bounty claimed: ${out.bounty.task_name}`,
      body: `${req.user.name} took it (${config.CURRENCY_SYMBOL}${Number(out.bounty.amount).toFixed(2)})`,
      tag: `bounty-${out.bounty.id}`, data: { choreId: out.chore.id, type: 'bounty_claimed' },
    }, { excludeUserId: req.user.id }).catch(() => {});
    res.json({ ok: true, chore_id: out.chore.id });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Database error' }); }
});

module.exports = router;
