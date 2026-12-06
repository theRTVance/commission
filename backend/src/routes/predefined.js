const express = require('express');
const db = require('../db');
const { requireAuth, requireParent, requireAdmin, blockKiosk } = require('../middleware/auth');

const router = express.Router();

// GET /api/predefined  — list all active predefined chores, grouped by category
router.get('/', requireAuth, blockKiosk, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM predefined_chores
        WHERE is_active = TRUE AND pending_approval = FALSE
        ORDER BY room_category, task_name`
    );
    // Group by room_category
    const grouped = {};
    for (const row of rows) {
      if (!grouped[row.room_category]) grouped[row.room_category] = [];
      grouped[row.room_category].push(row);
    }
    res.json({ grouped, flat: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// GET /api/predefined/pending  — admin: submissions awaiting approval
router.get('/pending', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT p.*, u.name AS submitted_by_name
         FROM predefined_chores p
    LEFT JOIN users u ON u.id = p.submitted_by
        WHERE p.pending_approval = TRUE
     ORDER BY p.created_at`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// GET /api/predefined/all  — parent/admin: all records including inactive, for management UI
router.get('/all', requireAuth, requireParent, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM predefined_chores ORDER BY room_category, task_name`
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/predefined  — parent/admin: create a new predefined chore (goes live immediately)
router.post('/', requireAuth, requireParent, async (req, res) => {
  const { task_name, emoji, room_category, base_units, rate_per_unit,
          advanced_pay, pay_immediately, default_notes } = req.body;
  if (!task_name || !room_category) return res.status(400).json({ error: 'task_name and room_category required' });
  try {
    const { rows } = await db.query(
      `INSERT INTO predefined_chores
         (task_name, emoji, room_category, base_units, rate_per_unit,
          advanced_pay, pay_immediately, default_notes, submitted_by, pending_approval, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,TRUE) RETURNING *`,
      [
        task_name.trim(), emoji || '📋', room_category.trim(),
        parseFloat(base_units) || 1,
        parseFloat(rate_per_unit) || 1.00,
        advanced_pay === 'true' || advanced_pay === true,
        pay_immediately === 'true' || pay_immediately === true,
        default_notes || null,
        req.user.id,
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// PATCH /api/predefined/:id  — parent/admin: edit a predefined chore
router.patch('/:id', requireAuth, requireParent, async (req, res) => {
  const { task_name, emoji, room_category, base_units, rate_per_unit,
          advanced_pay, pay_immediately, default_notes, is_active } = req.body;
  try {
    const { rows: existing } = await db.query('SELECT * FROM predefined_chores WHERE id=$1', [req.params.id]);
    if (!existing.length) return res.status(404).json({ error: 'Not found' });
    const old = existing[0];
    const { rows } = await db.query(
      `UPDATE predefined_chores SET
         task_name=$1, emoji=$2, room_category=$3, base_units=$4, rate_per_unit=$5,
         advanced_pay=$6, pay_immediately=$7, default_notes=$8, is_active=$9
       WHERE id=$10 RETURNING *`,
      [
        task_name !== undefined ? task_name.trim() : old.task_name,
        emoji !== undefined ? emoji : old.emoji,
        room_category !== undefined ? room_category.trim() : old.room_category,
        base_units !== undefined ? parseFloat(base_units) : old.base_units,
        rate_per_unit !== undefined ? parseFloat(rate_per_unit) : old.rate_per_unit,
        advanced_pay !== undefined ? (advanced_pay === 'true' || advanced_pay === true) : old.advanced_pay,
        pay_immediately !== undefined ? (pay_immediately === 'true' || pay_immediately === true) : old.pay_immediately,
        default_notes !== undefined ? (default_notes || null) : old.default_notes,
        is_active !== undefined ? (is_active === 'true' || is_active === true) : old.is_active,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/predefined/submit  — parent submits custom chore to master list
router.post('/submit', requireAuth, requireParent, async (req, res) => {
  const { task_name, emoji, room_category, base_units, rate_per_unit,
          advanced_pay, pay_immediately, default_notes } = req.body;

  if (!task_name || !room_category) return res.status(400).json({ error: 'task_name and room_category required' });

  try {
    const { rows } = await db.query(
      `INSERT INTO predefined_chores
         (task_name, emoji, room_category, base_units, rate_per_unit,
          advanced_pay, pay_immediately, default_notes, submitted_by, pending_approval, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,FALSE) RETURNING *`,
      [
        task_name, emoji || '📋', room_category,
        parseFloat(base_units) || 1,
        parseFloat(rate_per_unit) || 1.00,
        advanced_pay === 'true' || advanced_pay === true,
        pay_immediately === 'true' || pay_immediately === true,
        default_notes || null,
        req.user.id,
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// POST /api/predefined/:id/approve  — admin approves submission
router.post('/:id/approve', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      `UPDATE predefined_chores
          SET pending_approval=FALSE, is_active=TRUE, approved_by=$1
        WHERE id=$2 RETURNING *`,
      [req.user.id, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// DELETE /api/predefined/:id  — parent/admin hard-deletes from list
router.delete('/:id', requireAuth, requireParent, async (req, res) => {
  try {
    await db.query('DELETE FROM predefined_chores WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

module.exports = router;
