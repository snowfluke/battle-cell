import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { NO_MARK } from "../shared/aim.ts";
import { BODY_R, BTN, DASH_SECONDS, newBody, runKeys, stepBody, type Body, type Input } from "../shared/body.ts";
import { glideTo, planFlight, riderAt } from "../shared/flight.ts";
import { GRID, OPEN, Space } from "../shared/land.ts";
import { lookDir, makeRng, type Rng, type V3 } from "../shared/math.ts";
import { TICK_HZ } from "../shared/rules.ts";
import type { Ground } from "../server/ground.ts";
import { loadLand } from "../server/land-file.ts";

// All files run at once, and on a busy machine even loading the land can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let ground: Ground;
beforeAll(async () => {
  ground = await loadLand();
});

const LIMITS = { speed: 1, rooted: false };
const still = (over: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: 0, target: NO_MARK, ...over });
const standing = (x: number, z: number): Body => Object.assign(newBody(x, ground.land.floor(x, z) + BODY_R, z), { ground: true });
/** Somebody on the way down, this far over the ground. */
const falling = (x: number, z: number, high: number): Body => Object.assign(newBody(x, ground.land.floor(x, z) + high, z), { glide: true });
const fits = (x: number, z: number) => new Space(ground.land).clearance(OPEN, x, ground.land.floor(x, z) + BODY_R + 0.05, z) > BODY_R - 0.02;
/** The way a germ looks who faces a point. */
const yawTo = (from: V3, x: number, z: number) => Math.atan2(-(x - from.x), -(z - from.z));
const toFloat = (p: number[], i: number) => ({ x: p[i], z: p[i + 2], half: p[i + 3] });
/** Every `step`th point of every river. */
const riverPoints = (step: number) => ground.land.data.rivers.flatMap(({ pts }) => Array.from({ length: Math.ceil(pts.length / 5 / step) }, (_, i) => toFloat(pts, i * step * 5)));

/** Keys and buttons that somebody mashes. */
function mash(rng: Rng, last: Input): Input {
  return still({
    mz: rng() < 0.85 ? 1 : rng() * 2 - 1, mx: rng() * 2 - 1, yaw: rng() < 0.3 ? rng() * 6.28 : last.yaw, pitch: rng() * 2.6 - 1.3,
    buttons: (rng() < 0.3 ? BTN.dash : 0) | (rng() < 0.4 ? BTN.jump : 0) | (rng() < 0.2 ? BTN.act : 0),
  });
}

