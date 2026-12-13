/**
 * Character registry: every character (voice, prompts, rules, jobs) as editable data.
 * docs/superpowers/specs/2026-12-12-character-studio-design.md
 *
 * Two ways in:
 *  - loadSeeds()  sync, reads the JSON files in backend/src/characters/defaults/ (no database). It runs when this
 *                 file is first required, so sync callers (characters.js) always have data.
 *  - load()       async, reads the database (and puts any missing built-in character into it).
 *
 * Read-only for callers: get()/list() hand back the cached objects, do not change them.
 * Install-specific values (child names, spoken-name swaps) live in backend/src/characters/install.json (gitignored)
 * and, once imported, in the database row app_settings.character_global. They never go in the seed files.
 */
const fs = require('fs');
const path = require('path');
const { validate: validateTemplate } = require('./characterTemplate');

const DEFAULTS_DIR = path.join(__dirname, '../characters/defaults');
const INSTALL_FILE = path.join(__dirname, '../characters/install.json');

const FUNCTIONS = ['reviewer', 'costar', 'closer', 'announcer', 'commenter', 'submit_lines'];
const SLUG = /^[a-z][a-z0-9_]{1,40}$/;
const CLONE = /^[a-z][a-z0-9_]{0,30}$/;
const WORD = /^[\p{L}\p{N} '’\-]{1,40}$/u;

const clone = (o) => JSON.parse(JSON.stringify(o));

let seeds = new Map();        // id -> seed config
let chars = new Map();        // id -> live config
let globals = {};             // merged global settings
let globalSeed = {};

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

function loadSeeds() {
  seeds = new Map();
  for (const f of fs.readdirSync(DEFAULTS_DIR).filter(n => n.endsWith('.json') && !n.startsWith('_'))) {
    const c = readJson(path.join(DEFAULTS_DIR, f));
    seeds.set(c.id, c);
  }
  globalSeed = readJson(path.join(DEFAULTS_DIR, '_global.json'), {});
  chars = new Map([...seeds].map(([id, c]) => [id, clone(c)]));
  globals = mergeGlobals(globalSeed, readJson(INSTALL_FILE, {}));
}

/** install values sit on top of the seed values; kid_safety is merged one level deeper. */
function mergeGlobals(seed, over) {
  const out = { ...clone(seed), ...clone(over || {}) };
  out.kid_safety = { ...(seed.kid_safety || {}), ...((over || {}).kid_safety || {}) };
  out.review_frame = { ...(seed.review_frame || {}), ...((over || {}).review_frame || {}) };
  return out;
}

// ── reading ────────────────────────────────────────────────────────────────

/** Characters in speaking order. Enabled ones only, unless { all: true }. */
function list({ all = false } = {}) {
  return [...chars.values()].filter(c => all || c.enabled !== false).sort((a, b) => (a.sort_order - b.sort_order) || a.id.localeCompare(b.id));
}
function get(id) { return chars.get(id) || null; }
/** Enabled characters that have this function switched on (a function block that is present and not null). */
function withFunction(fn) { return list().filter(c => c.functions && c.functions[fn]); }
function globalSettings() { return globals; }
function seedFor(id) { return seeds.get(id) ? clone(seeds.get(id)) : null; }

// ── checking ───────────────────────────────────────────────────────────────

function wordList(label, v, errors, max = 200) {
  if (v == null) return;
  if (!Array.isArray(v) || v.length > max) { errors.push(`${label}: must be a list of at most ${max} words`); return; }
  for (const w of v) if (typeof w !== 'string' || !WORD.test(w)) errors.push(`${label}: "${String(w).slice(0, 20)}" is not a plain word (letters, numbers, spaces, hyphens only)`);
}

/** Variable names a template in this config may use. */
function varsFor(cfg, kind) {
  const pools = Object.keys(cfg.pools || {});
  const rations = (cfg.rations || []).map(r => r.name);
  switch (kind) {
    case 'reviewer': case 'costar': return [...pools, ...rations, 'legacy_prompt', 'child'];
    case 'closer.prompt': return [...Object.keys((cfg.functions.closer || {}).picks || {}), ...(((cfg.functions.closer || {}).triggers) || []).map(t => t.flag), ...rations, 'name_rule', 'child'];
    case 'closer.message': return ['system', 'child_line', 'verdict', 'convo', 'has_recent', 'recent_list'];
    case 'commenter': return ['task', 'giver', 'angle', 'subject', ...pools];
    default: return [];
  }
}

function checkTemplate(label, text, allowed, errors) {
  if (typeof text !== 'string' || !text.trim()) { errors.push(`${label}: cannot be empty`); return; }
  if (text.length > 20000) { errors.push(`${label}: too long (20000 characters at most)`); return; }
  for (const bad of validateTemplate(text, allowed)) errors.push(`${label}: unknown or broken placeholder "${bad}"`);
}

/** Problems with a character config, as plain sentences. Empty list = fine to save. */
function validateConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== 'object') return ['Missing character settings'];
  if (!SLUG.test(String(cfg.id || ''))) errors.push('Id must be lowercase letters, numbers and underscores, starting with a letter (e.g. my_character)');
  if (!cfg.name || String(cfg.name).length > 80) errors.push('Name is required (80 characters at most)');
  if (cfg.key != null && !CLONE.test(String(cfg.key))) errors.push('Short key must be lowercase letters/numbers/underscores');
  const v = cfg.voice || {};
  if (!CLONE.test(String(v.clone || ''))) errors.push('Voice: the voice file name must be lowercase letters, numbers and underscores');
  if (v.file != null && !/^[a-z0-9_\-]{1,60}\.(wav|mp3)$/i.test(String(v.file))) errors.push('Voice: the clip file must be a .wav or .mp3 with a plain name');
  if (v.transcript != null && !/^[a-z0-9_\-]{1,60}\.txt$/i.test(String(v.transcript))) errors.push('Voice: the transcript file must be a plain .txt name');
  if (v.speed != null && !(Number(v.speed) >= 0.5 && Number(v.speed) <= 2)) errors.push('Voice: speed must be between 0.5 and 2 (or empty for normal)');
  if (v.prefix != null && String(v.prefix).length > 60) errors.push('Voice: delivery tag is too long (60 characters at most)');
  for (const s of v.spoken_swaps || []) if (!s || typeof s.from !== 'string' || typeof s.to !== 'string' || !s.from || s.from.length > 60 || s.to.length > 60) errors.push('Voice: each spoken swap needs a "from" and a "to" (60 characters at most)');
  const r = cfg.rules || {};
  if (!(Number.isInteger(r.max_words) && r.max_words >= 5 && r.max_words <= 200)) errors.push('Rules: longest line must be a whole number of words between 5 and 200');
  wordList('Rules: rejected words', r.reject_words, errors);
  wordList('Rules: re-roll words', r.soft_reject_words, errors);
  const pools = cfg.pools || {};
  for (const [name, items] of Object.entries(pools)) {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(name) || !Array.isArray(items) || items.some(i => typeof i !== 'string' || i.length > 300)) errors.push(`Pools: "${name}" must be a list of short texts`);
  }
  for (const ra of cfg.rations || []) {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(String(ra.name))) errors.push('Rations: each needs a simple name');
    if (!(Number(ra.chance) >= 0 && Number(ra.chance) <= 1)) errors.push(`Rations: "${ra.name}" chance must be between 0 and 1`);
  }
  const f = cfg.functions || {};
  cfg.functions = f;
  for (const k of Object.keys(f)) if (!FUNCTIONS.includes(k)) errors.push(`Unknown job "${k}"`);
  if (f.reviewer) checkTemplate('Reviewer: personality block', f.reviewer.block, varsFor(cfg, 'reviewer'), errors);
  if (f.costar) {
    checkTemplate('Co-star: personality block', f.costar.block, varsFor(cfg, 'costar'), errors);
    if (!Array.isArray(f.costar.needs || [])) errors.push('Co-star: "needs" must be a list of character ids');
  }
  if (f.closer) {
    checkTemplate('Closer: prompt', f.closer.prompt, varsFor(cfg, 'closer.prompt'), errors);
    checkTemplate('Closer: message', f.closer.message, varsFor(cfg, 'closer.message'), errors);
  }
  if (f.commenter) {
    checkTemplate('Commenter: prompt', f.commenter.prompt, varsFor(cfg, 'commenter'), errors);
    if (f.commenter.special_prompt) checkTemplate('Commenter: special prompt', f.commenter.special_prompt, varsFor(cfg, 'commenter'), errors);
  }
  // every word that ends up inside a pattern must be a plain word
  const one = (label, w) => { if (w != null && w !== '') wordList(label, [w], errors); };
  one('Rules: required word', r.required_word && r.required_word.word);
  if (f.closer) one('Closer: required word', f.closer.required_word);
  if (f.commenter) wordList('Commenter: special words', f.commenter.special_when_contains_all, errors);
  if (f.costar) for (const n of Array.isArray(f.costar.needs) ? f.costar.needs : []) if (!SLUG.test(String(n))) errors.push('Co-star: "needs" must be character ids');
  if (f.submit_lines) {
    const s = f.submit_lines;
    one('Submit lines: required word', s.require_word_once);
    wordList('Submit lines: forbidden words', s.forbid_words, errors);
    wordList('Submit lines: forbidden first words', s.forbid_first_words, errors);
    if (!(Number.isInteger(s.per_week) && s.per_week >= 1 && s.per_week <= 20)) errors.push('Submit lines: per week must be a whole number from 1 to 20');
    if (!s.who || typeof s.who !== 'string') errors.push('Submit lines: describe who is speaking');
  }
  return errors;
}

