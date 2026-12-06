/**
 * Banking routes — /api/banking/*
 */
const express  = require('express');
const router   = express.Router();
const db       = require('../db');
const config   = require('../config');
const path     = require('path');
const fs       = require('fs');
const sharp    = require('sharp');
const { requireAuth, requireParent, blockKiosk } = require('../middleware/auth');
const { sendNotificationToUser, sendNotificationToRole } = require('../utils/notifications');
const upload   = require('../middleware/upload');

// ── Balance helpers ───────────────────────────────────────────────────────────

// `q` may be a pool-backed db or a transaction client — both expose .query()
async function creditBalance(userId, amount, q = db) {
  await q.query(
    `INSERT INTO bank_balances (user_id, balance, total_earned, total_spent, last_updated)
     VALUES ($1, $2, $2, 0, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       balance      = bank_balances.balance + $2,
       total_earned = bank_balances.total_earned + $2,
       last_updated = NOW()`,
    [userId, amount]
  );
}

async function debitBalance(userId, amount, q = db) {
  // Pass -amount as $2 to avoid PostgreSQL "operator is not unique" on the
  // unary minus of an untyped parameter ($2 vs -$2).
  await q.query(
    `INSERT INTO bank_balances (user_id, balance, total_earned, total_spent, last_updated)
     VALUES ($1, $2, 0, $3, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       balance      = bank_balances.balance + $2,
       total_spent  = bank_balances.total_spent + $3,
       last_updated = NOW()`,
    [userId, -amount, amount]
  );
}

