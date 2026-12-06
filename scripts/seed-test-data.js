#!/usr/bin/env node
const config = require('../backend/src/config');
/**
 * Choreboard — seed TEST data for banking/chore testing.
 * Usage: node scripts/seed-test-data.js
 *
 * Creates (all prefixed "TEST:"):
 *  • 5 chores with status 'assigned'    (each with a cat face reference image)
 *  • 5 chores with status 'submitted'   (each with a cat face reference image)
 *  • 5 chores with status 'paid'        (each with a cat face reference image)
 *  • 5 earnings transactions (approved, linked to the paid chores)
 *  • 5 expense transactions  (3 pending, 2 approved)
 *  • 5 punishment transactions (3 pending, 2 approved)
 *
 * All records use "TEST:" prefix so the admin panel can bulk-delete them:
 *   Banking tab → Developer Tools → Delete All TEST Data
 *
 * Run multiple times to stack more test data.
 */

const { Pool } = require('../backend/node_modules/pg');
const bcrypt   = require('../backend/node_modules/bcrypt');
const sharp    = require('../backend/node_modules/sharp');
const https    = require('https');
const http     = require('http');
const fs       = require('fs');
const path     = require('path');

// ── Config ─────────────────────────────────────────────────────────────────
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'backend', 'uploads', 'images');

// ── DB connection ─────────────────────────────────────────────────────────────
let envPassword = process.env.DB_PASSWORD;
if (!envPassword) {
  try {
    const envFile = fs.readFileSync(path.join(__dirname, '../backend/.env'), 'utf8');
    const match   = envFile.match(/^DB_PASSWORD=(.+)$/m);
    if (match) envPassword = match[1].trim();
  } catch {}
}

const pool = new Pool({
  user: 'choreuser', host: '127.0.0.1', database: 'choreboard',
  password: envPassword || 'changeme', port: 5432,
});

// ── Test data definitions ─────────────────────────────────────────────────────

const CHORE_TASKS = [
  { task_name: 'TEST: Sweep the Kitchen',  base_units: 1, rate_per_unit: 3.00 },
  { task_name: 'TEST: Mop the Bathroom',   base_units: 2, rate_per_unit: 2.00 },
  { task_name: 'TEST: Vacuum Living Room', base_units: 2, rate_per_unit: 2.50 },
  { task_name: 'TEST: Take Out Trash',     base_units: 5, rate_per_unit: 1.50 },
  { task_name: 'TEST: Wash the Dishes',    base_units: 6, rate_per_unit: 2.00 },
];

const EXPENSES = [
  { description: 'TEST: Pizza Party Expense',     amount: 12.50, status: 'pending'  },
  { description: 'TEST: Video Game Purchase',     amount: 29.99, status: 'pending'  },
  { description: 'TEST: App Store Purchase',      amount:  4.99, status: 'pending'  },
  { description: 'TEST: Candy Store Trip',        amount:  7.25, status: 'approved' },
  { description: 'TEST: Movie Ticket',            amount: 14.00, status: 'approved' },
];

const PUNISHMENTS = [
  {
    description: 'TEST: Forgot to clean room',
    explanation: 'Did not clean their room as asked multiple times this week.',
    amount: 5.00, status: 'pending',
  },
  {
    description: 'TEST: Rude at dinner table',
    explanation: 'Was rude and disrespectful to a family member during dinner time.',
    amount: 3.00, status: 'pending',
  },
  {
    description: 'TEST: Homework not done',
    explanation: 'Failed to complete their homework assignment for the third time.',
    amount: 4.00, status: 'pending',
  },
  {
    description: 'TEST: Broke curfew',
    explanation: 'Came home one hour past the agreed upon curfew without calling.',
    amount: 10.00, status: 'approved',
  },
  {
    description: 'TEST: Left lights on all night',
    explanation: 'Left all bedroom and bathroom lights on overnight again.',
    amount: 2.50, status: 'approved',
  },
];

// ── Cat image URLs — cataas.com (Cat-as-a-Service, random cat each call) ──────
// ?t=N prevents caching so each URL returns a different cat
const CAT_URLS = [
  'https://cataas.com/cat?t=0',
  'https://cataas.com/cat?t=1',
  'https://cataas.com/cat?t=2',
  'https://cataas.com/cat?t=3',
  'https://cataas.com/cat?t=4',
];

