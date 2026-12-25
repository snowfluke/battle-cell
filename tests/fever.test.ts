import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { circleAt, feverDps, feverHeat, lateness, nextCircle, planFever, safety, stepAt, type FeverState } from "../shared/fever.ts";
import { BODY_R } from "../shared/body.ts";
import { OPEN, Space } from "../shared/land.ts";
import { makeRng, type V3 } from "../shared/math.ts";
import { FEVER, TICK_HZ } from "../shared/rules.ts";
import type { Ground } from "../server/ground.ts";
import { loadLand } from "../server/land-file.ts";

// All files run at once, and on a busy machine even loading the land can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let ground: Ground;
beforeAll(async () => {
  ground = await loadLand();
});

const START = 32 * TICK_HZ;
/** A plan takes a hundredth of a second, and every test asks for the same ones. */
const plans = new Map<number, FeverState>();
const plan = (seed: number): FeverState => {
  const known = plans.get(seed);
  if (known) return known;
  const rng = makeRng(seed);
  const f = planFever(START, rng, () => ground.random(rng), (from, into) => ground.ways.longest(from, into));
  plans.set(seed, f);
  return f;
};
/** Every `step`th point of the ground that can be got to on foot. */
function walkable(step: number): V3[] {
  const out: V3[] = [];
  let n = 0;
  for (const o of ground.ways.points()) {
    if (n++ % step !== 0) continue;
    const [x, z] = ground.ways.at(o);
    out.push({ x, y: ground.land.floor(x, z), z });
  }
  return out;
}

test("every match's circles lie inside each other, each as large and as late as the rules say", () => {
  // The first one holds everybody. The second may stick out of it a little, but only where nobody can be.
  const all = walkable(1);
  for (const p of all) expect(safety({ ...FEVER.middle, r: FEVER.whole }, p.x, p.z)).toBeGreaterThan(0);
  for (let seed = 0; seed < 500; seed++) {
    const { steps } = plan(seed);
    expect(steps).toHaveLength(FEVER.rounds.length + 1);
    expect(steps[0]).toMatchObject({ r: FEVER.whole, from: START, to: START });
    for (let i = 1; i < steps.length; i++) {
      const [a, b, round] = [steps[i - 1], steps[i], FEVER.rounds[i - 1]];
      expect(b.r).toBe(round.r);
      expect(b.from).toBe(a.to + round.wait * TICK_HZ);
      expect(b.to).toBe(b.from + round.shrink * TICK_HZ);
      if (i > 1) expect(Math.hypot(b.x - a.x, b.z - a.z) + b.r, `seed ${seed}, circle ${i}`).toBeLessThan(a.r + 1e-6);
    }
    if (seed % 40 === 0) for (const p of all) if (safety(steps[1], p.x, p.z) >= 0) expect(safety(steps[0], p.x, p.z)).toBeGreaterThan(0);
  }
});

test("the last circle ends where one can stand", () => {
  const space = new Space(ground.land);
  for (let seed = 0; seed < 500; seed++) {
    const end = plan(seed).steps[FEVER.rounds.length];
    expect(ground.ways.reaches(end.x, end.z), `seed ${seed}`).toBe(true);
    expect(ground.land.wet(end.x, end.z)).toBe(false);
    expect(space.clearance(OPEN, end.x, ground.land.floor(end.x, end.z) + BODY_R + 0.05, end.z), `seed ${seed}`).toBeGreaterThan(BODY_R - 0.05);
  }
});

test("the circle only ever shrinks, and goes from one to the next without a jump", () => {
  for (let seed = 0; seed < 20; seed++) {
    const f = plan(seed);
    const end = f.steps[f.steps.length - 1].to;
    let last = circleAt(f, 0);
    for (let t = 1; t <= end + TICK_HZ; t++) {
      const c = circleAt(f, t);
      if (t < end) {
        expect(c.r).toBeLessThanOrEqual(last.r);
        // The shrinking takes a while, so nothing moves by more than a few units in a tick.
        expect(Math.hypot(c.x - last.x, c.z - last.z) + (last.r - c.r)).toBeLessThan(3);
      } else expect(c.r).toBe(0);
      last = c;
    }
    expect(nextCircle(f, 0)).toBe(f.steps[1]);
    expect(nextCircle(f, f.steps[2].from)).toBe(f.steps[2]);
    expect(nextCircle(f, end)).toBeNull();
    expect(stepAt(f, end)).toBe(f.steps.length);
    expect([lateness(f, START), lateness(f, f.steps[FEVER.rounds.length].from)]).toEqual([0, 1]);
  }
});

test("outside of the circle one loses health, inside not, and nobody who runs into the next circle burns while it closes", () => {
  const all = walkable(17);
  for (let seed = 0; seed < 12; seed++) {
    const f = plan(seed);
    // Before anything has begun to shrink, the whole body is safe.
    for (const p of all) expect(feverDps(f, p, f.steps[1].from - 1)).toBe(0);
    for (let i = 1; i < f.steps.length; i++) {
      const s = f.steps[i];
      const wait = i + 1 < f.steps.length ? f.steps[i + 1].from - 1 : s.to + TICK_HZ;
      for (const p of all) {
        for (const t of [s.from, Math.floor((s.from + s.to) / 2), s.to - 1]) {
          const c = circleAt(f, t);
          if (safety(c, p.x, p.z) >= 0) expect(feverDps(f, p, t)).toBe(0);
          else expect(feverDps(f, p, t)).toBe(FEVER.rounds[i - 1].dps);
          if (safety(s, p.x, p.z) > 0) expect(feverDps(f, p, t), `seed ${seed}, circle ${i}`).toBe(0);
        }
        // While it waits, the last one that has closed still counts.
        const dps = safety(circleAt(f, wait), p.x, p.z) >= 0 ? 0 : FEVER.rounds[Math.min(i, FEVER.rounds.length) - 1].dps;
        expect(feverDps(f, p, wait)).toBe(dps);
      }
    }
  }
});

test("the picture is full heat where it burns, warms near the edge, more so when the edge is coming, and is cool well inside", () => {
  const f = plan(7);
  const s = f.steps[1];
  const still = f.steps[2].from - 5 * TICK_HZ;
  const moving = f.steps[2].from + TICK_HZ;
  const at = (inside: number, t: number) => {
    const c = circleAt(f, t);
    return feverHeat(f, { x: c.x + c.r - inside, z: c.z }, t);
  };
  expect(at(-1, still)).toBe(1);
  expect(at(-1, moving)).toBe(1);
  expect(at(60, still)).toBe(0);
  expect(at(60, moving)).toBe(0);
  expect(at(4, still)).toBeCloseTo(0.35, 5);
  expect(at(4, moving)).toBeCloseTo(0.5, 5);
  expect(at(20, moving)).toBeGreaterThan(at(20, still));
  expect(feverHeat(f, s, still)).toBe(0);
});
