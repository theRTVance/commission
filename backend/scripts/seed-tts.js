#!/usr/bin/env node
/**
 * seed-tts.js — Pre-cache TTS audio for all active chores.
 *
 * Usage:
 *   node scripts/seed-tts.js             # task names only
 *   node scripts/seed-tts.js --notes     # task names + notes text
 *
 * Generates audio sequentially (one at a time) to avoid hammering Chatterbox.
 * Repeating chores get 10 variants, one-off chores get 1.
 *
 * Re-running is safe — preCacheTts skips already-cached texts.
 */

const db = require('../src/db');
const config = require('../src/config');
const { preCacheTts } = require('../src/routes/tts');

const withNotes = process.argv.includes('--notes');

async function main() {
  if (!config.TTS_AVAILABLE) {
    console.error('TTS_AVAILABLE is false — set TTS_ENABLED=true in backend/.env and restart.');
    process.exit(1);
  }

  // Fetch all active chores with their task notes
  const { rows: chores } = await db.query(`
    SELECT c.id, c.task_name, c.repeat_type,
           COALESCE(
             (SELECT STRING_AGG(cn.note_text, '. ')
              FROM chore_notes cn
              WHERE cn.chore_id=c.id AND cn.note_type='task' AND cn.note_text IS NOT NULL AND cn.note_text != ''),
             NULL
           ) as notes
    FROM chores c
    WHERE c.status IN ('assigned','submitted','rejected','scheduled')
    ORDER BY c.id
  `);

  console.log(`Seeding TTS for ${chores.length} active chores (Chatterbox @ ${config.CHATTERBOX_SERVER_URL})...`);
  if (withNotes) console.log('  --notes: will also cache note text');

  // Deduplicate by text so identical task names (e.g. many "School") only generate once
  const seen = new Set();
  let queued = 0, skipped = 0;

  for (const chore of chores) {
    // Combined text: task_name + ". " + notes (same key the 🔊 button uses)
    const combined = (withNotes && chore.notes)
      ? `${chore.task_name.trim()}. ${chore.notes.trim()}`
      : chore.task_name.trim();
    const texts = [combined];

    for (const text of texts) {
      const key = text.trim().toLowerCase();
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);

      // Seeding pass: always 1 variant (variant 0 only).
      // Extra variants for repeating chores accumulate naturally from player taps.
      const variants = 1;
      process.stdout.write(`  [${chore.id}] "${text.slice(0, 50)}" ... `);
      try {
        const url = await preCacheTts(text, { variants });
        console.log(url ? '✓' : '(already cached)');
        queued++;
      } catch (e) {
        console.log(`✗ ${e.message}`);
      }
    }
  }

  console.log(`\nDone. ${queued} texts queued/generated, ${skipped} duplicates skipped.`);
  console.log('Background variants (2-10) continue generating after this script exits.');

  await db.pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
