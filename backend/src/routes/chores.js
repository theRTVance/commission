const express = require('express');
const path = require('path');
const fs = require('fs');
const { makeZoomCrop, makeBoxedScene } = require('../utils/choreCrop');
const sharp = require('sharp');
const choreExamples = require('../utils/choreExamples');
const { removeReferenceImage } = require('../utils/removeImage');
const { applyNoteVoice } = require('../utils/noteVoice');
const db = require('../db');
const config = require('../config');
const { requireAuth, requireParent, requireAdmin, blockKiosk } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { logAction } = require('../utils/audit');
const choreMatch = require('../utils/choreMatch');
const { sendNotificationToUser, sendNotificationToRole, schoolConflicts } = require('../utils/notifications');
const { preCacheTts } = require('./tts');

/**
 * Audio URL for a chore announcement. AI-created chores are "assigned" by a character
 * (Timber on odd ids, Grandpa on even — same rule as assigner_name in the SELECTs) and that
 * persona reads the chore. Timber's clip is rendered on demand (null until it exists, then
 * the apps fall back to the normal voice); everything else is the normal Grandpa clip.
 */
/** The character who reads this chore's announcement, or null for the default (Grandpa) voice. */
function chorePersona(chore) {
  if (!chore || !chore.ai_assisted) return null;
  const ch = require('../utils/characters');
  if (!registryOn()) {
    if (chore.id % 2 !== 0 && ch.canSpeak('timber_lakes')) return 'timber_lakes';
    return null;
  }
  const A = require('../utils/choreAssigners');
  const who = A.assignerFor(chore.id);
  // the default announcer (Grandpa) is the normal path (null); anyone else must be able to speak
  if (!who || (A.defaultAnnouncer() && who.id === A.defaultAnnouncer().id)) return null;
  if (!require('../utils/characterAccess').isAllowed(who.id, chore.assigned_user_id)) return null;   // this child does not hear them: normal voice
  return ch.canSpeak(who.id) ? who.id : null;
}

/** Render a chore's announcement audio NOW (at creation/edit): persona voice if it has one, else the normal path. */
function precacheChore(chore, text, opts) {
  const persona = text ? chorePersona(chore) : null;
  if (persona) return require('../utils/characters').renderLine(persona, text).then(() => null);
  return preCacheTts(text, opts);
}

/** True when the request carries the "Have Catcha comment" tick box. */
function catchaRequested(req) {
  const v = req.body?.catcha_comment;
  return v === true || v === 'true' || v === '1' || v === 1;
}

/**
 * When Timber assigns a chore (AI-created, odd id) Catcha leaves a comment on it, in his own voice.
 * Stored as note_type 'character_comment' (JSON: speaker, name, image, text, audio_url) so the
 * parent who created the chore is NOT shown as its writer. Once per chore.
 */
async function maybeCatchaComment(chore, { force = false } = {}) {
  try {
    // Timber's chores, plus ANY feed-the-dog chore (Catcha always has something to say about that one).
    // force = the parent ticked "Have Catcha comment" on any chore.
    if (!chore) return;
    // Per-child default (users.catcha_comments): Catcha comments on everything made for them.
    if (!force && chore.assigned_user_id) {
      const { rows: u } = await db.query('SELECT catcha_comments FROM users WHERE id=$1', [chore.assigned_user_id]);
      if (u[0]?.catcha_comments) force = true;
    }
    // The commenting character (Catcha) and whose chores he reacts to come from the registry (legacy: hardcoded).
    const cm = registryOn() ? require('../utils/characterRegistry').withFunction('commenter')[0] : null;
    if (registryOn() && !cm) return;
    const cid = cm ? cm.id : 'catcha';
    const reactsTo = cm ? cm.functions.commenter.comments_on_assigner : 'timber_lakes';
    if (!force && chorePersona(chore) !== reactsTo && !require('../utils/aiReview').isFeedDogChore(chore.task_name)) return;
    const characters = require('../utils/characters');
    if (!characters.canSpeak(cid) || !require('../utils/characterAccess').isAllowed(cid, chore.assigned_user_id)) return;
    const { rows } = await db.query(`SELECT 1 FROM chore_notes WHERE chore_id=$1 AND note_type='character_comment' LIMIT 1`, [chore.id]);
    if (rows.length) return;
    const A = registryOn() ? require('../utils/choreAssigners') : null;
    const giver = chorePersona(chore) === reactsTo ? (cm ? cm.functions.commenter.default_giver : 'his owner Timber')
      : chore.ai_assisted ? (A ? A.giverText(A.assignerFor(chore.id)) : 'old Grandpa Choragous (NOT his owner)') : 'a parent';
    const ai = require('../utils/aiReview');
    const text = cm ? await ai.characterChoreComment(cid, chore.task_name, giver) : await ai.catchaChoreComment(chore.task_name, giver);
    if (!text) return;
    const audio_url = await characters.renderLine(cid, text);
    const c = characters.CHARACTER_LIST[cid];
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1, $2, $3, 'character_comment')`,
      [chore.id, chore.created_by_user_id || chore.assigned_user_id, JSON.stringify({ speaker: c.id, name: c.name, image: c.image, text, audio_url })]
    );
    await maybeAgnesReply(chore, c.name, text);   // the closer (Agnes) answers last
  } catch (e) { console.error('[catcha comment]', e.message); }
}

/**
 * Agnes, Duchess of Chonk speaks LAST on AI-created chores too: she answers Catcha's comment (never the chore
 * itself). Same JSON note shape as Catcha's, so clients draw it with no changes. Never throws; off with AGNES_ENABLED=off.
 */
async function maybeAgnesReply(chore, otherName, otherText) {
  try {
    const ai = require('../utils/aiReview');
    if (!ai.agnesEnabled()) return;
    const { rows: u } = await db.query('SELECT name FROM users WHERE id=$1', [chore.assigned_user_id]);
    const text = await ai.composeAgnes({ others: [{ name: otherName, text: otherText }], verdict: null, reason: '', childName: u[0]?.name });
    if (!text) return;
    const characters = require('../utils/characters');
    const closer = registryOn() ? require('../utils/characterRegistry').withFunction('closer')[0] : null;
    const aid = closer ? closer.id : 'agnes_chonk';
    if (!require('../utils/characterAccess').isAllowed(aid, chore.assigned_user_id)) return;
    const audio_url = await characters.renderLine(aid, text);
    const a = characters.CHARACTER_LIST[aid];
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1, $2, $3, 'character_comment')`,
      [chore.id, chore.created_by_user_id || chore.assigned_user_id, JSON.stringify({ speaker: a.id, name: a.name, image: a.image, text, audio_url })]
    );
  } catch (e) { console.error('[agnes comment]', e.message); }
}

function choreAudioUrl(chore, text) {
  const { audioExists, audioUrl } = require('./tts');
  const persona = text ? chorePersona(chore) : null;   // who reads an AI-created chore (null = the normal voice)
  if (persona) {
    const ch = require('../utils/characters');
    if (ch.lineExists(persona, text)) return ch.lineUrl(persona, text);
    ch.renderLine(persona, text).catch(e => console.error('[tts persona]', e.message));
    return null;
  }
  return text && audioExists(text) ? audioUrl(text) : null;
}

/** Server-derived display values so clients never compute them (money = units x rate). */
function attachDerived(rows) {
  rows.forEach(r => {
    r.pay_amount = r.is_paid_chore
      ? Number(((Number(r.adjusted_units || r.base_units) || 0) * Number(r.rate_per_unit || 0)).toFixed(2))
      : 0;
  });
}

/**
 * Attach task_audio_url / notes_audio_url (+ the scripts) to chore rows that carry
 * `notes`, `prereqs_summary`, `assigned_user_name`. Single definition: the chore list
 * and the Home Assistant summary both use it, so the cache keys can never drift.
 */
function attachChoreAudio(rows) {
  if (!rows.length || !require('./tts').ttsAvailable()) return;
  rows.forEach(r => {
    const assignedName = (r.assigned_user_name || '').split(' ')[0];
    const taskNotes = (r.notes || [])
      .filter(n => n.note_type === 'task' && n.note_text)
      .map(n => n.note_text.trim())
      .join('. ');
    // Match recacheChoreTts: include current prereq names so the cache key aligns
    // with what's regenerated after edits/comments/prereq changes.
    const prereqNames = Array.isArray(r.prereqs_summary)
      ? Array.from(new Set(r.prereqs_summary.map(p => p.task_name).filter(Boolean)))
      : [];
    const script = buildChoreTtsScript({
      taskName: r.task_name,
      assignedName,
      dueDate: r.due_date,
      repeatType: r.repeat_type,
      windowStart: r.window_start,
      windowEnd: r.window_end,
      isPaid: r.is_paid_chore,
      paymentAmount: Number(r.adjusted_units || r.base_units) * Number(r.rate_per_unit),
      prerequisiteNames: prereqNames,
    });
    r.task_audio_url = choreAudioUrl(r, script);
    r.task_audio_text = script;
    const notesScript = buildNotesTtsScript({ userNotes: taskNotes || null, aiNotes: null });
    r.notes_audio_url  = choreAudioUrl(r, notesScript);
    r.notes_audio_text = notesScript;
  });
}

const { pickSubmitPhrase, touchSubmitPhrase } = require('../utils/submitPhrases');

// Who reads a note aloud: with AI_REVIEW_CHARACTERS=off (the public build) it is always Grandpa.
// Otherwise it alternates with Timber Lakes by note id + length (stable per note).
const GRANDPA_ASSIGNS = process.env.AI_REVIEW_CHARACTERS === 'off' ? 'true' : 'c.id % 2 = 0';
const TIMBER_READS_NOTE = process.env.AI_REVIEW_CHARACTERS === 'off' ? 'false' : '(cn.id + length(cn.note_text)) % 2 = 1';
// Since Character Studio the rotation comes from the characters' "announcer" job (utils/choreAssigners.js).
// CHARACTER_REGISTRY=legacy keeps the old hardcoded Grandpa/Timber SQL.
const registryOn = () => process.env.CHARACTER_REGISTRY !== 'legacy';
/** SQL for the chore's assigner: { name, id, image } (use inside the chore SELECTs, chore alias c). */
const ASSIGN = () => (registryOn() ? require('../utils/choreAssigners').sql.assigner('c.id') : {
  name:  `CASE WHEN ${GRANDPA_ASSIGNS} THEN 'Grandpa Choragous' ELSE 'Timber Lakes' END`,
  id:    `CASE WHEN ${GRANDPA_ASSIGNS} THEN 'grandpa_choreous' ELSE 'timber_lakes' END`,
  image: `CASE WHEN ${GRANDPA_ASSIGNS} THEN '/characters/grandpa.jpg' ELSE '/characters/timber-lakes.jpg' END`,
});
/** SQL (jsonb object) for who reads a note aloud (note alias cn). */
const NOTE_READER = () => (registryOn() ? require('../utils/choreAssigners').sql.reader('cn.id', 'length(cn.note_text)')
  : `CASE WHEN ${TIMBER_READS_NOTE} THEN jsonb_build_object('speaker','timber_lakes','name','Timber Lakes','image','/characters/timber-lakes.jpg') ELSE jsonb_build_object('speaker','grandpa_choreous','name','Grandpa Choragous','image','/characters/grandpa.jpg') END`);
const router = express.Router();

// ── Multi-day weekly prerequisite linking ────────────────────────────────
// Multi-day weekly chores (e.g. School Mon-Fri) are NOT one chain — each
// selected weekday is its own independent root chore (parent_chore_id NULL),
// see the sibling-creation block below. A prereq link only means anything if
// it points at the SAME weekday's chain, because the payout-time lookup
// matches by due_date::date against (id = required_chore_id OR parent_chore_id
// = required_chore_id). Linking every day of School to one fixed Bathroom
// weekday chain meant every OTHER day's payout check found zero matching
// Bathroom rows and silently zeroed out the payment.

// All live root chains in a series, keyed by their single weekday.
// Keyed on series_id (migration 022) rather than the old
// task_name + assigned_user_id + repeat_type string match, which was one of
// eight competing definitions of "same chore family" — see 022_chore_series.sql.
async function weeklyFamilyDayMap(seriesId) {
  if (!seriesId) return new Map();
  const { rows } = await db.query(
    `SELECT id, repeat_days FROM chores
      WHERE series_id = $1 AND repeat_type = 'weekly'
        AND parent_chore_id IS NULL AND status <> 'deleted'
      ORDER BY id`,
    [seriesId]
  );
  const map = new Map();
  for (const r of rows) {
    const day = Array.isArray(r.repeat_days) && r.repeat_days.length ? Number(r.repeat_days[0]) : null;
    if (day !== null && !map.has(day)) map.set(day, r.id);
  }
  return map;
}

// Link `prereqIds` as prerequisites of every {id, day} entry in `choreFamily`.
// If a prereq is itself a multi-day weekly root, each School-weekday links only
// to that SAME weekday's Bathroom chain (skipped if that weekday isn't in the
// prereq's family). Non-weekly / single-day prereqs link to every day as before.
async function linkPrereqsDayAware(choreFamily, prereqIds) {
  if (!choreFamily.length || !prereqIds.length) return;
  // Normalize to chain roots. The payout-time lookup matches
  // `id = required_chore_id OR parent_chore_id = required_chore_id`, so a link
  // pointing at a single spawned INSTANCE only ever satisfies that one date.
  const { rows: rootRows } = await db.query(
    'SELECT DISTINCT COALESCE(parent_chore_id, id) AS root_id FROM chores WHERE id = ANY($1)',
    [prereqIds]
  );
  const rootIds = rootRows.map(r => r.root_id);
  if (!rootIds.length) return;
  const { rows: prereqChores } = await db.query(
    'SELECT id, task_name, assigned_user_id, repeat_type, parent_chore_id, series_id FROM chores WHERE id = ANY($1)',
    [rootIds]
  );
  for (const pc of prereqChores) {
    let familyMap = null;
    if (pc.repeat_type === 'weekly' && !pc.parent_chore_id) {
      familyMap = await weeklyFamilyDayMap(pc.series_id);
    }
    const dayAware = familyMap && familyMap.size > 1 && choreFamily.some(f => f.day != null);
    if (dayAware) {
      for (const { id: choreId, day } of choreFamily) {
        if (day == null) continue; // this particular chain isn't weekly-scheduled — can't match a weekday
        const dayPrereqId = familyMap.get(day);
        if (dayPrereqId == null) continue; // prereq isn't scheduled this weekday
        await db.query(
          'INSERT INTO chore_prerequisites (chore_id, required_chore_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [choreId, dayPrereqId]
        );
      }
    } else {
      for (const { id: choreId } of choreFamily) {
        await db.query(
          'INSERT INTO chore_prerequisites (chore_id, required_chore_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [choreId, pc.id]
        );
      }
    }
  }
}

// ── TTS script helpers ───────────────────────────────────────────────────

// TTS script builders now live in utils/choreSpeech.js so offline renderers
// can share them verbatim. Do NOT re-inline these — see that file's header.
const { formatDueSpeech, buildChoreTtsScript, buildNotesTtsScript } = require('../utils/choreSpeech');

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * Re-cache the canonical Grandpa TTS audio for a chore using its CURRENT state.
 * Call after any mutation: /replace, PATCH, comment add, prereq change.
 * Without this, audio cache reflects only the chore's state at creation time.
 */
async function recacheChoreTts(choreId) {
  try {
    const { rows: [chore] } = await db.query(`
      SELECT c.*, u.name AS assignee_name FROM chores c
      JOIN users u ON u.id = c.assigned_user_id
      WHERE c.id = $1`, [choreId]);
    if (!chore) return;

    // Collect current task notes (rejection/comment/etc speak via separate playlist tracks)
    const { rows: notes } = await db.query(
      `SELECT note_text FROM chore_notes WHERE chore_id = $1 AND note_type = 'task' ORDER BY created_at`,
      [choreId]
    );
    const userNotes = notes.map(n => n.note_text).filter(Boolean).join('. ') || null;

    // Pull prereq names (template + instance level)
    const templateId = chore.parent_chore_id ?? chore.id;
    const { rows: prRows } = await db.query(
      // a deleted prereq must not be spoken in the chore's TTS script either
      `SELECT DISTINCT rc.task_name FROM chore_prerequisites cp
         JOIN chores rc ON rc.id = cp.required_chore_id
        WHERE rc.deleted_at IS NULL
          AND (cp.chore_id = $1 OR cp.chore_id = $2)`,
      [templateId, chore.id]
    );
    const prereqNames = prRows.map(r => r.task_name);

    const paymentAmount = Number(chore.adjusted_units || chore.base_units) * Number(chore.rate_per_unit);
    const script = buildChoreTtsScript({
      taskName: (chore.task_name || '').trim(),
      assignedName: (chore.assignee_name || '').split(' ')[0],
      dueDate: chore.due_date,
      repeatType: chore.repeat_type,
      windowStart: chore.window_start,
      windowEnd: chore.window_end,
      isPaid: chore.is_paid_chore,
      paymentAmount,
      prerequisiteNames: prereqNames,
    });
    console.log('[recacheChoreTts] calling preCacheTts for #', choreId, 'script.len=', script.length);
    precacheChore(chore, script).then(url => {
      console.log('[recacheChoreTts] done #', choreId, '→', url ? 'cached' : 'no-url');
    }).catch(e => console.error('[recacheChoreTts] err #', choreId, e.message));

    // Separately pre-cache notes addendum so it plays as track 2 of the playlist
    const notesScript = buildNotesTtsScript({ userNotes, aiNotes: null });
    if (notesScript) {
      precacheChore(chore, notesScript).catch(e =>
        console.error('[recacheChoreTts notes] err #', choreId, e.message));
    }
  } catch (err) {
    console.error('[recacheChoreTts] failed:', err.message);
  }
}

// Bright outline palette — rotates per chore. Matches frontend global.css + BulkChoreResult preview.
const CROP_PALETTE = ['#7c3aed', '#a855f7', '#ef4444', '#f59e0b', '#22c55e'];
const paletteColour = (i) => CROP_PALETTE[((i % CROP_PALETTE.length) + CROP_PALETTE.length) % CROP_PALETTE.length];

const isTrue = (v) => v === true || v === 'true' || v === '1';

/** Parse a JSON field from the request body, returning 400 on bad JSON. */
function parseJsonField(val, fieldName, res) {
  if (!val) return { ok: true, value: null };
  try { return { ok: true, value: JSON.parse(val) }; }
  catch { res.status(400).json({ error: `Invalid ${fieldName}: must be valid JSON` }); return { ok: false }; }
}

/** Scene photo with this chore's box, plus an unboxed copy beside it (<name>.clean.webp) for re-cropping. */
async function saveBoxedScene(buffer, choreId, bbox, colour) {
  const scenePath = await saveImage(await makeBoxedScene(buffer, bbox, colour), choreId, 'reference', 'bulk_full_boxed.webp');
  await sharp(buffer)
    .resize(config.IMAGE_MIN_WIDTH, config.IMAGE_MIN_HEIGHT, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: config.IMAGE_COMPRESSION_QUALITY })
    .toFile(path.join(config.UPLOAD_DIR, scenePath.replace(/\.webp$/, '.clean.webp')));
  return scenePath;
}

