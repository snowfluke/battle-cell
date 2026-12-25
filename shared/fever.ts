import { clamp, lerp, smoothstep, type Rng } from "./math.ts";
import { RUN } from "./body.ts";
import { FEVER, TICK_HZ } from "./rules.ts";

/**
 * The fever: a circle that closes in, as everybody knows it. Beyond it the body burns. After each wait it shrinks into the next circle, which is
 * always inside of the last one, until nothing is left.
 */
export interface Circle {
  x: number;
  z: number;
  r: number;
}
export interface FeverStep extends Circle {
  /** Ticks at which the circle begins to shrink into this one, and at which it is there. */
  from: number;
  to: number;
}
export interface FeverState {
  /** The first one holds the whole body, from the start. */
  steps: FeverStep[];
}

/** One that lies round another, at random. `i`: which one it is, from the first on. */
function around(c: Circle, i: number, rng: Rng): Circle {
  const { r } = FEVER.rounds[i];
  const slack = (r - c.r) * 0.85;
  const a = rng() * Math.PI * 2;
  const far = Math.sqrt(rng()) * slack;
  let [x, z] = [c.x + Math.cos(a) * far, c.z + Math.sin(a) * far];
  // The large ones lean to the middle of the body, or half of them would lie beside it.
  const pull = i === 0 ? 0.75 : i === 1 ? 0.4 : 0;
  x = lerp(x, FEVER.middle.x, pull);
  z = lerp(z, FEVER.middle.z, pull);
  const off = Math.hypot(x - c.x, z - c.z);
  if (off > r - c.r) [x, z] = [c.x + ((x - c.x) * (r - c.r)) / off, c.z + ((z - c.z) * (r - c.r)) / off];
  return { x, z, r };
}
/**
 * Units on foot that somebody can be asked for before a circle has half closed: a good third of the time is lost in turning, looking and going round things.
 * The first one is seen from the needle, and everybody comes down where they like.
 */
const asks = (i: number): number => (FEVER.rounds[i].wait + FEVER.rounds[i].shrink / 2) * RUN * (i === 0 ? 0.9 : 0.65);

/**
 * `spots`: places on foot at which it may end. `longest`: the longest way that somebody may have from one circle into the next, see `Ways.longest`. The two
 * legs once lay in one circle and the next one in a single leg: whoever stood in the other had fifty seconds of way, twenty-four of time, and fire all along.
 */
export function planFever(start: number, rng: Rng, spots: () => { x: number; z: number }, longest: (from: Circle, into: Circle) => number): FeverState {
  const whole: Circle = { ...FEVER.middle, r: FEVER.whole };
  const last = FEVER.rounds.length - 1;
  let rounds: Circle[] = [];
  // From the end to the start: the last circle comes first, and each one before it lies round the next. Where none can that is fair to everybody, all over again.
  for (let tries = 0; tries < 60 && rounds.length <= last; tries++) {
    const end = spots();
    rounds = [{ x: end.x, z: end.z, r: FEVER.rounds[last].r }];
    for (let i = last - 1; i >= 0; i--) {
      const fair = Array.from({ length: 8 }, () => around(rounds[0], i, rng)).find((c) => longest(c, rounds[0]) < asks(i + 1) && (i > 0 || longest(whole, c) < asks(0)));
      if (!fair) break;
      rounds.unshift(fair);
    }
  }
  if (rounds.length <= last) throw new Error("There is no way to close in on this land that is fair to everybody");
  const steps: FeverStep[] = [{ ...whole, from: start, to: start }];
  let t = start;
  rounds.forEach((round, i) => {
    const from = t + FEVER.rounds[i].wait * TICK_HZ;
    t = from + FEVER.rounds[i].shrink * TICK_HZ;
    steps.push({ ...round, from, to: t });
  });
  return { steps };
}

