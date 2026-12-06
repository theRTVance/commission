// Crop screen geometry. Boxes are fractions (0..1) of the photo.
// ⚠️ cropWindow() mirrors backend/src/utils/choreCrop.js, which makes the saved picture. Change both.
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

export function cropWindow([x, y, w, h]) {
  const cw = Math.min(1, Math.max(0.5, w * 2));
  const ch = Math.min(1, Math.max(0.5, h * 2));
  return [clamp(x + w / 2 - cw / 2, 0, 1 - cw), clamp(y + h / 2 - ch / 2, 0, 1 - ch), cw, ch];
}

/**
 * What a touch at (fx, fy) grabs: a corner ('nw','ne','sw','se'), 'move', or null.
 * A corner reaches `reach` outward but at most a quarter of the box inward, so the middle of a
 * tiny box still moves it. (Before 2026-12-05 any touch on a small box resized from top-left.)
 */
export function hitZone(fx, fy, { x, y, w, h }, reach = 0.06) {
  const inX = Math.min(reach, w / 4), inY = Math.min(reach, h / 4);
  const L = fx > x - reach && fx < x + inX, R = fx > x + w - inX && fx < x + w + reach;
  const T = fy > y - reach && fy < y + inY, B = fy > y + h - inY && fy < y + h + reach;
  if (T && L) return 'nw'; if (T && R) return 'ne';
  if (B && L) return 'sw'; if (B && R) return 'se';
  return fx >= x && fx <= x + w && fy >= y && fy <= y + h ? 'move' : null;
}
