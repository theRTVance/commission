/**
 * Banking cron jobs:
 * 1. Punishment auto-approve (every 15 minutes)
 * 2. Monthly statement generation (last day of month at 23:59)
 * 3. Transaction archiving (daily at 3am — archive > 90 days old)
 */

const cron    = require('node-cron');
const db      = require('../db');
const config  = require('../config');
const path    = require('path');
const fs      = require('fs');
const sharp   = require('sharp');
const { sendNotificationToUser, sendNotificationToRole } = require('../utils/notifications');

// ── 1. Punishment auto-approve (every 15 minutes) ────────────────────────────

cron.schedule('*/15 * * * *', async () => {
  if (!config.PUNISHMENT_AUTO_APPROVE_ON_TIMEOUT) return;
  try {
    const { rows } = await db.query(
      `SELECT * FROM bank_transactions
       WHERE transaction_type='punishment' AND status='pending'
         AND dispute_window_end < NOW()`
    );
    for (const tx of rows) {
      const amount = parseFloat(tx.amount);
      await db.query(
        `UPDATE bank_transactions
         SET status='approved', auto_approved=TRUE, approved_at=NOW()
         WHERE id=$1`,
        [tx.id]
      );
      // Debit balance
      await db.query(
        `INSERT INTO bank_balances (user_id, balance, total_earned, total_spent, last_updated)
         VALUES ($1, -$2, 0, $2, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           balance     = bank_balances.balance - $2,
           total_spent = bank_balances.total_spent + $2,
           last_updated = NOW()`,
        [tx.user_id, amount]
      );
      await db.query(
        `INSERT INTO transaction_audit_log (transaction_id, action_type, action_description)
         VALUES ($1, 'auto_approved', 'Punishment auto-approved after dispute window expired')`,
        [tx.id]
      );
      await sendNotificationToUser(tx.user_id, {
        title: '\u26A0\uFE0F Punishment Auto-Applied',
        body: '\u20a2' + amount.toFixed(2) + ' punishment was automatically applied (dispute window expired)',
        tag: 'punishment-' + tx.id,
        data: { transactionId: tx.id, type: 'punishment_applied' },
      });
      console.log('[CRON] Auto-approved punishment ' + tx.id + ' for user ' + tx.user_id + ': \u20a2' + amount);
    }
  } catch (err) {
    console.error('[CRON] Punishment auto-approve error:', err);
  }
});

// ── 2. Monthly statement generation (23:59 on last day of month) ───────────

cron.schedule('59 23 28-31 * *', async () => {
  if (!config.AUTO_GENERATE_MONTHLY_STATEMENT) return;
  const now = config.getNow();
  // Only run on the actual last day of the month
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (tomorrow.getMonth() === now.getMonth()) return; // Not the last day

  try {
    const year  = now.getFullYear();
    const month = now.getMonth() + 1;
    console.log('[CRON] Generating statements for ' + year + '-' + month + '...');

    const { rows: kids } = await db.query(
      `SELECT id, name FROM users WHERE role='child' AND is_active=TRUE`
    );

    for (const kid of kids) {
      await generateStatement(kid.id, year, month);
    }
  } catch (err) {
    console.error('[CRON] Statement generation error:', err);
  }
});

// ── 3. Archive old transactions (daily at 3am) ────────────────────────────────

