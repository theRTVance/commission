/**
 * Character Studio API — /api/characters/*   (Settings -> Characters)
 *
 *   GET  /                 list (parents + admin; no prompts)
 *   GET  /access           the who-hears-whom grid (parents + admin)
 *   PUT  /access           { character_id, user_id, enabled }                       admin
 *   GET  /global, PUT /global   install-wide settings (names, swaps, word lists)    admin
 *   GET  /:id              the full character (prompts and all)                     admin
 *   POST /                 create: { config } or { duplicate_of, id, name }          admin
 *   PUT  /:id              save the whole character                                 admin
 *   DELETE /:id            delete a character you made                              admin
 *   POST /:id/voice        multipart: clip (audio file) + transcript (text)         admin
 *   POST /:id/image        multipart: image                                         admin
 *   GET  /:id/revisions, POST /:id/revert {revision_id}, POST /:id/reset            admin
 *   POST /:id/test, GET /test/:jobId   the 10-sample proof run                      admin
 */
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const multer = require('multer');
const sharp = require('sharp');
const { execFileSync } = require('child_process');
const { requireAuth, requireParent, requireAdmin } = require('../middleware/auth');
const registry = require('../utils/characterRegistry');
const access = require('../utils/characterAccess');
const imageUpload = require('../middleware/upload');

const router = express.Router();
const VOICE_DIR = path.join(__dirname, '../../voice-clones');
const IMAGE_DIR = path.join(__dirname, '../../uploads/characters');
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const clone = (o) => JSON.parse(JSON.stringify(o));
const fail = (res, status, errors) => res.status(status).json({ error: [].concat(errors).join('; '), errors: [].concat(errors) });

/** What a parent may see: enough to draw the list, never the prompts. */
function summary(c) {
  return {
    id: c.id, name: c.name, image: c.image, blurb: c.blurb || '', enabled: c.enabled !== false, builtin: !!c.builtin,
    sort_order: c.sort_order, jobs: Object.keys(c.functions || {}).filter(k => c.functions[k]),
    voice_ready: !!(c.voice && c.voice.file && fs.existsSync(path.join(VOICE_DIR, c.voice.file))),
  };
}

/** Switching a character off (or removing its Reviewer job) must not leave any child without a Reviewer. */
async function reviewerBlock(id, next) {
  const was = registry.get(id);
  const wasReviewer = !!(was && was.enabled !== false && was.functions && was.functions.reviewer);
  const nowReviewer = !!(next && next.enabled !== false && next.functions && next.functions.reviewer);
  if (!wasReviewer || nowReviewer) return [];
  return access.reviewerProblems({ globalOff: [id] });
}

// ── read ──
router.get('/', requireAuth, requireParent, (_req, res) => {
  res.json(registry.list({ all: true }).map(summary));
});
router.get('/access', requireAuth, requireParent, async (_req, res) => {
  try { res.json(await access.grid()); } catch (e) { fail(res, 500, e.message); }
});
router.put('/access', requireAuth, requireAdmin, async (req, res) => {
  const { character_id, user_id, enabled } = req.body || {};
  if (!character_id || !user_id || typeof enabled !== 'boolean') return fail(res, 400, 'character_id, user_id and enabled (true/false) are required');
  try {
    const r = await access.setAccess(String(character_id), Number(user_id), enabled);
    if (!r.ok) return fail(res, 409, r.error);
    res.json(await access.grid());
  } catch (e) { fail(res, 500, e.message); }
});

// ── install-wide settings ──
const GLOBAL_KEYS = ['spoken_swaps', 'blocked_names', 'closer_name_rule', 'submit_frame', 'review_frame'];
router.get('/global', requireAuth, requireAdmin, (_req, res) => res.json(registry.globalSettings()));
router.put('/global', requireAuth, requireAdmin, async (req, res) => {
  const body = req.body || {};
  try {
    const { rows } = await require('../db').query("SELECT value FROM app_settings WHERE key='character_global'");
    const stored = (rows[0] && rows[0].value) || {};
    const next = { ...stored };
    for (const k of GLOBAL_KEYS) if (k in body) next[k] = body[k];
    if (body.kid_safety) next.kid_safety = { ...(stored.kid_safety || {}), ...Object.fromEntries(['strip_words', 'reject_words'].filter(k => k in body.kid_safety).map(k => [k, body.kid_safety[k]])) };
    const r = await registry.saveGlobal(next, { userId: req.user.id });
    if (r.errors.length) return fail(res, 400, r.errors);
    res.json(registry.globalSettings());
  } catch (e) { fail(res, 500, e.message); }
});

// ── the proof run (Task 9 fills these in) ──
router.post('/:id/test', requireAuth, requireAdmin, (req, res) => require('../utils/characterTestRun').start(req, res));
router.get('/test/:jobId', requireAuth, requireAdmin, (req, res) => require('../utils/characterTestRun').status(req, res));

// ── one character ──
router.get('/:id', requireAuth, requireAdmin, (req, res) => {
  const c = registry.get(req.params.id);
  if (!c) return fail(res, 404, 'Character not found');
  const out = clone(c);
  if (out.rules) for (const k of Object.keys(out.rules)) if (k.startsWith('legacy_')) delete out.rules[k];   // old-style patterns are not editable
  res.json({ character: out, seed_available: !!registry.seedFor(c.id) });
});

router.post('/', requireAuth, requireAdmin, async (req, res) => {
  const b = req.body || {};
  try {
    let cfg;
    if (b.duplicate_of) {
      const src = registry.get(b.duplicate_of);
      if (!src) return fail(res, 404, 'The character to copy was not found');
      cfg = registry.asNewCopy(src, b.id, b.name);
    } else cfg = b.config;
    if (!cfg || !cfg.id) return fail(res, 400, 'An id and settings are required');
    const r = await registry.save(String(cfg.id), cfg, { userId: req.user.id, create: true });
    if (r.errors.length) return fail(res, 400, r.errors);
    res.status(201).json({ character: registry.get(cfg.id) });
  } catch (e) { fail(res, 500, e.message); }
});

