import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Predictor } from "../client/predict.ts";
import { Pilot, type Keys, type Scene } from "../shared/act.ts";
import { NO_MARK, lensOf } from "../shared/aim.ts";
import { BODY_R, BTN, newBody, runKeys, stepBody, type Body, type Input } from "../shared/body.ts";
import { safety } from "../shared/fever.ts";
import { OPEN, PLACES, Space } from "../shared/land.ts";
import { gap, makeRng, pitchOf, yawOf, type Rng, type V3 } from "../shared/math.ts";
import { decodeInput, decodeSnapshot, encodeInput, encodeSnapshot, type SelfSnap } from "../shared/protocol.ts";
import { GERM, TICK_HZ, type Germ, type Mode } from "../shared/rules.ts";
import { Route, WayIn } from "../shared/ways.ts";
import type { Fighter } from "../server/fighter.ts";
import type { Ground } from "../server/ground.ts";
import { loadLand } from "../server/land-file.ts";
import { Match } from "../server/match.ts";
import { inviting, sceneOf } from "../scripts/scene.ts";

// All files run at once, and on a busy machine even loading the land can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let ground: Ground;
beforeAll(async () => {
  ground = await loadLand();
});

const LIMITS = { speed: 1, rooted: false };
const IDLE: Keys = { mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0 };
const standing = (x: number, z: number): Body => Object.assign(newBody(x, ground.land.floor(x, z) + BODY_R, z), { ground: true });
const fits = (space: Space, x: number, z: number) => space.clearance(OPEN, x, ground.land.floor(x, z) + BODY_R + 0.05, z) > BODY_R - 0.02;
const cellAt = (cell: number): V3 => {
  const [x, y, z] = ground.land.data.cells[cell].p;
  return { x, y, z };
};
/** What the button knows of a germ that is all alone. */
const alone = (space: Space, b: Body, yaw = 0, pitch = -0.25): Scene => ({
  space, p: b, where: b.where, eye: lensOf(b, yaw, pitch, space), yaw, pitch, taken: new Set(), doomed: new Set(), refuge: -1, spores: [], hiding: false, burns: () => false, way: null, threats: [],
});
/** Moves one germ by a tick, with these keys held and the pilot in charge. */
function move(space: Space, b: Body, pilot: Pilot, keys: Keys = IDLE, over: Partial<Scene> = {}): void {
  const { led: _, ...k } = pilot.drive({ ...alone(space, b, keys.yaw, keys.pitch), ...over }, b, keys);
  stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, ...k }, space, LIMITS);
}
/** Holds nothing and presses the button whenever it lights up and the germ is not already doing something. True once it is in a cell. */
function pressedIn(space: Space, b: Body, yaw: number, pitch: number, seconds: number): number | null {
  const pilot = new Pilot(ground.ways);
  for (let t = 0; t < seconds * TICK_HZ; t++) {
    move(space, b, pilot, { ...IDLE, yaw, pitch });
    if (b.where >= 0 || b.crossT > 0) return t / TICK_HZ;
    if (!pilot.going && inviting(pilot.offer).startsWith("cell")) pilot.press();
  }
  return null;
}
/** A spot on foot within so many units of a cell. */
function beside(space: Space, rng: Rng, cell: number, far: number): V3 {
  for (;;) {
    const c = cellAt(cell);
    const [a, d] = [rng() * 6.28, rng() * far];
    const [x, z] = [c.x + Math.cos(a) * d, c.z + Math.sin(a) * d];
    if (ground.ways.reaches(x, z) && fits(space, x, z)) return { x, y: ground.land.floor(x, z), z };
  }
}

