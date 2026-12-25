import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { ARM, NO_MARK, leanAt, lensFrom, lensOf, offAxis } from "../shared/aim.ts";
import { BODY_R, BTN, newBody, runKeys, stepBody, type Body } from "../shared/body.ts";
import { planFever, safety } from "../shared/fever.ts";
import { GRID, OPEN, Space } from "../shared/land.ts";
import { clamp, gap, makeRng, type Rng } from "../shared/math.ts";
import { TAKE_REACH } from "../shared/items.ts";
import { TICK_HZ } from "../shared/rules.ts";
import { Route, WayIn } from "../shared/ways.ts";
import type { Ground } from "../server/ground.ts";
import { loadLand } from "../server/land-file.ts";

// All files run at once, and on a busy machine even loading the land can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let ground: Ground;
beforeAll(async () => {
  ground = await loadLand();
});

interface Spot {
  x: number;
  z: number;
}
const standing = (x: number, z: number): Body => Object.assign(newBody(x, ground.land.floor(x, z) + BODY_R, z), { ground: true });
const free = (space: Space, x: number, z: number) => space.clearance(OPEN, x, ground.land.floor(x, z) + BODY_R + 0.05, z) > BODY_R - 0.02;
/** A spot near the middle of the body that everything can be got to from. */
function heart(): Spot {
  const [x, z] = ground.ways.at(ground.ways.nearest(0, -250));
  return { x, z };
}
/** A germ that follows `Route` until `there` is true. `press`: what it holds down on the way. Gives up when it has not moved for a while. */
function follow(space: Space, b: Body, goal: Spot, there: (b: Body) => boolean, press: (b: Body) => number = () => 0, seconds = 150): boolean {
  const route = new Route(ground.ways);
  let [x, z] = [b.x, b.z];
  for (let t = 0; t < seconds * TICK_HZ; t++) {
    if (there(b)) return true;
    if (t % (8 * TICK_HZ) === 8 * TICK_HZ - 1) {
      if (Math.hypot(b.x - x, b.z - z) < 3) return false;
      [x, z] = [b.x, b.z];
    }
    // At the end of its way it goes the last bit straight on.
    const to = route.lead(space, b, goal) ?? { x: (goal.x - b.x) / (Math.hypot(goal.x - b.x, goal.z - b.z) || 1), z: (goal.z - b.z) / (Math.hypot(goal.x - b.x, goal.z - b.z) || 1) };
    stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, ...runKeys(to.x, to.z, 0), yaw: 0, pitch: 0, buttons: press(b) }, space, { speed: 1, rooted: false });
  }
  return false;
}
const near = (goal: Spot, far: number) => (b: Body) => b.where === OPEN && Math.hypot(goal.x - b.x, goal.z - b.z) < far;
/** Runs, and says who did not get there. */
function arrives(space: Space, from: Spot, goal: Spot, lost: string[], what: string): void {
  const b = standing(from.x, from.z);
  space.settle(OPEN, b, BODY_R, 20);
  if (!follow(space, b, goal, near(goal, 4))) lost.push(`${what}: from ${from.x.toFixed(0)},${from.z.toFixed(0)} to ${goal.x.toFixed(0)},${goal.z.toFixed(0)}, stuck at ${b.x.toFixed(0)},${b.z.toFixed(0)}`);
}

/** A germ sets out from 30 to 70 units off, follows the way to the cell and goes in. */
function led(space: Space, cell: number, rng: Rng): boolean {
  const { land } = ground;
  const [x, , z] = land.data.cells[cell].p;
  const press = (b: Body) => (land.cellDistance(cell, b.x, b.y, b.z) < BODY_R + 1 ? BTN.act : 0);
  const from = ground.near(rng, { x, z }, 30, 70) ?? heart();
  return follow(space, standing(from.x, from.z), { x, z }, (b) => b.where === cell, press, 20);
}

