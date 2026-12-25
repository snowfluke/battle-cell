import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Loop, Pilot, offer, type Scene } from "../shared/act.ts";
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
const alone = (space: Space, b: Body, yaw = 0, pitch = 0): Scene => ({ space, p: b, where: b.where, yaw, pitch, way: null, taken: new Set(), doomed: new Set(), refuge: -1, spores: [], worth: () => true, busy: false });
/** Moves one germ by a tick, with these keys held and the pilot in charge. */
function swim(space: Space, b: Body, pilot: Pilot, keys = { mx: 0, mz: 1, yaw: 0, pitch: 0, buttons: 0 }): void {
  const { led: _, ...k } = pilot.drive(alone(space, b, keys.yaw, keys.pitch), b, keys);
  stepBody(b, { seq: 0, seenTick: 0, ...k }, space, LIMITS);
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

test("who changes their mind on a journey gets out where the button says so, and never pushes against a wall with nothing behind it", () => {
  const rng = makeRng(3);
  const lungs = ORGANS.indexOf("lungs");
  let out = 0;
  let pressed = 0;
  let longest = 0;
  for (const from of ["skin", "liver", "spleen"] as const) for (let n = 0; n < 40; n++) {
    const space = new Space(world);
    const b = at(nav.random(nav.vessels[ORGANS.indexOf(from)], rng), TUBE);
    const pilot = new Pilot(world);
    pilot.travel(lungs);
    const wait = 20 + Math.floor(rng() * 120);
    let since = -1;
    let pushing = 0;
    for (let t = 0; t < 12 * TICK_HZ && b.where === TUBE && world.organAt(b.x, b.y, b.z) >= 0; t++) {
      swim(space, b, pilot, { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 });
      if (since < 0 && t > wait && pilot.offer?.do === "out") {
        pilot.press();
        since = t;
        pressed++;
      }
      pushing = since >= 0 && pilot.going?.do === "out" && pilot.offer?.do !== "out" ? pushing + 1 : 0;
      longest = Math.max(longest, pushing);
    }
    if (since >= 0 && b.where !== TUBE) out++;
  }
  console.log(`changed their mind on a journey: ${out} of ${pressed} got out, pushed in vain for ${(longest / TICK_HZ).toFixed(1)} s at most`);
  expect(pressed).toBeGreaterThan(30);
  expect(out / pressed).toBeGreaterThan(0.95);
  expect(longest / TICK_HZ).toBeLessThan(0.7);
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

test("in the great vessels a germ gets off where the screen says, and rides past when told to", () => {
  const rng = makeRng(6);
  /** Null when it was already too close to an opening to ride past it. */
  const ride = (past: boolean): boolean | null => {
    const s = nav.spots[nav.trunk[Math.floor(rng() * nav.trunk.length)]];
    const space = new Space(world);
    const b = at(s, TUBE);
    const pilot = new Pilot(world);
    let plan = -1;
    let skipped = !past;
    for (let t = 0; t < 45 * TICK_HZ && world.organAt(b.x, b.y, b.z) < 0; t++) {
      const f = space.flow(b, { x: 0, y: 0, z: 0 });
      swim(space, b, pilot, { mx: 0, mz: 1, yaw: yawOf(f.x, f.z), pitch: pitchOf(f.x, f.y, f.z), buttons: 0 });
      if (!skipped && pilot.offer?.do === "ride") {
        pilot.press();
        skipped = true;
        plan = -1;
      } else if (skipped && plan < 0 && pilot.stop) plan = pilot.stop.organ;
    }
    return skipped ? plan >= 0 && world.organAt(b.x, b.y, b.z) === plan : null;
  };
  const share = (past: boolean) => {
    const all = Array.from({ length: 60 }, () => ride(past)).filter((x) => x !== null);
    console.log(`${past ? "rode past one and " : ""}got off where they were told: ${all.filter(Boolean).length} of ${all.length}`);
    return all.filter(Boolean).length / all.length;
  };
  expect(share(false)).toBeGreaterThan(0.96);
  expect(share(true)).toBeGreaterThan(0.93);
});

test("a second press rides past a second organ, but not when it comes right after the first", () => {
  const rng = makeRng(13);
  const loop = new Loop(world);
  for (const [wait, skips] of [[6, 1], [30, 2]] as const) {
    let tries = 0;
    while (tries < 10) {
      const space = new Space(world);
      const b = at(nav.spots[nav.trunk[Math.floor(rng() * nav.trunk.length)]], TUBE);
      const order = ORGANS.map((_, organ) => ({ organ, far: loop.to(b, organ) ?? 0 })).sort((p, q) => p.far - q.far);
      // Nearer than that it can no longer be avoided, and the button does not offer it.
      if (order[0].far < 420) continue;
      tries++;
      const pilot = new Pilot(world);
      const idle = { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 };
      for (let t = 0; t < 4; t++) swim(space, b, pilot, idle);
      expect(pilot.stop?.organ).toBe(order[0].organ);
      pilot.press();
      for (let t = 0; t < wait; t++) swim(space, b, pilot, idle);
      pilot.press();
      for (let t = 0; t < 6; t++) swim(space, b, pilot, idle);
      expect(pilot.stop?.organ).toBe(order[skips].organ);
    }
  }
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

test("the seconds until the next stop are right, all the way", () => {
  const rng = makeRng(9);
  const off: number[] = [];
  const still: number[] = [];
  for (let n = 0; n < 40; n++) {
    const s = nav.spots[nav.trunk[Math.floor(rng() * nav.trunk.length)]];
    const space = new Space(world);
    const b = at(s, TUBE);
    const pilot = new Pilot(world);
    const said: number[] = [];
    for (let t = 0; t < 45 * TICK_HZ && world.organAt(b.x, b.y, b.z) < 0; t++) {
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
  console.log(`${off.length} rides: at its worst the countdown is off by ${high(off).toFixed(1)} s, and a number stands for ${high(still).toFixed(1)} s`);
  expect(off.length).toBeGreaterThan(25);
  expect(high(off)).toBeLessThan(1.5);
  expect(high(still)).toBeLessThan(2);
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
      for (let t = 0; t < 5 * TICK_HZ && b.where === cell; t++) stepBody(b, { seq: 0, seenTick: 0, mx: 0, mz: 1, yaw: (n / 8) * 6.28, pitch: 0, buttons: buttons === BTN.dash && t % 10 > 4 ? 0 : buttons }, space, LIMITS);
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
        for (let t = 0; t < 4 * TICK_HZ && b.where === TISSUE; t++) stepBody(b, { seq: 0, seenTick: 0, mx: 0, mz: 1, yaw: yawOf(-k.x, -k.z), pitch: pitchOf(-k.x, -k.y, -k.z), buttons: 0 }, space, LIMITS);
        if (b.where === TUBE) hot ? burning++ : inBlood++;
      }
    }
    expect(inBlood).toBe(0);
    expect(burning).toBeGreaterThan(0);
  }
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
      stepBody(b, { seq: 0, seenTick: 0, mx: 0, mz: 1, yaw: yawOf(-k.x, -k.z), pitch: pitchOf(-k.x, -k.y, -k.z), buttons: t % 10 < 5 ? BTN.dash : 0 }, space, LIMITS);
      expect(b.where).not.toBe(TUBE);
    }
  }
  expect(near).toBeGreaterThan(10);
});

test("pressing the button twice does not stop what it began, and pressing it later stops a journey", () => {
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
  const far = new Pilot(world);
  const c = at(nav.spots[nav.tissue[0][20]], TISSUE);
  const scene = (): Scene => ({ ...alone(space, c), way: { x: c.x + 40, y: c.y, z: c.z, to: "zone" } });
  const step = (n: number) => {
    for (let t = 0; t < n; t++) far.drive(scene(), c, idle);
  };
  step(4);
  far.press();
  step(3);
  far.press();
  expect(far.going?.do).toBe("way");
  step(20);
  far.press();
  expect(far.going).toBeNull();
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
    // Five seconds of going into cells and out of them again, then a journey.
    if (t === 5 * TICK_HZ) {
      pilot.travel(liver);
      me.goal = liver;
    }
    const s = { ...sceneOf(m, me), space, p: guess, where: guess.where };
    const { led: _, ...keys } = pilot.drive(s, guess, { mx: 0, mz: 1, yaw: 1 + t / 90, pitch: Math.sin(t / 50) * 0.5, buttons: 0 });
    if (t < 5 * TICK_HZ && t % 25 === 24) pilot.press();
    const input = decodeInput(encodeInput({ seq: ++seq, seenTick: m.tickNo, ...keys }));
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
      return { ...keys, seq: ++seq, seenTick: m.tickNo };
    },
  };
}
