#!/usr/bin/env node
// [Hyrum_claude BEGIN 2026-04-09T15:00]
/**
 * ingest-submit-phrases.js — one-time (idempotent) seed of audio cache
 *
 * Copies all approved Grandpa Choragous submit phrase MP3s from
 * backend/submit-phrases/ into the audio cache directory and upserts
 * their records into the audio_cache table.
 *
 * Safe to re-run at any time (upsert, not insert-only).
 * Re-run whenever approved.json is updated with new approved phrases.
 *
 * Usage:
 *   node scripts/ingest-submit-phrases.js
 */

const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const db     = require('../src/db');
const config = require('../src/config');

const PHRASES_FILE = path.join(__dirname, '../submit-phrases/approved.json');
const SOURCE_DIR   = path.join(__dirname, '../submit-phrases');
const AUDIO_DIR    = config.AUDIO_DIR;

function cacheHash(text) {
  return crypto.createHash('sha256').update(`choreous|${text.trim()}`).digest('hex');
}

async function main() {
  let phrases;
  try {
    phrases = JSON.parse(fs.readFileSync(PHRASES_FILE, 'utf8'));
  } catch (err) {
    console.error('ERROR: Could not read approved.json:', err.message);
    process.exit(1);
  }

  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  console.log(`Ingesting ${phrases.length} phrases into audio cache...`);
  console.log(`Source:    ${SOURCE_DIR}`);
  console.log(`Dest:      ${AUDIO_DIR}\n`);

  let copied = 0, touched = 0, skipped = 0;

  for (const phrase of phrases) {
    const hash       = cacheHash(phrase.text);
    const audioPath  = path.join(AUDIO_DIR, `chc-${hash}-v0.mp3`);
    const sourcePath = path.join(SOURCE_DIR, phrase.source);

    if (!fs.existsSync(sourcePath)) {
      console.warn(`  SKIP #${phrase.idx + 1} — source not found: ${phrase.source}`);
      skipped++;
      continue;
    }

    // Check if already in DB
    const { rows } = await db.query(
      'SELECT 1 FROM audio_cache WHERE text_hash=$1 AND variant=0',
      [hash]
    );

    if (rows.length) {
      // Already cached — just touch it
      await db.query(
        'UPDATE audio_cache SET last_touched=NOW() WHERE text_hash=$1 AND variant=0',
        [hash]
      );
      touched++;
      console.log(`  TOUCH #${phrase.idx + 1}: ${phrase.source}`);
    } else {
      // Copy file + insert row
      fs.copyFileSync(sourcePath, audioPath);
      await db.query(
        `INSERT INTO audio_cache (text_hash, variant, audio_path, last_touched, touch_count)
         VALUES ($1, 0, $2, NOW(), 0)
         ON CONFLICT (text_hash, variant) DO UPDATE
           SET last_touched = NOW()`,
        [hash, audioPath]
      );
      copied++;
      console.log(`  COPY  #${phrase.idx + 1}: ${phrase.source} → chc-${hash.slice(0,12)}...-v0.mp3`);
    }
  }

  console.log(`\nDone. Copied: ${copied}  Touched: ${touched}  Skipped: ${skipped}`);
  await db.pool.end();
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
// [Hyrum_claude END 2026-04-09T15:00]
