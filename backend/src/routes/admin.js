/**
 * Admin routes — /api/admin/*
 * Developer / test utilities. All routes require parent or admin role.
 */
const express = require('express');
const router  = express.Router();
const db      = require('../db');
const { requireAuth, requireAdmin, requireParent } = require('../middleware/auth');
const sharp       = require('sharp');
const https       = require('https');
const http        = require('http');
const fs          = require('fs');
const path        = require('path');
const { execSync } = require('child_process');
const config          = require('../config');
const { runArchiveJob, generateStatement } = require('../jobs/banking');
const {
  audioUrl, audioUrlTurbo, audioPath, audioPathTurbo,
  audioExists, turboAudioExists, textToFilename, generateTurboVariant,
  getActiveTtsModel,
  orConfigured, orAudioExists, audioUrlOr, generateOpenRouterVariant,
  orListSpeechModels, orGetUsage, OR_DEFAULTS,
} = require('./tts');

const UPLOAD_DIR  = process.env.UPLOAD_DIR || path.join(__dirname, '../../uploads/images');
const SEED_CACHE  = path.join(__dirname, '../../uploads/seed-cache');
fs.mkdirSync(SEED_CACHE, { recursive: true });

// Dog photos (positive — chores earn money)
const DOG_URLS = [
  'https://place.dog/800/600?seed=11',
  'https://place.dog/800/600?seed=22',
  'https://place.dog/800/600?seed=33',
  'https://place.dog/800/600?seed=44',
  'https://place.dog/800/600?seed=55',
];
// Cat photos (negative — punishments cost money)
const CAT_URLS = [
  'https://cataas.com/cat?t=10',
  'https://cataas.com/cat?t=11',
  'https://cataas.com/cat?t=12',
  'https://cataas.com/cat?t=13',
  'https://cataas.com/cat?t=14',
];