test("random runners, jumpers and gliders never end up inside something, under the ground or beyond the skin, whatever they press", () => {
  const { land } = ground;
  const space = new Space(land);
  const seen = { open: 0, cell: 0, air: 0, ground: 0, wet: 0, glide: 0, crossings: 0, outside: 0 };
  const rivers = riverPoints(7);
  let deepest = 0;
  for (let n = 0; n < 240; n++) {
    const rng = makeRng(n + 1);
    let b: Body;
    if (n % 4 === 0) {
      // Out of the needle, wherever it is: most of its way begins beyond the body.
      const f = planFlight(rng);
      const p = riderAt(f, rng(), n % 24);
      b = Object.assign(newBody(p.x, p.y, p.z), { glide: true });
    } else if (n % 4 === 1) {
      const p = rivers[Math.floor(rng() * rivers.length)];
      b = standing(p.x, p.z);
      space.settle(OPEN, b, BODY_R, 20);
    } else {
      const p = ground.random(rng);
      b = standing(p.x, p.z);
      space.settle(OPEN, b, BODY_R, 20);
    }
    let input = still({ mz: 1, yaw: rng() * 6.28 });
    let last = b.where;
    for (let t = 0; t < 900; t++) {
      if (t % 15 === 0) input = mash(rng, input);
      else if (rng() < 0.2) input = { ...input, buttons: input.buttons ^ BTN.jump };
      const [x, z] = [b.x, b.z];
      stepBody(b, input, space, { speed: 1.12, rooted: t % 301 > 290 });
      // Nobody is thrown across the map, whatever happens to them.
      expect(Math.hypot(b.x - x, b.z - z), `germ ${n}, tick ${t}, at ${x.toFixed(0)},${z.toFixed(0)}`).toBeLessThan(5);
      if (b.crossT > 0) continue;
      if (b.where !== last) seen.crossings++;
      last = b.where;
      expect(Number.isFinite(b.x + b.y + b.z)).toBe(true);
      const edge = land.edge(b.x, b.z);
      // On the way down one may cross a gap between an arm and the chest, high up.
      if (b.glide && edge < 5) {
        seen.outside++;
        expect(b.y, `germ ${n}, tick ${t}: low, and beyond the skin`).toBeGreaterThan(48);
        expect(Math.max(Math.abs(b.x) - 600, Math.abs(b.z) - 1000), `germ ${n}, tick ${t}: off the map`).toBeLessThan(12);
        continue;
      }
      expect(edge, `germ ${n}, tick ${t}: beyond the skin`).toBeGreaterThan(b.glide ? 3 : 4.5);
      expect(land.floor(b.x, b.z) + BODY_R - b.y, `germ ${n}, tick ${t}: under the ground`).toBeLessThan(0.1);
      const free = space.clearance(b.where, b.x, b.y, b.z);
      deepest = Math.max(deepest, BODY_R - free);
      expect(free, `germ ${n}, tick ${t}: inside something at ${b.x.toFixed(1)},${b.z.toFixed(1)}`).toBeGreaterThan(-0.05);
      seen[b.where === OPEN ? "open" : "cell"]++;
      if (b.glide) seen.glide++;
      else if (!b.ground) seen.air++;
      else {
        seen.ground++;
        if (land.wet(b.x, b.z)) seen.wet++;
      }
    }
  }
  console.log(`deepest pinch ${deepest.toFixed(2)}, ticks spent`, seen);
  expect(Math.min(seen.open, seen.cell, seen.air, seen.ground, seen.wet, seen.glide)).toBeGreaterThan(5000);
  expect(seen.crossings).toBeGreaterThan(200);
});

test("the keys lead where they should, however the view is turned", () => {
  const rng = makeRng(15);
  for (let n = 0; n < 2000; n++) {
    const [a, yaw] = [rng() * 6.28, rng() * 6.28];
    const d = lookDir(a, 0);
    const k = runKeys(d.x, d.z, yaw);
    // The same sum as in stepBody.
    const w = { x: -Math.sin(yaw) * k.mz + Math.cos(yaw) * k.mx, z: -Math.cos(yaw) * k.mz - Math.sin(yaw) * k.mx };
    const l = Math.hypot(w.x, w.z);
    expect((w.x * d.x + w.z * d.z) / l).toBeCloseTo(1, 6);
    expect(l).toBeGreaterThan(0.99);
    expect(Math.max(Math.abs(k.mx), Math.abs(k.mz))).toBeLessThanOrEqual(1 + 1e-9);
  }
});

/** A dry, level spot with nothing near. */
function level(): V3 {
  const { land } = ground;
  const space = new Space(land);
  for (const o of ground.ways.points()) {
    const [x, z] = ground.ways.at(o);
    if (land.wet(x, z)) continue;
    const y = land.floor(x, z);
    if (Math.hypot(land.gx, land.gz) < 0.05 && space.clearance(OPEN, x, y + 6, z) > 5) return { x, y, z };
  }
  throw new Error("Nowhere is level");
}

test("a jump gets three units high, once for each press", () => {
  const space = new Space(ground.land);
  const p = level();
  const b = standing(p.x, p.z);
  let top = 0;
  let jumps = 0;
  for (let t = 0; t < 3 * TICK_HZ; t++) {
    const was = b.ground;
    stepBody(b, still({ buttons: BTN.jump }), space, LIMITS);
    if (was && !b.ground) jumps++;
    top = Math.max(top, b.y - BODY_R - p.y);
  }
  expect(jumps).toBe(1);
  expect(top).toBeGreaterThan(2.9);
  expect(top).toBeLessThan(3.6);
  expect(b.ground).toBe(true);
});

