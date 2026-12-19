/**
 * Chore detection from photos (bulk-detect).
 *
 * Rewritten 2026-11-15 after the 10-model bake-off (see the todo/notes of that date):
 *   - ONE engine for one photo or many (was two near-copies with different prompts).
 *   - Every call goes through aiProvider.complete(): provider fallback (Anthropic <-> OpenRouter),
 *     text-block lookup, refusal handling, and bounded thinking.
 *   - Prompt splits by object KIND ("blue cup" and "blue shoes" are two chores — the old prompt said
 *     "group similar items" and "merge", which is why a busy photo came back as 3 chores).
 *   - Boxes are asked for on a 0-1000 grid (fractions were coarse: 0.3/0.4/0.7 guesses).
 *   - Duplicate angles use stable ids (`id` / `duplicate_of_id`), not a position in the output array.
 *     The old position scheme silently DROPPED a chore whenever the model pointed at the wrong slot.
 *   - A model failure THROWS. It used to be swallowed by the route and shown as "nothing detected".
 *
 * Exports:
 *   detectChoresInImage(buffer, mimeType, hasMarkup, tier, opts)  → [{task_name, notes, bbox, image_index, alt_image_indices}]
 *   detectChoresInImages(entries, tier, opts)                      → same, one call for the whole batch
 *   isConfigured() → boolean
 *   _client — test seam only: an object with messages.create() that bypasses aiProvider
 */

const sharp = require('sharp');
const fs   = require('fs');
const path = require('path');
const aiProvider = require('./aiProvider');

function featureEnabled() { return process.env.BULK_DETECT_ENABLED !== 'false'; }
function activeProvider() { return (process.env.BULK_DETECT_PROVIDER || 'anthropic').toLowerCase(); }

// Test seam. Production never sets this; aiProvider owns the real client.
let _testClient = null;

function isConfigured() {
  if (!featureEnabled()) return false;
  if (_testClient) return true;
  return activeProvider() === 'openrouter' ? !!process.env.OPENROUTER_API_KEY : !!process.env.ANTHROPIC_API_KEY;
}

// Claude Vision hard limit is 5 MB raw bytes. Downscale anything over 4.75 MB.
const MAX_BYTES = 4_750_000;
async function fitUnderClaudeLimit(buffer, mimeType) {
  if (buffer.length <= MAX_BYTES) return { buffer, mimeType };
  const meta = await sharp(buffer).metadata();
  let width = meta.width || 2000;
  let out = buffer;
  for (let i = 0; i < 5 && out.length > MAX_BYTES; i++) {
    width = Math.floor(width * 0.75);
    out = await sharp(buffer).resize({ width }).webp({ quality: 82 }).toBuffer();
  }
  return { buffer: out, mimeType: 'image/webp' };
}