router.put('/:id', requireAuth, requireAdmin, async (req, res) => {
  const cfg = req.body;
  if (!cfg || typeof cfg !== 'object' || !Object.keys(cfg).length) return fail(res, 400, 'Settings are required');
  try {
    if (!registry.get(req.params.id)) return fail(res, 404, 'Character not found');
    const blocked = await reviewerBlock(req.params.id, cfg);
    if (blocked.length) return fail(res, 409, blocked);
    const r = await registry.save(req.params.id, cfg, { userId: req.user.id });
    if (r.errors.length) return fail(res, 400, r.errors);
    res.json({ character: registry.get(req.params.id) });
  } catch (e) { fail(res, 500, e.message); }
});

router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const c = registry.get(req.params.id);
    if (!c) return fail(res, 404, 'Character not found');
    const blocked = await reviewerBlock(c.id, { ...c, enabled: false });
    if (blocked.length) return fail(res, 409, blocked);
    const r = await registry.remove(c.id);
    if (r.errors.length) return fail(res, 400, r.errors);
    res.json({ ok: true });
  } catch (e) { fail(res, 500, e.message); }
});

router.get('/:id/revisions', requireAuth, requireAdmin, async (req, res) => {
  try { res.json(await registry.revisions(req.params.id)); } catch (e) { fail(res, 500, e.message); }
});
router.post('/:id/revert', requireAuth, requireAdmin, async (req, res) => {
  const rid = Number((req.body || {}).revision_id);
  if (!registry.get(req.params.id) || !rid) return fail(res, 400, 'A character and revision_id are required');
  try {
    const r = await registry.revert(req.params.id, rid, { userId: req.user.id });
    if (r.errors.length) return fail(res, 400, r.errors);
    res.json({ character: registry.get(req.params.id) });
  } catch (e) { fail(res, 500, e.message); }
});
router.post('/:id/reset', requireAuth, requireAdmin, async (req, res) => {
  try {
    const r = await registry.resetBuiltin(req.params.id, { userId: req.user.id });
    if (r.errors.length) return fail(res, 400, r.errors);
    res.json({ character: registry.get(req.params.id) });
  } catch (e) { fail(res, 500, e.message); }
});

// ── voice clip ──
const ffprobeSeconds = (file) => {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8', timeout: 20000 });
  const n = parseFloat(out);
  if (!Number.isFinite(n)) throw new Error('not audio');
  return n;
};
router.post('/:id/voice', requireAuth, requireAdmin, audioUpload.single('clip'), async (req, res) => {
  const c = registry.get(req.params.id);
  if (!c) return fail(res, 404, 'Character not found');
  const transcript = String((req.body || {}).transcript || '').trim();
  if (!req.file) return fail(res, 400, 'Choose an audio clip to upload');
  if (transcript.length < 5 || transcript.length > 1500) return fail(res, 400, 'Type exactly what is said in the clip (5 to 1500 characters): the voice copy needs it');
  const cloneKey = c.voice.clone;
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(cloneKey)) return fail(res, 400, 'This character has an unusable voice name');
  const tmp = path.join(os.tmpdir(), `clip-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(tmp, req.file.buffer);
    let secs;
    try { secs = ffprobeSeconds(tmp); } catch { return fail(res, 400, 'That file is not an audio clip I can read (try wav, mp3 or m4a)'); }
    if (secs < 3 || secs > 30) return fail(res, 400, `The clip is ${secs.toFixed(1)} seconds long; it must be between 3 and 30 seconds of one person speaking clearly`);
    fs.mkdirSync(VOICE_DIR, { recursive: true });
    const wav = path.join(VOICE_DIR, `${cloneKey}.wav`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-ac', '1', '-ar', '24000', wav], { timeout: 60000 });
    fs.writeFileSync(path.join(VOICE_DIR, `${cloneKey}.txt`), transcript + '\n');
    require('./tts').clearCloneCache(cloneKey);
    const next = clone(c);
    next.voice.file = `${cloneKey}.wav`; next.voice.transcript = `${cloneKey}.txt`;
    const r = await registry.save(c.id, next, { userId: req.user.id });
    if (r.errors.length) return fail(res, 400, r.errors);
    res.json({ ok: true, seconds: Number(secs.toFixed(1)), character: summary(registry.get(c.id)) });
  } catch (e) { fail(res, 500, e.message); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
});

// ── picture ──
router.post('/:id/image', requireAuth, requireAdmin, imageUpload.single('image'), async (req, res) => {
  const c = registry.get(req.params.id);
  if (!c) return fail(res, 404, 'Character not found');
  if (!req.file) return fail(res, 400, 'Choose a picture to upload');
  if (req.file.size > 5 * 1024 * 1024) return fail(res, 400, 'The picture is over 5 MB');
  try {
    fs.mkdirSync(IMAGE_DIR, { recursive: true });
    await sharp(req.file.buffer).rotate().resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toFile(path.join(IMAGE_DIR, `${c.id}.webp`));
    const next = clone(c);
    next.image = `/uploads/characters/${c.id}.webp?v=${Date.now()}`;
    const r = await registry.save(c.id, next, { userId: req.user.id });
    if (r.errors.length) return fail(res, 400, r.errors);
    res.json({ ok: true, character: summary(registry.get(c.id)) });
  } catch (e) { fail(res, 400, 'That picture could not be read'); }
});

router.use((err, _req, res, _next) => fail(res, 400, err.message || 'Upload failed'));

module.exports = router;
