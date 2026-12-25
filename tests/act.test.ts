import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { NO_MARK, lensOf } from "../shared/aim.ts";
import { Loop, Pilot, cell, offer, straight, type Scene } from "../shared/act.ts";
import { BTN, newBody, stepBody, type Body } from "../shared/body.ts";
import { gap, makeRng, pitchOf, yawOf, type V3 } from "../shared/math.ts";
import { decodeInput, encodeInput } from "../shared/protocol.ts";
import { GERM, TICK_HZ } from "../shared/rules.ts";
import { ORGANS, Space, TISSUE, TUBE, type Where, type World } from "../shared/world.ts";
import { loadBody } from "../server/body-file.ts";
import type { Fighter } from "../server/fighter.ts";
import { Match } from "../server/match.ts";
import type { Nav } from "../server/nav.ts";
import { inviting, sceneOf } from "../scripts/scene.ts";

// All files run at once, and on a busy machine even loading the body can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let world: World;
let nav: Nav;
beforeAll(async () => {
  ({ world, nav } = await loadBody());
});
const LIMITS = { speed: 1, rooted: false };
const alone = (space: Space, b: Body, yaw = 0, pitch = 0): Scene => ({ space, p: b, where: b.where, eye: lensOf(b, yaw, pitch), yaw, pitch, way: null, taken: new Set(), doomed: new Set(), refuge: -1, hiding: false, spores: [], worth: () => true, busy: false });
/** Moves one germ by a tick, with these keys held and the pilot in charge. */
function swim(space: Space, b: Body, pilot: Pilot, keys = { mx: 0, mz: 1, yaw: 0, pitch: 0, buttons: 0 }): void {
  const { led: _, ...k } = pilot.drive(alone(space, b, keys.yaw, keys.pitch), b, keys);
  stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, ...k }, space, LIMITS);
}
const at = (p: V3, where: Where): Body => newBody(p.x, p.y, p.z, where);

test("one press takes a germ into a cell, from anywhere between them", () => {
  const rng = makeRng(4);
  for (const [organ, id] of ORGANS.entries()) {
    // The lungs have few cells, and many of them are behind a wall. There the server shows the way.
    if (id === "lungs") continue;
    const took: number[] = [];
    for (let n = 0; n < 40; n++) {
      const space = new Space(world);
      const b = at(nav.random(nav.tissue[organ], rng), TISSUE);
      const pilot = new Pilot(world);
      const yaw = rng() * 6.28;
      let t = 0;
      for (; t < 5 * TICK_HZ && b.where < 0; t++) {
        // Holding nothing: this has to work without any steering.
        swim(space, b, pilot, { mx: 0, mz: 0, yaw, pitch: 0, buttons: 0 });
        if (!pilot.going && inviting(pilot.offer).startsWith("cell")) pilot.press();
      }
      if (b.where >= 0) took.push(t / TICK_HZ);
    }
    took.sort((a, b) => a - b);
    console.log(`${id}: ${took.length} of 40 in a cell, half within ${took[took.length >> 1].toFixed(1)} s, slowest ${took[took.length - 1].toFixed(1)} s`);
    expect(took.length).toBeGreaterThanOrEqual(39);
  }
});

test("a cell behind something is reached as well, through a vessel if need be, even when most have burst", () => {
  const rng = makeRng(12);
  const lungs = ORGANS.indexOf("lungs");
  const took: number[] = [];
  for (let n = 0; n < 30; n++) {
    const m = quiet();
    const [me, other] = m.fighters;
    m.fever.at.forEach((_, i) => (m.fever.at[i] = 1e6 + i));
    world.data.cells.forEach((c, i) => (m.space.burst[i] = c.organ === lungs && rng() < 0.8 ? 1 : 0));
    put(me, nav.random(nav.tissue[lungs], rng));
    put(other, nav.spots[nav.tissue[0][3]]);
    const player = presser(m, me, () => true);
    let t = 0;
    for (; t < 25 * TICK_HZ && me.where < 0; t++) {
      m.receive(me, player.input());
      m.tick();
      m.immune.cells.length = 0;
    }
    if (me.where >= 0) took.push(t / TICK_HZ);
  }
  took.sort((a, b) => a - b);
  console.log(`lungs with one cell in five left: ${took.length} of 30 in a cell, half within ${took[took.length >> 1].toFixed(1)} s, slowest ${took[took.length - 1].toFixed(1)} s`);
  expect(took.length).toBe(30);
});

