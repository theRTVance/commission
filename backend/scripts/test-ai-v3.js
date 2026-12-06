#!/usr/bin/env node
/** v3 — tight single-call Haiku prompt. Runs 5 cases, adds notes. */
const path = require('path');
const fs = require('fs');
const Anthropic = require('@anthropic-ai/sdk');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const db = require(path.join(__dirname, '..', 'src', 'db'));
const config = require(path.join(__dirname, '..', 'src', 'config'));
const HAIKU = 'claude-haiku-4-5-20251001';
const ADMIN = 1;
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// clone -> source
const CASES = [
  { clone: 639, source: 545, name: 'Stack the cushion' },
  { clone: 640, source: 544, name: 'Put away stuffed animals' },
  { clone: 664, source: 547, name: 'Pick up small toys' },
  { clone: 665, source: 504, name: 'Organize desk area' },
  { clone: 666, source: 506, name: 'Pick up headphones' },
];

const PROMPT = (taskName) => `Chore: "${taskName}"

Two images: IMAGE 1 = before, IMAGE 2 = after proof.

Evidence of sight (you MUST fill these from IMAGE 2 only — copying image 1 content is an instant fail):
- img2_colors: top 3 colors in image 2
- img2_only: 2 objects in image 2 that are NOT in image 1
- img1_only: 2 objects in image 1 that are NOT in image 2

Rules:
- Scene differs entirely (selfie, wrong room) → "wrong_scene"
- Item area obstructed, cropped, or too blurred → "location_blocked"
- Item handled (moved, contained, gone to its place) → "done". A pile in a basket counts as put away.
- Item still present in original state → "not_done"
- Ignore surrounding clutter — it belongs to OTHER chores, not this one.

Confidence 50-100 on the verdict (not on finding the item):
  90+ direct visual evidence
  70-89 strong context
  50-69 mixed
  <50 use "unsure"

Return only:
{
  "img2_colors":["...","...","..."],
  "img2_only":["...","..."],
  "img1_only":["...","..."],
  "verdict":"done|not_done|wrong_scene|location_blocked|unsure",
  "confidence":50-100,
  "reason":"one sentence from image 2"
}`;

async function loadImg(rel) {
  return fs.readFileSync(path.join(config.UPLOAD_DIR, rel.replace(/^.*uploads\/images\//, '')));
}

async function main() {
  for (const c of CASES) {
    console.log(`\n=== ${c.clone}: ${c.name} ===`);
    const { rows: imgs } = await db.query(
      `SELECT image_path, image_type, original_filename FROM chore_images WHERE chore_id=$1`,
      [c.source]
    );
    const ref = imgs.find(i => i.image_type === 'reference' && /bulk_full/.test(i.original_filename || ''))
             || imgs.filter(i => i.image_type === 'reference').slice(-1)[0];
    const proof = imgs.find(i => i.image_type === 'proof');

    const refBuf = await loadImg(ref.image_path);
    const proofBuf = await loadImg(proof.image_path);

    const msg = await client.messages.create({
      model: HAIKU, max_tokens: 1024,
      messages: [{ role: 'user', content: [
        { type: 'text', text: PROMPT(c.name) },
        { type: 'text', text: 'IMAGE 1 — BEFORE:' },
        { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: refBuf.toString('base64') } },
        { type: 'text', text: 'IMAGE 2 — AFTER:' },
        { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: proofBuf.toString('base64') } },
      ]}],
    });
    const raw = msg.content[0].text.trim().replace(/^```json\n?/, '').replace(/\n?```$/, '');
    let v;
    try { v = JSON.parse(raw); } catch { v = { verdict: 'parse_error', reason: raw.slice(0,300) }; }
    console.log(`  ${v.verdict} @ ${v.confidence}% — ${v.reason}`);

    const note = `🤖 Haiku v3: ${v.verdict} @ ${v.confidence}% — ${v.reason}
img2 colors: ${(v.img2_colors||[]).join(', ')}
img2-only: ${(v.img2_only||[]).join(', ')}
img1-only: ${(v.img1_only||[]).join(', ')}`;
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,'comment')`,
      [c.clone, ADMIN, note]
    );
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