const BBOX_LOG = path.join(__dirname, '../../logs/bbox-debug/bbox.log');
function bboxLog(entry) {
  if (process.env.BBOX_LOG === 'off') return;   // tests must not write mock rows into the real log
  try {
    fs.appendFileSync(BBOX_LOG, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  } catch {}
}

// Tiers. Haiku 5.5 won the bake-off on cost and reliability; Sonnet/Opus are NOT validated for box accuracy.
const TIER_MODELS = {
  low:  'claude-haiku-5-5',    // ~$0.0014/photo measured
  mid:  'claude-sonnet-5-5',
  god:  'claude-opus-5-5',
};

// THINKING: the 5.5 models think by default and thinking tokens come out of max_tokens. Effort 'low' keeps
// it short; the generous cap means thinking can never starve the answer (a 1024 cap would).
const MAX_TOKENS = 8000;

// ── Prompt ───────────────────────────────────────────────────────────────────

const CORE_RULES = `You are making a chore list for a family chore board. The chores are for a 6-year-old, who can only hold ONE small job in mind at a time, so many small, clear chores are better than a few big ones.

HOW TO SPLIT (most important):
- One chore = ONE kind of object. Different kinds of things are ALWAYS different chores, even when they sit right next to each other. "Shoes", "backpack", "cup", "plate", "toys", "trash", "clothes", "papers" and "cords" are each their own chore.
- Group items into one chore only when they are the SAME kind and in the SAME spot (4 socks on the floor = one "Pick up socks" chore). The same kind of item in two clearly different places = two chores.
- NEVER make a whole-room or whole-surface chore such as "Clean the desk", "Tidy the room" or "Organize the area". Name the actual things.
- Each chore must be finishable by a 6-year-old in about 1-2 minutes.
- Do NOT merge chores to make the list shorter. A busy photo should give roughly 6-15 chores.
- BEFORE answering, silently list every kind of out-of-place or dirty item you can see, then make sure each kind has its own chore.

NAMES:
- task_name = an action verb, an optional adjective, then ONE noun. Examples: "Pick up yellow cup", "Put away backpack", "Throw away paper towels". 2-5 words, readable by a 7-year-old.
- Name the real object. NEVER use vague words: thing, thingy, stuff, item, object, junk, clutter, mess. If you cannot tell what something is, describe what you SEE ("Pick up green plastic cup"), or leave it out if it is not clearly out of place.
- One noun per name. Never list several objects in one name ("cup, bowl and plate" = three chores).
- Every task_name in your list MUST be different from every other. For two chores with the same kind of object, add a color or a place: "Pick up socks by couch", "Pick up socks by bed".

NOTES (clinical): ONE short factual sentence, 15 words or fewer, written like a work order. State what is there and what to do. Small words. No cheer, no praise, no exclamation marks, no emoji, no "please".
  Good: "Three plates on the desk; carry them to the kitchen sink."   Good: "Wet towel on the bed; hang it on the hook."
  Bad: "Great job tidying up! Let's put these away!"

BOXES: draw a TIGHT box around ONLY that chore's items. It must not include other chores' items and must never be the whole photo. Use integers on a 0-1000 grid: (0,0) is the top-left corner of the image, (1000,1000) the bottom-right. "left" and "right" are horizontal, "top" and "bottom" vertical, right > left, bottom > top.`;

function buildPrompt({ multi, hasMarkup, guideRails }) {
  let detect = '';
  if (guideRails) {
    detect = `FOCUS: look ONLY for "${guideRails}". Find every instance visible; each instance is one chore. Detect nothing else.`;
  }
  const markup = hasMarkup
    ? '\nMARKED-UP IMAGES: a parent circled or highlighted areas. Make ONE chore for EACH marked area, named for what is inside it, and IGNORE everything unmarked.'
    : '';
  const idRule = multi
    ? `
IDS: give every chore a unique integer "id" (1, 2, 3 ... in the order you list them) and an "image_index" (the image its box is drawn on).
CROSS-IMAGE RULE: when a later image shows the SAME physical item or pile you already listed from an earlier image (different angle or distance), still list it, but set "duplicate_of_id" to the id of the FIRST listing. Only do this for the very same physical object. Two different objects of the same kind are separate chores with "duplicate_of_id": null.`
    : '';
  const shape = multi
    ? '{"id":1,"image_index":0,"task_name":"Pick up shoes","notes":"Shoes by the door; put them on the rack.","box":{"left":120,"top":560,"right":340,"bottom":700},"duplicate_of_id":null}'
    : '{"task_name":"Pick up shoes","notes":"Shoes by the door; put them on the rack.","box":{"left":120,"top":560,"right":340,"bottom":700}}';
  return `${CORE_RULES}${markup}${detect ? '\n\n' + detect : ''}${idRule}

Think briefly, then return ONLY a JSON array with no other text:
[${shape}]
If nothing needs doing, return [].`;
}

// ── Parsing ──────────────────────────────────────────────────────────────────

/** Any box shape the model might return → [x, y, w, h] as 0-1 fractions, or null. */
function normalizeBox(b) {
  let l, t, r, bt;
  if (b && typeof b === 'object' && !Array.isArray(b) && b.left != null && b.top != null && b.right != null && b.bottom != null) {
    l = parseFloat(b.left); t = parseFloat(b.top); r = parseFloat(b.right); bt = parseFloat(b.bottom);
  } else if (Array.isArray(b) && b.length === 4) {
    // Legacy array fallback — corners [x1,y1,x2,y2].
    // ⚠️ REGRESSION TRAP (fixed 3x): never guess between corner and xywh formats with a heuristic like
    // `c>a && d>b` — it fires on BOTH and shrank boxes. Named fields are the contract; this is a last resort.
    [l, t, r, bt] = b.map(v => parseFloat(v));
  } else return null;
  if ([l, t, r, bt].some(v => !Number.isFinite(v))) return null;
  // The prompt asks for 0-1000. Accept 0-1 fractions too (older replies, tests, other models).
  const scale = Math.max(l, t, r, bt) <= 1 ? 1 : 1000;
  const c = v => Math.max(0, Math.min(1, v / scale));
  l = c(l); t = c(t); r = c(r); bt = c(bt);
  if (r <= l) r = Math.min(1, l + 0.05);
  if (bt <= t) bt = Math.min(1, t + 0.05);
  return [l, t, Math.max(0.01, r - l), Math.max(0.01, bt - t)];
}

/** Pull every COMPLETE top-level {...} object out of a (possibly truncated) JSON array, ignoring braces inside strings. */
function salvageObjects(t) {
  const start = t.indexOf('[');
  if (start < 0) return [];
  const out = [];
  let depth = 0, inStr = false, esc = false, objStart = -1;
  for (let i = start + 1; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') { if (depth === 0) objStart = i; depth++; }
    else if (c === '}') {
      depth--;
      if (depth === 0 && objStart >= 0) { try { out.push(JSON.parse(t.slice(objStart, i + 1))); } catch {} objStart = -1; }
      if (depth < 0) depth = 0;
    }
  }
  return out;
}

/**
 * Model text → array. A reply cut off by max_tokens (the OpenRouter fallback did this on an 8-photo batch) used to
 * throw away every chore it had already written; now the complete objects are kept.
 */
function parseJsonArray(text) {
  const t = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```json\s*|```/g, '');
  const m = t.match(/\[[\s\S]*\]/);
  if (m) {
    try { const arr = JSON.parse(m[0]); if (Array.isArray(arr)) return arr; } catch { /* fall through to salvage */ }
  }
  const salvaged = salvageObjects(t);
  if (salvaged.length) { bboxLog({ stage: 'parse_salvaged', kept: salvaged.length }); return salvaged; }
  throw new Error(`The AI returned an answer that could not be read (${m ? 'bad JSON' : 'no JSON list'}).`);
}

