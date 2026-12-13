/**
 * Which character reads a chore's announcement and which reads a note aloud, worked out from the characters that have
 * the "announcer" job switched on (utils/characterRegistry.js). Replaces the hardcoded Grandpa/Timber alternation:
 *   chore:  assigners[chore.id % n]                 (built-ins: even id -> Grandpa, odd -> Timber)
 *   note:   readers[(note.id + note.length) % n]    (built-ins: odd -> Timber, even -> Grandpa)
 * AI_REVIEW_CHARACTERS=off (the public build): always the default announcer (Grandpa).
 * The same rule exists twice: in JS (sync, for audio) and as SQL text (for the big chore SELECTs). The test checks they agree.
 */
const registry = require('./characterRegistry');

const off = () => process.env.AI_REVIEW_CHARACTERS === 'off';
const byOrder = (a, b) => ((a.functions.announcer.assign_order ?? 100) - (b.functions.announcer.assign_order ?? 100)) || a.id.localeCompare(b.id);

function defaultAnnouncer() {
  const all = registry.withFunction('announcer');
  return all.find(c => c.functions.announcer.default) || all.sort(byOrder)[0] || null;
}
/** Characters that alternate as the "voice" of AI-created chores, in rotation order. */
function assigners() {
  if (off()) return [defaultAnnouncer()].filter(Boolean);
  const l = registry.withFunction('announcer').filter(c => c.functions.announcer.assigns_ai_chores).sort(byOrder);
  return l.length ? l : [defaultAnnouncer()].filter(Boolean);
}
/** Characters that alternate as note readers. */
function readers() {
  if (off()) return [defaultAnnouncer()].filter(Boolean);
  const l = registry.withFunction('announcer').filter(c => c.functions.announcer.reads_notes).sort(byOrder);
  return l.length ? l : [defaultAnnouncer()].filter(Boolean);
}
function assignerFor(choreId) { const a = assigners(); return a[Number(choreId) % a.length] || null; }
function readerFor(noteId, noteLength) { const r = readers(); return r[(Number(noteId) + Number(noteLength)) % r.length] || null; }
/** How the character is described when something else (Catcha) talks about who gave a chore. */
function giverText(c) { return (c && c.functions.announcer && c.functions.announcer.giver_text) || 'a character'; }

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const pick = (expr, list, f) => (list.length === 1 ? f(list[0]) : `CASE (${expr}) % ${list.length} ${list.map((c, i) => `WHEN ${i} THEN ${f(c)}`).join(' ')} END`);
const sql = {
  /** SQL expressions for the assigner's name / id / image, given the SQL text of the chore id column. */
  assigner(idExpr) {
    const l = assigners();
    return { name: pick(idExpr, l, c => lit(c.name)), id: pick(idExpr, l, c => lit(c.id)), image: pick(idExpr, l, c => lit(c.image)) };
  },
  /** SQL expression (a jsonb object) for who reads a note, given the SQL text of the note id and note length. */
  reader(idExpr, lenExpr) {
    const l = readers();
    return pick(`${idExpr} + ${lenExpr}`, l, c => `jsonb_build_object('speaker',${lit(c.id)},'name',${lit(c.name)},'image',${lit(c.image)})`);
  },
};

module.exports = { defaultAnnouncer, assigners, readers, assignerFor, readerFor, giverText, sql };