test("whoever rests on a rib, a hair or a cell can jump off it at every press", () => {
  const { land } = ground;
  const space = new Space(land);
  const rng = makeRng(8);
  let stood = 0;
  for (let n = 0; n < 160; n++) {
    const [x, z, high] = n % 2 === 0 ? [land.data.cells[n].p[0], land.data.cells[n].p[2], 40] : [land.solids[n * 3].x, land.solids[n * 3].z, land.solids[n * 3].y1 - land.floor(land.solids[n * 3].x, land.solids[n * 3].z) + 4];
    const b = Object.assign(newBody(x, land.floor(x, z) + high, z), { ground: false });
    for (let t = 0; t < 3 * TICK_HZ && !b.ground; t++) stepBody(b, still(), space, LIMITS);
    for (let t = 0; t < 10; t++) stepBody(b, still(), space, LIMITS);
    // It may have rolled off the top.
    if (!b.ground || b.y - BODY_R - land.floor(b.x, b.z) < 2) continue;
    stood++;
    for (let t = 0; t < 12 + Math.floor(rng() * 5); t++) {
      stepBody(b, still(), space, LIMITS);
      expect(b.ground, `${n} is still standing after ${t} ticks`).toBe(true);
    }
    stepBody(b, still({ buttons: BTN.jump }), space, LIMITS);
    expect(b.vy, `${n} jumps`).toBeGreaterThan(8);
  }
  expect(stood).toBeGreaterThan(80);
});

test("a globe of fat throws whoever comes down on it eleven units high", () => {
  const space = new Space(ground.land);
  let tried = 0;
  for (const s of ground.land.solids) {
    if (!s.bouncy || !s.dome || ground.land.edge(s.x, s.z) < 8) continue;
    const b = Object.assign(newBody(s.x, s.y1 + BODY_R + 6, s.z), { glide: true });
    let thrown = false;
    let top = 0;
    for (let t = 0; t < 2 * TICK_HZ; t++) {
      stepBody(b, still(), space, LIMITS);
      thrown ||= b.vy > 25;
      if (thrown) top = Math.max(top, b.y - BODY_R - s.y1);
    }
    // Another one may stand higher right beside it.
    if (!thrown) continue;
    tried++;
    expect(top, `globe at ${s.x},${s.z}`).toBeGreaterThan(9);
    expect(top).toBeLessThan(14);
  }
  console.log(`${tried} globes of fat tried`);
  expect(tried).toBeGreaterThan(50);
});

/** Comes down, holding these keys, and then takes a walk. Throws when there is no standing or walking where it has come to. Whoever flies off the map on purpose takes longest. */
function comesDown(b: Body, keys: Input, what: string): void {
  const { land } = ground;
  const space = new Space(land);
  let t = 0;
  for (; t < 26 * TICK_HZ && b.glide; t++) stepBody(b, keys, space, LIMITS);
  expect(b.glide, `${what}: still in the air`).toBe(false);
  // Whoever lands on a globe of fat is thrown up a few times, and gets off it by steering.
  for (t = 0; t < 8 * TICK_HZ && !b.ground; t++) stepBody(b, still({ mz: t > TICK_HZ ? 1 : 0, yaw: keys.yaw + Math.floor(t / (2 * TICK_HZ)) * 1.6 }), space, LIMITS);
  expect(b.ground, `${what}: nothing to stand on`).toBe(true);
  expect(land.edge(b.x, b.z), what).toBeGreaterThan(4.5);
  expect(land.floor(b.x, b.z) + BODY_R - b.y, what).toBeLessThan(0.1);
  expect(space.clearance(b.where, b.x, b.y, b.z), what).toBeGreaterThan(-0.05);
  let furthest = 0;
  for (let k = 0; k < 8 && furthest < 8; k++) {
    const c = { ...b };
    for (let i = 0; i < 1.5 * TICK_HZ; i++) stepBody(c, still({ mz: 1, yaw: (k / 8) * 6.28, buttons: i % 30 < 15 ? BTN.jump : 0 }), space, LIMITS);
    furthest = Math.max(furthest, Math.hypot(c.x - b.x, c.z - b.z));
  }
  expect(furthest, `${what}: cannot get away from ${b.x.toFixed(0)},${b.z.toFixed(0)}`).toBeGreaterThan(8);
}

