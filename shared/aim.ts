import { gap, len3, lookDir, type V3 } from "./math.ts";
import { TISSUE, TUBE, type Space, type Where } from "./world.ts";

export interface Target extends V3 {
  where: Where;
  /** Half its size, so a big cell counts from its edge. */
  r: number;
  /** Nearly invisible: the crosshair gets no help and has to be right on it. */
  faint?: boolean;
  /** A white cell: marked only where there is no germ to go for. They are so large that they would win over everything beside and behind them. */
  second?: boolean;
}

/** What a player has marked, as one number: a germ by its id, a white cell by its id from `CELLS` on. */
export const NO_MARK = 0xffff;
const CELLS = 1000;
export const cellMark = (id: number): number => CELLS + id;

/** Units between lens and player. */
export const ARM = { trunk: 13, tube: 8.5, tissue: 11, cell: 8 } as const;
/**
 * From the player to the lens that looks over their shoulder: behind, above, and off to one side, so that their own germ does not cover the target.
 * Where people fight, between cells and in them, that takes more: up close an enemy would be right behind one's own back.
 */
export function lensFrom(arm: number, where: Where, trunk: boolean, yaw: number, pitch: number): V3 {
  const f = lookDir(yaw, pitch);
  const side = arm * (where !== TUBE ? 0.2 : trunk ? 0.1 : 0);
  return { x: -f.x * arm + Math.cos(yaw) * side, y: -f.y * arm + arm * (where !== TUBE ? 0.27 : 0.2), z: -f.z * arm - Math.sin(yaw) * side };
}
/** Where the lens of somebody is whose screen one cannot ask. */
export function lensOf(p: V3 & { where: Where }, yaw: number, pitch: number): V3 {
  const o = lensFrom(p.where === TISSUE ? ARM.tissue : p.where === TUBE ? ARM.tube : ARM.cell, p.where, false, yaw, pitch);
  return { x: p.x + o.x, y: p.y + o.y, z: p.z + o.z };
}

/** Units from its surface at which an enemy counts wherever it is on the screen, and how wide that is, in radians. */
const CLOSE = 5;
const ALL_ROUND = 1;

/**
 * The target an attack goes for: the one nearest the crosshair ON THE SCREEN that can be reached and seen. So the angle is measured from the lens.
 * Measured from the germ, an enemy beside it was in the middle of the picture and could not be hit: within 7 units an attack counted 16% of the time.
 * `eye` is the lens; for a bot, which has none, it is the germ itself.
 */
export function pickTarget<T extends Target>(from: V3 & { where: Where }, eye: V3, yaw: number, pitch: number, range: number, cone: number, targets: Iterable<T>, space: Space): T | null {
  let best: T | null = null;
  let bestScore = Infinity;
  for (const t of targets) {
    if (t.where !== from.where) continue;
    const d = gap(t, from);
    if (d - t.r > range) continue;
    const off = offAxis(eye, yaw, pitch, t);
    // Something right in your face is a target wherever you look, within reason.
    const wide = (t.faint ? 0 : d - t.r < CLOSE ? Math.max(cone, ALL_ROUND) : cone) + Math.atan2(t.r + 0.6, Math.max(gap(t, eye), 0.5));
    if (off > wide) continue;
    const score = off / wide + (d / range) * 0.55 + (t.second ? 10 : 0);
    if (score >= bestScore || !canSee(from, t, space)) continue;
    best = t;
    bestScore = score;
  }
  return best;
}
/** How far a point is from the middle of the picture, in radians. */
export function offAxis(eye: V3, yaw: number, pitch: number, p: V3): number {
  const f = lookDir(yaw, pitch);
  const [x, y, z] = [p.x - eye.x, p.y - eye.y, p.z - eye.z];
  return Math.acos(Math.max(-1, Math.min(1, (x * f.x + y * f.y + z * f.z) / Math.max(len3(x, y, z), 1e-3))));
}

/** Whether a straight shot from one to the other gets through. */
export function canSee(a: V3 & { where: Where }, b: Target, space: Space): boolean {
  if (a.where !== b.where) return false;
  const d = gap(a, b);
  // A big cell bulges into walls, so its own radius does not count.
  return space.reach(a.where, a, b, 0.3) * d >= d - b.r - 0.8;
}
