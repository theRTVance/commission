/**
 * Remove a saved reference/markup photo from a chore. For a series the same file is removed from every
 * template (root) and open chore; finished instances keep their record. Files stay on disk: rows share them.
 * Proof photos are never removable here.
 */
const db = require('../db');
const fail = (status, msg) => Object.assign(new Error(msg), { status });

async function removeReferenceImage(choreId, imageId) {
  const { rows: [img] } = await db.query(
    `SELECT ci.image_path, ci.image_type, c.series_id FROM chore_images ci JOIN chores c ON c.id=ci.chore_id
      WHERE ci.id=$1 AND ci.chore_id=$2`, [imageId, choreId]);
  if (!img) throw fail(404, 'Image not found on this chore');
  if (img.image_type === 'proof') throw fail(400, 'Proof photos cannot be removed');

  // The recursive part takes markups drawn on a removed photo (parent_image_id has no cascade).
  const { rowCount } = await db.query(
    `WITH RECURSIVE doomed AS (
       SELECT ci.id FROM chore_images ci JOIN chores c ON c.id=ci.chore_id
        WHERE ci.image_path=$1 AND ci.image_type <> 'proof'
          AND (ci.chore_id=$2 OR (c.series_id=$3 AND (c.parent_chore_id IS NULL
               OR c.status IN ('assigned','scheduled','rejected','payment_adjusted'))))
       UNION
       SELECT m.id FROM chore_images m JOIN doomed d ON m.parent_image_id=d.id
     )
     DELETE FROM chore_images WHERE id IN (SELECT id FROM doomed)`,
    [img.image_path, choreId, img.series_id]);
  return rowCount;
}

module.exports = { removeReferenceImage };