function validateGlobal(g) {
  const errors = [];
  if (!g || typeof g !== 'object') return ['Missing settings'];
  if (g.review_frame) {
    const h = ['cast_phrase', 'reviewers_intro', 'verdict_rule', 'json_example', 'order_note'];
    if (g.review_frame.header != null) checkTemplate('Review intro', g.review_frame.header, h, errors);
    if (g.review_frame.footer != null) checkTemplate('Review rules', g.review_frame.footer, h, errors);
  }
  if (g.submit_frame != null) checkTemplate('Submit lines prompt', g.submit_frame, ['count', 'who', 'existing'], errors);
  wordList('Blocked names', g.blocked_names, errors);
  for (const s of g.spoken_swaps || []) if (!s || typeof s.from !== 'string' || typeof s.to !== 'string' || !s.from) errors.push('Spoken swaps need a "from" and a "to"');
  wordList('Always-stripped words', (g.kid_safety || {}).strip_words, errors);
  wordList('Always-rejected words', (g.kid_safety || {}).reject_words, errors);
  return errors;
}

/** Built-ins carry old-style patterns the UI cannot edit; keep them from the stored copy, never from the request. */
function withLegacyFrom(stored, incoming) {
  const out = clone(incoming);
  out.rules = out.rules || {};
  for (const k of Object.keys((stored && stored.rules) || {})) if (k.startsWith('legacy_')) out.rules[k] = stored.rules[k];
  for (const k of Object.keys(out.rules)) if (k.startsWith('legacy_') && !(stored && stored.rules && k in stored.rules)) delete out.rules[k];
  return out;
}