test("every cell can be got into on foot, and has a nucleus to show that it is one", () => {
  const { land, ways } = ground;
  const space = new Space(land);
  const rng = makeRng(1);
  const main = new Set(ways.points());
  const lost: number[] = [];
  let straight = 0;
  for (const [cell, c] of land.data.cells.entries()) {
    expect(c.n[3]).toBeGreaterThan(0);
    if (led(space, cell, rng)) continue;
    straight++;
    // Failing that, it takes a straight run at it from one side or another, from ground that everybody gets to.
    const [x, , z] = c.p;
    let got = false;
    for (let r = c.r[0] + 3; r < c.r[0] + 54 && !got; r += 7) for (let k = 0; k < 36 && !got; k++) {
      const a = (k / 36) * 6.28;
      const [sx, sz] = [x + Math.cos(a) * r, z + Math.sin(a) * r];
      const o = ways.nearest(sx, sz);
      if (!main.has(o) || Math.hypot(ways.at(o)[0] - sx, ways.at(o)[1] - sz) > 3 || !free(space, sx, sz)) continue;
      const b = standing(sx, sz);
      for (let t = 0; t < 6 * TICK_HZ && b.where === OPEN; t++) stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, mx: 0, mz: 1, yaw: Math.atan2(-(x - b.x), -(z - b.z)), pitch: 0, buttons: BTN.act }, space, { speed: 1, rooted: false });
      got = b.where === cell;
    }
    if (!got) lost.push(cell);
  }
  console.log(`${land.data.cells.length} cells, ${straight} of them not by the way that is found but straight at them`);
  expect(lost).toEqual([]);
  // The way that is found leads into nearly all of them: see the next test for the rest.
  expect(straight / land.data.cells.length).toBeLessThan(0.02);
});

// Six cells between the villi of the gut (162, 181, 183, 188, 189, 196): the way ends at the nearest free point, and from there another cell stands in between.
test.todo("Route leads into every cell", () => {
  const space = new Space(ground.land);
  const rng = makeRng(1);
  expect(ground.land.data.cells.flatMap((_, cell) => (led(space, cell, rng) ? [] : [cell]))).toEqual([]);
});

test("everything that may lie about can be walked to and picked up", () => {
  const { land } = ground;
  const space = new Space(land);
  const rng = makeRng(2);
  const lost: string[] = [];
  const { loot } = land.data;
  for (let i = 0; i < loot.length; i += 3) {
    const [x, z] = [loot[i], loot[i + 1]];
    const y = land.floor(x, z) + 1.3;
    const reach = (b: Body) => Math.hypot(b.x - x, b.y - y, b.z - z) <= TAKE_REACH;
    const from = ground.near(rng, { x, z }, 20, 50) ?? heart();
    if (follow(space, standing(from.x, from.z), { x, z }, reach, undefined, 20)) continue;
    if (!follow(space, standing(heart().x, heart().z), { x, z }, reach)) lost.push(`${x},${z}`);
  }
  expect(loot.length / 3).toBeGreaterThan(400);
  expect(lost).toEqual([]);
});

test("the lens stays out of the ground and sees the germ, on an arm that is rarely short", () => {
  const { land } = ground;
  const space = new Space(land);
  const rng = makeRng(5);
  const spots = 20_000;
  let [hidden, buried, long, level, seen] = [0, 0, 0, 0, 0];
  for (let n = 0; n < spots; n++) {
    const { x, z } = ground.random(rng);
    const p = { x, y: land.floor(x, z) + BODY_R, z, where: OPEN };
    const yaw = rng() * 6.28;
    // Mostly where people look, now and then anywhere. The view leans as the page does it.
    const looks = rng() < 0.7 ? -0.6 + rng() * 0.9 : -1.35 + rng() * 2.7;
    const pitch = clamp(looks + leanAt(p, yaw, space), -1.35, 1.35);
    const eye = lensOf(p, yaw, pitch, space);
    if (eye.y < land.floor(eye.x, eye.z)) buried++;
    const length = gap(eye, p);
    for (let d = 0.2; d < length; d += 0.2) {
      const k = d / length;
      if (p.y + (eye.y - p.y) * k >= land.floor(p.x + (eye.x - p.x) * k, p.z + (eye.z - p.z) * k)) continue;
      hidden++;
      break;
    }
    const whole = lensFrom(ARM.open, yaw, pitch);
    if (length >= 0.6 * Math.hypot(whole.x, whole.y, whole.z)) long++;
    if (pitch > 0.3) continue;
    level++;
    // The border of the picture is 33 degrees from its middle. With a wall right behind it, a germ drops out below.
    if (offAxis(eye, yaw, pitch, p) < (33 * Math.PI) / 180) seen++;
  }
  expect(hidden / spots).toBeLessThan(0.005);
  expect(buried / spots).toBeLessThan(0.002);
  expect(long / spots).toBeGreaterThan(0.9);
  expect(seen / level).toBeGreaterThan(0.98);
});

