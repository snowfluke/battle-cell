import { clamp, len3, lerp, type V3 } from "./math.ts";
import type { FeverState } from "./protocol.ts";
import { FEVER, TICK_HZ } from "./rules.ts";
import type { Space, World } from "./world.ts";

/** Seconds the last circle takes to vanish once it has reached its smallest size. */
const VANISH = 22;

export type OrganStatus = "open" | "closing" | "closed" | "last";
export function organStatus(f: FeverState, organ: number, tick: number): OrganStatus {
  const i = f.order.indexOf(organ);
  if (i === f.order.length - 1) return tick >= f.at[i - 1] - FEVER.warn * TICK_HZ ? "last" : "open";
  if (tick >= f.at[i]) return "closed";
  return tick >= f.at[i] - FEVER.warn * TICK_HZ ? "closing" : "open";
}
/** Tells a match's copy of the body which organs are closed by now, and which will be soon. */
export function shutOrgans(space: Space, f: FeverState, tick: number): void {
  for (let i = 0; i < f.order.length - 1; i++) {
    space.shut[f.order[i]] = tick >= f.at[i] ? 1 : 0;
    space.leaving[f.order[i]] = tick >= f.at[i] - FEVER.warn * TICK_HZ ? 1 : 0;
  }
}
export const closedCount = (f: FeverState, tick: number): number => f.at.slice(0, -1).filter((t) => tick >= t).length;

/** The safe ball in the last organ. */
export function circleAt(f: FeverState, tick: number): V3 & { r: number } {
  const start = f.at[f.at.length - 1];
  const r = tick <= f.endTick ? lerp(f.r0, f.r1, clamp((tick - start) / (f.endTick - start), 0, 1)) : f.r1 * clamp(1 - (tick - f.endTick) / (VANISH * TICK_HZ), 0, 1);
  return { x: f.x, y: f.y, z: f.z, r };
}

/** Health lost per second to the fever at a place. */
export function feverDps(f: FeverState, world: World, p: V3, tick: number): number {
  const organ = world.organAt(p.x, p.y, p.z);
  const closed = closedCount(f, tick);
  // Whoever is still on the way gets one more lap before the great vessels burn too.
  if (organ < 0) return tick >= f.at[f.at.length - 1] + FEVER.last.grace * TICK_HZ ? FEVER.last.dps : 0;
  const i = f.order.indexOf(organ);
  if (i < f.order.length - 1) return tick >= f.at[i] ? FEVER.dps[closed - 1] : 0;
  const c = circleAt(f, tick);
  return tick >= f.at[i] && len3(p.x - c.x, p.y - c.y, p.z - c.z) > c.r ? FEVER.last.dps : 0;
}

/**
 * How hot the picture is at a place, 0..1. 1 where it burns. Where it will within the warning, 0.15 that rises to 0.45, so that one sees
 * it coming and still sees that it has not come. 0 everywhere else.
 */
export function feverHeat(f: FeverState, world: World, p: V3, tick: number): number {
  if (feverDps(f, world, p, tick) > 0) return 1;
  const organ = world.organAt(p.x, p.y, p.z);
  const last = f.order.length - 1;
  const i = organ < 0 ? last : f.order.indexOf(organ);
  // Inside the first circle of the last organ nothing is about to burn.
  if (organ >= 0 && i === last && len3(p.x - f.x, p.y - f.y, p.z - f.z) <= f.r0) return 0;
  const left = (f.at[i] - tick) / TICK_HZ + (organ < 0 ? FEVER.last.grace : 0);
  return left < 0 || left > FEVER.warn ? 0 : 0.15 + 0.3 * (1 - left / FEVER.warn);
}