async function logTxAction(txId, userId, userName, actionType, description, oldVal, newVal) {
  try {
    await db.query(
      `INSERT INTO transaction_audit_log (transaction_id, user_id, action_type, action_description, old_value, new_value)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [txId, userId || null, actionType, description,
       oldVal ? JSON.stringify(oldVal) : null,
       newVal ? JSON.stringify(newVal) : null]
    );
  } catch (err) { console.error('Banking audit error (non-fatal):', err.message); }
}

async function saveReceiptImage(buffer, txId, filename) {
  const dir = path.join(config.RECEIPTS_DIR, String(txId));
  fs.mkdirSync(dir, { recursive: true });
  const relPath = txId + '/' + filename;
  await sharp(buffer).resize({ width: 1280, height: 960, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 85 }).toFile(path.join(config.RECEIPTS_DIR, relPath));
  return relPath;
}

// ── GET /balance/:userId ──────────────────────────────────────────────────────

router.get('/balance/:userId', requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId);
  if (req.user.role === 'child' && req.user.id !== userId)
    return res.status(403).json({ error: 'Access denied' });

  const { rows } = await db.query(
    'SELECT balance, total_earned, total_spent FROM bank_balances WHERE user_id=$1',
    [userId]
  );
  res.json(rows.length ? rows[0] : { balance: 0, total_earned: 0, total_spent: 0 });
});

// ── GET /ledger/:userId ───────────────────────────────────────────────────────

router.get('/ledger/:userId', requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId);
  if (req.user.role === 'child' && req.user.id !== userId)
    return res.status(403).json({ error: 'Access denied' });

  // Children see only the active window (non-archived, last 90 days).
  // Parents and admins see everything — archived records are still readable.
  const isChild = req.user.role === 'child';
  const since = new Date();
  since.setDate(since.getDate() - config.LEDGER_ACTIVE_DISPLAY_DAYS);

  const baseSelect = `
    SELECT bt.*,
           te.has_receipt, te.receipt_image_path, te.no_receipt_penalty_applied,
           te.penalty_amount, te.invoice_mode, te.invoice_items,
           tp.explanation, tp.dispute_status, tp.image_path AS punishment_image_path,
           cb.name AS created_by_name,
           ab.name AS approved_by_name,
           dbu.name AS disputed_by_name,
           -- Full chore timeline, not just when the ledger row was written —
           -- created_at/approved_at on bank_transactions can lag the actual work by
           -- days (backlog approvals), which made the ledger impossible to
           -- troubleshoot against what the kid actually did and when.
           c.due_date     AS chore_due_date,
           c.created_at   AS chore_assigned_at,
           c.submitted_at AS chore_submitted_at,
           c.approved_at  AS chore_approved_at
    FROM bank_transactions bt
    LEFT JOIN transaction_expenses    te  ON te.transaction_id  = bt.id
    LEFT JOIN transaction_punishments tp  ON tp.transaction_id  = bt.id
    LEFT JOIN users cb  ON cb.id  = bt.created_by_user_id
    LEFT JOIN users ab  ON ab.id  = bt.approved_by_user_id
    LEFT JOIN users dbu ON dbu.id = bt.disputed_by_user_id
    LEFT JOIN chores c  ON c.id   = bt.chore_id`;

  const { rows: txs } = isChild
    ? await db.query(
        baseSelect + ` WHERE bt.user_id = $1 AND bt.created_at >= $2 AND bt.archived = FALSE ORDER BY bt.created_at DESC`,
        [userId, since]
      )
    : await db.query(
        baseSelect + ` WHERE bt.user_id = $1 ORDER BY bt.created_at DESC`,
        [userId]
      );

  const txIds = txs.map(t => t.id);

  // Attach notes
  let notes = [];
  if (txIds.length) {
    const { rows } = await db.query(
      `SELECT tn.*, u.name AS user_name FROM transaction_notes tn
       JOIN users u ON u.id = tn.user_id
       WHERE tn.transaction_id = ANY($1::int[]) ORDER BY tn.created_at ASC`,
      [txIds]
    );
    notes = rows;
  }
  const notesByTx = {};
  notes.forEach(n => { (notesByTx[n.transaction_id] = notesByTx[n.transaction_id] || []).push(n); });

  // Attach chore images for earnings transactions (reference + proof)
  const choreIds = [...new Set(txs.filter(t => t.chore_id).map(t => t.chore_id))];
  const imagesByChore = {};
  if (choreIds.length) {
    const { rows: imgs } = await db.query(
      `SELECT * FROM chore_images WHERE chore_id = ANY($1::int[]) ORDER BY created_at ASC`,
      [choreIds]
    );
    imgs.forEach(img => {
      (imagesByChore[img.chore_id] = imagesByChore[img.chore_id] || []).push(img);
    });
  }

  const transactions = txs.map(tx => ({
    ...tx,
    notes:        notesByTx[tx.id] || [],
    chore_images: tx.chore_id ? (imagesByChore[tx.chore_id] || []) : [],
  }));

  // Parent sees unpaid chores in red ("NOT COMPLETED")
  let unpaidChores = [];
  if (req.user.role !== 'child') {
    const { rows: unp } = await db.query(
      `SELECT id, task_name, status, created_at, due_date, is_paid_chore
       FROM chores
       WHERE assigned_user_id=$1 AND is_paid_chore=FALSE AND status NOT IN ('paid','deleted')
       ORDER BY created_at DESC`,
      [userId]
    );
    unpaidChores = unp;
  }

  res.json({ transactions, unpaidChores });
});

// ── GET /transaction/:id ─────────────────────────────────────────────────────

router.get('/transaction/:id', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT bt.*,
            te.has_receipt, te.receipt_image_path, te.no_receipt_penalty_applied,
            te.penalty_amount, te.invoice_mode, te.invoice_items,
            tp.explanation, tp.dispute_status, tp.image_path AS punishment_image_path,
            cb.name AS created_by_name, ab.name AS approved_by_name,
            c.due_date AS chore_due_date,
            c.created_at AS chore_assigned_at,
            c.submitted_at AS chore_submitted_at,
            c.approved_at AS chore_approved_at
     FROM bank_transactions bt
     LEFT JOIN transaction_expenses    te ON te.transaction_id = bt.id
     LEFT JOIN transaction_punishments tp ON tp.transaction_id = bt.id
     LEFT JOIN users cb ON cb.id = bt.created_by_user_id
     LEFT JOIN users ab ON ab.id = bt.approved_by_user_id
     LEFT JOIN chores c ON c.id = bt.chore_id
     WHERE bt.id=$1`,
    [req.params.id]
  );
  if (!rows.length) return res.status(404).json({ error: 'Transaction not found' });
  const tx = rows[0];
  if (req.user.role === 'child' && tx.user_id !== req.user.id)
    return res.status(403).json({ error: 'Access denied' });

  const { rows: notes } = await db.query(
    `SELECT tn.*, u.name AS user_name FROM transaction_notes tn
     JOIN users u ON u.id = tn.user_id
     WHERE tn.transaction_id=$1 ORDER BY tn.created_at ASC`,
    [tx.id]
  );
  const { rows: auditLog } = await db.query(
    'SELECT * FROM transaction_audit_log WHERE transaction_id=$1 ORDER BY created_at ASC',
    [tx.id]
  );
  res.json({ ...tx, notes, auditLog });
});

// ── POST /expense  (kid creates) ─────────────────────────────────────────────

