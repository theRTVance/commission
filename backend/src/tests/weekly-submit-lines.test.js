// No DB, no network. Run: node backend/src/tests/weekly-submit-lines.test.js
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.SUBMIT_GENERATED_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lines-')), 'gen.json');
process.env.AUDIO_DIR = path.dirname(process.env.SUBMIT_GENERATED_FILE);
const job = require('../jobs/weeklySubmitLines');
const submit = require('../utils/catchaSubmit');

assert.strictEqual(job.accept('catcha', 'Sam did a thing!'), '', 'no names');
assert.strictEqual(job.accept('agnes_chonk', 'How quaint.'), '', 'Agnes needs darling');
assert.strictEqual(job.accept('agnes_chonk', 'Darling, how quaint.'), '', 'not first');
assert.strictEqual(job.accept('agnes_chonk', 'You fool, darling.'), '', 'harsh');
assert(job.accept('catcha', 'A sausage! For me?').includes('emotional support sausage'));

(async () => {
  let n = 0; const ask = async (c) => Array.from({ length: 10 }, () => (n++, n)).map((i) => c === 'catcha' ? `BUTTON number ${i} smells like toast!` : `How novel number ${i}, darling.`);
  const added = await job.generateBatch({ ask, now: 1000 });
  assert.deepStrictEqual([added.catcha.length, added.agnes_chonk.length], [5, 5]);
  const again = await job.generateBatch({ ask, now: 2000 });
  assert.strictEqual(again.catcha.length, 5);
  assert(!again.catcha.some(t => added.catcha.includes(t)), 'never repeats');
  assert(submit.linesFor('Alex').some(l => l.text === added.catcha[0]), 'new lines join the pool');

  const mine = new Set([...added.catcha, ...again.catcha]);
  job.prune({ size: (c, t) => mine.has(t) ? 100 : 0, cap: 300 });
  assert.deepStrictEqual(submit.loadGenerated().catcha.map(l => l.text), again.catcha.slice(-3), 'oldest generated dropped first');
  assert.strictEqual(submit.linesFor('Sam').filter(l => l.character === 'catcha' && !mine.has(l.text)).length, 60, 'approved lines kept');
  fs.rmSync(process.env.AUDIO_DIR, { recursive: true, force: true });
  console.log('weekly-submit-lines: all passed');
  process.exit(0);
})().catch(e => { console.log(e.message); process.exit(1); });