test("the glide reaches the ground from everywhere along every flight, and lands on something one can stand and walk on", () => {
  const rng = makeRng(31);
  for (let n = 0; n < 300; n++) {
    const f = planFlight(rng);
    // Both ends of the way, and anywhere between.
    const k = n % 5 === 0 ? 0 : n % 5 === 1 ? 1 : rng();
    const p = riderAt(f, k, n % 24);
    const b = Object.assign(newBody(p.x, p.y, p.z), { glide: true });
    // Some steer, some dive, some let go of everything.
    const keys = still({ yaw: rng() * 6.28, mz: n % 3 === 0 ? 0 : 1, pitch: n % 2 === 0 ? -1.3 : -0.3 });
    comesDown(b, keys, `flight ${n} left at ${k.toFixed(2)}`);
  }
});

test("whoever has marked a spot and lets go of the keys comes down on it", () => {
  const { land } = ground;
  const space = new Space(land);
  const rng = makeRng(17);
  let slow = 0;
  for (let n = 0; n < 200; n++) {
    const p = riderAt(planFlight(rng), rng(), n % 24);
    const spot = ground.random(rng);
    // As far as one can fly from up there.
    if (Math.hypot(spot.x - p.x, spot.z - p.z) > 480) continue;
    const b = Object.assign(newBody(p.x, p.y, p.z), { glide: true });
    let t = 0;
    for (; b.glide && t < 25 * TICK_HZ; t++) stepBody(b, still(glideTo(b, spot)), space, LIMITS);
    expect(b.glide).toBe(false);
    // Beside it, if something stands there.
    expect(Math.hypot(b.x - spot.x, b.z - spot.z), `${n}: ${p.x},${p.z} to ${spot.x},${spot.z}`).toBeLessThan(14);
    slow = Math.max(slow, t / TICK_HZ);
  }
  expect(slow).toBeLessThan(16);
});

test("coming down on a cell, on anything that stands around, in a river, in a lake or at the rim of the body is coming down too", () => {
  const { land } = ground;
  const rng = makeRng(32);
  const drop = (x: number, z: number, what: string) => comesDown(falling(x, z, 45), still({ yaw: rng() * 6.28, pitch: -0.4 }), what);
  for (const [i, c] of land.data.cells.entries()) drop(c.p[0], c.p[2], `cell ${i}`);
  for (const [i, s] of land.solids.entries()) if (i % 3 === 0 && land.edge(s.x, s.z) > 6) drop(s.x, s.z, `solid ${i} at ${s.x},${s.z}`);
  for (const p of riverPoints(9)) drop(p.x, p.z, `river at ${p.x.toFixed(0)},${p.z.toFixed(0)}`);
  let lakes = 0;
  let rim = 0;
  for (let j = 0; j < GRID.nz; j += 3) for (let i = 0; i < GRID.nx; i += 3) {
    const [x, z] = [GRID.x0 + i * GRID.step, GRID.z0 + j * GRID.step];
    const flow = land.flow(x, z, { x: 0, y: 0, z: 0 });
    if (land.wet(x, z) && flow.x === 0 && flow.z === 0 && land.edge(x, z) > 6) {
      lakes++;
      drop(x, z, `lake at ${x},${z}`);
    }
    const e = land.edge(x, z);
    if (e > 1 && e < 7 && (i + j) % 12 === 0) {
      rim++;
      drop(x, z, `rim at ${x},${z}`);
    }
  }
  expect(lakes).toBeGreaterThan(50);
  expect(rim).toBeGreaterThan(50);
});