// ── Model call ───────────────────────────────────────────────────────────────

async function callModel(content, tier, meta) {
  const model = TIER_MODELS[tier] || TIER_MODELS.mid;
  if (_testClient) {
    const blocks = content.map(b => b.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: b.mimeType, data: b.base64 } } : b);
    const msg = await _testClient.messages.create({ model, max_tokens: MAX_TOKENS, messages: [{ role: 'user', content: blocks }] });
    const tb = (msg.content || []).find(b => b.type === 'text');
    if (!tb) throw new Error('No text block in response');
    return tb.text.trim();
  }
  // On OpenRouter-primary installs the model comes from env (tier names are Anthropic IDs and would 404 there).
  return aiProvider.complete('BULK_DETECT', {
    content, maxTokens: activeProvider() === 'anthropic' ? MAX_TOKENS : 12000, effort: 'low', meta,
    model: activeProvider() === 'anthropic' ? model : undefined,
  });
}

// ── Engine ───────────────────────────────────────────────────────────────────

/**
 * @param {Array<{buffer:Buffer,mimeType?:string,originalname?:string}>} entries
 * @param {string} tier  'low' | 'mid' | 'god'
 * @param {{guideRails?:string, bulkNotes?:string}} opts
 */
async function detect(entries, tier, { guideRails = '', bulkNotes = '' } = {}) {
  if (!featureEnabled()) throw new Error('Bulk chore-detection is not enabled — run the setup wizard or set BULK_DETECT_ENABLED=true');
  if (!isConfigured()) throw new Error('Bulk chore-detection has no API key configured');
  const multi = entries.length > 1;

  const fitted = await Promise.all(entries.map(async (entry, i) => {
    let { buffer } = await fitUnderClaudeLimit(entry.buffer, entry.mimeType || 'image/webp');
    let meta = await sharp(buffer).metadata();
    // The declared type MUST match the bytes: a JPEG saved as ".webp" (or uploaded with the wrong header) gets a
    // 400 from Anthropic ("specified using image/webp ... appears to be image/jpeg"). Trust the pixels, not the name.
    const SNIFFED = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
    let mimeType = SNIFFED[meta.format];
    if (!mimeType) { buffer = await sharp(buffer).jpeg({ quality: 85 }).toBuffer(); mimeType = 'image/jpeg'; meta = await sharp(buffer).metadata(); }
    bboxLog({ stage: 'image_prep', idx: i, declared: entry.mimeType, sniffed: mimeType, bytes: buffer.length, w: meta.width, h: meta.height });
    return { b64: buffer.toString('base64'), mimeType, markup: /markup/i.test(entry.originalname || ''), index: i };
  }));
  const hasMarkup = fitted.some(f => f.markup);

  const content = [];
  for (const f of fitted) {
    if (multi) content.push({ type: 'text', text: `--- IMAGE ${f.index}${f.markup ? ' (MARKED UP — focus only on circled/highlighted areas)' : ''} ---` });
    content.push({ type: 'image', mimeType: f.mimeType, base64: f.b64 });
  }
  content.push({ type: 'text', text: buildPrompt({ multi, hasMarkup, guideRails }) });

  const meta = {};
  const t0 = Date.now();
  let text;
  try {
    text = await callModel(content, tier, meta);
  } catch (e) {
    bboxLog({ stage: 'detect_error', tier, images: fitted.length, ms: Date.now() - t0, err: String(e.message).slice(0, 400) });
    throw e;
  }
  bboxLog({ stage: 'raw_response', tier, provider: meta.provider, model: meta.model, images: fitted.length, ms: Date.now() - t0, text: text.slice(0, 3000) });

  let raw;
  try { raw = parseJsonArray(text); }
  catch (e) { bboxLog({ stage: 'parse_fail', err: e.message, text: text.slice(0, 1500) }); throw e; }

  // ── Build proposals ────────────────────────────────────────────────────────
  const items = raw
    .filter(x => x && typeof x === 'object' && String(x.task_name || '').trim())
    .map((x, i) => {
      const box = normalizeBox(x.box || x.bbox);
      if (!box) bboxLog({ stage: 'bbox_skip', task: x.task_name, bbox: x.box || x.bbox });
      else bboxLog({ stage: 'bbox_convert', task: x.task_name, raw_claude: x.box || x.bbox, converted_xywh: box });
      let notes = String(x.notes || '').trim();
      if (bulkNotes) notes = notes ? `${notes} ${bulkNotes}` : bulkNotes;
      const imageIndex = multi && Number.isInteger(+x.image_index) && +x.image_index >= 0 && +x.image_index < fitted.length ? +x.image_index : 0;
      return {
        _id: x.id != null && Number.isFinite(+x.id) ? +x.id : i + 1,
        _dupOf: x.duplicate_of_id != null && Number.isFinite(+x.duplicate_of_id) ? +x.duplicate_of_id : null,
        task_name: String(x.task_name).trim(), notes, bbox: box || [0, 0, 1, 1], image_index: imageIndex, alt_image_indices: [],
      };
    });

  // Resolve duplicate angles by id. A duplicate whose primary can't be resolved stays a chore of its own:
  // the old position-based scheme dropped it silently.
  const byId = new Map();
  for (const it of items) if (!byId.has(it._id)) byId.set(it._id, it);
  const resolvePrimary = (it) => {
    let cur = it, hops = 0;
    while (cur && cur._dupOf !== null && hops++ < 4) {
      const next = byId.get(cur._dupOf);
      if (!next || next === it) return null;
      cur = next;
    }
    return cur && cur !== it ? cur : null;
  };
  const proposals = [];
  for (const it of items) {
    const primary = multi && it._dupOf !== null ? resolvePrimary(it) : null;
    if (primary && primary.image_index !== it.image_index) {
      if (!primary.alt_image_indices.includes(it.image_index)) primary.alt_image_indices.push(it.image_index);
      continue;                                  // same object, other angle: merged into the primary
    }
    proposals.push(it);
  }
  for (const p of proposals) { delete p._id; delete p._dupOf; }
  return proposals;
}

