#!/usr/bin/env node
/**
 * render-chores.js — batch-render CHORE announcement audio to the cache.
 *
 * Companion to render-pools.js (which covers the Grandpa phrase pools).
 * Chore audio is the higher-value half: a missing pool line degrades flavour,
 * a missing chore clip means the kid's chore is silent.
 *
 * PRIORITY ORDER (deliberate — see --help):
 *   1. repeating chores  (repeat_type <> 'none')  — replayed every week, so one
 *                                                   render pays off many times
 *   2. everything else, soonest due first
 *
 * Speaks the EXACT text the app speaks by sharing utils/choreSpeech.js — never
 * re-implement the builder here or the filenames drift and every clip misses.
 *
 *   node backend/scripts/render-chores.js --batch 25
 *   node backend/scripts/render-chores.js --count        # report only, render nothing
 */
const fs   = require('fs');
const path = require('path');
const config = require('../src/config');
const db = require('../src/db');
const { buildChoreTtsScript } = require('../src/utils/choreSpeech');

const AUDIO_DIR = config.AUDIO_DIR;
const argv  = process.argv.slice(2);
const BATCH = Number((argv[argv.indexOf('--batch') + 1]) || 25);
const COUNT_ONLY = argv.includes('--count');

// Must match textToFilename() in routes/tts.js exactly.
function textToFilename(text) {
  const base = String(text || '').trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_').replace(/_+/g, '_')
    .replace(/^_|_$/g, '').slice(0, 225);
  return base || '_';
}
const audioPath = t => path.join(AUDIO_DIR, `chc-${textToFilename(t)}.mp3`);

async function activePort() {
  for (const port of [5050, 5051]) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(4000) });
      if (r.ok) return port;
    } catch {}
  }
  return null;
}

async function renderOne(port, text) {
  const res = await fetch(`http://127.0.0.1:${port}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 120)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 512) throw new Error(`suspiciously small mp3 (${buf.length}B)`);
  const dest = audioPath(text);
  const tmp  = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);   // atomic — never a half-written mp3 in the cache
  return buf.length;
}

async function choreScripts() {
  // deleted_at IS NULL: a deleted chore is never announced, so rendering it
  // would burn ~3 minutes of CPU on audio nothing can ever play.
  const { rows } = await db.query(`
    SELECT c.id, c.task_name, c.due_date, c.repeat_type, c.window_start, c.window_end,
           c.is_paid_chore, c.base_units, c.adjusted_units, c.rate_per_unit,
           c.parent_chore_id, u.name AS assignee_name
      FROM chores c
      JOIN users u ON u.id = c.assigned_user_id
     WHERE c.deleted_at IS NULL
     ORDER BY (c.repeat_type IS NOT NULL AND c.repeat_type <> 'none') DESC,
              c.due_date ASC NULLS LAST
  `);

  const out = [];
  const seen = new Set();
  for (const c of rows) {
    const { rows: prRows } = await db.query(
      `SELECT DISTINCT rc.task_name FROM chore_prerequisites cp
         JOIN chores rc ON rc.id = cp.required_chore_id
        WHERE (cp.chore_id = $1 OR cp.chore_id = $2) AND rc.deleted_at IS NULL`,
      [c.parent_chore_id ?? c.id, c.id]
    );
    const paymentAmount = Number(c.adjusted_units || c.base_units) * Number(c.rate_per_unit);
    const text = buildChoreTtsScript({
      taskName: (c.task_name || '').trim(),
      assignedName: (c.assignee_name || '').split(' ')[0],
      dueDate: c.due_date,
      repeatType: c.repeat_type,
      windowStart: c.window_start,
      windowEnd: c.window_end,
      isPaid: c.is_paid_chore,
      paymentAmount,
      prerequisiteNames: prRows.map(r => r.task_name),
    });
    // Many instances of one weekly chore collapse to the SAME sentence — render once.
    if (text && !seen.has(text)) { seen.add(text); out.push({ text, repeating: c.repeat_type && c.repeat_type !== 'none' }); }
  }
  return out;
}

(async () => {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  const all = await choreScripts();
  const pending = all.filter(x => !fs.existsSync(audioPath(x.text)));
  const rep = pending.filter(x => x.repeating).length;
  console.log(`[render-chores] ${all.length} distinct scripts | ${all.length - pending.length} cached | ${pending.length} pending (${rep} repeating)`);

  if (COUNT_ONLY) { await db.pool?.end?.(); process.exit(pending.length ? 0 : 0); }
  // process.exit: requiring routes/tts.js registers a 24h cleanup setInterval, so without it the script hangs forever.
  if (!pending.length) { console.log('[render-chores] COMPLETE'); await db.pool?.end?.(); process.exit(0); }

  // OpenRouter (Grandpa's cloned voice) when configured — no local GPU/CPU needed, any time of day.
  // --local forces the old Chatterbox path.
  const tts = require('../src/routes/tts');
  const useOr = !argv.includes('--local') && tts.orGrandpaReady();
  let port = null;
  if (useOr) {
    console.log('[render-chores] using OpenRouter');
  } else {
    port = await activePort();
    if (!port) { console.error('[render-chores] no Chatterbox healthy on 5050/5051 — aborting'); process.exit(3); }
    console.log(`[render-chores] using Chatterbox on port ${port}`);
  }

  let ok = 0, fail = 0;
  const targets = pending.slice(0, BATCH);
  const t0 = Date.now();
  for (const [i, item] of targets.entries()) {
    const started = Date.now();
    try {
      let bytes;
      if (useOr) {
        await tts.preCacheTts(item.text);
        if (!fs.existsSync(audioPath(item.text))) throw new Error('OpenRouter render produced no file');
        bytes = fs.statSync(audioPath(item.text)).size;
      } else bytes = await renderOne(port, item.text);
      ok++;
      console.log(`  [${i + 1}/${targets.length}] ok ${((Date.now() - started) / 1000).toFixed(1)}s ${bytes}B  ${item.text.slice(0, 52)}`);
    } catch (e) {
      fail++;
      console.error(`  [${i + 1}/${targets.length}] FAIL ${e.message.slice(0, 90)}  ${item.text.slice(0, 40)}`);
    }
  }
  const remain = all.filter(x => !fs.existsSync(audioPath(x.text))).length;
  console.log(`[render-chores] batch done: ${ok} ok, ${fail} failed, ${remain} remaining`);
  if (remain === 0) console.log('[render-chores] COMPLETE');
  await db.pool?.end?.();
  process.exit(fail ? 1 : 0);
})();