test("a river carries somebody who does nothing", () => {
  const space = new Space(ground.land);
  const far: number[] = [];
  let tried = 0;
  for (const p of riverPoints(2)) {
    const b = standing(p.x, p.z);
    const flow = ground.land.flow(p.x, p.z, { x: 0, y: 0, z: 0 });
    if (!ground.land.wet(p.x, p.z) || Math.hypot(flow.x, flow.z) < 6 || !fits(p.x, p.z)) continue;
    tried++;
    const from = { ...b };
    for (let t = 0; t < TICK_HZ; t++) stepBody(b, still(), space, LIMITS);
    expect((b.x - from.x) * flow.x + (b.z - from.z) * flow.z, `in the river at ${p.x.toFixed(0)},${p.z.toFixed(0)}`).toBeGreaterThan(5 * Math.hypot(flow.x, flow.z));
    for (let t = 0; t < 4 * TICK_HZ; t++) stepBody(b, still(), space, LIMITS);
    far.push(Math.hypot(b.x - from.x, b.z - from.z));
  }
  far.sort((a, b) => a - b);
  console.log(`${tried} places in the rivers: carried ${far[far.length >> 1].toFixed(0)} units in five seconds, one in ten only ${far[Math.floor(far.length / 10)].toFixed(0)}`);
  expect(tried).toBeGreaterThan(200);
  expect(far[far.length >> 1]).toBeGreaterThan(45);
});

test("crossing a river is possible from every bank", () => {
  const { land, ways } = ground;
  const space = new Space(land);
  const main = new Set(ways.points());
  const onFoot = (x: number, z: number) => {
    const o = ways.nearest(x, z);
    return o >= 0 && main.has(o) && Math.hypot(ways.at(o)[0] - x, ways.at(o)[1] - z) < 3;
  };
  const times: number[] = [];
  for (const { pts } of land.data.rivers) for (let i = 5; i + 9 < pts.length; i += 20) {
    const [x, , z, half] = pts.slice(i, i + 4);
    const l = Math.hypot(pts[i + 5] - x, pts[i + 7] - z) || 1;
    const [tx, tz] = [(pts[i + 5] - x) / l, (pts[i + 7] - z) / l];
    /** The first dry spot on one side where one can stand. Where the river runs along the rim of the body there is none. */
    const bank = (side: number): V3 | null => {
      for (let d = half + 2; d < half + 22; d++) {
        const [px, pz] = [x - tz * side * d, z + tx * side * d];
        if (!land.wet(px, pz) && fits(px, pz) && onFoot(px, pz)) return standing(px, pz);
      }
      return null;
    };
    const [left, right] = [bank(1), bank(-1)];
    if (!left || !right) continue;
    for (const [from, to] of [[left, right], [right, left]]) {
      const b = standing(from.x, from.z);
      let t = 0;
      // Holding against the stream, as the one button does. The slowest germ that there is.
      for (; t < 10 * TICK_HZ && Math.hypot(to.x - b.x, to.z - b.z) >= 3; t++) {
        const d = ways.toward(b, to.x, to.z);
        stepBody(b, still(runKeys(d.x, d.z, 0)), space, { speed: 0.95, rooted: false });
      }
      expect(Math.hypot(to.x - b.x, to.z - b.z), `from ${from.x.toFixed(0)},${from.z.toFixed(0)} to ${to.x.toFixed(0)},${to.z.toFixed(0)}`).toBeLessThan(3);
      times.push(t / TICK_HZ);
    }
  }
  console.log(`${times.length} crossings, the slowest ${Math.max(...times).toFixed(1)} s`);
  expect(times.length).toBeGreaterThan(250);
});

/** Spots from which one runs straight at a cell, a few units off its membrane. */
function around(cell: number, far = 4): { b: Body; yaw: number }[] {
  const c = ground.land.data.cells[cell];
  const out: { b: Body; yaw: number }[] = [];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * 6.28;
    const [x, z] = [c.p[0] + Math.cos(a) * (c.r[0] + far), c.p[2] + Math.sin(a) * (c.r[0] + far)];
    if (!fits(x, z)) continue;
    const b = standing(x, z);
    out.push({ b, yaw: yawTo(b, c.p[0], c.p[2]) });
  }
  return out;
}

