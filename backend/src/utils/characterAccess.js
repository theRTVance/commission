/**
 * Who hears whom: which characters each child gets. Table character_user_access has one row per (character, child)
 * that was ever changed; NO row means "on", so new children and new characters work straight away.
 *
 * The answers are kept in memory (load() at startup, updated by setAccess) so the many sync places that decide
 * "who speaks" can ask without a database call.
 *
 * Safety rule (enforced here, not only in the screen): every child keeps at least one Reviewer. The real verdict on a
 * photo must always be spoken by someone, so a child can never be left hearing only a closer or a co-star.
 */
const registry = require('./characterRegistry');
const db = () => require('../db');

let disabled = new Map();   // userId -> Set(characterId)

async function load() {
  const { rows } = await db().query('SELECT character_id, user_id FROM character_user_access WHERE enabled = FALSE');
  disabled = new Map();
  for (const r of rows) { if (!disabled.has(r.user_id)) disabled.set(r.user_id, new Set()); disabled.get(r.user_id).add(r.character_id); }
}

/** Set of character ids this child may hear, or null when nothing is restricted for them. */
function allowedFor(userId) {
  const off = disabled.get(Number(userId));
  if (!off || !off.size) return null;
  return new Set(registry.list({ all: true }).map(c => c.id).filter(id => !off.has(id)));
}
function isAllowed(characterId, userId) {
  const off = disabled.get(Number(userId));
  return !(off && off.has(characterId));
}

const reviewerIds = (extraOff = []) => registry.list({ all: true })
  .filter(c => c.enabled !== false && c.functions && c.functions.reviewer && !extraOff.includes(c.id)).map(c => c.id);

async function children() {
  const { rows } = await db().query("SELECT id, name, role FROM users WHERE role = 'child' AND is_active = TRUE ORDER BY id");
  return rows;
}

/** Sentences describing every child who would be left with no Reviewer if these characters were switched off install-wide. */
async function reviewerProblems({ globalOff = [] } = {}) {
  const out = [];
  const revs = reviewerIds(globalOff);
  for (const u of await children()) {
    const off = disabled.get(u.id) || new Set();
    if (!revs.some(id => !off.has(id))) out.push(`${u.name} would have no Reviewer left, so nobody could tell them the real verdict on a photo`);
  }
  return out;
}

/** Turn one character on/off for one child. Refuses a change that leaves the child without a Reviewer. */
async function setAccess(characterId, userId, enabled) {
  if (!registry.get(characterId)) return { ok: false, error: 'No such character' };
  const { rows } = await db().query('SELECT id, name, role FROM users WHERE id = $1', [userId]);
  if (!rows[0]) return { ok: false, error: 'No such user' };
  if (!enabled && rows[0].role === 'child') {
    const off = new Set(disabled.get(rows[0].id) || []); off.add(characterId);
    if (!reviewerIds().some(id => !off.has(id))) return { ok: false, error: `${rows[0].name} must keep at least one Reviewer, so the real verdict on a photo is always spoken` };
  }
  await db().query(
    `INSERT INTO character_user_access (character_id, user_id, enabled) VALUES ($1,$2,$3)
     ON CONFLICT (character_id, user_id) DO UPDATE SET enabled = $3`, [characterId, rows[0].id, !!enabled]);
  const set = disabled.get(rows[0].id) || new Set();
  if (enabled) set.delete(characterId); else set.add(characterId);
  if (set.size) disabled.set(rows[0].id, set); else disabled.delete(rows[0].id);
  return { ok: true };
}

/** Everything the "who hears whom" screen needs. */
async function grid() {
  const users = await children();
  const characters = registry.list({ all: true }).map(c => ({ id: c.id, name: c.name, image: c.image, blurb: c.blurb || '', enabled: c.enabled !== false, jobs: Object.keys(c.functions || {}).filter(k => c.functions[k]) }));
  const cells = {};
  for (const c of characters) { cells[c.id] = {}; for (const u of users) cells[c.id][u.id] = isAllowed(c.id, u.id); }
  return { characters, users, cells };
}

/**
 * Chore cards are drawn by the SQL's fixed rotation (who "assigned" it, who reads each note). If that character is switched off
 * for the child, show the default announcer instead, so the picture matches the voice. Old comments stay as they were.
 */
function applyToChores(rows) {
  const A = require('./choreAssigners');
  const dflt = A.defaultAnnouncer();
  if (!dflt) return;
  for (const c of rows) {
    const uid = c.assigned_user_id;
    if (!disabled.has(Number(uid))) continue;
    if (c.assigner_character && !isAllowed(c.assigner_character, uid)) {
      c.assigner_character = dflt.id; c.assigner_name = dflt.name; c.assigner_image = dflt.image;
    }
    for (const n of c.notes || []) {
      if (n.read_by && n.read_by.speaker && !isAllowed(n.read_by.speaker, uid)) n.read_by = { speaker: dflt.id, name: dflt.name, image: dflt.image };
    }
  }
}

module.exports = { load, allowedFor, isAllowed, setAccess, grid, reviewerProblems, applyToChores };
