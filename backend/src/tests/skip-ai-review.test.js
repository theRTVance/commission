// Scratch DB only: DB_NAME=choreboard_test node backend/src/tests/skip-ai-review.test.js
if (!process.env.DB_NAME || process.env.DB_NAME === 'choreboard') { console.error('Refusing to run on the live DB'); process.exit(1); }
process.env.ANTHROPIC_API_KEY = 'test'; process.env.AI_REVIEW_PROVIDER = 'anthropic'; delete process.env.AI_REVIEW_ENABLED;
const assert = require('assert');
const db = require('../db');
const aiProvider = require('../utils/aiProvider');
let calls = 0;
aiProvider.complete = async () => { calls++; throw new Error('stub'); };
const { runAiReview } = require('../utils/aiReview');

(async () => {
  const { rows: [u] } = await db.query(
    `INSERT INTO users (name, email, role, pin_hash) VALUES ('TEST: kid', 'test-skip-ai@example.invalid', 'child', 'x') RETURNING id`);
  const mk = async (series) => (await db.query(
    `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, series_id)
     VALUES ('TEST: School', $1, $1, COALESCE($2, gen_random_uuid())) RETURNING *`, [u.id, series])).rows[0];
  try {
    const a = await mk(null);
    assert.strictEqual(a.skip_ai_review, false, 'default is off');
    await db.query('UPDATE chores SET skip_ai_review=TRUE WHERE series_id=$1', [a.series_id]);
    const b = await mk(a.series_id);
    assert.strictEqual(b.skip_ai_review, true, 'new row of the series inherits it');
    assert.strictEqual((await mk(null)).skip_ai_review, false, 'other series unaffected');
    // A proof photo that exists nowhere: if the gate fails, the review reaches the image load or the AI.
    const errors = []; const real = console.error; console.error = (...x) => errors.push(x.join(' '));
    await db.query(`INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by) VALUES ($1,'0/proof/none.webp','proof',$2)`, [b.id, u.id]);
    await runAiReview(b.id);
    console.error = real;
    assert.deepStrictEqual([calls, errors.length], [0, 0], 'flagged chore: nothing loaded, nothing sent');
    await db.query('UPDATE chores SET skip_ai_review=FALSE WHERE series_id=$1', [a.series_id]);
    assert.strictEqual((await mk(a.series_id)).skip_ai_review, false, 'turning it off sticks');
    console.log('skip-ai-review: all passed');
  } finally {
    await db.query('DELETE FROM chores WHERE assigned_user_id=$1', [u.id]);
    await db.query('DELETE FROM users WHERE id=$1', [u.id]);
  }
  process.exit(0);
})().catch(e => { console.log(e.message); process.exit(1); });
