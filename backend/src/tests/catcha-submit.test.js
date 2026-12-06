// No DB. Run: node backend/src/tests/catcha-submit.test.js
const assert = require('assert');
process.env.SUBMIT_GENERATED_FILE = '/nonexistent/gen.json';   // approved lines only
const s = require('../utils/catchaSubmit');

const kd = s.linesFor('Sam'), ar = s.linesFor('Alex');
const of = (l, c) => l.filter(x => x.character === c);
assert.strictEqual(of(kd, 'catcha').length, 60);
assert.strictEqual(of(ar, 'catcha').length, 57, 'Alex pool has no Sam lines');
assert.strictEqual(of(kd, 'agnes_chonk').length, 10);
assert(ar.every(l => !/sam|kennedy/i.test(l.text)), "Alex never hears Sam's name");
assert.strictEqual(new Set(kd.map(l => l.text)).size, kd.length, 'no repeats');

assert.strictEqual(s.isCatchaOnly({ notification_settings: { submit_voice: 'catcha' } }), true);
assert.strictEqual(s.isCatchaOnly({ notification_settings: {} }), false);
assert.strictEqual(s.isCatchaOnly(null), false);

assert.strictEqual(s.pickLine('Sam', () => false), null, 'nothing rendered: leave the old phrase');
const agnes = of(kd, 'agnes_chonk')[0];
assert.deepStrictEqual(s.pickLine('Sam', l => l.text === agnes.text), agnes, 'only rendered lines are used');

const row = { assigned_user_id: 3, submit_phrase_text: 'old' };
const other = { assigned_user_id: 2, submit_phrase_text: 'old' };
s.applyTo([row, other], new Map([[3, 'Sam']]), l => l.text === agnes.text);
assert(row.submit_phrase_text === agnes.text && row.submit_phrase_ready && /^\/uploads\/audio\/chc-or-/.test(row.submit_phrase_url));
assert.strictEqual(other.submit_phrase_text, 'old');
console.log('catcha-submit: all passed');
process.exit(0);