test("one press takes a germ into a cell, from anywhere near it", () => {
  const rng = makeRng(4);
  const space = new Space(ground.land);
  const { cells } = ground.land.data;
  for (let place = -1; place < PLACES.length; place++) {
    const own = cells.flatMap((c, i) => (c.place === place ? [i] : []));
    if (own.length === 0) continue;
    const took: number[] = [];
    for (let n = 0; n < 80; n++) {
      const p = beside(space, rng, own[Math.floor(rng() * own.length)], 40);
      // Holding nothing: this has to work without any steering.
      const t = pressedIn(space, standing(p.x, p.z), rng() * 6.28, -0.25, 5);
      if (t !== null) took.push(t);
    }
    took.sort((a, b) => a - b);
    console.log(`${PLACES[place] ?? "between places"}: ${took.length} of 80 in a cell, half within ${took[took.length >> 1].toFixed(1)} s, slowest ${took[took.length - 1].toFixed(1)} s`);
    expect(took.length, PLACES[place] ?? "between places").toBeGreaterThanOrEqual(78);
  }
});

test("a germ that has come down on top of a cell gets in with the button", () => {
  const space = new Space(ground.land);
  let stood = 0;
  for (const [cell, c] of ground.land.data.cells.entries()) {
    const b = Object.assign(newBody(c.p[0] + c.r[0] * 0.1, c.p[1] + 30, c.p[2] + c.r[2] * 0.1), { glide: true });
    for (let t = 0; t < 6 * TICK_HZ && b.glide; t++) stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, ...IDLE, pitch: -1.4 }, space, LIMITS);
    if (b.y - BODY_R - ground.land.floor(b.x, b.z) < 1) continue;
    stood++;
    for (const pitch of [-0.25, -1.2]) expect(pressedIn(space, { ...b }, cell, pitch, 9), `on top of cell ${cell}, looking ${pitch}`).not.toBeNull();
  }
  expect(stood).toBeGreaterThan(350);
});

