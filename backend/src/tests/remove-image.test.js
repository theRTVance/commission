// Scratch DB: DB_NAME=choreboard_test node backend/src/tests/remove-image.test.js
if (!process.env.DB_NAME || process.env.DB_NAME === 'choreboard') { console.error('Refusing to run on the live DB'); process.exit(1); }
const assert = require('assert');
const db = require('../db');
const { removeReferenceImage } = require('../utils/removeImage');

(async () => {
  const { rows: [u] } = await db.query(
    `INSERT INTO users (name, email, role, pin_hash) VALUES ('TEST: kid', 'test-rmimg@example.invalid', 'child', 'x') RETURNING id`);
  const mk = async (status, series, parent = null) => (await db.query(
    `INSERT INTO chores (task_name, assigned_user_id, created_by_user_id, status, series_id, parent_chore_id, repeat_type)
     VALUES ('TEST: Bath', $1, $1, $2, COALESCE($3, gen_random_uuid()), $4, 'daily') RETURNING *`, [u.id, status, series, parent])).rows[0];
  const img = async (c, p, type = 'reference', from = null) => (await db.query(
    `INSERT INTO chore_images (chore_id, image_path, image_type, uploaded_by, parent_image_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [c.id, p, type, u.id, from])).rows[0].id;
  const paths = async (c) => (await db.query('SELECT image_path FROM chore_images WHERE chore_id=$1 ORDER BY image_path', [c.id])).rows.map(r => r.image_path);
  try {
    const root = await mk('paid', null);                       // template (paid, still the schedule)
    const sibling = await mk('assigned', root.series_id);      // other weekday root
    const open = await mk('assigned', root.series_id, root.id);
    const history = await mk('paid', root.series_id, root.id); // finished instance keeps its record
    const other = await mk('assigned', null);
    const ids = {};
    for (const c of [root, sibling, open, history, other]) { ids[c.id] = await img(c, 'x.webp'); await img(c, 'keep.webp'); }
    await img(root, 'mark.webp', 'markup', ids[root.id]);
    const proof = await img(open, 'proof.webp', 'proof');

    await assert.rejects(removeReferenceImage(open.id, proof), /proof/i);
    await assert.rejects(removeReferenceImage(open.id, ids[other.id]), /not found/i);

    await removeReferenceImage(root.id, ids[root.id]);
    assert.deepStrictEqual(await paths(root), ['keep.webp'], 'image and its markup gone');
    assert.deepStrictEqual(await paths(sibling), ['keep.webp']);
    assert.deepStrictEqual(await paths(open), ['keep.webp', 'proof.webp']);
    assert.deepStrictEqual(await paths(history), ['keep.webp', 'x.webp'], 'finished chores untouched');
    assert.deepStrictEqual(await paths(other), ['keep.webp', 'x.webp'], 'other series untouched');
    console.log('remove-image: all passed');
  } finally {
    await db.query('DELETE FROM chore_images WHERE parent_image_id IS NOT NULL AND uploaded_by=$1', [u.id]);
    await db.query('DELETE FROM chores WHERE assigned_user_id=$1', [u.id]);
    await db.query('DELETE FROM users WHERE id=$1', [u.id]);
  }
  process.exit(0);
})().catch(e => { console.log(e.message); process.exit(1); });