function downloadBuffer(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    if (redirects < 0) return reject(new Error('Too many redirects'));
    const mod = url.startsWith('https') ? https : http;
    mod.get(url, { headers: { 'User-Agent': 'choreboard-seed/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return downloadBuffer(res.headers.location, redirects - 1).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// Returns a cached WebP buffer for a seed URL, downloading+converting on first use.
async function getCachedWebp(imageUrl) {
  // Use URL's query string as a safe cache key
  const cacheKey  = imageUrl.replace(/[^a-z0-9]+/gi, '_') + '.webp';
  const cachePath = path.join(SEED_CACHE, cacheKey);
  if (fs.existsSync(cachePath)) {
    return fs.readFileSync(cachePath);
  }
  const raw  = await downloadBuffer(imageUrl);
  const webp = await sharp(raw).resize(1280, 960, { fit: 'inside' }).webp({ quality: 85 }).toBuffer();
  fs.writeFileSync(cachePath, webp);
  console.log(`[seed] Cached ${imageUrl} → ${cacheKey}`);
  return webp;
}

async function attachImage(choreId, imageUrl, imageType, uploaderId, client) {
  let webpBuffer;
  try {
    webpBuffer = await getCachedWebp(imageUrl);
  } catch (err) {
    console.warn(`[seed] Image skipped (${imageUrl}): ${err.message}`);
    return;
  }
  const dir      = path.join(UPLOAD_DIR, String(choreId), imageType);
  fs.mkdirSync(dir, { recursive: true });
  const filename     = `${Date.now()}_${Math.random().toString(36).slice(2)}.webp`;
  const destPath     = path.join(dir, filename);
  const relativePath = path.join(String(choreId), imageType, filename);
  fs.writeFileSync(destPath, webpBuffer);
  await client.query(
    `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by)
     VALUES ($1, $2, $3, $4)`,
    [choreId, relativePath, imageType, uploaderId]
  );
}

/**
 * DELETE /api/admin/test-data
 * Deletes all records prefixed "TEST:" from chores and bank_transactions,
 * then recalculates bank_balances for any affected users.
 */
router.delete('/test-data', requireAuth, requireAdmin, async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // Collect affected user IDs before deleting
    const { rows: txUsers } = await client.query(
      `SELECT DISTINCT user_id FROM bank_transactions WHERE description LIKE '%TEST:%'`
    );
    const { rows: choreUsers } = await client.query(
      `SELECT DISTINCT assigned_user_id AS user_id FROM chores WHERE task_name LIKE '%TEST:%'`
    );
    const affectedIds = [...new Set([
      ...txUsers.map(r => r.user_id),
      ...choreUsers.map(r => r.user_id),
    ])];

    // Delete audit log entries for TEST transactions explicitly
    // (FK is ON DELETE SET NULL — rows would survive otherwise)
    const { rowCount: auditDeleted } = await client.query(`
      DELETE FROM transaction_audit_log
      WHERE transaction_id IN (
        SELECT id FROM bank_transactions WHERE description LIKE '%TEST:%'
      )
    `);

    // Delete TEST bank_transactions — cascades to expenses, punishments, notes
    const { rowCount: txDeleted } = await client.query(
      `DELETE FROM bank_transactions WHERE description LIKE '%TEST:%'`
    );

    // Delete TEST chores — cascades to chore_notes, chore_images
    const { rowCount: choresDeleted } = await client.query(
      `DELETE FROM chores WHERE task_name LIKE '%TEST:%'`
    );

    // Recalculate bank_balances for affected users
    if (affectedIds.length > 0) {
      await client.query(`
        UPDATE bank_balances SET
          total_earned = (SELECT COALESCE(SUM(amount),0) FROM bank_transactions
                          WHERE user_id = bank_balances.user_id
                            AND transaction_type = 'earnings' AND status = 'approved'),
          total_spent  = (SELECT COALESCE(SUM(amount),0) FROM bank_transactions
                          WHERE user_id = bank_balances.user_id
                            AND transaction_type IN ('expense','punishment') AND status = 'approved'),
          balance      = (SELECT COALESCE(SUM(
                            CASE WHEN transaction_type = 'earnings' THEN amount ELSE -amount END
                          ),0)
                          FROM bank_transactions
                          WHERE user_id = bank_balances.user_id AND status = 'approved'),
          last_updated = NOW()
        WHERE user_id = ANY($1)
      `, [affectedIds]);
    }

    await client.query('COMMIT');

    // Clear seed image cache so fresh images are downloaded next seed run
    try {
      const cacheFiles = fs.readdirSync(SEED_CACHE);
      for (const f of cacheFiles) fs.unlinkSync(path.join(SEED_CACHE, f));
      if (cacheFiles.length) console.log(`[seed] Cleared ${cacheFiles.length} cached seed images`);
    } catch { /* non-fatal */ }

    const { rows: names } = affectedIds.length > 0
      ? await db.query(`SELECT name FROM users WHERE id = ANY($1)`, [affectedIds])
      : { rows: [] };

    res.json({
      ok: true,
      deleted: {
        transactions: txDeleted,
        chores:       choresDeleted,
        auditEntries: auditDeleted,
      },
      balancesRecalculated: names.map(u => u.name),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Admin test-data delete error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

/**
 * POST /api/admin/simulate-payday
 * Pays all currently 'approved' chores — mirrors the Friday cron logic.
 * Earnings transactions are prefixed "TEST:" so they clean up with test data.
 */
router.post('/simulate-payday', requireAuth, requireAdmin, async (req, res) => {
  try {
    // Paid chores — generate bank transaction + balance update
    const { rows: paidChores } = await db.query(
      `SELECT c.*, u.name AS child_name
         FROM chores c
         JOIN users u ON u.id = c.assigned_user_id
        WHERE c.status = 'approved' AND c.is_paid_chore = TRUE`
    );

    // Was a hand-rolled copy of banking.js's creditBalance() SQL; now calls it
    // directly (2026-07-17 audit — same query, one place to maintain). Also adds
    // the status-guard + withTransaction pattern already used by the real payout
    // path in jobs/payments.js, so a double-click here can't double-pay.
    const { creditBalance } = require('./banking');
    let paidCount = 0;
    const paidSummary = [];
    for (const chore of paidChores) {
      const amount = parseFloat(chore.base_units) * parseFloat(chore.rate_per_unit);

      const isTest = chore.task_name.startsWith('TEST:');
      const desc = isTest
        ? `TEST: Simulated payday — ${chore.task_name.replace('TEST: ', '')}`
        : `Simulated payday: ${chore.task_name}`;

      const claimed = await db.withTransaction(async (client) => {
        const { rowCount } = await client.query(
          `UPDATE chores SET status='paid', paid_at=NOW(), updated_at=NOW() WHERE id=$1 AND status='approved'`,
          [chore.id]
        );
        if (!rowCount) return false;
        await creditBalance(chore.assigned_user_id, amount, client);
        await client.query(
          `INSERT INTO bank_transactions
             (user_id, chore_id, amount, transaction_type, description, status,
              created_by_user_id, approved_by_user_id, approved_at, auto_approved)
           VALUES ($1,$2,$3,'earnings',$4,'approved',$5,$5,NOW(),FALSE)`,
          [chore.assigned_user_id, chore.id, amount, desc, req.user.id]
        );
        return true;
      });
      if (!claimed) continue;
      paidCount++;
      paidSummary.push({ name: chore.task_name, amount: amount.toFixed(2) });
    }

    // Unpaid (non-monetary) approved chores — close them out
    const { rowCount: closed } = await db.query(
      `UPDATE chores SET status='paid', paid_at=NOW(), updated_at=NOW()
        WHERE status='approved' AND is_paid_chore = FALSE`
    );

    res.json({
      ok: true,
      paid: paidCount,
      closed,
      chores: paidSummary,
    });
  } catch (err) {
    console.error('Simulate payday error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/admin/seed-test-data
 * Creates TEST:-prefixed records in chores and banking.
 * Body: { assigned, submitted, paid, expenses, punishments, childId }
 *   — all booleans default true; childId optional (uses first child if omitted).
 */
router.post('/seed-test-data', requireAuth, requireAdmin, async (req, res) => {
  const {
    assigned    = true,
    submitted   = true,
    approved    = true,
    paid        = true,
    expenses    = true,
    punishments = true,
    aged91      = false,
    aged181     = false,
    childId,
  } = req.body;

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // Creator
    const { rows: admins } = await client.query(
      `SELECT id FROM users WHERE role IN ('admin','parent') ORDER BY id LIMIT 1`
    );
    if (!admins.length) throw new Error('No admin/parent user found');
    const creatorId = admins[0].id;

    // Child
    let child;
    if (childId) {
      const { rows } = await client.query(
        `SELECT id, name FROM users WHERE id=$1 AND role='child'`, [childId]
      );
      if (!rows.length) throw new Error('Child user not found');
      child = rows[0];
    } else {
      const { rows } = await client.query(
        `SELECT id, name FROM users WHERE role='child' ORDER BY id LIMIT 1`
      );
      if (!rows.length) throw new Error('No child user found — add a child first');
      child = rows[0];
    }

    await client.query(
      `INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [child.id]
    );

    const now = Date.now();
    const ago = (days) => new Date(now - days * 86400000);
    const disputeWindow = new Date(now + config.PUNISHMENT_DISPUTE_WINDOW_HOURS * 3600000);

    const TASKS = [
      { task_name: 'TEST: Sweep the Kitchen',  base_units: 1, rate_per_unit: 3.00 },
      { task_name: 'TEST: Mop the Bathroom',   base_units: 2, rate_per_unit: 2.00 },
      { task_name: 'TEST: Vacuum Living Room', base_units: 2, rate_per_unit: 2.50 },
      { task_name: 'TEST: Take Out Trash',     base_units: 5, rate_per_unit: 1.50 },
      { task_name: 'TEST: Wash the Dishes',    base_units: 6, rate_per_unit: 2.00 },
    ];

    const counts = { assigned: 0, submitted: 0, approved: 0, paid: 0, expenses: 0, punishments: 0, aged91: 0, aged181: 0 };

    // Assigned chores — dog reference image per chore (positive = dogs)
    if (assigned) {
      for (let i = 0; i < TASKS.length; i++) {
        const t = TASKS[i];
        const { rows: [chore] } = await client.query(
          `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit, status)
           VALUES ($1,$2,$3,$4,$5,'assigned') RETURNING id`,
          [t.task_name, child.id, creatorId, t.base_units, t.rate_per_unit]
        );
        await attachImage(chore.id, DOG_URLS[i], 'reference', creatorId, client);
        counts.assigned++;
      }
    }

    // Submitted chores — dog reference image + dog proof image (positive = dogs)
    if (submitted) {
      for (let i = 0; i < TASKS.length; i++) {
        const t = TASKS[i];
        const { rows: [chore] } = await client.query(
          `INSERT INTO chores
             (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit,
              status, submitted_units, submitted_at)
           VALUES ($1,$2,$3,$4,$5,'submitted',$4,$6) RETURNING id`,
          [t.task_name, child.id, creatorId, t.base_units, t.rate_per_unit, ago(2)]
        );
        await attachImage(chore.id, DOG_URLS[i], 'reference', creatorId, client);
        await attachImage(chore.id, DOG_URLS[(i + 1) % DOG_URLS.length], 'proof', child.id, client);
        counts.submitted++;
      }
    }

    // Approved chores — submitted + approved, is_paid_chore=true, ready for Simulate Payday
    if (approved) {
      for (let i = 0; i < TASKS.length; i++) {
        const t = TASKS[i];
        const { rows: [chore] } = await client.query(
          `INSERT INTO chores
             (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit,
              is_paid_chore, status, submitted_units, submitted_at, approved_at)
           VALUES ($1,$2,$3,$4,$5,TRUE,'approved',$4,$6,$7) RETURNING id`,
          [t.task_name, child.id, creatorId, t.base_units, t.rate_per_unit, ago(3), ago(1)]
        );
        await attachImage(chore.id, DOG_URLS[i], 'reference', creatorId, client);
        await attachImage(chore.id, DOG_URLS[(i + 3) % DOG_URLS.length], 'proof', child.id, client);
        counts.approved++;
      }
    }

    // Paid chores — dog reference + dog proof + earnings transaction
    if (paid) {
      for (let i = 0; i < TASKS.length; i++) {
        const t = TASKS[i];
        const payAmt = t.base_units * t.rate_per_unit;
        const { rows: [chore] } = await client.query(
          `INSERT INTO chores
             (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit,
              status, submitted_units, submitted_at, approved_at, paid_at)
           VALUES ($1,$2,$3,$4,$5,'paid',$4,$6,$7,$8) RETURNING id`,
          [t.task_name, child.id, creatorId, t.base_units, t.rate_per_unit, ago(10), ago(9), ago(7)]
        );
        await attachImage(chore.id, DOG_URLS[i], 'reference', creatorId, client);
        await attachImage(chore.id, DOG_URLS[(i + 2) % DOG_URLS.length], 'proof', child.id, client);
        await client.query(
          `INSERT INTO bank_transactions
             (user_id, transaction_type, amount, description, status,
              chore_id, created_by_user_id, created_at, approved_at, approved_by_user_id)
           VALUES ($1,'earnings',$2,$3,'approved',$4,$5,$6,$6,$5)`,
          [child.id, payAmt, `TEST: Chore payment — ${t.task_name.replace('TEST: ', '')}`,
           chore.id, creatorId, ago(7)]
        );
        counts.paid++;
      }
    }

    if (expenses) {
      const EXPENSES = [
        { description: 'TEST: Pizza Party Expense', amount: 12.50, status: 'pending'  },
        { description: 'TEST: Video Game Purchase', amount: 29.99, status: 'pending'  },
        { description: 'TEST: App Store Purchase',  amount:  4.99, status: 'pending'  },
        { description: 'TEST: Candy Store Trip',    amount:  7.25, status: 'approved' },
        { description: 'TEST: Movie Ticket',        amount: 14.00, status: 'approved' },
      ];
      for (const e of EXPENSES) {
        const isApproved = e.status === 'approved';
        const { rows: [tx] } = await client.query(
          `INSERT INTO bank_transactions
             (user_id, transaction_type, amount, description, status,
              created_by_user_id, created_at, approved_at, approved_by_user_id)
           VALUES ($1,'expense',$2,$3,$4,$5,$6,$7,$8)
           RETURNING id`,
          [child.id, e.amount, e.description, e.status, child.id, ago(5),
           isApproved ? ago(4) : null, isApproved ? creatorId : null]
        );
        await client.query(
          `INSERT INTO transaction_expenses (transaction_id, has_receipt, invoice_mode)
           VALUES ($1, false, 'simple')`, [tx.id]
        );
        counts.expenses++;
      }
    }

    if (punishments) {
      const PUNISHMENTS = [
        { description: 'TEST: Forgot to clean room',   explanation: 'Did not clean their room as asked multiple times this week.',        amount: 5.00, status: 'pending'  },
        { description: 'TEST: Rude at dinner table',   explanation: 'Was rude and disrespectful to a family member during dinner time.',  amount: 3.00, status: 'pending'  },
        { description: 'TEST: Homework not done',      explanation: 'Failed to complete their homework assignment for the third time.',   amount: 4.00, status: 'pending'  },
        { description: 'TEST: Broke curfew',           explanation: 'Came home one hour past the agreed upon curfew without calling.',   amount: 10.00, status: 'approved' },
        { description: 'TEST: Left lights on all night', explanation: 'Left all bedroom and bathroom lights on overnight again.',         amount: 2.50, status: 'approved' },
      ];
      for (const p of PUNISHMENTS) {
        const isApproved = p.status === 'approved';
        const { rows: [tx] } = await client.query(
          `INSERT INTO bank_transactions
             (user_id, transaction_type, amount, description, status,
              created_by_user_id, created_at, approved_at, approved_by_user_id, dispute_window_end)
           VALUES ($1,'punishment',$2,$3,$4,$5,$6,$7,$8,$9)
           RETURNING id`,
          [child.id, p.amount, p.description, p.status, creatorId, ago(3),
           isApproved ? ago(2) : null, isApproved ? creatorId : null, disputeWindow]
        );
        await client.query(
          `INSERT INTO transaction_punishments (transaction_id, explanation, dispute_status)
           VALUES ($1, $2, 'none')`, [tx.id, p.explanation]
        );
        counts.punishments++;
      }
    }

    // Aged pre-archived transactions (for testing storage stats + purge)
    const AGED_TXS = [
      { description: 'TEST: Old Chore Payment',   type: 'earnings',   amount: 8.00 },
      { description: 'TEST: Old Expense',         type: 'expense',    amount: 5.50 },
      { description: 'TEST: Old Punishment',      type: 'punishment', amount: 3.00 },
    ];

    async function seedAgedBatch(daysAgo) {
      const ts = ago(daysAgo);
      for (const t of AGED_TXS) {
        const { rows: [tx] } = await client.query(
          `INSERT INTO bank_transactions
             (user_id, transaction_type, amount, description, status,
              created_by_user_id, created_at, approved_at, approved_by_user_id,
              archived, archived_month)
           VALUES ($1,$2,$3,$4,'approved',$5,$6,$6,$5,TRUE,$7)
           RETURNING id`,
          [child.id, t.type, t.amount, t.description, creatorId, ts,
           ts.getFullYear() + '-' + String(ts.getMonth()+1).padStart(2,'0')]
        );
        if (t.type === 'expense') {
          await client.query(
            `INSERT INTO transaction_expenses (transaction_id, has_receipt, invoice_mode) VALUES ($1,false,'simple')`,
            [tx.id]
          );
        }
        if (t.type === 'punishment') {
          await client.query(
            `INSERT INTO transaction_punishments (transaction_id, explanation, dispute_status)
             VALUES ($1,'TEST aged punishment — auto-archived','none')`,
            [tx.id]
          );
        }
      }
    }

    if (aged91) {
      await seedAgedBatch(91);
      counts.aged91 = AGED_TXS.length;
    }
    if (aged181) {
      await seedAgedBatch(181);
      counts.aged181 = AGED_TXS.length;
    }

    // Recalculate balances
    await client.query(`
      UPDATE bank_balances SET
        total_earned = (SELECT COALESCE(SUM(amount),0) FROM bank_transactions
                        WHERE user_id=$1 AND transaction_type='earnings' AND status='approved'),
        total_spent  = (SELECT COALESCE(SUM(amount),0) FROM bank_transactions
                        WHERE user_id=$1 AND transaction_type IN ('expense','punishment') AND status='approved'),
        balance      = (SELECT COALESCE(SUM(CASE WHEN transaction_type='earnings' THEN amount ELSE -amount END),0)
                        FROM bank_transactions WHERE user_id=$1 AND status='approved'),
        last_updated = NOW()
      WHERE user_id = $1
    `, [child.id]);

    await client.query('COMMIT');
    res.json({ ok: true, child: child.name, counts });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Seed test data error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

/**
 * POST /api/admin/run-archive
 * Runs the archive job immediately. Optional body: { cutoffDays: N }
 * Defaults to config.LEDGER_ACTIVE_DISPLAY_DAYS (90).
 */
router.post('/run-archive', requireAuth, requireAdmin, async (req, res) => {
  try {
    const cutoffDays = parseInt(req.body?.cutoffDays) || undefined;
    const archived = await runArchiveJob(cutoffDays);
    res.json({ ok: true, archived });
  } catch (err) {
    console.error('Run archive error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/admin/generate-statement
 * Generates a PDF statement for a given child + month.
 * Body: { userId, year, month }  — month is 1-12.
 */
router.post('/generate-statement', requireAuth, requireAdmin, async (req, res) => {
  const { userId, year, month } = req.body;
  if (!userId || !year || !month) return res.status(400).json({ error: 'userId, year, month required' });
  try {
    await generateStatement(parseInt(userId), parseInt(year), parseInt(month));
    res.json({ ok: true, userId, year, month });
  } catch (err) {
    console.error('Generate statement error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/admin/storage-stats
 * Returns disk usage for uploads, archives, statements directories
 * plus DB counts of purgeable records at 90 and 180 day thresholds.
 */
router.get('/storage-stats', requireAuth, requireAdmin, async (req, res) => {
  function dirBytes(dir) {
    if (!fs.existsSync(dir)) return 0;
    try {
      const out = execSync(`du -sb "${dir}" 2>/dev/null`, { timeout: 8000 }).toString();
      return parseInt(out.split('\t')[0]) || 0;
    } catch { return 0; }
  }

  const [uploads, archives, statements] = [
    dirBytes(UPLOAD_DIR),
    dirBytes(config.ARCHIVES_DIR  || path.join(__dirname, '../../../archives')),
    dirBytes(config.STATEMENTS_DIR || path.join(__dirname, '../../../statements')),
  ];

  // Archived tx counts by age threshold
  const { rows: counts } = await db.query(`
    SELECT
      COUNT(*) FILTER (WHERE created_at < NOW() - INTERVAL '90 days')  AS beyond_90,
      COUNT(*) FILTER (WHERE created_at < NOW() - INTERVAL '180 days') AS beyond_180
    FROM bank_transactions WHERE archived = TRUE
  `);

  // Chore image counts by chore age
  const { rows: imgCounts } = await db.query(`
    SELECT
      COUNT(*) FILTER (WHERE c.created_at < NOW() - INTERVAL '90 days')  AS beyond_90,
      COUNT(*) FILTER (WHERE c.created_at < NOW() - INTERVAL '180 days') AS beyond_180
    FROM chore_images ci
    JOIN chores c ON c.id = ci.chore_id
    WHERE c.status IN ('paid','deleted')
  `);

  res.json({
    uploads:    { bytes: uploads },
    archives:   { bytes: archives },
    statements: { bytes: statements },
    total:      { bytes: uploads + archives + statements },
    archivedTx: {
      beyond90:  parseInt(counts[0].beyond_90),
      beyond180: parseInt(counts[0].beyond_180),
    },
    choreImages: {
      beyond90:  parseInt(imgCounts[0].beyond_90),
      beyond180: parseInt(imgCounts[0].beyond_180),
    },
  });
});

/**
 * DELETE /api/admin/purge-old-data/:days
 * Purges archived bank_transactions older than :days days (cascades to sub-tables).
 * Also removes chore_images (files + DB rows) for terminal chores older than :days days.
 */
router.delete('/purge-old-data/:days', requireAuth, requireAdmin, async (req, res) => {
  const days = parseInt(req.params.days);
  if (![90, 180].includes(days)) return res.status(400).json({ error: 'days must be 90 or 180' });

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Purge archived bank transactions (cascade handles notes, expenses, punishments, audit_log)
    const { rowCount: txPurged } = await client.query(
      `DELETE FROM bank_transactions
       WHERE archived = TRUE AND created_at < NOW() - ($1 || ' days')::INTERVAL`,
      [days]
    );

    // 2. Find chore_images to delete (terminal chores older than threshold)
    const { rows: imgs } = await client.query(
      `SELECT ci.id, ci.image_path FROM chore_images ci
       JOIN chores c ON c.id = ci.chore_id
       WHERE c.status IN ('paid','deleted')
         AND c.created_at < NOW() - ($1 || ' days')::INTERVAL`,
      [days]
    );

    // Delete files
    let filesPurged = 0;
    for (const img of imgs) {
      try {
        const fullPath = path.join(UPLOAD_DIR, img.image_path);
        if (fs.existsSync(fullPath)) { fs.unlinkSync(fullPath); filesPurged++; }
      } catch { /* non-fatal */ }
    }

    // Delete DB rows
    const imgIds = imgs.map(i => i.id);
    if (imgIds.length) {
      await client.query(`DELETE FROM chore_images WHERE id = ANY($1::int[])`, [imgIds]);
    }

    await client.query('COMMIT');
    res.json({ ok: true, days, txPurged, imagesPurged: imgIds.length, filesPurged });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Purge error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// Dev-mode time override endpoints
// ──────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/export?format=json|csv
 * Full data dump of chores, transactions, users. Admin/parent only.
 */
router.get('/export', requireAuth, requireParent, async (req, res) => {
  const format = req.query.format === 'csv' ? 'csv' : 'json';
  try {
    const [users, chores, tx] = await Promise.all([
      db.query(`SELECT id, name, role, created_at FROM users ORDER BY id`),
      db.query(`SELECT * FROM chores ORDER BY id`),
      db.query(`SELECT * FROM bank_transactions ORDER BY id`),
    ]);

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="commission-export-${Date.now()}.json"`);
      return res.end(JSON.stringify({ exported_at: new Date().toISOString(), users: users.rows, chores: chores.rows, transactions: tx.rows }, null, 2));
    }

    // CSV: one file per table, concatenated with header rows
    const toCsv = (rows) => {
      if (!rows.length) return '';
      const cols = Object.keys(rows[0]);
      const esc = (v) => v == null ? '' : `"${String(v).replace(/"/g, '""')}"`;
      return [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n');
    };
    const body = `# users\n${toCsv(users.rows)}\n\n# chores\n${toCsv(chores.rows)}\n\n# transactions\n${toCsv(tx.rows)}\n`;
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="commission-export-${Date.now()}.csv"`);
    res.end(body);
  } catch (err) {
    console.error('export error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

/**
 * GET /api/admin/uptime
 * Returns backend process uptime so the admin UI can spot restarts.
 */
router.get('/uptime', requireAuth, requireParent, (req, res) => {
  const uptime_seconds = Math.floor(process.uptime());
  const started_at = new Date(Date.now() - uptime_seconds * 1000).toISOString();
  res.json({ started_at, uptime_seconds, pid: process.pid });
});

/**
 * GET /api/admin/time
 * Returns real time, fake time (if set), and effective "now".
 */
router.get('/time', requireAuth, requireAdmin, (req, res) => {
  const real    = new Date().toISOString();
  const fake    = config.fakeNow ? config.fakeNow.toISOString() : null;
  const effective = config.getNow().toISOString();
  res.json({ real, fake, effective });
});

/**
 * POST /api/admin/set-time
 * Body: { fakeNow: ISO | null }
 * Set or clear the fake time override.
 */
router.post('/set-time', requireAuth, requireAdmin, (req, res) => {
  const { fakeNow } = req.body;
  if (fakeNow !== null && fakeNow !== undefined) {
    const d = new Date(fakeNow);
    if (isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid date' });
    config.setFakeNow(d);
    console.log('[DEV] Fake time set to:', d.toISOString());
  } else {
    config.setFakeNow(null);
    console.log('[DEV] Fake time cleared — using real time');
  }
  res.json({
    ok: true,
    real: new Date().toISOString(),
    fake: config.fakeNow ? config.fakeNow.toISOString() : null,
    effective: config.getNow().toISOString(),
  });
});

/**
 * POST /api/admin/trigger-job
 * Body: { job: 'overdue' | 'payment' | 'repeat' | 'statement' | 'archive' }
 * Manually fires the named cron job function.
 */
router.post('/trigger-job', requireAuth, requireAdmin, async (req, res) => {
  const { job } = req.body;
  if (!job) return res.status(400).json({ error: 'job required' });

  try {
    let result = 'ok';
    switch (job) {
      case 'payment': {
        // Manual trigger: pay ALL approved chores regardless of preferred_payday
        const { runPayoutJob } = require('../jobs/payments');
        await runPayoutJob(false, null, true); // forceAll=true
        await runPayoutJob(true);
        result = 'payout triggered (all users, weekly + immediate)';
        break;
      }
      case 'overdue': {
        const { runOverdueJob } = require('../jobs/overdueNotifications');
        await runOverdueJob();
        result = 'overdue check triggered';
        break;
      }
      case 'archive': {
        const archived = await runArchiveJob();
        result = 'archived ' + archived + ' transactions';
        break;
      }
      case 'statement': {
        const now = config.getNow();
        const year = now.getFullYear();
        const month = now.getMonth() + 1;
        const { rows: kids } = await db.query(
          `SELECT id FROM users WHERE role='child' AND is_active=TRUE`
        );
        for (const kid of kids) await generateStatement(kid.id, year, month);
        result = 'statements generated for ' + kids.length + ' child(ren)';
        break;
      }
      case 'repeat': {
        const { runRepeatJob } = require('../jobs/payments');
        const { templates, spawned } = await runRepeatJob();
        if (templates === 0) {
          result = 'repeat spawner — 0 templates found (no chores have a repeat type set)';
        } else if (spawned === 0) {
          result = `repeat spawner — ${templates} template(s) found but none due yet (use Time Override to advance past their due date, then trigger again)`;
        } else {
          result = `repeat spawner — ${spawned} instance(s) spawned from ${templates} template(s)`;
        }
        break;
      }
      case 'weekly_spawn': {
        const { runWeeklyChoreSpawner } = require('../jobs/payments');
        const res2 = await runWeeklyChoreSpawner();
        if (res2.error) {
          result = `weekly spawn error: ${res2.error}`;
        } else {
          result = `weekly spawn — ${res2.templates} frontier chore(s) processed`;
        }
        break;
      }
      case 'reminders': {
        const { runReminderJob } = require('../jobs/reminders');
        await runReminderJob();
        result = 'reminder job triggered';
        break;
      }
      case 'spawner_overhaul': {
        const overhaul = require('../jobs/spawnerOverhaul');
        await overhaul.runDailyMaintenance();
        await overhaul.runLogicCheck();
        await overhaul.runVerificationCheck();
        result = 'spawner overhaul: maintenance + logic check + verification ran (see system_log)';
        break;
      }
      case 'tts_precache': {
        // Re-cache the canonical Grandpa script (incl. payment + prereqs + notes)
        // for every active chore — matches what the frontend's 🔊 button asks for.
        const { recacheChoreTts } = require('../routes/chores');
        const { rows: chores } = await db.query(
          `SELECT id FROM chores WHERE status NOT IN ('paid','deleted','archived')`
        );
        for (const c of chores) {
          // Sequential awaits keep us from drowning Chatterbox; recacheChoreTts itself
          // fires off preCacheTts which is internally queued.
          await recacheChoreTts(c.id);
        }
        result = `TTS re-cache queued for ${chores.length} active chores (Chatterbox renders sequentially in background — first plays may fall back to browser TTS)`;
        break;
      }
      default:
        return res.status(400).json({ error: 'Unknown job: ' + job });
    }
    console.log('[DEV] Triggered job:', job, '->', result);
    res.json({ ok: true, job, result });
  } catch (err) {
    console.error('[DEV] Trigger job error:', err);
    res.status(500).json({ error: err.message });
  }
});

// [Wendell_claude BEGIN]
/**
 * GET /api/admin/chatterbox-status
 * Returns whether Chatterbox TTS is currently enabled (runtime toggle).
 */
router.get('/chatterbox-status', requireAuth, requireAdmin, (req, res) => {
  res.json({ installed: config.HAS_CHATTERBOX });
});

/**
 * POST /api/admin/chatterbox-toggle
 * Toggle Chatterbox TTS on/off at runtime (resets on server restart).
 * Body: { installed: boolean }
 */
router.post('/chatterbox-toggle', requireAuth, requireAdmin, (req, res) => {
  const { installed } = req.body;
  if (typeof installed !== 'boolean') {
    return res.status(400).json({ error: 'installed must be a boolean' });
  }
  config.HAS_CHATTERBOX = installed;
  console.log('[ADMIN] Chatterbox TTS toggled:', installed);
  res.json({ installed: config.HAS_CHATTERBOX });
});
// [Wendell_claude END]

// ── POST /api/admin/voice-test ────────────────────────────────────────────────
// Generate a wav sample with a given Piper voice model. Admin only.

const { spawn, exec } = require('child_process');
const PIPER_MODELS_DIR = require('path').join(__dirname, '../../piper-models');
const VOICE_CLONES_DIR = require('path').join(__dirname, '../../voice-clones');
const CHATTERBOX_SCRIPT = require('path').join(__dirname, '../../scripts/chatterbox-tts.py');
const AUDIO_DIR        = require('path').join(__dirname, '../../../uploads/audio');
fs.mkdirSync(AUDIO_DIR, { recursive: true });

// List available voices (Piper models) and clones (reference wavs)
router.get('/voice-test/voices', requireAuth, requireAdmin, (req, res) => {
  let voices = [], clones = [];
  try {
    voices = fs.readdirSync(PIPER_MODELS_DIR)
      .filter(f => f.endsWith('.onnx'))
      .map(f => f.replace('.onnx', ''))
      .sort();
  } catch {}
  try {
    clones = fs.readdirSync(VOICE_CLONES_DIR)
      .filter(f => f.endsWith('.wav'))
      .map(f => f.replace('.wav', ''))
      .sort();
  } catch {}
  res.json({ voices, clones });
});

router.post('/voice-test', requireAuth, requireAdmin, async (req, res) => {
  const { text, voice } = req.body;
  if (!text?.trim()) return res.status(400).json({ error: 'text required' });
  if (!voice?.trim()) return res.status(400).json({ error: 'voice required' });

  // ── Cache lookup: sha256(voice|text) ─────────────────────────────────────────
  // Cached files live in uploads/audio/ with prefix "vtc-" so they're never
  // cleaned up by the 1hr janitor below. Same prompt = instant replay.
  const crypto   = require('crypto');
  const cacheKey = crypto.createHash('sha256').update(`${voice}|${text.trim()}`).digest('hex');
  const cachedFile = require('path').join(AUDIO_DIR, `vtc-${cacheKey}.wav`);
  if (fs.existsSync(cachedFile)) {
    return res.json({ url: `/uploads/audio/${require('path').basename(cachedFile)}`, cached: true });
  }

  // Clean up non-cached audio files older than 1 hour ("vt-" only, not "vtc-")
  try {
    const cutoff = Date.now() - 3600000;
    fs.readdirSync(AUDIO_DIR).forEach(f => {
      if (!f.startsWith('vt-')) return; // never touch vtc- (cache)
      const fp = require('path').join(AUDIO_DIR, f);
      if (fs.statSync(fp).mtimeMs < cutoff) fs.unlinkSync(fp);
    });
  } catch {}

  const outFile = cachedFile; // generate directly into cache
  const isClone = voice.startsWith('clone:');

  try {
    if (isClone) {
      // ── Chatterbox voice cloning ────────────────────────────────────────────
      const cloneName = voice.slice(6).replace(/[^a-zA-Z0-9_-]/g, '');
      const refPath   = require('path').join(VOICE_CLONES_DIR, `${cloneName}.wav`);
      if (!fs.existsSync(refPath)) {
        return res.status(404).json({ error: `Clone reference not found: ${cloneName}` });
      }
      await new Promise((resolve, reject) => {
        const proc = spawn('python3', [CHATTERBOX_SCRIPT, '--ref', refPath, '--text', text.trim(), '--out', outFile], {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        let stderr = '';
        proc.stderr.on('data', d => { stderr += d.toString(); });
        proc.on('error', reject);
        proc.on('close', code => code === 0
          ? resolve()
          : reject(new Error(`chatterbox exited ${code}: ${stderr.slice(-300)}`)));
      });
    } else {
      // ── Piper TTS ───────────────────────────────────────────────────────────
      const safeVoice = voice.replace(/[^a-zA-Z0-9_-]/g, '');
      const modelPath = require('path').join(PIPER_MODELS_DIR, `${safeVoice}.onnx`);
      if (!fs.existsSync(modelPath)) {
        return res.status(404).json({ error: `Voice model not found: ${safeVoice}` });
      }
      await new Promise((resolve, reject) => {
        const proc = spawn(process.env.PIPER_BIN || 'piper', ['--model', modelPath, '--output_file', outFile], {
          stdio: ['pipe', 'ignore', 'ignore'],
        });
        proc.on('error', reject);
        proc.on('close', code => code === 0 ? resolve() : reject(new Error(`piper exited ${code}`)));
        proc.stdin.write(text.trim());
        proc.stdin.end();
      });
    }
    res.json({ url: `/uploads/audio/${require('path').basename(outFile)}` });
  } catch (err) {
    console.error('[voice-test]', err.message);
    res.status(500).json({ error: 'TTS generation failed: ' + err.message });
  }
});

// ── Health check helpers ──────────────────────────────────────────────────────

async function checkDb() {
  const label = 'PostgreSQL';
  const t0 = Date.now();
  let client;
  try {
    client = await db.pool.connect();
    await client.query('SELECT 1');
    return { ok: true, label, latency_ms: Date.now() - t0 };
  } catch (err) {
    return { ok: false, label, latency_ms: Date.now() - t0, error: err.message };
  } finally {
    if (client) client.release();
  }
}

function _checkChatterboxOnUrl(urlBase, label) {
  if (!config.TTS_AVAILABLE) {
    return Promise.resolve({ ok: true, label, skipped: true, reason: 'TTS_ENABLED not set' });
  }
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = http.get(urlBase + '/health', { timeout: 4000 }, (res2) => {
      let body = '';
      res2.on('data', d => { body += d; });
      res2.on('end', () => {
        try {
          const json = JSON.parse(body);
          resolve({ ok: json.ok === true, label, latency_ms: Date.now() - t0, device: json.device ?? null, skipped: false });
        } catch {
          resolve({ ok: false, label, latency_ms: Date.now() - t0, error: 'Bad JSON from /health', skipped: false });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, label, latency_ms: Date.now() - t0, error: 'Timeout (4s)', skipped: false }); });
    req.on('error', (err) => { resolve({ ok: false, label, latency_ms: Date.now() - t0, error: err.message, skipped: false }); });
  });
}

function checkChatterbox() {
  return _checkChatterboxOnUrl(config.CHATTERBOX_SERVER_URL, 'Chatterbox TTS');
}

function checkChatterboxTurbo() {
  return _checkChatterboxOnUrl(config.CHATTERBOX_TURBO_SERVER_URL, 'Chatterbox TTS (Turbo)');
}

/**
 * GET /api/admin/health
 * Checks DB, standard Chatterbox, and Turbo Chatterbox. Returns structured health JSON.
 */
router.get('/health', requireAuth, requireAdmin, async (req, res) => {
  const ts = new Date().toISOString();
  const apiResult = { ok: true, label: 'Backend API', latency_ms: 0 };
  const [dbResult, ttsResult, ttsTurboResult] = await Promise.all([checkDb(), checkChatterbox(), checkChatterboxTurbo()]);
  const ok = apiResult.ok && dbResult.ok && (ttsResult.skipped || ttsResult.ok);
  res.json({ ts, ok, services: { api: apiResult, db: dbResult, tts: ttsResult, tts_turbo: ttsTurboResult } });
});

/**
 * GET /api/admin/tts-model — returns currently active TTS model
 */
router.get('/tts-model', requireAuth, requireAdmin, async (req, res) => {
  const model = await getActiveTtsModel();
  res.json({ model });
});

/**
 * PUT /api/admin/tts-model
 * Switch the active TTS model. Body: { model: 'standard' | 'turbo' }
 */
router.put('/tts-model', requireAuth, requireAdmin, async (req, res) => {
  const { model } = req.body;
  if (model !== 'standard' && model !== 'turbo') {
    return res.status(400).json({ error: 'model must be "standard" or "turbo"' });
  }
  await db.query(
    `INSERT INTO app_settings (key, value) VALUES ('tts_model', $1)
     ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
    [model]
  );
  res.json({ ok: true, model });
});

/**
 * GET /api/admin/default-payday
 * Family-wide fallback payday (0=Sun..6=Sat) used for any user with no personal
 * preferred_payday override. Stored in app_settings so it's a real server-side
 * setting — the old Settings-tab control only wrote to that browser's
 * localStorage and never touched the server, which is why it kept silently
 * reverting: it never actually changed anything to revert FROM.
 */
router.get('/default-payday', requireAuth, requireAdmin, async (req, res) => {
  const { rows } = await db.query("SELECT value FROM app_settings WHERE key='default_payday'");
  res.json({ day: rows.length ? rows[0].value : config.PAYDAY_DOW });
});

/**
 * PUT /api/admin/default-payday
 * Body: { day: 0-6 }. Persists the family default AND fills it in for every
 * user who hasn't set their own preferred_payday — it never overwrites a
 * child's individual override, matching the control's own label.
 */
router.put('/default-payday', requireAuth, requireAdmin, async (req, res) => {
  const day = parseInt(req.body.day);
  if (isNaN(day) || day < 0 || day > 6) {
    return res.status(400).json({ error: 'day must be 0-6' });
  }
  await db.query(
    `INSERT INTO app_settings (key, value) VALUES ('default_payday', $1)
     ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
    [JSON.stringify(day)]
  );
  const { rowCount } = await db.query(
    `UPDATE users SET preferred_payday = $1 WHERE preferred_payday IS NULL AND role = 'child'`,
    [day]
  );
  res.json({ ok: true, day, appliedTo: rowCount });
});

/**
 * GET /api/admin/tts-audition
 * Returns up to 20 phrases (from submit-phrases/approved.json, sorted by text length DESC)
 * with standard and turbo audio URLs where files exist on disk.
 */
router.get('/tts-audition', requireAuth, requireAdmin, async (req, res) => {
  if (!config.TTS_AVAILABLE) return res.json({ available: false, rows: [] });

  let phrases;
  try {
    phrases = JSON.parse(fs.readFileSync(
      path.join(__dirname, '../../submit-phrases/approved.json'), 'utf8'
    ));
  } catch {
    return res.status(500).json({ error: 'Could not read approved.json' });
  }

  // Sort longest first, cap at 20
  const sorted = [...phrases].sort((a, b) => b.text.length - a.text.length).slice(0, 20);

  const rows = sorted.map(p => ({
    text: p.text,
    standard_url:  audioExists(p.text)      ? audioUrl(p.text)      : null,
    turbo_url:     turboAudioExists(p.text)  ? audioUrlTurbo(p.text) : null,
  }));

  const activeModel = await getActiveTtsModel();
  res.json({ available: true, active_model: activeModel, rows });
});

/**
 * POST /api/admin/tts-audition/generate-turbo
 * Generates turbo audio for a single text string. Returns URL when done.
 * Body: { text: string }
 */
router.post('/tts-audition/generate-turbo', requireAuth, requireAdmin, async (req, res) => {
  if (!config.TTS_AVAILABLE) return res.status(503).json({ error: 'TTS not available' });
  const text = (req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });
  try {
    const url = await generateTurboVariant(text);
    res.json({ ok: true, url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * OpenRouter audition (2026-11-07). Independent of Chatterbox (no TTS_AVAILABLE gate).
 * GET  /api/admin/tts-audition/or?model=&voice=&instructions=  -> rows with or_url where cached
 * POST /api/admin/tts-audition/generate-or  { text, model?, voice?, instructions? }
 * GET  /api/admin/tts-audition/or-models   -> speech models with pricing + running usage
 */
function orVariantFrom(src) {
  return {
    model: String(src.model || OR_DEFAULTS.model).slice(0, 100),
    voice: String(src.voice || OR_DEFAULTS.voice).slice(0, 50),
    instructions: String(src.instructions || '').trim().slice(0, 500),
  };
}
router.get('/tts-audition/or', requireAuth, requireAdmin, async (req, res) => {
  let phrases;
  try {
    phrases = JSON.parse(fs.readFileSync(path.join(__dirname, '../../submit-phrases/approved.json'), 'utf8'));
  } catch { return res.status(500).json({ error: 'Could not read approved.json' }); }
  const v = orVariantFrom(req.query);
  // submit-phrases/audition-extra.json (optional): array of strings pinned to the TOP of the
  // list so ad-hoc test lines (e.g. pronunciation respellings) can be auditioned + rendered
  // through OpenRouter without touching approved.json. Missing/invalid file = no extras.
  let extra = [];
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '../../submit-phrases/audition-extra.json'), 'utf8'));
    extra = raw.map(t => ({ text: String(typeof t === 'string' ? t : t?.text || '').trim() })).filter(p => p.text);
  } catch { /* no extras */ }
  const sorted = [...extra, ...[...phrases].sort((a, b) => b.text.length - a.text.length).slice(0, 20)];
  res.json({
    configured: orConfigured(), variant: v,
    rows: sorted.map(p => ({
      text: p.text, chars: p.text.length,
      standard_url: audioExists(p.text) ? audioUrl(p.text) : null,
      or_url: orAudioExists(p.text, v) ? audioUrlOr(p.text, v) : null,
    })),
  });
});
router.post('/tts-audition/generate-or', requireAuth, requireAdmin, async (req, res) => {
  const text = (req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });
  try {
    const r = await generateOpenRouterVariant(text, orVariantFrom(req.body));
    res.json({ ok: true, ...r });
  } catch (err) { res.status(502).json({ error: err.message }); }
});
router.get('/tts-audition/or-models', requireAuth, requireAdmin, async (req, res) => {
  try {
    res.json({ defaults: OR_DEFAULTS, models: await orListSpeechModels(), usage: await orGetUsage() });
  } catch (err) { res.status(502).json({ error: err.message }); }
});

/**
 * POST /api/admin/restart-service
 * Restarts an allowed background service via systemctl.
 * Body: { service: 'choreboard-chatterbox' }
 */
router.post('/restart-service', requireAuth, requireAdmin, (req, res) => {
  const { service } = req.body;
  const ALLOWED = ['choreboard-chatterbox', 'choreboard-chatterbox-turbo'];
  if (!ALLOWED.includes(service)) {
    return res.status(400).json({ error: 'Unknown service' });
  }
  exec(`sudo -n systemctl restart ${service}`, { timeout: 15_000 }, (err) => {
    if (err) return res.status(500).json({ ok: false, error: err.message });
    console.log(`[ADMIN] Restarted service: ${service}`);
    res.json({ ok: true, service });
  });
});

/**
 * POST /api/admin/restart-backend
 * Schedules a self-restart of the backend process in 2s via a detached shell.
 * The response is sent before the restart fires — caller should poll /api/auth/me.
 */
router.post('/restart-backend', requireAuth, requireAdmin, (req, res) => {
  res.json({ ok: true, message: 'Backend restarting in 2s — poll /api/auth/me to confirm' });
  console.log('[ADMIN] Backend self-restart scheduled');
  const child = exec('sleep 2 && sudo -n systemctl restart choreboard-backend');
  child.unref();
});

module.exports = router;
