#!/usr/bin/env node
/**
 * Debug pipeline: process proof images step-by-step, write each stage to
 * /tmp/ai-debug/<chore>/NN-stagename.webp, generate a single index.html
 * for side-by-side visual comparison. Runs Haiku judgment on the final image.
 *
 * Edit the PIPELINE array below to reorder or add/remove steps — each step
 * reads the previous step's output and writes its own.
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const sharp = require('sharp');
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
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const HOME = process.env.HOME;
const REALCUGAN = `${HOME}/ai-tools/realcugan/realcugan-ncnn-vulkan`;
const REALCUGAN_MODELS = `${HOME}/ai-tools/realcugan/models-se`;
const REALESRGAN = `${HOME}/ai-tools/realesrgan/realesrgan-ncnn-vulkan`;
const REALESRGAN_MODELS = `${HOME}/ai-tools/realesrgan/models`;

const DEBUG_ROOT = '/tmp/ai-debug';

// ═══════════════════════════════════════════════════════════════════
// Edit this to reorder, add, or remove steps. Each step gets the path to
// the previous step's output and must write to outPath. Return nothing.
// Steps use .png as intermediate format (lossless) and the final step
// converts to .webp for display + Haiku.
// ═══════════════════════════════════════════════════════════════════
const PIPELINE = [
  {
    name: 'original',
    run: async (inPath, outPath) => {
      // just copy, this is the baseline
      fs.copyFileSync(inPath, outPath);
    },
    ext: 'webp',
  },
  {
    name: 'rotate+normalize',
    run: async (inPath, outPath) => {
      await sharp(inPath).rotate().normalize().png().toFile(outPath);
    },
    ext: 'png',
  },
  {
    name: 'brighten',
    run: async (inPath, outPath) => {
      await sharp(inPath).modulate({ brightness: 1.2 }).png().toFile(outPath);
    },
    ext: 'png',
  },
  {
    name: 'realcugan-denoise1-x2',
    run: async (inPath, outPath) => {
      execFileSync(REALCUGAN, ['-i', inPath, '-o', outPath, '-n', '1', '-s', '2', '-m', REALCUGAN_MODELS], { stdio: 'pipe' });
    },
    ext: 'png',
  },
  {
    name: 'sharp-sharpen',
    run: async (inPath, outPath) => {
      await sharp(inPath).sharpen({ sigma: 0.8 }).png().toFile(outPath);
    },
    ext: 'png',
  },
  {
    name: 'final-webp-1280',
    run: async (inPath, outPath) => {
      await sharp(inPath).resize(1280, 960, { fit: 'inside' }).webp({ quality: 90 }).toFile(outPath);
    },
    ext: 'webp',
  },
];

const CASES = [
  { source: 502, name: 'Coil up loose wires' },
  { source: 503, name: 'Sweep the floor' },
  { source: 504, name: 'Organize desk area' },
  { source: 505, name: 'Put away dishes' },
  { source: 507, name: 'Pick up clothes' },
  { source: 529, name: 'Pick up water bottle' },
  { source: 530, name: 'Throw away food bowl' },
  { source: 532, name: 'Put away pink cups' },
  { source: 543, name: 'Pick up cloths and bedding' },
  { source: 544, name: 'Put away stuffed animals' },
  { source: 545, name: 'Stack the cushion' },
  { source: 546, name: 'Pick up papers' },
  { source: 547, name: 'Pick up small toys' },
];

const PROMPT = (taskName) => `Chore: "${taskName}"

Two images: IMAGE 1 = before, IMAGE 2 = after proof.

Evidence of sight (you MUST fill these from IMAGE 2 only — copying image 1 content is an instant fail):
- img2_colors: top 3 colors in image 2
- img2_only: 2 objects in image 2 that are NOT in image 1
- img1_only: 2 objects in image 1 that are NOT in image 2

Rules:
- Scene differs entirely → "wrong_scene"
- Item area obstructed/cropped/too blurred → "location_blocked"
- Item handled (moved, contained, gone) → "done". A pile in a basket counts as put away.
- Item still present → "not_done"
- Ignore surrounding clutter — it belongs to OTHER chores.

Confidence 50-100 on verdict:
  90+ direct visual, 70-89 strong context, 50-69 mixed, <50 use "unsure"

Return only:
{"img2_colors":["...","...","..."],"img2_only":["...","..."],"img1_only":["...","..."],"verdict":"done|not_done|wrong_scene|location_blocked|unsure","confidence":50-100,"reason":"one sentence from image 2"}`;

async function judge(taskName, refPath, proofPath) {
  const refBuf = fs.readFileSync(refPath);
  const proofBuf = fs.readFileSync(proofPath);
  const msg = await client.messages.create({
    model: HAIKU,
    max_tokens: 1024,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: PROMPT(taskName) },
        { type: 'text', text: 'IMAGE 1 — BEFORE:' },
        { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: refBuf.toString('base64') } },
        { type: 'text', text: 'IMAGE 2 — AFTER:' },
        { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: proofBuf.toString('base64') } },
      ],
    }],
  });
  const raw = msg.content[0].text.trim().replace(/^```json\n?/, '').replace(/\n?```$/, '');
  try { return JSON.parse(raw); }
  catch { return { verdict: 'parse_error', confidence: 0, reason: raw.slice(0, 300) }; }
}

async function processCase(c) {
  const caseDir = path.join(DEBUG_ROOT, `${c.source}-${c.name.replace(/\W+/g, '_')}`);
  fs.mkdirSync(caseDir, { recursive: true });

  // Fetch source images
  const { rows: imgs } = await db.query(
    `SELECT image_path, image_type, original_filename FROM chore_images WHERE chore_id=$1`,
    [c.source]
  );
  const refImg = imgs.find(i => i.image_type === 'reference' && /bulk_full/.test(i.original_filename || ''))
              || imgs.filter(i => i.image_type === 'reference').slice(-1)[0];
  const proofImg = imgs.find(i => i.image_type === 'proof');
  const refAbs = path.join(config.UPLOAD_DIR, refImg.image_path.replace(/^.*uploads\/images\//, ''));
  const proofAbs = path.join(config.UPLOAD_DIR, proofImg.image_path.replace(/^.*uploads\/images\//, ''));

  // Save reference (unchanged, single image) for display
  const refDebugPath = path.join(caseDir, 'reference.webp');
  fs.copyFileSync(refAbs, refDebugPath);

  // Run pipeline on proof
  const stages = [];
  let prev = proofAbs;
  for (let i = 0; i < PIPELINE.length; i++) {
    const step = PIPELINE[i];
    const outPath = path.join(caseDir, `${String(i).padStart(2, '0')}-${step.name}.${step.ext}`);
    const t0 = Date.now();
    try {
      await step.run(prev, outPath);
      const ms = Date.now() - t0;
      const size = fs.statSync(outPath).size;
      console.log(`    ${step.name.padEnd(28)} ${ms}ms  ${(size/1024).toFixed(0)}kb`);
      stages.push({ name: step.name, path: path.basename(outPath), ms, size });
      prev = outPath;
    } catch (err) {
      console.log(`    ${step.name.padEnd(28)} ERROR: ${err.message.slice(0,100)}`);
      stages.push({ name: step.name, error: err.message.slice(0, 200) });
    }
  }

  // Judge the final image
  console.log(`    judging with Haiku...`);
  const finalPath = path.join(caseDir, stages.filter(s => !s.error).slice(-1)[0].path);
  let verdict;
  try {
    verdict = await judge(c.name, refAbs, finalPath);
    console.log(`    verdict: ${verdict.verdict} @ ${verdict.confidence}%`);
  } catch (err) {
    verdict = { verdict: 'error', reason: err.message };
  }

  fs.writeFileSync(path.join(caseDir, 'verdict.json'), JSON.stringify(verdict, null, 2));
  return { case: c, stages, verdict, refDebugPath: path.basename(refDebugPath), dir: path.basename(caseDir) };
}

function buildHtml(results) {
  const rows = results.map(r => {
    const stageCells = r.stages.map(s => {
      if (s.error) return `<div class="stage err"><div class="lbl">${s.name}</div><div class="err-msg">${s.error}</div></div>`;
      return `<div class="stage"><div class="lbl">${s.name} <span class="meta">${s.ms}ms / ${(s.size/1024).toFixed(0)}kb</span></div><img src="${r.dir}/${s.path}" loading="lazy"></div>`;
    }).join('');
    const v = r.verdict;
    const verdictClass = v.verdict === 'done' ? 'v-done' : v.verdict === 'not_done' ? 'v-no' : 'v-other';
    return `
<section class="case">
  <h2>${r.case.source} — ${r.case.name}</h2>
  <div class="verdict ${verdictClass}">
    <strong>${v.verdict} @ ${v.confidence}%</strong>
    <div class="reason">${v.reason || ''}</div>
    <div class="meta">img2_only: ${(v.img2_only||[]).join(', ')} | img1_only: ${(v.img1_only||[]).join(', ')}</div>
  </div>
  <div class="row">
    <div class="stage ref"><div class="lbl">REFERENCE (before)</div><img src="${r.dir}/${r.refDebugPath}" loading="lazy"></div>
    ${stageCells}
  </div>
</section>`;
  }).join('\n');

  return `<!doctype html><html><head><meta charset="utf-8"><title>AI Debug Pipeline</title>
<style>
  body{font-family:system-ui,sans-serif;background:#111;color:#eee;margin:0;padding:1rem}
  h1{margin:0 0 1rem}
  .case{border-top:1px solid #333;padding:1rem 0;margin-top:1rem}
  h2{margin:0 0 .5rem;color:#7bd}
  .verdict{padding:.5rem .75rem;border-radius:6px;margin-bottom:.75rem;background:#222}
  .v-done{border-left:4px solid #4c4}
  .v-no{border-left:4px solid #e55}
  .v-other{border-left:4px solid #ea3}
  .reason{font-size:.9em;color:#ccc;margin-top:.25rem}
  .meta{font-size:.8em;color:#888;margin-top:.25rem}
  .row{display:flex;gap:.5rem;overflow-x:auto;padding-bottom:.5rem}
  .stage{flex:0 0 260px;background:#1a1a1a;border-radius:4px;padding:.4rem}
  .stage.ref{border:1px solid #567}
  .stage.err{background:#3a1a1a}
  .lbl{font-size:.75em;color:#9bd;margin-bottom:.25rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .lbl .meta{display:inline;color:#666}
  .stage img{width:100%;height:auto;display:block;cursor:pointer;border-radius:2px}
  .stage img:hover{outline:2px solid #7bd}
  .err-msg{font-size:.75em;color:#e99;word-break:break-word}
</style></head><body>
<h1>AI Debug Pipeline — ${new Date().toISOString()}</h1>
<p>Click any image to open full-size in a new tab. Reload after rerunning the pipeline.</p>
${rows}
<script>
  document.querySelectorAll('.stage img').forEach(img => {
    img.addEventListener('click', () => window.open(img.src, '_blank'));
  });
</script>
</body></html>`;
}

async function main() {
  fs.rmSync(DEBUG_ROOT, { recursive: true, force: true });
  fs.mkdirSync(DEBUG_ROOT, { recursive: true });

  const results = [];
  for (const c of CASES) {
    console.log(`\n=== ${c.source}: ${c.name} ===`);
    try {
      results.push(await processCase(c));
    } catch (err) {
      console.log(`  FAILED: ${err.message}`);
    }
  }

  const html = buildHtml(results);
  fs.writeFileSync(path.join(DEBUG_ROOT, 'index.html'), html);
  console.log(`\n\n✅ Wrote ${DEBUG_ROOT}/index.html`);
  console.log(`   View with:  cd ${DEBUG_ROOT} && python3 -m http.server 8888 --bind 0.0.0.0`);
  console.log(`   Then open:  http://<this-machine's-LAN-IP>:8888/\n`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
