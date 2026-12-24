import { clamp, len3, lerp, type V3 } from "./math.ts";
import type { FeverState } from "./protocol.ts";
import { FEVER, MEDICINE, TICK_HZ } from "./rules.ts";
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

/** How far the front of a wave of medicine has come along the great vessels, or null when it is not running. */
export function medicineFront(leaves: number, tick: number, loop: number): number | null {
  const s = ((tick - leaves) / TICK_HZ) * MEDICINE.speed;
  return s >= 0 && s - MEDICINE.length < loop ? s : null;
}
/** Which wave of medicine something at `along` in the great vessels is in, or -1. */
export function medicineAt(waves: readonly number[], tick: number, along: number, loop: number): number {
  return waves.findIndex((leaves) => {
    const front = medicineFront(leaves, tick, loop);
    return front !== null && along <= front && along > front - MEDICINE.length;
  });
}
