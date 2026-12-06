/**
 * Detection engine (utils/claudeVision.js) — mock model, no network, no DB.
 *   node backend/src/tests/bulk-detect-engine.test.js
 */
const assert = require('assert');
const sharp = require('sharp');
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-key-not-used';
process.env.BBOX_LOG = 'off';   // never write mock rows into logs/bbox-debug/bbox.log
const cv = require('../utils/claudeVision');

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.error('FAIL', name, '-', e.message); } }
const mock = (text, extraBlocks = []) => { cv._client = { messages: { create: async () => ({ content: [...extraBlocks, { type: 'text', text }] }) } }; };
const box = (l, t_, r, b) => ({ left: l, top: t_, right: r, bottom: b });
const close = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

(async () => {
  const img = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } }).png().toBuffer();
  const entries = (n) => Array.from({ length: n }, (_, i) => ({ buffer: img, mimeType: 'image/png', originalname: `${i}.png` }));

  // ── boxes ──
  await t('0-1000 box -> xywh fractions', () => assert.ok(close(cv._normalizeBox(box(100, 200, 400, 500)), [0.1, 0.2, 0.3, 0.3])));
  await t('0-1 fractions still accepted', () => assert.ok(close(cv._normalizeBox(box(0.1, 0.2, 0.4, 0.5)), [0.1, 0.2, 0.30000000000000004, 0.3])));
  await t('inverted box repaired, not dropped', () => { const b = cv._normalizeBox(box(500, 500, 400, 300)); assert.ok(b[2] > 0 && b[3] > 0); });
  await t('garbage box -> null', () => assert.strictEqual(cv._normalizeBox({ left: 'x' }), null));
  await t('values over 1000 clamp into the frame', () => { const b = cv._normalizeBox(box(900, 900, 1500, 1500)); assert.ok(b[0] + b[2] <= 1.0000001); });

  // ── single image ──
  await t('single image parses and returns image_index 0', async () => {
    mock('[{"task_name":"Pick up cup","notes":"Cup on desk; carry to sink.","box":{"left":100,"top":100,"right":300,"bottom":300}}]');
    const r = await cv.detectChoresInImage(img, 'image/png', false, 'low');
    assert.strictEqual(r.length, 1); assert.strictEqual(r[0].image_index, 0); assert.deepStrictEqual(r[0].alt_image_indices, []);
  });
  await t('markdown fence tolerated', async () => {
    mock('```json\n[{"task_name":"Wash dishes","notes":"x","box":{"left":0,"top":0,"right":500,"bottom":500}}]\n```');
    assert.strictEqual((await cv.detectChoresInImage(img, 'image/png')).length, 1);
  });
  await t('THINKING block first is ignored (text block found)', async () => {
    mock('[{"task_name":"Pick up cup","notes":"x","box":{"left":0,"top":0,"right":500,"bottom":500}}]', [{ type: 'thinking', thinking: '' }]);
    assert.strictEqual((await cv.detectChoresInImage(img, 'image/png')).length, 1);
  });
  await t('empty list ok', async () => { mock('[]'); assert.deepStrictEqual(await cv.detectChoresInImage(img, 'image/png'), []); });
  await t('unreadable answer THROWS (was shown as "nothing detected")', async () => {
    mock('Sorry, I cannot do that.');
    await assert.rejects(() => cv.detectChoresInImage(img, 'image/png'), /could not be read/);
  });
  await t('items without a name are dropped', async () => {
    mock('[{"task_name":"","box":{"left":0,"top":0,"right":9,"bottom":9}},{"task_name":"Pick up cup","box":{"left":0,"top":0,"right":500,"bottom":500}}]');
    assert.strictEqual((await cv.detectChoresInImage(img, 'image/png')).length, 1);
  });
  await t('bulkNotes appended', async () => {
    mock('[{"task_name":"Pick up cup","notes":"Cup on desk.","box":{"left":0,"top":0,"right":500,"bottom":500}}]');
    const r = await cv.detectChoresInImage(img, 'image/png', false, 'low', { bulkNotes: 'Use the red bin.' });
    assert.strictEqual(r[0].notes, 'Cup on desk. Use the red bin.');
  });

  // ── multi image + duplicate angles by id ──
  await t('duplicate_of_id merges into the primary as an angle', async () => {
    mock(JSON.stringify([
      { id: 1, image_index: 0, task_name: 'Pick up cup', notes: 'a', box: box(100, 100, 300, 300), duplicate_of_id: null },
      { id: 2, image_index: 1, task_name: 'Pick up cup', notes: 'a', box: box(200, 200, 400, 400), duplicate_of_id: 1 },
      { id: 3, image_index: 1, task_name: 'Put away plate', notes: 'b', box: box(500, 500, 700, 700), duplicate_of_id: null },
    ]));
    const r = await cv.detectChoresInImages(entries(2), 'low');
    assert.strictEqual(r.length, 2); assert.deepStrictEqual(r[0].alt_image_indices, [1]); assert.strictEqual(r[1].task_name, 'Put away plate');
  });
  await t('unresolvable duplicate_of_id is KEPT, not dropped (old bug)', async () => {
    mock(JSON.stringify([
      { id: 1, image_index: 0, task_name: 'Pick up cup', box: box(1, 1, 300, 300), duplicate_of_id: null },
      { id: 2, image_index: 1, task_name: 'Pick up bowl', box: box(1, 1, 300, 300), duplicate_of_id: 9 },
    ]));
    assert.strictEqual((await cv.detectChoresInImages(entries(2), 'low')).length, 2);
  });
  await t('self / circular duplicate reference is kept', async () => {
    mock(JSON.stringify([
      { id: 1, image_index: 0, task_name: 'Pick up cup', box: box(1, 1, 300, 300), duplicate_of_id: 2 },
      { id: 2, image_index: 1, task_name: 'Pick up cup', box: box(1, 1, 300, 300), duplicate_of_id: 1 },
    ]));
    assert.strictEqual((await cv.detectChoresInImages(entries(2), 'low')).length, 2);
  });
  await t('same-image "duplicate" stays separate (different objects)', async () => {
    mock(JSON.stringify([
      { id: 1, image_index: 0, task_name: 'Pick up sock by couch', box: box(1, 1, 300, 300), duplicate_of_id: null },
      { id: 2, image_index: 0, task_name: 'Pick up sock by bed', box: box(400, 1, 700, 300), duplicate_of_id: 1 },
    ]));
    assert.strictEqual((await cv.detectChoresInImages(entries(2), 'low')).length, 2);
  });
  await t('bad image_index falls back to 0', async () => {
    mock(JSON.stringify([{ id: 1, image_index: 99, task_name: 'Pick up cup', box: box(1, 1, 300, 300) }]));
    assert.strictEqual((await cv.detectChoresInImages(entries(2), 'low'))[0].image_index, 0);
  });

  await t('mislabeled image: JPEG declared as webp is sent as image/jpeg', async () => {
    const jpg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } }).jpeg().toBuffer();
    let sent = null;
    cv._client = { messages: { create: async (req) => { sent = req.messages[0].content.find(b => b.type === 'image').source.media_type; return { content: [{ type: 'text', text: '[]' }] }; } } };
    await cv.detectChoresInImage(jpg, 'image/webp', false, 'low');
    assert.strictEqual(sent, 'image/jpeg');
  });

  // ── truncated replies (token cap) ──
  await t('truncated list keeps the complete objects', () => {
    const txt = '```json\n[{"task_name":"Pick up cup","box":{"left":1,"top":1,"right":5,"bottom":5}},{"task_name":"Put away plate","box":{"left":1,"top":1,"right":5,"bottom":5}},{"task_name":"Pick up bo';
    assert.deepStrictEqual(cv._parseJsonArray(txt).map(x => x.task_name), ['Pick up cup', 'Put away plate']);
  });
  await t('braces and quotes inside strings do not confuse salvage', () => {
    const txt = '[{"task_name":"Pick up {cup}","notes":"say \\"hi\\" }"},{"task_name":"Pick up x';
    assert.deepStrictEqual(cv._parseJsonArray(txt).map(x => x.task_name), ['Pick up {cup}']);
  });
  await t('nothing salvageable still throws', () => assert.throws(() => cv._parseJsonArray('[{"task_na'), /could not be read/));
  await t('truncated model reply still produces proposals end to end', async () => {
    mock('[{"id":1,"image_index":0,"task_name":"Pick up cup","notes":"x","box":{"left":10,"top":10,"right":300,"bottom":300}},{"id":2,"image_index":1,"task_na');
    assert.strictEqual((await cv.detectChoresInImages(entries(2), 'low')).length, 1);
  });

  // ── prompt contract ──
  await t('prompt: splits by kind, bans vague words, clinical notes, 0-1000 grid', () => {
    const p = cv._buildPrompt({ multi: false, hasMarkup: false, guideRails: '' });
    for (const needle of ['ONE kind of object', 'NEVER use vague words', 'clinical', 'No cheer', '0-1000', 'MUST be different']) assert.ok(p.includes(needle), needle);
    assert.ok(!/group similar/i.test(p) && !/merge/i.test(p.replace(/Do NOT merge chores/, '')), 'old combine instructions must be gone');
  });
  await t('prompt: multi adds ids + cross-image rule', () => {
    const p = cv._buildPrompt({ multi: true, hasMarkup: false, guideRails: '' });
    assert.ok(p.includes('duplicate_of_id') && p.includes('CROSS-IMAGE'));
  });
  await t('prompt: guide rails and markup modes', () => {
    assert.ok(cv._buildPrompt({ multi: false, hasMarkup: false, guideRails: 'shoes' }).includes('look ONLY for "shoes"'));
    assert.ok(cv._buildPrompt({ multi: false, hasMarkup: true, guideRails: '' }).includes('circled'));
  });
  await t('tiers map to 5.5 models (4.6 retired)', () => {
    assert.deepStrictEqual(cv.TIER_MODELS, { low: 'claude-haiku-5-5', mid: 'claude-sonnet-5-5', god: 'claude-opus-5-5' });
  });

  cv._client = null;
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