test("one press gets a germ out of the blood, anywhere in an organ", () => {
  const rng = makeRng(5);
  for (const [organ, id] of ORGANS.entries()) {
    const took: number[] = [];
    let tries = 0;
    while (tries < 40) {
      const p = nav.random(nav.vessels[organ], rng);
      // The first and the last stretch lie outside of the organ, with nothing around them.
      if (gap(p, { x: world.data.organs[organ].c[0], y: world.data.organs[organ].c[1], z: world.data.organs[organ].c[2] }) > world.data.organs[organ].r * 0.9) continue;
      tries++;
      const space = new Space(world);
      const b = at(p, TUBE);
      const pilot = new Pilot(world);
      let t = 0;
      for (; t < 4 * TICK_HZ && b.where === TUBE; t++) {
        swim(space, b, pilot, { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 });
        if (!pilot.going && pilot.offer?.do === "out") pilot.press();
      }
      if (b.where !== TUBE) took.push(t / TICK_HZ);
    }
    took.sort((a, b) => a - b);
    console.log(`${id}: ${took.length} of 40 out, half within ${took[took.length >> 1].toFixed(1)} s, slowest ${took[took.length - 1].toFixed(1)} s`);
    expect(took.length).toBeGreaterThanOrEqual(38);
  }
});

test("whoever does nothing but hold ahead gets out of the blood as well", () => {
  const space = new Space(world);
  const [x, y, z] = world.data.needle.to;
  const b = newBody(x, y, z, TUBE);
  const pilot = new Pilot(world);
  let t = 0;
  for (; t < 6 * TICK_HZ && b.where === TUBE; t++) swim(space, b, pilot);
  expect(b.where).not.toBe(TUBE);
  expect(t / TICK_HZ).toBeLessThan(4.5);
});

test("wherever somebody is in the blood, the button says how to get out, and does it, pressed once, never or all the time", () => {
  const rng = makeRng(6);
  const spots = [...nav.trunk, ...ORGANS.flatMap((_, organ) => nav.vessels[organ])];
  const took: Record<string, number[]> = { never: [], once: [], always: [] };
  for (let n = 0; n < 150; n++) {
    const s = nav.spots[spots[Math.floor(rng() * spots.length)]];
    for (const how of ["never", "once", "always"] as const) {
      const space = new Space(world);
      // Every third time the organ burns, and the vessels around it lead out.
      const here = world.organAt(s.x, s.y, s.z);
      if (n % 3 === 0 && here >= 0) space.leaving[here] = space.shut[here] = 1;
      const b = at(s, TUBE);
      const pilot = new Pilot(world);
      let pressed = false;
      let bound = -1;
      let missing = 0;
      let t = 0;
      for (; t < 40 * TICK_HZ && b.where === TUBE; t++) {
        const f = space.flow(b, { x: 0, y: 0, z: 0 });
        swim(space, b, pilot, { mx: 0, mz: 1, yaw: yawOf(f.x, f.z), pitch: pitchOf(f.x, f.y, f.z), buttons: 0 });
        if (b.where !== TUBE) break;
        const shown = pilot.going ?? pilot.offer;
        if (t > 3 && shown?.do !== "out" && shown?.do !== "off") missing++;
        if (pilot.bound >= 0) ({ bound } = pilot);
        if (how === "always" ? t % 9 === 0 : how === "once" && !pressed && t > 8) {
          pilot.press();
          pressed = true;
        }
      }
      expect(b.where, `${how} from ${here}`).not.toBe(TUBE);
      expect(missing).toBeLessThan(4);
      // Where the screen has said, and nowhere else.
      expect(world.organAt(b.x, b.y, b.z)).toBe(bound);
      took[how].push(t / TICK_HZ);
    }
  }
  const high = (l: number[], k: number) => [...l].sort((a, b) => a - b)[Math.floor(l.length * k)];
  for (const [how, l] of Object.entries(took)) console.log(`pressed ${how}: out after ${high(l, 0.5).toFixed(1)} s, nine in ten within ${high(l, 0.9).toFixed(1)} s, slowest ${Math.max(...l).toFixed(1)} s`);
  expect(high(took.always, 0.9)).toBeLessThan(high(took.never, 0.9) * 0.85);
});

