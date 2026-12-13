/**
 * Catcha-only submissions (2026-12-05, Sam asked). A user with
 * notification_settings.submit_voice = 'catcha' hears a random approved Catcha or Agnes line when they
 * submit. ONLY that submit line: the photo review keeps ALL characters (user, 2026-12-05).
 * Lines: submit-phrases/catcha-submit.json. A line under `personal.<name>` plays ONLY for that user.
 * Only RENDERED lines are used (scripts/render-catcha-submit.js).
 */
const fs = require('fs');
const path = require('path');
const characters = require('./characters');

const FILE = path.join(__dirname, '../../submit-phrases/catcha-submit.json');
// Lines added weekly by jobs/weeklySubmitLines.js: { lastRun, catcha:[{text,added}], agnes_chonk:[...] }
const GENERATED = process.env.SUBMIT_GENERATED_FILE || path.join(__dirname, '../../submit-phrases/submit-generated.json');
function loadGenerated() {
  try { return JSON.parse(fs.readFileSync(GENERATED, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return {}; }
}
function saveGenerated(d) {
  fs.writeFileSync(GENERATED + '.tmp', JSON.stringify(d, null, 1));
  fs.renameSync(GENERATED + '.tmp', GENERATED);
}

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { shared: [], personal: {} }; }
}
// Top level of the file is Catcha; `agnes` is Agnes (added 2026-12-05). Each: { shared, personal }.
function pools() {
  const d = load();
  let g = {};
  try { g = loadGenerated(); } catch (e) { console.error('[submit-lines] generated file unreadable:', e.message); }
  const plus = (c, p) => [c, { ...p, shared: [...(p.shared || []), ...(g[c] || []).map(l => l.text)] }];
  if (process.env.CHARACTER_REGISTRY === 'legacy') return [plus('catcha', d), plus('agnes_chonk', d.agnes || {})];
  // Every character with the "submit lines" job: hand-approved lines from catcha-submit.json (hand_key '$root' = the
  // top level, otherwise the named section), plus whatever the weekly job generated for it.
  return require('./characterRegistry').withFunction('submit_lines')
    .map(c => plus(c.id, c.functions.submit_lines.hand_key === '$root' ? d : (d[c.functions.submit_lines.hand_key] || {})));
}
const tag = (character, texts) => texts.map(text => ({ character, text }));
function linesFor(name) {
  const agnesOff = process.env.AGNES_ENABLED === 'off';
  return pools().filter(([c]) => !(agnesOff && c === 'agnes_chonk'))
    .flatMap(([c, p]) => tag(c, [...(p.shared || []), ...(p.personal?.[name] || [])]));
}
function allLines() {
  return pools().flatMap(([c, p]) => tag(c, [...(p.shared || []), ...Object.values(p.personal || {}).flat()]));
}
/** Filenames the audio cleanup must never delete. */
function allFiles() { return allLines().map(l => path.basename(characters.lineUrl(l.character, l.text))); }

const isCatchaOnly = (user) => user?.notification_settings?.submit_voice === 'catcha';
const rendered = (l) => characters.lineExists(l.character, l.text);

function pickLine(name, exists = rendered, allowed = null) {
  const ok = linesFor(name).filter(l => !allowed || allowed.has(l.character)).filter(exists);
  return ok.length ? ok[Math.floor(Math.random() * ok.length)] : null;
}

/** Swap the instant submit phrase on chores whose assignee is in `names` (id -> name). */
function applyTo(chores, names, exists = rendered) {
  for (const c of chores) {
    const name = names.get(c.assigned_user_id);
    const line = name && pickLine(name, exists, process.env.CHARACTER_REGISTRY === 'legacy' ? null : require('./characterAccess').allowedFor(c.assigned_user_id));
    if (!line) continue;
    c.submit_phrase_text = line.text;
    c.submit_phrase_url = characters.lineUrl(line.character, line.text);
    c.submit_phrase_ready = true;
  }
}

async function applySubmitVoice(db, chores) {
  const { rows } = await db.query(`SELECT id, name FROM users WHERE notification_settings->>'submit_voice' = 'catcha'`);
  if (rows.length) applyTo(chores, new Map(rows.map(u => [u.id, u.name])));
}

module.exports = { loadGenerated, saveGenerated, linesFor, allLines, allFiles, isCatchaOnly, pickLine, applyTo, applySubmitVoice };