// ── database ───────────────────────────────────────────────────────────────

const db = () => require('../db');

async function load() {
  loadSeeds();
  const { rows } = await db().query('SELECT id, config, enabled, sort_order, builtin FROM characters');
  const have = new Set(rows.map(r => r.id));
  for (const [id, c] of seeds) {
    if (have.has(id)) continue;
    await db().query('INSERT INTO characters (id, name, enabled, builtin, sort_order, config) VALUES ($1,$2,$3,TRUE,$4,$5)', [id, c.name, c.enabled !== false, c.sort_order, c]);
  }
  const all = have.size === seeds.size && [...seeds.keys()].every(k => have.has(k)) ? rows : (await db().query('SELECT id, config, enabled, sort_order, builtin FROM characters')).rows;
  chars = new Map(all.map(r => [r.id, { ...r.config, id: r.id, enabled: r.enabled, sort_order: r.sort_order, builtin: r.builtin }]));
  const g = await db().query("SELECT value FROM app_settings WHERE key='character_global'");
  const stored = g.rows[0] ? g.rows[0].value : {};
  globals = Object.keys(stored || {}).length ? mergeGlobals(globalSeed, stored) : mergeGlobals(globalSeed, readJson(INSTALL_FILE, {}));
}

/** Create or update one character. Keeps the previous version as a revision. */
async function save(id, config, { userId = null, create = false } = {}) {
  const existing = chars.get(id);
  if (create && existing) return { errors: [`A character with id "${id}" already exists`] };
  if (!create && !existing) return { errors: ['Character not found'] };
  let cfg = { ...clone(config), id };
  if (existing) cfg = withLegacyFrom(existing, cfg); else if (cfg.rules) for (const k of Object.keys(cfg.rules)) if (k.startsWith('legacy_')) delete cfg.rules[k];
  cfg.builtin = existing ? !!existing.builtin : false;
  const errors = validateConfig(cfg);
  if (errors.length) return { errors };
  if (existing) {
    // make sure the old version is in the table first (a built-in may only be in memory so far), then keep it as a revision
    await db().query('INSERT INTO characters (id, name, enabled, builtin, sort_order, config) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING',
      [id, existing.name, existing.enabled !== false, !!existing.builtin, existing.sort_order ?? 100, existing]);
    await db().query('INSERT INTO character_revisions (character_id, config, saved_by) VALUES ($1,$2,$3)', [id, existing, userId]);
  }
  await db().query(
    `INSERT INTO characters (id, name, enabled, builtin, sort_order, config) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (id) DO UPDATE SET name=$2, enabled=$3, sort_order=$5, config=$6, updated_at=NOW()`,
    [id, cfg.name, cfg.enabled !== false, cfg.builtin, cfg.sort_order ?? 100, cfg]);
  chars.set(id, cfg);
  return { errors: [] };
}