test("the button means the cell that the player looks at", () => {
  const rng = makeRng(17);
  const space = new Space(world);
  const right: Record<string, [number, number]> = { near: [0, 0], far: [0, 0] };
  for (let n = 0; n < 6000 && right.near[0] + right.far[0] < 400; n++) {
    const organ = Math.floor(rng() * ORGANS.length);
    const p = nav.random(nav.tissue[organ], rng);
    const [i] = [...nav.cellSpot.keys()].filter((c) => world.data.cells[c].organ === organ && gap(p, { x: world.data.cells[c].p[0], y: world.data.cells[c].p[1], z: world.data.cells[c].p[2] }) < 48).sort(() => rng() - 0.5);
    if (i === undefined || !straight(space, p, i)) continue;
    const [x, y, z] = world.data.cells[i].p;
    let view = { yaw: yawOf(x - p.x, z - p.z), pitch: pitchOf(x - p.x, y - p.y, z - p.z) };
    for (let k = 0; k < 12; k++) {
      const eye = lensOf({ ...p, where: TISSUE }, view.yaw, view.pitch);
      view = { yaw: yawOf(x - eye.x, z - eye.z), pitch: pitchOf(x - eye.x, y - eye.y, z - eye.z) };
    }
    const b = at(p, TISSUE);
    const a = offer(alone(space, b, view.yaw, view.pitch), null);
    const far = world.cellDistance(i, p.x, p.y, p.z) > 20 ? right.far : right.near;
    far[0]++;
    // Another one may stand before it.
    if (a?.do === "enter" && (a.cell === i || world.cellDistance(a.cell, p.x, p.y, p.z) < world.cellDistance(i, p.x, p.y, p.z))) far[1]++;
  }
  console.log(`looked at a cell, and the button meant it or one before it: near ${((100 * right.near[1]) / right.near[0]).toFixed(0)}% of ${right.near[0]}, far ${((100 * right.far[1]) / right.far[0]).toFixed(0)}% of ${right.far[0]}`);
  expect(right.near[1] / right.near[0]).toBeGreaterThan(0.95);
  expect(right.far[1] / right.far[0]).toBeGreaterThan(0.95);
});

test("leaving a cell leads into the open, and into the blood only where there is nothing else", () => {
  const rng = makeRng(14);
  let blood = 0;
  let left = 0;
  for (const [cell, id] of nav.cellSpot) {
    if (cell % 4 !== 0) continue;
    const space = new Space(world);
    const b = at(nav.spots[id], cell);
    const pilot = new Pilot(world);
    const yaw = rng() * 6.28;
    for (let t = 0; t < 4 * TICK_HZ && b.where === cell; t++) {
      swim(space, b, pilot, { mx: 0, mz: 0, yaw, pitch: rng() - 0.5, buttons: 0 });
      if (!pilot.going && pilot.offer?.do === "out") pilot.press();
    }
    if (b.where === cell) continue;
    left++;
    if (b.where !== TUBE) continue;
    blood++;
    // Then at least it gets out again by itself.
    for (let t = 0; t < 8 * TICK_HZ && b.where === TUBE; t++) swim(space, b, pilot, { mx: 0, mz: 0, yaw, pitch: 0, buttons: 0 });
    expect(b.where).not.toBe(TUBE);
  }
  console.log(`${left} cells left, ${blood} of them into the blood`);
  expect(left).toBeGreaterThan(100);
  expect(blood / left).toBeLessThan(0.03);
});