async function runArchiveJob(cutoffDays) {
  const cutoff = config.getNow();
  cutoff.setDate(cutoff.getDate() - (cutoffDays || config.LEDGER_ACTIVE_DISPLAY_DAYS));

  const { rows } = await db.query(
    `SELECT * FROM bank_transactions
     WHERE archived=FALSE AND created_at < $1
       AND status IN ('approved','rejected','cancelled','reversed')`,
    [cutoff]
  );

  const byUserMonth = {};
  for (const tx of rows) {
    const d = new Date(tx.created_at);
    const key = tx.user_id + '_' + d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
    if (!byUserMonth[key]) {
      byUserMonth[key] = {
        userId: tx.user_id,
        month: d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0'),
        txs: []
      };
    }
    byUserMonth[key].txs.push(tx);
  }

  for (const key of Object.keys(byUserMonth)) {
    const group = byUserMonth[key];
    const dir = path.join(config.ARCHIVES_DIR, group.month);
    fs.mkdirSync(dir, { recursive: true });
    const archivePath = path.join(dir, group.userId + '.json');
    let existing = [];
    try { existing = JSON.parse(fs.readFileSync(archivePath, 'utf8')); } catch (e) {}
    fs.writeFileSync(archivePath, JSON.stringify([...existing, ...group.txs], null, 2));
  }

  if (rows.length) {
    const ids = rows.map(r => r.id);
    const now = config.getNow();
    const archiveMonth = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0');
    await db.query(
      `UPDATE bank_transactions SET archived=TRUE, archived_month=$1 WHERE id=ANY($2::int[])`,
      [archiveMonth, ids]
    );
    console.log('[CRON] Archived ' + rows.length + ' transactions');
  }

  return rows.length;
}

cron.schedule('0 3 * * *', async () => {
  try {
    await runArchiveJob();
  } catch (err) {
    console.error('[CRON] Archive error:', err);
  }
});

// ── Statement generation helper ───────────────────────────────────────────────