/**
 * The starting point for a character you add: a copy that cannot disturb anything until you switch it on.
 * No voice clip, switched off, not an announcer yet, and its own pool of submit lines.
 */
function asNewCopy(src, id, name) {
  const cfg = clone(src);
  Object.assign(cfg, { id: String(id || ''), name: String(name || `${src.name} copy`), builtin: false, enabled: false, key: String(id || ''),
    sort_order: Math.max(0, ...[...chars.values()].map(c => c.sort_order || 0)) + 1 });
  cfg.short_name = cfg.name.split(/\s+/)[0];
  cfg.voice = { ...cfg.voice, clone: cfg.id, file: null, transcript: null };
  for (const k of Object.keys(cfg.rules || {})) if (k.startsWith('legacy_')) delete cfg.rules[k];
  const f = cfg.functions || {};
  if (f.announcer) Object.assign(f.announcer, { default: false, assigns_ai_chores: false, reads_notes: false });
  if (f.submit_lines) f.submit_lines.hand_key = cfg.id;
  return cfg;
}

/** Delete a character you made. The ones that came with the app can only be switched off. */
async function remove(id) {
  const c = chars.get(id);
  if (!c) return { errors: ['Character not found'] };
  if (c.builtin) return { errors: ['The characters that came with the app cannot be deleted (switch them off instead)'] };
  await db().query('DELETE FROM characters WHERE id = $1', [id]);
  chars.delete(id);
  return { errors: [] };
}

async function revisions(id) {
  const { rows } = await db().query('SELECT id, saved_by, saved_at FROM character_revisions WHERE character_id=$1 ORDER BY saved_at DESC, id DESC LIMIT 50', [id]);
  return rows;
}
async function revert(id, revisionId, { userId = null } = {}) {
  const { rows } = await db().query('SELECT config FROM character_revisions WHERE id=$1 AND character_id=$2', [revisionId, id]);
  if (!rows[0]) return { errors: ['That saved version no longer exists'] };
  return save(id, rows[0].config, { userId });
}
async function resetBuiltin(id, { userId = null } = {}) {
  const s = seeds.get(id);
  if (!s) return { errors: ['Only the characters that came with the app can be reset'] };
  return save(id, clone(s), { userId });
}
async function saveGlobal(settings, { userId = null } = {}) { // eslint-disable-line no-unused-vars
  const merged = mergeGlobals(globalSeed, settings);
  const errors = validateGlobal(merged);
  if (errors.length) return { errors };
  await db().query(
    `INSERT INTO app_settings (key, value) VALUES ('character_global', $1)
     ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`, [JSON.stringify(settings)]);
  globals = merged;
  return { errors: [] };
}

loadSeeds();

module.exports = {
  FUNCTIONS, loadSeeds, load, list, get, withFunction, globalSettings, seedFor,
  validateConfig, validateGlobal, asNewCopy, save, remove, revisions, revert, resetBuiltin, saveGlobal,
};
