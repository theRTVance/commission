#!/usr/bin/env node
/**
 * Choreboard — seed the first admin user.
 * Usage: ADMIN_NAME="Your Name" DB_PASSWORD=secret node scripts/seed-admin.js
 *
 * Creates an admin user with the name/PIN below (env-overridable) if no users
 * exist yet. Change the PIN immediately after first login either way.
 */
const bcrypt = require('../backend/node_modules/bcrypt');
const { Pool } = require('../backend/node_modules/pg');
const fs = require('fs');
const path = require('path');

// ── Config ────────────────────────────────────────────────────────────────────
const ADMIN_NAME  = process.env.ADMIN_NAME  || 'Admin';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@choreboard.local';
const ADMIN_PIN   = process.env.ADMIN_PIN   || '1234';
const ADMIN_COLOR = '#7c3aed';

// Load .env
let envPassword = process.env.DB_PASSWORD;
if (!envPassword) {
  try {
    const envFile = fs.readFileSync(path.join(__dirname, '../backend/.env'), 'utf8');
    const match = envFile.match(/^DB_PASSWORD=(.+)$/m);
    if (match) envPassword = match[1].trim();
  } catch {}
}

const pool = new Pool({
  user: 'choreuser', host: '127.0.0.1', database: 'choreboard',
  password: envPassword || 'changeme', port: 5432,
});

(async () => {
  try {
    // Check if users exist
    const { rows } = await pool.query('SELECT COUNT(*) AS n FROM users');
    if (parseInt(rows[0].n) > 0) {
      console.log(`ℹ️  ${rows[0].n} user(s) already exist. Skipping seed.`);
      console.log('   Remove all users from the DB to re-seed, or add users via the UI.');
      return;
    }

    const pin_hash = await bcrypt.hash(ADMIN_PIN, 10);
    const { rows: newUser } = await pool.query(
      `INSERT INTO users (name, email, role, pin_hash, avatar_color)
       VALUES ($1,$2,'admin',$3,$4) RETURNING id, name, role`,
      [ADMIN_NAME, ADMIN_EMAIL, pin_hash, ADMIN_COLOR]
    );

    await pool.query('INSERT INTO bank_balances (user_id) VALUES ($1)', [newUser[0].id]);

    console.log('✅ Admin user created:');
    console.log(`   Name  : ${ADMIN_NAME}`);
    console.log(`   Role  : admin`);
    console.log(`   PIN   : ${ADMIN_PIN}  ← CHANGE THIS via Users tab after first login`);
    console.log('');
    console.log('   Open the app and log in to add more family members.');
  } catch (err) {
    console.error('❌ Seed failed:', err.message);
    console.error('   Make sure the DB is set up: bash scripts/setup-db.sh');
    process.exit(1);
  } finally {
    await pool.end();
  }
})();
