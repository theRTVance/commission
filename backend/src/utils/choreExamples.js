/** Completed examples: approved proof photos of a chore series that the AI review compares against. */
const fs = require('fs');
const path = require('path');
const db = require('../db');
const config = require('../config');

const MAX = 3;
const abs = (rel) => path.join(config.UPLOAD_DIR, rel.replace(/^.*uploads\/images\//, ''));
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const toIds = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter(Number.isInteger))];

async function selected(seriesId) {
  const { rows } = await db.query(
    'SELECT id, image_path, source_image_id FROM chore_examples WHERE series_id=$1 ORDER BY id', [seriesId]);
  return rows;
}

const CANDIDATES = `
  SELECT ci.id AS image_id, ci.image_path, c.id AS chore_id, COALESCE(c.approved_at, c.paid_at, ci.created_at) AS date
    FROM chore_images ci JOIN chores c ON c.id = ci.chore_id
   WHERE c.series_id = $1 AND ci.image_type = 'proof' AND c.status IN ('approved','paid') AND c.deleted_at IS NULL`;

async function list(seriesId) {
  const sel = await selected(seriesId);
  const used = new Set(sel.map(s => s.source_image_id));
  const { rows } = await db.query(`${CANDIDATES} ORDER BY date DESC, ci.id DESC LIMIT 60`, [seriesId]);
  return { max: MAX, selected: sel, candidates: rows.filter(r => !used.has(r.image_id) && fs.existsSync(abs(r.image_path))) };
}

/** keep = example ids that stay; add = proof image ids to copy in. Everything else is removed. */
async function set(seriesId, { keep, add }, userId) {
  const current = await selected(seriesId);
  const kept = current.filter(e => toIds(keep).includes(e.id));
  const addIds = toIds(add).filter(id => !kept.some(e => e.source_image_id === id));
  if (kept.length + addIds.length > MAX) throw bad(`Pick at most ${MAX} examples`);

  const { rows: found } = await db.query(`${CANDIDATES} AND ci.id = ANY($2::int[])`, [seriesId, addIds]);
  if (found.length !== addIds.length || found.some(f => !fs.existsSync(abs(f.image_path))))
    throw bad('Only approved proof photos of this chore can be examples');

  for (const f of found) {
    const rel = path.join('examples', String(seriesId), `${f.image_id}_${path.basename(f.image_path)}`);
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    fs.copyFileSync(abs(f.image_path), abs(rel));
    await db.query(
      'INSERT INTO chore_examples (series_id, image_path, source_image_id, created_by) VALUES ($1,$2,$3,$4)',
      [seriesId, rel, f.image_id, userId]);
  }
  for (const e of current.filter(c => !kept.includes(c))) {
    await db.query('DELETE FROM chore_examples WHERE id=$1', [e.id]);
    try { fs.unlinkSync(abs(e.image_path)); } catch {}
  }
  return list(seriesId);
}

/** Normalized content blocks for the judgment prompt; [] when the series has no usable examples. */
async function promptBlocks(seriesId) {
  const bufs = [];
  for (const e of await selected(seriesId)) {
    try { bufs.push(fs.readFileSync(abs(e.image_path))); }
    catch (err) { console.error('[examples] unreadable:', e.image_path, err.message); }
  }
  if (!bufs.length) return [];
  return [
    { type: 'text', text:
      `APPROVED EXAMPLES: the next ${bufs.length} image(s) are past results of this same chore that the parent approved. They show what DONE looks like. ` +
      'Anything visible in an example (furniture or items that live there) is acceptable in IMAGE 2. ' +
      'These examples override the rule about ignoring surrounding clutter: if the area this chore covers in IMAGE 2 holds a loose item that appears in none of the examples, ' +
      'the verdict is "partial" or "not_done" and the reason names that item. Camera angle and lighting differences do not matter. Never describe the examples in img1_only or img2_only.' },
    ...bufs.flatMap((b, i) => [
      { type: 'text', text: `APPROVED EXAMPLE ${i + 1}:` },
      { type: 'image', mimeType: 'image/webp', base64: b.toString('base64') },
    ]),
  ];
}

module.exports = { MAX, list, set, promptBlocks };
