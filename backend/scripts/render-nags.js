#!/usr/bin/env node
/**
 * render-nags.js — render the 60 approved nag lines in each character's cloned voice
 * (OpenRouter, remote: does not pin the local CPU, so the 14:30-22:00 audio window
 * that guards Chatterbox renders does not apply). Idempotent: cached clips are skipped.
 *   node backend/scripts/render-nags.js [--limit N]
 */
const { loadClips } = require('../src/utils/nagClips');
const characters = require('../src/utils/characters');
const argv = process.argv.slice(2);
const limit = argv.includes('--limit') ? Number(argv[argv.indexOf('--limit') + 1]) : Infinity;

(async () => {
  const clips = loadClips();
  let done = 0, skipped = 0, failed = 0;
  for (const c of clips) {
    if (characters.lineExists(c.character, c.text)) { skipped++; continue; }
    if (done >= limit) break;
    try {
      const url = await characters.renderLine(c.character, c.text);
      done++; console.log(`ok   ${c.character.padEnd(17)} ${url}`);
    } catch (e) { failed++; console.error(`FAIL ${c.character} "${c.text.slice(0, 40)}": ${e.message}`); }
  }
  console.log(`rendered ${done}, already cached ${skipped}, failed ${failed}, total ${clips.length}`);
  process.exit(failed ? 1 : 0);
})();
