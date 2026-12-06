// Scratch DB + temp upload dir: DB_NAME=choreboard_test node backend/src/tests/chore-examples.test.js
if (!process.env.DB_NAME || process.env.DB_NAME === 'choreboard') { console.error('Refusing to run on the live DB'); process.exit(1); }
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'examples-'));
process.env.ANTHROPIC_API_KEY = 'test'; process.env.AI_REVIEW_PROVIDER = 'anthropic'; delete process.env.AI_REVIEW_ENABLED;
const db = require('../db');
const aiProvider = require('../utils/aiProvider');
let sent = null;
aiProvider.complete = async (_f, o) => { sent = sent || o.content; throw new Error('stub'); };
const ex = require('../utils/choreExamples');
const { runAiReview } = require('../utils/aiReview');

(async () => {
  const { rows: [u] } = await db.query(
    `INSERT INTO users (name, email, role, pin_hash) VALUES ('TEST: kid', 'test-examples@example.invalid', 'child', 'x') RETURNING id`);
  const mk = async (status, series) => (await db.query(
    `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, status, series_id)
     VALUES ('TEST: Bathroom', $1, $1, $2, COALESCE($3, gen_random_uuid())) RETURNING *`, [u.id, status, series])).rows[0];
  const img = async (chore, name) => {
    const rel = `${chore.id}/proof/${name}.webp`;
    fs.mkdirSync(path.join(process.env.UPLOAD_DIR, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(process.env.UPLOAD_DIR, rel), name);
    return (await db.query(`INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by) VALUES ($1,$2,'proof',$3) RETURNING id`, [chore.id, rel, u.id])).rows[0].id;
  };
  let series;
  try {
    const done = await mk('approved', null); series = done.series_id;
    const ids = [];
    for (const n of ['a', 'b', 'c', 'd']) ids.push(await img(done, n));
    const rejected = await img(await mk('rejected', series), 'r');
    const foreign = await img(await mk('approved', null), 'f');

    assert.deepStrictEqual((await ex.list(series)).candidates.map(c => c.image_id).sort(), [...ids].sort(), 'only approved photos of this series');
    await assert.rejects(ex.set(series, { add: ids }, u.id), /at most 3/);
    await assert.rejects(ex.set(series, { add: [rejected] }, u.id), /approved proof/);
    await assert.rejects(ex.set(series, { add: [foreign] }, u.id), /approved proof/);

    let r = await ex.set(series, { add: ids.slice(0, 2) }, u.id);
    assert.strictEqual(r.selected.length, 2); assert.strictEqual(r.candidates.length, 2);
    r = await ex.set(series, { keep: [r.selected[0].id], add: [ids[2]] }, u.id);
    assert.deepStrictEqual(r.selected.map(s => s.source_image_id), [ids[0], ids[2]]);

    await db.query('DELETE FROM chores WHERE id=$1', [done.id]);               // retention removes the old chore
    fs.rmSync(path.join(process.env.UPLOAD_DIR, String(done.id)), { recursive: true });
    assert.strictEqual((await ex.promptBlocks(series)).filter(b => b.type === 'image').length, 2, 'copies survive');

    const now = await mk('submitted', series);
    await img(now, 'proofnow');
    const real = console.error; console.error = () => {};
    await runAiReview(now.id);
    console.error = real;
    const texts = sent.map(b => b.text || (b.type === 'image' ? Buffer.from(b.base64, 'base64').toString() : ''));
    assert(texts.some(t => t.startsWith('APPROVED EXAMPLES')), 'AI is told about examples');
    assert(texts.indexOf('a') > 0 && texts.indexOf('c') < texts.indexOf('proofnow'), 'examples come before the new proof');

    assert.strictEqual((await ex.set(series, {}, u.id)).selected.length, 0);
    assert.deepStrictEqual(await ex.promptBlocks(series), []);
    console.log('chore-examples: all passed');
  } finally {
    if (series) await db.query('DELETE FROM chore_examples WHERE series_id=$1', [series]);
    await db.query('DELETE FROM chores WHERE assigned_user_id=$1', [u.id]);
    await db.query('DELETE FROM users WHERE id=$1', [u.id]);
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
  }
  process.exit(0);
})().catch(e => { console.log(e.message); process.exit(1); });