async function generateStatement(userId, year, month) {
  const PDFDocument = require('pdfkit');

  const startDate = new Date(year, month - 1, 1);
  const endDate   = new Date(year, month, 0, 23, 59, 59);

  // Get transactions for the month
  const { rows: txs } = await db.query(
    `SELECT * FROM bank_transactions
     WHERE user_id=$1 AND created_at >= $2 AND created_at <= $3
       AND status IN ('approved','reversed')
     ORDER BY created_at ASC`,
    [userId, startDate, endDate]
  );

  // Calculate opening balance (balance before this month's txs)
  const { rows: balRows } = await db.query(
    'SELECT balance FROM bank_balances WHERE user_id=$1', [userId]
  );
  const currentBalance = balRows.length ? parseFloat(balRows[0].balance) : 0;

  let monthEarned = 0;
  let monthSpent  = 0;
  for (const tx of txs) {
    const amt = parseFloat(tx.amount);
    if (tx.transaction_type === 'earnings') monthEarned += amt;
    else monthSpent += amt;
  }

  // Approximate opening balance
  const closingBalance  = currentBalance;
  const openingBalance  = closingBalance - monthEarned + monthSpent;

  // Proof-of-work images for all earnings transactions this month
  // Also include markup images (annotated proofs) grouped by chore
  const choreIds = [...new Set(
    txs.filter(tx => tx.transaction_type === 'earnings' && tx.chore_id)
       .map(tx => tx.chore_id)
  )];

  // proofByChore: [{chore_id, task_name, buffers: [Buffer]}]
  const proofByChore = [];

  if (choreIds.length > 0) {
    const { rows } = await db.query(
      `SELECT ci.image_path, ci.chore_id, c.task_name, ci.image_type
       FROM chore_images ci
       JOIN chores c ON c.id = ci.chore_id
       WHERE ci.chore_id = ANY($1::int[])
         AND ci.image_type IN ('proof','markup')
       ORDER BY ci.chore_id, ci.image_type, ci.created_at`,
      [choreIds]
    );

    // Build an ordered list grouped by chore (preserve choreIds order = earnings order)
    const choreMap = {};
    // Use the earnings transaction order to determine chore order
    const orderedChoreIds = [...new Set(
      txs.filter(tx => tx.transaction_type === 'earnings' && tx.chore_id)
         .map(tx => tx.chore_id)
    )];

    for (const cid of orderedChoreIds) {
      choreMap[cid] = { chore_id: cid, task_name: null, buffers: [] };
    }

    for (const imgRow of rows) {
      if (!fs.existsSync(path.join(config.UPLOAD_DIR, imgRow.image_path))) continue;
      if (!choreMap[imgRow.chore_id]) continue;
      choreMap[imgRow.chore_id].task_name = imgRow.task_name;
      try {
        const buf = await sharp(path.join(config.UPLOAD_DIR, imgRow.image_path))
          .jpeg({ quality: 80 })
          .toBuffer();
        choreMap[imgRow.chore_id].buffers.push(buf);
      } catch (e) {
        // skip unreadable/corrupt images
      }
    }

    for (const cid of orderedChoreIds) {
      const entry = choreMap[cid];
      if (entry.task_name && entry.buffers.length > 0) {
        proofByChore.push(entry);
      }
    }
  }

  // Quick lookup: chore_id → image buffers
  const proofByChoreId = new Map(proofByChore.map(e => [e.chore_id, e.buffers]));

  // Generate PDF
  const stmtDir = path.join(config.STATEMENTS_DIR, String(year), String(month));
  fs.mkdirSync(stmtDir, { recursive: true });
  const pdfFilename = userId + '.pdf';
  const pdfPath     = path.join(stmtDir, pdfFilename);
  const relativePath = year + '/' + month + '/' + pdfFilename;

  const { rows: [user] } = await db.query('SELECT name FROM users WHERE id=$1', [userId]);
  const userName = user ? user.name : 'User ' + userId;

  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'LETTER' });
    const stream = fs.createWriteStream(pdfPath);
    doc.pipe(stream);

    const C = '\u20a2';
    const fmt = (n) => C + parseFloat(n).toFixed(2);

    // Page 1: Summary
    doc.fontSize(24).font('Helvetica-Bold').text('Commission Monthly Statement', { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(14).font('Helvetica').text(userName, { align: 'center' });
    doc.text(new Date(year, month-1).toLocaleString('default',{month:'long'}) + ' ' + year, { align: 'center' });
    doc.moveDown(1);

    doc.fontSize(12).font('Helvetica-Bold').text('Summary', { underline: true });
    doc.moveDown(0.5);
    doc.font('Helvetica');
    const tableData = [
      ['Opening Balance', fmt(openingBalance)],
      ['Total Earned',    fmt(monthEarned)],
      ['Total Spent',     fmt(monthSpent)],
      ['Closing Balance', fmt(closingBalance)],
    ];
    for (const [label, value] of tableData) {
      doc.fontSize(11).text(label, { continued: true });
      doc.text(value, { align: 'right' });
    }

    // Simple bar chart (earnings vs spending using rectangles)
    doc.moveDown(2);
    doc.fontSize(12).font('Helvetica-Bold').text('Earnings vs Spending', { underline: true });
    doc.moveDown(0.5);
    const chartX = 100, chartY = doc.y, chartH = 80, maxW = 300;
    const maxVal = Math.max(monthEarned, monthSpent, 1);
    const earnW = Math.round((monthEarned / maxVal) * maxW);
    const spentW = Math.round((monthSpent / maxVal) * maxW);
    doc.rect(chartX, chartY, earnW, 25).fill('#22c55e');
    doc.fill('#000').fontSize(9).text('Earned: ' + fmt(monthEarned), chartX + earnW + 5, chartY + 8);
    doc.rect(chartX, chartY + 35, spentW, 25).fill('#ef4444');
    doc.fill('#000').text('Spent: ' + fmt(monthSpent), chartX + spentW + 5, chartY + 43);

    // Page 2+: Transaction detail with inline proof-of-work images
    doc.addPage();
    doc.fontSize(16).font('Helvetica-Bold').text('Transaction Detail', { underline: true });
    doc.moveDown(0.5);

    const COLS  = 4;
    const GAP   = 6;
    const LEFT  = 50;
    const RIGHT = 545;
    const IMG_W = Math.floor((RIGHT - LEFT - (COLS - 1) * GAP) / COLS); // ~117 pt
    const IMG_H = Math.round(IMG_W * 0.75);                              // ~88 pt (4:3)

    if (!txs.length) {
      doc.fontSize(11).font('Helvetica').text('No transactions this month.');
    } else {
      for (const tx of txs) {
        const isEarning = tx.transaction_type === 'earnings';
        const dateStr   = new Date(tx.created_at).toLocaleDateString();
        const desc      = (tx.description || '').slice(0, 58);
        const amtStr    = (isEarning ? '+' : '\u2212') + fmt(tx.amount);
        const buffers   = isEarning && tx.chore_id ? (proofByChoreId.get(tx.chore_id) || []) : [];
        const imgRows   = Math.ceil(buffers.length / COLS);
        const spaceNeeded = 22 + (imgRows > 0 ? imgRows * (IMG_H + GAP) + 8 : 0);

        if (doc.y + spaceNeeded > 720) doc.addPage();

        // Thin rule before each transaction
        doc.moveTo(LEFT, doc.y).lineTo(RIGHT, doc.y)
           .strokeColor('#e2e8f0').lineWidth(0.5).stroke()
           .lineWidth(1).strokeColor('#000000');
        doc.moveDown(0.2);

        // Transaction row: Date | Description | Amount
        const rowY = doc.y;
        doc.fontSize(8).font('Helvetica').fillColor('#64748b')
           .text(dateStr, LEFT, rowY, { width: 75 });
        doc.font('Helvetica-Bold').fillColor('#1e293b')
           .text(desc, LEFT + 78, rowY, { width: 316 });
        doc.fillColor(isEarning ? '#16a34a' : '#dc2626')
           .text(amtStr, LEFT + 397, rowY, { width: 98, align: 'right' });
        doc.fillColor('#000000');
        doc.moveDown(0.6);

        // Inline proof images
        if (buffers.length > 0) {
          let col  = 0;
          let rowImgY = doc.y;

          for (const buf of buffers) {
            if (rowImgY + IMG_H > 730) {
              doc.addPage();
              rowImgY = 50;
              col     = 0;
            }
            const x = LEFT + col * (IMG_W + GAP);
            try { doc.image(buf, x, rowImgY, { fit: [IMG_W, IMG_H] }); } catch (e) { /* skip */ }
            col++;
            if (col >= COLS) { col = 0; rowImgY += IMG_H + GAP; }
          }

          if (col > 0) doc.y = rowImgY + IMG_H + GAP;
          doc.moveDown(0.6);
        }
      }
    }

    doc.end();
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  // Upsert statement record
  await db.query(
    `INSERT INTO monthly_statements (user_id, year, month, pdf_path, opening_balance, closing_balance, total_earned, total_spent, generated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
     ON CONFLICT (user_id,year,month) DO UPDATE SET
       pdf_path=EXCLUDED.pdf_path, opening_balance=EXCLUDED.opening_balance,
       closing_balance=EXCLUDED.closing_balance, total_earned=EXCLUDED.total_earned,
       total_spent=EXCLUDED.total_spent, generated_at=NOW()`,
    [userId, year, month, relativePath, openingBalance, closingBalance, monthEarned, monthSpent]
  );

  console.log('[CRON] Generated statement for user ' + userId + ': ' + year + '-' + month);

  // Notify the user that their statement is ready
  const monthName = new Date(year, month - 1).toLocaleString('default', { month: 'long' });
  const stmtLabel = monthName + ' ' + year;
  try {
    await sendNotificationToUser(userId, {
      title: '📄 Statement Ready',
      body: 'Your ' + stmtLabel + ' statement is ready to view.',
      tag: 'statement-' + userId + '-' + year + '-' + month,
      data: { type: 'statement', year, month, userId },
    });
    await sendNotificationToRole('parent', {
      title: '📄 Statement Ready',
      body: userName + "'s " + stmtLabel + ' statement is ready.',
      tag: 'statement-parent-' + userId + '-' + year + '-' + month,
      data: { type: 'statement', year, month, userId },
    });
  } catch (e) {
    console.error('[CRON] Statement notification error (non-fatal):', e.message);
  }
}

module.exports = { generateStatement, runArchiveJob };
