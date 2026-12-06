#!/usr/bin/env node
/**
 * rerender-chore-word.js — re-render every cached NON-announcement clip whose text contains the word
 * "chore(s)", after the 2026-11-21 pronunciation rule (chore -> "chor", see utils/choreSpeech.js).
 *
 * Why this exists: chore ANNOUNCEMENTS re-key themselves (their spoken text changed) and are handled by
 * render-chores.js. Pool lines, approved phrases and character nag lines are keyed by their ORIGINAL text,
 * so their cached "core" clips never refresh on their own. Old files are MOVED to a quarantine dir (never
 * deleted), then re-rendered through OpenRouter (same voices/paths the app uses).
 *
 *   node scripts/rerender-chore-word.js --dry     # report only
 *   node scripts/rerender-chore-word.js           # quarantine + re-render
 */
const fs = require('fs'), path = require('path');
process.chdir(path.join(__dirname, '..'));
const config = require('../src/config');
const tts = require('../src/routes/tts');
const characters = require('../src/utils/characters');
const { loadClips } = require('../src/utils/nagClips');

const DRY = process.argv.includes('--dry');
const ROOT = path.join(__dirname, '../..');
const QUAR = path.join(ROOT, 'uploads', 'audio-prechor2-20261121');
const RX = /\bchores?\b|\bchore['’]s\b/i;

function* walk(o) {
  if (typeof o === 'string') yield o;
  else if (Array.isArray(o)) for (const v of o) yield* walk(v);
  else if (o && typeof o === 'object') for (const v of Object.values(o)) yield* walk(v);
}
const readJson = f => JSON.parse(fs.readFileSync(path.join(__dirname, '../submit-phrases', f), 'utf8'));

(async () => {
  const jobs = [];   // { kind, label, file, render }
  const seen = new Set();
  for (const f of ['pools.json', 'approved.json']) {
    for (const text of new Set([...walk(readJson(f))].filter(t => RX.test(t)))) {
      if (seen.has('p|' + text)) continue; seen.add('p|' + text);
      jobs.push({ kind: 'grandpa-plain', label: text, file: tts.audioPath(text), render: () => tts.preCacheTts(text) });
    }
  }
  for (const c of loadClips().filter(c => RX.test(c.text))) {
    const key = `n|${c.character}|${c.text}`; if (seen.has(key)) continue; seen.add(key);
    jobs.push({ kind: `nag:${c.character}`, label: c.text, file: path.join(ROOT, characters.lineUrl(c.character, c.text)),
                render: () => characters.renderLine(c.character, c.text) });
  }
  const have = jobs.filter(j => fs.existsSync(j.file)).length;
  const by = {}; for (const j of jobs) by[j.kind] = (by[j.kind] || 0) + 1;
  console.log(`[rerender] ${jobs.length} clips contain "chore" | ${have} cached (will be quarantined) | by kind:`, JSON.stringify(by));
  if (DRY) { for (const j of jobs.slice(0, 5)) console.log('  e.g.', j.kind, '|', j.label.slice(0, 70)); process.exit(0); }
  if (!tts.orGrandpaReady()) { console.error('[rerender] OpenRouter not ready — aborting'); process.exit(3); }

  fs.mkdirSync(QUAR, { recursive: true });
  let ok = 0, fail = 0;
  for (const [i, j] of jobs.entries()) {
    try {
      if (fs.existsSync(j.file)) fs.renameSync(j.file, path.join(QUAR, path.basename(j.file)));   // move, never delete
      await j.render();
      if (!fs.existsSync(j.file)) throw new Error('no file produced');
      ok++;
      console.log(`  [${i + 1}/${jobs.length}] ok  ${j.kind}  ${j.label.slice(0, 60)}`);
    } catch (e) { fail++; console.error(`  [${i + 1}/${jobs.length}] FAIL ${j.kind} ${e.message.slice(0, 80)}  ${j.label.slice(0, 40)}`); }
  }
  console.log(`[rerender] done: ${ok} ok, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
