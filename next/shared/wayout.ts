import { gap, len3, type V3 } from "./math.ts";
import { TISSUE, type Space } from "./world.ts";

/** How far to look for a vessel. */
const LOOK = 110;

/**
 * The nearest spot on a vessel wall that can be pushed through from the tissue, preferring one in a straight line of sight.
 * This is where the screen points when an organ closes.
 */
export function wayOut(space: Space, from: V3): V3 | null {
  const { world } = space;
  const organ = world.organAt(from.x, from.y, from.z);
  const near: { p: V3; d: number }[] = [];
  for (const t of world.data.tubes) {
    if (t.organ !== organ || (t.kind !== "capillary" && t.kind !== "vein")) continue;
    for (let i = 0; i < t.pts.length; i += 4) {
      const x = t.pts[i];
      const y = t.pts[i + 1];
      const z = t.pts[i + 2];
      const l = len3(x - from.x, y - from.y, z - from.z);
      const d = l - t.pts[i + 3];
      if (d > LOOK) continue;
      const k = Math.max(0, d) / (l || 1);
      near.push({ p: { x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k, z: from.z + (z - from.z) * k }, d });
    }
  }
  near.sort((a, b) => a.d - b.d);
  for (const { p, d } of near.slice(0, 40)) if (space.reach(TISSUE, from, p, 0.9) * gap(from, p) > d - 2.6) return p;
  return near[0]?.p ?? null;
}