test("the button never leads into a cell that a killer T cell is putting down", () => {
  const space = new Space(world);
  let led = 0;
  for (const id of nav.tissue[2].filter((_, i) => i % 9 === 0)) {
    const b = at(nav.spots[id], TISSUE);
    const s = alone(space, b);
    const first = offer(s, null);
    if (first?.do !== "enter") continue;
    led++;
    const doomed = new Set([first.cell]);
    expect(offer({ ...s, doomed }, first)).not.toMatchObject({ do: "enter", cell: first.cell });
    // Whoever is on the way there already turns round.
    const pilot = new Pilot(world);
    for (let t = 0; t < 4; t++) pilot.drive(s, b, { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 });
    pilot.press();
    pilot.drive(s, b, { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 });
    expect(pilot.going?.do).toBe("enter");
    pilot.drive({ ...s, doomed }, b, { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 });
    expect(pilot.going).toBeNull();
  }
  expect(led).toBeGreaterThan(5);
});

test("the seconds until the next stop are right, all the way, past other organs and in a hurry as well", () => {
  for (const hurry of [false, true]) {
    const rng = makeRng(9);
    const off: number[] = [];
    const still: number[] = [];
    for (let n = 0; n < 50; n++) {
      const s = nav.spots[nav.trunk[Math.floor(rng() * nav.trunk.length)]];
      const space = new Space(world);
      const b = at(s, TUBE);
      const pilot = new Pilot(world);
      pilot.travel(n % 5);
      const said: number[] = [];
      for (let t = 0; t < 45 * TICK_HZ && world.organAt(b.x, b.y, b.z) < 0; t++) {
        if (hurry && t === 8) pilot.press();
        swim(space, b, pilot, { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 });
        if (t >= 15 && pilot.stop) said.push(pilot.stop.seconds);
      }
      if (said.length < TICK_HZ) continue;
      off.push(Math.max(...said.map((x, i) => Math.abs(x - (said.length - i) / TICK_HZ))));
      // How long the same number stands on the screen.
      let run = 1;
      let most = 1;
      for (let i = 1; i < said.length; i++) {
        run = Math.ceil(said[i]) === Math.ceil(said[i - 1]) ? run + 1 : 1;
        most = Math.max(most, run);
      }
      still.push(most / TICK_HZ);
    }
    const high = (l: number[]) => l.sort((a, b) => a - b)[Math.floor(l.length * 0.9)];
    console.log(`${off.length} rides${hurry ? " in a hurry" : ""}: at its worst the countdown is off by ${high(off).toFixed(1)} s, and a number stands for ${high(still).toFixed(1)} s`);
    expect(off.length).toBeGreaterThan(25);
    expect(high(off)).toBeLessThan(1.8);
    expect(high(still)).toBeLessThan(2.2);
  }
});

test("every organ has an opening of its own on the loop, and the next one is always ahead", () => {
  const loop = new Loop(world);
  const far = ORGANS.map((_, organ) => loop.to(nav.spots[nav.trunk[0]], organ));
  expect(new Set(far.map((f) => Math.round((f as number) / 50))).size).toBe(ORGANS.length);
  expect(loop.next(nav.spots[nav.trunk[0]], () => true)?.far).toBeGreaterThan(0);
});

