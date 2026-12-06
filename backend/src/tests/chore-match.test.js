/**
 * Noun-based chore matching (utils/choreMatch.js). Pure — no DB, no network.
 *   node backend/src/tests/chore-match.test.js
 */
const assert = require('assert');
const { parseChore, matchLevel, findMatch, isVague } = require('../utils/choreMatch');

let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; } catch (e) { fail++; console.error('FAIL', name, '-', e.message); } }
const lvl = (a, b) => matchLevel(a, b);

// ── parsing: verb / adjective / noun / place ─────────────────────────────────
t('parse simple', () => {
  const p = parseChore('Pick up the yellow cup');
  assert.deepStrictEqual([p.verb, p.adjectives, p.noun], ['pick up', ['yellow'], 'cup']);
});
t('parse compound noun stays whole', () => assert.strictEqual(parseChore('Throw away paper towels').noun, 'paper towel'));
t('parse trailing place is not the noun', () => {
  const p = parseChore('Pick up socks by the couch');
  assert.strictEqual(p.noun, 'sock'); assert.strictEqual(p.place, 'by the couch');
});
t('adjective-only last word is kept as the noun', () => assert.strictEqual(parseChore('Put away glass').noun, 'glass'));
t('plural -> singular', () => { for (const [a, b] of [['toys', 'toy'], ['dishes', 'dish'], ['shoes', 'shoe'], ['glasses', 'glass'], ['berries', 'berry']]) assert.strictEqual(parseChore('Put away ' + a).noun, b, a); });

// ── the user's rule: different noun is NEVER a duplicate ─────────────────────
t('yellow cup vs yellow bowl', () => assert.strictEqual(lvl('Put away yellow cup', 'Put away yellow bowl'), null));
t('blue cup vs blue shoes', () => assert.strictEqual(lvl('Pick up blue cup', 'Pick up blue shoes'), null));
t('paper vs paper towels', () => assert.strictEqual(lvl('Throw away paper', 'Throw away paper towels'), null));
t('paper towels vs paper', () => assert.strictEqual(lvl('Throw away paper towels', 'Throw away paper'), null));
t('blue cup vs orange plate', () => assert.strictEqual(lvl('Put away blue cup', 'Put away orange plate'), null));
t('toy cars vs toys', () => assert.strictEqual(lvl('Pick up toy cars', 'Pick up toys'), null));
t('backpack vs shoes', () => assert.strictEqual(lvl('Put away backpack', 'Pick up shoes'), null));

// ── same noun -> a match the user is asked about ─────────────────────────────
t('same noun, extra adjective', () => assert.strictEqual(lvl('Pick up pink shoes', 'Pick up shoes'), 'same_noun'));
t('same noun, different verb', () => assert.strictEqual(lvl('Wash dishes', 'Put away dishes'), 'same_noun'));
t('same noun, different place', () => assert.strictEqual(lvl('Pick up socks by the couch', 'Pick up socks by the bed'), 'same_noun'));
t('same noun, different adjective', () => assert.strictEqual(lvl('Pick up blue cup', 'Pick up red cup'), 'same_noun'));

// ── lists: several subjects in one name ──────────────────────────────────────
const LIST = 'Pick up the yellow cup, blue bowl, and green plate';
t('list parses into one subject per noun', () => assert.deepStrictEqual(parseChore(LIST).subjects.map(x => x.noun), ['cup', 'bowl', 'plate']));
t('list keeps each noun\'s own adjective', () => assert.deepStrictEqual(parseChore(LIST).subjects.map(x => x.adjectives), [['yellow'], ['blue'], ['green']]));
t('one-word "Pickup" is a verb', () => { const p = parseChore('Pickup the Yellow Cup, Blue Bowl, and Green Plate'); assert.strictEqual(p.verb, 'pickup'); assert.deepStrictEqual(p.subjects.map(x => x.noun), ['cup', 'bowl', 'plate']); });
t('list vs each of its items -> same_noun', () => { for (const n of ['Put away green plate', 'Wash the bowl', 'Pick up cups']) assert.strictEqual(lvl(LIST, n), 'same_noun', n); });
t('item vs the list -> same_noun', () => assert.strictEqual(lvl('Put away blue bowl', LIST), 'same_noun'));
t('list vs unrelated noun -> null', () => assert.strictEqual(lvl(LIST, 'Pick up shoes'), null));
t('list with "and" only', () => assert.deepStrictEqual(parseChore('Put away cup and bowl').subjects.map(x => x.noun), ['cup', 'bowl']));
t('list with place on last item', () => assert.deepStrictEqual(parseChore('Pick up cup, bowl and plate by the sink').subjects.map(x => x.noun), ['cup', 'bowl', 'plate']));
t('paper towel still one noun in a list', () => assert.deepStrictEqual(parseChore('Throw away paper towels and cups').subjects.map(x => x.noun), ['paper towel', 'cup']));
t('same list reordered -> exact', () => assert.strictEqual(lvl('Pick up cup and bowl', 'Pick up the cup, bowl'), 'exact'));

// ── vague names: green thingy / purple clothing thingy ────────────────────────
t('vague: thingy', () => assert.strictEqual(isVague('Pick up green thingy'), true));
t('vague: clothing thingy (head is vague)', () => assert.strictEqual(isVague('Pick up purple clothing thingy'), true));
t('vague: stuff / things / item', () => { for (const n of ['Pick up stuff', 'Put away things', 'Clean up the item', 'Throw away junk']) assert.strictEqual(isVague(n), true, n); });
t('vague: one vague subject in a list', () => assert.strictEqual(isVague('Pick up cup and thingy'), true));
t('NOT vague: real nouns incl. compounds', () => { for (const n of ['Pick up yellow cup', 'Throw away paper towels', 'Put away clothes', 'Put away purple shirt']) assert.strictEqual(isVague(n), false, n); });
t('two different thingies are NOT same_noun', () => assert.strictEqual(lvl('Pick up green thingy', 'Pick up purple thingy'), null));
t('stuff by the couch vs stuff', () => assert.strictEqual(lvl('Pick up stuff by the couch', 'Pick up stuff'), null));
t('identical vague names still match exactly', () => assert.strictEqual(lvl('Pick up green thingy', 'Pick up green thingy'), 'exact'));
t('vague list item does not match the real noun', () => assert.strictEqual(lvl('Pick up cup and thingy', 'Pick up thingy'), null));
t('empty/garbage is vague', () => assert.strictEqual(isVague('!!!'), true));

// ── exact ────────────────────────────────────────────────────────────────────
t('exact ignoring articles + case', () => assert.strictEqual(lvl('Pick up the socks', 'pick up socks'), 'exact'));
t('exact ignoring plural', () => assert.strictEqual(lvl('Pick up sock', 'Pick up socks'), 'exact'));

// ── findMatch prefers exact over same_noun, returns null when nothing matches ─
t('findMatch exact wins', () => {
  const list = [{ id: 1, task_name: 'Wash dishes' }, { id: 2, task_name: 'Put away dishes' }];
  const m = findMatch('Put away dishes', list);
  assert.strictEqual(m.existing.id, 2); assert.strictEqual(m.level, 'exact');
});
t('findMatch none', () => assert.strictEqual(findMatch('Pick up blue cup', [{ id: 1, task_name: 'Pick up blue shoes' }]), null));
t('empty name never matches', () => assert.strictEqual(findMatch('', [{ id: 1, task_name: '' }]), null));

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
