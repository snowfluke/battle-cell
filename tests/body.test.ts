import { expect, setDefaultTimeout, test } from "bun:test";
import { NO_MARK } from "../shared/aim.ts";
import { BODY_R, BTN, newBody, stepBody, swimKeys, type Input } from "../shared/body.ts";
import { lookDir, makeRng } from "../shared/math.ts";
import { Space, TISSUE, TUBE, World, type WorldData } from "../shared/world.ts";

// All files run at once, and on a busy machine even loading the body can take longer than the usual five seconds.
setDefaultTimeout(40_000);

const world = new World((await Bun.file(process.env.WORLD_DIR ? `${process.env.WORLD_DIR}/world.json` : new URL("../public/world/world.json", import.meta.url)).json()) as WorldData);
const LIMITS = { speed: 1, rooted: false };
const still = (over: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: 0, target: NO_MARK, ...over });

test("random swimmers never end up in a wall, and see every kind of place", () => {
  const space = new Space(world);
  const rng = makeRng(7);
  const seen = { tube: 0, tissue: 0, cell: 0, crossings: 0 };
  let worst = 0;
  const [nx, ny, nz] = world.data.needle.to;
  const organs = world.data.organs.filter((o) => o.r > 1);
  /** Every other swimmer starts between the cells of some organ, the rest in the vein under the bite. */
  const start = (n: number) => {
    if (n % 2 === 0) return newBody(nx, ny, nz, TUBE);
    const o = organs[(n >> 1) % organs.length];
    for (;;) {
      const p = { x: o.c[0] + (rng() * 2 - 1) * o.r, y: o.c[1] + (rng() * 2 - 1) * o.r, z: o.c[2] + (rng() * 2 - 1) * o.r };
      if (space.clearance(TISSUE, p.x, p.y, p.z) > BODY_R) return newBody(p.x, p.y, p.z, TISSUE);
    }
  };
  for (let n = 0; n < 60; n++) {
    const b = start(n);
    let input = still();
    let last = b.where;
    for (let t = 0; t < 1200; t++) {
      if (t % 20 === 0) {
        input = still({
          mz: rng() < 0.85 ? 1 : 0, mx: rng() * 2 - 1, yaw: rng() < 0.4 ? rng() * 6.28 : input.yaw, pitch: rng() < 0.4 ? rng() * 2.4 - 1.2 : input.pitch, buttons: rng() < 0.15 ? BTN.dash : rng() < 0.15 ? BTN.act : 0,
        });
      }
      stepBody(b, input, space, LIMITS);
      if (b.crossT > 0) continue;
      if (b.where !== last) seen.crossings++;
      last = b.where;
      const free = space.clearance(b.where, b.x, b.y, b.z);
      worst = Math.max(worst, BODY_R - free);
      expect(Number.isFinite(b.x + b.y + b.z)).toBe(true);
      // Two cells pressed together can pinch a swimmer a little. More than its own radius means it is inside something.
      expect(free).toBeGreaterThan(-0.05);
      seen[b.where === TUBE ? "tube" : b.where === TISSUE ? "tissue" : "cell"]++;
    }
  }
  console.log(`deepest pinch ${worst.toFixed(2)}, ticks spent`, seen);
  expect(Math.min(seen.tube, seen.tissue, seen.cell)).toBeGreaterThan(2000);
  expect(seen.crossings).toBeGreaterThan(50);
});

test("the keys lead where they should, however steep the view", () => {
  const rng = makeRng(15);
  for (let n = 0; n < 2000; n++) {
    const [a, b] = [rng() * 6.28, Math.asin(rng() * 2 - 1)];
    const d = lookDir(a, b);
    const [yaw, pitch] = [rng() * 6.28, (rng() * 2 - 1) * 1.35];
    const k = swimKeys(d.x, d.y, d.z, yaw, pitch);
    const f = lookDir(yaw, pitch);
    // The same sum as in stepBody.
    const w = { x: f.x * k.mz + Math.cos(yaw) * k.mx, y: f.y * k.mz + k.up, z: f.z * k.mz - Math.sin(yaw) * k.mx };
    const l = Math.hypot(w.x, w.y, w.z);
    expect((w.x * d.x + w.y * d.y + w.z * d.z) / l).toBeCloseTo(1, 6);
    expect(l).toBeGreaterThan(0.2);
    expect(Math.max(Math.abs(k.mx), Math.abs(k.mz), Math.abs(k.up))).toBeLessThanOrEqual(1 + 1e-9);
  }
});

test("the blood carries whatever drifts into an organ back out of it", () => {
  const space = new Space(world);
  for (const o of world.data.organs) {
    const b = newBody(...o.mouth, TUBE);
    let been = false;
    let t = 0;
    for (; t < 30 * 75; t++) {
      stepBody(b, still(), space, LIMITS);
      const inside = world.organAt(b.x, b.y, b.z) >= 0;
      been ||= inside;
      if (been && !inside) break;
    }
    console.log(`${o.id}: ${(t / 30).toFixed(0)} s`);
    expect(been && t < 30 * 75).toBe(true);
  }
});