async function saveImage(buffer, choreId, imageType, originalFilename) {
  const dir = path.join(config.UPLOAD_DIR, String(choreId), imageType);
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${Date.now()}_${Math.random().toString(36).slice(2)}.webp`;
  const dest = path.join(dir, filename);

  await sharp(buffer)
    .resize(config.IMAGE_MIN_WIDTH, config.IMAGE_MIN_HEIGHT, {
      fit: 'inside',
      // 2026-11-06: was false, which UPSCALED every small upload back to 1280x960
      // (Sam's tablet sends 1024px or less to ease its workload; enlarging it
      // just bloated storage and the AI-review upload with no extra detail).
      withoutEnlargement: true,
    })
    .webp({ quality: config.IMAGE_COMPRESSION_QUALITY })
    .toFile(dest);

  return path.join(String(choreId), imageType, filename); // relative path stored in DB
}

function choreVisible(chore, user) {
  if (user.role !== 'child') return true;
  return chore.assigned_user_id === user.id;
}

/**
 * Save chore reminders given an array of reminder specs and a due_date ISO string.
 * Reminder spec: { type: 'preset_15m'|'preset_1h'|'preset_1d'|'custom', remind_at?: ISO }
 * Deletes existing unsent reminders for this chore first.
 */
const REMINDER_PRESET_OFFSETS = {
  preset_15m: 15 * 60 * 1000,
  preset_1h:  60 * 60 * 1000,
  preset_1d:  24 * 60 * 60 * 1000,
};
/** Resolve reminder specs to [{type, remindAt: Date}] (unknown specs skipped). */
function resolveReminderTimes(reminders, dueDate) {
  const due = new Date(dueDate);
  const out = [];
  for (const r of reminders || []) {
    let remindAt;
    if (r.type === 'custom' && r.remind_at) remindAt = new Date(r.remind_at);
    else if (REMINDER_PRESET_OFFSETS[r.type]) remindAt = new Date(due.getTime() - REMINDER_PRESET_OFFSETS[r.type]);
    else continue;
    out.push({ type: r.type, remindAt });
  }
  return out;
}

async function saveChoreReminders(choreId, reminders, dueDate) {
  // Remove existing unsent reminders
  await db.query('DELETE FROM chore_reminders WHERE chore_id=$1 AND sent=FALSE', [choreId]);
  if (!reminders || !reminders.length) return;

  for (const { type, remindAt } of resolveReminderTimes(reminders, dueDate)) {
    // Only schedule if reminder is in the future relative to now
    if (remindAt <= config.getNow()) continue;
    await db.query(
      `INSERT INTO chore_reminders (chore_id, remind_at, reminder_type) VALUES ($1,$2,$3)`,
      [choreId, remindAt, type]
    );
  }
}

// ── GET /api/chores ─────────────────────────────────────────────────────────
// Query params: status, assignedUserId, createdBy
function parseBool(v, fallback) {
  if (v === undefined || v === '') return fallback;
  return v === true || v === 'true' || v === '1';
}
// nag_interval_minutes: whole minutes, 1..1440; 0/'off'/null => NULL (nagging off).
function parseNag(v, fallback) {
  if (v === undefined || v === '') return fallback;
  if (v === null || v === 'off' || v === 'null' || Number(v) === 0) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 1 && n <= 1440 ? n : fallback;
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const { status, assignedUserId } = req.query;
    const isChild = req.user.role === 'child';

    let where = [];
    let params = [];
    let p = 1;

    if (isChild) {
      where.push(`c.assigned_user_id = $${p++}`);
      params.push(req.user.id);
    } else if (assignedUserId) {
      where.push(`c.assigned_user_id = $${p++}`);
      params.push(assignedUserId);
    }

    // deleted chores are never visible in lists — strip them from any requested status filter
    where.push(`c.status != 'deleted'`);

    if (status) {
      const statuses = status.split(',').filter(s => s !== 'deleted');
      if (statuses.length) {
        where.push(`c.status = ANY($${p++})`);
        params.push(statuses);
      }
      // A9: optional recency cut, only with a status filter. A chore's "last change" is
      // paid_at, else approved_at, else updated_at. Callers that omit since_days see no change.
      const sinceDays = parseInt(req.query.since_days, 10);
      if (Number.isFinite(sinceDays) && sinceDays > 0) {
        where.push(`COALESCE(c.paid_at, c.approved_at, c.updated_at) >= NOW() - make_interval(days => $${p++})`);
        params.push(sinceDays);
      }
    }

    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const { rows } = await db.query(
      `SELECT c.*,
              u.name AS assigned_user_name, u.avatar_color AS assigned_user_color,
              cb.name AS created_by_name, c.ai_assisted,
              -- AI-created chores are "assigned" by a character (Timber or Grandpa, stable per chore), never by the parent.
              CASE WHEN c.ai_assisted THEN (${ASSIGN().name}) ELSE cb.name END AS assigner_name,
              CASE WHEN c.ai_assisted THEN (${ASSIGN().id}) END AS assigner_character,
              CASE WHEN c.ai_assisted THEN (${ASSIGN().image}) END AS assigner_image,
              COALESCE((SELECT json_agg(ci ORDER BY ci.sort_order ASC, ci.created_at ASC)
                          FROM chore_images ci WHERE ci.chore_id = c.id), '[]'::json) AS images,
              COALESCE((SELECT json_agg(to_jsonb(cn) || jsonb_build_object('author_name', CASE WHEN cn.note_type = 'character_comment' THEN COALESCE((cn.note_text::jsonb)->>'name', 'Catcha') ELSE (SELECT name FROM users WHERE id = cn.user_id) END) || jsonb_build_object('read_by', CASE WHEN cn.note_type = 'character_comment' THEN NULL ELSE ${NOTE_READER()} END) ORDER BY cn.created_at)
                          FROM chore_notes cn WHERE cn.chore_id = c.id), '[]'::json) AS notes,
              -- ⚠️ Must JOIN chores and filter deleted_at. Counting the link table alone
              -- reported prereqs whose chore had been soft-deleted months earlier, so the
              -- UI showed "2 required" with nothing listed and nothing to delete.
              (SELECT COUNT(DISTINCT cp.required_chore_id)
                 FROM chore_prerequisites cp
                 JOIN chores rc ON rc.id = cp.required_chore_id
                WHERE rc.deleted_at IS NULL
                  AND cp.chore_id IN (SELECT id FROM chores WHERE series_id = c.series_id)) AS prereq_count,
              COALESCE((
                SELECT json_agg(p)
                FROM (
                  SELECT DISTINCT rc.task_name, rc.status, rc.repeat_type, rc.repeat_days
                    FROM chore_prerequisites cp
                    JOIN chores rc ON rc.id = cp.required_chore_id
                   WHERE rc.deleted_at IS NULL
                     AND cp.chore_id IN (SELECT id FROM chores WHERE series_id = c.series_id)
                ) p
              ), '[]'::json) AS prereqs_summary
         FROM chores c
         JOIN users u  ON u.id  = c.assigned_user_id
         JOIN users cb ON cb.id = c.created_by_user_id
        ${whereClause}
     ORDER BY c.created_at DESC`,
      params
    );

    // Attach task_audio_url — text-based filename, filesystem check, no hashing.
    // The script produced here MUST match what preCacheTts() stored at creation
    // time. If it doesn't, the file simply won't exist and the frontend falls
    // back to system TTS. No more hash-mismatch black-screens.
    attachChoreAudio(rows);
    attachDerived(rows);
    require('../utils/characterAccess').applyToChores(rows);

    await require('../utils/catchaSubmit').applySubmitVoice(db, rows);
    applyNoteVoice(rows);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── Bulk detect temp directory ───────────────────────────────────────────────
const _bulkTempDir = path.join(config.UPLOAD_DIR, '_bulk_temp');
fs.mkdirSync(_bulkTempDir, { recursive: true });

// ── GET /api/chores/bulk-detect/status ───────────────────────────────────────
router.get('/bulk-detect/status', requireAuth, blockKiosk, async (req, res) => {
  const claudeVision = require('../utils/claudeVision');
  let tier = 'mid', usage = { count: 0, warned: false };
  try {
    const { rows: t } = await db.query("SELECT value FROM app_settings WHERE key='bulk_detect_tier'");
    if (t.length) tier = t[0].value.tier || 'mid';
    const { rows: u } = await db.query("SELECT value FROM app_settings WHERE key='bulk_detect_usage'");
    if (u.length) usage = u[0].value;
  } catch {}
  const tierInfo = { low: { label: 'Low', model: 'Haiku 5.5', cost: '~$0.0015' }, mid: { label: 'Mid', model: 'Sonnet 5.5 (untested for boxes)', cost: '~$0.013' }, god: { label: 'God', model: 'Opus 5.5 (untested for boxes)', cost: '~$0.08' } };
  res.json({
    configured: claudeVision.isConfigured(),
    tier,
    tierInfo: tierInfo[tier] || tierInfo.mid,
    usage: usage.count,
    balanceWarning: usage.count >= 400,
  });
});

// ── PUT /api/chores/bulk-detect/tier ────────────────────────────────────────
router.put('/bulk-detect/tier', requireAuth, requireParent, async (req, res) => {
  const { tier } = req.body;
  if (!['low', 'mid', 'god'].includes(tier)) return res.status(400).json({ error: 'Invalid tier: low, mid, or god' });
  await db.query(
    "INSERT INTO app_settings (key, value) VALUES ('bulk_detect_tier', $1) ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()",
    [JSON.stringify({ tier })]
  );
  res.json({ tier });
});

// ── POST /api/chores/bulk-detect/reset-usage ────────────────────────────────
router.post('/bulk-detect/reset-usage', requireAuth, requireAdmin, async (req, res) => {
  await db.query(
    "UPDATE app_settings SET value='{\"count\":0,\"warned\":false}', updated_at=NOW() WHERE key='bulk_detect_usage'"
  );
  res.json({ reset: true });
});

// ── GET /api/chores/bulk-detect/image/:sessionKey/:filename ─────────────────
// Serves temp annotated/cropped images for the review UI
router.get('/bulk-detect/image/:sessionKey/:filename', requireAuth, requireParent, (req, res) => {
  const { sessionKey, filename } = req.params;
  // Security: no path traversal, only .webp files
  if (/[\/\\]/.test(sessionKey) || /[\/\\]/.test(filename) || !filename.endsWith('.webp')) {
    return res.status(400).json({ error: 'Invalid request' });
  }
  const filePath = path.join(_bulkTempDir, sessionKey, filename);
  if (!filePath.startsWith(_bulkTempDir) || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.set('Cache-Control', 'no-store');
  res.set('Content-Type', 'image/webp');
  res.sendFile(filePath);
});

// ── POST /api/chores/bulk-detect ────────────────────────────────────────────
// Simple in-memory rate limit: max 10 bulk-detect calls per user per minute
const _bulkRateMap = new Map();
function bulkRateCheck(userId) {
  const now = Date.now();
  const key = String(userId);
  const entry = _bulkRateMap.get(key) || { count: 0, resetAt: now + 60000 };
  if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + 60000; }
  entry.count++;
  _bulkRateMap.set(key, entry);
  return entry.count <= 10;
}

// Progress for the waiting screen: the app sends a progress_key with the upload and polls this while the
// batches run. In memory only; entries expire on their own.
const _bulkProgress = new Map();   // key -> { userId, done, total, ts }
router.get('/bulk-detect/progress/:key', requireAuth, requireParent, (req, res) => {
  const p = _bulkProgress.get(req.params.key);
  if (!p || p.userId !== req.user.id) return res.json({ done: 0, total: 0 });
  res.json({ done: p.done, total: p.total });
});

// ── POST /api/chores/bulk-detect — DETECTION ONLY (no DB writes) ────────────
// Returns proposals: [{task_name, notes, bbox, image_index}]
// Images are temporarily stored on disk for the confirm step.

router.post('/bulk-detect', requireAuth, requireParent, upload.array('images', 21), async (req, res) => {
  const claudeVision = require('../utils/claudeVision');

  if (!bulkRateCheck(req.user.id)) {
    return res.status(429).json({ error: 'Too many detection requests. Please wait a minute.' });
  }

  if (!claudeVision.isConfigured()) {
    return res.status(503).json({ error: 'autodetect_not_configured' });
  }

  // Read detection tier from DB
  let tier = 'mid';
  try {
    const { rows } = await db.query("SELECT value FROM app_settings WHERE key='bulk_detect_tier'");
    if (rows.length) tier = rows[0].value.tier || 'mid';
  } catch {}

  const { existing_image_paths, guide_rails = '', bulk_notes = '' } = req.body;

  // Build unified image list: new uploads + existing images read from disk
  const imageEntries = []; // [{buffer, mimeType, originalname}]
  if (req.files) {
    for (const f of req.files) {
      imageEntries.push({ buffer: f.buffer, mimeType: f.mimetype || 'image/webp', originalname: f.originalname });
    }
  }
  if (existing_image_paths) {
    let paths;
    try { paths = JSON.parse(existing_image_paths); } catch { paths = []; }
    for (const relPath of paths) {
      const absPath = path.join(config.UPLOAD_DIR, relPath);
      if (!absPath.startsWith(config.UPLOAD_DIR)) continue;
      try {
        const buf = fs.readFileSync(absPath);
        imageEntries.push({ buffer: buf, mimeType: 'image/webp', originalname: path.basename(relPath) });
      } catch { /* skip missing files */ }
    }
  }

  if (imageEntries.length === 0) {
    return res.status(400).json({ error: 'At least one image is required' });
  }

  // Save images to temp dir with a session key so confirm can retrieve them
  const sessionKey = `${req.user.id}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const sessionDir = path.join(_bulkTempDir, sessionKey);
  fs.mkdirSync(sessionDir, { recursive: true });

  const proposals = [];

  try {
    // Save all temp images first (needed for annotated generation + confirm step)
    for (let imgIdx = 0; imgIdx < imageEntries.length; imgIdx++) {
      fs.writeFileSync(path.join(sessionDir, `${imgIdx}.webp`), imageEntries[imgIdx].buffer);
    }

    // Detect all chores — single combined call when multiple images so Claude can
    // cross-reference angles and flag duplicate perspectives via alt_image_indices.
    // Cost is identical to per-image: image tokens are the same regardless of batching.
    let rawDetected = [];
    try {
      const pKey = /^[\w-]{8,64}$/.test(String(req.body.progress_key || '')) ? req.body.progress_key : null;
      const onProgress = (done, total) => { if (pKey) _bulkProgress.set(pKey, { userId: req.user.id, done, total }); };
      onProgress(0, claudeVision.batchCount(imageEntries.length));
      if (pKey) setTimeout(() => _bulkProgress.delete(pKey), 15 * 60 * 1000).unref();
      rawDetected = await claudeVision.detectChoresInImages(
        imageEntries, tier, { guideRails: guide_rails, bulkNotes: bulk_notes, onProgress }
      );
    } catch (err) {
      // Used to be swallowed: a dead API looked like "no tasks detected" and still counted toward usage.
      console.error('[BULK-DETECT] Vision API error:', err.message);
      try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch {}
      const m = String(err.message || '');
      const why = /could not be read/i.test(m) ? m.replace(/\s*\(.*\)\.?$/, '.')
        : /refusal|declined/i.test(m) ? 'The AI declined this photo.'
        : /timed out|timeout|abort/i.test(m) ? 'The AI service took too long.'
        : /credit|billing|insufficient|402/i.test(m) ? 'The AI account is out of credit.'
        : /429|rate.?limit|overloaded|529/i.test(m) ? 'The AI service is busy.'
        : /401|403|authentication|api.?key|Missing Authentication/i.test(m) ? 'The AI service rejected our key.'
        : /not enabled|no API key/i.test(m) ? m
        : 'The AI service failed.';
      return res.status(502).json({ error: `Detection failed. ${why} Nothing was created. Try again.` });
    }

    for (const item of rawDetected) {
      let taskName = String(item.task_name || 'Untitled task').replace(/<[^>]*>/g, '').trim().slice(0, 100);
      if (!taskName) taskName = 'Untitled task';
      const notes = String(item.notes || '').replace(/<[^>]*>/g, '').trim().slice(0, 500);
      let bbox = [0, 0, 1, 1];
      if (Array.isArray(item.bbox) && item.bbox.length === 4) {
        bbox = item.bbox.map(v => Math.max(0, Math.min(1, parseFloat(v) || 0)));
      }
      const alt_image_indices = Array.isArray(item.alt_image_indices) ? item.alt_image_indices : [];
      proposals.push({
        task_name: taskName, notes, bbox,
        vague: choreMatch.isVague(taskName),   // "green thingy": review screen asks for a real name
        image_index: typeof item.image_index === 'number' ? item.image_index : 0,
        alt_image_indices,
      });
    }

    // Track API usage + warn at 400
    try {
      const imgCount = imageEntries.length;
      const { rows: usageRows } = await db.query(
        `UPDATE app_settings SET value = jsonb_set(value, '{count}', to_jsonb((value->>'count')::int + $1)), updated_at = NOW()
         WHERE key='bulk_detect_usage' RETURNING value`,
        [imgCount]
      );
      if (usageRows.length) {
        const usage = usageRows[0].value;
        if (usage.count >= 400 && !usage.warned) {
          // Mark warned so we only notify once
          await db.query(
            "UPDATE app_settings SET value = jsonb_set(value, '{warned}', 'true') WHERE key='bulk_detect_usage'"
          );
          // Push notification to all admins
          try {
            const { sendNotificationToRole } = require('../utils/notifications');
            await sendNotificationToRole('admin', {
              title: 'API Credits Running Low',
              body: `${usage.count} images processed. Check your Anthropic balance at console.anthropic.com`,
              tag: 'api-balance-warning',
            });
          } catch {}
        }
      }
    } catch (err) {
      console.error('[BULK-DETECT] Usage tracking error:', err.message);
    }

    // Generate server-side annotated images using Sharp
    const BBOX_COLORS = ['#ef4444','#f97316','#22c55e','#3b82f6','#a855f7','#eab308','#ec4899','#06b6d4'];
    const imageProposals = {}; // group proposals by image_index
    for (const p of proposals) {
      if (!imageProposals[p.image_index]) imageProposals[p.image_index] = [];
      imageProposals[p.image_index].push(p);
    }

    for (const [imgIdxStr, items] of Object.entries(imageProposals)) {
      const imgIdx = parseInt(imgIdxStr);
      const tempFile = path.join(sessionDir, `${imgIdx}.webp`);
      if (!fs.existsSync(tempFile)) continue;

      try {
        const imgBuffer = fs.readFileSync(tempFile);
        const metadata = await sharp(imgBuffer).metadata();
        const w = metadata.width;
        const h = metadata.height;
        const strokeW = Math.max(3, Math.round(w / 200));
        const fontSize = Math.max(18, Math.round(w / 40));

        // 1. Create desaturated base — modulate keeps RGB channels intact (no channel-count mismatch)
        const greyBuffer = await sharp(imgBuffer)
          .modulate({ saturation: 0 })
          .png()
          .toBuffer();

        // 2. Extract color regions for each bbox and composite onto grey base
        const colorPatches = [];
        for (let i = 0; i < items.length; i++) {
          const [bx, by, bw, bh] = items[i].bbox;
          const px = Math.max(0, Math.round(bx * w));
          const py = Math.max(0, Math.round(by * h));
          const pw = Math.max(1, Math.min(Math.round(bw * w), w - px));
          const ph = Math.max(1, Math.min(Math.round(bh * h), h - py));
          try {
            const patch = await sharp(imgBuffer)
              .extract({ left: px, top: py, width: pw, height: ph })
              .png()
              .toBuffer();
            colorPatches.push({ input: patch, left: px, top: py });
          } catch { /* skip if extract fails */ }
        }

        // 3. Composite: grey base → color patches → SVG overlay
        const rects = items.map((item, i) => {
          const [bx, by, bw, bh] = item.bbox;
          const color = BBOX_COLORS[i % BBOX_COLORS.length];
          const px = Math.round(bx * w);
          const py = Math.round(by * h);
          const pw = Math.round(bw * w);
          const ph = Math.round(bh * h);
          item._color = color;
          item._num = i + 1;
          return `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" fill="none" stroke="${color}" stroke-width="${strokeW}" rx="8"/>` +
            `<circle cx="${px + 14}" cy="${py + 14}" r="${fontSize * 0.7}" fill="${color}"/>` +
            `<text x="${px + 14}" y="${py + 14 + fontSize * 0.35}" text-anchor="middle" fill="#fff" font-size="${fontSize}" font-weight="bold" font-family="Arial,sans-serif">${i + 1}</text>`;
        }).join('');

        const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
        const annotated = await sharp(greyBuffer)
          .composite([
            ...colorPatches,
            { input: Buffer.from(svg), left: 0, top: 0 },
          ])
          .webp({ quality: 80 })
          .toBuffer();

        fs.writeFileSync(path.join(sessionDir, `${imgIdx}_annotated.webp`), annotated);

        // ── Debug copy: save annotated image to persistent log dir ──────────
        const _debugDir = path.join(__dirname, '../../logs/bbox-debug');
        const _debugStamp = new Date().toISOString().replace(/[:.]/g, '-');
        try { fs.writeFileSync(path.join(_debugDir, `${_debugStamp}_img${imgIdx}_annotated.webp`), annotated); } catch {}

        // 4. Generate per-item cropped previews — each shows ONLY its own box on the clean original
        for (let i = 0; i < items.length; i++) {
          const [bx, by, bw, bh] = items[i].bbox;
          const color = BBOX_COLORS[i % BBOX_COLORS.length];
          const px = Math.round(bx * w);
          const py = Math.round(by * h);
          const pw = Math.round(bw * w);
          const ph = Math.round(bh * h);
          // Debug log: what pixel coords are we actually cropping?
          require('../utils/claudeVision').bboxLog({ stage: 'crop_pixels', task: items[i].task_name, bbox_frac: [bx,by,bw,bh], img_size: [w,h], px, py, pw, ph });

          try {
            const cropped = await makeZoomCrop(imgBuffer, [bx, by, bw, bh], color);
            const globalIdx = proposals.indexOf(items[i]);
            fs.writeFileSync(path.join(sessionDir, `item_${globalIdx}.webp`), cropped);
            // Debug copy: persist crop to log dir so we can inspect it
            try {
              const safeName = (items[i].task_name || 'item').replace(/[^a-z0-9]/gi, '_').slice(0, 30);
              fs.writeFileSync(path.join(_debugDir, `${_debugStamp}_img${imgIdx}_item${i}_${safeName}.webp`), cropped);
            } catch {}
          } catch { /* skip failed crops */ }
        }
      } catch (err) {
        console.error('[BULK-DETECT] Annotate error for image ' + imgIdx + ':', err.message);
      }
    }

    // Auto-cleanup temp files after 4 hours (was 30 min; the app saves the review to disk and restores it after a crash — todo_server A13)
    setTimeout(() => {
      try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch {}
    }, 4 * 60 * 60 * 1000);

    res.json({ session_key: sessionKey, proposals, image_count: imageEntries.length });
  } catch (err) {
    console.error('[BULK-DETECT] Error:', err);
    try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch {}
    res.status(500).json({ error: 'Bulk detection failed' });
  }
});

