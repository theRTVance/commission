/**
 * TTS routes — /api/tts/*
 *
 * Optional feature. Only functional when config.TTS_AVAILABLE is true
 * (set TTS_ENABLED=true in backend/.env after installing Chatterbox).
 *
 * POST /api/tts        — generate or serve cached MP3 for given text
 * POST /api/tts/wake   — start chatterbox-server.py if not running (fire-and-forget)
 */

const express    = require('express');
const router     = express.Router();
const fs         = require('fs');
const path       = require('path');
const http       = require('http');
const { exec }   = require('child_process');
const config     = require('../config');
const { requireAuth } = require('../middleware/auth');
const { pronounce } = require('../utils/choreSpeech');   // the ONLY name-pronunciation map

const db       = require('../db');

const AUDIO_DIR = config.AUDIO_DIR || path.join(__dirname, '../../../uploads/audio');
fs.mkdirSync(AUDIO_DIR, { recursive: true });

// ── Active model cache (avoid DB hit on every generation) ────────────────────
let _cachedTtsModel = 'standard';
let _ttsModelCachedAt = 0;
const TTS_MODEL_CACHE_MS = 30_000;

async function getActiveTtsModel() {
  if (Date.now() - _ttsModelCachedAt < TTS_MODEL_CACHE_MS) return _cachedTtsModel;
  try {
    const { rows } = await db.query("SELECT value FROM app_settings WHERE key='tts_model'");
    _cachedTtsModel = (rows[0]?.value || 'standard');
    _ttsModelCachedAt = Date.now();
  } catch {}
  return _cachedTtsModel;
}

