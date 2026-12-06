// A bulk-detected chore has a zoomed picture (bulk_crop) and its scene photo (bulk_full*).
// They share one slot on screen and alternate. Everything else keeps its own slot.
const isCrop = (i) => /^bulk_crop/.test(i.original_filename || '');
const isFull = (i) => /^bulk_full/.test(i.original_filename || '');

export function toSlots(images) {
  const scenes = images.filter(isFull);
  const used = new Set();
  const slots = images.map(img => {
    if (!isCrop(img)) return [img];
    const scene = scenes.find(s => !used.has(s));
    if (!scene) return [img];
    used.add(scene);
    return [img, scene];
  });
  return slots.filter(s => !used.has(s[0]));
}

/** Approved work no longer alternates (user, 2026-12-05): the slot holds its first picture. */
export const isFinished = (chore) => ['approved', 'paid'].includes(chore?.status);