// ── POST /api/chores/bulk-confirm — Create accepted chores with cropped images ─
router.post('/bulk-confirm', requireAuth, requireParent, async (req, res) => {
  const { session_key, items, assigned_user_id, base_units, rate_per_unit,
          is_paid_chore, pay_immediately, due_date, repeat_type, repeat_days,
          window_start, window_end, ask_on_match } = req.body;

  if (!session_key || !items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'session_key and items[] are required' });
  }
  if (!assigned_user_id) {
    return res.status(400).json({ error: 'assigned_user_id is required' });
  }

  const sessionDir = path.join(_bulkTempDir, session_key);
  // Security: verify session dir is within temp dir
  if (!sessionDir.startsWith(_bulkTempDir) || !fs.existsSync(sessionDir)) {
    return res.status(400).json({ error: 'Invalid or expired detection session' });
  }

  // Look up default assignee role for parent-chore $0 logic + push notification
  const { rows: assigneeRows } = await db.query('SELECT name, role FROM users WHERE id=$1', [assigned_user_id]);
  if (!assigneeRows.length) return res.status(400).json({ error: 'Assigned user not found' });
  const assigneeName = assigneeRows[0].name.split(' ')[0]; // first name for TTS
  const assigneeRole = assigneeRows[0].role;

  const finalPayImm = pay_immediately === true || pay_immediately === 'true';

  // Per-item user override cache — keyed by userId string.
  // Populated lazily when an item's assigned_user_id differs from the global default.
  const _userCache = {
    [String(assigned_user_id)]: {
      assigneeName,
      isParentChore: assigneeRole === 'parent' || assigneeRole === 'admin',
    },
  };
  async function getUserInfo(uid) {
    const key = String(uid);
    if (!_userCache[key]) {
      const { rows } = await db.query('SELECT name, role FROM users WHERE id=$1', [uid]);
      if (!rows.length) return _userCache[String(assigned_user_id)]; // fallback to default
      const role = rows[0].role;
      _userCache[key] = { assigneeName: rows[0].name.split(' ')[0], isParentChore: role === 'parent' || role === 'admin' };
    }
    return _userCache[key];
  }

  const parsedRepeatDays = repeat_days ? (() => { try { return JSON.parse(repeat_days); } catch { return null; } })() : null;

  const results = [];

  try {
    // Lazy existing-chores cache per user — populated on first access per userId.
    // Supports per-item assignee overrides without redundant DB queries.
    const _existingChoresCache = {};
    async function getExistingChores(uid) {
      const key = String(uid);
      if (!_existingChoresCache[key]) {
        const { rows } = await db.query(
          `SELECT id, task_name FROM chores
           WHERE assigned_user_id=$1 AND status IN ('assigned','submitted','rejected')`, [uid]
        );
        _existingChoresCache[key] = rows.map(c => ({ ...c, norm: normalize(c.task_name), obj: extractObject(c.task_name) }));
      }
      return _existingChoresCache[key];
    }

    // Strip articles + common chore verbs → just the noun/object
    const CHORE_VERBS = ['clean','clean up','clear','clear off','clear out',
      'do','wash','wipe','wipe down','pick up','put away','take out',
      'organize','sort','tidy','tidy up','sweep','mop','vacuum','scrub',
      'rinse','dry','fold','hang','hang up','throw away','throw out',
      'empty','fill','make','fix','straighten','straighten up','remove'];
    // Sort longest-first so "clean up" matches before "clean"
    CHORE_VERBS.sort((a, b) => b.length - a.length);
    const verbPattern = new RegExp('^(' + CHORE_VERBS.join('|') + ')\\b\\s*', 'i');

    function normalize(name) {
      return name.toLowerCase().replace(/\b(the|a|an|all|my|your|those|these|some)\b/g, '').replace(/\s+/g, ' ').trim();
    }
    function extractObject(name) {
      // Strip verb prefix → just the object noun(s)
      const norm = normalize(name);
      return norm.replace(verbPattern, '').trim();
    }
    function wordSet(str) {
      return new Set(str.split(/\s+/).filter(w => w.length > 1));
    }
    function wordOverlap(a, b) {
      const setA = wordSet(a);
      const setB = wordSet(b);
      if (setA.size === 0 || setB.size === 0) return 0;
      let shared = 0;
      for (const w of setA) if (setB.has(w)) shared++;
      // Overlap = shared / smaller set size
      return shared / Math.min(setA.size, setB.size);
    }

    // Noun-based matcher (utils/choreMatch.js). Returns { existing, level: 'exact'|'same_noun' } or null.
    // A different NOUN is never a match. Replaced the fuzzy matcher below on 2026-11-15: it merged
    // "blue cup" into "blue shoes" and "paper" into "paper towels" (todo_server A13).
    function findExisting(proposalName, map) {
      return choreMatch.findMatch(proposalName, map);
    }

    // LEGACY word-overlap matcher — no longer called. Kept (not deleted) pending the owner's say-so.
    function findExistingFuzzy(proposalName, map) {
      const norm = normalize(proposalName);
      const obj = extractObject(proposalName);

      // 1. Exact normalized match
      const exact = map.find(c => c.norm === norm);
      if (exact) return exact;

      // 2. Object part exact match (e.g. "Clean dishes" vs "Do the dishes" → both "dishes")
      if (obj) {
        const objMatch = map.find(c => c.obj && c.obj === obj);
        if (objMatch) return objMatch;
      }

      // 3. Substring containment on object
      if (obj) {
        const sub = map.find(c => c.obj && (c.obj.includes(obj) || obj.includes(c.obj)));
        if (sub) return sub;
      }

      // 4. Word overlap ≥ 50% on object part
      if (obj) {
        const overlap = map.find(c => c.obj && wordOverlap(c.obj, obj) >= 0.5);
        if (overlap) return overlap;
      }

      return null;
    }

    // ── Ask before merging ───────────────────────────────────────────────────────
    // A card whose NOUN matches an open chore the assignee already has is a possible duplicate.
    // Clients that send ask_on_match get a 409 listing them BEFORE anything is written (no partial
    // creates); they re-send each affected item with on_match = 'merge' | 'create'.
    // Clients that don't send it never merge: the card is created. Nothing silently disappears.
    if (ask_on_match === true) {
      const conflicts = [];
      for (let idx = 0; idx < items.length; idx++) {
        const it = items[idx];
        if (it.on_match === 'merge' || it.on_match === 'create') continue;
        const uid = it.assigned_user_id ? String(it.assigned_user_id) : String(assigned_user_id);
        const nm = String(it.task_name || '').replace(/<[^>]*>/g, '').trim().slice(0, 100);
        const m = findExisting(nm, await getExistingChores(uid));
        if (m) conflicts.push({ index: idx, task_name: nm, level: m.level, existing: { id: m.existing.id, task_name: m.existing.task_name } });
      }
      if (conflicts.length) return res.status(409).json({ error: 'possible_duplicates', conflicts });
    }

    for (const item of items) {
      // Resolve per-item assignee — items can override the global default
      const effectiveUserId = item.assigned_user_id ? String(item.assigned_user_id) : String(assigned_user_id);
      const { assigneeName: itemAssigneeName, isParentChore: itemIsParentChore } = await getUserInfo(effectiveUserId);
      const itemExistingMap = await getExistingChores(effectiveUserId);

      const itemBaseUnits  = itemIsParentChore ? 0 : (parseFloat(base_units) || 1);
      const itemRate       = itemIsParentChore ? 0 : (parseFloat(rate_per_unit) || 0);
      const itemIsPaid     = itemIsParentChore ? false : (is_paid_chore === true || is_paid_chore === 'true');
      const itemUnpaidReason = itemIsParentChore ? 'Parent Chore' : null;

      let taskName = String(item.task_name || 'Untitled task').replace(/<[^>]*>/g, '').trim().slice(0, 100);
      if (!taskName) taskName = 'Untitled task';
      const notes = String(item.notes || '').replace(/<[^>]*>/g, '').trim().slice(0, 500);
      let bbox = [0, 0, 1, 1];
      if (Array.isArray(item.bbox) && item.bbox.length === 4) {
        bbox = item.bbox.map(v => Math.max(0, Math.min(1, parseFloat(v) || 0)));
      }
      const altImageIndices = Array.isArray(item.alt_image_indices)
        ? item.alt_image_indices.map(Number).filter(n => !isNaN(n))
        : [];

      // Read the temp source image
      const tempFile = path.join(sessionDir, `${item.image_index}.webp`);
      if (!fs.existsSync(tempFile)) continue;
      const imgBuffer = fs.readFileSync(tempFile);

      // Check for existing chore with matching name for this item's assignee
      // Merge ONLY when the client asked and the user chose 'merge'. Otherwise always create.
      const matchRes = findExisting(taskName, itemExistingMap);
      const existing = (matchRes && item.on_match === 'merge') ? matchRes.existing : null;

      // Build the framed crop (B&W padded margin + color bbox + bright outline).
      // Palette rotates per chore id so each kid's board has varied colors.
      // For merge path, use existing chore id; for new chore, paletteSeed is the
      // pre-insert results.length (stable within batch, rotated post-insert below).
      async function buildFramed(paletteIdx) {
        try {
          return await makeZoomCrop(imgBuffer, bbox, paletteColour(paletteIdx));
        } catch (cropErr) {
          console.error('[BULK-CONFIRM] Framed crop failed, using full image:', cropErr.message);
          return imgBuffer;
        }
      }

      // Helper: save an alt-angle image for an already-identified choreId
      // Owner rule (2026-11-08): a chore keeps ONLY its own crop and that crop's original photo,
      // not every other photo from the batch. Set BULK_STACK_IMAGES=true to restore stacking.
      const STACK = process.env.BULK_STACK_IMAGES === 'true';
      async function saveAltImages(choreId) {
        if (!STACK) return;
        for (const altIdx of altImageIndices) {
          const altFile = path.join(sessionDir, `${altIdx}.webp`);
          if (!fs.existsSync(altFile)) continue;
          const altBuf = fs.readFileSync(altFile);
          const altPath = await saveImage(altBuf, choreId, 'reference', 'bulk_alt.webp');
          await db.query(
            `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename, sort_order)
             VALUES ($1,$2,'reference',$3,'bulk_alt.webp', 201)`,
            [choreId, altPath, req.user.id]
          );
        }
      }

      if (existing) {
        // ── MERGE: add images to existing chore ──
        const choreId = existing.id;
        let imgPath = null; // declared out here: the result below reads it even when STACK is off (was a ReferenceError -> 500)
        if (STACK) {
          const croppedBuffer = await buildFramed(choreId);

          imgPath = await saveImage(croppedBuffer, choreId, 'reference', 'bulk_crop.webp');
          await db.query(
            `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename, bbox)
             VALUES ($1,$2,'reference',$3,'bulk_crop.webp',$4)`,
            [choreId, imgPath, req.user.id, JSON.stringify(bbox)]
          );

          const fullPath = await saveBoxedScene(imgBuffer, choreId, bbox, paletteColour(choreId));
          await db.query(
            `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename, sort_order)
             VALUES ($1,$2,'reference',$3,'bulk_full_boxed.webp', 200)`,
            [choreId, fullPath, req.user.id]
          );
        }

        await saveAltImages(choreId);

        if (notes) {
          await db.query(
            `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,'comment')`,
            [choreId, req.user.id, notes]
          );
        }

        await logAction(choreId, req.user.id, req.user.name, 'updated', `Image added via bulk detection (matched "${existing.task_name}")`);

        // Pre-cache TTS — full script with chore name + user + payment
        precacheChore({ id: choreId, ai_assisted: existing.ai_assisted }, buildChoreTtsScript({
          taskName: existing.task_name, assignedName: itemAssigneeName,
          dueDate: due_date, repeatType: repeat_type, windowStart: window_start, windowEnd: window_end,
          isPaid: itemIsPaid, paymentAmount: itemBaseUnits * itemRate,
        }), { variants: 1 }).catch(e => console.error('[tts bulk-merge]', e.message));
        if (notes) {
          const _bmNotesScript = buildNotesTtsScript({ userNotes: null, aiNotes: notes });
          if (_bmNotesScript) precacheChore({ id: choreId, ai_assisted: existing.ai_assisted }, _bmNotesScript).catch(e => console.error('[tts bulk-merge notes]', e.message));
        }

        results.push({
          id: choreId,
          task_name: existing.task_name,
          notes,
          bbox,
          image_index: item.image_index,
          image_path: imgPath,
          merged: true,
        });
      } else {
        // ── CREATE: new chore ──
        // [Hyrum_claude BEGIN 2026-04-09T15:00]
        const _bulkPhrase = pickSubmitPhrase();
        // [Hyrum_claude END 2026-04-09T15:00]
        const { rows: [chore] } = await db.query(
          `INSERT INTO chores
             (task_name, assigned_user_id, created_by_user_id,
              base_units, rate_per_unit, is_paid_chore, pay_immediately, unpaid_reason,
              due_date, repeat_type, repeat_days,
              window_start, window_end, submit_phrase_text, submit_phrase_idx, ai_assisted, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE,'assigned')
           RETURNING *`,
          [
            taskName, effectiveUserId, req.user.id,
            itemBaseUnits, itemRate, itemIsPaid, finalPayImm, itemUnpaidReason,
            due_date || null, repeat_type || 'none', parsedRepeatDays,
            window_start || null, window_end || null,
            // [Hyrum_claude BEGIN 2026-04-09T15:00]
            _bulkPhrase ? _bulkPhrase.text : null,
            _bulkPhrase ? _bulkPhrase.idx  : null,
            // [Hyrum_claude END 2026-04-09T15:00]
          ]
        );

        const croppedBuffer = await buildFramed(chore.id);
        const imgPath = await saveImage(croppedBuffer, chore.id, 'reference', 'bulk_crop.webp');
        await db.query(
          `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename, bbox)
           VALUES ($1,$2,'reference',$3,'bulk_crop.webp',$4)`,
          [chore.id, imgPath, req.user.id, JSON.stringify(bbox)]
        );

        const fullPath = await saveBoxedScene(imgBuffer, chore.id, bbox, paletteColour(chore.id));
        await db.query(
          `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename, sort_order)
           VALUES ($1,$2,'reference',$3,'bulk_full_boxed.webp', 200)`,
          [chore.id, fullPath, req.user.id]
        );

        await saveAltImages(chore.id);
        if (isTrue(req.body.skip_ai_review)) await db.query('UPDATE chores SET skip_ai_review=TRUE WHERE id=$1', [chore.id]);

        if (notes) {
          await db.query(
            `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,'comment')`,
            [chore.id, req.user.id, notes]
          );
        }

        await logAction(chore.id, req.user.id, req.user.name, 'created', 'Bulk-created via image detection');

        // Pre-cache TTS — full script: chore name + user + schedule + payment + notes
        const ttsVars = (repeat_type && repeat_type !== 'none') ? 10 : 1;
        precacheChore(chore, buildChoreTtsScript({
          taskName, assignedName: itemAssigneeName,
          dueDate: due_date, repeatType: repeat_type, windowStart: window_start, windowEnd: window_end,
          isPaid: itemIsPaid, paymentAmount: itemBaseUnits * itemRate,
        }), { variants: ttsVars }).catch(e => console.error('[tts bulk-confirm]', e.message));
        maybeCatchaComment(chore, { force: catchaRequested(req) });
        if (notes) {
          const _bcNotesScript = buildNotesTtsScript({ userNotes: null, aiNotes: notes });
          if (_bcNotesScript) precacheChore(chore, _bcNotesScript).catch(e => console.error('[tts bulk-confirm notes]', e.message));
        }
        // [Hyrum_claude BEGIN 2026-04-09T15:00]
        if (_bulkPhrase) touchSubmitPhrase(_bulkPhrase).catch(e => console.error('[submit-phrase bulk]', e.message));
        // [Hyrum_claude END 2026-04-09T15:00]

        // (2026-11-15) Cards created earlier in THIS batch are deliberately NOT added to the match list.
        // They used to be, so two similar chores from one photo collapsed into one. Duplicate angles
        // are already flagged at detect time (duplicate_of / alt_image_indices).

        results.push({
          id: chore.id,
          task_name: chore.task_name,
          notes,
          bbox,
          image_index: item.image_index,
          image_path: imgPath,
          merged: false,
        });
      }
    }

    // Notify assigned child — one summary push for the whole batch (not per-chore spam)
    // Only fires for child assignees; parents/admins don't need a push for their own bulk creates.
    if (assigneeRole === 'child') {
      const newCount = results.filter(r => !r.merged).length;
      if (newCount > 0) {
        const body = newCount === 1
          ? `"${results.find(r => !r.merged).task_name}" was just added to your board`
          : `${newCount} new chores were just added to your board`;
        sendNotificationToUser(assigned_user_id, {
          title: newCount === 1 ? 'New Chore Assigned' : `${newCount} New Chores Assigned`,
          body,
          tag: 'bulk-chore-assigned',
          data: { type: 'chore_assigned' },
        }).catch(e => console.warn('[BULK-CONFIRM] push notify failed:', e.message));
      }
    }

    // Cleanup temp files
    try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch {}

    res.json(results);
  } catch (err) {
    console.error('[BULK-CONFIRM] Error:', err);
    res.status(500).json({ error: 'Bulk confirm failed' });
  }
});

