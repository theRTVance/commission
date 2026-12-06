/**
 * Nag audio rotation (A12). 60 approved one-liners (20 each for Grandpa, Timber, Catcha)
 * in submit-phrases/nag-lines.json, pre-rendered in each character's cloned voice
 * (scripts/render-nags.js). Each nag push draws the next clip from a shuffled deck, so
 * the line AND the character change every notification, never the same clip twice in a
 * row. Only CACHED clips are drawn: a nag never waits for, or triggers, a render.
 *
 * Clip identity = characters.lineUrl(character, text) — the same cache key the renderer
 * writes, so there is no second definition of the filename.
 */
const fs = require('fs');
const path = require('path');
const characters = require('./characters');

const FILE = path.join(__dirname, '../../submit-phrases/nag-lines.json');

function loadClips() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')).lines || {}; } catch { return []; }
  const out = [];
  for (const [character, texts] of Object.entries(raw)) {
    if (!characters.CHARACTER_LIST[character]) continue;
    for (const text of texts) out.push({ character, text });
  }
  return out;
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

let deck = [];
let last = null;

/** Next cached clip URL for a nag, or null if none are rendered yet. */
function nextNagAudioUrl() {
  const cached = (c) => characters.lineExists(c.character, c.text);
  for (let pass = 0; pass < 2; pass++) {
    while (deck.length) {
      const c = deck.pop();
      const url = characters.lineUrl(c.character, c.text);
      if (url === last || !cached(c)) continue;
      last = url;
      try { const f = path.join(require('../config').AUDIO_DIR, path.basename(url)); fs.utimesSync(f, new Date(), new Date()); } catch {}
      return url;
    }
    deck = shuffle(loadClips());       // refill once; if still nothing cached, give up
  }
  return null;
}

/** Every clip's URL, for the cleanup job to protect. */
function allNagClipFiles() {
  return loadClips().map(c => path.basename(characters.lineUrl(c.character, c.text)));
}

module.exports = { loadClips, nextNagAudioUrl, allNagClipFiles };
