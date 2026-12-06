#!/usr/bin/env node
/**
 * test-admin.js — Integration tests for every admin API endpoint.
 *
 * Logs in as admin (PIN 1234), then exercises every route.
 * Run from any directory:
 *   node scripts/test-admin.js
 *
 * Exit code 0 = all passed, 1 = one or more failed.
 */

'use strict';
const http = require('http');

const HOST = 'localhost';
const PORT = 3001;
let sessionCookie = '';
let passed = 0;
let failed = 0;

// ── HTTP helper ───────────────────────────────────────────────────────────────

function req(method, path, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const opts = {
      hostname: HOST, port: PORT, path,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(sessionCookie ? { Cookie: sessionCookie } : {}),
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    };
    const r = http.request(opts, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json;
        try { json = JSON.parse(text); } catch { json = { _raw: text }; }
        resolve({ status: res.statusCode, headers: res.headers, body: json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

// ── Assertion helpers ─────────────────────────────────────────────────────────

function pass(name, detail = '') {
  passed++;
  console.log('  ✅', name, detail ? `(${detail})` : '');
}

function fail(name, reason) {
  failed++;
  console.log('  ❌', name, '-', reason);
}

async function test(name, fn) {
  try {
    const detail = await fn();
    pass(name, detail || '');
  } catch (e) {
    fail(name, e.message);
  }
}

// ── Login ─────────────────────────────────────────────────────────────────────

async function login() {
  const usersRes = await req('GET', '/api/auth/users');
  if (usersRes.status !== 200) throw new Error(`GET /auth/users → ${usersRes.status}`);
  const admin = usersRes.body.find(u => u.role === 'admin');
  if (!admin) throw new Error('No admin user in /auth/users');

  const loginRes = await req('POST', '/api/auth/login', { userId: admin.id, pin: '1234' });
  if (loginRes.status !== 200) throw new Error(`Login → ${loginRes.status}: ${JSON.stringify(loginRes.body)}`);

  const setCookie = loginRes.headers['set-cookie'];
  if (!setCookie) throw new Error('No Set-Cookie header after login');
  sessionCookie = setCookie.map(c => c.split(';')[0]).join('; ');
  pass('login as admin (PIN 1234)', `userId=${admin.id}`);
}

// ── Time Override ─────────────────────────────────────────────────────────────

async function testTimeOverride() {
  console.log('\n── Time Override ──');

  await test('GET /admin/time', async () => {
    const r = await req('GET', '/api/admin/time');
    if (r.status !== 200) throw new Error(`Status ${r.status}`);
    if (!r.body.real || !r.body.effective) throw new Error(`Missing fields: ${JSON.stringify(r.body)}`);
    return `real=${r.body.real.slice(0,19)}`;
  });

  const fakeTime = new Date(Date.now() + 86400000).toISOString(); // tomorrow
  await test('POST /admin/set-time (set)', async () => {
    const r = await req('POST', '/api/admin/set-time', { fakeNow: fakeTime });
    if (r.status !== 200) throw new Error(`Status ${r.status}: ${JSON.stringify(r.body)}`);
    if (!r.body.fake) throw new Error(`No fake in response: ${JSON.stringify(r.body)}`);
    return `fake set to ${r.body.fake.slice(0,19)}`;
  });

  await test('POST /admin/set-time (clear)', async () => {
    const r = await req('POST', '/api/admin/set-time', { fakeNow: null });
    if (r.status !== 200) throw new Error(`Status ${r.status}`);
    if (r.body.fake !== null) throw new Error(`Fake not cleared: ${JSON.stringify(r.body)}`);
    return 'fake=null confirmed';
  });
}

// ── Job Triggers ──────────────────────────────────────────────────────────────

async function testJobTriggers() {
  console.log('\n── Job Triggers ──');

  const jobs = ['overdue', 'payment', 'repeat', 'reminders', 'statement', 'archive'];
  for (const job of jobs) {
    await test(`trigger-job: ${job}`, async () => {
      const r = await req('POST', '/api/admin/trigger-job', { job });
      if (r.status !== 200) throw new Error(`Status ${r.status}: ${JSON.stringify(r.body)}`);
      if (!r.body.ok) throw new Error(`Not ok: ${JSON.stringify(r.body)}`);
      return r.body.result || '';
    });
  }

  await test('trigger-job: unknown job → 400', async () => {
    const r = await req('POST', '/api/admin/trigger-job', { job: 'bogus_job_xyz' });
    if (r.status !== 400) throw new Error(`Expected 400, got ${r.status}`);
    return 'correctly rejected';
  });
}

// ── Test Data (seed + delete) ─────────────────────────────────────────────────

async function testTestData() {
  console.log('\n── Test Data (seed + delete) ──');

  await test('POST /admin/seed-test-data', async () => {
    const r = await req('POST', '/api/admin/seed-test-data', {
      assigned: true, submitted: true, paid: false,
      expenses: true, punishments: false,
    });
    if (r.status !== 200) throw new Error(`Status ${r.status}: ${JSON.stringify(r.body)}`);
    if (!r.body.ok) throw new Error(`Not ok: ${JSON.stringify(r.body)}`);
    return `seeded for ${r.body.child}: ${JSON.stringify(r.body.counts)}`;
  });

  await test('DELETE /admin/test-data', async () => {
    const r = await req('DELETE', '/api/admin/test-data');
    if (r.status !== 200) throw new Error(`Status ${r.status}: ${JSON.stringify(r.body)}`);
    if (!r.body.ok) throw new Error(`Not ok: ${JSON.stringify(r.body)}`);
    return `deleted chores=${r.body.deleted.chores} tx=${r.body.deleted.transactions}`;
  });
}

// ── Simulate Payday ───────────────────────────────────────────────────────────

async function testSimulatePayday() {
  console.log('\n── Simulate Payday ──');

  // Seed one paid chore + one unpaid chore for a child so we can test both paths
  await req('POST', '/api/admin/seed-test-data', {
    assigned: false, submitted: false, paid: false,
    expenses: false, punishments: false,
  });

  // Create one approved paid chore + one approved unpaid chore directly via DB
  // (just test the endpoint response shape — actual chore creation tested elsewhere)
  await test('POST /admin/simulate-payday returns ok + paid + closed counts', async () => {
    const r = await req('POST', '/api/admin/simulate-payday');
    if (r.status !== 200) throw new Error(`Status ${r.status}: ${JSON.stringify(r.body)}`);
    if (!r.body.ok) throw new Error(`Not ok: ${JSON.stringify(r.body)}`);
    if (typeof r.body.paid !== 'number') throw new Error(`paid must be a number, got: ${JSON.stringify(r.body)}`);
    if (typeof r.body.closed !== 'number') throw new Error(`closed must be a number, got: ${JSON.stringify(r.body)}`);
    return `paid=${r.body.paid} closed=${r.body.closed}`;
  });

  // Verify unpaid approved chores are now in 'paid' status (no approved non-paid should remain)
  await test('simulate-payday: no approved unpaid chores remain after run', async () => {
    // Trigger it again — closed should be 0 (nothing left to close)
    const r = await req('POST', '/api/admin/simulate-payday');
    if (r.status !== 200) throw new Error(`Status ${r.status}`);
    if (r.body.closed !== 0) throw new Error(`${r.body.closed} unpaid approved chores still remain`);
    return 'no residual approved unpaid chores';
  });
}

// ── Generate Statement ────────────────────────────────────────────────────────

async function testGenerateStatement() {
  console.log('\n── Generate Statement ──');

  const usersRes = await req('GET', '/api/users');
  if (usersRes.status !== 200) { fail('GET /api/users for stmt test', `Status ${usersRes.status}`); return; }
  const kid = (usersRes.body || []).find(u => u.role === 'child');
  if (!kid) { fail('generate-statement', 'No child user found'); return; }

  const now = new Date();
  await test(`POST /admin/generate-statement (userId=${kid.id} ${now.getFullYear()}/${now.getMonth()+1})`, async () => {
    const r = await req('POST', '/api/admin/generate-statement', {
      userId: kid.id,
      year: now.getFullYear(),
      month: now.getMonth() + 1,
    });
    if (r.status !== 200) throw new Error(`Status ${r.status}: ${JSON.stringify(r.body)}`);
    if (!r.body.ok) throw new Error(`Not ok: ${JSON.stringify(r.body)}`);
    return `statement for ${kid.name}`;
  });
}

// ── Run Archive ───────────────────────────────────────────────────────────────

async function testRunArchive() {
  console.log('\n── Run Archive ──');

  await test('POST /admin/run-archive', async () => {
    const r = await req('POST', '/api/admin/run-archive', {});
    if (r.status !== 200) throw new Error(`Status ${r.status}: ${JSON.stringify(r.body)}`);
    if (!r.body.ok) throw new Error(`Not ok: ${JSON.stringify(r.body)}`);
    return `archived=${r.body.archived}`;
  });
}

// ── Auth guard check ──────────────────────────────────────────────────────────

async function testAuthGuard() {
  console.log('\n── Auth Guard (unauthenticated → 401/403) ──');

  const saved = sessionCookie;
  sessionCookie = '';

  await test('GET /admin/time without auth → 401', async () => {
    const r = await req('GET', '/api/admin/time');
    if (r.status !== 401) throw new Error(`Expected 401, got ${r.status}`);
    return 'correctly rejected';
  });

  await test('POST /admin/simulate-payday without auth → 401', async () => {
    const r = await req('POST', '/api/admin/simulate-payday');
    if (r.status !== 401) throw new Error(`Expected 401, got ${r.status}`);
    return 'correctly rejected';
  });

  sessionCookie = saved;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function run() {
  console.log('╔══════════════════════════════════════╗');
  console.log('║     Commission — Admin API Tests     ║');
  console.log('╚══════════════════════════════════════╝\n');

  try {
    await login();
  } catch (e) {
    console.error('❌ Login failed:', e.message);
    process.exit(1);
  }

  await testTimeOverride();
  await testJobTriggers();
  await testTestData();
  await testSimulatePayday();
  await testGenerateStatement();
  await testRunArchive();
  await testAuthGuard();

  const total = passed + failed;
  console.log(`\n╔══════════════════════════════════════╗`);
  console.log(`║  ${passed}/${total} passed   ${failed > 0 ? failed + ' FAILED' : 'ALL PASSED ✅'}${' '.repeat(Math.max(0, 18 - String(passed+'/'+total).length - (failed>0?String(failed+' FAILED').length:12)))}║`);
  console.log(`╚══════════════════════════════════════╝`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(e => { console.error('Fatal:', e); process.exit(1); });