test("a cell behind something is reached as well, even when most have burst", () => {
  const rng = makeRng(12);
  const lungs = PLACES.indexOf("lungs");
  const took: number[] = [];
  const own = ground.land.data.cells.flatMap((c, i) => (c.place === lungs ? [i] : []));
  for (let n = 0; n < 30; n++) {
    const m = quiet();
    const [me, other] = m.fighters;
    ground.land.data.cells.forEach((c, i) => (m.space.burst[i] = c.place === lungs && rng() < 0.8 ? 1 : 0));
    const left = own.filter((i) => !m.space.burst[i]);
    put(me, beside(m.space, rng, left[Math.floor(rng() * left.length)], 50));
    put(other, ground.random(rng, PLACES.indexOf("foot")));
    const player = presser(m, me);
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

test("the button means the cell that the player looks at", () => {
  const rng = makeRng(17);
  const space = new Space(ground.land);
  const { cells } = ground.land.data;
  const right: Record<string, [number, number]> = { near: [0, 0], far: [0, 0] };
  for (let n = 0; n < 6000 && right.near[0] + right.far[0] < 400; n++) {
    const i = Math.floor(rng() * cells.length);
    const p = beside(space, rng, i, 48);
    const b = standing(p.x, p.z);
    const c = cellAt(i);
    if (!ground.ways.walk(space, b, c) || space.reach(OPEN, b, c, 0.3, 2) < 0.6) continue;
    let view = { yaw: yawOf(c.x - b.x, c.z - b.z), pitch: pitchOf(c.x - b.x, c.y - b.y, c.z - b.z) };
    for (let k = 0; k < 12; k++) {
      const eye = lensOf(b, view.yaw, view.pitch, space);
      view = { yaw: yawOf(c.x - eye.x, c.z - eye.z), pitch: pitchOf(c.x - eye.x, c.y - eye.y, c.z - eye.z) };
    }
    const pilot = new Pilot(ground.ways);
    for (let t = 0; t < 4; t++) pilot.drive(alone(space, b, view.yaw, view.pitch), b, { ...IDLE, ...view });
    const a = pilot.offer;
    const far = ground.land.cellDistance(i, b.x, b.y, b.z) > 20 ? right.far : right.near;
    far[0]++;
    // Another one may stand before it.
    if (a?.do === "enter" && (a.cell === i || ground.land.cellDistance(a.cell, b.x, b.y, b.z) < ground.land.cellDistance(i, b.x, b.y, b.z))) far[1]++;
  }
  console.log(`looked at a cell, and the button meant it or one before it: near ${((100 * right.near[1]) / right.near[0]).toFixed(0)}% of ${right.near[0]}, far ${((100 * right.far[1]) / right.far[0]).toFixed(0)}% of ${right.far[0]}`);
  expect(Math.min(right.near[0], right.far[0])).toBeGreaterThan(60);
  expect(right.near[1] / right.near[0]).toBeGreaterThan(0.95);
  expect(right.far[1] / right.far[0]).toBeGreaterThan(0.95);
});

test("one press gets a germ out of a cell, on the side the player looks to, onto ground it can walk on", () => {
  const rng = makeRng(14);
  let left = 0;
  let ahead = 0;
  for (let cell = 0; cell < ground.land.data.cells.length; cell += 2) {
    const space = new Space(ground.land);
    const c = cellAt(cell);
    const b = Object.assign(standing(c.x, c.z), { where: cell });
    const pilot = new Pilot(ground.ways);
    const yaw = rng() * 6.28;
    for (let t = 0; t < 4 * TICK_HZ && b.where === cell; t++) {
      move(space, b, pilot, { ...IDLE, yaw });
      if (!pilot.going && pilot.offer?.do === "out") pilot.press();
    }
    expect(b.where, `cell ${cell}`).toBe(OPEN);
    expect(space.clearance(OPEN, b.x, b.y, b.z), `cell ${cell}`).toBeGreaterThan(-0.05);
    left++;
    if (-(b.x - c.x) * Math.sin(yaw) - (b.z - c.z) * Math.cos(yaw) > 0) ahead++;
    // And from there one gets away: to the middle of the body.
    const route = new Route(ground.ways);
    const [hx, hz] = ground.ways.at(ground.ways.nearest(0, -250));
    let t = 0;
    for (; t < 90 * TICK_HZ && Math.hypot(b.x - hx, b.z - hz) > 20; t++) {
      const to = route.lead(space, b, { x: hx, z: hz }) ?? { x: 0, z: 0 };
      stepBody(b, { seq: 0, seenTick: 0, target: NO_MARK, ...IDLE, ...runKeys(to.x, to.z, 0) }, space, LIMITS);
    }
    expect(Math.hypot(b.x - hx, b.z - hz), `cell ${cell}`).toBeLessThanOrEqual(20);
  }
  console.log(`${left} cells left, ${ahead} of them on the side looked at`);
  expect(ahead / left).toBeGreaterThan(0.9);
});

/** Spots where the button offers a cell to somebody who looks north. */
function offers(n: number): { b: Body; space: Space; pilot: Pilot; cell: number }[] {
  const rng = makeRng(23);
  const out: { b: Body; space: Space; pilot: Pilot; cell: number }[] = [];
  while (out.length < n) {
    const space = new Space(ground.land);
    const p = beside(space, rng, Math.floor(rng() * ground.land.data.cells.length), 45);
    const b = standing(p.x, p.z);
    const pilot = new Pilot(ground.ways);
    for (let t = 0; t < 7; t++) pilot.drive(alone(space, b), b, IDLE);
    if (pilot.offer?.do === "enter") out.push({ b, space, pilot, cell: pilot.offer.cell });
  }
  return out;
}

test("the button never leads into a cell that a killer T cell is putting down, or one that burns", () => {
  for (const { b, space, pilot, cell } of offers(40)) {
    const doomed = new Set([cell]);
    const c = cellAt(cell);
    for (const over of [{ doomed }, { burns: (x: number, z: number) => x === c.x && z === c.z }]) {
      const other = new Pilot(ground.ways);
      for (let t = 0; t < 4; t++) other.drive({ ...alone(space, b), ...over }, b, IDLE);
      expect(other.offer?.do === "enter" && other.offer.cell === cell).toBe(false);
    }
    // Whoever is on the way there already turns round.
    pilot.press();
    pilot.drive(alone(space, b), b, IDLE);
    expect(pilot.going?.do).toBe("enter");
    pilot.drive({ ...alone(space, b), doomed }, b, IDLE);
    expect(pilot.going).toBeNull();
  }
});

test("pressing the button again never stops what it began, and running the other way does", () => {
  for (const { b, space, pilot, cell } of offers(12)) {
    for (let t = 0; t < 8 * TICK_HZ && b.where < 0; t++) {
      // Somebody who hammers it.
      if (t % 4 === 0) pilot.press();
      move(space, b, pilot);
      if (b.where < 0) expect(pilot.going, `on the way to cell ${cell}`).toMatchObject({ do: "enter", cell });
    }
    expect(b.where).toBe(cell);
  }
  for (const { b, space, pilot } of offers(12)) {
    pilot.press();
    for (let t = 0; t < 12; t++) pilot.drive(alone(space, b), b, { ...IDLE, mz: -1 });
    expect(pilot.going).toBeNull();
  }
});

test("a press just as the button changes means what it said before", () => {
  const [{ b, space, pilot }] = offers(1);
  const spores = [{ id: 1, where: OPEN, x: b.x + 20, y: b.y, z: b.z }];
  const see = () => pilot.drive({ ...alone(space, b), spores }, b, IDLE);
  for (let t = 0; t < 40 && pilot.offer?.do !== "wake"; t++) see();
  expect(pilot.offer?.do).toBe("wake");
  see();
  see();
  pilot.press();
  expect(pilot.going?.do).toBe("enter");
  // A moment later it means what it says.
  const late = offers(1)[0];
  for (let t = 0; t < 40; t++) late.pilot.drive({ ...alone(late.space, late.b), spores: [{ id: 1, where: OPEN, x: late.b.x + 20, y: late.b.y, z: late.b.z }] }, late.b, IDLE);
  late.pilot.press();
  expect(late.pilot.going?.do).toBe("wake");
});

test("a step that the server takes back is taken again, and who hides is not sent to an enemy", () => {
  const [{ b, space, pilot, cell }] = offers(1);
  const keys = { ...IDLE };
  const tick = (where: number) => pilot.drive({ ...alone(space, b), where }, b, keys);
  pilot.press();
  tick(OPEN);
  expect(pilot.going).toMatchObject({ do: "enter", cell });
  tick(cell);
  expect(pilot.going).toBeNull();
  tick(OPEN);
  expect(pilot.going).toMatchObject({ do: "enter", cell });
  // Whoever dashes out again is not taken back in.
  tick(cell);
  keys.buttons = BTN.dash;
  tick(cell);
  keys.buttons = 0;
  tick(OPEN);
  expect(pilot.going).toBeNull();
  // The same with an enemy in the cell it would take: then it is another one, or none.
  const hiding = new Pilot(ground.ways);
  for (let t = 0; t < 7; t++) hiding.drive({ ...alone(space, b), taken: new Set([cell]), hiding: true }, b, IDLE);
  expect(hiding.offer).not.toMatchObject({ do: "enter", cell });
});

/** Two people, no bots, no white cells, and a fever that never comes. */
function quiet(seed = 3, germ: Germ = "virus", mode: Mode = "solo", teams = [0, 1]): Match {
  const m = new Match(mode, teams.map((team, i) => ({ name: `P${i}`, germ: i === 0 ? germ : ("virus" as const), tint: 0, team, touch: false })), seed, ground);
  for (const f of m.fighters.slice(teams.length)) {
    f.setLife("alive");
    f.setLife("dead");
  }
  m.immune.cells.length = 0;
  m.fever.steps.slice(1).forEach((s, i) => (s.from = s.to = 1e9 + i));
  return m;
}
function put(f: Fighter, p: { x: number; z: number }): void {
  if (f.life === "riding") f.setLife("alive");
  f.body = standing(p.x, p.z);
  f.safeUntil = 0;
}
/** Somebody who never steers. They press the button when it lights up, a third of a second late. */
function presser(m: Match, f: Fighter) {
  const pilot = new Pilot(m.ground.ways);
  let lit = 0;
  let seq = 0;
  return {
    pilot,
    input(steer: Partial<Keys> = {}): Input {
      const own = { ...IDLE, ...steer };
      const { led: _, ...keys } = f.life === "alive" ? pilot.drive(sceneOf(m, f, { yaw: own.yaw, pitch: own.pitch }), f.body, own) : { led: false, ...own };
      const show = f.life === "alive" && !pilot.going && !(f.where >= 0 && pilot.offer?.do === "out") ? inviting(pilot.offer) : "";
      lit = show ? lit + 1 : 0;
      if (lit > 10) {
        pilot.press();
        lit = 0;
      }
      return { ...keys, seq: ++seq, seenTick: m.tickNo, target: NO_MARK };
    },
  };
}

test("one press goes to a teammate's spore from anywhere near and stays until it wakes", () => {
  const rng = makeRng(41);
  const times: number[] = [];
  for (let n = 0; n < 40; n++) {
    const m = quiet(n, "virus", "duo", [0, 0]);
    const [me, mate] = m.fighters;
    // Somebody has to be on the other side, or the match would be over.
    const foe = m.fighters[2];
    Object.assign(foe, { life: "alive", mind: null });
    put(foe, ground.random(rng, PLACES.indexOf("foot")));
    const from = ground.random(rng, PLACES.indexOf("liver"));
    const to = ground.near(rng, from, 8, 45, (q) => Math.abs(q.y - from.y) < 12) as V3;
    put(me, from);
    put(mate, to);
    mate.setLife("spore");
    mate.sporeTick = m.tickNo;
    mate.sporeHealth = 50;
    const player = presser(m, me);
    let t = 0;
    for (; t < 15 * TICK_HZ && mate.life === "spore"; t++) {
      m.receive(me, player.input());
      m.tick();
    }
    expect(mate.life, `try ${n}: from ${from.x},${from.z} to ${to.x},${to.z}`).toBe("alive");
    times.push(t / TICK_HZ);
  }
  times.sort((a, b) => a - b);
  console.log(`woken after ${times[times.length >> 1].toFixed(1)} s, slowest ${times[times.length - 1].toFixed(1)} s`);
  expect(times[times.length - 1]).toBeLessThan(8);
});

test("the button, and running into the circle when it is time, is enough to get through a whole match", () => {
  let cells = 0;
  const lives: number[] = [];
  let end = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const m = new Match("solo", [0, 1].map((team) => ({ name: `P${team}`, germ: "virus" as const, tint: 0, team, touch: false })), seed, ground);
    const [me, other] = m.fighters;
    for (const f of m.fighters.slice(2)) {
      f.setLife("alive");
      f.setLife("dead");
    }
    const player = presser(m, me);
    const route = new Route(ground.ways);
    end = m.fever.steps[m.fever.steps.length - 1].from;
    let running = false;
    for (; me.life !== "dead" && m.tickNo < end; ) {
      // The other one keeps the match going, and nothing can hurt it.
      other.health = other.maxHealth;
      if (other.life === "alive") other.safeUntil = m.tickNo + 10;
      // As the screen tells it: into the circle that comes, and out of the fire.
      const next = m.fever.steps.find((s, i) => i > 0 && m.tickNo < s.to);
      const out = next ? Math.hypot(me.body.x - next.x, me.body.z - next.z) - next.r * 0.8 : 0;
      running = out > 0 && next !== undefined && (running || (next.to - m.tickNo) / TICK_HZ < out / 11 + 12);
      let steer: Partial<Keys> = {};
      if (running && next && me.life === "alive" && !me.body.glide) {
        const way = route.lead(m.space, me.body, next);
        if (way) steer = { ...runKeys(way.x, way.z, 0), buttons: me.where >= 0 ? BTN.act : 0 };
        player.pilot.stopIt();
      }
      m.receive(me, player.input(steer));
      m.tick();
      m.immune.cells.length = 0;
    }
    lives.push(Math.round((m.tickNo - m.emptyTick) / TICK_HZ));
    cells += me.infected;
  }
  const whole = Math.round((end - 32 * TICK_HZ) / TICK_HZ);
  console.log(`lived ${lives.join(", ")} s of ${whole}, ${(cells / 8).toFixed(0)} cells each`);
  expect(lives.filter((s) => s >= whole - 10).length).toBeGreaterThanOrEqual(7);
  expect(cells / 8).toBeGreaterThan(12);
});

test("the client's guess and the server agree to the last digit, whatever the button does and wherever it leads", () => {
  const rng = makeRng(51);
  const m = quiet();
  const [me, other] = m.fighters;
  put(me, ground.random(rng, PLACES.indexOf("heart")));
  put(other, ground.random(rng, PLACES.indexOf("foot")));
  const guess = { ...me.body };
  const space = new Space(ground.land);
  const pilot = new Pilot(ground.ways);
  const route = new Route(ground.ways);
  const seen = { ground: 0, air: 0, river: 0, cell: 0, crossing: 0, dash: 0 };
  const rivers = ground.land.data.rivers.flatMap(({ pts }) => Array.from({ length: pts.length / 25 }, (_, i) => ({ x: pts[i * 25], z: pts[i * 25 + 2] })));
  let goal: { x: number; z: number } = guess;
  let keys: Keys = IDLE;
  let seq = 0;
  for (let t = 0; t < 180 * TICK_HZ; t++) {
    other.health = other.maxHealth;
    // No cell bursts: that is news from the server, and nothing the client could guess.
    m.sick.clear();
    // Every eight seconds somewhere else: to a river near by, or to anywhere close.
    if (t % (8 * TICK_HZ) === 0) {
      const near = rivers.filter((p) => Math.hypot(p.x - guess.x, p.z - guess.z) < 90);
      goal = near.length > 0 && rng() < 0.5 ? near[Math.floor(rng() * near.length)] : (ground.near(rng, guess, 20, 80) ?? guess);
    }
    // Twice in that time a press, which mostly means a cell, and time to get there and out again.
    if (t % 10 === 0) keys = { mx: rng() * 2 - 1, mz: rng() < 0.3 ? 0 : 1, yaw: rng() * 6.28, pitch: rng() - 0.5, buttons: (rng() < 0.2 ? BTN.jump : 0) | (rng() < 0.2 ? BTN.act : 0) };
    const way = t % (8 * TICK_HZ) < 4 * TICK_HZ ? route.lead(space, guess, goal) : null;
    const own = way ? { ...keys, ...runKeys(way.x, way.z, keys.yaw) } : keys;
    const s = { ...sceneOf(m, me), space, p: guess, where: guess.where };
    const { led: _, ...k } = pilot.drive(s, guess, own);
    if (t % 60 === 59) pilot.press();
    // Tapped all the time now and then, so that a dash starts on the very tick at which it may.
    const tap = t % 900 < 300 && t % 2 === 0 ? BTN.dash : rng() < 0.03 ? BTN.dash : 0;
    const input = decodeInput(encodeInput({ ...k, buttons: k.buttons | tap, seq: ++seq, seenTick: m.tickNo, target: NO_MARK }));
    if (!input) throw new Error("An input got lost");
    m.receive(me, input);
    m.tick();
    stepBody(guess, input, space, { speed: GERM.virus.speed, rooted: false });
    expect(gap(guess, me.body), `tick ${t}`).toBeLessThan(1e-9);
    expect([guess.where, guess.ground, guess.crossT]).toEqual([me.body.where, me.body.ground, me.body.crossT]);
    if (guess.crossT > 0) seen.crossing++;
    else if (guess.where >= 0) seen.cell++;
    else if (!guess.ground) seen.air++;
    else if (ground.land.wet(guess.x, guess.z)) seen.river++;
    else seen.ground++;
    if (guess.dashT > 0) seen.dash++;
  }
  console.log("ticks spent", seen);
  for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(40);
});

test("the page's germ is where the server has it when it goes on from a snapshot: in the air, through jumps, dashes, rivers, cells and lunges", () => {
  const rng = makeRng(52);
  /** Ticks that the page is ahead of the news it gets. */
  const AHEAD = 8;
  let compared = 0;
  let lunges = 0;
  let worst = 0;
  const seen = { glide: 0, cell: 0, river: 0 };
  for (let run = 0; run < 4; run++) {
    const m = quiet(run, "parasite");
    const [me, other] = m.fighters;
    put(other, ground.random(rng, PLACES.indexOf("foot")));
    // Nothing to pick up, so that the attack stays the germ's own lunge.
    m.items.clear();
    // From the needle, so that the way down is part of it.
    while (m.tickNo < m.emptyTick - TICK_HZ) m.tick();
    const space = new Space(ground.land);
    const route = new Route(ground.ways);
    const rivers = ground.land.data.rivers.flatMap(({ pts }) => Array.from({ length: pts.length / 25 }, (_, i) => ({ x: pts[i * 25], z: pts[i * 25 + 2] })));
    const sent: Input[] = [];
    const news: { self: SelfSnap; at: number; after: V3[]; lunged: boolean }[] = [];
    let goal = { x: me.body.x, z: me.body.z };
    for (let t = 0; t < 60 * TICK_HZ; t++) {
      m.sick.clear();
      const b = me.body;
      if (t % (10 * TICK_HZ) === 2 * TICK_HZ) {
        const near = rivers.filter((p) => Math.hypot(p.x - b.x, p.z - b.z) < 120);
        goal = near.length > 0 && rng() < 0.6 ? near[Math.floor(rng() * near.length)] : (ground.near(rng, b, 20, 80) ?? goal);
      }
      const way = me.life === "alive" && !b.glide && t % 300 < 240 ? route.lead(m.space, b, goal) : null;
      const yaw = rng() < 0.1 ? rng() * 6.28 : me.yaw;
      const keys = way ? runKeys(way.x, way.z, yaw) : { mx: rng() * 2 - 1, mz: 1 };
      const buttons = (me.life === "riding" ? BTN.leave : 0) | (rng() < 0.1 ? BTN.jump : 0) | (t % 2 === 0 && t % 600 < 300 ? BTN.dash : 0) | (t % 450 > 360 ? BTN.act : 0) | (t % 150 > 90 ? BTN.attack : 0);
      const input = decodeInput(encodeInput({ ...keys, yaw, pitch: -0.3, buttons, seq: t + 1, seenTick: m.tickNo, target: NO_MARK }));
      if (!input) throw new Error("An input got lost");
      sent.push(input);
      const attacks = me.attacks;
      m.receive(me, input);
      m.tick();
      m.immune.cells.length = 0;
      // A lunge is the server's doing. The page learns of it from the next news.
      const lunged = me.attacks !== attacks;
      if (lunged) lunges++;
      for (const n of news) {
        if (t >= n.at + AHEAD) continue;
        n.after.push({ x: me.body.x, y: me.body.y, z: me.body.z });
        n.lunged ||= lunged;
      }
      while (news.length > 0 && t >= news[0].at + AHEAD - 1) {
        const n = news.shift() as (typeof news)[number];
        if (n.lunged || n.after.length < AHEAD - 1) continue;
        const page = new Predictor(space);
        for (const i of sent.slice(n.at + 1, n.at + AHEAD)) page.step(i);
        page.correct(n.self, true);
        compared++;
        const truth = n.after[AHEAD - 2];
        worst = Math.max(worst, gap(page.body, truth));
        expect(gap(page.body, truth), `run ${run}, tick ${n.at}`).toBeLessThan(0.01);
      }
      if (me.life === "alive" && t % 2 === 0) {
        const got = decodeSnapshot(encodeSnapshot(m.view(me, me), me.body)).self;
        if (!got) throw new Error("Whoever plays gets news of themselves");
        news.push({ self: got, at: t, after: [], lunged: false });
        if (me.body.glide) seen.glide++;
        else if (me.where >= 0) seen.cell++;
        else if (ground.land.wet(me.body.x, me.body.z)) seen.river++;
      }
    }
  }
  console.log(`${compared} snapshots gone on from, ${lunges} lunges, worst difference ${worst.toFixed(4)}`, seen);
  expect(compared).toBeGreaterThan(2000);
  expect(lunges).toBeGreaterThan(50);
  expect(Math.min(seen.glide, seen.cell, seen.river)).toBeGreaterThan(8);
});

test("when the fever comes one press leads into the circle, round whatever is in between", () => {
  const space = new Space(ground.land);
  const rng = makeRng(9);
  // The first one from one leg into the other.
  const trips = [{ from: { x: 164, z: 450 }, c: { x: -150, z: 480, r: 70 } }];
  while (trips.length < 9) {
    const [from, middle] = [ground.random(rng), ground.random(rng)];
    const c = { x: middle.x, z: middle.z, r: 60 + rng() * 120 };
    if (Math.abs(safety(c, from.x, from.z) + 220) < 180) trips.push({ from, c });
  }
  for (const { from, c } of trips) {
    const [ways, pilot, b] = [new WayIn(ground.ways), new Pilot(ground.ways), standing(from.x, from.z)];
    let [presses, lit] = [0, 0];
    for (let t = 0; t < 150 * TICK_HZ && safety(c, b.x, b.z) < 0; t++) {
      const way = ways.from(b, c);
      // Right after a change a press still means what the button said before.
      lit = !pilot.going && pilot.offer?.do === "run" ? lit + 1 : 0;
      if (lit > 10) {
        pilot.press();
        presses++;
      }
      move(space, b, pilot, IDLE, { way });
    }
    expect(safety(c, b.x, b.z)).toBeGreaterThanOrEqual(0);
    expect(presses).toBeLessThan(4);
  }
});

test("whoever flees is sent to the nearest cell, and not to one behind the white cell that hunts them", () => {
  const space = new Space(ground.land);
  const rng = makeRng(21);
  let [sent, behind, near] = [0, 0, 0];
  for (let n = 0; n < 120; n++) {
    const p = beside(space, rng, Math.floor(rng() * ground.land.data.cells.length), 30);
    const b = standing(p.x, p.z);
    const yaw = rng() * 6.28;
    const offers = (threats: Scene["threats"]) => {
      const pilot = new Pilot(ground.ways);
      for (let t = 0; t < 12; t++) pilot.drive({ ...alone(space, b, yaw), hiding: true, threats }, b, { ...IDLE, yaw });
      return pilot.offer?.do === "enter" ? pilot.offer.at : null;
    };
    const first = offers([]);
    if (!first) continue;
    const [dx, dz] = [first.x - b.x, first.z - b.z];
    const white = { x: b.x + dx * 0.5, z: b.z + dz * 0.5, r: 4.4 };
    const other = offers([white]);
    if (!other) continue;
    sent++;
    const [ox, oz] = [other.x - b.x, other.z - b.z];
    const k = Math.min(1, ((white.x - b.x) * ox + (white.z - b.z) * oz) / (ox * ox + oz * oz));
    if (k > 0 && Math.hypot(b.x + ox * k - white.x, b.z + oz * k - white.z) < white.r + 3) behind++;
    if (Math.hypot(ox, oz) < Math.hypot(dx, dz) + 45) near++;
  }
  expect(sent).toBeGreaterThan(80);
  // Now and then there is no other within sight.
  expect(behind / sent).toBeLessThan(0.12);
  expect(near / sent).toBeGreaterThan(0.95);
});