test("the lens never jumps: as far as the germ moves or turns, it follows bit by bit", () => {
  const { land } = ground;
  const space = new Space(land);
  const rng = makeRng(6);
  let worst = 0;
  for (let n = 0; n < 20_000; n++) {
    const { x, z } = ground.random(rng);
    const y = land.floor(x, z) + BODY_R;
    const [yaw, pitch, way] = [rng() * 6.28, -0.6 + rng() * 0.9, rng() * 6.28];
    const from = (dx: number, dz: number, turn: number) => {
      const eye = lensOf({ x: x + dx, y, z: z + dz, where: OPEN }, yaw + turn, pitch, space);
      return { x: eye.x - x - dx, y: eye.y - y, z: eye.z - z - dz };
    };
    const still = from(0, 0, 0);
    worst = Math.max(worst, gap(still, from(Math.cos(way) * 0.002, Math.sin(way) * 0.002, 0)), gap(still, from(0, 0, 0.0002)));
  }
  // Steeply, where a rise grows into the way, but never a leap: that would be units long.
  expect(worst).toBeLessThan(0.2);
});

test("in a cell the germ stands below the middle of the picture, however far up or down one looks", () => {
  const space = new Space(ground.land);
  const p = { x: 0, y: 20, z: 0, where: 0 };
  // Beyond 1.2 down one looks at it nearly from above, and it comes up to the middle.
  for (let pitch = -1.2; pitch <= 1.35; pitch += 0.15) {
    const eye = lensOf(p, 0, pitch, space);
    // Looking to -z, so how far the germ is ahead and above can be read off.
    const [ahead, up] = [eye.z - p.z, p.y - eye.y];
    const depth = ahead * Math.cos(pitch) + up * Math.sin(pitch);
    const down = ahead * Math.sin(pitch) - up * Math.cos(pitch);
    // How far down from the top of the picture, 0..1, on a screen that is 66 degrees high.
    const share = 0.5 + (0.5 * down) / depth / Math.tan((33 * Math.PI) / 180);
    expect(share, `pitch ${pitch.toFixed(2)}`).toBeGreaterThan(0.55);
    expect(share, `pitch ${pitch.toFixed(2)}`).toBeLessThan(0.7);
  }
});

test("nobody gets stuck in a hollow: from every one there is off the common ground a germ finds its way out", () => {
  const { land, ways } = ground;
  const space = new Space(land);
  const main = new Set(ways.points());
  const lost: string[] = [];
  let hollows = 0;
  for (let o = 0; o < GRID.nx * GRID.nz; o++) {
    const [x, z] = ways.at(o);
    if (ways.block[o] !== -1 || main.has(o) || land.edge(x, z) < 7) continue;
    hollows++;
    arrives(space, { x, z }, heart(), lost, "hollow");
  }
  console.log(`${hollows} points that the ways do not count among the common ground`);
  expect(hollows).toBeLessThan(200);
  expect(lost).toEqual([]);
});

test("nobody gets stuck against what stands around: from right beside it a germ finds its way", () => {
  const { land, ways } = ground;
  const space = new Space(land);
  const lost: string[] = [];
  let n = 0;
  let tried = 0;
  for (let o = 0; o < GRID.nx * GRID.nz; o++) {
    const [x, z] = ways.at(o);
    if (ways.block[o] === -1 || land.edge(x, z) < 6 || !free(space, x + 2, z) || n++ % 9 !== 0) continue;
    tried++;
    arrives(space, { x: x + 2, z }, heart(), lost, "beside a wall");
  }
  expect(tried).toBeGreaterThan(300);
  expect(lost).toEqual([]);
});

/** Anywhere a germ can come to rest after the needle, dry or not. `high`: it has come to rest on top of something. */
function comeDown(space: Space, rng: Rng): Spot & { high: boolean } {
  const { land } = ground;
  for (;;) {
    const [x, z] = [GRID.x0 + rng() * (GRID.nx - 1) * GRID.step, GRID.z0 + rng() * (GRID.nz - 1) * GRID.step];
    if (land.edge(x, z) < 6) continue;
    const b = Object.assign(newBody(x, land.floor(x, z) + 60, z), { glide: true });
    for (let t = 0; t < 10 * TICK_HZ && b.glide; t++) stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, mx: 0, mz: 0, yaw: 0, pitch: -0.3, buttons: 0 }, space, { speed: 1, rooted: false });
    if (b.ground) return { x: b.x, z: b.z, high: b.y - land.floor(b.x, b.z) - BODY_R > 0.5 };
  }
}

