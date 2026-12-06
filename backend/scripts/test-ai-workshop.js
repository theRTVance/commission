#!/usr/bin/env node
/**
 * Workshop harness — reruns Haiku on 3 existing AITEST clones with a new
 * prompt that forces image-2-only evidence (to catch image-1 anchoring).
 */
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
const ADMIN_USER_ID = 1;
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// clone_id -> source_id
const CASES = [
  { clone: 638, source: 546, name: 'Pick up papers' },
  { clone: 639, source: 545, name: 'Stack the cushion' },
  { clone: 640, source: 544, name: 'Put away stuffed animals' },
];

const PROMPT = (taskName) => `You are confirming a chore has been completed. You give feedback to the manager who decides whether to approve. Be a calibrated judge — confidence is graded on calibration, not direction.

The chore is: "${taskName}"

You will see TWO images: the FIRST is the BEFORE, the SECOND is the AFTER proof.

═══════════════════════════════════════════════════════════════════
CRITICAL: We have evidence the model sometimes ignores image 2 and answers from image 1 only. To prove you actually looked at image 2, you MUST list concrete differences BEFORE judging.
═══════════════════════════════════════════════════════════════════

STEP 1 — BEFORE image (image 1)
List 2 key features (stable landmarks: walls, art, curtains, floor, furniture) and their relation to the chore item.

STEP 2 — AFTER image (image 2) — EVIDENCE OF SIGHT
Look AT IMAGE 2 ONLY. Do not reference image 1.
- image2_dominant_colors: top 3 colors actually visible in image 2
- image2_only_objects: 2 objects visible in image 2 that are NOT in image 1 (e.g. a new basket, a hand, different angle revealing new furniture)
- image1_only_objects: 2 objects visible in image 1 that are NOT in image 2 (e.g. the chore item itself if removed, clutter that's gone)

If you cannot list these honestly, return verdict "unsure". Do not fabricate.

STEP 3 — Scene match
Is image 2 the same physical area as image 1? Angle/lighting differ — that's fine. But landmarks should be recognizable. If image 2 is a selfie, different room, or unrelated: verdict = "wrong_scene".

STEP 4 — Judge
Using your STEP 2 observations about image 2, judge if the chore item was handled. "Put away" means contained/moved to its place — a pile in a basket counts as put away. The chore is the SPECIFIC item, not the whole room.

CONFIDENCE (verdict only, 50-100):
  90-100 direct visual evidence
  70-89  strong contextual evidence
  50-69  mixed, leaning
  <50    return "unsure"

Return ONLY this JSON:
{
  "key_features": [{"feature":"...","relation_to_chore":"..."},{"feature":"...","relation_to_chore":"..."}],
  "image2_dominant_colors": ["...","...","..."],
  "image2_only_objects": ["...","..."],
  "image1_only_objects": ["...","..."],
  "scene_match": "yes"|"no",
  "verdict": "done"|"not_done"|"wrong_scene"|"unsure",
  "confidence": 50-100,
  "reason": "one short sentence grounded in image 2 observations"
}`;

async function loadImg(rel) {
  const clean = rel.replace(/^.*uploads\/images\//, '');
  return fs.readFileSync(path.join(config.UPLOAD_DIR, clean));
}

async function main() {
  for (const c of CASES) {
    console.log(`\n=== ${c.clone}: ${c.name} (source ${c.source}) ===`);
    const { rows: imgs } = await db.query(
      `SELECT image_path, image_type, original_filename FROM chore_images WHERE chore_id=$1`,
      [c.source]
    );
    const ref = imgs.find(i => i.image_type === 'reference' && /bulk_full/.test(i.original_filename || ''))
             || imgs.filter(i => i.image_type === 'reference').slice(-1)[0];
    const proof = imgs.find(i => i.image_type === 'proof');
    if (!ref || !proof) { console.log('  skip: missing'); continue; }
    console.log(`  ref:   ${ref.image_path}`);
    console.log(`  proof: ${proof.image_path}`);

    const refBuf = await loadImg(ref.image_path);
    const proofBuf = await loadImg(proof.image_path);

    const msg = await client.messages.create({
      model: HAIKU,
      max_tokens: 1500,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: PROMPT(c.name) },
          { type: 'text', text: 'IMAGE 1 — BEFORE:' },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: refBuf.toString('base64') } },
          { type: 'text', text: 'IMAGE 2 — AFTER (proof):' },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: proofBuf.toString('base64') } },
        ],
      }],
    });
    const raw = msg.content[0].text.trim().replace(/^```json\n?/, '').replace(/\n?```$/, '');
    let v;
    try { v = JSON.parse(raw); } catch { v = { verdict: 'parse_error', reason: raw.slice(0,400) }; }

    console.log(`  verdict: ${v.verdict} @ ${v.confidence}% — ${v.reason}`);
    console.log(`  img2 colors: ${JSON.stringify(v.image2_dominant_colors)}`);
    console.log(`  img2-only:   ${JSON.stringify(v.image2_only_objects)}`);
    console.log(`  img1-only:   ${JSON.stringify(v.image1_only_objects)}`);

    const note = `🤖 Haiku v2: ${v.verdict} @ ${v.confidence}% — ${v.reason}
scene_match: ${v.scene_match}
image2 colors: ${(v.image2_dominant_colors||[]).join(', ')}
image2-only objects: ${(v.image2_only_objects||[]).join(', ')}
image1-only objects: ${(v.image1_only_objects||[]).join(', ')}
key features:
${(v.key_features||[]).map(f=>`• ${f.feature} → ${f.relation_to_chore}`).join('\n')}`;
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,'comment')`,
      [c.clone, ADMIN_USER_ID, note]
    );
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