test("a cell keeps in whoever just swims ahead, and lets out whoever means it", () => {
  const cell = world.data.cells.findIndex((c) => c.enter && c.type !== "fatcell");
  const spot = nav.spots[nav.cellSpot.get(cell) as number];
  for (const [buttons, leaves] of [[0, false], [BTN.act, true], [BTN.dash, true]] as const) {
    const space = new Space(world);
    let out = 0;
    for (let n = 0; n < 8; n++) {
      const b = at(spot, cell);
      // The dash is pressed again and again, as somebody would who wants out.
      for (let t = 0; t < 5 * TICK_HZ && b.where === cell; t++) stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, mx: 0, mz: 1, yaw: (n / 8) * 6.28, pitch: 0, buttons: buttons === BTN.dash && t % 10 > 4 ? 0 : buttons }, space, LIMITS);
      if (b.where !== cell) out++;
    }
    if (leaves) expect(out).toBeGreaterThanOrEqual(5);
    else expect(out).toBe(0);
  }
});

test("nobody gets into the blood by accident, except out of an organ that burns", () => {
  const rng = makeRng(8);
  for (const [organ] of ORGANS.entries()) {
    let inBlood = 0;
    let burning = 0;
    for (let n = 0; n < 60; n++) {
      const p = nav.random(nav.tissue[organ], rng);
      const d = world.tube(p.x, p.y, p.z);
      if (d > 7) continue;
      const k = world.tubeNormal(p.x, p.y, p.z, { x: 0, y: 0, z: 0 });
      for (const hot of [false, true]) {
        const space = new Space(world);
        space.leaving[organ] = hot ? 1 : 0;
        const b = at(p, TISSUE);
        for (let t = 0; t < 4 * TICK_HZ && b.where === TISSUE; t++) stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, mx: 0, mz: 1, yaw: yawOf(-k.x, -k.z), pitch: pitchOf(-k.x, -k.y, -k.z), buttons: 0 }, space, LIMITS);
        if (b.where === TUBE) hot ? burning++ : inBlood++;
      }
    }
    expect(inBlood).toBe(0);
    expect(burning).toBeGreaterThan(0);
  }
});

test("a step that the server takes back is taken again, and who hides is not sent to an enemy", () => {
  const space = new Space(world);
  const spot = nav.tissue[0].map((i) => nav.spots[i]).find((p) => cell({ ...alone(space, newBody(p.x, p.y, p.z, TISSUE)) }, null, 0)?.do === "enter");
  if (!spot) throw new Error("No cell in sight anywhere");
  const b = newBody(spot.x, spot.y, spot.z, TISSUE);
  const pilot = new Pilot(world);
  const keys = { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 };
  const tick = (where: number) => pilot.drive({ ...alone(space, b), where }, b, keys);
  for (let i = 0; i < 6; i++) tick(TISSUE);
  pilot.press();
  tick(TISSUE);
  if (pilot.going?.do !== "enter") throw new Error("It should be on its way into a cell");
  const { cell: into } = pilot.going;
  tick(into);
  expect(pilot.going).toBeNull();
  tick(TISSUE);
  expect(pilot.going?.do).toBe("enter");
  // Whoever dashes out again is not taken back in.
  tick(into);
  keys.buttons = BTN.dash;
  tick(into);
  keys.buttons = 0;
  tick(TISSUE);
  expect(pilot.going).toBeNull();
  // The same with an enemy in the cell it would take: then it is another one, or none.
  const scene = { ...alone(space, b), taken: new Set([into]) };
  const safe = cell({ ...scene, hiding: true }, null, 0);
  expect(safe?.do === "enter" && safe.cell === into).toBe(false);
});