// ── Filename helpers ─────────────────────────────────────────────────────────
// NO HASHING. The filename is derived directly from the text so that any caller
// (frontend, backend route, preCacheTts, submit phrase) produces the same name
// for the same text. If the file exists we serve it; if not the client falls
// back to system TTS. This eliminates the whole class of hash-mismatch bugs.
//
// Rules:
//   - Lowercase
//   - Replace any char outside [a-z0-9._-] with underscore
//   - Collapse repeated underscores, trim leading/trailing
//   - Truncate to 225 chars (headroom under the 255 Linux NAME_MAX)
//     so the "chc-" prefix + ".mp3" suffix always fits
/** Short temp name in the same directory (rename stays atomic). The clip's own name can already be ~230 chars. */
function tmpNameFor(filePath) {
  return path.join(path.dirname(filePath), `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
}

function textToFilename(text) {
  const base = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 225);
  return base || '_';
}

function audioUrl(text) {
  return `/uploads/audio/chc-${textToFilename(text)}.mp3`;
}

function audioPath(text) {
  return path.join(AUDIO_DIR, `chc-${textToFilename(text)}.mp3`);
}

function audioExists(text) {
  return fs.existsSync(audioPath(text));
}

function audioUrlTurbo(text) {
  return `/uploads/audio/chc-turbo-${textToFilename(text)}.mp3`;
}

function audioPathTurbo(text) {
  return path.join(AUDIO_DIR, `chc-turbo-${textToFilename(text)}.mp3`);
}

function turboAudioExists(text) {
  return fs.existsSync(audioPathTurbo(text));
}

// ── Chatterbox concurrency queue ─────────────────────────────────────────────
// Flask runs threaded=False — one generation at a time. Concurrent HTTP calls
// from preCacheTts all queue at TCP level and each waits, causing 120s timeout.
// Fix: Node-side queue so only ONE callChatterbox runs at a time; others wait.
let _chatterboxBusy = false;
let _chatterboxStartTime = null;
let _chatterboxCurrentText = '';
let _chatterboxStarting = false; // true while systemctl start has been issued but /health not yet 200
const _chatterboxQueue = [];
// Single pending safety-retry timer. Before 2026-08-23 the 20s retry below was
// scheduled unconditionally on EVERY _drainChatterbox pass, so each pass spawned
// another timer that spawned two more — the auto-wake log hit 132 lines/minute
// and burned 1h39m of CPU with no chatterbox service installed. One timer max.
let _chatterboxRetryTimer = null;

/** Reject and clear everything queued — used when the server can't be woken.
 *  The old code logged "dropping queue" but never actually emptied the array,
 *  so the queue stayed full forever and kept re-arming the retry loop. */
function _flushChatterboxQueue(reason) {
  if (_chatterboxRetryTimer) { clearTimeout(_chatterboxRetryTimer); _chatterboxRetryTimer = null; }
  const dropped = _chatterboxQueue.length;
  while (_chatterboxQueue.length) {
    const { reject } = _chatterboxQueue.shift();
    try { reject(new Error(reason)); } catch {}
  }
  if (dropped) console.warn(`[tts] flushed ${dropped} queued item(s): ${reason}`);
  return dropped;
}

/**
 * Check systemd state for any chatterbox service — does NOT hit Flask HTTP.
 * Use this instead of health checks when Chatterbox may be mid-generation
 * (Flask is threaded=False; /health blocks for the full 45-90s generation window).
 */
function _chatterboxSystemdActiveForSvc(svcName) {
  return new Promise(resolve => {
    exec(`systemctl is-active --quiet ${svcName}`, { timeout: 3000 },
      err => resolve(!err)
    );
  });
}

function _chatterboxSystemdActive() {
  return _chatterboxSystemdActiveForSvc('choreboard-chatterbox');
}

function _drainChatterbox() {
  if (_chatterboxBusy || _chatterboxQueue.length === 0) return;

  // Read active model to determine which server + service to target.
  // If the model changes mid-queue that's fine — each item drains against
  // whatever model is active at drain time.
  getActiveTtsModel().then(model => {
    const serverUrl = model === 'turbo' ? config.CHATTERBOX_TURBO_SERVER_URL : config.CHATTERBOX_SERVER_URL;
    const svcName   = model === 'turbo' ? 'choreboard-chatterbox-turbo' : 'choreboard-chatterbox';
    const port      = model === 'turbo' ? 5051 : 5050;

    // Auto-wake: use systemd state (not HTTP health) so we don't false-negative
    // while Flask is blocking on a 45-90s generation (threaded=False blocks /health too).
    _chatterboxSystemdActiveForSvc(svcName).then(active => {
      if (!active) {
        if (!_chatterboxStarting) {
          _chatterboxStarting = true;
          console.log(`[tts] auto-wake: Chatterbox (${model}) not running, starting via systemctl`);
          exec(`sudo -n systemctl start ${svcName}`, { timeout: 10_000 }, err => {
            if (err) {
              _chatterboxStarting = false;
              console.warn('[tts] auto-wake sudo -n failed:', err.message.split('\n')[0]);
            }
          });
          // Poll HTTP health until Flask is actually ready to accept requests
          _pollChatterboxUntilReadyOnPort(port, 5 * 60_000, 5_000).then(ok => {
            _chatterboxStarting = false;
            if (ok) {
              console.log(`[tts] auto-wake: Chatterbox (${model}) ready, draining queue`);
              _drainChatterbox();
            } else {
              console.error(`[tts] auto-wake: Chatterbox (${model}) never became healthy — dropping queue`);
              _flushChatterboxQueue(`Chatterbox (${model}) never became healthy`);
            }
          });
        }
        // Already starting — poll above drains when ready. Safety retry in 20s,
        // but only ONE timer may be pending at a time (see _chatterboxRetryTimer).
        if (!_chatterboxRetryTimer) {
          _chatterboxRetryTimer = setTimeout(() => {
            _chatterboxRetryTimer = null;
            _drainChatterbox();
          }, 20_000);
        }
        return;
      }

      // systemd active only means the process forked — Flask may still be mid
      // model-load (15-120s) and not bound to the port yet. The 20s safety-retry
      // below can race ahead of that: `systemctl is-active` flips true almost
      // immediately, but a request fired here would hit ECONNREFUSED. If a wake
      // sequence is in flight, defer to its own _pollChatterboxUntilReadyOnPort
      // callback (which calls _drainChatterbox itself once actually healthy)
      // instead of racing it.
      if (_chatterboxStarting) {
        setTimeout(_drainChatterbox, 5_000);
        return;
      }

      // If Flask is mid-generation the HTTP call will queue at TCP level and
      // wait (600s timeout on _callChatterboxDirect).
      // Guard: queue may have been drained by a concurrent call during the async awaits above.
      if (_chatterboxQueue.length === 0) return;
      _chatterboxBusy = true;
      const { text, resolve, reject } = _chatterboxQueue.shift();
      _chatterboxStartTime = Date.now();
      _chatterboxCurrentText = text.slice(0, 60);
      _callChatterboxDirect(text, serverUrl)
        .then(
          buf => { _deleteQueueRow(text); resolve(buf); },
          err => { _markQueueRowFailed(text, err.message); reject(err); }
        )
        .finally(() => {
          _chatterboxBusy = false;
          _chatterboxStartTime = null;
          _chatterboxCurrentText = '';
          _drainChatterbox();
        });
    });
  });
}

const MAX_QUEUE_SIZE = 1000;
// Attempts before a queue row is dropped instead of retried forever (audit F-15).
const MAX_QUEUE_ATTEMPTS = 5;

// Persist a queued text to tts_queue so it survives backend restarts.
// UNIQUE (text, model) means duplicate enqueues are no-ops — fine, the
// in-memory queue dedupes too via _inflight in generateVariant.
async function _persistQueueRow(text, model = 'standard') {
  try {
    await db.query(
      `INSERT INTO tts_queue (text, model) VALUES ($1, $2)
         ON CONFLICT (text, model) DO UPDATE SET updated_at = NOW()`,
      [text, model]
    );
  } catch (e) { console.error('[tts] persist enqueue failed:', e.message); }
}

async function _deleteQueueRow(text, model = 'standard') {
  try {
    await db.query(`DELETE FROM tts_queue WHERE text = $1 AND model = $2`, [text, model]);
  } catch (e) { console.error('[tts] delete row failed:', e.message); }
}

/**
 * Record a failed generation. Once a row has burned through MAX_QUEUE_ATTEMPTS it is
 * DELETED rather than left to sit forever.
 *
 * Until 2026-08-15 this only ever incremented `attempts`, and nothing anywhere removed
 * an exhausted row — so a failure was immortal. It reloaded and re-failed on every
 * single backend restart. Production had 60 such rows, all at attempts=3, all
 * ECONNRESET, dating back to 2026-08-02, blocking TTS entirely. (audit F-15.)
 *
 * Dropping the row is safe: audio is regenerated on demand the next time the text is
 * requested, so the worst case is one slow play, not lost data.
 */
async function _markQueueRowFailed(text, errMsg, model = 'standard') {
  try {
    const { rows } = await db.query(
      `UPDATE tts_queue SET attempts = attempts + 1, last_error = $1, updated_at = NOW()
         WHERE text = $2 AND model = $3
       RETURNING attempts`,
      [String(errMsg).slice(0, 500), text, model]
    );
    const attempts = rows[0]?.attempts ?? 0;
    if (attempts >= MAX_QUEUE_ATTEMPTS) {
      await db.query(`DELETE FROM tts_queue WHERE text = $1 AND model = $2`, [text, model]);
      console.warn(`[tts] giving up after ${attempts} attempts, dropped from queue: ${String(text).slice(0, 60)}`);
    }
  } catch (e) { console.error('[tts] mark failed errored:', e.message); }
}

async function callChatterbox(text) {
  await _persistQueueRow(text);
  return new Promise((resolve, reject) => {
    if (_chatterboxQueue.length >= MAX_QUEUE_SIZE) {
      return reject(new Error('TTS queue full'));
    }
    _chatterboxQueue.push({ text, resolve, reject });
    _drainChatterbox();
  });
}

// Reload pending rows on startup so backend restarts don't lose work.
/**
 * Readiness gate for the startup queue resume.
 *
 * Distinguishes the two ways /health can fail, which mean opposite things:
 *   - ECONNREFUSED  -> nothing is listening. Chatterbox is down or still loading
 *                      its ~3GB model (~70s). NOT ready.
 *   - socket timeout -> the port is listening but Flask is blocked generating.
 *                      Chatterbox runs threaded=False, so /health waits behind the
 *                      current clip. That is a BUSY server, which is ready enough:
 *                      our request will simply queue on the same lock.
 *
 * The plain health check treats both as false, so during a back-to-back batch run it
 * would report "never became ready" for as long as generation continued. (audit F-15.)
 */
function _chatterboxReadyOrBusy(port, timeoutMs = 3000) {
  return new Promise(resolve => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: '/health', timeout: timeoutMs },
      res => { res.resume(); resolve(res.statusCode === 200); }
    );
    let connected = false;
    req.on('socket', sock => sock.on('connect', () => { connected = true; }));
    // Timed out AFTER connecting => listening but busy => ready enough.
    req.on('timeout', () => { req.destroy(); resolve(connected); });
    req.on('error',   () => resolve(false));   // ECONNREFUSED etc => not ready
    req.end();
  });
}

async function _pollChatterboxReadyOrBusy(port, maxMs, intervalMs = 5000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (await _chatterboxReadyOrBusy(port)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise(r => setTimeout(r, Math.min(intervalMs, remaining)));
  }
  return false;
}

async function _resumePersistedQueue() {
  if (!config.TTS_AVAILABLE) return;
  // With OpenRouter active, firing the whole queue at once (below) swamps it with ~100 simultaneous
  // requests that all time out. scripts/drain-tts-queue.js renders the queue one row at a time instead.
  if (orGrandpaReady()) return;
  try {
    // Do NOT filter by model here.
    //
    // Rows are always persisted with the DEFAULT model 'standard' (callChatterbox
    // calls _persistQueueRow(text) with no model argument), while the ACTIVE model
    // may be turbo. So the column records intent that never matches reality.
    //
    // It does not matter: generateVariant() writes chc-<slug>.mp3 regardless of
    // which server produced the audio, so a row is satisfied by either backend.
    // Filtering on the column just hides work — pinning it to 'standard' dispatched
    // at the turbo port (the original F-15 bug), and pinning it to the active model
    // matched zero rows and silently resumed nothing (caught in verification).
    const model = await getActiveTtsModel();

    const { rows } = await db.query(
      `SELECT text FROM tts_queue
        WHERE attempts < $1
        ORDER BY created_at ASC`,
      [MAX_QUEUE_ATTEMPTS]
    );
    if (rows.length === 0) return;

    // Do NOT drain on boot. Chatterbox takes ~70s to load its model, and the
    // backend used to fire the whole queue at it within seconds of starting —
    // every item failed ECONNREFUSED and burned an attempt for nothing. Wait for
    // the server to actually answer /health first. (audit F-15.)
    const port = model === 'turbo' ? 5051 : 5050;
    console.log(`[tts] ${rows.length} persisted queue item(s) pending — waiting for Chatterbox (${model}) before resuming`);
    const ready = await _pollChatterboxReadyOrBusy(port, 10 * 60_000, 5_000);
    if (!ready) {
      console.warn(`[tts] Chatterbox (${model}) never became ready — leaving ${rows.length} item(s) queued for a later run`);
      return;
    }
    console.log(`[tts] resuming ${rows.length} persisted queue item(s) from previous run`);
    for (const r of rows) {
      // generateVariant is idempotent — if the file now exists it returns the
      // url and removes the row via callChatterbox->finally chain. Otherwise
      // it queues a fresh generation. Fire-and-forget; errors logged inside.
      generateVariant(r.text).catch(e =>
        console.error('[tts] resumed generation failed:', r.text.slice(0, 60), e.message)
      );
    }
  } catch (e) { console.error('[tts] resume queue failed:', e.message); }
}

// Defer to next tick so the module export is ready before any work fires.
setImmediate(_resumePersistedQueue);

/** Preprocess text before sending to Chatterbox — substitutes symbols Chatterbox can't pronounce. */
function _prepareForChatterbox(text) {
  // pronounce() = shared map (Alex->Aria, Sam->Kennedy). Applied to the SPOKEN input only, never to the
  // cache key, so free-text clips (notes, verdicts, comments) get corrected without re-keying.
  return pronounce(String(text || ''))
    .replace(/₢(\d+)\.00/g,    '$1 daddy dollars')
    .replace(/₢(\d+\.\d+)/g,   '$1 daddy dollars')
    .replace(/₢(\d+)/g,        '$1 daddy dollars');
}

/** Raw HTTP call — called through the queue (standard) or directly (turbo audition). */
function _callChatterboxDirect(text, serverUrl = null) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ text: _prepareForChatterbox(text) });
    const url  = new URL(`${serverUrl || config.CHATTERBOX_SERVER_URL}/generate`);
    const req  = http.request({
      hostname: url.hostname,
      port:     url.port,
      path:     url.pathname,
      method:   'POST',
      headers:  { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      timeout:  600_000, // 10 min — queued requests can wait a long time on CPU
    }, res => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Chatterbox HTTP ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => resolve(Buffer.concat(chunks)));
    });
    req.on('error',   reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Chatterbox timeout')); });
    req.write(body);
    req.end();
  });
}

// In-flight dedupe — concurrent requests for the same text share one generation.
// Without this, tapping 🔊 twice on an uncached comment queues TWO 60s Chatterbox
// runs for identical output (fixed 2026-04-08: repeated comment taps by one child).
const _inflight = new Map();

/**
 * Generate and cache TTS audio for the given text. Resolves with audio URL or
 * null on failure. Safe to call fire-and-forget. File is written atomically
 * (tmp → rename) so readers never see a half-flushed mp3.
 */
/** True when chore audio should come from OpenRouter (Grandpa's cloned voice). TTS_PROVIDER=local forces Chatterbox. */
function orGrandpaReady() {
  return orConfigured() && orCloneAvailable('grandpa') && (process.env.TTS_PROVIDER || '').toLowerCase() !== 'local';
}

function generateVariant(text) {
  const filePath = audioPath(text);
  const url      = audioUrl(text);
  const key      = filePath;

  const existing = _inflight.get(key);
  if (existing) return existing;

  const p = (async () => {
    if (fs.existsSync(filePath)) return url;

    // OpenRouter first (same filename, so every existing consumer keeps working);
    // any failure falls back to the local Chatterbox below.
    if (orGrandpaReady()) {
      try {
        const { mp3: orMp3, input, model: usedModel } = await orSynthesize(text, { ...OR_DEFAULTS_V(), clone: 'grandpa' });
        const tmp = tmpNameFor(filePath);
        fs.writeFileSync(tmp, orMp3);
        fs.renameSync(tmp, filePath);
        orRecordUsage(usedModel || OR_DEFAULT_MODEL, input.length);
        return url;
      } catch (e) {
        // With Chatterbox disabled (TTS_ENABLED=false) there is nothing to fall back to: fail cleanly.
        if (!config.TTS_AVAILABLE) throw e;
        console.error('[tts] OpenRouter failed, falling back to Chatterbox:', e.message);
      }
    }

    const mp3 = await callChatterbox(text);
    const tmp = tmpNameFor(filePath);
    fs.writeFileSync(tmp, mp3);
    fs.renameSync(tmp, filePath);
    return url;
  })().finally(() => _inflight.delete(key));

  _inflight.set(key, p);
  return p;
}

// In-flight dedupe for turbo — same pattern as _inflight above.
const _inflightTurbo = new Map();

/**
 * Generate and cache turbo TTS for a text string.
 * Direct call (bypasses queue) — used by the admin audition page only.
 * Turbo server must already be running; no auto-wake attempted here.
 */
function generateTurboVariant(text) {
  const filePath = audioPathTurbo(text);
  const url      = audioUrlTurbo(text);
  const key      = filePath;

  const existing = _inflightTurbo.get(key);
  if (existing) return existing;

  const p = (async () => {
    if (fs.existsSync(filePath)) return url;
    const mp3 = await _callChatterboxDirect(text, config.CHATTERBOX_TURBO_SERVER_URL);
    const tmp = tmpNameFor(filePath);
    fs.writeFileSync(tmp, mp3);
    fs.renameSync(tmp, filePath);
    return url;
  })().finally(() => _inflightTurbo.delete(key));

  _inflightTurbo.set(key, p);
  return p;
}

/**
 * Pre-cache TTS for a text string. Called fire-and-forget from chore creation
 * and aiReview. One text = one file; no variants, no hashing.
 * The opts object is accepted for backwards compat but ignored.
 */
async function preCacheTts(text /*, opts */) {
  if (!config.TTS_AVAILABLE && !orGrandpaReady()) return null;
  if (audioExists(text)) {
    // Touch mtime so LRU cleanup doesn't sweep it
    try { fs.utimesSync(audioPath(text), new Date(), new Date()); } catch {}
    return audioUrl(text);
  }
  return generateVariant(text).catch(err => {
    console.error('[tts preCacheTts]', text.slice(0, 60), err.message);
    return null;
  });
}

// ── Nightly cleanup (filesystem mtime-based, no DB) ──────────────────────────
// Delete chc-*.mp3 files not touched in AUDIO_TTL_INFREQUENT_DAYS. Frequent
// files get refreshed mtime on every play so they naturally survive.

/**
 * Reap cached audio.
 *
 * The intended rule (restated by the owner 2026-08-15) is: **a chore's audio lives
 * until that chore is completed, plus a grace period.** Until then this reaped ANY
 * chc-*.mp3 older than AUDIO_TTL_INFREQUENT_DAYS by mtime, with no idea what a chore
 * was — so audio for a live, not-yet-completed chore was deleted on a timer and
 * regenerated at 45-90s a pop. That is why the cache never appeared to work: it
 * could never finish filling. (audit F-03.)
 *
 * Two classes of audio, deliberately treated differently:
 *   1. POOL AUDIO (submit phrases, comparisons, puns) — shared across every chore,
 *      re-seeded from backend/submit-phrases/. NEVER reaped on a timer: it is a
 *      permanent asset, and re-rendering 800 clips costs hours of GPU/CPU time.
 *   2. PER-CHORE AUDIO — reaped only once the owning chore is finished (paid or
 *      deleted) AND the grace period has elapsed.
 *
 * Anything not attributable to a live chore falls back to a generous mtime sweep so
 * genuinely orphaned files still go away.
 */
// ── Pool audio (permanent assets) ────────────────────────────────────────────
// Submit phrases, comparisons and puns are shared by every chore and re-seeded from
// backend/submit-phrases/. They must never be reaped on a timer — re-rendering the
// pools costs hours. Cached for 5 minutes so the daily sweep does not re-read JSON
// for every file it inspects.
let _poolSlugs = null, _poolSlugsAt = 0;
function getPoolSlugs() {
  if (_poolSlugs && Date.now() - _poolSlugsAt < 300_000) return _poolSlugs;
  const slugs = new Set();
  const dir = path.join(__dirname, '../../submit-phrases');
  for (const file of ['approved.json', 'pools.json', 'pools-candidate.json']) {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { continue; }
    const visit = (node) => {
      if (typeof node === 'string') { const k = textToFilename(node); if (k) slugs.add(k); return; }
      if (Array.isArray(node)) return node.forEach(visit);
      if (node && typeof node === 'object') {
        if (typeof node.text === 'string') { const k = textToFilename(node.text); if (k) slugs.add(k); }
        return Object.entries(node).forEach(([key, v]) => { if (key !== 'source') visit(v); });
      }
    };
    visit(raw);
  }
  _poolSlugs = slugs; _poolSlugsAt = Date.now();
  return slugs;
}

async function cleanupExpiredAudio() {
  const graceDays = config.AUDIO_GRACE_DAYS_AFTER_COMPLETE ?? 7;
  const orphanTtl = config.AUDIO_TTL_ORPHAN_DAYS ?? 90;
  let files;
  try { files = fs.readdirSync(AUDIO_DIR); } catch { return; }

  // Filenames still in use by a chore that is NOT finished — these are protected.
  const live = new Set();
  // Filenames belonging to a chore finished longer ago than its grace period.
  const reapable = new Set();
  // Exact clip filenames recorded in a chore's notes (reviews, Catcha comments,
  // persona clips): their text does not contain the task name, so slug-matching
  // misses them. Live-chore references protect; expired-chore references reap.
  const liveFiles = new Set(), reapFiles = new Set();
  try {
    // Grace: AI-created one-off chores 14 days (they never repeat); everything else
    // 7. Repeating chores (prefab) never expire — their template stays live.
    const aiGrace = config.AUDIO_GRACE_DAYS_AI_CHORE ?? 14;
    const { rows } = await db.query(`
      SELECT c.id, c.task_name,
             (c.status IN ('paid','deleted')
              AND COALESCE(c.repeat_type,'none') = 'none'
              AND COALESCE(c.paid_at, c.updated_at) <
                  NOW() - ((CASE WHEN c.ai_assisted THEN $2::int ELSE $1::int END) || ' days')::interval) AS expired
        FROM chores c`, [graceDays, aiGrace]);
    const expiredById = new Map();
    for (const r of rows) {
      expiredById.set(r.id, !!r.expired);
      // Audio filenames derive from spoken text, which embeds the task name; match
      // on the task-name slug so every clip for that chore is covered.
      const slug = textToFilename(r.task_name);
      if (!slug) continue;
      (r.expired ? reapable : live).add(slug);
    }
    const notes = await db.query(`SELECT chore_id, note_text FROM chore_notes WHERE note_text LIKE '%chc-%'`);
    for (const n of notes.rows) {
      const bucket = expiredById.get(n.chore_id) ? reapFiles : liveFiles;
      for (const m of String(n.note_text).matchAll(/chc-[A-Za-z0-9_.-]+?\.mp3/g)) bucket.add(m[0]);
    }
  } catch (e) {
    // If the chore lookup fails, reap nothing. Deleting audio we cannot attribute
    // is strictly worse than keeping it: worst case is disk, best case is a kid
    // hearing a robot voice on a chore that was working yesterday.
    console.error('[tts] cleanup skipped — chore lookup failed:', e.message);
    return;
  }

  // Nag clips (60 approved lines, nag-lines.json) are a permanent pool. Their OR filenames
  // carry a variant prefix, so the slug match in getPoolSlugs() misses them: protect by exact name.
  try { for (const f of require('../utils/nagClips').allNagClipFiles()) liveFiles.add(f); } catch {}
  try { for (const f of require('../utils/catchaSubmit').allFiles()) liveFiles.add(f); } catch {}

  const poolSlugs = getPoolSlugs();
  const cutoffOrphan = Date.now() - orphanTtl * 86400_000;
  let cleaned = 0, keptPool = 0, keptLive = 0;

  for (const f of files) {
    if (!f.startsWith('chc-') || !f.endsWith('.mp3')) continue;
    const fp = path.join(AUDIO_DIR, f);
    const body = f.replace(/^chc-(turbo-)?/, '').replace(/\.mp3$/, '');

    if (poolSlugs.has(body)) { keptPool++; continue; }                 // permanent asset
    if (liveFiles.has(f)) { keptLive++; continue; }                     // referenced by an open chore
    if ([...live].some(sl => body.includes(sl))) { keptLive++; continue; } // chore still open

    const isReapable = reapFiles.has(f) || [...reapable].some(sl => body.includes(sl));
    try {
      const st = fs.statSync(fp);
      if (isReapable || st.mtimeMs < cutoffOrphan) { fs.unlinkSync(fp); cleaned++; }
    } catch {}
  }
  // Size cap: if the folder is still over budget, drop the oldest unprotected clips
  // first. Pool clips and clips of open chores are never touched.
  const capBytes = (config.AUDIO_MAX_MB ?? 2048) * 1024 * 1024;
  try {
    const entries = [];
    let total = 0;
    for (const f of fs.readdirSync(AUDIO_DIR)) {
      if (!f.endsWith('.mp3')) continue;
      let st; try { st = fs.statSync(path.join(AUDIO_DIR, f)); } catch { continue; }
      total += st.size;
      const body = f.replace(/^chc-(or-[0-9a-f]+-|turbo-)?/, '').replace(/\.mp3$/, '');
      const protectedFile = !f.startsWith('chc-') || poolSlugs.has(body) || liveFiles.has(f)
        || [...live].some(sl => f.includes(sl));
      if (!protectedFile) entries.push({ f, size: st.size, t: st.mtimeMs });
    }
    if (total > capBytes) {
      entries.sort((a, b) => a.t - b.t);
      let trimmed = 0;
      for (const e of entries) {
        if (total <= capBytes) break;
        try { fs.unlinkSync(path.join(AUDIO_DIR, e.f)); total -= e.size; trimmed++; } catch {}
      }
      console.log(`[tts] cleanup: size cap trimmed ${trimmed} oldest clips`);
    }
  } catch (e) { console.error('[tts] size cap check failed:', e.message); }
  if (cleaned || keptPool || keptLive) {
    console.log(`[tts] cleanup: removed ${cleaned}, kept ${keptPool} pool + ${keptLive} live-chore files`);
  }
}

// Run cleanup once per day
setInterval(cleanupExpiredAudio, 24 * 60 * 60 * 1000);

// ── Routes ────────────────────────────────────────────────────────────────────

/** GET /api/tts/status — queue depth + current generation progress */
router.get('/status', requireAuth, (req, res) => {
  if (!config.TTS_AVAILABLE) return res.json({ available: false });
  const elapsedMs   = _chatterboxStartTime ? Date.now() - _chatterboxStartTime : 0;
  // Estimate ~90s per track on CPU; cap display at 95% until actually done
  const pct = _chatterboxBusy ? Math.min(95, Math.round((elapsedMs / 90_000) * 100)) : 0;
  res.json({
    available:    true,
    starting:     _chatterboxStarting,
    busy:         _chatterboxBusy,
    queue_depth:  _chatterboxQueue.length,
    current_text: _chatterboxCurrentText,
    elapsed_ms:   elapsedMs,
    pct,
  });
});

/** POST /api/tts — generate or serve cached MP3 (filename derived from text) */
router.post('/', requireAuth, async (req, res) => {
  const text = (req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });

  // Optional character voice (comments read aloud by Timber or Grandpa). OpenRouter is
  // fast enough to answer in-request; any failure falls through to the normal path below.
  const speaker = req.body?.speaker;
  if (speaker === 'timber_lakes' || speaker === 'grandpa_choreous') {
    try {
      const characters = require('../utils/characters');
      if (characters.canSpeak(speaker)) {
        const url = await characters.renderLine(speaker, text);
        return res.json({ url, speaker, cached: false });
      }
    } catch (e) { console.error('[tts] character voice failed, using default:', e.message); }
  }

  // Cache hit: file exists on disk → serve immediately, no Chatterbox needed.
  // This runs BEFORE the TTS_AVAILABLE gate so cached audio always plays even
  // when Chatterbox is down or TTS is disabled.
  if (audioExists(text)) {
    try { fs.utimesSync(audioPath(text), new Date(), new Date()); } catch {}
    return res.json({ url: audioUrl(text), cached: true });
  }

  // OpenRouter answers in a few seconds, so wait for it and hand back the URL now.
  if (orGrandpaReady()) {
    try { return res.json({ url: await generateVariant(text), cached: false }); }
    catch (e) { console.error('[tts] OpenRouter generate failed:', e.message); }
  }

  if (!config.TTS_AVAILABLE) return res.json({ error: 'tts_unavailable' });

  // Cache miss — queue background generation; respond immediately.
  // Never block the HTTP response waiting for 45-90s Chatterbox generation:
  // the client would time out anyway, and the kid hears nothing. Next request
  // for this text will be a cache hit. Frontend falls back to system TTS.
  generateVariant(text).catch(e =>
    console.error('[tts] bg gen failed:', e.message)
  );
  return res.json({ error: 'tts_unavailable' });
});

// [Lavinia_claude BEGIN]

/**
 * Poll a Chatterbox /health endpoint on a specific port once.
 * Resolves true if HTTP 200, false otherwise (error or non-200).
 */
function _chatterboxHealthCheckOnPort(port, timeoutMs = 3000) {
  return new Promise(resolve => {
    const r = http.request(
      { hostname: '127.0.0.1', port, path: '/health', timeout: timeoutMs },
      res => { res.resume(); resolve(res.statusCode === 200); }
    );
    r.on('error',   () => resolve(false));
    r.on('timeout', () => { r.destroy(); resolve(false); });
    r.end();
  });
}

// Backwards-compat wrappers
function _chatterboxHealthCheck(timeoutMs = 3000) {
  return _chatterboxHealthCheckOnPort(5050, timeoutMs);
}
function _chatterboxTurboHealthCheck(timeoutMs = 3000) {
  return _chatterboxHealthCheckOnPort(5051, timeoutMs);
}

/**
 * Poll a Chatterbox server on a specific port until healthy or timeout.
 * @param {number} port
 * @param {number} maxMs      - total budget in ms
 * @param {number} intervalMs - sleep between polls in ms
 * @returns {Promise<boolean>} resolves true when healthy, false on timeout
 */
async function _pollChatterboxUntilReadyOnPort(port, maxMs, intervalMs = 5000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const ok = await _chatterboxHealthCheckOnPort(port, 3000);
    if (ok) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise(r => setTimeout(r, Math.min(intervalMs, remaining)));
  }
  return false;
}

// Backwards-compat wrapper
function _pollChatterboxUntilReady(maxMs, intervalMs = 5000) {
  return _pollChatterboxUntilReadyOnPort(5050, maxMs, intervalMs);
}

/** POST /api/tts/wake — start Chatterbox server if not running, wait up to 80s for ready.
 *  Optional body: { model: 'standard' | 'turbo' } — defaults to 'standard'. */
router.post('/wake', requireAuth, async (req, res) => {
  if (!config.TTS_AVAILABLE) return res.json({ ok: false, reason: 'tts_disabled' });

  // HAS_CHATTERBOX guard — set HAS_CHATTERBOX=false in .env if the service is not installed
  if (!config.HAS_CHATTERBOX) {
    return res.json({ ready: false, reason: 'chatterbox_not_installed' });
  }

  const model   = req.body?.model === 'turbo' ? 'turbo' : 'standard';
  const svcName = model === 'turbo' ? 'choreboard-chatterbox-turbo' : 'choreboard-chatterbox';
  const port    = model === 'turbo' ? 5051 : 5050;

  // If already healthy, return immediately
  const alreadyHealthy = await _chatterboxHealthCheckOnPort(port, 1000);
  if (alreadyHealthy) return res.json({ ready: true, status: 'already_running', model });

  // Start via systemd with sudo -n (requires sudoers rule — see install/choreboard-chatterbox.service).
  // ⚠️ NEVER fall back to spawning python3 directly: child processes share the backend's
  // systemd cgroup, so if the 3GB Chatterbox model OOMs the system, systemd kills the
  // backend too. Incident: 2026-04-09 15:31 — backend OOM-killed by Chatterbox child.
  _chatterboxStarting = true;
  await new Promise(resolve => {
    exec(`sudo -n systemctl start ${svcName}`, { timeout: 10_000 }, err => {
      if (!err) {
        console.log(`[tts/wake] systemctl start ${svcName} issued`);
      } else {
        // sudoers rule missing — chatterbox cannot be started safely
        _chatterboxStarting = false;
        console.warn(`[tts/wake] sudo -n failed for ${svcName} (sudoers rule not installed?):`, err.message.split('\n')[0]);
      }
      resolve();
    });
  });

  // Phase 1: poll up to 80 seconds (16 × 5s), then respond to client
  const PHASE1_MS = 80_000;
  const POLL_MS   =  5_000;

  const readyInTime = await _pollChatterboxUntilReadyOnPort(port, PHASE1_MS, POLL_MS);

  if (readyInTime) {
    _chatterboxStarting = false;
    return res.json({ ready: true, status: 'started', model });
  }

  // Respond to client — model still loading
  res.json({ ready: false, error: 'timeout', model });

  // Phase 2 (background): keep polling for up to 5 more minutes.
  // Handles slow hardware / nice-19 priority queue situations.
  // Client has already received its response — we just log the outcome.
  const PHASE2_MS = 5 * 60_000;
  _pollChatterboxUntilReadyOnPort(port, PHASE2_MS, POLL_MS).then(ok => {
    _chatterboxStarting = false;
    if (ok) {
      console.log(`[tts/wake] ${svcName} became ready during background wait (>80s spin-up).`);
    } else {
      console.error(`[CHATTERBOX SPINUP FAILURE] ${svcName} did not become healthy within 5 minutes after systemctl start.`);
    }
  }).catch(err => {
    _chatterboxStarting = false;
    console.error('[CHATTERBOX SPINUP FAILURE] Background poll threw:', err.message);
  });
});

// [Lavinia_claude END]

/** GET /api/tts/submit-phrase-status?text= — check if a pre-recorded submit phrase is ready */
router.get('/submit-phrase-status', requireAuth, (req, res) => {
  const text = (req.query.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });
  const ready = audioExists(text);
  res.json({ ready, url: ready ? audioUrl(text) : null });
});

// ── OpenRouter TTS (audition, 2026-11-07) ───────────────────────────────────
// Text in -> MP3 out via OpenRouter's OpenAI-compatible speech endpoint. Used by the
// admin audition screen to compare voices/cost against Chatterbox. Key comes from
// OPENROUTER_API_KEY in backend/.env (never tracked, never sent to the client).
// Cache name includes a short hash of model+voice+instructions, so variants coexist
// and never collide with the Chatterbox 'chc-<slug>' files.
const crypto = require('crypto');
// VOICE_MODE: 'openrouter' (default) | 'openai_compat' (self-hosted OpenAI-style speech server at
// TTS_BASE_URL, optional TTS_API_KEY, optional TTS_MODEL/TTS_VOICE) | 'off' (no generated audio).
const VOICE_MODE = () => (process.env.VOICE_MODE || 'openrouter').toLowerCase();
const OR_BASE = () => VOICE_MODE() === 'openai_compat'
  ? (process.env.TTS_BASE_URL || '').replace(/\/+$/, '')
  : 'https://openrouter.ai/api/v1';
const OR_DEFAULT_MODEL = process.env.OPENROUTER_TTS_MODEL || 'fish-audio/s2.1-pro-free:free';
const OR_DEFAULT_VOICE = process.env.OPENROUTER_TTS_VOICE || ''   // optional; some models (drama-3) take none;

function OR_DEFAULTS_V() {
  return VOICE_MODE() === 'openai_compat'
    ? { model: process.env.TTS_MODEL || 'tts-1', voice: process.env.TTS_VOICE || '' }
    : { model: OR_DEFAULT_MODEL, voice: '' };
}
function orConfigured() {
  const m = VOICE_MODE();
  if (m === 'off') return false;
  return m === 'openai_compat' ? !!process.env.TTS_BASE_URL : !!process.env.OPENROUTER_API_KEY;
}

function orVariantKey({ model, voice, instructions, clone, speed, prefix }) {
  // Grandpa (default) keeps the original key so already-cached clips stay valid.
  const extra = clone && clone !== 'grandpa' ? `|${clone}|${speed || ''}|${prefix || ''}` : '';
  return crypto.createHash('sha1')
    .update(`${model}|${voice}|${instructions || ''}|clone${extra}`).digest('hex').slice(0, 8);
}
function audioPathOr(text, v)   { return path.join(AUDIO_DIR, `chc-or-${orVariantKey(v)}-${textToFilename(text)}.mp3`); }
function audioUrlOr(text, v)    { return `/uploads/audio/chc-or-${orVariantKey(v)}-${textToFilename(text)}.mp3`; }
function orAudioExists(text, v) { return fs.existsSync(audioPathOr(text, v)); }

// Running totals so cost per prompt can be read off after a test.
// app_settings key 'or_tts_usage' = { "<model>": { calls, chars } }
async function orRecordUsage(model, chars) {
  try {
    const { rows } = await db.query(`SELECT value FROM app_settings WHERE key='or_tts_usage'`);
    const u = rows[0] ? (typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value) : {};
    u[model] = { calls: (u[model]?.calls || 0) + 1, chars: (u[model]?.chars || 0) + chars };
    await db.query(
      `INSERT INTO app_settings (key, value) VALUES ('or_tts_usage', $1)
       ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
      [JSON.stringify(u)]);
  } catch (e) { console.error('[or-tts] usage record failed:', e.message); }
}
async function orGetUsage() {
  const { rows } = await db.query(`SELECT value FROM app_settings WHERE key='or_tts_usage'`);
  if (!rows[0]) return {};
  return typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
}


