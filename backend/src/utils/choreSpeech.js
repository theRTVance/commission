// choreSpeech.js — canonical Grandpa TTS script builders.
//
// Extracted from routes/chores.js on 2026-08-23 so offline renderers
// (scripts/render-chores.js) can build the EXACT same text the app speaks
// without booting the app (requiring chores.js registers 4 crons and never
// exits). Duplicating these builders instead of sharing them is how this
// codebase got eight disagreeing family-derivations before migration 022 —
// there must stay exactly ONE definition of the spoken script.
//
// The filename the audio is cached under is derived from this text via
// textToFilename() in routes/tts.js, so ANY edit here silently invalidates
// every cached chore clip. Change with that in mind.

function formatDueSpeech(dueDate, repeatType, windowStart, windowEnd) {
  const d = new Date(dueDate);
  const day = d.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/Denver' });
  const base = repeatType === 'weekly' ? `every ${day}` : day;
  const fmtTime = t => {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    const ampm = h >= 12 ? 'pm' : 'am';
    const hr = h > 12 ? h - 12 : h === 0 ? 12 : h;
    return m ? `${hr}:${String(m).padStart(2,'0')} ${ampm}` : `${hr} ${ampm}`;
  };
  if (windowEnd && windowStart) return `${base} between ${fmtTime(windowStart)} and ${fmtTime(windowEnd)}`;
  if (windowStart) return `${base} by ${fmtTime(windowStart)}`;
  return base;
}

// Pronunciation respellings for names the TTS says wrong. Rules: Alex = "Aria" (2026-11-07);
// Sam = "Kennedy" (2026-11-21 — supersedes the old "said right as written" note).
// "Chore" needs NO rule: plain "Chore" is said correctly by the OpenRouter voice (auditioned 2026-11-21).
// Applied to the FINAL spoken text only, so stored names are untouched. ⚠️ The audio cache filename
// derives from this text, so editing this map re-keys (invalidates) every cached clip containing those names.
// This is the ONLY pronunciation map: tts.js orSynthesize() also runs it (via _prepareForChatterbox) so
// free-text speech (notes, AI verdicts, comments) is corrected without changing its cache key.
const PRONUNCIATIONS = [
  // 2026-11-21: EVERY OpenRouter voice (Grandpa, Timber, Catcha) says "chore" as "core". User auditioned
  // respellings in Timber's voice: "chor's" / "chaw's" / "chawr's" sounded right, "chore's" said "core".
  // 2026-11-22: "chor" still said "core" (esp. line-opening, Grandpa); user picked "Tch-or" from the audition. Keeps leading capital and the plural/possessive tail (chores, chore's).
  [/\bchore(?=(?:s|'s|’s)?\b)/gi, m => (m[0] === 'C' ? 'Tch-or' : 'tch-or')],
];
function pronounce(text) {
  return PRONUNCIATIONS.reduce((t, [re, say]) => t.replace(re, say), text);
}

// Main chore script — stable across note edits. Notes/AI commentary go into a
// SEPARATE MP3 (buildNotesTtsScript) so adding a note doesn't invalidate the
// main cached file. Frontend plays main → notes in series via speakPlaylist.
function buildChoreTtsScript({ taskName, assignedName, dueDate, repeatType, windowStart, windowEnd, isPaid, paymentAmount, prerequisiteNames }) {
  return pronounce([
    `Chore ${taskName} for ${assignedName}`,
    dueDate ? `For ${formatDueSpeech(dueDate, repeatType, windowStart, windowEnd)}` : null,
    isPaid ? `Pays $${Number(paymentAmount).toFixed(2)}` : 'Unpaid',
    prerequisiteNames?.length
      ? `Chore payout requires the completion of: ${prerequisiteNames.join(', ')}`
      : null,
  ].filter(Boolean).join('. '));
}

// Notes addendum script — played AFTER the main chore audio. Returns null when
// there's nothing to say, so callers can skip pre-caching / playlist entry.
function buildNotesTtsScript({ userNotes, aiNotes }) {
  const safe = (v) => (typeof v === 'string' && v.trim()) ? v.trim() : null;
  const parts = [safe(userNotes), safe(aiNotes)].filter(Boolean);
  return parts.length ? pronounce(parts.join('. ')) : null;
}

module.exports = { pronounce, formatDueSpeech, buildChoreTtsScript, buildNotesTtsScript };
