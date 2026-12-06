/**
 * A rejection note that has a recorded Agnes clip is read by Agnes instead of the usual
 * Timber/Grandpa pick (user, 2026-12-05). No clip: the note is left alone.
 */
const characters = require('./characters');

function applyNoteVoice(chores, exists = (t) => characters.lineExists('agnes_chonk', t)) {
  const a = characters.CHARACTER_LIST.agnes_chonk;
  for (const c of chores) {
    for (const n of c.notes || []) {
      if (n.note_type !== 'rejection' || !exists(n.note_text)) continue;
      n.read_by = { speaker: a.id, name: a.name, image: a.image };
      n.audio_url = characters.lineUrl(a.id, n.note_text);
    }
  }
}

module.exports = { applyNoteVoice };