router.post('/expense', requireAuth, blockKiosk,
  upload.fields([{ name: 'receipt', maxCount: 1 }, { name: 'items', maxCount: 21 }]),
  async (req, res) => {
    try {
      const { description, amount, invoice_mode, invoice_items } = req.body;
      if (!description || !amount)
        return res.status(400).json({ error: 'Description and amount required' });

      const amountNum = parseFloat(amount);
      if (isNaN(amountNum) || amountNum <= 0)
        return res.status(400).json({ error: 'Invalid amount' });

      const userId = req.user.id;
      const { rows: balRows } = await db.query(
        'SELECT balance FROM bank_balances WHERE user_id=$1', [userId]
      );
      const balance = balRows.length ? parseFloat(balRows[0].balance) : 0;
      const lowBalance = config.KID_SPENDING_BLOCKED_AT_ZERO && balance <= 0;

      const { rows: [tx] } = await db.query(
        `INSERT INTO bank_transactions
           (user_id, transaction_type, amount, description, status, created_by_user_id)
         VALUES ($1,'expense',$2,$3,'pending',$1) RETURNING *`,
        [userId, amountNum, description.trim()]
      );

      let receiptPath = null;
      let hasReceipt = false;

      if (req.files && req.files.receipt && req.files.receipt[0]) {
        receiptPath = await saveReceiptImage(req.files.receipt[0].buffer, tx.id, 'receipt.webp');
        hasReceipt = true;
      }

      let parsedItems = null;
      if (invoice_items) { try { parsedItems = JSON.parse(invoice_items); } catch (e) {} }

      // Item photos (used instead of receipt = warning flag)
      if (req.files && req.files.items && req.files.items.length) {
        const dir = path.join(config.RECEIPTS_DIR, String(tx.id), 'items');
        fs.mkdirSync(dir, { recursive: true });
        for (let i = 0; i < req.files.items.length; i++) {
          await saveReceiptImage(req.files.items[i].buffer, tx.id, 'items/' + i + '.webp');
        }
      }

      await db.query(
        `INSERT INTO transaction_expenses (transaction_id, has_receipt, receipt_image_path, invoice_mode, invoice_items)
         VALUES ($1,$2,$3,$4,$5)`,
        [tx.id, hasReceipt, receiptPath, invoice_mode || 'simple', parsedItems ? JSON.stringify(parsedItems) : null]
      );

      await logTxAction(tx.id, userId, req.user.name, 'created',
        'Expense request ₢' + amountNum.toFixed(2) + ': ' + description);

      await sendNotificationToRole('parent', {
        title: '💳 Expense Request',
        body: req.user.name + ' wants to spend ₢' + amountNum.toFixed(2) + ': ' + description,
        tag: 'expense-' + tx.id,
        data: { transactionId: tx.id, type: 'expense_request' },
      });

      res.status(201).json(Object.assign({}, tx, { low_balance: lowBalance }));
    } catch (err) {
      console.error('POST /expense error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// ── POST /expense/parent  (parent charges kid directly) ──────────────────────

router.post('/expense/parent', requireAuth, requireParent,
  upload.fields([{ name: 'receipt', maxCount: 1 }]),
  async (req, res) => {
    try {
      const { user_id, description, amount, invoice_mode, invoice_items } = req.body;
      if (!user_id || !description || !amount)
        return res.status(400).json({ error: 'user_id, description, and amount required' });

      const amountNum = parseFloat(amount);
      if (isNaN(amountNum) || amountNum <= 0)
        return res.status(400).json({ error: 'Invalid amount' });

      const { rows: [tx] } = await db.query(
        `INSERT INTO bank_transactions
           (user_id, transaction_type, amount, description, status, created_by_user_id, approved_by_user_id, approved_at)
         VALUES ($1,'expense',$2,$3,'approved',$4,$4,NOW()) RETURNING *`,
        [parseInt(user_id), amountNum, description.trim(), req.user.id]
      );

      let receiptPath = null;
      let hasReceipt = false;
      if (req.files && req.files.receipt && req.files.receipt[0]) {
        receiptPath = await saveReceiptImage(req.files.receipt[0].buffer, tx.id, 'receipt.webp');
        hasReceipt = true;
      }

      let parsedItems = null;
      if (invoice_items) { try { parsedItems = JSON.parse(invoice_items); } catch (e) {} }

      await db.query(
        `INSERT INTO transaction_expenses (transaction_id, has_receipt, receipt_image_path, invoice_mode, invoice_items)
         VALUES ($1,$2,$3,$4,$5)`,
        [tx.id, hasReceipt, receiptPath, invoice_mode || 'simple', parsedItems ? JSON.stringify(parsedItems) : null]
      );

      await debitBalance(parseInt(user_id), amountNum);

      await logTxAction(tx.id, req.user.id, req.user.name, 'parent_charged',
        'Parent charged ₢' + amountNum.toFixed(2) + ': ' + description);

      await sendNotificationToUser(parseInt(user_id), {
        title: '💳 Expense Charged',
        body: '₢' + amountNum.toFixed(2) + ' charged by ' + req.user.name + ': ' + description,
        tag: 'expense-' + tx.id,
        data: { transactionId: tx.id, type: 'expense_charged' },
      });

      res.status(201).json(tx);
    } catch (err) {
      console.error('POST /expense/parent error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// ── PUT /expense/:id/approve ──────────────────────────────────────────────────

router.put('/expense/:id/approve', requireAuth, requireParent, async (req, res) => {
  try {
    const { apply_penalty } = req.body;
    const { rows } = await db.query(
      `SELECT bt.*, te.has_receipt, te.no_receipt_penalty_applied
       FROM bank_transactions bt
       LEFT JOIN transaction_expenses te ON te.transaction_id = bt.id
       WHERE bt.id=$1 AND bt.transaction_type='expense' AND bt.status='pending'`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Expense not found or not pending' });
    const tx = rows[0];

    let finalAmount = parseFloat(tx.amount);
    let penaltyAmount = 0;
    if (apply_penalty && !tx.has_receipt) {
      penaltyAmount = parseFloat((finalAmount * config.RECEIPT_PENALTY_PERCENTAGE / 100).toFixed(2));
      finalAmount = parseFloat((finalAmount + penaltyAmount).toFixed(2));
    }

    // Status guard + transaction: a double-tapped Approve (or two parents racing)
    // can only debit once; balance change commits atomically (2026-07-11 audit).
    const claimed = await db.withTransaction(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE bank_transactions SET status='approved', approved_by_user_id=$1, approved_at=NOW(), amount=$2
          WHERE id=$3 AND status='pending'`,
        [req.user.id, finalAmount, tx.id]
      );
      if (!rowCount) return false;
      if (penaltyAmount > 0) {
        await client.query(
          `UPDATE transaction_expenses SET no_receipt_penalty_applied=TRUE, penalty_amount=$1 WHERE transaction_id=$2`,
          [penaltyAmount, tx.id]
        );
      }
      await debitBalance(tx.user_id, finalAmount, client);
      return true;
    });
    if (!claimed) return res.status(409).json({ error: 'Expense was already processed' });
    await logTxAction(tx.id, req.user.id, req.user.name, 'approved',
      'Approved ₢' + finalAmount.toFixed(2) + (penaltyAmount > 0 ? ' (+₢' + penaltyAmount.toFixed(2) + ' no-receipt penalty)' : ''));

    await sendNotificationToUser(tx.user_id, {
      title: '✅ Expense Approved',
      body: 'Your expense of ₢' + finalAmount.toFixed(2) + ' was approved',
      tag: 'expense-' + tx.id,
      data: { transactionId: tx.id, type: 'expense_approved' },
    });
    res.json({ ok: true, final_amount: finalAmount, penalty_amount: penaltyAmount });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── PUT /expense/:id/reject ───────────────────────────────────────────────────

router.put('/expense/:id/reject', requireAuth, requireParent, async (req, res) => {
  try {
    const { note } = req.body;
    if (!note || note.trim().length < config.MIN_EXPENSE_REJECTION_NOTE_LENGTH)
      return res.status(400).json({ error: 'Rejection reason must be at least ' + config.MIN_EXPENSE_REJECTION_NOTE_LENGTH + ' characters' });

    const { rows } = await db.query(
      `SELECT * FROM bank_transactions WHERE id=$1 AND transaction_type='expense' AND status='pending'`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Expense not found or not pending' });
    const tx = rows[0];

    await db.query(`UPDATE bank_transactions SET status='rejected' WHERE id=$1`, [tx.id]);
    await db.query(
      `INSERT INTO transaction_notes (transaction_id, user_id, note_text, note_type) VALUES ($1,$2,$3,'parent_response')`,
      [tx.id, req.user.id, note.trim()]
    );
    await logTxAction(tx.id, req.user.id, req.user.name, 'rejected', 'Rejected: ' + note.trim());
    await sendNotificationToUser(tx.user_id, {
      title: '❌ Expense Rejected',
      body: 'Your expense was rejected: ' + note.trim(),
      tag: 'expense-' + tx.id,
      data: { transactionId: tx.id, type: 'expense_rejected' },
    });
    res.json({ ok: true });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── PUT /expense/:id/reverse ──────────────────────────────────────────────────

router.put('/expense/:id/reverse', requireAuth, requireParent, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM bank_transactions WHERE id=$1 AND transaction_type='expense' AND status='approved'`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Expense not found or not approved' });
    const tx = rows[0];

    const daysSince = (Date.now() - new Date(tx.approved_at || tx.created_at)) / 86400000;
    const isFullRefund = daysSince <= config.EXPENSE_REVERSAL_WINDOW_DAYS;
    const amount = parseFloat(tx.amount);

    // Status guard first (claims the tx — double-tap can't refund twice), then
    // reversal row + credit commit atomically with it (2026-07-11 audit).
    const reversal = await db.withTransaction(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE bank_transactions SET status='reversed' WHERE id=$1 AND status='approved'`,
        [tx.id]
      );
      if (!rowCount) return null;
      const { rows: [rev] } = await client.query(
        `INSERT INTO bank_transactions
           (user_id, transaction_type, amount, description, status, created_by_user_id, approved_by_user_id, approved_at, reversal_of_id)
         VALUES ($1,'earnings',$2,$3,'approved',$4,$4,NOW(),$5) RETURNING *`,
        [tx.user_id, amount,
         'Reversal: ' + tx.description + (!isFullRefund ? ' (late reversal)' : ''),
         req.user.id, tx.id]
      );
      await creditBalance(tx.user_id, amount, client);
      return rev;
    });
    if (!reversal) return res.status(409).json({ error: 'Expense was already reversed' });

    await logTxAction(tx.id, req.user.id, req.user.name, 'reversed',
      (isFullRefund ? 'Full refund' : 'Late reversal') + ' ₢' + amount.toFixed(2));

    await sendNotificationToUser(tx.user_id, {
      title: '↩️ Expense Reversed',
      body: '₢' + amount.toFixed(2) + ' has been refunded',
      tag: 'reversal-' + reversal.id,
      data: { transactionId: reversal.id, type: 'expense_reversed' },
    });
    res.json({ ok: true, is_full_refund: isFullRefund, reversal_id: reversal.id });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── POST /punishment ──────────────────────────────────────────────────────────

router.post('/punishment', requireAuth, requireParent, upload.single('image'), async (req, res) => {
  try {
    const { user_id, amount, description, explanation } = req.body;
    if (!user_id || !amount || !description || !explanation)
      return res.status(400).json({ error: 'user_id, amount, description, and explanation required' });
    if (explanation.trim().length < config.MIN_PUNISHMENT_EXPLANATION_LENGTH)
      return res.status(400).json({ error: 'Explanation must be at least ' + config.MIN_PUNISHMENT_EXPLANATION_LENGTH + ' characters' });

    const amountNum = parseFloat(amount);
    if (isNaN(amountNum) || amountNum <= 0)
      return res.status(400).json({ error: 'Invalid amount' });

    const disputeEnd = new Date(Date.now() + config.PUNISHMENT_DISPUTE_WINDOW_HOURS * 3600000);

    const { rows: [tx] } = await db.query(
      `INSERT INTO bank_transactions
         (user_id, transaction_type, amount, description, status, created_by_user_id, dispute_window_end)
       VALUES ($1,'punishment',$2,$3,'pending',$4,$5) RETURNING *`,
      [parseInt(user_id), amountNum, description.trim(), req.user.id, disputeEnd]
    );

    let imagePath = null;
    if (req.file) {
      imagePath = await saveReceiptImage(req.file.buffer, tx.id, 'punishment.webp');
    }

    await db.query(
      `INSERT INTO transaction_punishments (transaction_id, explanation, dispute_status, image_path) VALUES ($1,$2,'none',$3)`,
      [tx.id, explanation.trim(), imagePath]
    );
    await logTxAction(tx.id, req.user.id, req.user.name, 'created',
      'Punishment ₢' + amountNum.toFixed(2) + ': ' + description + ' (7-day dispute window)');

    await sendNotificationToUser(parseInt(user_id), {
      title: '⚠️ Punishment Issued',
      body: '₢' + amountNum.toFixed(2) + ' punishment by ' + req.user.name + ': ' + description,
      tag: 'punishment-' + tx.id,
      data: { transactionId: tx.id, type: 'punishment_issued' },
    });
    await sendNotificationToRole('parent', {
      title: '⚠️ Punishment Notice',
      body: req.user.name + ' issued ₢' + amountNum.toFixed(2) + ' punishment: ' + description,
      tag: 'punishment-' + tx.id,
      data: { transactionId: tx.id, type: 'punishment_issued' },
    });
    res.status(201).json(tx);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── PUT /punishment/:id/dispute ───────────────────────────────────────────────

router.put('/punishment/:id/dispute', requireAuth, blockKiosk, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT bt.*, tp.dispute_status FROM bank_transactions bt
       JOIN transaction_punishments tp ON tp.transaction_id=bt.id
       WHERE bt.id=$1 AND bt.transaction_type='punishment' AND bt.status='pending'`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Punishment not found or not pending' });
    const tx = rows[0];

    // Only the child who received the punishment (or an admin) may dispute it
    if (req.user.role === 'child' && tx.user_id !== req.user.id)
      return res.status(403).json({ error: 'You can only dispute your own punishments' });
    // Prevent the issuer from disputing their own issuance
    if (tx.created_by_user_id === req.user.id)
      return res.status(400).json({ error: 'Cannot dispute a punishment you issued' });
    if (new Date() > new Date(tx.dispute_window_end))
      return res.status(400).json({ error: 'Dispute window has closed' });

    const { reason } = req.body;
    if (!reason || reason.trim().length < 10)
      return res.status(400).json({ error: 'Dispute reason must be at least 10 characters' });

    await db.query(
      `UPDATE bank_transactions SET status='disputed', disputed_by_user_id=$1, disputed_at=NOW() WHERE id=$2`,
      [req.user.id, tx.id]
    );
    await db.query(
      `UPDATE transaction_punishments SET dispute_status='disputed' WHERE transaction_id=$1`, [tx.id]
    );
    await db.query(
      `INSERT INTO transaction_notes (transaction_id, user_id, note_text, note_type) VALUES ($1,$2,$3,'dispute_reason')`,
      [tx.id, req.user.id, reason.trim()]
    );
    await logTxAction(tx.id, req.user.id, req.user.name, 'disputed', 'Disputed: ' + reason.trim());
    await sendNotificationToUser(tx.created_by_user_id, {
      title: '⚠️ Punishment Disputed',
      body: req.user.name + ' disputed the punishment: ' + reason.trim(),
      tag: 'punishment-' + tx.id,
      data: { transactionId: tx.id, type: 'punishment_disputed' },
    });
    res.json({ ok: true });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── PUT /punishment/:id/approve ───────────────────────────────────────────────

router.put('/punishment/:id/approve', requireAuth, requireParent, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT bt.*, tp.dispute_status FROM bank_transactions bt
       JOIN transaction_punishments tp ON tp.transaction_id=bt.id
       WHERE bt.id=$1 AND bt.transaction_type='punishment' AND bt.status IN ('pending','disputed')`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Punishment not found or cannot be approved' });
    const tx = rows[0];
    const amount = parseFloat(tx.amount);

    // Status guard + transaction — double-tap can only debit once (2026-07-11 audit).
    const claimed = await db.withTransaction(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE bank_transactions SET status='approved', approved_by_user_id=$1, approved_at=NOW()
          WHERE id=$2 AND status IN ('pending','disputed')`,
        [req.user.id, tx.id]
      );
      if (!rowCount) return false;
      if (tx.dispute_status === 'disputed') {
        await client.query(
          `UPDATE transaction_punishments SET dispute_status='resolved' WHERE transaction_id=$1`, [tx.id]
        );
      }
      await debitBalance(tx.user_id, amount, client);
      return true;
    });
    if (!claimed) return res.status(409).json({ error: 'Punishment was already processed' });
    await logTxAction(tx.id, req.user.id, req.user.name, 'approved',
      'Punishment approved, deducted ₢' + amount.toFixed(2));
    await sendNotificationToUser(tx.user_id, {
      title: '⚠️ Punishment Applied',
      body: '₢' + amount.toFixed(2) + ' punishment deducted from your balance',
      tag: 'punishment-' + tx.id,
      data: { transactionId: tx.id, type: 'punishment_applied' },
    });
    res.json({ ok: true });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── PUT /punishment/:id/cancel ────────────────────────────────────────────────
// Cancels a pending/disputed punishment (no balance effect).
// Also handles reversing an already-approved punishment (refunds balance).

router.put('/punishment/:id/cancel', requireAuth, requireParent, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM bank_transactions WHERE id=$1 AND transaction_type='punishment' AND status IN ('pending','disputed','approved')`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Punishment not found or cannot be cancelled' });
    const tx = rows[0];
    const amount = parseFloat(tx.amount);
    const wasApplied = tx.status === 'approved'; // balance was already debited

    // Guard on the exact status we read — if it changed since the SELECT
    // (e.g. another parent approved/cancelled), bail instead of mis-refunding.
    const claimed = await db.withTransaction(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE bank_transactions SET status='cancelled' WHERE id=$1 AND status=$2`,
        [tx.id, tx.status]
      );
      if (!rowCount) return false;
      if (wasApplied) await creditBalance(tx.user_id, amount, client);
      return true;
    });
    if (!claimed) return res.status(409).json({ error: 'Punishment status changed — reload and try again' });

    if (wasApplied) {
      await logTxAction(tx.id, req.user.id, req.user.name, 'reversed',
        'Punishment reversed by ' + req.user.name + ' — ₢' + amount.toFixed(2) + ' refunded');
      await sendNotificationToUser(tx.user_id, {
        title: '✅ Punishment Reversed',
        body: '₢' + amount.toFixed(2) + ' has been refunded — punishment overridden by ' + req.user.name,
        tag: 'punishment-' + tx.id,
        data: { transactionId: tx.id, type: 'punishment_reversed' },
      });
    } else {
      await logTxAction(tx.id, req.user.id, req.user.name, 'cancelled', 'Punishment cancelled');
      await sendNotificationToUser(tx.user_id, {
        title: '✅ Punishment Cancelled',
        body: '₢' + amount.toFixed(2) + ' punishment has been cancelled',
        tag: 'punishment-' + tx.id,
        data: { transactionId: tx.id, type: 'punishment_cancelled' },
      });
    }
    res.json({ ok: true, reversed: wasApplied });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── PATCH /punishment/:id/amount — edit punishment value (parent/admin only) ──

router.patch('/punishment/:id/amount', requireAuth, requireParent, async (req, res) => {
  const { amount } = req.body;
  const amountNum = parseFloat(amount);
  if (!amount || isNaN(amountNum) || amountNum <= 0) {
    return res.status(400).json({ error: 'Valid positive amount required' });
  }
  try {
    const { rows } = await db.query(
      `SELECT * FROM bank_transactions
        WHERE id=$1 AND transaction_type='punishment'
          AND status NOT IN ('approved','cancelled','reversed')`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Punishment not found or cannot be edited' });

    const newAmt = parseFloat(amountNum.toFixed(2));
    await db.query(`UPDATE bank_transactions SET amount=$1 WHERE id=$2`, [newAmt, req.params.id]);
    await logTxAction(req.params.id, req.user.id, req.user.name, 'amount_edited',
      `Amount updated to ${config.CURRENCY_SYMBOL}${newAmt.toFixed(2)} by ${req.user.name}`);
    res.json({ ok: true });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── POST /note/:transactionId ─────────────────────────────────────────────────

router.post('/note/:transactionId', requireAuth, blockKiosk, async (req, res) => {
  try {
    const { note_text, note_type } = req.body;
    if (!note_text || !note_text.trim()) return res.status(400).json({ error: 'Note text required' });

    const validTypes = req.user.role === 'child' ? ['kid_question'] : ['parent_response', 'dispute_reason'];
    if (!validTypes.includes(note_type))
      return res.status(400).json({ error: 'Invalid note type for your role' });

    const { rows: txRows } = await db.query(
      `SELECT * FROM bank_transactions WHERE id=$1`, [req.params.transactionId]
    );
    if (!txRows.length) return res.status(404).json({ error: 'Transaction not found' });
    const tx = txRows[0];
    if (req.user.role === 'child' && tx.user_id !== req.user.id)
      return res.status(403).json({ error: 'Access denied' });

    const { rows: [note] } = await db.query(
      `INSERT INTO transaction_notes (transaction_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4) RETURNING *`,
      [tx.id, req.user.id, note_text.trim(), note_type]
    );

    // Notify the other party
    const senderName = req.user.name;
    const preview    = note_text.trim().slice(0, 60) + (note_text.length > 60 ? '…' : '');
    if (req.user.role === 'child') {
      // Kid sent message → notify parents
      await sendNotificationToRole('parent', {
        title: `💬 Message from ${senderName}`,
        body: preview,
        tag: `chat-tx-${tx.id}`,
        data: { transactionId: tx.id, type: 'chat_message' },
      });
    } else {
      // Parent sent message → notify the kid
      await sendNotificationToUser(tx.user_id, {
        title: `💬 Message from ${senderName}`,
        body: preview,
        tag: `chat-tx-${tx.id}`,
        data: { transactionId: tx.id, type: 'chat_message' },
      });
    }

    res.status(201).json(note);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── GET /statements/:userId ───────────────────────────────────────────────────

router.get('/statements/:userId', requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId);
  if (req.user.role === 'child' && req.user.id !== userId)
    return res.status(403).json({ error: 'Access denied' });
  const { rows } = await db.query(
    `SELECT * FROM monthly_statements WHERE user_id=$1 ORDER BY year DESC, month DESC`, [userId]
  );
  res.json(rows);
});

// ── GET /statements/:userId/:year/:month ──────────────────────────────────────

router.get('/statements/:userId/:year/:month', requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId);
  if (req.user.role === 'child' && req.user.id !== userId)
    return res.status(403).json({ error: 'Access denied' });

  const year  = parseInt(req.params.year);
  const month = parseInt(req.params.month);

  const { rows } = await db.query(
    `SELECT * FROM monthly_statements WHERE user_id=$1 AND year=$2 AND month=$3`, [userId, year, month]
  );
  if (!rows.length) return res.status(404).json({ error: 'Statement not found' });

  const stmt = rows[0];
  if (!stmt.pdf_path) return res.status(404).json({ error: 'PDF not yet generated' });

  const pdfPath = path.join(config.STATEMENTS_DIR, stmt.pdf_path);
  if (!fs.existsSync(pdfPath)) return res.status(404).json({ error: 'PDF file missing' });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="statement-' + year + '-' + month + '.pdf"');
  fs.createReadStream(pdfPath).pipe(res);
});

// ── GET /receipt/:transactionId ───────────────────────────────────────────────

router.get('/receipt/:transactionId', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT bt.user_id, te.receipt_image_path FROM bank_transactions bt
     JOIN transaction_expenses te ON te.transaction_id=bt.id
     WHERE bt.id=$1`, [req.params.transactionId]
  );
  if (!rows.length || !rows[0].receipt_image_path)
    return res.status(404).json({ error: 'Receipt not found' });
  const tx = rows[0];
  if (req.user.role === 'child' && tx.user_id !== req.user.id)
    return res.status(403).json({ error: 'Access denied' });

  const receiptsRoot = path.resolve(config.RECEIPTS_DIR);
  const filePath = path.resolve(receiptsRoot, tx.receipt_image_path);
  if (!filePath.startsWith(receiptsRoot + path.sep)) return res.status(400).json({ error: 'Invalid path' });
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });
  res.setHeader('Content-Type', 'image/webp');
  fs.createReadStream(filePath).pipe(res);
});

// ── GET /punishment-image/:transactionId ──────────────────────────────────────

router.get('/punishment-image/:transactionId', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT bt.user_id, tp.image_path FROM bank_transactions bt
     JOIN transaction_punishments tp ON tp.transaction_id = bt.id
     WHERE bt.id=$1`, [req.params.transactionId]
  );
  if (!rows.length || !rows[0].image_path)
    return res.status(404).json({ error: 'Image not found' });
  const tx = rows[0];
  if (req.user.role === 'child' && tx.user_id !== req.user.id)
    return res.status(403).json({ error: 'Access denied' });

  const receiptsRoot = path.resolve(config.RECEIPTS_DIR);
  const filePath = path.resolve(receiptsRoot, tx.image_path);
  if (!filePath.startsWith(receiptsRoot + path.sep)) return res.status(400).json({ error: 'Invalid path' });
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found' });
  res.setHeader('Content-Type', 'image/webp');
  fs.createReadStream(filePath).pipe(res);
});

// ── GET /pending-expenses  (parent only) ──────────────────────────────────────

router.get('/pending-expenses', requireAuth, requireParent, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT bt.id, bt.user_id, bt.amount, bt.description, bt.created_at,
              u.name AS user_name, u.avatar_color AS user_avatar_color,
              te.has_receipt, te.receipt_image_path, te.invoice_mode, te.invoice_items
         FROM bank_transactions bt
         JOIN users u ON u.id = bt.user_id
         LEFT JOIN transaction_expenses te ON te.transaction_id = bt.id
        WHERE bt.transaction_type = 'expense' AND bt.status = 'pending'
          AND u.role = 'child' AND u.is_active = TRUE
        ORDER BY bt.created_at ASC`
    );
    res.json(rows);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Internal server error' }); }
});

// ── GET /family  (parent only) ────────────────────────────────────────────────

router.get('/family', requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.avatar_color, u.role,
            COALESCE(bb.balance,0) AS balance,
            COALESCE(bb.total_earned,0) AS total_earned,
            COALESCE(bb.total_spent,0) AS total_spent,
            (SELECT COUNT(*) FROM bank_transactions bt
             WHERE bt.user_id=u.id AND bt.status IN ('pending','disputed')) AS pending_count,
            COALESCE((SELECT SUM(bt.amount) FROM bank_transactions bt
             WHERE bt.user_id=u.id AND bt.transaction_type='earnings'
               AND bt.status='approved' AND bt.created_at >= NOW() - INTERVAL '7 days'),0) AS week_earned,
            COALESCE((SELECT SUM(bt.amount) FROM bank_transactions bt
             WHERE bt.user_id=u.id AND bt.transaction_type IN ('expense','punishment')
               AND bt.status='approved' AND bt.created_at >= NOW() - INTERVAL '7 days'),0) AS week_spent
     FROM users u
     LEFT JOIN bank_balances bb ON bb.user_id=u.id
     WHERE u.role='child' AND u.is_active=TRUE
     ORDER BY u.name ASC`
  );
  res.json(rows);
});

module.exports = router;
module.exports.creditBalance = creditBalance;
module.exports.debitBalance  = debitBalance;
