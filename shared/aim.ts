import { gap, len3, lookDir, type V3 } from "./math.ts";
import type { Space, Where } from "./world.ts";

export interface Target extends V3 {
  where: Where;
  /** Half its size, so a big cell counts from its edge. */
  r: number;
  /** Nearly invisible: the crosshair gets no help and has to be right on it. */
  faint?: boolean;
  /** A white cell: marked only where there is no germ to go for. They are so large that they would win over everything beside and behind them. */
  second?: boolean;
}

/**
 * The target an attack goes for: the one nearest the crosshair that can be seen, inside the cone and the range.
 * The client uses this for the bracket on screen and the server for the hit, so what is marked is what gets hit.
 */
export function pickTarget<T extends Target>(from: V3 & { where: Where }, yaw: number, pitch: number, range: number, cone: number, targets: Iterable<T>, space: Space): T | null {
  const f = lookDir(yaw, pitch);
  let best: T | null = null;
  let bestScore = Infinity;
  for (const t of targets) {
    if (t.where !== from.where) continue;
    const dx = t.x - from.x;
    const dy = t.y - from.y;
    const dz = t.z - from.z;
    const d = len3(dx, dy, dz);
    if (d - t.r > range) continue;
    // Something right in your face is a target wherever you look, within reason.
    const wide = (t.faint ? 0 : cone) + Math.atan2(t.r + 0.6, Math.max(d, 0.5));
    const off = Math.acos(Math.max(-1, Math.min(1, (dx * f.x + dy * f.y + dz * f.z) / Math.max(d, 1e-3))));
    if (off > wide) continue;
    const score = off / wide + (d / range) * 0.55 + (t.second ? 10 : 0);
    if (score >= bestScore || !canSee(from, t, space)) continue;
    best = t;
    bestScore = score;
  }
  return best;
}

/** Whether a straight shot from one to the other gets through. */
export function canSee(a: V3 & { where: Where }, b: Target, space: Space): boolean {
  if (a.where !== b.where) return false;
  const d = gap(a, b);
  // A big cell bulges into walls, so its own radius does not count.
  return space.reach(a.where, a, b, 0.3) * d >= d - b.r - 0.8;
}