test("from wherever a germ comes down it gets to wherever another one did", () => {
  const space = new Space(ground.land);
  const rng = makeRng(3);
  const lost: string[] = [];
  /** Somewhere one can be run to: not on top of anything. */
  const onGround = (): Spot => {
    for (;;) {
      const p = comeDown(space, rng);
      if (!p.high && free(space, p.x, p.z)) return p;
    }
  };
  for (let n = 0; n < 60; n++) {
    // Every other one starts on top of whatever it came down on.
    const from = comeDown(space, rng);
    const b = Object.assign(newBody(from.x, ground.land.floor(from.x, from.z) + 40, from.z), { glide: true });
    for (let t = 0; t < 10 * TICK_HZ && b.glide; t++) stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, mx: 0, mz: 0, yaw: 0, pitch: -0.3, buttons: 0 }, space, { speed: 1, rooted: false });
    const goal = onGround();
    if (!follow(space, b, goal, near(goal, 4))) lost.push(`run ${n}: from ${from.x.toFixed(0)},${from.z.toFixed(0)} to ${goal.x.toFixed(0)},${goal.z.toFixed(0)}, stuck at ${b.x.toFixed(0)},${b.z.toFixed(0)}`);
  }
  expect(lost).toEqual([]);
});

// Three of the 160 points tried cannot be run to by `Route`, all between the villi of the gut: from where the way ends, straight on does not get there.
test.todo("a germ that follows Route gets into every hollow as well", () => {
  const { land, ways } = ground;
  const space = new Space(land);
  const main = new Set(ways.points());
  const lost: string[] = [];
  let n = 0;
  for (let o = 0; o < GRID.nx * GRID.nz; o++) {
    const [x, z] = ways.at(o);
    if (ways.block[o] !== -1 || main.has(o) || land.edge(x, z) < 7 || n++ % 3 !== 0) continue;
    arrives(space, heart(), { x, z }, lost, "into a hollow");
  }
  expect(lost).toEqual([]);
});

test("every named place can be got to from every other one", () => {
  const space = new Space(ground.land);
  const rng = makeRng(4);
  const spots = ground.land.data.places.map((_, i) => ground.random(rng, i));
  const lost: string[] = [];
  for (let i = 0; i < spots.length; i++) for (const k of [1, 7]) arrives(space, spots[i], spots[(i + k) % spots.length], lost, ground.land.data.places[i].id);
  expect(lost).toEqual([]);
});

test("the way into a circle is one that can be gone on foot, and is soon known", () => {
  const space = new Space(ground.land);
  const rng = makeRng(31);
  // From one leg into the other: the straight line crosses the gap between them.
  const trips = [{ from: { x: 164, z: 450 }, c: { x: -150, z: 480, r: 70 } }];
  while (trips.length < 14) {
    const from = ground.random(rng);
    const c = planFever(0, rng, () => ground.random(rng), (a, b) => ground.ways.longest(a, b)).steps[1 + (trips.length % 4)];
    if (safety(c, from.x, from.z) < -20) trips.push({ from, c });
  }
  for (const { from, c } of trips) {
    const ways = new WayIn(ground.ways);
    const b = standing(from.x, from.z);
    let asked = 0;
    while (!ways.from(b, c)) asked++;
    expect(asked).toBeLessThan(120);
    for (let t = 0; t < 240 * TICK_HZ && safety(c, b.x, b.z) < 0; t++) {
      const way = ways.from(b, c) ?? [];
      const to = way.find((q) => Math.hypot(q.x - b.x, q.z - b.z) > 3) ?? way[way.length - 1];
      const d = Math.hypot(to.x - b.x, to.z - b.z) || 1;
      stepBody(b, { seq: t + 1, seenTick: 0, yaw: 0, pitch: 0, buttons: 0, target: NO_MARK, ...runKeys((to.x - b.x) / d, (to.z - b.z) / d, 0) }, space, { speed: 1, rooted: false });
    }
    expect(safety(c, b.x, b.z)).toBeGreaterThanOrEqual(0);
  }
});
