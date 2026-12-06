#!/usr/bin/env node
/** Two-pass Haiku pipeline — Observer + Judge. Runs at 3 token budgets. */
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
const SONNET = 'claude-sonnet-4-5';
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const SOURCE_IDS = [544, 545, 504, 547, 506];
const TOKEN_LEVELS = [2048];

const PASS1 = (taskName) => `You are the first of two AI reviewers. Your job is to observe a BEFORE photo of a chore area and produce a detailed, structured report that a SECOND reviewer will use to judge an AFTER photo. The second reviewer will NEVER see this image — only your report. So your report must be complete enough that someone who has never seen the scene can verify whether the chore was done from an AFTER photo alone.

The chore is: "${taskName}"

Produce a thorough observation. Do not judge completion — you are only observing the starting state.

REPORT STRUCTURE
1. SCENE LANDMARKS — stable elements that will still be present in an AFTER photo taken from any angle. List 3-4: walls, art, windows, curtains, flooring, major furniture. For each: color and rough position.
2. CHORE ITEM — item_name, item_description (color/shape/size), item_location (anchored to landmark), expected_after_state.
3. OTHER VISIBLE OBJECTS — inventory of everything else notable NOT the chore item. name, location, color. These belong to OTHER chores.
4. DOMINANT COLORS — top 3.
5. IMAGE QUALITY NOTES — blur, lighting, obstruction.

Return ONLY this JSON:
{
  "scene_landmarks": [{"landmark":"...","color":"...","position":"..."}],
  "chore_item": {"item_name":"...","item_description":"...","item_location":"...","expected_after_state":"..."},
  "other_objects": [{"name":"...","location":"...","color":"..."}],
  "dominant_colors": ["...","...","..."],
  "image_quality": "clear"|"mild_blur"|"heavy_blur"|"poor_lighting"|"obstructed"
}`;

const PASS2 = (taskName, report) => `You are the second of two AI reviewers. The first reviewer observed a BEFORE photo and produced the structured report below. You have NEVER seen the before photo — only this report and the AFTER photo shown to you. Your job is to judge whether the chore was completed.

The chore is: "${taskName}"

REPORT FROM REVIEWER 1:
${report}

STEP 1 — SCENE MATCH: find scene_landmarks from the report in the photo. If completely different room/selfie: verdict = "wrong_scene".

STEP 2 — EVIDENCE OF SIGHT: list what YOU see.
- photo_dominant_colors: top 3 colors actually in the photo
- photo_objects_visible: 4-5 distinct objects with positions
Copying from the report is considered an instant fail. Describe what YOU see in the photo.

STEP 3 — LOCATE CHORE AREA: using chore_item.item_location, find where in the photo the item should be. If obstructed/cropped/too blurred: verdict = "location_blocked".

STEP 4 — JUDGE against expected_after_state.
- done / not_done / unsure
- IMPORTANT: the report's "other_objects" belong to OTHER chores. DO NOT downgrade because those are still messy.

CONFIDENCE 50-100 (verdict only):
  90-100 direct visual evidence
  70-89  strong contextual
  50-69  mixed leaning
  <50    use "unsure"

Return ONLY:
{
  "scene_match": "yes"|"no",
  "landmarks_found": ["...","..."],
  "photo_dominant_colors": ["...","...","..."],
  "photo_objects_visible": [{"object":"...","position":"..."}],
  "chore_area_visible": "yes"|"no"|"partial",
  "verdict": "done"|"not_done"|"wrong_scene"|"location_blocked"|"unsure",
  "confidence": 50-100,
  "reason": "one short sentence grounded in the photo"
}`;

