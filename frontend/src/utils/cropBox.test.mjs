// Run: node frontend/src/utils/cropBox.test.mjs
import assert from 'assert';
import { cropWindow, hitZone } from './cropBox.js';
import { toSlots } from './imagePair.js';

const tiny = { x: 0.4, y: 0.4, w: 0.09, h: 0.05 };
assert.strictEqual(hitZone(0.445, 0.425, tiny), 'move');     // middle of a small box moves it (was 'nw')
assert.strictEqual(hitZone(0.39, 0.39, tiny), 'nw');
assert.strictEqual(hitZone(0.50, 0.46, tiny), 'se');
assert.strictEqual(hitZone(0.9, 0.9, tiny), null);
assert(Math.abs(cropWindow([0.4, 0.4, 0.05, 0.04])[2] - 0.5) < 1e-9);

const crop = { id: 1, original_filename: 'bulk_crop.webp' };
const full = { id: 2, original_filename: 'bulk_full_boxed.webp' };
const other = { id: 3, original_filename: 'photo.jpg' };
assert.deepStrictEqual(toSlots([crop, other, full]), [[crop, full], [other]]);
assert.deepStrictEqual(toSlots([other]), [[other]]);
assert.deepStrictEqual(toSlots([full]), [[full]]);          // marked-up crop: nothing to pair with
console.log('cropBox: all passed');