test("a way to a cell goes on into the cell, however far that still is", () => {
  // Often in the lungs: there is no cell in plain sight, so the server leads the way, and then one comes in sight.
  const space = new Space(world);
  let done = 0;
  let tried = 0;
  for (const organ of [1, 2, 4]) for (const i of nav.tissue[organ].filter((_, k) => k % 9 === 0)) {
    if (tried >= 24) break;
    const p = nav.spots[i];
    const b = newBody(p.x, p.y, p.z, TISSUE);
    const a = cell(alone(space, b), null, organ);
    if (a?.do !== "enter" || world.cellDistance(a.cell, p.x, p.y, p.z) < 38) continue;
    tried++;
    const pilot = new Pilot(world);
    const keys = { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 };
    // At first only the way is known.
    const hidden = new Set(world.data.cells.map((_, k) => k));
    const scene = (doomed: Set<number>): Scene => ({ ...alone(space, b), doomed, way: { ...a.at, to: "cell" } });
    for (let t = 0; t < 6; t++) pilot.drive(scene(hidden), b, keys);
    pilot.press();
    for (let t = 0; t < 9; t++) pilot.drive(scene(hidden), b, keys);
    for (let t = 0; t < 8 * TICK_HZ && b.where === TISSUE; t++) {
      const { led: _, ...k } = pilot.drive(scene(new Set()), b, keys);
      stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, ...k }, space, { speed: 1, rooted: false });
    }
    if (b.where >= 0) done++;
  }
  expect(tried).toBeGreaterThan(8);
  expect(done).toBe(tried);
});

test("a dash in a fight does not end in the blood", () => {
  const rng = makeRng(10);
  let near = 0;
  for (let n = 0; n < 200; n++) {
    const p = nav.random(nav.tissue[n % ORGANS.length], rng);
    if (world.tube(p.x, p.y, p.z) > 6) continue;
    near++;
    const k = world.tubeNormal(p.x, p.y, p.z, { x: 0, y: 0, z: 0 });
    const space = new Space(world);
    const b = at(p, TISSUE);
    for (let t = 0; t < 3 * TICK_HZ; t++) {
      stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, mx: 0, mz: 1, yaw: yawOf(-k.x, -k.z), pitch: pitchOf(-k.x, -k.y, -k.z), buttons: t % 10 < 5 ? BTN.dash : 0 }, space, LIMITS);
      expect(b.where).not.toBe(TUBE);
    }
  }
  expect(near).toBeGreaterThan(10);
});

test("pressing the button again never stops what it began, and swimming the other way does", () => {
  const space = new Space(world);
  const b = at(nav.spots[nav.tissue[0][20]], TISSUE);
  const pilot = new Pilot(world);
  const idle = { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 };
  for (let t = 0; t < 10 && pilot.offer?.do !== "enter"; t++) swim(space, b, pilot, idle);
  for (let t = 0; t < 4 * TICK_HZ && b.where < 0; t++) {
    // Somebody who hammers it.
    if (t % 4 === 0) pilot.press();
    swim(space, b, pilot, idle);
  }
  expect(b.where).toBeGreaterThanOrEqual(0);

  // A way that the server shows leads somewhere far off.
  for (const [to, ends] of [["cell", true], ["zone", false]] as const) {
    const far = new Pilot(world);
    const c = at(nav.spots[nav.tissue[4].find((id) => offer(alone(space, at(nav.spots[id], TISSUE)), null) === null) as number], TISSUE);
    const scene = (): Scene => ({ ...alone(space, c), way: { x: c.x + 40, y: c.y, z: c.z, to } });
    const step = (n: number, keys = idle) => {
      for (let t = 0; t < n; t++) far.drive(scene(), c, keys);
    };
    step(4);
    far.press();
    step(30);
    far.press();
    expect(far.going?.do).toBe("way");
    // Out of danger one may dodge for as long as one likes. For food nobody is taken back to where they have turned away from.
    step(40, { ...idle, mz: -1 });
    expect(far.going === null, to).toBe(ends);
  }
});

test("a press just as the button changes means what it said before", () => {
  const space = new Space(world);
  const pilot = new Pilot(world);
  const idle = { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 };
  const b = at(nav.spots[nav.tissue[0][20]], TISSUE);
  const look = (way: Scene["way"], n: number) => {
    for (let t = 0; t < n; t++) pilot.drive({ ...alone(space, b), way }, b, idle);
  };
  look(null, 6);
  expect(pilot.offer?.do).toBe("enter");
  const zone = { x: b.x + 40, y: b.y, z: b.z, to: "zone" as const };
  for (let t = 0; t < 40 && (pilot.offer?.do as string) !== "way"; t++) look(zone, 1);
  look(zone, 2);
  pilot.press();
  expect(pilot.going?.do).toBe("enter");
});

