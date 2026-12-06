/**
 * submitPhrases.js — Grandpa Choragous submit phrase assignment
 *
 * Loads the curated list of approved pre-recorded phrases, picks one randomly
 * at chore creation time, and keeps a copy of the source MP3 in the audio
 * cache directory under the same text-based filename that tts.js uses, so
 * POST /api/tts serves it without re-generation.
 *
 * No hashing. One text → one file. Filename derived from the text itself.
 */

const fs     = require('fs');
const path   = require('path');
const config = require('../config');
const { textToFilename, audioPath, audioExists } = require('../routes/tts');

const PHRASES_FILE = path.join(__dirname, '../../submit-phrases/approved.json');
const SOURCE_DIR   = path.join(__dirname, '../../submit-phrases');
const AUDIO_DIR    = config.AUDIO_DIR || path.join(__dirname, '../../../uploads/audio');

let _phrases = null;

function loadApprovedPhrases() {
  if (_phrases) return _phrases;
  try {
    _phrases = JSON.parse(fs.readFileSync(PHRASES_FILE, 'utf8'));
  } catch (err) {
    console.error('[submitPhrases] Could not load approved.json:', err.message);
    _phrases = [];
  }
  return _phrases;
}

function pickSubmitPhrase() {
  const phrases = loadApprovedPhrases();
  if (!phrases.length) return null;
  const idx = Math.floor(Math.random() * phrases.length);
  return phrases[idx]; // { idx, text, source }
}

/**
 * Ensure the phrase's MP3 exists in the audio cache dir under its text-derived
 * filename. Cache hit → refresh mtime. Cache miss → copy source MP3 into place.
 * Fire-and-forget; errors are logged but never thrown.
 */
async function touchSubmitPhrase(phrase) {
  if (!phrase) return;
  try {
    const destPath   = audioPath(phrase.text);
    const sourcePath = path.join(SOURCE_DIR, phrase.source);

    if (audioExists(phrase.text)) {
      try { fs.utimesSync(destPath, new Date(), new Date()); } catch {}
      return;
    }

    if (!fs.existsSync(sourcePath)) {
      console.warn(`[submitPhrases] Source file missing: ${sourcePath}`);
      return;
    }
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
    fs.copyFileSync(sourcePath, destPath);
  } catch (err) {
    console.error('[submitPhrases] touchSubmitPhrase error:', err.message);
  }
}

module.exports = { loadApprovedPhrases, pickSubmitPhrase, touchSubmitPhrase, textToFilename };

// ── Response pools (comparison / pun) ────────────────────────────────────────
// Added 2026-08-15. See migrations/023_response_pools.sql for the why.
//
// Grandpa's review is S1 (generated, chore-specific) + S2 comparison + S3 pun.
// S2 and S3 come from these pools, so they are permanent pre-rendered assets
// instead of unique text generated per submission that could never cache.
//
// The VERDICT picks the bucket; a per-chore index picks the line inside it.
// Buckets are equal length so one index is valid for whichever bucket applies.

const POOLS_FILE = path.join(__dirname, '../../submit-phrases/pools.json');
let _pools = null;

function loadPools() {
  if (_pools) return _pools;
  try {
    _pools = JSON.parse(fs.readFileSync(POOLS_FILE, 'utf8'));
  } catch (err) {
    console.error('[phrasePools] could not load pools.json:', err.message);
    _pools = { bucket_size: 0, comparison: {}, pun: {} };
  }
  return _pools;
}

/** Map an AI verdict onto a pool bucket. Anything that is not a completion
 *  judgment (blurry photo, wrong room) must NOT be told they did nothing. */
function bucketForVerdict(verdict) {
  switch (verdict) {
    case 'done':     return 'done';
    case 'partial':  return 'partial';
    case 'not_done': return 'not_done';
    default:         return 'cant_tell'; // unsure | location_blocked | wrong_scene
  }
}

// Words a character must NEVER say (user rule 2026-11-07: Grandpa + "sweetpea" reads as a
// cereal killer, "murders grains"). Lines containing them are skipped, not deleted, so
// stored indices stay valid; the next clean line is used instead. Deterministic, so a
// replay of the same chore says the same thing.
const BANNED_SPEECH = /sweet\s*pea/i;

/** Text of a pooled line, or null when the pool is unavailable. */
function poolLine(pool, verdict, idx) {
  const p = loadPools();
  const bucket = p[pool]?.[bucketForVerdict(verdict)];
  if (!Array.isArray(bucket) || !bucket.length) return null;
  const n = bucket.length;
  const start = ((idx | 0) % n + n) % n;
  for (let k = 0; k < n; k++) {
    const line = bucket[(start + k) % n];
    if (!BANNED_SPEECH.test(line)) return line;
  }
  return null;
}

/** Remove banned words from generated text (e.g. the per-photo verdict sentence). */
function cleanSpeech(text) {
  return String(text || '').replace(/,?\s*sweet\s*pea\b[,.!?]?/gi, '').replace(/\s{2,}/g, ' ').trim();
}

function poolSize() {
  const p = loadPools();
  return p.bucket_size || 0;
}

/**
 * Pick an index for `pool` for this user, least-recently-used first, so a child
 * hears every line once before any repeats. Falls back to random if the usage
 * table is unavailable — a repeated pun is not worth failing a review over.
 */
async function pickPoolIdx(db, userId, pool) {
  const size = poolSize();
  if (!size) return 0;
  try {
    const { rows } = await db.query(
      `SELECT g.idx
         FROM generate_series(0, $1) AS g(idx)
         LEFT JOIN phrase_usage u
           ON u.user_id = $2 AND u.pool = $3 AND u.idx = g.idx
        ORDER BY u.last_used ASC NULLS FIRST, random()
        LIMIT 1`,
      [size - 1, userId, pool]
    );
    const idx = rows[0]?.idx ?? Math.floor(Math.random() * size);
    await db.query(
      `INSERT INTO phrase_usage (user_id, pool, idx) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, pool, idx)
       DO UPDATE SET last_used = NOW(), use_count = phrase_usage.use_count + 1`,
      [userId, pool, idx]
    );
    return idx;
  } catch (err) {
    console.error('[phrasePools] LRU pick failed, falling back to random:', err.message);
    return Math.floor(Math.random() * size);
  }
}

module.exports.loadPools       = loadPools;
module.exports.poolLine        = poolLine;
module.exports.poolSize        = poolSize;
module.exports.pickPoolIdx     = pickPoolIdx;
module.exports.bucketForVerdict = bucketForVerdict;
module.exports.cleanSpeech     = cleanSpeech;