async function detectChoresInImage(imageBuffer, mimeType = 'image/webp', hasMarkup = false, tier = 'mid', opts = {}) {
  return detect([{ buffer: imageBuffer, mimeType, originalname: hasMarkup ? 'markup' : '' }], tier, opts);
}

// BATCHING (2026-12-19): one reply listing every chore for 10-16 photos got cut off by max_tokens and
// parseJsonArray's salvage quietly kept only the first photos' chores. Up to BATCH_LIMIT photos go in one call;
// more than that go in batches of BATCH_SIZE. Any failed batch throws, so nothing is silently lost.
// Trade-off: a duplicate angle that lands in a different batch is no longer merged into one chore.
const BATCH_LIMIT = 4;
const BATCH_SIZE = 3;
function batchCount(n) { return n > BATCH_LIMIT ? Math.ceil(n / BATCH_SIZE) : 1; }

async function detectChoresInImages(imageEntries, tier = 'mid', opts = {}) {
  const { onProgress, ...detectOpts } = opts;
  const total = batchCount(imageEntries.length);
  if (total === 1) {
    const out = await detect(imageEntries, tier, detectOpts);
    if (onProgress) onProgress(1, 1);
    return out;
  }
  const all = [];
  for (let b = 0; b < total; b++) {
    const offset = b * BATCH_SIZE;
    const part = await detect(imageEntries.slice(offset, offset + BATCH_SIZE), tier, detectOpts);
    for (const p of part) {
      p.image_index += offset;
      p.alt_image_indices = (p.alt_image_indices || []).map(i => i + offset);
      all.push(p);
    }
    bboxLog({ stage: 'batch_done', batch: b + 1, of: total, items: part.length });
    if (onProgress) onProgress(b + 1, total);
  }
  return all;
}

module.exports = {
  detectChoresInImage, detectChoresInImages, batchCount, isConfigured, TIER_MODELS, bboxLog,
  _buildPrompt: buildPrompt, _normalizeBox: normalizeBox, _parseJsonArray: parseJsonArray, _salvageObjects: salvageObjects,
  get _client() { return _testClient; }, set _client(v) { _testClient = v; },
};