test("an organ picked on the map is where the germ ends up", () => {
  const m = quiet();
  const [me] = m.fighters;
  const player = presser(m, me, () => false);
  put(me, nav.spots[nav.tissue[0][20]]);
  const liver = ORGANS.indexOf("liver");
  player.pilot.travel(liver);
  me.goal = liver;
  // Nothing burns meanwhile.
  m.fever.at.forEach((_, i) => (m.fever.at[i] = 1e6 + i));
  let t = 0;
  for (; t < 90 * TICK_HZ && !(m.organOf(me.body) === liver && me.where === TISSUE); t++) {
    m.receive(me, player.input());
    m.tick();
  }
  console.log(`from the skin into the liver in ${(t / TICK_HZ).toFixed(0)} s`);
  expect(m.organOf(me.body)).toBe(liver);
  expect(me.where).not.toBe(TUBE);
});

test("the client's guess and the server agree to the last digit, whatever the button does", () => {
  const m = quiet();
  const [me, other] = m.fighters;
  put(me, nav.spots[nav.tissue[0][20]]);
  m.fever.at.forEach((_, i) => (m.fever.at[i] = 1e6 + i));
  const guess = { ...me.body };
  const space = new Space(world);
  const pilot = new Pilot(world);
  const kinds = new Set<string>();
  const liver = ORGANS.indexOf("liver");
  let seq = 0;
  for (let t = 0; t < 50 * TICK_HZ; t++) {
    other.health = other.maxHealth;
    // No cell bursts: that is news from the server, and nothing the client could guess.
    m.sick.clear();
    // Five seconds of going into cells and out of them again, then a journey.
    if (t === 5 * TICK_HZ) {
      pilot.travel(liver);
      me.goal = liver;
    }
    const s = { ...sceneOf(m, me), space, p: guess, where: guess.where };
    const { led: _, ...keys } = pilot.drive(s, guess, { mx: 0, mz: 1, yaw: 1 + t / 90, pitch: Math.sin(t / 50) * 0.5, buttons: 0 });
    if (t < 5 * TICK_HZ && t % 25 === 24) pilot.press();
    const input = decodeInput(encodeInput({ seq: ++seq, seenTick: m.tickNo, target: NO_MARK, ...keys }));
    if (!input) throw new Error("An input got lost");
    m.receive(me, input);
    m.tick();
    space.burst.set(m.space.burst);
    stepBody(guess, input, space, { speed: GERM.virus.speed, rooted: false });
    kinds.add(guess.where === TUBE ? "blood" : guess.where === TISSUE ? "tissue" : "cell");
    expect(gap(guess, me.body)).toBeLessThan(1e-9);
    expect(guess.where).toBe(me.where);
  }
  expect([...kinds].sort()).toEqual(["blood", "cell", "tissue"]);
  expect(world.organAt(guess.x, guess.y, guess.z)).toBe(liver);
});

test("a journey to an organ that starts to burn on the way ends somewhere else, and not in the blood for good", () => {
  const space = new Space(world);
  const liver = ORGANS.indexOf("liver");
  const b = at(nav.spots[nav.trunk[0]], TUBE);
  const pilot = new Pilot(world);
  pilot.travel(liver);
  for (let t = 0; t < 60 * TICK_HZ && b.where === TUBE; t++) {
    if (t === TICK_HZ) space.leaving[liver] = 1;
    const f = space.flow(b, { x: 0, y: 0, z: 0 });
    swim(space, b, pilot, { mx: 0, mz: 0, yaw: yawOf(f.x, f.z), pitch: pitchOf(f.x, f.y, f.z), buttons: 0 });
  }
  expect(pilot.goal).toBe(-1);
  expect(b.where).not.toBe(TUBE);
});

