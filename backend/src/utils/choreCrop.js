/**
 * Pictures for bulk-detected chores. bbox is [x,y,w,h] in 0..1 fractions of the photo.
 * ⚠️ cropWindow() is mirrored in frontend/src/utils/cropBox.js (Crop screen preview). Change both.
 */
const sharp = require('sharp');

const MIN_VIEW = 0.5;   // the zoomed picture shows at least half the photo each way...
const BOX_GROW = 2;     // ...and at least twice the box, so context is never lost (2026-12-05)
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

function cropWindow([x, y, w, h]) {
  const cw = Math.min(1, Math.max(MIN_VIEW, w * BOX_GROW));
  const ch = Math.min(1, Math.max(MIN_VIEW, h * BOX_GROW));
  return [clamp(x + w / 2 - cw / 2, 0, 1 - cw), clamp(y + h / 2 - ch / 2, 0, 1 - ch), cw, ch];
}

/** [x,y,w,h] fractions → pixel rectangle that always lies inside a W x H image. */
function toPixels([x, y, w, h], W, H) {
  const left = clamp(Math.round(x * W), 0, W - 1);
  const top = clamp(Math.round(y * H), 0, H - 1);
  return { left, top, width: clamp(Math.round(w * W), 1, W - left), height: clamp(Math.round(h * H), 1, H - top) };
}

function outline(box, W, H, colour, lw) {
  return Buffer.from(
    `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect x="${box.left + lw / 2}" y="${box.top + lw / 2}" width="${Math.max(1, box.width - lw)}" ` +
    `height="${Math.max(1, box.height - lw)}" fill="none" stroke="${colour}" stroke-width="${lw}"/></svg>`);
}
const lineWidth = (W) => Math.max(3, Math.round(W / 150));

/** The whole input photo, in colour, with only this chore's box drawn on it. */
async function makeBoxedScene(buffer, bbox, colour) {
  const { width: W, height: H } = await sharp(buffer).metadata();
  return sharp(buffer)
    .composite([{ input: outline(toPixels(bbox, W, H), W, H, colour, lineWidth(W)), left: 0, top: 0 }])
    .webp({ quality: 85 }).toBuffer();
}

/** A roomy zoom around the box (see cropWindow), same box drawn. */
async function makeZoomCrop(buffer, bbox, colour) {
  const { width: W, height: H } = await sharp(buffer).metadata();
  const view = toPixels(cropWindow(bbox), W, H);
  const box = toPixels(bbox, W, H);
  const inView = { left: box.left - view.left, top: box.top - view.top, width: box.width, height: box.height };
  const cut = await sharp(buffer).extract(view).toBuffer();
  return sharp(cut)
    .composite([{ input: outline(inView, view.width, view.height, colour, lineWidth(view.width)), left: 0, top: 0 }])
    .webp({ quality: 85 }).toBuffer();
}

module.exports = { cropWindow, makeZoomCrop, makeBoxedScene };