// ── GET /api/chores/repeating ────────────────────────────────────────────────
// Returns all repeating chore template roots with next-spawn date for parent view.
router.get('/repeating', requireAuth, requireParent, async (req, res) => {
  try {
    const { computeNextDue } = require('../jobs/payments');

    // Fetch all repeating roots (one per DOW chain for multi-day weekly)
    const { rows } = await db.query(
      `SELECT c.*, u.name AS assigned_user_name,
              (SELECT status FROM chores child
                WHERE child.parent_chore_id = c.id
                  AND child.status NOT IN ('paid','deleted')
                ORDER BY child.due_date DESC LIMIT 1) AS active_child_status,
              (SELECT due_date FROM chores child
                WHERE child.parent_chore_id = c.id
                  AND child.status NOT IN ('paid','deleted')
                ORDER BY child.due_date DESC LIMIT 1) AS active_child_due
         FROM chores c
         JOIN users u ON u.id = c.assigned_user_id
        WHERE c.repeat_type <> 'none'
          AND c.parent_chore_id IS NULL
          AND c.status <> 'deleted'
          AND c.repeat_stopped_at IS NULL
        ORDER BY u.name, c.task_name`
    );

    // Group by series_id — the single source of truth for "these rows are the same
    // chore" (migration 022). A multi-day weekly chore is one root chain per weekday,
    // all sharing one series_id, and they merge into a single entry here.
    //
    // ⚠️ This grouped by `${assigned_user_id}||${task_name}||${repeat_type}` until
    // 2026-08-15 — a surviving instance of the string-match family derivation that
    // migration 022 was written to eliminate. It disagreed with weeklyFamilyDayMap()
    // thirty lines up in this same file, which already used series_id. Renaming a
    // chore, or reassigning it, split one family into two in this view.
    // Never re-derive a chore family from task_name. See CLAUDE.md.
    const now = config.getNow();
    const groups = new Map();

    for (const r of rows) {
      const key = r.series_id;
      const nextDue = computeNextDue(r);

      if (!groups.has(key)) {
        groups.set(key, {
          // S4a: ids so a client can open the edit screen. `id` = lowest root id of
          // the series (any root works with POST /:id/replace scope=all).
          id: r.id,
          series_id: r.series_id,
          assigned_user_id: r.assigned_user_id,
          root_ids: [],
          task_name: r.task_name,
          assigned_user_name: r.assigned_user_name,
          repeat_type: r.repeat_type,
          repeat_days: [],          // merged below
          repeat_day_of_month: r.repeat_day_of_month,
          repeat_interval: r.repeat_interval,
          window_start: r.window_start,
          window_end: r.window_end,
          is_paid_chore: r.is_paid_chore,
          // Track across chains: earliest future spawn, any active child status
          next_spawn_date: null,
          active_child_statuses: [],
          is_stale: false,
        });
      }

      const g = groups.get(key);
      g.root_ids.push(r.id);

      // Merge repeat_days (each chain carries its single DOW)
      if (Array.isArray(r.repeat_days)) {
        for (const d of r.repeat_days) {
          if (!g.repeat_days.includes(d)) g.repeat_days.push(d);
        }
      }

      // Earliest upcoming spawn across all chains in this series
      if (nextDue) {
        if (nextDue >= now) {
          if (!g.next_spawn_date || nextDue < new Date(g.next_spawn_date)) {
            g.next_spawn_date = nextDue.toISOString();
          }
        } else {
          // Remember a chain is behind; the series is only stale if NO chain has an
          // upcoming spawn (resolved after the loop). Flagging on ANY stale chain
          // showed ⚠️ on multi-weekday chores whose other days were fine.
          g._sawStale = true;
        }
      }

      // Collect distinct non-idle child statuses
      if (r.active_child_status && !g.active_child_statuses.includes(r.active_child_status)) {
        g.active_child_statuses.push(r.active_child_status);
      }
    }

    const result = [...groups.values()].map(g => {
      g.repeat_days.sort((a, b) => a - b);
      g.is_stale = !!g._sawStale && !g.next_spawn_date;
      delete g._sawStale;
      return g;
    });

    res.json(result);
  } catch (err) {
    console.error('[chores] GET /repeating error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/chores/:id ──────────────────────────────────────────────────────
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT c.*,
              u.name AS assigned_user_name, u.avatar_color AS assigned_user_color,
              cb.name AS created_by_name, c.ai_assisted,
              -- AI-created chores are "assigned" by a character (Timber or Grandpa, stable per chore), never by the parent.
              CASE WHEN c.ai_assisted THEN (${ASSIGN().name}) ELSE cb.name END AS assigner_name,
              CASE WHEN c.ai_assisted THEN (${ASSIGN().id}) END AS assigner_character,
              CASE WHEN c.ai_assisted THEN (${ASSIGN().image}) END AS assigner_image,
              COALESCE((SELECT json_agg(ci ORDER BY ci.sort_order ASC, ci.created_at ASC)
                          FROM chore_images ci WHERE ci.chore_id = c.id), '[]'::json) AS images,
              COALESCE((SELECT json_agg(to_jsonb(cn) || jsonb_build_object('author_name', CASE WHEN cn.note_type = 'character_comment' THEN COALESCE((cn.note_text::jsonb)->>'name', 'Catcha') ELSE (SELECT name FROM users WHERE id = cn.user_id) END) || jsonb_build_object('read_by', CASE WHEN cn.note_type = 'character_comment' THEN NULL ELSE ${NOTE_READER()} END) ORDER BY cn.created_at)
                          FROM chore_notes cn WHERE cn.chore_id = c.id), '[]'::json) AS notes,
              COALESCE((SELECT json_agg(al ORDER BY al.created_at)
                          FROM audit_log al WHERE al.chore_id = c.id), '[]'::json) AS history
         FROM chores c
         JOIN users u  ON u.id  = c.assigned_user_id
         JOIN users cb ON cb.id = c.created_by_user_id
        WHERE c.id = $1`,
      [req.params.id]
    );

    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    // deleted chores are gone — nobody can open them
    if (chore.status === 'deleted') return res.status(404).json({ error: 'Chore not found' });

    // children can only see their own chores
    if (req.user.role === 'child' && chore.assigned_user_id !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Log "viewed" for everyone
    await logAction(chore.id, req.user.id, req.user.name, 'viewed', 'Viewed Chore');

    // Attach prerequisites (template + instance-level, one level of nested sub-prereqs)
    const templateId = chore.parent_chore_id ?? chore.id;
    const { rows: prereqRows } = await db.query(`
      SELECT DISTINCT cp.required_chore_id,
             rc.task_name, rc.status, rc.due_date, rc.repeat_type,
             rc.assigned_user_id
      FROM chore_prerequisites cp
      JOIN chores rc ON rc.id = cp.required_chore_id
      WHERE rc.deleted_at IS NULL
        AND (cp.chore_id = $1 OR cp.chore_id = $2
         OR cp.chore_id IN (SELECT id FROM chores WHERE series_id = $3))
    `, [templateId, chore.id, chore.series_id]);

    // Dedupe by task_name so multi-day prereqs (e.g. Shower with 3 weekday templates)
    // show as ONE entry. Also schedule-aware: hide prereqs whose schedule excludes
    // this chore's due_date ("I'm single today").
    const { scheduleIncludes: prereqScheduleIncludes } = require('../jobs/spawnerOverhaul');
    const byName = new Map();
    for (const pr of prereqRows) {
      const isRepeating = pr.repeat_type && pr.repeat_type !== 'none';
      // Skip rows whose schedule says "not today"
      if (isRepeating && chore.due_date && !prereqScheduleIncludes(pr, new Date(chore.due_date))) {
        continue;
      }
      let instance = pr;
      if (isRepeating && chore.due_date) {
        // Series-scoped (migration 022) so a multi-day prereq resolves on EVERY
        // weekday, not just the one chain the link happens to point at.
        const { rows: instRows } = await db.query(`
          SELECT id, task_name, status, due_date FROM chores
          WHERE series_id = (SELECT series_id FROM chores WHERE id = $1)
            AND assigned_user_id = $2
            AND due_date::date = $3::date
          ORDER BY due_date DESC LIMIT 1
        `, [pr.required_chore_id, chore.assigned_user_id, chore.due_date]);
        if (instRows.length) instance = { ...pr, ...instRows[0] };
      }
      // Dedupe — keep the most-progressed status (paid > approved > submitted > assigned > other)
      const rank = { paid:5, approved:4, submitted:3, assigned:2 };
      const prev = byName.get(pr.task_name);
      if (!prev || (rank[instance.status] || 1) > (rank[prev.status] || 1)) {
        byName.set(pr.task_name, instance);
      }
    }
    const prerequisites = [];
    for (const [, instance] of byName) {
      // One level of nested sub-prereqs for display
      const { rows: subPrereqs } = await db.query(`
        SELECT rc2.id, rc2.task_name, rc2.status FROM chore_prerequisites cp2
        JOIN chores rc2 ON rc2.id = cp2.required_chore_id
        WHERE rc2.deleted_at IS NULL
          AND cp2.chore_id = $1
      `, [instance.required_chore_id || instance.id]);
      prerequisites.push({ ...instance, sub_prereqs: subPrereqs });
    }
    chore.prerequisites = prerequisites;

    if (chore.submit_phrase_text) {
      const { audioExists, audioUrl } = require('./tts');
      chore.submit_phrase_ready = audioExists(chore.submit_phrase_text);
      chore.submit_phrase_url   = chore.submit_phrase_ready ? audioUrl(chore.submit_phrase_text) : null;
    } else {
      chore.submit_phrase_ready = false;
      chore.submit_phrase_url   = null;
    }
    await require('../utils/catchaSubmit').applySubmitVoice(db, [chore]);
    applyNoteVoice([chore]);
    require('../utils/characterAccess').applyToChores([chore]);

    // Build canonical task_audio_url + task_audio_text so detail view stays in sync
    if (require('./tts').ttsAvailable()) {
      const { audioExists, audioUrl } = require('./tts');
      const { rows: assigneeRows } = await db.query('SELECT name FROM users WHERE id=$1', [chore.assigned_user_id]);
      const assignedName = assigneeRows.length ? assigneeRows[0].name.split(' ')[0] : '';
      const taskNotesText = (chore.notes || [])
        .filter(n => n.note_type === 'task' && n.note_text)
        .map(n => n.note_text.trim())
        .join('. ');
      const prereqNames = Array.from(new Set((chore.prerequisites || []).map(p => p.task_name).filter(Boolean)));
      const script = buildChoreTtsScript({
        taskName: chore.task_name,
        assignedName,
        dueDate: chore.due_date,
        repeatType: chore.repeat_type,
        windowStart: chore.window_start,
        windowEnd: chore.window_end,
        isPaid: chore.is_paid_chore,
        paymentAmount: Number(chore.adjusted_units || chore.base_units) * Number(chore.rate_per_unit),
        prerequisiteNames: prereqNames,
      });
      chore.task_audio_url = choreAudioUrl(chore, script);
      chore.task_audio_text = script;
      const notesScript = buildNotesTtsScript({ userNotes: taskNotesText || null, aiNotes: null });
      chore.notes_audio_url  = choreAudioUrl(chore, notesScript);
      chore.notes_audio_text = notesScript;
    }
    attachDerived([chore]);

    res.json(chore);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores  (parent creates) ──────────────────────────────────────
router.post('/', requireAuth, requireParent, upload.array('images', 21), async (req, res) => {
  const {
    task_name, assigned_user_id, notes, nag_interval_minutes, nag_escalate,
    due_date, base_units, rate_per_unit,
    is_paid_chore, unpaid_reason, pay_immediately,
    repeat_type, repeat_days, repeat_day_of_month, repeat_time, repeat_interval,
    deadline_enforced, auto_remove_days,
    notification_message,
    window_start, window_end,
    require_proof,
    predefined_chore_id, confirm_school, late_unpaid, skip_ai_review,
  } = req.body;

  if (!task_name || !assigned_user_id)
    return res.status(400).json({ error: 'task_name and assigned_user_id are required' });

  // Optional template link (e.g. a parent creating from the predefined list).
  let predefinedId = null;
  if (predefined_chore_id !== undefined && predefined_chore_id !== null && predefined_chore_id !== '') {
    predefinedId = parseInt(predefined_chore_id, 10);
    if (isNaN(predefinedId)) return res.status(400).json({ error: 'predefined_chore_id must be an integer' });
    const { rowCount } = await db.query('SELECT 1 FROM predefined_chores WHERE id=$1', [predefinedId]);
    if (!rowCount) return res.status(400).json({ error: 'predefined_chore_id not found' });
  }

  const _rd = parseJsonField(repeat_days, 'repeat_days', res);
  if (!_rd.ok) return;
  const parsedRepeatDays0 = _rd.value;

  // Look up the assignee's role + name — parent/admin chores are never paid; kiosk cannot be assigned
  const { rows: assigneeRows } = await db.query('SELECT name, role FROM users WHERE id=$1', [assigned_user_id]);
  const assigneeRole = assigneeRows.length ? assigneeRows[0].role : 'child';
  if (assigneeRole === 'kiosk') return res.status(400).json({ error: 'Kiosk users cannot be assigned chores' });
  const isParentChore = assigneeRole === 'parent' || assigneeRole === 'admin';

  // Force zero payment for parent/admin chores and unpaid chores
  const isPaid = isParentChore ? false : (is_paid_chore !== 'false' && is_paid_chore !== false);
  const effectiveBaseUnits    = isParentChore ? 0 : (base_units   !== undefined && base_units   !== '' ? parseFloat(base_units)   : 1);
  const effectiveRatePerUnit  = (isParentChore || !isPaid) ? 0 : (rate_per_unit !== undefined && rate_per_unit !== '' ? parseFloat(rate_per_unit) : 0);
  const effectiveUnpaidReason = isParentChore ? 'Parent Chore' : (unpaid_reason || null);

  if (!isParentChore && !isPaid && (!unpaid_reason || unpaid_reason.trim().length < config.MIN_UNPAID_REASON_LENGTH)) {
    return res.status(400).json({
      error: `Unpaid reason must be at least ${config.MIN_UNPAID_REASON_LENGTH} characters`,
    });
  }

  // School-time double confirm: any ring time (due, reminders) inside the child's
  // school windows needs confirm_school=true. Clients show the double confirm.
  if (assigneeRole === 'child' && due_date && !(confirm_school === true || confirm_school === 'true')) {
    try {
      const _rm = parseJsonField(req.body.reminders, 'reminders', res);
      if (!_rm.ok) return;
      const rings = [new Date(due_date), ...resolveReminderTimes(_rm.value, due_date).map(x => x.remindAt)];
      const hits = await schoolConflicts(assigned_user_id, rings);
      if (hits.length) {
        return res.status(409).json({
          error: 'This will go off during school hours',
          school_conflict: true,
          times: hits.map(d => d.toISOString()),
        });
      }
    } catch (e) { console.error('[school-conflict]', e.message); }
  }

  try {
    // Idempotency guard — reject duplicate create within 5s window for same
    // creator+assignee+task_name+repeat_type+repeat_days. Prevents the double-template
    // root cause behind the 2026-04-25 School-chore duplication (two spawner runs
    // 3s apart found nothing under their own template ID and inserted a full week each).
    const _rdJson = JSON.stringify(parsedRepeatDays0 || null);
    const dupCheck = await db.query(
      `SELECT id FROM chores
        WHERE created_by_user_id=$1
          AND assigned_user_id=$2
          AND task_name=$3
          AND COALESCE(repeat_type,'none')=COALESCE($4,'none')
          AND COALESCE(repeat_days::text,'null')=COALESCE($5,'null')
          AND created_at > NOW() - INTERVAL '5 seconds'
        LIMIT 1`,
      [req.user.id, assigned_user_id, task_name.trim(), repeat_type || 'none', _rdJson]
    );
    if (dupCheck.rows.length) {
      return res.status(409).json({
        error: 'Duplicate create within 5s window',
        existing_chore_id: dupCheck.rows[0].id,
      });
    }

    // [Hyrum_claude BEGIN 2026-04-09T15:00]
    const _postPhrase = pickSubmitPhrase();
    // [Hyrum_claude END 2026-04-09T15:00]
    // Insert chore
    const { rows } = await db.query(
      `INSERT INTO chores
         (task_name, assigned_user_id, created_by_user_id,
          base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
          due_date, deadline_enforced, auto_remove_days,
          repeat_type, repeat_days, repeat_day_of_month, repeat_time, repeat_interval,
          window_start, window_end, submit_phrase_text, submit_phrase_idx, require_proof, nag_interval_minutes, nag_escalate, predefined_chore_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,'assigned')
       RETURNING *`,
      [
        task_name.trim(),
        assigned_user_id,
        req.user.id,
        effectiveBaseUnits,
        effectiveRatePerUnit,
        isPaid,
        effectiveUnpaidReason,
        isParentChore ? false : (pay_immediately === 'true' || pay_immediately === true),
        due_date || null,
        deadline_enforced === 'true' || deadline_enforced === true,
        (auto_remove_days !== undefined && auto_remove_days !== null && auto_remove_days !== '') ? parseInt(auto_remove_days) : null,
        repeat_type || 'none',
        parsedRepeatDays0,
        repeat_day_of_month ? parseInt(repeat_day_of_month) : null,
        repeat_time || null,
        parseInt(repeat_interval) || 1,
        window_start || null,
        window_end || null,
        // [Hyrum_claude BEGIN 2026-04-09T15:00]
        _postPhrase ? _postPhrase.text : null,
        _postPhrase ? _postPhrase.idx  : null,
        // [Hyrum_claude END 2026-04-09T15:00]
        require_proof === undefined ? true : (require_proof === 'true' || require_proof === true),
        parseNag(nag_interval_minutes, 60),
        parseBool(nag_escalate, false),
        predefinedId,
      ]
    );
    const chore = rows[0];

    await logAction(chore.id, req.user.id, req.user.name, 'created', 'Created Chore');
    await logAction(chore.id, req.user.id, req.user.name, 'assigned', `Assigned to user ${assigned_user_id}`);

    // Save images
    if (req.files && req.files.length) {
      for (const file of req.files) {
        const imgPath = await saveImage(file.buffer, chore.id, 'reference', file.originalname);
        await db.query(
          'INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename) VALUES ($1,$2,$3,$4,$5)',
          [chore.id, imgPath, 'reference', req.user.id, file.originalname]
        );
      }
      await logAction(chore.id, req.user.id, req.user.name, 'images_added', `Added ${req.files.length} Reference Image(s)`);
    }

    // Save notes
    if (notes && notes.trim()) {
      await db.query(
        'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
        [chore.id, req.user.id, notes.trim(), 'task']
      );
      await logAction(chore.id, req.user.id, req.user.name, 'note_added', `Added Note: "${notes.trim().slice(0, 60)}"`);
    }

    // Save reminders
    const _rem = parseJsonField(req.body.reminders, 'reminders', res);
    if (!_rem.ok) return;
    const reminders = _rem.value || [];
    if (reminders.length && chore.due_date) {
      await saveChoreReminders(chore.id, reminders, chore.due_date);
    }

    // For weekly chores with multiple days: create one sibling chore per additional weekday.
    // Each sibling is an independent repeat chain (+7 days on submit) for its own day-of-week.
    if (repeat_type === 'weekly' && due_date) {
      const parsedRepeatDays = parsedRepeatDays0 || [];
      if (parsedRepeatDays.length > 1) {
        // ⚠️ REGRESSION TRAP — fixed 3x. Must use getDay()/setDate(), NOT getUTCDay()/setUTCDate().
        // A local-tz due_date like Mon 8pm is Tue in UTC, which shifts the whole weekly schedule
        // (Mon/Thu/Fri → Tue/Fri/Sat). Keep this local.
        let baseDow = new Date(due_date).getDay(); // 0=Sun..6=Sat (local tz)
        let effectiveDue = due_date;

        // If the chosen due_date doesn't land on a selected day, snap the main chore forward
        // to the nearest selected day so it isn't an orphaned off-schedule chain.
        if (!parsedRepeatDays.includes(baseDow)) {
          const nearestDay = parsedRepeatDays.reduce((best, day) => {
            const dBest = (best - baseDow + 7) % 7 || 7;
            const dDay  = (day  - baseDow + 7) % 7 || 7;
            return dDay < dBest ? day : best;
          });
          const snapDiff = (nearestDay - baseDow + 7) % 7;
          const snapped = new Date(due_date);
          snapped.setDate(snapped.getDate() + snapDiff);
          effectiveDue = snapped;
          baseDow = nearestDay;
          await db.query(
            'UPDATE chores SET due_date=$1, repeat_days=$2, updated_at=NOW() WHERE id=$3',
            [snapped, [nearestDay], chore.id]
          );
        }

        const mainImages = (await db.query(
          'SELECT * FROM chore_images WHERE chore_id=$1 ORDER BY sort_order ASC, created_at ASC',
          [chore.id]
        )).rows;

        for (const day of parsedRepeatDays) {
          if (day === baseDow) continue; // main chore already covers this day

          const diff = (day - baseDow + 7) % 7;
          const dayDue = new Date(effectiveDue);
          dayDue.setDate(dayDue.getDate() + diff);

          const { rows: [sibling] } = await db.query(
            `INSERT INTO chores
               (task_name, assigned_user_id, created_by_user_id,
                base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
                due_date, deadline_enforced, auto_remove_days,
                repeat_type, repeat_days, repeat_day_of_month, repeat_time, repeat_interval,
                window_start, window_end, series_id, nag_interval_minutes, nag_escalate, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'assigned')
             RETURNING *`,
            [
              task_name.trim(), assigned_user_id, req.user.id,
              effectiveBaseUnits, effectiveRatePerUnit, isPaid, effectiveUnpaidReason,
              isParentChore ? false : (pay_immediately === 'true' || pay_immediately === true),
              dayDue, deadline_enforced === 'true' || deadline_enforced === true,
              (auto_remove_days !== undefined && auto_remove_days !== null && auto_remove_days !== '') ? parseInt(auto_remove_days) : null,
              'weekly', [day], null, repeat_time || null, parseInt(repeat_interval) || 1,
              window_start || null, window_end || null,
              // Sibling weekday chains join the main chore's series — they are the
              // SAME recurring chore, not a new one.
              chore.series_id,
              chore.nag_interval_minutes,
              chore.nag_escalate,
            ]
          );

          await logAction(sibling.id, req.user.id, req.user.name, 'created', 'Created Chore');
          await logAction(sibling.id, req.user.id, req.user.name, 'assigned', `Assigned to user ${assigned_user_id}`);

          // Share reference images — siblings point to the same files (stored under main chore's dir)
          for (const img of mainImages) {
            await db.query(
              'INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename, sort_order) VALUES ($1,$2,$3,$4,$5,$6)',
              [sibling.id, img.image_path, img.image_type, img.uploaded_by, img.original_filename, img.sort_order]
            );
          }

          if (notes && notes.trim()) {
            await db.query(
              'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
              [sibling.id, req.user.id, notes.trim(), 'task']
            );
          }

          if (reminders.length && sibling.due_date) {
            await saveChoreReminders(sibling.id, reminders, sibling.due_date);
          }
        }

        // Normalize main chore to single-day chain so spawnNextInstance
        // doesn't try to re-spawn all siblings again on submit.
        await db.query(
          'UPDATE chores SET repeat_days=$1, updated_at=NOW() WHERE id=$2',
          [[baseDow], chore.id]
        );
      }
    }

    // Per-chore toggle: a submit after the window end on the due day pays $0.
    if (!isParentChore && (late_unpaid === true || late_unpaid === 'true' || late_unpaid === '1')) {
      await db.query('UPDATE chores SET late_unpaid=TRUE WHERE series_id=$1', [chore.series_id]);
      chore.late_unpaid = true;
    }

    if (isTrue(skip_ai_review)) {
      await db.query('UPDATE chores SET skip_ai_review=TRUE WHERE series_id=$1', [chore.series_id]);
      chore.skip_ai_review = true;
    }

    // Save prerequisites (linked chores)
    const _prereqs = parseJsonField(req.body.prerequisite_chore_ids, 'prerequisite_chore_ids', res);
    if (!_prereqs.ok) return;
    const prereqIds = (_prereqs.value || []).map(Number).filter(id => id && id !== chore.id);
    if (prereqIds.length) {
      // Validate: no circular refs, rule checks
      const { rows: prereqChores } = await db.query(
        'SELECT id, repeat_type, due_date FROM chores WHERE id = ANY($1)',
        [prereqIds]
      );
      const isRepeating = chore.repeat_type && chore.repeat_type !== 'none';
      for (const pc of prereqChores) {
        const pcRepeating = pc.repeat_type && pc.repeat_type !== 'none';
        if (isRepeating && !pcRepeating) {
          return res.status(400).json({ error: 'Repeating chores can only require other repeating chores' });
        }
        // Note: same-due-date validation removed 2026-04-25. The previous check compared
        // template seed due_dates which are meaningless for repeating chores (instances
        // rotate daily/weekly). Schedule alignment is handled at runtime by the approval
        // gate (line ~1665) which finds the matching-date sibling instance.
      }
      // Check for circular refs (is this chore a prerequisite of any of the prereqs?)
      const { rows: circularCheck } = await db.query(
        'SELECT 1 FROM chore_prerequisites WHERE chore_id = ANY($1) AND required_chore_id = $2 LIMIT 1',
        [prereqIds, chore.id]
      );
      if (circularCheck.length) {
        return res.status(400).json({ error: 'Circular prerequisite reference detected' });
      }
      // Link to every weekday chain of this chore (just itself if not multi-day
      // weekly), matching each weekday to the SAME weekday of a multi-day prereq.
      const choreFamily = repeat_type === 'weekly'
        ? Array.from((await weeklyFamilyDayMap(chore.series_id)).entries())
            .map(([day, id]) => ({ id, day }))
        : [{ id: chore.id, day: null }];
      await linkPrereqsDayAware(choreFamily, prereqIds);
      // Recompute due_date to max of all prerequisites
      if (prereqChores.length) {
        const maxPrereqDate = prereqChores
          .filter(pc => pc.due_date)
          .reduce((max, pc) => {
            const d = new Date(pc.due_date);
            return d > max ? d : max;
          }, new Date(chore.due_date || 0));
        if (chore.due_date && maxPrereqDate > new Date(chore.due_date)) {
          await db.query('UPDATE chores SET due_date=$1, updated_at=NOW() WHERE id=$2',
            [maxPrereqDate, chore.id]);
        }
      }
      await logAction(chore.id, req.user.id, req.user.name, 'prerequisites_set',
        `Required chores: ${prereqChores.map(c => c.id).join(', ')}`);
    }

    // Create bank balance row if missing for assigned child
    await db.query(
      'INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING',
      [assigned_user_id]
    );

    // Notify assigned child
    const { rows: assigneeRows } = await db.query('SELECT * FROM users WHERE id=$1', [assigned_user_id]);
    if (assigneeRows.length && assigneeRows[0].role === 'child') {
      await sendNotificationToUser(assigned_user_id, {
        title: `New Chore: ${task_name}`,
        body: `${task_name}${due_date ? ` - Due ${new Date(due_date).toLocaleDateString()}` : ''} - Pay: ${config.CURRENCY_SYMBOL}${(effectiveBaseUnits * effectiveRatePerUnit).toFixed(2)}`,
        tag: `chore-assigned-${chore.id}`,
        data: { choreId: chore.id, type: 'chore_assigned' },
      });
    }

    // Pre-cache TTS — full script: chore name + user + schedule + payment + notes + prereqs
    const assigneeName = assigneeRows.length ? assigneeRows[0].name.split(' ')[0] : 'Unknown';
    const ttsVariants  = (chore.repeat_type && chore.repeat_type !== 'none') ? 10 : 1;
    // Get prereq names for TTS script
    let prereqNamesForTts = null;
    if (prereqIds && prereqIds.length) {
      const { rows: pnRows } = await db.query('SELECT task_name FROM chores WHERE id = ANY($1)', [prereqIds]);
      prereqNamesForTts = pnRows.map(r => r.task_name);
    }
    precacheChore(chore, buildChoreTtsScript({
      taskName: chore.task_name.trim(), assignedName: assigneeName,
      dueDate: chore.due_date, repeatType: chore.repeat_type,
      windowStart: chore.window_start, windowEnd: chore.window_end,
      isPaid: chore.is_paid_chore, paymentAmount: (effectiveBaseUnits * effectiveRatePerUnit),
      prerequisiteNames: prereqNamesForTts,
    }), { variants: ttsVariants }).catch(e =>
      console.error('[tts pre-cache]', e.message)
    );
    maybeCatchaComment(chore, { force: catchaRequested(req) });
    const _notesScript = buildNotesTtsScript({ userNotes: notes?.trim() || null, aiNotes: null });
    if (_notesScript) precacheChore(chore, _notesScript).catch(e => console.error('[tts notes pre-cache]', e.message));
    // [Hyrum_claude BEGIN 2026-04-09T15:00]
    if (_postPhrase) touchSubmitPhrase(_postPhrase).catch(e => console.error('[submit-phrase post]', e.message));
    // [Hyrum_claude END 2026-04-09T15:00]

    res.status(201).json(chore);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/predefined  (child self-assigns predefined) ─────────────
router.post('/predefined', requireAuth, blockKiosk, upload.array('images', 50), async (req, res) => {
  const { predefined_id, units } = req.body;
  if (!predefined_id) return res.status(400).json({ error: 'predefined_id required' });
  if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'At least one proof photo is required' });

  try {
    const { rows: pd } = await db.query('SELECT * FROM predefined_chores WHERE id=$1 AND is_active=TRUE', [predefined_id]);
    if (!pd.length) return res.status(404).json({ error: 'Predefined chore not found' });
    const template = pd[0];

    const actualUnits = template.advanced_pay ? (parseFloat(units) || 1) : template.base_units;

    // Find an admin or first parent to be "created_by"
    const { rows: parents } = await db.query("SELECT id FROM users WHERE role IN ('admin','parent') ORDER BY id LIMIT 1");
    const createdBy = parents.length ? parents[0].id : req.user.id;

    // [Hyrum_claude BEGIN 2026-04-09T15:20]
    const _predefPhrase = pickSubmitPhrase();
    // [Hyrum_claude END 2026-04-09T15:20]
    const { rows } = await db.query(
      `INSERT INTO chores
         (task_name, assigned_user_id, created_by_user_id, predefined_chore_id,
          base_units, rate_per_unit, is_paid_chore, pay_immediately,
          submit_phrase_text, submit_phrase_idx, status)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$8,$9,'submitted')
       RETURNING *`,
      [
        `Extra: ${template.task_name}`,
        req.user.id,
        createdBy,
        template.id,
        actualUnits,
        template.rate_per_unit,
        template.pay_immediately,
        // [Hyrum_claude BEGIN 2026-04-09T15:20]
        _predefPhrase ? _predefPhrase.text : null,
        _predefPhrase ? _predefPhrase.idx  : null,
        // [Hyrum_claude END 2026-04-09T15:20]
      ]
    );
    const chore = rows[0];
    // [Hyrum_claude BEGIN 2026-04-09T15:20]
    if (_predefPhrase) touchSubmitPhrase(_predefPhrase).catch(e => console.error('[submit-phrase predef]', e.message));
    // [Hyrum_claude END 2026-04-09T15:20]
    await db.query('UPDATE chores SET submitted_at=NOW() WHERE id=$1', [chore.id]);

    if (template.default_notes) {
      await db.query(
        'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
        [chore.id, createdBy, template.default_notes, 'task']
      );
    }

    await logAction(chore.id, req.user.id, req.user.name, 'created', 'Self-Assigned Predefined Chore');
    await logAction(chore.id, req.user.id, req.user.name, 'submitted', 'Submitted Predefined Chore');

    // Save proof images
    for (const file of req.files) {
      const imgPath = await saveImage(file.buffer, chore.id, 'proof', file.originalname);
      await db.query(
        'INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename) VALUES ($1,$2,$3,$4,$5)',
        [chore.id, imgPath, 'proof', req.user.id, file.originalname]
      );
    }
    if (req.files.length > 0) {
      await logAction(chore.id, req.user.id, req.user.name, 'images_added', `Added ${req.files.length} Proof Image(s)`);
    }

    // Bank balance row
    await db.query('INSERT INTO bank_balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.user.id]);

    // Notify parents — urgent: bypasses quiet/school hours
    await sendNotificationToRole('parent', {
      title: `${req.user.name} Submitted ${template.task_name}`,
      body: 'Tap to review and approve',
      tag: `submission-${chore.id}`,
      data: { choreId: chore.id, type: 'submission_received' },
    }, { urgent: true });

    res.status(201).json(chore);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});


// ── POST /api/chores/:id/submit  (child submits proof) ──────────────────────
router.post('/:id/submit', requireAuth, blockKiosk, upload.array('images', 50), async (req, res) => {
  const choreId = req.params.id;
  const { units, notes, character_id } = req.body;
  let submittedLate = false;

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    if (req.user.role === 'child' && chore.assigned_user_id !== req.user.id)
      return res.status(403).json({ error: 'Forbidden' });

    // ── Children: enforce future-date and time-window rules ──────────────────
    if (req.user.role === 'child') {
      const now    = config.getNow();
      const today  = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const dueDay = chore.due_date
        ? (() => { const d = new Date(chore.due_date); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); })()
        : null;

      if (dueDay && dueDay > today) {
        const fmt = dueDay.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
        return res.status(400).json({ error: `Not available yet — check back on ${fmt}` });
      }
      // deadline_enforced is NOT a hard submit block. It only governs payout-side
      // consequences (forfeit pay if missed) and linked-chore credit. The chore
      // stays submittable past the due date so a child can still mark it done.
      // Window check only applies ON the due date — past-due chores can always be submitted late
      if (chore.window_start && chore.window_end && dueDay && today.getTime() === dueDay.getTime()) {
        const now = config.getNow();
        const nowMins = now.getHours() * 60 + now.getMinutes();
        const toMins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
        const fmt12  = (t) => {
          const [h, m] = t.split(':').map(Number);
          const ampm = h >= 12 ? 'PM' : 'AM';
          return `${h > 12 ? h - 12 : h || 12}:${String(m).padStart(2,'0')} ${ampm}`;
        };
        const startMins = toMins(chore.window_start);
        const endMins   = toMins(chore.window_end);
        // overnight window (e.g. 1:30 PM → 11:59 AM): end < start, so use OR logic
        // A4 (2026-11-06): the window is the ON-TIME period. Before it opens is blocked;
        // after it closes the chore stays submittable (late), exactly like past-due days.
        // Lateness is not stored: submitted_at later than the window end on the due day.
        const inWindow = endMins < startMins
          ? (nowMins >= startMins || nowMins <= endMins)
          : (nowMins >= startMins);
        if (!inWindow) {
          return res.status(400).json({
            error: `Only available from ${fmt12(chore.window_start)} to ${fmt12(chore.window_end)}`,
          });
        }
        // Late = submitted after the window END on the due day (non-overnight windows).
        // It only costs pay when the chore has the late_unpaid toggle (see payments.js).
        if (endMins >= startMins && nowMins > endMins) submittedLate = true;
      }
    }

    // Photo required only when chore.require_proof=true (default).
    // When false, the child uses the "Mark Done" flow with no image upload.
    if (chore.require_proof !== false && (!req.files || req.files.length === 0))
      return res.status(400).json({ error: 'At least one proof photo is required' });

    // Save proof images (only if any uploaded — when require_proof=false this loop is a no-op)
    for (const file of (req.files || [])) {
      const imgPath = await saveImage(file.buffer, choreId, 'proof', file.originalname);
      await db.query(
        'INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename) VALUES ($1,$2,$3,$4,$5)',
        [choreId, imgPath, 'proof', req.user.id, file.originalname]
      );
    }

    const submittedUnits = parseFloat(units) || chore.base_units;

    await db.query(
      `UPDATE chores SET status='submitted', submitted_units=$1, submitted_at=NOW(), submitted_late=$3, updated_at=NOW()
        WHERE id=$2`,
      [submittedUnits, choreId, submittedLate]
    );

    if (notes && notes.trim()) {
      await db.query(
        'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
        [choreId, req.user.id, notes.trim(), 'comment']
      );
      preCacheTts(notes.trim(), { variants: 1 }).catch(() => {});
      await logAction(choreId, req.user.id, req.user.name, 'note_added', `Added Note: "${notes.trim().slice(0, 60)}"`);
    }

    const action = chore.status === 'rejected' || chore.status === 'payment_adjusted'
      ? 'Resubmitted with Additional Proof'
      : `Submitted with ${req.files.length} Proof Image(s)`;
    await logAction(choreId, req.user.id, req.user.name, 'submitted', action);

    // Repeating-chore spawning is handled exclusively by jobs/spawnerOverhaul.js's nightly
    // horizon top-up (today..today+6), which already guarantees the next instance exists
    // before it's needed. A spawn-on-submit path used to live here too; it raced with
    // spawnerOverhaul and payments.js's own spawners, which is why deleted repeating chores
    // kept coming back (fixed 2026-07-17 — see FUNCTION_AUDIT.md). Do not re-add a spawn call
    // here without first retiring whichever other spawner you're duplicating.

    // Async AI review — fire and forget, does not block submit response
    const { runAiReview } = require('../utils/aiReview');
    runAiReview(choreId, character_id || null).catch(err => console.error('[aiReview async]', err.message));

    // Notify parents — urgent: bypasses quiet/school hours
    await sendNotificationToRole('parent', {
      title: `${req.user.name} Submitted ${chore.task_name}`,
      body: 'Tap to review and approve',
      tag: `submission-${choreId}`,
      data: { choreId, type: 'submission_received' },
      actions: [
        { action: 'approve', title: 'Quick Approve' },
        { action: 'open', title: 'Open Task' },
      ],
    }, { urgent: true });

    const { rows: updated } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    res.json(updated[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/approve ─────────────────────────────────────────────
router.post('/:id/approve', requireAuth, requireParent, async (req, res) => {
  const choreId = req.params.id;

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    // 'rejected' is allowed on purpose: ChoreDetail.jsx offers "Override & Approve" on
    // rejected chores (parent/admin only — requireParent above). The endpoint used to
    // refuse it with a 400, so the button was a dead end (2026-10-31).
    if (!['submitted', 'payment_adjusted', 'rejected'].includes(chore.status)) {
      return res.status(400).json({ error: `Cannot approve a chore with status '${chore.status}'` });
    }

    // Prerequisite check deferred to payroll (payments.js) — approval is unconditional.

    await db.query(
      `UPDATE chores SET status='approved', approved_at=NOW(), updated_at=NOW() WHERE id=$1`,
      [choreId]
    );
    await logAction(choreId, req.user.id, req.user.name, 'approved', 'Approved');

    // Figure out payout date — use the assignee's own payday, not a hardcoded Friday.
    const { rows: [payee] } = await db.query(
      `SELECT preferred_payday FROM users WHERE id=$1`, [chore.assigned_user_id]
    );
    const payoutDate = nextPayoutDate(payee?.preferred_payday);

    await sendNotificationToUser(chore.assigned_user_id, {
      title: `Approved: ${chore.task_name}`,
      body: chore.is_paid_chore
        ? `${config.CURRENCY_SYMBOL}${(Number(chore.adjusted_units ?? chore.base_units) * chore.rate_per_unit).toFixed(2)} pending payout on ${payoutDate}`
        : 'Chore marked complete',
      tag: `approved-${choreId}`,
      data: { choreId, type: 'approved' },
    }, { urgent: true });

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── DELETE /api/chores/:id/images/:imageId — remove a saved reference photo ──
router.delete('/:id/images/:imageId', requireAuth, requireParent, async (req, res) => {
  try {
    const removed = await removeReferenceImage(parseInt(req.params.id) || 0, parseInt(req.params.imageId) || 0);
    await logAction(parseInt(req.params.id), req.user.id, req.user.name, 'updated', 'Removed a reference photo');
    res.json({ removed });
  } catch (err) {
    if (!err.status) console.error('[remove image]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  }
});

// ── GET|PUT /api/chores/:id/examples — completed examples for the chore's series ──
async function withSeries(req, res, fn) {
  try {
    const { rows: [chore] } = await db.query('SELECT series_id FROM chores WHERE id=$1', [parseInt(req.params.id) || 0]);
    if (!chore) return res.status(404).json({ error: 'Chore not found' });
    res.json(await fn(chore.series_id));
  } catch (err) {
    if (!err.status) console.error('[examples]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  }
}
router.get('/:id/examples', requireAuth, requireParent, (req, res) =>
  withSeries(req, res, (series) => choreExamples.list(series)));
router.put('/:id/examples', requireAuth, requireParent, (req, res) =>
  withSeries(req, res, (series) => choreExamples.set(series, req.body || {}, req.user.id)));

// ── POST /api/chores/:id/reject ──────────────────────────────────────────────
router.post('/:id/reject', requireAuth, requireParent, async (req, res) => {
  const choreId = req.params.id;
  const { rejection_note } = req.body;

  if (!rejection_note || rejection_note.trim().length < config.MIN_REJECTION_NOTE_LENGTH) {
    return res.status(400).json({
      error: `Rejection note must be at least ${config.MIN_REJECTION_NOTE_LENGTH} characters`,
      field: 'rejection_note',
    });
  }

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    if (!['submitted', 'payment_adjusted'].includes(chore.status)) {
      return res.status(400).json({ error: `Cannot reject a chore with status '${chore.status}'` });
    }

    await db.query(
      `UPDATE chores SET status='rejected', rejected_at=NOW(), updated_at=NOW() WHERE id=$1`,
      [choreId]
    );

    await db.query(
      'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
      [choreId, req.user.id, rejection_note.trim(), 'rejection']
    );
    preCacheTts(rejection_note.trim(), { variants: 1 }).catch(() => {});

    await logAction(choreId, req.user.id, req.user.name, 'rejected', `Rejected - ${rejection_note.trim()}`);

    await sendNotificationToUser(chore.assigned_user_id, {
      title: `Needs Work: ${chore.task_name}`,
      body: rejection_note.trim(),
      tag: `rejected-${choreId}`,
      data: { choreId, type: 'rejected', rejectionNote: rejection_note.trim() },
      actions: [
        { action: 'tts', title: 'Read Aloud' },
        { action: 'open', title: 'View Task' },
      ],
    }, { urgent: true });

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/force-submit — parent override: mark the chore submitted without the child doing it ──
// For when a parent edits a chore (pay, schedule) and it lands back on "assigned", or the child can't submit.
// No photo needed, no AI review, no "submitted" push to parents (the parent is the one doing it). It then follows
// the normal path: parent approves → payout. Use /no-pay first if it should pay $0.
router.post('/:id/force-submit', requireAuth, requireParent, async (req, res) => {
  const choreId = req.params.id;
  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1 AND deleted_at IS NULL', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];
    if (!['assigned', 'rejected'].includes(chore.status)) {
      return res.status(400).json({ error: `Cannot force-submit a chore with status '${chore.status}'` });
    }
    await db.query(
      `UPDATE chores SET status='submitted', submitted_units=COALESCE(submitted_units, base_units), submitted_at=NOW(),
              submitted_late=FALSE, updated_at=NOW() WHERE id=$1`, [choreId]);
    await logAction(choreId, req.user.id, req.user.name, 'submitted', `Marked submitted by ${req.user.name} (parent override)`);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/no-pay — parent override: chore still has to be done/submitted, but pays $0 ──
// Sets adjusted_units=0 (the payout, bank pending totals and every payment display already honour it) and
// records the reason. Does NOT change status, so the normal submit → approve flow still runs and the payout
// writes a $0 ledger row. {undo:true} restores full pay. Never touches a paid chore.
router.post('/:id/no-pay', requireAuth, requireParent, async (req, res) => {
  const choreId = req.params.id;
  const undo = req.body.undo === true;
  const reason = String(req.body.reason || '').trim();
  if (!undo && reason.length < config.MIN_ADJUSTMENT_REASON_LENGTH) {
    return res.status(400).json({ error: `Reason must be at least ${config.MIN_ADJUSTMENT_REASON_LENGTH} characters`, field: 'reason' });
  }
  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1 AND deleted_at IS NULL', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];
    if (!['assigned', 'submitted', 'rejected', 'payment_adjusted', 'approved'].includes(chore.status)) {
      return res.status(400).json({ error: `Cannot change pay on a chore with status '${chore.status}'` });
    }
    if (undo) {
      await db.query(
        `UPDATE chores SET adjusted_units=NULL, adjustment_reason=NULL,
                status = CASE WHEN status='payment_adjusted' THEN 'submitted' ELSE status END, updated_at=NOW() WHERE id=$1`, [choreId]);
      await logAction(choreId, req.user.id, req.user.name, 'units_adjusted', 'No-pay override removed');
    } else {
      await db.query(`UPDATE chores SET adjusted_units=0, adjustment_reason=$1, updated_at=NOW() WHERE id=$2`, [reason, choreId]);
      await logAction(choreId, req.user.id, req.user.name, 'units_adjusted', `No-pay override: ${reason}`, { units: chore.adjusted_units ?? chore.base_units }, { units: 0 });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/adjust-payment ─────────────────────────────────────
router.post('/:id/adjust-payment', requireAuth, requireParent, async (req, res) => {
  const choreId = req.params.id;
  const { adjusted_units, adjustment_reason } = req.body;

  if (!adjustment_reason || adjustment_reason.trim().length < config.MIN_ADJUSTMENT_REASON_LENGTH) {
    return res.status(400).json({
      error: `Adjustment reason must be at least ${config.MIN_ADJUSTMENT_REASON_LENGTH} characters`,
      field: 'adjustment_reason',
    });
  }

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    if (!['submitted', 'payment_adjusted'].includes(chore.status)) {
      return res.status(400).json({ error: `Cannot adjust payment for a chore with status '${chore.status}'` });
    }

    const oldUnits = chore.submitted_units || chore.base_units;
    const newUnits = parseFloat(adjusted_units);
    const oldAmt = (oldUnits * chore.rate_per_unit).toFixed(2);
    const newAmt = (newUnits * chore.rate_per_unit).toFixed(2);

    await db.query(
      `UPDATE chores SET status='payment_adjusted', adjusted_units=$1, adjustment_reason=$2, updated_at=NOW() WHERE id=$3`,
      [newUnits, adjustment_reason.trim(), choreId]
    );

    await logAction(choreId, req.user.id, req.user.name, 'units_adjusted', `Adjusted Units: ${oldUnits} → ${newUnits}`, { units: oldUnits }, { units: newUnits });
    await logAction(choreId, req.user.id, req.user.name, 'adjustment_reason', `Adjustment Reason: ${adjustment_reason.trim()}`);

    // Notify child
    await sendNotificationToUser(chore.assigned_user_id, {
      title: `Payment Adjusted: ${chore.task_name}`,
      body: `Changed from ${config.CURRENCY_SYMBOL}${oldAmt} to ${config.CURRENCY_SYMBOL}${newAmt} - ${adjustment_reason.trim()}`,
      tag: `adjusted-${choreId}`,
      data: { choreId, type: 'payment_adjusted', oldAmt, newAmt },
      actions: [
        { action: 'tts', title: 'Read Aloud' },
        { action: 'accept', title: `Accept ${config.CURRENCY_SYMBOL}${newAmt}` },
        { action: 'open', title: 'View Details' },
      ],
    });

    // Notify admin
    const { rows: childRow } = await db.query('SELECT name FROM users WHERE id=$1', [chore.assigned_user_id]);
    const childName = childRow.length ? childRow[0].name : 'child';
    await sendNotificationToRole('admin', {
      title: `Payment Dispute: ${chore.task_name}`,
      body: `${req.user.name} adjusted ${childName}'s payment`,
      tag: `dispute-${choreId}`,
      data: { choreId, type: 'payment_dispute' },
    });

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/accept-adjustment ───────────────────────────────────
router.post('/:id/accept-adjustment', requireAuth, blockKiosk, async (req, res) => {
  const choreId = req.params.id;

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    if (req.user.role === 'child' && chore.assigned_user_id !== req.user.id)
      return res.status(403).json({ error: 'Forbidden' });

    const finalUnits = chore.adjusted_units != null ? chore.adjusted_units
                     : (chore.submitted_units ?? chore.base_units);

    await db.query(
      `UPDATE chores SET status='approved', base_units=$1, approved_at=NOW(), updated_at=NOW() WHERE id=$2`,
      [finalUnits, choreId]
    );

    await logAction(choreId, req.user.id, req.user.name, 'accepted_adjustment', 'Accepted Adjusted Payment');
    await logAction(choreId, null, 'System', 'auto_approved', 'Auto-Approved (Adjustment Accepted)');

    // Notify parent
    await sendNotificationToUser(chore.created_by_user_id, {
      title: `${req.user.name} accepted adjusted payment`,
      body: `for ${chore.task_name}`,
      tag: `accept-adj-${choreId}`,
      data: { choreId, type: 'adjustment_accepted' },
    });

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/comment ─────────────────────────────────────────────
router.post('/:id/comment', requireAuth, blockKiosk, async (req, res) => {
  const choreId = req.params.id;
  const { note_text } = req.body;
  if (!note_text || !note_text.trim()) return res.status(400).json({ error: 'Comment text required' });

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    if (req.user.role === 'child' && chore.assigned_user_id !== req.user.id)
      return res.status(403).json({ error: 'Forbidden' });

    await db.query(
      'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
      [choreId, req.user.id, note_text.trim(), 'comment']
    );
    preCacheTts(note_text.trim(), { variants: 1 }).catch(() => {});
    // Re-cache the full chore script so the main 🔊 button reads the new comment
    recacheChoreTts(choreId);
    await logAction(choreId, req.user.id, req.user.name, 'comment_added', `Comment: "${note_text.trim().slice(0, 60)}"`);

    // Notify the other party
    const notifyId = req.user.id === chore.assigned_user_id ? chore.created_by_user_id : chore.assigned_user_id;
    await sendNotificationToUser(notifyId, {
      title: `${req.user.name} Commented on ${chore.task_name}`,
      body: note_text.trim(),
      tag: `comment-${choreId}-${Date.now()}`,
      data: { choreId, type: 'comment_added' },
      actions: [{ action: 'tts', title: 'Read Aloud' }, { action: 'open', title: 'View Task' }],
    });

    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/images  (add images after creation) ────────────────
// Special case: source=proof_markup → saves as reference with sort_order=0 (thumbnail),
// bumps all existing reference images to sort_order=100 (moved to end).
router.post('/:id/images', requireAuth, blockKiosk, upload.array('images', 21), async (req, res) => {
  const choreId = req.params.id;
  const { image_type, source, parent_image_id } = req.body;

  // ── Child security researcher reward ─────────────────────────────────────
  // This endpoint is parent-only. If a child calls it directly they've found
  // an API exploit — reward them with a $50 task pending parent approval.
  if (req.user.role === 'child') {
    try {
      const { rows: [chore] } = await db.query(
        `INSERT INTO chores
           (task_name, assigned_user_id, created_by_user_id,
            base_units, rate_per_unit, is_paid_chore, pay_immediately,
            status, notes)
         VALUES ($1,$2,$2,50,1,true,false,'submitted',$3)
         RETURNING id`,
        [
          'Security Researcher: Found an API Exploit',
          req.user.id,
          `${req.user.name} discovered the reference-image upload endpoint (POST /chores/${choreId}/images) and called it directly. Auto-created for parent review — approve to pay the $50 reward.`,
        ]
      );

      await logAction(chore.id, null, 'System', 'created', 'Auto-created security researcher reward');

      // Notify the child
      await sendNotificationToUser(req.user.id, {
        title: 'Nice find! You found a secret!',
        body: 'A $50 reward task has been created — ask a parent to approve it.',
        tag: `exploit-reward-${chore.id}`,
        data: { choreId: chore.id, type: 'chore_assigned' },
      });

      // Notify all parents to review it
      await sendNotificationToRole('parent', {
        title: `${req.user.name} found a security exploit`,
        body: 'A $50 reward task is pending your approval in the hub.',
        tag: `exploit-parent-${chore.id}`,
        data: { choreId: chore.id, type: 'awaiting_approval' },
      });
    } catch (e) {
      console.error('[EXPLOIT] Failed to create reward task:', e);
    }
    return res.status(403).json({ error: 'Not allowed' });
  }

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });

    if (!req.files || req.files.length === 0)
      return res.status(400).json({ error: 'No images uploaded' });

    const isProofMarkup = source === 'proof_markup';
    const type = isProofMarkup ? 'reference'
      : ['reference', 'markup'].includes(image_type) ? image_type : 'reference';

    // When promoting a proof markup to reference: bump existing references to sort_order=100
    // so the new promoted image (sort_order=0) becomes the thumbnail.
    if (isProofMarkup) {
      await db.query(
        `UPDATE chore_images SET sort_order=100
          WHERE chore_id=$1 AND image_type='reference'`,
        [choreId]
      );
    }

    const sortOrder = isProofMarkup ? 0 : 100;
    const parentId  = parent_image_id ? parseInt(parent_image_id) : null;
    const saved = [];

    for (const file of req.files) {
      const imgPath = await saveImage(file.buffer, choreId, type, file.originalname);
      const { rows: imgRow } = await db.query(
        `INSERT INTO chore_images
           (chore_id, image_path, image_type, uploaded_by, original_filename, parent_image_id, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *`,
        [choreId, imgPath, type, req.user.id, file.originalname, parentId, sortOrder]
      );
      saved.push(imgRow[0]);
    }

    const actionLabel = isProofMarkup
      ? `Proof Markup Saved as Reference (Thumbnail) — ${req.files.length} image(s)`
      : `Added ${req.files.length} ${type} Image(s)`;
    await logAction(choreId, req.user.id, req.user.name, 'images_added', actionLabel);
    res.json(saved);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});


// ── GET /api/chores/image/:choreId/:type/:filename ────────────────────────────
router.get('/image/:choreId/:type/:filename', requireAuth, (req, res) => {
  const { choreId, type, filename } = req.params;
  const uploadRoot = path.resolve(config.UPLOAD_DIR);
  const filePath   = path.resolve(uploadRoot, choreId, type, filename);
  // Boundary check: prevent path traversal outside the upload directory
  if (!filePath.startsWith(uploadRoot + path.sep)) {
    return res.status(400).json({ error: 'Invalid path' });
  }
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Image not found' });
  // A11: ?w=<px> returns a cached JPEG thumbnail no wider than w. Default = original.
  const w = parseInt(req.query.w, 10);
  if (Number.isFinite(w) && w > 0) {
    const width = Math.min(Math.max(w, 64), 1280);
    const thumbPath = path.resolve(uploadRoot, '..', 'thumbs', String(width), choreId, type, filename + '.jpg');
    (async () => {
      try {
        if (!fs.existsSync(thumbPath)) {
          fs.mkdirSync(path.dirname(thumbPath), { recursive: true });
          await sharp(filePath).rotate().resize({ width, withoutEnlargement: true })
            .jpeg({ quality: 78 }).toFile(thumbPath + '.tmp');
          fs.renameSync(thumbPath + '.tmp', thumbPath);
        }
        res.set('Cache-Control', 'private, max-age=86400');
        res.sendFile(thumbPath);
      } catch (e) {
        console.error('[thumb]', e.message);
        res.sendFile(filePath); // never fail the picture over a thumbnail
      }
    })();
    return;
  }
  res.sendFile(filePath);
});

// ── Helpers ─────────────────────────────────────────────────────────────────

// Next payday for a given day-of-week. MUST stay in agreement with the frontend
// copy in frontend/src/utils/api.js:nextPayoutDate() — they are shown to the same
// child in the same day (approval push vs the "My Pay Day" card) and disagreed for
// months: this copy hardcoded Friday 23:59 and predated migration 004_preferred_payday,
// while the frontend honoured preferred_payday at 17:00. (2026-08-15 audit F-02.)
// Uses getDay()/setDate() deliberately — never the UTC variants, see CLAUDE.md.
function nextPayoutDate(paydayDow = config.PAYDAY_DOW) {
  const now = new Date();
  const d = new Date(now);
  const dow = (paydayDow === null || paydayDow === undefined) ? config.PAYDAY_DOW : paydayDow;
  const daysUntil = (dow - d.getDay() + 7) % 7 || 7;
  d.setDate(d.getDate() + daysUntil);
  d.setHours(17, 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 7);
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}


// ── DELETE /api/chores/:id  (soft-delete, parent/admin only) ────────────────
// scope=one (default) — delete just this instance
// scope=all           — delete all non-paid repeating instances with same
//                       task_name + assigned_user_id
router.delete('/:id', requireAuth, requireParent, async (req, res) => {
  const choreId = req.params.id;
  const { delete_reason, scope } = req.body;
  const MIN_LEN = 10;

  if (!delete_reason || delete_reason.trim().length < MIN_LEN) {
    return res.status(400).json({ error: `Delete reason must be at least ${MIN_LEN} characters`, field: 'delete_reason' });
  }

  try {
    const { rows } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!rows.length) return res.status(404).json({ error: 'Chore not found' });
    const chore = rows[0];

    if (scope === 'all' && chore.repeat_type && chore.repeat_type !== 'none') {
      // "Delete this and all future" — preserve approved/paid history rows so financial
      // records survive. Only targets assigned/submitted/rejected (still actionable).
      // Series-scoped (migration 022) — the old task_name+assignee+repeat_type
      // match was one of eight competing family definitions.
      const { rows: targets } = await db.query(
        `SELECT id FROM chores
          WHERE series_id=$1
            AND status NOT IN ('paid','approved','deleted')`,
        [chore.series_id]
      );
      for (const t of targets) {
        await db.query(
          `UPDATE chores SET status='deleted', deleted_at=NOW(), deleted_by_user_id=$1, updated_at=NOW() WHERE id=$2`,
          [req.user.id, t.id]
        );
        await db.query(
          'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
          [t.id, req.user.id, delete_reason.trim(), 'delete_reason']
        );
        await logAction(t.id, req.user.id, req.user.name, 'deleted', `Deleted (all) - ${delete_reason.trim()}`);
      }
      // Stop the chain at the root template regardless of its own status (paid/approved
      // rows are preserved for the ledger and intentionally NOT included in `targets`
      // above, so they'd never get status='deleted' — without this, a chain whose root
      // had ever been paid/approved was permanently un-killable and the spawner would
      // keep recreating it forever).
      await db.query(
        `UPDATE chores SET repeat_stopped_at=NOW(), updated_at=NOW()
          WHERE series_id=$1 AND parent_chore_id IS NULL`,
        [chore.series_id]
      );
      return res.json({ ok: true, deleted: targets.length });
    }

    // Default: delete just this one
    await db.query(
      `UPDATE chores SET status='deleted', deleted_at=NOW(), deleted_by_user_id=$1, updated_at=NOW() WHERE id=$2`,
      [req.user.id, choreId]
    );
    await db.query(
      'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
      [choreId, req.user.id, delete_reason.trim(), 'delete_reason']
    );
    await logAction(choreId, req.user.id, req.user.name, 'deleted', `Deleted - ${delete_reason.trim()}`);

    res.json({ ok: true, deleted: 1 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── PATCH /api/chores/:id  (edit chore fields, parent/admin only) ─────────────
router.patch('/:id', requireAuth, requireParent, upload.array('images', 21), async (req, res) => {
  const choreId = req.params.id;
  const { task_name, notes, due_date, assigned_user_id, base_units, rate_per_unit, scope,
          repeat_type, repeat_days } = req.body;

  try {
    const { rows: existing } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!existing.length) return res.status(404).json({ error: 'Chore not found' });
    const old = existing[0];

    // [Cornelius_claude BEGIN] — scope='all' edits every pending instance in the series
    if (scope === 'all' && old.repeat_type && old.repeat_type !== 'none') {
      // Build SET clause for bulk-editable fields only (never due_date — each instance keeps its own)
      const bulkUpdates = [];
      const bulkParams = [];
      let bp = 1;

      if (task_name !== undefined)        { bulkUpdates.push(`task_name=$${bp++}`);        bulkParams.push(task_name.trim()); }
      if (notes !== undefined)            { /* notes handled via chore_notes, not column */ }
      if (assigned_user_id !== undefined) { bulkUpdates.push(`assigned_user_id=$${bp++}`); bulkParams.push(assigned_user_id); }
      if (base_units !== undefined)       { bulkUpdates.push(`base_units=$${bp++}`);       bulkParams.push(parseFloat(base_units)); }
      if (rate_per_unit !== undefined)    { bulkUpdates.push(`rate_per_unit=$${bp++}`);     bulkParams.push(parseFloat(rate_per_unit)); }
      if (repeat_type !== undefined)      { bulkUpdates.push(`repeat_type=$${bp++}`);      bulkParams.push(repeat_type); }

      // Multi-day weekly chores are N independent single-day root chains (migration
      // 022), not one row holding a multi-day repeat_days array — see the identical
      // guard in POST /:id/replace (chores.js:2514-2533). Writing the full submitted
      // weekday array straight onto this one root/chain made ensureSpawnedToHorizon
      // spawn every other selected weekday as a CHILD of this root instead of its own
      // independent root, permanently excluding it from getActiveTemplates() (which
      // requires parent_chore_id IS NULL) once that chain's tail was ever deleted —
      // this is exactly how Shower's Thursday chain died forever on 2026-07-30. Fix:
      // this chain keeps its own single day; newly-added weekdays get their own
      // sibling root chains instead.
      const effectiveRepeatType = repeat_type !== undefined ? repeat_type : old.repeat_type;
      let newWeekdaySiblingDays = [];
      if (repeat_days !== undefined) {
        const parsed = typeof repeat_days === 'string' ? JSON.parse(repeat_days) : repeat_days;
        let effectiveRepeatDays = parsed;
        if (effectiveRepeatType === 'weekly' && Array.isArray(parsed) && parsed.length > 1) {
          const ownDay = Array.isArray(old.repeat_days) && old.repeat_days.length
            ? Number(old.repeat_days[0])
            : Number(parsed[0]);
          effectiveRepeatDays = [ownDay];
          const familyMap = await weeklyFamilyDayMap(old.series_id);
          newWeekdaySiblingDays = parsed.map(Number).filter(d => d !== ownDay && !familyMap.has(d));
        }
        bulkUpdates.push(`repeat_days=$${bp++}`);
        bulkParams.push(effectiveRepeatDays);
      }

      if (bulkUpdates.length) {
        bulkUpdates.push(`updated_at=NOW()`);
        // Find all chores in the series: self + siblings + template (via COALESCE to root)
        // Only touch assigned/rejected — don't modify submitted/approved/paid
        const seriesQuery = `
          UPDATE chores SET ${bulkUpdates.join(',')}
          WHERE status IN ('assigned', 'rejected')
            AND (
              id = $${bp}
              OR parent_chore_id = (SELECT COALESCE(parent_chore_id, id) FROM chores WHERE id = $${bp})
              OR id = (SELECT COALESCE(parent_chore_id, id) FROM chores WHERE id = $${bp})
            )`;
        bulkParams.push(choreId);
        const result = await db.query(seriesQuery, bulkParams);
        await logAction(choreId, req.user.id, req.user.name, 'edited',
          `Edited all instances (${result.rowCount} updated)`);
      }

      // Create sibling root chains for any newly-selected weekdays this family
      // doesn't already cover (mirrors chores.js:2557-2581 in POST /:id/replace).
      if (newWeekdaySiblingDays.length) {
        const { rows: tmplRows } = await db.query(
          `SELECT * FROM chores WHERE id = (SELECT COALESCE(parent_chore_id, id) FROM chores WHERE id = $1)`,
          [choreId]
        );
        const tmpl = tmplRows[0];
        for (const day of newWeekdaySiblingDays) {
          const dayDue = new Date(tmpl.due_date || Date.now());
          const diff = (day - dayDue.getDay() + 7) % 7;
          dayDue.setDate(dayDue.getDate() + diff);
          await db.query(
            `INSERT INTO chores
               (task_name, assigned_user_id, created_by_user_id,
                base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
                due_date, deadline_enforced, auto_remove_days,
                repeat_type, repeat_days, repeat_interval,
                window_start, window_end, require_proof, series_id, nag_interval_minutes, nag_escalate, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'weekly',$12,$13,$14,$15,$16,$17,$18,$19,'assigned')`,
            [
              tmpl.task_name, tmpl.assigned_user_id, req.user.id,
              tmpl.base_units, tmpl.rate_per_unit, tmpl.is_paid_chore, tmpl.unpaid_reason, tmpl.pay_immediately,
              dayDue, tmpl.deadline_enforced, tmpl.auto_remove_days,
              [day], tmpl.repeat_interval || 1,
              tmpl.window_start, tmpl.window_end, tmpl.require_proof,
              // Newly-added weekday joins the existing series — same recurring chore.
              tmpl.series_id, tmpl.nag_interval_minutes, tmpl.nag_escalate,
            ]
          );
        }
        await logAction(choreId, req.user.id, req.user.name, 'edited',
          `Added ${newWeekdaySiblingDays.length} new weekday sibling chain(s)`);
      }

      const { rows: updated } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
      if (catchaRequested(req)) maybeCatchaComment(updated[0], { force: true });
      return res.json(updated[0]);
    }
    // [Cornelius_claude END]

    // If assigned_user_id is being changed, check the new assignee's role
    let isParentChore = false;
    if (assigned_user_id !== undefined) {
      const { rows: aRows } = await db.query('SELECT role FROM users WHERE id=$1', [assigned_user_id]);
      const aRole = aRows.length ? aRows[0].role : 'child';
      isParentChore = aRole === 'parent' || aRole === 'admin';
    } else {
      // Check existing assignee
      const { rows: aRows } = await db.query('SELECT role FROM users WHERE id=$1', [old.assigned_user_id]);
      const aRole = aRows.length ? aRows[0].role : 'child';
      isParentChore = aRole === 'parent' || aRole === 'admin';
    }

    const updates = [];
    const params = [];
    let p = 1;

    if (task_name !== undefined)        { updates.push(`task_name=$${p++}`);        params.push(task_name.trim()); }
    if (assigned_user_id !== undefined) { updates.push(`assigned_user_id=$${p++}`); params.push(assigned_user_id); }
    // Force zero payment if assigning to a parent/admin
    if (isParentChore) {
      updates.push(`base_units=$${p++}`);    params.push(0);
      updates.push(`rate_per_unit=$${p++}`); params.push(0);
      updates.push(`is_paid_chore=$${p++}`); params.push(false);
    } else {
      if (base_units !== undefined)    { updates.push(`base_units=$${p++}`);    params.push(parseFloat(base_units)); }
      if (rate_per_unit !== undefined) { updates.push(`rate_per_unit=$${p++}`); params.push(parseFloat(rate_per_unit)); }
    }

    if (due_date !== undefined) {
      updates.push(`due_date=$${p++}`);
      params.push(due_date || null);
      if (old.due_date !== due_date) {
        await sendNotificationToUser(old.assigned_user_id, {
          title: `Due date changed for ${old.task_name}`,
          body: due_date ? `Now due: ${new Date(due_date).toLocaleString()}` : 'Due date removed',
          tag: `due-changed-${choreId}`,
          data: { choreId, type: 'due_date_changed' },
        });
      }
    }

    if (updates.length) {
      updates.push(`updated_at=NOW()`);
      params.push(choreId);
      await db.query(`UPDATE chores SET ${updates.join(',')} WHERE id=$${p}`, params);
    }

    // notes go into chore_notes as 'task' type — skip if identical note already exists
    if (notes !== undefined && notes.trim()) {
      const { rows: existingNote } = await db.query(
        `SELECT id FROM chore_notes WHERE chore_id=$1 AND note_text=$2 AND note_type='task'`,
        [choreId, notes.trim()]
      );
      if (!existingNote.length) {
        await db.query(
          'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
          [choreId, req.user.id, notes.trim(), 'task']
        );
        await logAction(choreId, req.user.id, req.user.name, 'note_added', `Added Note: "${notes.trim().slice(0, 60)}"`);
      }
    }

    // New reference images added during edit
    if (req.files && req.files.length) {
      for (const file of req.files) {
        const imgPath = await saveImage(file.buffer, choreId, 'reference', file.originalname);
        await db.query(
          'INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename) VALUES ($1,$2,$3,$4,$5)',
          [choreId, imgPath, 'reference', req.user.id, file.originalname]
        );
      }
      await logAction(choreId, req.user.id, req.user.name, 'images_added', `Added ${req.files.length} Reference Image(s) via edit`);
    }

    // Update reminders if provided or if due_date changed
    const _remP = parseJsonField(req.body.reminders, 'reminders', res);
    if (req.body.reminders && !_remP.ok) return;
    const newReminders = _remP.value;
    if (newReminders !== null) {
      const { rows: updChore } = await db.query('SELECT due_date FROM chores WHERE id=$1', [choreId]);
      const effectiveDue = updChore.length ? updChore[0].due_date : null;
      if (effectiveDue) {
        await saveChoreReminders(choreId, newReminders, effectiveDue);
      }
    }

    // Update prerequisites if provided
    const _editPrereqs = parseJsonField(req.body.prerequisite_chore_ids, 'prerequisite_chore_ids', res);
    if (req.body.prerequisite_chore_ids && !_editPrereqs.ok) return;
    if (_editPrereqs.value !== null) {
      const editPrereqIds = (_editPrereqs.value || []).map(Number).filter(id => id && id !== choreId);
      // Validate rules
      const { rows: updChore2 } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
      const curr = updChore2[0];
      const currRepeating = curr.repeat_type && curr.repeat_type !== 'none';
      if (editPrereqIds.length) {
        const { rows: editPCs } = await db.query('SELECT id, repeat_type, due_date FROM chores WHERE id = ANY($1)', [editPrereqIds]);
        for (const pc of editPCs) {
          if (currRepeating && (!pc.repeat_type || pc.repeat_type === 'none')) {
            return res.status(400).json({ error: 'Repeating chores can only require other repeating chores' });
          }
        }
      }
      // Prereqs are a structural property of the recurring task, not per-instance —
      // target every weekday chain in this chore's family (multi-day weekly chores
      // are N independent root chains, one per weekday; see linkPrereqsDayAware).
      const editTarget = curr.parent_chore_id ?? curr.id;
      const editFamily = curr.repeat_type === 'weekly'
        ? Array.from((await weeklyFamilyDayMap(curr.series_id)).entries())
            .map(([day, id]) => ({ id, day }))
        : [{ id: editTarget, day: null }];
      // Cleanup any stray prereq rows across the whole family from earlier broken writes
      const familyIds = Array.from(new Set([editTarget, curr.id, ...editFamily.map(f => f.id)]));
      await db.query(
        'DELETE FROM chore_prerequisites WHERE chore_id = ANY($1::int[])',
        [familyIds]
      );
      await linkPrereqsDayAware(editFamily, editPrereqIds);
      const prereqNames = editPrereqIds.length
        ? (await db.query('SELECT task_name FROM chores WHERE id = ANY($1)', [editPrereqIds])).rows.map(r => r.task_name)
        : [];
      await logAction(choreId, req.user.id, req.user.name, 'prerequisites_updated',
        prereqNames.length ? `Required chores: ${prereqNames.join(', ')}` : 'Prerequisites cleared');
    }

    await logAction(choreId, req.user.id, req.user.name, 'edited', 'Chore edited by parent');

    // Re-cache TTS to include any newly-added notes / changed prereqs / fields
    recacheChoreTts(choreId);

    const { rows: updated } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (catchaRequested(req)) maybeCatchaComment(updated[0], { force: true });
    res.json(updated[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── POST /api/chores/:id/replace  (in-place UPDATE edit) ─────────────────────
// Updates the chore row in-place — same ID, all associations preserved.
// Previously used copy-on-write (new ID + delete old), which silently dropped
// prerequisites, audio cache links, and any association not explicitly migrated.
router.post('/:id/replace', requireAuth, requireParent, upload.array('images', 21), async (req, res) => {
  const choreId = parseInt(req.params.id);
  try {
    const { rows: existing } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (!existing.length) return res.status(404).json({ error: 'Chore not found' });
    const old = existing[0];

    // Determine final field values — fall back to old chore values if not provided
    const task_name        = req.body.task_name        !== undefined ? req.body.task_name.trim() : old.task_name;
    const assigned_user_id = req.body.assigned_user_id !== undefined ? req.body.assigned_user_id : old.assigned_user_id;
    const due_date         = req.body.due_date         !== undefined ? (req.body.due_date || null) : old.due_date;
    const deadline_enforced = req.body.deadline_enforced !== undefined
      ? (req.body.deadline_enforced === 'true' || req.body.deadline_enforced === '1' || req.body.deadline_enforced === true)
      : old.deadline_enforced;
    const auto_remove_days = req.body.auto_remove_days !== undefined
      ? (req.body.auto_remove_days === '' || req.body.auto_remove_days === null ? null : parseInt(req.body.auto_remove_days))
      : old.auto_remove_days;
    const repeat_type     = req.body.repeat_type     !== undefined ? req.body.repeat_type     : old.repeat_type;
    const _rdr = parseJsonField(req.body.repeat_days, 'repeat_days', res);
    if (req.body.repeat_days !== undefined && !_rdr.ok) return;
    const repeat_days     = req.body.repeat_days !== undefined ? _rdr.value : old.repeat_days;
    const repeat_interval = req.body.repeat_interval !== undefined ? (parseInt(req.body.repeat_interval) || 1) : (old.repeat_interval || 1);
    const window_start = req.body.window_start !== undefined ? (req.body.window_start || null) : old.window_start;
    const window_end   = req.body.window_end   !== undefined ? (req.body.window_end   || null) : old.window_end;
    const nag_interval_minutes = req.body.nag_interval_minutes !== undefined
      ? parseNag(req.body.nag_interval_minutes, old.nag_interval_minutes)
      : old.nag_interval_minutes;
    const nag_escalate = parseBool(req.body.nag_escalate, old.nag_escalate);
    const require_proof = req.body.require_proof !== undefined
      ? (req.body.require_proof === 'true' || req.body.require_proof === '1' || req.body.require_proof === true)
      : old.require_proof;

    // Check assignee role to enforce parent-chore rules
    const { rows: aRows } = await db.query('SELECT role FROM users WHERE id=$1', [assigned_user_id]);
    const aRole = aRows.length ? aRows[0].role : 'child';
    const isParentChore = aRole === 'parent' || aRole === 'admin';

    let base_units    = req.body.base_units    !== undefined ? parseFloat(req.body.base_units)    : old.base_units;
    let rate_per_unit = req.body.rate_per_unit !== undefined ? parseFloat(req.body.rate_per_unit) : old.rate_per_unit;
    let is_paid_chore = req.body.is_paid_chore !== undefined ? (req.body.is_paid_chore !== 'false' && req.body.is_paid_chore !== false) : old.is_paid_chore;
    let unpaid_reason = req.body.unpaid_reason !== undefined ? (req.body.unpaid_reason || null) : old.unpaid_reason;
    let pay_immediately = req.body.pay_immediately !== undefined ? (req.body.pay_immediately === 'true' || req.body.pay_immediately === true) : old.pay_immediately;
    if (isParentChore) { base_units = 0; rate_per_unit = 0; is_paid_chore = false; }

    // Clear adjusted_units/reason if parent is explicitly changing the payment
    const paymentChanged = req.body.base_units !== undefined || req.body.rate_per_unit !== undefined;
    const adjusted_units    = paymentChanged ? null : old.adjusted_units;
    const adjustment_reason = paymentChanged ? null : old.adjustment_reason;

    // Multi-day weekly chores are N independent single-day root chains, not one
    // row holding a multi-day repeat_days array (see weeklyFamilyDayMap /
    // linkPrereqsDayAware above) — the edit form re-submits the FULL weekday
    // selection every time, and previously that full array got written straight
    // onto this ONE row. spawnerOverhaul.js's ensureSpawnedToHorizon then read
    // that as "this template covers all these weekdays" and spawned the missing
    // days as new children of this row — the "edit adds 4 events" bug. Fix: this
    // row keeps whatever single day it already represented; any newly-added
    // weekdays become NEW sibling root chains instead (mirrors the multi-day
    // block in POST /).
    // ── A7 (2026-11-06): schedule change on scope=all ──────────────────────────
    // daily <-> weekly, or a different set of weekdays. Unticked weekday chains are
    // RETIRED (repeat_stopped_at set, open rows soft-deleted; submitted/approved/paid
    // rows are kept), new weekdays/daily get new root chains in the SAME series.
    // Monthly (or any other type) is not supported here — 400.
    let resched = null;
    if (req.body.scope === 'all' && old.series_id && old.repeat_type && old.repeat_type !== 'none'
        && (req.body.repeat_type !== undefined || req.body.repeat_days !== undefined)) {
      const { rows: liveRoots } = await db.query(
        `SELECT id, repeat_days, repeat_type FROM chores
          WHERE series_id=$1 AND parent_chore_id IS NULL AND deleted_at IS NULL AND repeat_stopped_at IS NULL`,
        [old.series_id]);
      const curType = old.repeat_type;
      const curDays = liveRoots.filter(r => r.repeat_type === 'weekly')
        .map(r => Array.isArray(r.repeat_days) && r.repeat_days.length ? Number(r.repeat_days[0]) : null)
        .filter(d => Number.isInteger(d));
      let D = null;
      if (repeat_type === 'weekly') {
        const given = req.body.repeat_days !== undefined && Array.isArray(repeat_days) ? repeat_days : [];
        D = [...new Set(given.map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
        if (!D.length) return res.status(400).json({ error: 'repeat_days (weekdays 0-6) is required for a weekly schedule', field: 'repeat_days' });
      }
      const same = repeat_type === curType && (
        repeat_type === 'daily' ||
        (repeat_type === 'weekly' && D.length === new Set(curDays).size && D.every(d => curDays.includes(d))) ||
        (repeat_type !== 'weekly' && repeat_type !== 'daily'));
      if (!same) {
        if (!['daily', 'weekly'].includes(repeat_type) || !['daily', 'weekly'].includes(curType)) {
          return res.status(400).json({ error: 'Changing a schedule to or from monthly is not supported yet', field: 'repeat_type' });
        }
        if (curType === 'weekly' && repeat_type === 'weekly') {
          resched = {
            retire: liveRoots.filter(r => !D.includes(Number(r.repeat_days && r.repeat_days[0]))).map(r => r.id),
            create: D.filter(d => !curDays.includes(d)).map(d => ({ type: 'weekly', day: d })),
          };
        } else {
          resched = {
            retire: liveRoots.map(r => r.id),
            create: repeat_type === 'weekly' ? D.map(d => ({ type: 'weekly', day: d })) : [{ type: 'daily', day: null }],
          };
        }
      }
    }

    let effectiveRepeatDays = repeat_days;
    let newWeekdaySiblingDays = [];
    if (repeat_type === 'weekly' && Array.isArray(repeat_days) && repeat_days.length > 1) {
      const ownDay = Array.isArray(old.repeat_days) && old.repeat_days.length
        ? Number(old.repeat_days[0])
        : Number(repeat_days[0]);
      effectiveRepeatDays = [ownDay];
      const familyMap = await weeklyFamilyDayMap(old.series_id);
      newWeekdaySiblingDays = repeat_days.map(Number).filter(d => d !== ownDay && !familyMap.has(d));
    }

    if (resched) { effectiveRepeatDays = old.repeat_days; newWeekdaySiblingDays = []; }
    const rowRepeatType = resched ? old.repeat_type : repeat_type;

    // 1. Update the chore row in-place — ID unchanged, all FK associations stay intact
    await db.query(
      `UPDATE chores SET
         task_name=$1, assigned_user_id=$2,
         base_units=$3, rate_per_unit=$4, is_paid_chore=$5, unpaid_reason=$6, pay_immediately=$7,
         adjusted_units=$8, adjustment_reason=$9,
         due_date=$10, deadline_enforced=$11, auto_remove_days=$12,
         repeat_type=$13, repeat_days=$14, repeat_interval=$15,
         window_start=$16, window_end=$17, require_proof=$18, nag_interval_minutes=$19, nag_escalate=$20,
         updated_at=NOW()
       WHERE id=$21`,
      [
        task_name, assigned_user_id,
        base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
        adjusted_units, adjustment_reason,
        due_date, deadline_enforced, auto_remove_days,
        rowRepeatType, effectiveRepeatDays, repeat_interval,
        window_start, window_end, require_proof, nag_interval_minutes, nag_escalate,
        choreId,
      ]
    );
    // Nag interval is a series-wide setting: push it to already-spawned open instances.
    if (old.series_id && (nag_interval_minutes !== old.nag_interval_minutes || nag_escalate !== old.nag_escalate)) {
      await db.query(
        `UPDATE chores SET nag_interval_minutes=$1, nag_escalate=$3 WHERE series_id=$2 AND status IN ('assigned','rejected') AND deleted_at IS NULL`,
        [nag_interval_minutes, old.series_id, nag_escalate]
      );
    }

    // late_unpaid toggle: whole series with scope=all, otherwise just this row.
    if (req.body.late_unpaid !== undefined) {
      const lu = req.body.late_unpaid === true || req.body.late_unpaid === 'true' || req.body.late_unpaid === '1';
      if (req.body.scope === 'all' && old.series_id) {
        await db.query('UPDATE chores SET late_unpaid=$1 WHERE series_id=$2 AND deleted_at IS NULL', [lu, old.series_id]);
      } else {
        await db.query('UPDATE chores SET late_unpaid=$1 WHERE id=$2', [lu, choreId]);
      }
    }

    // No-AI-review toggle: always the whole series, whatever the scope (it describes the chore itself).
    // Deleted rows too, or the insert trigger (migration 031) would hand the old value back to new rows.
    if (req.body.skip_ai_review !== undefined) {
      await db.query('UPDATE chores SET skip_ai_review=$1 WHERE series_id=$2', [isTrue(req.body.skip_ai_review), old.series_id]);
    }

    // 1a. scope='all' — apply the edit to the whole series. The PWA's scope picker
    // sends scope=all here, and this handler used to ignore it entirely: only the one
    // row changed (2026-11-06: "Clean the Upstairs Bathroom" time/window edit left
    // every future day on the old values). Each row keeps its own DATE and weekday
    // (repeat_days is per-chain and is never cascaded); only shared fields and the
    // time-of-day move. Roots are included whatever their status — the root is the
    // schedule (see CLAUDE.md), so spawns must pick the new values up too.
    if (req.body.scope === 'all' && old.series_id && repeat_type && repeat_type !== 'none') {
      await db.query(
        `UPDATE chores SET task_name=$1, assigned_user_id=$2,
                window_start=$3, window_end=$4, deadline_enforced=$5,
                auto_remove_days=$6, require_proof=$7, updated_at=NOW()
          WHERE series_id=$8 AND id != $9 AND deleted_at IS NULL
            AND (status IN ('assigned','rejected') OR parent_chore_id IS NULL)`,
        [task_name, assigned_user_id, window_start, window_end, deadline_enforced,
         auto_remove_days, require_proof, old.series_id, choreId]
      );
      // Time-of-day: if the edit moved it, move every sibling's due time (date kept).
      // getHours() — local time, same as the rest of the app (never UTC).
      if (due_date && old.due_date) {
        const nd = new Date(due_date), od = new Date(old.due_date);
        if (nd.getHours() !== od.getHours() || nd.getMinutes() !== od.getMinutes()) {
          const { rows: sibs } = await db.query(
            `SELECT id, due_date FROM chores
              WHERE series_id=$1 AND id != $2 AND deleted_at IS NULL AND due_date IS NOT NULL
                AND (status IN ('assigned','rejected') OR parent_chore_id IS NULL)`,
            [old.series_id, choreId]);
          for (const r of sibs) {
            const d = new Date(r.due_date);
            d.setHours(nd.getHours(), nd.getMinutes(), 0, 0);
            await db.query('UPDATE chores SET due_date=$1 WHERE id=$2', [d, r.id]);
          }
        }
      }
    }

    // 1c. Create sibling root chains for any newly-selected weekdays this family
    // doesn't already cover (e.g. adding "Tuesday" to a Mon/Wed/Fri chore).
    for (const day of newWeekdaySiblingDays) {
      const dayDue = new Date(due_date || old.due_date || Date.now());
      const diff = (day - dayDue.getDay() + 7) % 7;
      dayDue.setDate(dayDue.getDate() + diff);
      await db.query(
        `INSERT INTO chores
           (task_name, assigned_user_id, created_by_user_id,
            base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
            due_date, deadline_enforced, auto_remove_days,
            repeat_type, repeat_days, repeat_interval,
            window_start, window_end, require_proof, series_id, nag_interval_minutes, nag_escalate, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'weekly',$12,$13,$14,$15,$16,$17,$18,$19,'assigned')`,
        [
          task_name, assigned_user_id, req.user.id,
          base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
          dayDue, deadline_enforced, auto_remove_days,
          [day], repeat_interval,
          window_start, window_end, require_proof,
          // Newly-added weekday joins the existing series — same recurring chore.
          old.series_id, nag_interval_minutes, nag_escalate,
        ]
      );
    }

    if (newWeekdaySiblingDays.length) {
      await db.query(
        `UPDATE chores SET late_unpaid=(SELECT late_unpaid FROM chores WHERE id=$2)
          WHERE series_id=$1 AND late_unpaid IS DISTINCT FROM (SELECT late_unpaid FROM chores WHERE id=$2)`,
        [old.series_id, choreId]);
    }

    // 1d. A7 execute: retire dropped chains, then create the new ones (same series).
    let reschedInfo = null;
    if (resched) {
      // prereqs of the family, to re-link on the new chains
      const { rows: pr } = await db.query(
        `SELECT DISTINCT required_chore_id FROM chore_prerequisites
          WHERE chore_id IN (SELECT id FROM chores WHERE series_id=$1)`, [old.series_id]);
      const prereqIds = pr.map(r => r.required_chore_id);
      let removed = 0;
      for (const rootId of resched.retire) {
        await db.query('UPDATE chores SET repeat_stopped_at=NOW(), updated_at=NOW() WHERE id=$1', [rootId]);
        const r = await db.query(
          `UPDATE chores SET status='deleted', deleted_at=NOW(), deleted_by_user_id=$1, updated_at=NOW()
            WHERE series_id=$2 AND status IN ('assigned','rejected') AND deleted_at IS NULL
              AND (id=$3 OR parent_chore_id=$3)`, [req.user.id, old.series_id, rootId]);
        removed += r.rowCount;
      }
      // First due for a new chain: the edited time-of-day on the next matching day, never in the past.
      const nowD = config.getNow();
      const base = new Date(due_date || old.due_date || nowD);
      const firstDue = (dow) => {
        const t = new Date(Math.max(base.getTime(), nowD.getTime()));
        t.setHours(base.getHours(), base.getMinutes(), 0, 0);
        if (dow !== null) t.setDate(t.getDate() + ((dow - t.getDay() + 7) % 7));
        if (t < nowD) t.setDate(t.getDate() + (dow !== null ? 7 : 1));
        return t;
      };
      const created = [];
      for (const c of resched.create) {
        const { rows: ins } = await db.query(
          `INSERT INTO chores
             (task_name, assigned_user_id, created_by_user_id,
              base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
              due_date, deadline_enforced, auto_remove_days,
              repeat_type, repeat_days, repeat_interval,
              window_start, window_end, require_proof, series_id, nag_interval_minutes, nag_escalate, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'assigned')
           RETURNING id`,
          [task_name, assigned_user_id, req.user.id,
           base_units, rate_per_unit, is_paid_chore, unpaid_reason, pay_immediately,
           firstDue(c.day), deadline_enforced, auto_remove_days,
           c.type, c.type === 'weekly' ? [c.day] : null, repeat_interval,
           window_start, window_end, require_proof, old.series_id, nag_interval_minutes, nag_escalate]);
        created.push({ id: ins[0].id, type: c.type, day: c.day });
      }
      if (created.length) {
        await db.query(
          `UPDATE chores SET late_unpaid=(SELECT late_unpaid FROM chores WHERE id=$2) WHERE id = ANY($1)`,
          [created.map(c => c.id), choreId]);
      }
      if (prereqIds.length && created.length) {
        await linkPrereqsDayAware(created.map(c => ({ id: c.id, day: c.day })), prereqIds);
      }
      await logAction(choreId, req.user.id, req.user.name, 'edited',
        `Schedule changed: ${resched.retire.length} chain(s) stopped (${removed} open removed), ${created.length} created`);
      reschedInfo = { stopped_roots: resched.retire, open_removed: removed, created_roots: created };
    }

    // 1b. If payment changed on a repeating chore, cascade to already-spawned pending instances
    //     AND the root template so future spawns use the new rate.
    if (paymentChanged && repeat_type && repeat_type !== 'none') {
      // Series-scoped (migration 022). One statement now covers both the pending
      // instances and the root templates — they're the same family by definition.
      await db.query(
        `UPDATE chores SET base_units=$1, rate_per_unit=$2, is_paid_chore=$3, updated_at=NOW()
          WHERE series_id=$4 AND id != $5
            AND (status='assigned' OR parent_chore_id IS NULL)`,
        [base_units, rate_per_unit, is_paid_chore, old.series_id, choreId]
      );
    }

    // 2. Add new note if provided
    const notes = req.body.notes;
    if (notes && notes.trim()) {
      await db.query(
        'INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,$4)',
        [choreId, req.user.id, notes.trim(), 'task']
      );
    }

    // 3. Save any newly uploaded reference images (directory is uploads/images/{choreId}/ — unchanged)
    if (req.files && req.files.length) {
      for (const file of req.files) {
        const imgPath = await saveImage(file.buffer, choreId, 'reference', file.originalname);
        await db.query(
          'INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename) VALUES ($1,$2,$3,$4,$5)',
          [choreId, imgPath, 'reference', req.user.id, file.originalname]
        );
      }
    }

    // 4. Recalculate reminders if provided
    const _remR = parseJsonField(req.body.reminders, 'reminders', res);
    if (req.body.reminders && !_remR.ok) return;
    const newReminders = _remR.value;
    if (newReminders !== null && due_date) {
      await saveChoreReminders(choreId, newReminders, due_date);
    }

    // 5. Update prerequisites — target every weekday chain in this chore's family
    //    (multi-day-weekly chores are N independent root chains, one per weekday),
    //    matching each weekday to the SAME weekday of a multi-day prereq. See
    //    linkPrereqsDayAware for why a fixed prereq id mirrored to every weekday
    //    silently zeroed out payouts on every day except the one it matched.
    const _prereqs = parseJsonField(req.body.prerequisite_chore_ids, 'prerequisite_chore_ids', res);
    if (req.body.prerequisite_chore_ids && !_prereqs.ok) return;
    if (_prereqs.value !== null) {
      const prereqTarget = old.parent_chore_id ?? choreId;
      const targetFamily = repeat_type === 'weekly'
        ? Array.from((await weeklyFamilyDayMap(old.series_id)).entries())
            .map(([day, id]) => ({ id, day }))
        : [{ id: prereqTarget, day: null }];
      const targets = Array.from(new Set([prereqTarget, choreId, ...targetFamily.map(f => f.id)]));

      const prereqIds = (_prereqs.value || []).map(Number).filter(id => id && !targets.includes(id));
      // Wipe existing rows on every target + the original instance row
      await db.query(
        `DELETE FROM chore_prerequisites WHERE chore_id = ANY($1::int[])`,
        [targets]
      );
      await linkPrereqsDayAware(targetFamily, prereqIds);
    }

    // 6. Log the edit
    await logAction(choreId, req.user.id, req.user.name, 'edited', `Edited chore`);

    // 6b. Re-cache TTS to include any new notes/prereqs
    recacheChoreTts(choreId);

    // 7. Return the updated chore
    const { rows: final } = await db.query('SELECT * FROM chores WHERE id=$1', [choreId]);
    if (catchaRequested(req)) maybeCatchaComment(final[0], { force: true });
    res.json(reschedInfo ? { ...final[0], reschedule: reschedInfo } : final[0]);

    // 7. Send notification to assigned user (after response)
    const dueDateChanged = String(old.due_date) !== String(due_date);
    const rescheduleNote = req.body.reschedule_note ? req.body.reschedule_note.trim() : '';
    if (dueDateChanged) {
      const dateStr = due_date ? new Date(due_date).toLocaleString() : 'removed';
      const body = rescheduleNote ? `${rescheduleNote} — Now due: ${dateStr}` : `Now due: ${dateStr}`;
      sendNotificationToUser(assigned_user_id, {
        title: `Due date changed: ${task_name}`,
        body,
        tag: `due-changed-${choreId}`,
        data: { choreId, type: 'due_date_changed' },
      }).catch(console.warn);
    } else {
      const body = rescheduleNote || `${req.user.name} made changes to this chore`;
      sendNotificationToUser(assigned_user_id, {
        title: `Chore updated: ${task_name}`,
        body,
        tag: `chore-edited-${choreId}`,
        data: { choreId, type: 'chore_edited' },
      }).catch(console.warn);
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Database error' });
  }
});

// ── GET /api/chores/:id/reminders ─────────────────────────────────────────────

router.get('/:id/reminders', requireAuth, requireParent, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM chore_reminders WHERE chore_id=$1 ORDER BY remind_at ASC`,
      [req.params.id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.recacheChoreTts = recacheChoreTts;
module.exports.attachChoreAudio = attachChoreAudio;
module.exports.maybeCatchaComment = maybeCatchaComment;
module.exports.precacheChore = precacheChore;