// Voice-cloning references per character, from backend/voice-clones/ (gitignored).
// Source clip -> small mono MP3 cached in .cache/, transcript sits beside the source.
const CLONE_SOURCES = {
  grandpa: { src: 'grandpa_choreous.wav', txt: 'grandpa_choreous.txt' },
  timber:  { src: 'timber_lakes.wav',     txt: 'timber_lakes.txt' },
  catcha:  { src: 'catcha_dog.mp3',       txt: 'catcha_dog.txt' },
  agnes:   { src: 'agnes_chonk.wav',      txt: 'agnes_chonk.txt' },   // 2026-11-22: ElevenLabs-made reference (user-tweaked)
};
const _cloneRefs = {};
/** Which files make up a voice: from the character that uses it (Character Studio), else the old table. */
function cloneDef(name) {
  if (process.env.CHARACTER_REGISTRY !== 'legacy') {
    const c = require('../utils/characterRegistry').list({ all: true }).find(x => x.voice && x.voice.clone === name);
    if (c && c.voice.file) return { src: c.voice.file, txt: c.voice.transcript || null };
  }
  return CLONE_SOURCES[name];
}
/** Forget the converted reference for a voice (call after its clip is replaced). */
function clearCloneCache(name) {
  delete _cloneRefs[name];
  try { fs.unlinkSync(path.join(__dirname, '../../voice-clones', '.cache', `${name}_ref.mp3`)); } catch {}
}
function cloneRefsFor(name = 'grandpa') {
  if (_cloneRefs[name]) return _cloneRefs[name];
  const def = cloneDef(name);
  if (!def) throw new Error(`Unknown voice clone "${name}"`);
  const dir = path.join(__dirname, '../../voice-clones');
  const src = path.join(dir, def.src);
  if (!fs.existsSync(src)) throw new Error(`Voice reference missing: voice-clones/${def.src}`);
  const mp3 = path.join(dir, '.cache', `${name}_ref.mp3`);
  if (!fs.existsSync(mp3)) {
    fs.mkdirSync(path.dirname(mp3), { recursive: true });
    require('child_process').execFileSync('ffmpeg',
      ['-y', '-loglevel', 'error', '-i', src, '-ac', '1', '-ar', '24000', '-b:a', '96k', mp3]);
  }
  const refs = [{ type: 'input_audio', input_audio: { data: 'data:audio/mpeg;base64,' + fs.readFileSync(mp3).toString('base64') } }];
  const txt = def.txt ? path.join(dir, def.txt) : null;
  if (txt && fs.existsSync(txt)) refs.push({ type: 'text', text: fs.readFileSync(txt, 'utf8').trim() });
  return (_cloneRefs[name] = refs);
}
function orCloneAvailable(name) {
  const def = cloneDef(name);
  return !!def && fs.existsSync(path.join(__dirname, '../../voice-clones', def.src));
}