test("nobody gets into a cell by accident, not even with a jump or a dash, and whoever means it does", () => {
  const space = new Space(ground.land);
  let tried = 0;
  let meant = 0;
  for (let cell = 0; cell < ground.land.data.cells.length; cell += 2) for (const { b: from, yaw } of around(cell)) {
    tried++;
    const b = { ...from };
    for (let t = 0; t < TICK_HZ; t++) {
      const buttons = (t % 12 < 6 ? BTN.dash : 0) | (t % 20 < 10 ? BTN.jump : 0);
      stepBody(b, still({ mz: 1, yaw, buttons }), space, LIMITS);
      expect([b.where, b.crossT], `cell ${cell}`).toEqual([OPEN, 0]);
    }
    const c = { ...from };
    for (let t = 0; t < 1.5 * TICK_HZ && c.where === OPEN; t++) stepBody(c, still({ mz: 1, yaw, buttons: BTN.act }), space, LIMITS);
    if (c.where >= 0) meant++;
  }
  console.log(`${meant} of ${tried} runs at a cell with the button went in`);
  expect(tried).toBeGreaterThan(600);
  // Some runs are stopped by a slope or by something else that stands in the way.
  expect(meant / tried).toBeGreaterThan(0.8);
});

test("whoever stands on top of a cell gets in from there", () => {
  const space = new Space(ground.land);
  let stood = 0;
  for (const [cell, c] of ground.land.data.cells.entries()) {
    const b = falling(c.p[0] + c.r[0] * 0.1, c.p[2] + c.r[2] * 0.1, 45);
    for (let t = 0; t < 6 * TICK_HZ && b.glide; t++) stepBody(b, still({ pitch: -1.4 }), space, LIMITS);
    if (b.y - BODY_R - ground.land.floor(b.x, b.z) < 1) continue;
    stood++;
    for (let t = 0; t < TICK_HZ && b.where === OPEN; t++) stepBody(b, still({ buttons: BTN.act }), space, LIMITS);
    expect(b.where, `on top of cell ${cell}`).toBeGreaterThanOrEqual(0);
  }
  expect(stood).toBeGreaterThan(350);
});

test("a cell keeps in whoever just runs ahead or jumps, and lets out whoever means it", () => {
  const space = new Space(ground.land);
  for (let cell = 0; cell < ground.land.data.cells.length; cell += 13) {
    const [x, , z] = ground.land.data.cells[cell].p;
    for (const [buttons, leaves] of [[0, false], [BTN.jump, false], [BTN.act, true], [BTN.dash, true]] as const) {
      let out = 0;
      for (let n = 0; n < 8; n++) {
        const b = Object.assign(standing(x, z), { where: cell });
        // The dash is pressed again and again, as somebody would who wants out.
        for (let t = 0; t < 5 * TICK_HZ && b.where === cell; t++) stepBody(b, still({ mz: 1, yaw: (n / 8) * 6.28, buttons: t % 75 > 4 && buttons !== BTN.act ? 0 : buttons }), space, LIMITS);
        if (b.where !== cell) out++;
      }
      if (leaves) expect(out, `cell ${cell}, button ${buttons}`).toBeGreaterThanOrEqual(5);
      else expect(out, `cell ${cell}, button ${buttons}`).toBe(0);
    }
  }
});

test("a dash covers ground and then has to rest", () => {
  const space = new Space(ground.land);
  const p = level();
  const b = standing(p.x, p.z);
  stepBody(b, still({ buttons: BTN.dash }), space, LIMITS);
  expect(b.dashT).toBeGreaterThan(0);
  for (let t = 0; t < DASH_SECONDS * TICK_HZ + 1; t++) stepBody(b, still(), space, LIMITS);
  expect(Math.hypot(b.x - p.x, b.z - p.z)).toBeGreaterThan(5);
  stepBody(b, still({ buttons: BTN.dash }), space, LIMITS);
  expect(b.dashT).toBe(0);
});
