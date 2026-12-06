#!/usr/bin/env node
// CI smoke test against a freshly installed server: health, login, create chore, submit, approve.
// No AI keys needed. Uses the answers-file admin (name "CI Admin", PIN 4829) unless overridden.
const BASE = `http://127.0.0.1:${process.env.APP_PORT || 3001}/api`;
const PIN = process.env.ADMIN_PIN || '4829';
let cookie = '';
async function call(method, path, body, form) {
  const r = await fetch(BASE + path, { method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: form || (body ? JSON.stringify(body) : undefined) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
function check(name, ok, detail = '') { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); if (!ok) process.exitCode = 1; return ok; }
(async () => {
  check('health (401 when logged out)', (await call('GET', '/auth/me')).status === 401);
  const users = (await call('GET', '/auth/users')).body;
  const admin = (Array.isArray(users) ? users : users?.users || []).find(u => u.role === 'admin');
  if (!check('admin user listed', !!admin)) return;
  check('login', (await call('POST', '/auth/login', { userId: admin.id, pin: PIN })).status === 200);
  const bad = await call('POST', '/users', { name: 'CI Kid', role: 'child', pin: '123456' });
  check('add user rejects non-4-digit PIN', bad.status === 400, `HTTP ${bad.status}`);
  const kid = await call('POST', '/users', { name: 'CI Kid', role: 'child', pin: '1357' });
  const kidId = kid.body?.id || kid.body?.user?.id;
  check('admin adds a child user', kid.status < 300 && !!kidId, `HTTP ${kid.status}`);
  const adminCookie = cookie; cookie = '';
  check('new user can log in', (await call('POST', '/auth/login', { userId: kidId, pin: '1357' })).status === 200);
  cookie = adminCookie;
  const created = await call('POST', '/chores', { task_name: 'CI smoke chore', assigned_user_id: admin.id });
  const id = created.body?.id || created.body?.chore?.id;
  if (!check('create chore', created.status < 300 && !!id, `HTTP ${created.status}`)) return;
  const fd = new FormData();
  // 16x16 white PNG, built here so no binary fixture is needed
  const zlib = require('zlib');
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: 16 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(48, 255)])));
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  fd.append('images', new Blob([png], { type: 'image/png' }), 'proof.png');
  const sub = await call('POST', `/chores/${id}/submit`, null, fd);
  check('submit chore', sub.status < 300, `HTTP ${sub.status} ${sub.body?.error || ''}`);
  const ap = await call('POST', `/chores/${id}/approve`, {});
  check('approve chore', ap.status < 300, `HTTP ${ap.status} ${ap.body?.error || ''}`);
  const got = await call('GET', `/chores/${id}`);
  check('chore is approved/paid', ['approved', 'paid'].includes(got.body?.status || got.body?.chore?.status), got.body?.status);
})().catch(e => { console.error(e); process.exit(1); });