/** One OpenRouter speech request -> { mp3: Buffer, input }. Retries 429 (free-model rate limit). */
async function orSynthesize(text, v) {
  const input = _prepareForChatterbox(text);
  const body = { model: v.model, input: (v.prefix || '') + input, response_format: 'mp3' };
  if (!v.voice) body.input_references = cloneRefsFor(v.clone || 'grandpa'); // clone the character's recording
  if (v.voice) body.voice = v.voice;
  if (v.instructions) body.instructions = v.instructions;
  if (v.speed) body.speed = v.speed;
  let r;
  for (let attempt = 0; attempt < 5; attempt++) {   // free models rate-limit (429): wait and retry
    r = await fetch(`${OR_BASE()}/audio/speech`, {
      method: 'POST',
      headers: {
        ...((VOICE_MODE() === 'openai_compat' ? process.env.TTS_API_KEY : process.env.OPENROUTER_API_KEY)
          ? { 'Authorization': `Bearer ${VOICE_MODE() === 'openai_compat' ? process.env.TTS_API_KEY : process.env.OPENROUTER_API_KEY}` } : {}),
        'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.min(300_000, 60_000 + input.length * 100)),
    });
    if (r.status !== 429) break;
    // Throttled on the free model: pay for the same model instead of waiting (about $15 per million characters).
    if (VOICE_MODE() === 'openrouter' && String(body.model).endsWith(':free')) {
      body.model = String(body.model).replace(/-free:free$/, '').replace(/:free$/, '');
      console.warn(`[or-tts] free model throttled, using paid ${body.model}`);
      continue;
    }
    await new Promise(res => setTimeout(res, 8000 * (attempt + 1)));
  }
  if (!r.ok) {
    const msg = (await r.text().catch(() => '')).slice(0, 300);
    throw new Error(`OpenRouter HTTP ${r.status}: ${msg}`);
  }
  const mp3 = Buffer.from(await r.arrayBuffer());
  return { mp3, input, model: body.model };
}

const _inflightOr = new Map();
/** Generate + cache one clip via OpenRouter. v = { model, voice, instructions }. */
function generateOpenRouterVariant(text, v) {
  const filePath = audioPathOr(text, v);
  const url      = audioUrlOr(text, v);
  const existing = _inflightOr.get(filePath);
  if (existing) return existing;

  const p = (async () => {
    if (fs.existsSync(filePath)) return { url, cached: true };
    if (!orConfigured()) throw new Error(VOICE_MODE() === 'off' ? 'Voice is turned off (VOICE_MODE=off)' : VOICE_MODE() === 'openai_compat' ? 'TTS_BASE_URL is not set in backend/.env' : 'OPENROUTER_API_KEY is not set in backend/.env');
    const { mp3, input, model: usedModel } = await orSynthesize(text, v);
    const tmp = tmpNameFor(filePath);
    fs.writeFileSync(tmp, mp3);
    fs.renameSync(tmp, filePath);
    await orRecordUsage(usedModel || v.model, input.length);
    return { url, cached: false, chars: input.length };
  })().finally(() => _inflightOr.delete(filePath));

  _inflightOr.set(filePath, p);
  return p;
}

let _orModelsCache = { at: 0, rows: [] };
/** Speech models + per-char pricing from OpenRouter's public models API (cached 1h). */
async function orListSpeechModels() {
  if (Date.now() - _orModelsCache.at < 3_600_000 && _orModelsCache.rows.length) return _orModelsCache.rows;
  const r = await fetch(`${OR_BASE()}/models?output_modalities=speech`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`OpenRouter models HTTP ${r.status}`);
  const j = await r.json();
  const rows = (j.data || []).map(m => ({ id: m.id, name: m.name, pricing: m.pricing || null }));
  _orModelsCache = { at: Date.now(), rows };
  return rows;
}

module.exports = router;
module.exports.preCacheTts       = preCacheTts;
module.exports.audioExists       = audioExists;
module.exports.audioUrl          = audioUrl;
module.exports.audioPath         = audioPath;
module.exports.textToFilename    = textToFilename;
module.exports.audioUrlTurbo     = audioUrlTurbo;
module.exports.audioPathTurbo    = audioPathTurbo;
module.exports.turboAudioExists  = turboAudioExists;
module.exports.generateTurboVariant = generateTurboVariant;
module.exports.getActiveTtsModel    = getActiveTtsModel;
module.exports._chatterboxTurboHealthCheck = _chatterboxTurboHealthCheck;
module.exports.orConfigured = orConfigured;
module.exports.orGrandpaReady = orGrandpaReady;
module.exports.ttsAvailable = () => config.TTS_AVAILABLE || orGrandpaReady();
module.exports.orCloneAvailable = orCloneAvailable;
module.exports.clearCloneCache = clearCloneCache;
module.exports.orAudioExists = orAudioExists;
module.exports.audioUrlOr = audioUrlOr;
module.exports.generateOpenRouterVariant = generateOpenRouterVariant;
module.exports.orListSpeechModels = orListSpeechModels;
module.exports.orGetUsage = orGetUsage;
module.exports.OR_DEFAULTS = { model: OR_DEFAULT_MODEL, voice: OR_DEFAULT_VOICE };
