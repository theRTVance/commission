#!/usr/bin/env node
/**
 * regen-ai-review.js — Delete and re-run AI review for specified chore IDs.
 *
 * Usage:
 *   node scripts/regen-ai-review.js 702 703 704 705 706 707 708 709
 *
 * Deletes existing ai_review notes, then calls runAiReview() for each chore.
 * Runs sequentially to avoid API rate limits.
 */

const db = require('../src/db');
const { runAiReview } = require('../src/utils/aiReview');

const choreIds = process.argv.slice(2).map(Number).filter(Boolean);

if (!choreIds.length) {
  console.error('Usage: node scripts/regen-ai-review.js <choreId> [choreId...]');
  process.exit(1);
}

async function main() {
  console.log(`Re-generating AI review for ${choreIds.length} chores: ${choreIds.join(', ')}`);

  for (const choreId of choreIds) {
    // Verify chore exists and has images
    const { rows: [chore] } = await db.query(
      `SELECT id, task_name, status FROM chores WHERE id=$1`, [choreId]
    );
    if (!chore) { console.log(`  [${choreId}] NOT FOUND — skipping`); continue; }

    const { rows: imgs } = await db.query(
      `SELECT id, image_type FROM chore_images WHERE chore_id=$1`, [choreId]
    );
    const hasRef   = imgs.some(i => i.image_type === 'reference');
    const hasProof = imgs.some(i => i.image_type === 'proof');

    if (!hasRef || !hasProof) {
      console.log(`  [${choreId}] "${chore.task_name}" — missing images (ref:${hasRef} proof:${hasProof}) — skipping`);
      continue;
    }

    // Delete existing ai_review note
    const { rowCount } = await db.query(
      `DELETE FROM chore_notes WHERE chore_id=$1 AND note_type='ai_review'`, [choreId]
    );
    if (rowCount) console.log(`  [${choreId}] "${chore.task_name}" — deleted ${rowCount} old ai_review note(s)`);

    process.stdout.write(`  [${choreId}] "${chore.task_name}" — running AI review ... `);
    try {
      await runAiReview(choreId, 'grandpa_choreous');
      console.log('✓');
    } catch (e) {
      console.log(`✗ ${e.message}`);
    }
  }

  console.log('\nDone.');
  await db.pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