// ── HTTP download helper (follows one redirect) ────────────────────────────────
function downloadBuffer(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    mod.get(url, { headers: { 'User-Agent': 'choreboard-seed/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return downloadBuffer(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// ── Save reference image to uploads dir + insert chore_images row ─────────────
async function attachCatImage(choreId, catUrl, uploaderUserId, client) {
  let buffer;
  try {
    process.stdout.write(`     🐱 Fetching ${catUrl} … `);
    buffer = await downloadBuffer(catUrl);
    process.stdout.write('processing… ');
  } catch (err) {
    console.log(`skipped (${err.message})`);
    return; // gracefully skip if download fails
  }

  const dir = path.join(UPLOAD_DIR, String(choreId), 'reference');
  fs.mkdirSync(dir, { recursive: true });

  const filename     = `${Date.now()}_${Math.random().toString(36).slice(2)}.webp`;
  const destPath     = path.join(dir, filename);
  const relativePath = path.join(String(choreId), 'reference', filename);

  await sharp(buffer)
    .resize(1280, 960, { fit: 'inside', withoutEnlargement: false })
    .webp({ quality: 85 })
    .toFile(destPath);

  await client.query(
    `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by)
     VALUES ($1, $2, 'reference', $3)`,
    [choreId, relativePath, uploaderUserId]
  );

  console.log('saved ✓');
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  const client = await pool.connect();
  try {
    // Find admin/parent user (creator)
    const { rows: admins } = await client.query(
      `SELECT id, name FROM users WHERE role IN ('admin','parent') ORDER BY id LIMIT 1`
    );
    if (!admins.length) {
      console.error('❌  No admin/parent user found. Run seed-admin.js first.');
      process.exit(1);
    }
    const creator = admins[0];
    console.log(`👤  Creator : ${creator.name} (id=${creator.id})`);

    // Find or create a child user
    const { rows: children } = await client.query(
      `SELECT id, name FROM users WHERE role = 'child' ORDER BY id LIMIT 1`
    );
    let child;
    if (!children.length) {
      console.log('⚠️   No child user found — creating TEST Child...');
      const pin_hash = await bcrypt.hash('0000', 10);
      const { rows: [nc] } = await client.query(
        `INSERT INTO users (name, email, role, pin_hash, avatar_color)
         VALUES ('TEST Child','testchild@choreboard.local','child',$1,'#22c55e')
         RETURNING id, name`,
        [pin_hash]
      );
      child = nc;
      console.log(`✅  Created child: ${child.name} (id=${child.id}, PIN=0000)`);
    } else {
      child = children[0];
      console.log(`👦  Child   : ${child.name} (id=${child.id})`);
    }

    // Ensure bank_balances row exists for child
    await client.query(
      `INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING`,
      [child.id]
    );

    const now = new Date();
    const ago = (days) => new Date(now.getTime() - days * 86400 * 1000);
    const disputeWindow = new Date(now.getTime() + config.PUNISHMENT_DISPUTE_WINDOW_HOURS * 3600000);

    // ── 1. Assigned chores ────────────────────────────────────────────────────
    console.log('\n📋  Creating 5 ASSIGNED chores (with cat reference images)...');
    for (let i = 0; i < CHORE_TASKS.length; i++) {
      const t = CHORE_TASKS[i];
      const { rows: [chore] } = await client.query(
        `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit, status)
         VALUES ($1,$2,$3,$4,$5,'assigned')
         RETURNING id`,
        [t.task_name, child.id, creator.id, t.base_units, t.rate_per_unit]
      );
      await attachCatImage(chore.id, CAT_URLS[i], creator.id, client);
    }

    // ── 2. Submitted chores ───────────────────────────────────────────────────
    console.log('📋  Creating 5 SUBMITTED chores (with cat reference images)...');
    for (let i = 0; i < CHORE_TASKS.length; i++) {
      const t = CHORE_TASKS[i];
      const { rows: [chore] } = await client.query(
        `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit, status, submitted_units, submitted_at)
         VALUES ($1,$2,$3,$4,$5,'submitted',$4,$6)
         RETURNING id`,
        [t.task_name, child.id, creator.id, t.base_units, t.rate_per_unit, ago(2)]
      );
      await attachCatImage(chore.id, CAT_URLS[i], creator.id, client);
    }

    // ── 3. Paid chores + earnings transactions ────────────────────────────────
    console.log('📋  Creating 5 PAID chores + earnings transactions (with cat reference images)...');
    for (let i = 0; i < CHORE_TASKS.length; i++) {
      const t = CHORE_TASKS[i];
      const payAmt = t.base_units * t.rate_per_unit;
      const { rows: [chore] } = await client.query(
        `INSERT INTO chores
           (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit,
            status, submitted_units, submitted_at, approved_at, paid_at)
         VALUES ($1,$2,$3,$4,$5,'paid',$4,$6,$7,$8)
         RETURNING id`,
        [t.task_name, child.id, creator.id, t.base_units, t.rate_per_unit, ago(10), ago(9), ago(7)]
      );

      await attachCatImage(chore.id, CAT_URLS[i], creator.id, client);

      await client.query(
        `INSERT INTO bank_transactions
           (user_id, transaction_type, amount, description, status,
            chore_id, created_by_user_id, created_at, approved_at, approved_by_user_id)
         VALUES ($1,'earnings',$2,$3,'approved',$4,$5,$6,$6,$5)`,
        [
          child.id,
          payAmt,
          `TEST: Chore payment — ${t.task_name.replace('TEST: ', '')}`,
          chore.id,
          creator.id,
          ago(7),
        ]
      );
    }

    // ── 4. Expense transactions ───────────────────────────────────────────────
    console.log('\n💸  Creating 5 expense transactions (3 pending, 2 approved)...');
    for (const e of EXPENSES) {
      const isApproved = e.status === 'approved';
      const { rows: [tx] } = await client.query(
        `INSERT INTO bank_transactions
           (user_id, transaction_type, amount, description, status,
            created_by_user_id, created_at, approved_at, approved_by_user_id)
         VALUES ($1,'expense',$2,$3,$4,$5,$6,$7,$8)
         RETURNING id`,
        [
          child.id, e.amount, e.description, e.status,
          child.id, ago(5),
          isApproved ? ago(4) : null,
          isApproved ? creator.id : null,
        ]
      );
      await client.query(
        `INSERT INTO transaction_expenses (transaction_id, has_receipt, invoice_mode)
         VALUES ($1, false, 'simple')`,
        [tx.id]
      );
    }

    // ── 5. Punishment transactions ────────────────────────────────────────────
    console.log('⚠️   Creating 5 punishment transactions (3 pending, 2 approved)...');
    for (const p of PUNISHMENTS) {
      const isApproved = p.status === 'approved';
      const { rows: [tx] } = await client.query(
        `INSERT INTO bank_transactions
           (user_id, transaction_type, amount, description, status,
            created_by_user_id, created_at, approved_at, approved_by_user_id, dispute_window_end)
         VALUES ($1,'punishment',$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id`,
        [
          child.id, p.amount, p.description, p.status,
          creator.id, ago(3),
          isApproved ? ago(2) : null,
          isApproved ? creator.id : null,
          disputeWindow,
        ]
      );
      await client.query(
        `INSERT INTO transaction_punishments (transaction_id, explanation, dispute_status)
         VALUES ($1, $2, 'none')`,
        [tx.id, p.explanation]
      );
    }

    // ── 6. Recalculate bank_balances ──────────────────────────────────────────
    console.log('\n💰  Recalculating balance for child...');
    await client.query(
      `UPDATE bank_balances SET
         total_earned = (SELECT COALESCE(SUM(amount),0) FROM bank_transactions
                         WHERE user_id=$1 AND transaction_type='earnings' AND status='approved'),
         total_spent  = (SELECT COALESCE(SUM(amount),0) FROM bank_transactions
                         WHERE user_id=$1 AND transaction_type IN ('expense','punishment') AND status='approved'),
         balance      = (SELECT COALESCE(SUM(CASE WHEN transaction_type='earnings' THEN amount ELSE -amount END),0)
                         FROM bank_transactions WHERE user_id=$1 AND status='approved'),
         last_updated = NOW()
       WHERE user_id = $1`,
      [child.id]
    );

    const { rows: [bal] } = await client.query(
      `SELECT balance, total_earned, total_spent FROM bank_balances WHERE user_id=$1`,
      [child.id]
    );

    console.log(`\n✅  Done! Test data seeded for "${child.name}":`);
    console.log(`   Balance : ₢${parseFloat(bal.balance).toFixed(2)}`);
    console.log(`   Earned  : ₢${parseFloat(bal.total_earned).toFixed(2)}`);
    console.log(`   Spent   : ₢${parseFloat(bal.total_spent).toFixed(2)}`);
    console.log('');
    console.log('   Use Banking tab → Developer Tools → Delete All TEST Data to clean up.');
  } catch (err) {
    console.error('❌  Seed failed:', err.message);
    console.error(err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
})();