async function loadImg(rel) {
  return fs.readFileSync(path.join(config.UPLOAD_DIR, rel.replace(/^.*uploads\/images\//, '')));
}

async function callModel(model, prompt, imgBuf, maxTokens) {
  const msg = await client.messages.create({
    model, max_tokens: maxTokens,
    messages: [{ role: 'user', content: [
      { type: 'text', text: prompt },
      { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: imgBuf.toString('base64') } },
    ]}],
  });
  const raw = msg.content[0].text.trim().replace(/^```json\n?/, '').replace(/\n?```$/, '');
  const usage = msg.usage;
  try { return { json: JSON.parse(raw), raw, usage }; }
  catch { return { json: null, raw, usage, parseError: true }; }
}

async function main() {
  const { rows: sources } = await db.query(
    `SELECT id, task_name FROM chores WHERE id = ANY($1::int[]) ORDER BY id`,
    [SOURCE_IDS]
  );

  const results = {}; // name -> { level -> verdict }
  const totalCost = { 1024: 0, 1500: 0, 2048: 0 };

  for (const src of sources) {
    const { rows: imgs } = await db.query(
      `SELECT image_path, image_type, original_filename FROM chore_images WHERE chore_id=$1`,
      [src.id]
    );
    const ref = imgs.find(i => i.image_type === 'reference' && /bulk_full/.test(i.original_filename || ''))
             || imgs.filter(i => i.image_type === 'reference').slice(-1)[0];
    const proof = imgs.find(i => i.image_type === 'proof');
    if (!ref || !proof) continue;

    const refBuf = await loadImg(ref.image_path);
    const proofBuf = await loadImg(proof.image_path);
    results[src.task_name] = { id: src.id };

    for (const maxTok of TOKEN_LEVELS) {
      process.stdout.write(`${src.id} ${src.task_name.padEnd(30)} @${maxTok} `);
      try {
        const p1 = await callModel(HAIKU, PASS1(src.task_name), refBuf, maxTok);
        if (!p1.json) { console.log(`P1 PARSE ERR`); results[src.task_name][maxTok] = {verdict:'p1_parse_err'}; continue; }
        const p2 = await callModel(SONNET, PASS2(src.task_name, JSON.stringify(p1.json)), proofBuf, maxTok);
        const v = p2.json || {verdict:'p2_parse_err', confidence:0};
        results[src.task_name][maxTok] = v;
        const cost = (p1.usage.input_tokens * 1e-6) + (p1.usage.output_tokens * 5e-6) + (p2.usage.input_tokens * 3e-6) + (p2.usage.output_tokens * 15e-6);
        totalCost[maxTok] += cost;
        console.log(`${(v.verdict||'').padEnd(16)} ${String(v.confidence||'').padEnd(4)} $${cost.toFixed(4)}`);
      } catch (err) {
        console.log(`ERROR ${err.message}`);
        results[src.task_name][maxTok] = {verdict:'error'};
      }
    }
  }

  console.log('\n\n========== COMPARISON ==========');
  console.log('task'.padEnd(32), '1024'.padEnd(20), '1500'.padEnd(20), '2048'.padEnd(20));
  for (const [name, r] of Object.entries(results)) {
    const c1 = `${(r[1024]?.verdict||'').padEnd(13)}${r[1024]?.confidence||''}`;
    const c2 = `${(r[1500]?.verdict||'').padEnd(13)}${r[1500]?.confidence||''}`;
    const c3 = `${(r[2048]?.verdict||'').padEnd(13)}${r[2048]?.confidence||''}`;
    console.log(name.slice(0,31).padEnd(32), c1.padEnd(20), c2.padEnd(20), c3.padEnd(20));
  }

  console.log('\nTotal cost:');
  for (const lvl of TOKEN_LEVELS) console.log(`  @${lvl}: $${totalCost[lvl].toFixed(4)}  (avg $${(totalCost[lvl]/sources.length).toFixed(4)}/judgment)`);

  const count = (lvl) => Object.values(results).filter(r => r[lvl]?.verdict === 'done').length;
  console.log(`\ndone counts (ground truth ${sources.length}/${sources.length}):`);
  for (const lvl of TOKEN_LEVELS) console.log(`  @${lvl}: ${count(lvl)}/${sources.length}`);

  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
