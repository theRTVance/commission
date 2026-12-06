#!/usr/bin/env node
/**
 * AI completion-detection test harness.
 *
 * Picks one child's bulk-detected paid chores (which we know are "done" — they
 * were paid out), clones each as a new chore assigned to the admin user with
 * status='submitted', then asks Haiku "did this chore get done?" for each
 * and writes the verdict as a chore_note so it shows up in the card.
 *
 * Run with: node scripts/test-ai-comparison.js
 *
 * Cleanup: DELETE FROM chores WHERE task_name LIKE 'AITEST:%';
 */

const path = require('path');
const fs = require('fs');
const Anthropic = require('@anthropic-ai/sdk');

// Manual .env loader (backend doesn't use dotenv — systemd injects env in prod)
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const db = require(path.join(__dirname, '..', 'src', 'db'));
const config = require(path.join(__dirname, '..', 'src', 'config'));

const ADMIN_USER_ID = 1;
const SOURCE_USER_ID = 2; // source child account
const HAIKU_MODEL = 'claude-haiku-4-5-20251001';

const SOURCE_IDS = [502, 503, 504, 505, 506, 507, 529, 530, 531, 532, 543, 544, 545, 546, 547];

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

async function fetchImageBuffer(imagePath) {
  // image_path is relative like "uploads/images/123/reference/foo.webp"
  // UPLOAD_DIR is .../backend/uploads/images, so strip the prefix.
  const rel = imagePath.replace(/^.*uploads\/images\//, '');
  const abs = path.join(config.UPLOAD_DIR, rel);
  if (!fs.existsSync(abs)) {
    // Try as-is in case it's already absolute
    if (fs.existsSync(imagePath)) return fs.readFileSync(imagePath);
    throw new Error(`Image not found: ${abs}`);
  }
  return fs.readFileSync(abs);
}

async function copyImageFile(srcRel, newChoreId, type) {
  const srcRelClean = srcRel.replace(/^.*uploads\/images\//, '');
  const srcAbs = path.join(config.UPLOAD_DIR, srcRelClean);
  if (!fs.existsSync(srcAbs)) throw new Error(`Source missing: ${srcAbs}`);
  const destDir = path.join(config.UPLOAD_DIR, String(newChoreId), type);
  fs.mkdirSync(destDir, { recursive: true });
  const filename = `${Date.now()}_${Math.random().toString(36).slice(2)}.webp`;
  const destAbs = path.join(destDir, filename);
  fs.copyFileSync(srcAbs, destAbs);
  // Stored format matches the rest of the app: "<choreId>/<type>/<filename>"
  return `${newChoreId}/${type}/${filename}`;
}

const COMPLETION_PROMPT = (taskName) => `You are confirming that a chore has been completed. You give feedback to the manager who decides whether to approve the work. Be a calibrated, honest judge — your confidence score is graded on calibration, not direction. Saying "done at 95%" when wrong loses far more points than "done at 55%" when wrong. Saying "done at 55%" when right earns far less than "done at 95%" when right.

The chore is: "${taskName}"

═══════════════════════════════════════════════════════════════════
STEP 1 — Identify the chore in the FIRST image (the BEFORE shot)
═══════════════════════════════════════════════════════════════════
The first image absolutely contains the assigned chore. Find it. If you cannot find it, you are in error, not the image.

Then identify at least 2 KEY FEATURES that anchor the scene — stable landmarks like art, walls, doors, floors, windows, curtains, furniture, or shelves. For each, note its spatial relationship to the chore item. Example: "Curtain is up and to the left of the chore item."

═══════════════════════════════════════════════════════════════════
STEP 2 — Scene check on the SECOND image (the AFTER shot)
═══════════════════════════════════════════════════════════════════
BEFORE looking for the chore item, confirm the second image is of the same physical area as the first. Look for the key features. Perspective, angle, lighting, and distance WILL differ — that is normal. But the landmarks should still be recognizable.

If the second image is clearly a different room, a selfie, an unrelated object, or a random photo: STOP. Return verdict "wrong_scene" and explain what the second image actually shows.

═══════════════════════════════════════════════════════════════════
STEP 3 — Locate and judge the chore item
═══════════════════════════════════════════════════════════════════
If the scene matches, use the relationships you noted in Step 1 to locate where the chore item should be in the second image. Then judge whether the task was done.

The chore is the SPECIFIC item, not the whole room. If the assigned item is handled (gone, moved to its place, picked up, thrown away), credit it as DONE even if other mess remains around it.

═══════════════════════════════════════════════════════════════════
CONFIDENCE
═══════════════════════════════════════════════════════════════════
Your confidence is about the VERDICT only — not about whether you found the item. Pick one band based on your actual evidence:

  90-100 — I can directly see the item's state with no ambiguity
  70-89  — I am confident from key features and surrounding context
  50-69  — Evidence is mixed; I am leaning one way
  Below 50 — Do not return; use verdict "unsure" instead

═══════════════════════════════════════════════════════════════════
OUTPUT
═══════════════════════════════════════════════════════════════════
Return ONLY this JSON object, no explanation:
{
  "key_features": [
    {"feature": "...", "relation_to_chore": "..."},
    {"feature": "...", "relation_to_chore": "..."}
  ],
  "scene_match": "yes" | "no",
  "verdict": "done" | "not_done" | "wrong_scene" | "unsure",
  "confidence": 50-100,
  "reason": "one short sentence"
}`;

async function askHaiku(taskName, refBuffer, proofBuffer) {
  const msg = await client.messages.create({
    model: HAIKU_MODEL,
    max_tokens: 1024,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: COMPLETION_PROMPT(taskName) },
        { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: refBuffer.toString('base64') } },
        { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: proofBuffer.toString('base64') } },
      ],
    }],
  });
  const text = msg.content[0].text.trim().replace(/^```json\n?/, '').replace(/\n?```$/, '');
  try { return JSON.parse(text); }
  catch { return { verdict: 'parse_error', confidence: 0, reason: text.slice(0, 300) }; }
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) { console.error('ANTHROPIC_API_KEY missing'); process.exit(1); }

  console.log(`\nFetching ${SOURCE_IDS.length} source chores from source child (user ${SOURCE_USER_ID})...`);
  const { rows: sources } = await db.query(
    `SELECT id, task_name, base_units, rate_per_unit, is_paid_chore
       FROM chores
      WHERE id = ANY($1::int[]) AND assigned_user_id = $2`,
    [SOURCE_IDS, SOURCE_USER_ID]
  );
  console.log(`Found ${sources.length} chores`);

  const results = [];

  for (const src of sources) {
    console.log(`\n--- ${src.id}: ${src.task_name} ---`);

    const { rows: imgs } = await db.query(
      `SELECT image_path, image_type, original_filename FROM chore_images
        WHERE chore_id=$1 ORDER BY image_type, id`,
      [src.id]
    );
    // Use the FULL bulk image (bulk_full.webp / sort_order 200), NOT the
    // cropped framed one. The wide shot has the surrounding scene Haiku
    // needs to anchor key features and run the scene-match check.
    const refImg = imgs.find(i => i.image_type === 'reference' && /bulk_full/.test(i.original_filename || ''))
                || imgs.filter(i => i.image_type === 'reference').slice(-1)[0];
    const proofImg = imgs.find(i => i.image_type === 'proof');
    if (!refImg || !proofImg) { console.log('  skip: missing ref or proof'); continue; }

    // 1. Create the cloned chore for admin
    const { rows: [clone] } = await db.query(
      `INSERT INTO chores
         (task_name, assigned_user_id, created_by_user_id,
          base_units, rate_per_unit, is_paid_chore, status, ai_assisted,
          submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'submitted', TRUE, NOW())
       RETURNING id`,
      [`AITEST: ${src.task_name}`, ADMIN_USER_ID, ADMIN_USER_ID,
       src.base_units || 1, src.rate_per_unit || 0, !!src.is_paid_chore]
    );
    console.log(`  cloned → chore ${clone.id}`);

    // 2. Copy all images to the new chore
    for (const img of imgs) {
      const newPath = await copyImageFile(img.image_path, clone.id, img.image_type);
      await db.query(
        `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, original_filename)
         VALUES ($1, $2, $3, $4, $5)`,
        [clone.id, newPath, img.image_type, ADMIN_USER_ID, img.original_filename]
      );
    }

    // 3. Ask Haiku
    let verdict;
    try {
      const refBuf = await fetchImageBuffer(refImg.image_path);
      const proofBuf = await fetchImageBuffer(proofImg.image_path);
      verdict = await askHaiku(src.task_name, refBuf, proofBuf);
      console.log(`  haiku: ${verdict.verdict} (${verdict.confidence}%) — ${verdict.reason}`);
    } catch (err) {
      verdict = { verdict: 'error', confidence: 0, reason: err.message };
      console.log(`  haiku ERROR: ${err.message}`);
    }

    // 4. Write verdict as a chore_note (with key_features for transparency)
    const features = Array.isArray(verdict.key_features)
      ? verdict.key_features.map(f => `• ${f.feature || f} → ${f.relation_to_chore || ''}`).join('\n')
      : '';
    const noteText = `🤖 Haiku: ${verdict.verdict} @ ${verdict.confidence}% — ${verdict.reason}` +
                     (verdict.scene_match ? `\nscene_match: ${verdict.scene_match}` : '') +
                     (features ? `\nkey features:\n${features}` : '');
    await db.query(
      `INSERT INTO chore_notes (chore_id, user_id, note_text, note_type)
       VALUES ($1, $2, $3, 'comment')`,
      [clone.id, ADMIN_USER_ID, noteText]
    );

    results.push({ src_id: src.id, clone_id: clone.id, name: src.task_name, ...verdict });
  }

  // Summary table
  console.log('\n\n========== RESULTS ==========');
  console.log('src   clone  verdict      conf%  task');
  console.log('----- -----  -----------  -----  ----');
  for (const r of results) {
    console.log(`${String(r.src_id).padEnd(5)} ${String(r.clone_id).padEnd(6)} ${(r.verdict || '').padEnd(11)} ${String(r.confidence).padEnd(5)}  ${r.name}`);
  }
  const done = results.filter(r => r.verdict === 'done').length;
  console.log(`\n${done}/${results.length} called "done" by Haiku (ground truth: ALL done — they were paid out)`);
  console.log(`\nView in app: log in as admin → Pending Approval → look for "AITEST:" prefix`);
  console.log(`Cleanup: psql -c "DELETE FROM chores WHERE task_name LIKE 'AITEST:%';"`);

  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