/** Number of the step that is under way or comes next. The number of steps when all are done. */
export function stepAt(f: FeverState, tick: number): number {
  const i = f.steps.findIndex((s) => tick < s.to);
  return i < 0 ? f.steps.length : i;
}
/** The circle inside of which nothing burns. */
export function circleAt(f: FeverState, tick: number): Circle {
  const i = stepAt(f, tick);
  const last = f.steps[f.steps.length - 1];
  if (i >= f.steps.length) return { x: last.x, z: last.z, r: 0 };
  if (i === 0) return f.steps[0];
  const [a, b] = [f.steps[i - 1], f.steps[i]];
  const k = clamp((tick - b.from) / Math.max(1, b.to - b.from), 0, 1);
  return { x: lerp(a.x, b.x, k), z: lerp(a.z, b.z, k), r: lerp(a.r, b.r, k) };
}
/** What it shrinks into next, and when that begins and ends. */
export function nextCircle(f: FeverState, tick: number): FeverStep | null {
  return f.steps[Math.max(1, stepAt(f, tick))] ?? null;
}
/** Units from the edge of the circle, below zero in the fire. */
export const safety = (c: Circle, x: number, z: number): number => c.r - Math.sqrt((x - c.x) * (x - c.x) + (z - c.z) * (z - c.z));

/** Health lost a second to the fever at a place. */
export function feverDps(f: FeverState, p: { x: number; z: number }, tick: number): number {
  if (safety(circleAt(f, tick), p.x, p.z) >= 0) return 0;
  const i = Math.max(1, stepAt(f, tick));
  // Before a circle has begun to shrink the one before it counts.
  const under = i < f.steps.length && tick < f.steps[i].from ? i - 1 : i;
  return FEVER.rounds[clamp(under - 1, 0, FEVER.rounds.length - 1)].dps;
}
/** Seconds before a circle begins to close in at which whoever is outside of the next one is told, at the latest. */
const WARN = 20;
/** Whether it is time to go, for somebody who needs so many seconds into the next circle. While it closes in there is still half of that time to get there. */
export function timeToGo(f: FeverState, tick: number, seconds: number): boolean {
  const next = nextCircle(f, tick);
  return next !== null && tick > next.from - Math.max(WARN, seconds + 5 - (next.to - next.from) / TICK_HZ / 2) * TICK_HZ;
}
/**
 * Whether there is only one thing left to do: to run. `far`: units on foot into the next circle. In the last small ones it is never far, and there a cell to heal
 * in is worth more: with "To the circle" on the button all the time the clumsiest won a third as often.
 */
export const mustRun = (f: FeverState, p: { x: number; z: number }, tick: number, far: number): boolean =>
  safety(circleAt(f, tick), p.x, p.z) < 0 || (far > 40 && timeToGo(f, tick, far / RUN));
/** Seconds in which a germ gets to a cell near by and bursts it. */
const ERRAND = 9;
/** Whether it burns at a spot, or will before somebody who starts out now is done there. The button once led a player away from the circle, with the fire right behind them. */
export const willBurn = (f: FeverState, tick: number, x: number, z: number): boolean => safety(circleAt(f, tick + ERRAND * TICK_HZ), x, z) < 0;
/** 0..1 for the picture: up to a half near the edge of a circle that closes in, 1 where it burns. */
export function feverHeat(f: FeverState, p: { x: number; z: number }, tick: number): number {
  const s = safety(circleAt(f, tick), p.x, p.z);
  if (s < 0) return 1;
  const i = stepAt(f, tick);
  const moving = i < f.steps.length && tick >= f.steps[i].from;
  return moving ? 0.5 * smoothstep(55, 8, s) : 0.35 * smoothstep(30, 5, s);
}
/** How far a match has come, 0 at the landing to 1 when the last circle closes. */
export function lateness(f: FeverState, tick: number): number {
  const [first, last] = [f.steps[0], f.steps[f.steps.length - 1]];
  return clamp((tick - first.from) / (last.from - first.from), 0, 1);
}
