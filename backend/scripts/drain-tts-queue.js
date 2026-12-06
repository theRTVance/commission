#!/usr/bin/env node
/**
 * drain-tts-queue.js — render every pending tts_queue row through the active provider
 * (OpenRouter when configured) and delete the row once its clip exists on disk.
 * Rows that fail stay, with last_error set. Run once after switching voice providers.
 *   node backend/scripts/drain-tts-queue.js [--limit 200]
 */
const fs = require('fs');
const db = require('../src/db');
const tts = require('../src/routes/tts');
const argv = process.argv.slice(2);
const LIMIT = Number(argv[argv.indexOf('--limit') + 1]) || 500;

(async () => {
  const { rows } = await db.query(`SELECT id, text FROM tts_queue ORDER BY id LIMIT $1`, [LIMIT]);
  console.log(`[drain] ${rows.length} queued, provider: ${tts.orGrandpaReady() ? 'OpenRouter' : 'Chatterbox (not ready)'}`);
  if (!tts.orGrandpaReady()) { console.error('[drain] OpenRouter not ready; aborting'); process.exit(2); }
  let ok = 0, fail = 0;
  for (const r of rows) {
    try {
      await tts.preCacheTts(r.text);
      if (!fs.existsSync(tts.audioPath(r.text))) throw new Error('no file produced');
      await db.query('DELETE FROM tts_queue WHERE id=$1', [r.id]);
      ok++;
    } catch (e) {
      fail++;
      await db.query('UPDATE tts_queue SET last_error=$2, updated_at=NOW() WHERE id=$1', [r.id, String(e.message).slice(0, 200)]);
    }
  }
  console.log(`[drain] done: ${ok} rendered, ${fail} failed`);
  process.exit(0);
})();
