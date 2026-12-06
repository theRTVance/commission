// No DB. Run: node backend/src/tests/chore-crop.test.js
const assert = require('assert');
const sharp = require('sharp');
const { cropWindow, makeZoomCrop, makeBoxedScene } = require('../utils/choreCrop');
const near = (a, b) => a.forEach((v, i) => assert(Math.abs(v - b[i]) < 1e-9, `${a} != ${b}`));

(async () => {
  near(cropWindow([0.4, 0.4, 0.05, 0.04]), [0.175, 0.17, 0.5, 0.5]);   // tiny item: half the photo
  near(cropWindow([0.2, 0.2, 0.4, 0.3]), [0, 0.05, 0.8, 0.6]);         // medium: twice the box
  near(cropWindow([0.0, 0.95, 0.05, 0.05]), [0, 0.5, 0.5, 0.5]);       // at the edge: clamped inside
  near(cropWindow([0, 0, 1, 1]), [0, 0, 1, 1]);                        // whole photo

  const photo = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  const zoom = await sharp(await makeZoomCrop(photo, [0.4, 0.4, 0.05, 0.04], '#ff0000')).metadata();
  assert.deepStrictEqual([zoom.width, zoom.height], [600, 800]);
  const scene = await makeBoxedScene(photo, [0.25, 0.25, 0.5, 0.5], '#ff0000');
  const { data, info } = await sharp(scene).raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  assert.deepStrictEqual([info.width, info.height], [1200, 1600]);
  assert(px(303, 800)[0] > 180, 'box outline drawn');
  assert(px(600, 800)[2] > 120 && px(600, 800)[0] < 90, 'inside untouched');
  assert(px(50, 50)[2] > 120 && px(50, 50)[0] < 90, 'outside stays in colour');
  console.log('chore-crop: all passed');
})().catch(e => { console.error(e.message); process.exit(1); });
