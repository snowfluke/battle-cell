import { clamp, lerp, len3, type V3 } from "./math.ts";
import type { WorldData } from "./world.ts";

/** Half the needle's width, and how far behind the tip its opening starts. */
export const NEEDLE_R = 14;

/** Where the tip is: 0 at the skin, 1 in the vein. */
export function needleTip(needle: WorldData["needle"], depth: number): V3 {
  const k = clamp(depth, 0, 1);
  const { from: a, to: b } = needle;
  return { x: lerp(a[0], b[0], k), y: lerp(a[1], b[1], k), z: lerp(a[2], b[2], k) };
}
/** Riders sit around the opening in a loose spiral, so everyone can be seen. */
export function riderAt(needle: WorldData["needle"], depth: number, seat: number): V3 {
  const tip = needleTip(needle, depth);
  const { from: a, to: b } = needle;
  const l = len3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const d = { x: (b[0] - a[0]) / l, y: (b[1] - a[1]) / l, z: (b[2] - a[2]) / l };
  const sl = len3(d.z, 0, d.x) || 1;
  const s = { x: -d.z / sl, y: 0, z: d.x / sl };
  const u = { x: d.y * s.z - d.z * s.y, y: d.z * s.x - d.x * s.z, z: d.x * s.y - d.y * s.x };
  const a1 = seat * 2.399;
  const r = 1.6 + Math.sqrt(seat) * 1.15;
  const along = 2 + (seat % 5) * 1.6;
  return {
    x: tip.x + d.x * along + (s.x * Math.cos(a1) + u.x * Math.sin(a1)) * r,
    y: tip.y + d.y * along + (s.y * Math.cos(a1) + u.y * Math.sin(a1)) * r,
    z: tip.z + d.z * along + (s.z * Math.cos(a1) + u.z * Math.sin(a1)) * r,
  };
}