test("one press goes to a teammate's spore and stays until it wakes", () => {
  const m = new Match("duo", [0, 0, 1].map((team, i) => ({ name: `P${i}`, germ: "virus" as const, tint: 0, team, touch: false })), 3, world, nav);
  for (const f of m.fighters.slice(3)) {
    f.setLife("alive");
    f.setLife("dead");
  }
  m.immune.cells.length = 0;
  const [me, mate] = m.fighters;
  const spots = nav.tissue[0].map((i) => nav.spots[i]);
  const from = spots.find((a) => spots.some((b) => Math.abs(gap(a, b) - 30) < 2 && m.space.reach(TISSUE, a, b, 1) >= 1)) as V3;
  const to = spots.find((b) => Math.abs(gap(from, b) - 30) < 2 && m.space.reach(TISSUE, from, b, 1) >= 1) as V3;
  put(me, from);
  put(mate, to);
  mate.setLife("spore");
  mate.sporeTick = m.tickNo;
  mate.sporeHealth = 50;
  const player = presser(m, me, () => true);
  let t = 0;
  for (; t < 12 * TICK_HZ && mate.life === "spore"; t++) {
    m.receive(me, player.input());
    m.tick();
  }
  expect(mate.life).toBe("alive");
  expect(t / TICK_HZ).toBeLessThan(8);
});

test("the button alone is enough to get through a whole match", () => {
  let cells = 0;
  const lives: number[] = [];
  for (let seed = 1; seed <= 8; seed++) {
    const m = quiet(seed);
    const [me, other] = m.fighters;
    const player = presser(m, me, () => true);
    // The other one keeps the match going, and nothing can hurt it.
    let end = 0;
    while (me.life !== "dead" && m.tickNo < m.fever.endTick) {
      other.health = other.maxHealth;
      m.receive(me, player.input());
      m.tick();
      m.immune.cells.length = 0;
      end = m.tickNo;
    }
    lives.push(Math.round((end - m.emptyTick) / TICK_HZ));
    cells += me.infected;
  }
  console.log(`lived ${lives.join(", ")} s with nothing but the button, ${(cells / 8).toFixed(0)} cells each`);
  // Until the last circle is as small as it gets, through every organ that has burned on the way.
  expect(lives.filter((s) => s > 190).length).toBeGreaterThanOrEqual(7);
  expect(cells / 8).toBeGreaterThan(12);
});

/** Two people, no bots, no immune cells. */
function quiet(seed = 3): Match {
  const m = new Match("solo", [0, 1].map((team) => ({ name: `P${team}`, germ: "virus" as const, tint: 0, team, touch: false })), seed, world, nav);
  for (const f of m.fighters.slice(2)) {
    f.setLife("alive");
    f.setLife("dead");
  }
  m.immune.cells.length = 0;
  return m;
}
function put(f: Fighter, p: V3): void {
  f.setLife("alive");
  f.body = newBody(p.x, p.y, p.z, TISSUE);
}
/** Somebody who never steers. They press the button when it lights up, a third of a second late. */
function presser(m: Match, f: Fighter, presses: () => boolean) {
  const pilot = new Pilot(world);
  let lit = 0;
  let seq = 0;
  return {
    pilot,
    input() {
      const s = sceneOf(m, f);
      const { led: _, ...keys } = f.life === "alive" ? pilot.drive(s, f.body, { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 }) : { led: false, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 };
      const show = f.life === "alive" && !pilot.going && !(f.where >= 0 && pilot.offer?.do === "out") ? inviting(pilot.offer) : "";
      lit = show ? lit + 1 : 0;
      if (lit > 10 && presses()) {
        pilot.press();
        lit = 0;
      }
      return { ...keys, seq: ++seq, seenTick: m.tickNo, target: NO_MARK };
    },
  };
}
