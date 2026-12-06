#!/usr/bin/env node
/** Re-run the other 12 cases with the v2 diff-forcing prompt. Clones + notes. */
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
const SOURCE_USER_ID = 2;
const SOURCE_IDS = [504,506,547];
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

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
- image2_only_objects: 2 objects visible in image 2 that are NOT in image 1
- image1_only_objects: 2 objects visible in image 1 that are NOT in image 2

If you cannot list these honestly, return verdict "unsure". Do not fabricate.

STEP 3 — Scene match
Is image 2 the same physical area? If selfie/different room/unrelated: verdict = "wrong_scene".

STEP 3b — Location blocked check
If image 2 matches the scene (landmarks visible) BUT the specific location of the chore item is obstructed, cropped out, blurred beyond recognition, or blocked by a person/object so you cannot actually see whether the item was handled: verdict = "location_blocked". Do NOT guess. This is the correct answer when scene verifies but item-area is not visible.

STEP 4 — Judge
Using your STEP 2 observations about image 2, judge if the chore item was handled. "Put away" means contained/moved to its place — a pile in a basket counts as put away. The chore is the SPECIFIC item.

IMPORTANT: The BEFORE image may show an entire room or area where MULTIPLE separate chores are assigned to different people. Other clutter around the named item may belong to OTHER people's chores and is NOT your concern. Judge ONLY whether the specific named item was handled. DO NOT downgrade the verdict because the surrounding area is still messy.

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
  "verdict": "done"|"not_done"|"wrong_scene"|"location_blocked"|"unsure",
  "confidence": 50-100,
  "reason": "one short sentence grounded in image 2 observations"
}`;

async function loadImg(rel) {
  return fs.readFileSync(path.join(config.UPLOAD_DIR, rel.replace(/^.*uploads\/images\//, '')));
}

async function copyImg(srcRel, newId, type) {
  const src = path.join(config.UPLOAD_DIR, srcRel.replace(/^.*uploads\/images\//, ''));
  const destDir = path.join(config.UPLOAD_DIR, String(newId), type);
  fs.mkdirSync(destDir, { recursive: true });
  const name = `${Date.now()}_${Math.random().toString(36).slice(2)}.webp`;
  fs.copyFileSync(src, path.join(destDir, name));
  return `${newId}/${type}/${name}`;
}

async function main() {
  const { rows: sources } = await db.query(
    `SELECT id, task_name, base_units, rate_per_unit, is_paid_chore FROM chores
      WHERE id = ANY($1::int[]) AND assigned_user_id = $2`,
    [SOURCE_IDS, SOURCE_USER_ID]
  );
  const results = [];

  for (const src of sources) {
    console.log(`\n--- ${src.id}: ${src.task_name} ---`);
    const { rows: imgs } = await db.query(
      `SELECT image_path, image_type, original_filename FROM chore_images WHERE chore_id=$1 ORDER BY image_type, id`,
      [src.id]
    );
    const ref = imgs.find(i => i.image_type === 'reference' && /bulk_full/.test(i.original_filename || ''))
             || imgs.filter(i => i.image_type === 'reference').slice(-1)[0];
    const proof = imgs.find(i => i.image_type === 'proof');
    if (!ref || !proof) { console.log('  skip'); continue; }

    const { rows: [clone] } = await db.query(
      `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, base_units, rate_per_unit, is_paid_chore, status, ai_assisted, submitted_at)
       VALUES ($1,$2,$3,$4,$5,$6,'submitted',TRUE,NOW()) RETURNING id`,
      [`AITEST: ${src.task_name}`, ADMIN_USER_ID, ADMIN_USER_ID, src.base_units||1, src.rate_per_unit||0, !!src.is_paid_chore]
    );
    console.log(`  clone ${clone.id}`);

    for (const img of imgs) {
      const np = await copyImg(img.image_path, clone.id, img.image_type);
      await db.query(
        `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename) VALUES ($1,$2,$3,$4,$5)`,
        [clone.id, np, img.image_type, ADMIN_USER_ID, img.original_filename]
      );
    }

    let v;
    try {
      const refBuf = await loadImg(ref.image_path);
      const proofBuf = await loadImg(proof.image_path);
      const msg = await client.messages.create({
        model: HAIKU, max_tokens: 2048,
        messages: [{ role: 'user', content: [
          { type: 'text', text: PROMPT(src.task_name) },
          { type: 'text', text: 'IMAGE 1 — BEFORE:' },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: refBuf.toString('base64') } },
          { type: 'text', text: 'IMAGE 2 — AFTER (proof):' },
          { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: proofBuf.toString('base64') } },
        ]}],
      });
      const raw = msg.content[0].text.trim().replace(/^```json\n?/, '').replace(/\n?```$/, '');
      try { v = JSON.parse(raw); } catch { v = { verdict: 'parse_error', confidence: 0, reason: raw.slice(0,300) }; }
      console.log(`  ${v.verdict} @ ${v.confidence}% — ${v.reason}`);
    } catch (err) {
      v = { verdict: 'error', confidence: 0, reason: err.message };
      console.log(`  ERROR: ${err.message}`);
    }

    const note = `🤖 Haiku v2: ${v.verdict} @ ${v.confidence}% — ${v.reason}
scene_match: ${v.scene_match}
image2 colors: ${(v.image2_dominant_colors||[]).join(', ')}
image2-only: ${(v.image2_only_objects||[]).join(', ')}
image1-only: ${(v.image1_only_objects||[]).join(', ')}
key features:
${(v.key_features||[]).map(f=>`• ${f.feature} → ${f.relation_to_chore}`).join('\n')}`;
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type) VALUES ($1,$2,$3,'comment')`,
      [clone.id, ADMIN_USER_ID, note]
    );
    results.push({ src: src.id, clone: clone.id, name: src.task_name, ...v });
  }

  console.log('\n\n========== RESULTS ==========');
  for (const r of results) {
    console.log(`${String(r.src).padEnd(4)} ${String(r.clone).padEnd(5)} ${(r.verdict||'').padEnd(12)} ${String(r.confidence).padEnd(4)} ${r.name}`);
  }
  const done = results.filter(r => r.verdict === 'done').length;
  console.log(`\n${done}/${results.length} called "done" (ground truth: all done)`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
