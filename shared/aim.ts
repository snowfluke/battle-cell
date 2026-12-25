import { clamp, gap, len3, lookDir, smoothstep, type V3 } from "./math.ts";
import { OPEN, type Space, type Where } from "./land.ts";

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

/** Units between lens and player: on foot, in a cell, and on the way down from the needle. */
export const ARM = { open: 10.5, cell: 9, glide: 30 } as const;
/** The lens stays this far over the ground, however far up the player looks. */
const OVER_GROUND = 0.8;
/** Units it climbs over what is in the way. For more than that the arm gets shorter. */
const CLIMB = 2.2;
/** A short arm holds the lens at least this high over the germ, as a share of its full length: it looks over the germ and not into it. */
const RISE = 0.3;
/** The ground is felt out at this many points along the arm. */
const FEELERS = 8;
/**
 * From the player to the lens that looks over their shoulder: behind, above, and off to one side, so that their own germ does not cover the target.
 */
export function lensFrom(arm: number, yaw: number, pitch: number): V3 {
  const f = lookDir(yaw, pitch);
  const side = arm * 0.17;
  return { x: -f.x * arm + Math.cos(yaw) * side, y: -f.y * arm + arm * 0.24, z: -f.z * arm - Math.sin(yaw) * side };
}
/** For each feeler, how steeply a lens has to look down on the germ to be over the ground there. */
const slopes = new Float64Array(FEELERS);
/**
 * A spring arm from the germ to the lens at `o`. `reach`: how much of its way back the lens gets, 0..1. `y`: its height over the germ there. It climbs
 * over what is in the way, and stops short of what it cannot climb over. A rise that grows into the way shortens the arm bit by bit and never at once, so
 * the picture does not jump.
 */
export function springArm(p: V3, o: V3, space: Space): { reach: number; y: number } {
  const { land } = space;
  const length = len3(o.x, o.y, o.z);
  const way = Math.sqrt(o.x * o.x + o.z * o.z);
  const step = length / FEELERS;
  // Whoever looks up would have the lens under flat ground. That is no hill in the way, and the arm stays long.
  const end = Math.max(o.y, land.floor(p.x, p.z) + OVER_GROUND - p.y);
  // Drawn all the way in it would be this high.
  const top = Math.max(end, length * RISE);
  const fall = (end - top) / way;
  let far = way;
  let n = 0;
  for (; n * step < far; n++) {
    const d = (n + 1) * step;
    slopes[n] = (land.floor(p.x + (o.x / way) * d, p.z + (o.z / way) * d) + OVER_GROUND - p.y) / d;
    if (slopes[n] > fall) far = Math.min(far, Math.max(n * step, (top + CLIMB) / (slopes[n] - fall)));
  }
  const reach = far / way;
  const rest = top + (end - top) * reach;
  let y = Math.max(rest, land.floor(p.x + o.x * reach, p.z + o.z * reach) + OVER_GROUND - p.y);
  // A feeler counts more the further the lens is past the one before it, so that none comes in at once.
  for (let i = 0; i < n && i * step < far; i++) y = Math.max(y, rest + Math.min(1, (far - i * step) / step) * (slopes[i] * far - rest));
  return { reach, y };
}
/** Where the lens of somebody is whose screen one cannot ask. In a cell the arm is not held back: ground is not drawn from below. */
export function lensOf(p: V3 & { where: Where }, yaw: number, pitch: number, space: Space): V3 {
  const o = lensFrom(p.where === OPEN ? ARM.open : ARM.cell, yaw, pitch);
  const { reach, y } = p.where === OPEN ? springArm(p, o, space) : { reach: 1, y: o.y };
  return { x: p.x + o.x * reach, y: p.y + y, z: p.z + o.z * reach };
}
/** How far down one looks on foot if nothing else says so, in radians. */
export const LEVEL = -0.14;
/** Radians below the middle of the picture at which the germ still stands whole in it. The border is at 0.58. */
const LOWEST = 0.4;
/**
 * How far the view leans with the ground, in radians: down a slope that the germ runs down, or the hill behind it would be in the way, and a little up one
 * that it runs up. With a wall at its back the lens is close over the germ, and looks down as far as it takes to have it in the picture.
 */
export function leanAt(p: V3, yaw: number, space: Space): number {
  const f = lookDir(yaw, 0);
  const at = (d: number) => space.land.floor(p.x + f.x * d, p.z + f.z * d);
  const here = at(0);
  const behind = (at(-9) - here) / 9;
  const ahead = (at(9) - here) / 9;
  const slope = (m: number) => Math.atan(m) * (1 - smoothstep(1.5, 2.3, m));
  const o = lensFrom(ARM.open, yaw, LEVEL);
  const { reach, y } = springArm(p, o, space);
  const under = Math.atan2(y, reach * Math.sqrt(o.x * o.x + o.z * o.z)) + LEVEL;
  return Math.min(behind > 0 ? -0.85 * slope(behind) : ahead > 0 ? 0.4 * slope(clamp(ahead, 0, 1.2)) : 0, LOWEST - under);
}

/** How far up one can look from here, up to `pitch`. With a wall at its back the lens is close over the germ, and whoever looked up from there lost it out of the picture. */
export function highest(p: V3, yaw: number, pitch: number, space: Space): number {
  const under = (a: number) => {
    const o = lensFrom(ARM.open, yaw, a);
    const { reach, y } = springArm(p, o, space);
    return Math.atan2(y, reach * Math.sqrt(o.x * o.x + o.z * o.z)) + a;
  };
  if (under(pitch) <= LOWEST) return pitch;
  let [low, high] = [-1.2, pitch];
  for (let i = 0; i < 9; i++) {
    const a = (low + high) / 2;
    if (under(a) > LOWEST) high = a;
    else low = a;
  }
  return low;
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

/** Units over a germ from which it sees and is seen. */
const STANDING = 1.9;
/** Whether a straight shot from one to the other gets through. */
export function canSee(a: V3 & { where: Where }, b: Target, space: Space): boolean {
  if (a.where !== b.where) return false;
  const d = gap(a, b);
  // From where a germ's eyes would be if it stood up. The ground is full of little bumps that hide nobody.
  return space.reach(a.where, a, b, 0.3, STANDING) * d >= d - b.r - 0.8;
}
