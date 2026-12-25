import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { ARM, NO_MARK, cellMark, lensFrom, lensOf, offAxis } from "../shared/aim.ts";
import { BTN, newBody, stepBody, type Input } from "../shared/body.ts";
import { circleAt, organStatus, shutOrgans } from "../shared/fever.ts";
import { Fight, type Candidate, type Look } from "../shared/fight.ts";
import { WEAPONS, takes, type Carried, type Item } from "../shared/items.ts";
import { gap, lookDir, makeRng, yawOf, pitchOf, type V3 } from "../shared/math.ts";
import { decodeInput, decodeSnapshot, encodeInput, encodeSnapshot } from "../shared/protocol.ts";
import { FEVER, GERM, GERMS, HUNT, IMMUNE, INFECT_SECONDS, MAX_MEMBRANE, REVIVE_SECONDS, TICK_HZ, type Germ, type Mode } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE, type World } from "../shared/world.ts";
import { loadBody } from "../server/body-file.ts";
import type { Fighter } from "../server/fighter.ts";
import { Match } from "../server/match.ts";
import type { Nav } from "../server/nav.ts";
import { parseClientMsg } from "../server/parse.ts";

// All files run at once, and on a busy machine even loading the body can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let world: World;
let nav: Nav;
beforeAll(async () => {
  ({ world, nav } = await loadBody());
});

const still = (over: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: 0, target: NO_MARK, ...over });

/** A match with only the people given: every bot is taken out, so nothing disturbs the test. */
function quiet(germs: Germ[], mode: Mode = "solo", teams = germs.map((_, i) => i)): Match {
  const m = new Match(mode, germs.map((germ, i) => ({ name: `P${i}`, germ, tint: 0, team: teams[i], touch: false })), 3, world, nav);
  for (const f of m.fighters.slice(germs.length)) if (f.life === "riding") {
    f.setLife("alive");
    f.setLife("dead");
  }
  m.immune.cells.length = 0;
  m.items.clear();
  return m;
}
/** Puts someone at an open spot in the tissue, ready to play. */
function put(f: Fighter, p: V3): void {
  if (f.life === "riding") f.setLife("alive");
  f.body = newBody(p.x, p.y, p.z, TISSUE);
  f.safeUntil = 0;
}
/** Two spots in sight of each other, about so far apart. */
function pair(m: Match, far: number, organ = 0): [V3, V3] {
  const list = nav.tissue[organ].map((i) => nav.spots[i]);
  for (const a of list) for (const b of list) if (a !== b && Math.abs(gap(a, b) - far) < 2 && m.space.reach(TISSUE, a, b, 1.2) >= 1) return [a, b];
  throw new Error(`No two spots ${far} apart`);
}
const look = (a: V3, b: V3) => ({ yaw: yawOf(b.x - a.x, b.z - a.z), pitch: pitchOf(b.x - a.x, b.y - a.y, b.z - a.z) });
/**
 * Brings something to the middle of the picture, as a player does, who sees their own germ from over its shoulder. Close by there are two ways to
 * look at it: past the germ, or with it between the germ and the lens.
 */
function sight(a: V3, b: V3, before = false): { yaw: number; pitch: number } {
  let view = look(before ? b : a, before ? a : b);
  for (let i = 0; i < 60; i++) {
    // How far the line through the middle of the picture passes above and beside the germ. That changes a little with the view.
    const l = lensFrom(ARM.tissue, TISSUE, false, view.yaw, view.pitch);
    const d = lookDir(view.yaw, view.pitch);
    const p = { x: a.x + l.x + d.x * ARM.tissue, y: a.y + l.y + d.y * ARM.tissue, z: a.z + l.z + d.z * ARM.tissue };
    view = before ? look(b, p) : look(p, b);
  }
  return view;
}
/** Two spots exactly so far apart, with nothing between them. */
function apart(m: Match, far: number): [V3, V3] {
  const [a, b] = pair(m, 14);
  const k = far / gap(a, b);
  return [a, { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k }];
}
/** Runs until something is true. Returns the seconds it took, or null. */
function run(m: Match, seconds: number, each: () => void, until: () => boolean): number | null {
  for (let i = 0; i < seconds * TICK_HZ; i++) {
    each();
    m.tickNo = Math.max(m.tickNo, 0);
    m.tick();
    if (until()) return i / TICK_HZ;
  }
  return null;
}

test("every germ can kill with nothing but its own attack, in a few seconds", () => {
  for (const germ of GERMS) {
    const m = quiet([germ, "bacterium"]);
    const [me, foe] = m.fighters;
    const reach = GERM[germ].attack.range;
    const [a, b] = pair(m, Math.min(reach * 0.6, 16));
    put(me, a);
    put(foe, b);
    const t = run(m, 15, () => {
      me.budget = 1;
      m.receive(me, still({ ...look(me.body, foe.body), buttons: BTN.attack, seenTick: m.tickNo }));
    }, () => foe.life === "dead");
    expect(t).not.toBeNull();
    // Long enough to turn round and get away, too short to do that while one is being followed.
    expect(t as number).toBeGreaterThan(1.4);
    expect(t as number).toBeLessThan(5);
    expect(me.kills).toBe(1);
  }
});

test("whoever is in the middle of the picture gets hit, near or far, beside the player's germ or between it and the lens", () => {
  let tried = 0;
  for (const germ of GERMS) for (const far of [3.9, 5, 7, 10]) for (const behind of [false, true]) {
    // Out of its reach.
    if (far > GERM[germ].attack.range) continue;
    const m = quiet([germ, "bacterium"]);
    const [me, foe] = m.fighters;
    const [a, b] = apart(m, far);
    put(me, a);
    put(foe, b);
    const view = sight(a, b, behind);
    // Not a test of the rule itself, but of whether this is the picture it is meant to be.
    expect(offAxis(lensOf(me.body, view.yaw, view.pitch), view.yaw, view.pitch, b), `${far} ${behind}`).toBeLessThan(0.05);
    // Both stand still, so that it is the same picture all the time. A hit counts where the enemy was seen, so there has to be a moment before it.
    const stay = () => Object.assign(foe.body, b);
    run(m, 0.6, () => (stay(), m.receive(me, still(view))), () => false);
    run(m, 1.2, () => (stay(), m.receive(me, still({ ...view, buttons: BTN.attack }))), () => foe.health < foe.maxHealth);
    expect(foe.health, `${germ}, ${far} units off, ${behind ? "between germ and lens" : "ahead"}`).toBeLessThan(foe.maxHealth);
    tried++;
  }
  expect(tried).toBeGreaterThan(40);
});

test("what is marked on the player's screen is what gets hit, and nothing out of reach or out of sight", () => {
  const m = quiet(["bacterium", "fungus", "fungus"]);
  const [me, near, far] = m.fighters;
  const [a, b] = pair(m, 12);
  put(me, a);
  put(near, b);
  // Both are to be seen. The one that is marked is a little off, the other one is right under the crosshair.
  const side = { x: a.x + (b.x - a.x) * 0.55, y: a.y + (b.y - a.y) * 0.55 + 2.4, z: a.z + (b.z - a.z) * 0.55 };
  put(far, side);
  run(m, 0.6, () => m.receive(me, still(sight(me.body, near.body))), () => false);
  run(m, 0.8, () => m.receive(me, still({ ...sight(me.body, near.body), target: far.id, buttons: BTN.attack })), () => far.health < far.maxHealth);
  expect(far.health).toBeLessThan(far.maxHealth);
  const before = near.health;
  // A mark on somebody who is a hundred units away counts for nothing: then it is whoever is under the crosshair.
  far.body.x += 100;
  run(m, 1, () => m.receive(me, still({ ...sight(me.body, near.body), target: far.id, buttons: BTN.attack })), () => near.health < before);
  expect(near.health).toBeLessThan(before);
});

test("a click always goes for somebody near: under the crosshair, else on the screen, else behind one's back", () => {
  const m = quiet(["virus", "virus", "virus", "virus"]);
  const [a, b] = pair(m, 16);
  const ahead = { yaw: look(a, b).yaw, pitch: 0 };
  const at = (turn: number, far: number, mark: number, over: Partial<Candidate> = {}): Candidate => {
    const d = lookDir(ahead.yaw + turn, ahead.pitch);
    return { x: a.x + d.x * far, y: a.y + d.y * far, z: a.z + d.z * far, where: TISSUE, r: 1, mark, germ: mark, immune: null, ...over };
  };
  const click = (list: Candidate[], hurtBy: number | null = null) => {
    const fight = new Fight();
    const from = { ...a, where: TISSUE };
    fight.look({ space: m.space, from, eye: lensOf(from, ahead.yaw, ahead.pitch), yaw: ahead.yaw, pitch: ahead.pitch, range: 30, cone: 0.4, list, hurtBy, held: true, flick: 0, now: 1 });
    return fight;
  };
  // On the screen, but too far from the crosshair to be aimed at.
  const [side, behind] = [at(0.8, 40, 2), at(Math.PI, 20, 3)];
  expect(click([at(0, 16, 1), side, behind]).marked?.mark).toBe(1);
  expect(click([side, behind]).marked?.mark).toBe(2);
  expect(click([side, behind], 3).marked?.mark).toBe(3);
  expect(click([behind]).marked?.mark).toBe(3);
  expect(click([at(Math.PI, 70, 3)]).on).toBe(false);
  // Nobody is given away in their coat, and nobody can be hit in the first moments after the needle, but one can go there.
  expect(click([at(Math.PI, 20, 3, { faint: true })]).on).toBe(false);
  const early = click([at(0, 16, 1, { safe: true })]);
  expect(early.on).toBe(true);
  expect(early.marked?.reached).toBe(false);
});

/** Somebody who looks from one spot to another and has the button down or not. */
function eyes(m: Match, from: V3, to: V3, over: Partial<Look> = {}): Look {
  const v = sight(from, to);
  const f = { ...from, where: TISSUE };
  return { space: m.space, from: f, eye: lensOf(f, v.yaw, v.pitch), ...v, range: 30, cone: 0.4, list: [], hurtBy: null, held: false, flick: 0, now: 1, ...over };
}
const someone = (p: V3, mark: number, over: Partial<Candidate> = {}): Candidate => ({ ...p, where: TISSUE, r: 1, mark, germ: mark, immune: null, ...over });

test("whoever lets go while the button is down is not at it again a moment later", () => {
  const m = quiet(["virus", "virus"]);
  const [a, b] = pair(m, 16);
  const fight = new Fight();
  const go = (held: boolean, now: number) => fight.look(eyes(m, a, b, { list: [someone(b, 1)], held, now }));
  go(true, 1);
  go(true, 1.5);
  expect(fight.on).toBe(true);
  fight.stop();
  go(true, 1.6);
  go(true, 2.5);
  expect(fight.on).toBe(false);
  go(false, 2.6);
  go(true, 2.7);
  expect(fight.on).toBe(true);
});

test("a germ is marked before a white cell, a wall keeps an attack from being held, and a coat ends the chase", () => {
  const m = quiet(["amoeba", "virus"]);
  const [a, b] = pair(m, 22);
  const white: Candidate = { x: a.x + (b.x - a.x) * 0.45, y: a.y + (b.y - a.y) * 0.45 + 1, z: a.z + (b.z - a.z) * 0.45, where: TISSUE, r: 3, mark: cellMark(4), germ: null, immune: 4, second: true };
  const fight = new Fight();
  // The white cell is within reach, and the germ just beyond it.
  fight.look(eyes(m, a, b, { list: [white, someone(b, 1)], range: 13 }));
  expect(fight.marked?.mark).toBe(1);
  expect(fight.marked?.reached).toBe(false);
  // Two spots that cannot see each other, well within reach.
  const spots = nav.tissue[0].map((i) => nav.spots[i]);
  const [from, hidden] = spots.flatMap((p) => spots.filter((q) => gap(p, q) > 8 && gap(p, q) < 29 && m.space.reach(TISSUE, p, q, 0.3) * gap(p, q) < gap(p, q) - 3).slice(0, 1).map((q) => [p, q]))[0];
  const through = new Fight();
  through.look(eyes(m, from, hidden, { list: [someone(hidden, 1)], held: true }));
  expect(through.on).toBe(true);
  expect(through.marked?.reached).toBe(false);
  const chase = new Fight();
  chase.look(eyes(m, a, b, { list: [someone(b, 1)], held: true }));
  chase.look(eyes(m, a, b, { list: [someone(b, 1)], now: 1.1 }));
  expect(chase.on).toBe(true);
  chase.look(eyes(m, a, b, { list: [someone(b, 1, { faint: true })], now: 1.2 }));
  expect(chase.on).toBe(false);
  // The same with the button held down all the time.
  const holds = new Fight();
  for (let i = 0; i < 12; i++) holds.look(eyes(m, a, b, { list: [someone(b, 1, { faint: i > 5 })], held: true, now: 1 + i * 0.1 }));
  expect(holds.on).toBe(false);
});

test("the ray goes over to whoever is marked", () => {
  const m = quiet(["prion", "virus", "virus"]);
  const [me, one, two] = m.fighters;
  const [a, b] = pair(m, 12);
  // Three units beside the first one, which is within what the ray would hold on to.
  const side = { x: b.x + 1.8, y: b.y + 2.4, z: b.z };
  put(me, a);
  put(one, b);
  put(two, side);
  const aim = (at: V3, target: number) => () => m.receive(me, still({ ...sight(a, at), target, buttons: BTN.attack }));
  run(m, 0.6, aim(b, one.id), () => false);
  expect(me.rayOn).toBe(one);
  run(m, 0.4, aim(side, two.id), () => false);
  expect(me.rayOn).toBe(two);
});

test("being inside a cell is all it takes to infect it", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const cell = world.data.cells.findIndex((c) => c.enter && c.organ === 0 && c.type !== "fatcell");
  const spot = nav.spots[nav.cellSpot.get(cell) as number];
  put(me, spot);
  me.body.where = cell;
  put(other, nav.spots[nav.tissue[1][0]]);
  me.health = 40;
  const t = run(m, 8, () => m.receive(me, still()), () => me.infected === 1);
  expect(t).toBeCloseTo(INFECT_SECONDS, 0);
  expect(me.level).toBe(1);
  expect(me.health).toBeGreaterThan(70);
  expect(me.where).toBe(TISSUE);
  expect(m.space.burst[cell]).toBe(1);
  expect(m.items.size).toBe(2);
});

test("stepping out of a cell for a moment does not start the infection over", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const cell = world.data.cells.findIndex((c) => c.enter && c.organ === 0);
  put(other, nav.spots[nav.tissue[1][0]]);
  put(me, nav.spots[nav.cellSpot.get(cell) as number]);
  me.body.where = cell;
  run(m, 2.4, () => m.receive(me, still()), () => false);
  const before = m.sick.get(cell)?.progress ?? 0;
  expect(before).toBeGreaterThan(0.5);
  put(me, nav.spots[nav.tissue[0][5]]);
  run(m, 1, () => m.receive(me, still()), () => false);
  expect(m.sick.get(cell)?.progress ?? 0).toBeGreaterThan(before * 0.75);
});

test("with two sides in one cell nothing grows, and whoever is left gets it", () => {
  const m = quiet(["virus", "fungus", "virus"]);
  const [first, second, other] = m.fighters;
  const cell = world.data.cells.findIndex((c) => c.enter && c.organ === 0 && c.type !== "fatcell");
  for (const f of [first, second]) put(f, nav.spots[nav.cellSpot.get(cell) as number]);
  first.body.where = cell;
  put(second, nav.spots[nav.tissue[1][0]]);
  // Somebody has to be left, or the match would be over.
  put(other, nav.spots[nav.tissue[1][20]]);
  const both = () => {
    m.receive(first, still());
    m.receive(second, still());
  };
  run(m, 2, both, () => false);
  const before = m.sick.get(cell)?.progress ?? 0;
  expect(before).toBeGreaterThan(0.5);
  second.body = newBody(first.body.x + 1, first.body.y, first.body.z, cell);
  expect(run(m, 5, both, () => m.space.burst[cell] === 1)).toBeNull();
  expect(m.sick.get(cell)?.progress).toBeCloseTo(before, 1);
  // The one who came in later has won the fight, and goes on where the other one stopped.
  first.setLife("dead");
  const t = run(m, 5, () => m.receive(second, still()), () => m.space.burst[cell] === 1);
  expect(t as number).toBeLessThan(INFECT_SECONDS * 0.6);
  expect([first.infected, second.infected]).toEqual([0, 1]);
});

test("a journey is over when its player falls, or hands the germ over and comes back", () => {
  const m = quiet(["virus", "virus", "virus"], "duo", [0, 0, 1]);
  const [me, mate, other] = m.fighters;
  const spots = nav.tissue[0].map((i) => nav.spots[i]);
  put(me, spots[10]);
  put(mate, spots[60]);
  put(other, nav.spots[nav.tissue[1][20]]);
  const idle = () => [me, mate, other].forEach((f) => m.receive(f, still()));
  me.goal = 2;
  run(m, 1, idle, () => false);
  expect(me.way?.to).toBe("blood");
  m.leaveToBot(me);
  m.giveBack(me);
  expect([me.goal, me.way]).toEqual([-1, null]);
  me.goal = 2;
  run(m, 1, idle, () => false);
  m.strike(me, 999, other, "attack", null, 0);
  expect(me.life).toBe("spore");
  expect([me.goal, me.way]).toEqual([-1, null]);
});

test("an attack goes for the germ behind a white cell, and gets there", () => {
  for (const germ of ["virus", "bacterium"] as const) {
    const m = new Match("solo", [{ name: "P", germ, tint: 0, team: 0, touch: false }, { name: "Q", germ: "fungus", tint: 0, team: 1, touch: false }], 3, world, nav);
    const [me, other] = m.fighters;
    for (const f of m.fighters.slice(2)) {
      f.setLife("alive");
      f.setLife("dead");
    }
    m.items.clear();
    m.tickNo = m.emptyTick + 30 * TICK_HZ;
    const [a, b] = pair(m, 26);
    put(me, a);
    put(other, b);
    const white = m.immune.cells.find((c) => c.kind === "macrophage");
    if (!white) throw new Error("No macrophage");
    const between = () => {
      m.immune.cells.splice(0, Infinity, white);
      Object.assign(white, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2, vx: 0, vy: 0, vz: 0, where: TISSUE, windup: 0, cooldown: 9 });
    };
    // The server aims at where the player saw the enemy a moment ago, so it has to have stood there.
    run(m, 0.5, () => {
      between();
      m.receive(me, still());
      m.receive(other, still());
    }, () => false);
    const [full, whole] = [other.health, white.health];
    const attack = () => {
      between();
      m.receive(me, still({ ...look(a, b), buttons: BTN.attack }));
      m.receive(other, still());
    };
    expect(run(m, 4, attack, () => other.health < full - 40), germ).not.toBeNull();
    expect(white.health, germ).toBe(whole);
    // With nobody behind it the white cell itself is what it goes for.
    put(other, nav.spots[nav.tissue[1][0]]);
    run(m, 3, attack, () => false);
    expect(white.health, germ).toBeLessThan(whole);
  }
});

test("a bot faces the person who hits it, but not one it cannot see", () => {
  for (const coat of [false, true]) {
    const m = new Match("solo", [{ name: "P", germ: "parasite", tint: 0, team: 0, touch: false }], 3, world, nav);
    const [me, bot] = m.fighters;
    for (const f of m.fighters.slice(2, -1)) {
      f.setLife("alive");
      f.setLife("dead");
    }
    m.immune.cells.length = 0;
    m.items.clear();
    m.tickNo = m.emptyTick + 30 * TICK_HZ;
    const [a, b] = pair(m, 14);
    put(me, a);
    put(bot, b);
    m.strike(bot, 5, me, "attack", null, 0);
    if (coat) me.traitT = 4;
    let attacks = 0;
    for (let i = 0; i < TICK_HZ; i++) {
      const before = bot.attacks;
      m.receive(me, still());
      m.tick();
      m.immune.cells.length = 0;
      if (coat) me.traitT = 4;
      attacks += bot.attacks - before;
    }
    if (coat) expect(attacks).toBe(0);
    else expect(attacks).toBeGreaterThan(0);
  }
});

test("with one organ left, the blood takes everybody there", () => {
  const m = quiet(["virus"]);
  const [me] = m.fighters;
  for (let last = 0; last < 5; last++) {
    m.space.shut.fill(1);
    m.space.shut[last] = 0;
    for (const id of [nav.trunk[10], nav.trunk[60], nav.trunk[110]]) {
      const s = nav.spots[id];
      put(me, s);
      me.body.where = TUBE;
      let t = 0;
      while (world.organAt(me.body.x, me.body.y, me.body.z) !== last && t++ < 60 * TICK_HZ) stepBody(me.body, still(), m.space, { speed: 1, rooted: false });
      expect(t / TICK_HZ).toBeLessThan(40);
    }
  }
});

test("a cell shelters from every immune cell but the killer T cell", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  put(other, nav.spots[nav.tissue[1][0]]);
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  const cell = world.data.cells.findIndex((c, i) => c.enter && c.organ === 0 && nav.cellSpot.has(i) && m.space.clearance(TISSUE, c.p[0], c.p[1] - c.r[1] - 7, c.p[2]) > 1.5);
  put(me, nav.spots[nav.cellSpot.get(cell) as number]);
  me.body.where = cell;
  me.hunted = HUNT.kill;
  const c = world.data.cells[cell];
  m.immune.convert({ ...make(m, "neutrophil", { x: c.p[0], y: c.p[1] - c.r[1] - 7, z: c.p[2] }) }, other);
  m.immune.cells.length = 0;
  make(m, "neutrophil", { x: c.p[0], y: c.p[1] - c.r[1] - 7, z: c.p[2] });
  const health = me.health;
  run(m, 2.5, () => m.receive(me, still()), () => me.infected > 0);
  expect(me.health).toBeGreaterThanOrEqual(health);

  m.sick.set(cell, { by: me, progress: 0.3 });
  m.execute(cell);
  expect(me.health).toBeLessThan(health);
  expect(me.where).toBe(TISSUE);
});
function make(m: Match, kind: "neutrophil" | "tcell", p: V3) {
  // The body's own way of sending one, then moved where the test needs it.
  (m.immune as unknown as { spawn(k: string, o: number): void }).spawn(kind, 0);
  const c = m.immune.cells[m.immune.cells.length - 1];
  Object.assign(c, { ...p, where: TISSUE });
  return c;
}

test("whoever just drifts never hangs still in a vessel", () => {
  const m = quiet(["virus"]);
  const organ = (b: V3) => world.organAt(b.x, b.y, b.z);
  for (const [i, id] of ORGANS.entries()) {
    const list = nav.vessels[i];
    for (let k = 0; k < 24; k++) {
      const s = nav.spots[list[Math.floor((k * list.length) / 24)]];
      const b = newBody(s.x, s.y, s.z, TUBE);
      let t = 0;
      while (organ(b) === i && t++ < 60 * TICK_HZ) stepBody(b, still(), m.space, { speed: 1, rooted: false });
      expect(t / TICK_HZ, `${id}, spot ${k}`).toBeLessThan(60);
    }
  }
});

test("a twin born in a cell gets out, with its owner or when the cell bursts", () => {
  for (const burst of [false, true]) {
    const m = quiet(["bacterium", "virus"]);
    m.tickNo = m.emptyTick;
    const [me, other] = m.fighters;
    put(other, nav.spots[nav.tissue[1][0]]);
    const cell = world.data.cells.findIndex((c, i) => c.enter && c.organ === 0 && c.type !== "fatcell" && nav.cellSpot.has(i));
    put(me, nav.spots[nav.cellSpot.get(cell) as number]);
    me.body.where = cell;
    m.receive(me, still({ buttons: BTN.trait }));
    m.tick();
    const [twin] = m.immune.cells;
    expect(twin.where).toBe(cell);
    if (!burst) put(me, nav.spots[nav.nearest(me.body, TISSUE)]);
    run(m, burst ? INFECT_SECONDS + 0.5 : 3, () => m.receive(me, still()), () => false);
    expect(twin.where).toBe(TISSUE);
  }
});

test("what lies in a cell that bursts is announced where it is now", () => {
  const m = quiet(["virus", "virus", "virus"]);
  const [me, other, third] = m.fighters;
  put(third, nav.spots[nav.tissue[1][0]]);
  const cell = world.data.cells.findIndex((c, i) => c.enter && c.organ === 0 && c.type !== "fatcell" && nav.cellSpot.has(i));
  const spot = nav.spots[nav.cellSpot.get(cell) as number];
  for (const f of [me, other]) {
    put(f, spot);
    f.body.where = cell;
  }
  me.body.x += 4;
  m.strike(other, 999, me, "attack", null, 0);
  const inside = [...m.items.values()].map((i) => i.id);
  expect(inside.length).toBeGreaterThan(0);
  m.drain();
  run(m, 5, () => m.receive(me, still()), () => m.space.burst[cell] === 1);
  const told = m.drain().flatMap((e) => (e.e === "items" ? e.list : []));
  for (const id of inside) if (m.items.has(id)) expect(told.find((i) => i.id === id)?.where).toBe(TISSUE);
});

test("attacks come as often as the rules say", () => {
  const m = quiet(["bacterium", "amoeba"]);
  const [me, foe] = m.fighters;
  const [a, b] = pair(m, 12);
  put(me, a);
  put(foe, b);
  foe.health = 1e6;
  const before = me.attacks;
  run(m, 6, () => m.receive(me, still({ ...look(me.body, foe.body), buttons: BTN.attack })), () => false);
  expect((me.attacks - before) & 255).toBe(Math.round(6 / GERM.bacterium.attack.every));
});

test("a spore in the stream goes along with it, so a teammate who drifts there too can wake it", () => {
  const m = quiet(["virus", "virus", "virus"], "duo", [0, 0, 1]);
  const [me, mate, third] = m.fighters;
  put(third, nav.spots[nav.tissue[1][0]]);
  const s = nav.spots[nav.trunk[20]];
  for (const f of [me, mate]) {
    put(f, s);
    f.body.where = TUBE;
  }
  me.body.x += 1.5;
  m.strike(mate, 999, null, "burst", null, 0);
  expect(mate.life).toBe("spore");
  const from = { ...mate.body };
  const t = run(m, 6, () => m.receive(me, still({ ...look(me.body, mate.body), mz: gap(me.body, mate.body) > 2 ? 1 : 0 })), () => mate.life === "alive");
  expect(t).not.toBeNull();
  expect(gap(from, mate.body)).toBeGreaterThan(60);
});

test("using a trait gives up the protection, and a coat hides from the aim help", () => {
  const m = quiet(["fungus", "virus"]);
  const [me, foe] = m.fighters;
  const [a, b] = pair(m, 9);
  put(me, a);
  put(foe, b);
  me.safeUntil = m.tickNo + 200;
  m.receive(me, still());
  m.tick();
  expect(me.safeUntil).toBeGreaterThan(m.tickNo);
  m.receive(me, still({ buttons: BTN.trait }));
  m.tick();
  expect(me.safeUntil).toBeLessThanOrEqual(m.tickNo);

  const n = quiet(["virus", "parasite"]);
  const [hunter, coated] = n.fighters;
  put(hunter, a);
  put(coated, b);
  n.receive(coated, still({ buttons: BTN.trait }));
  n.tick();
  expect(coated.cloaked).toBe(true);
  // A little off to the side: with the aim help the virions would find it.
  const { yaw, pitch } = look(hunter.body, coated.body);
  run(n, 1.5, () => n.receive(hunter, still({ yaw: yaw + 0.55, pitch, buttons: BTN.attack })), () => false);
  expect(coated.health).toBe(coated.maxHealth);

  // It is hard to see, not untouchable: whoever aims right at it hits, with every kind of attack.
  for (const germ of ["amoeba", "prion", "fungus"] as const) {
    const o = quiet([germ, "parasite"]);
    const [me2, foe2] = o.fighters;
    put(me2, a);
    put(foe2, b);
    o.receive(foe2, still({ buttons: BTN.trait }));
    run(o, 1, () => o.receive(me2, still({ ...sight(me2.body, foe2.body), buttons: BTN.attack })), () => false);
    expect(foe2.health, germ).toBeLessThan(foe2.maxHealth);
  }
});

test("a trait that only protects does not give up the protection after landing", () => {
  const m = quiet(["parasite", "virus"]);
  const [me, foe] = m.fighters;
  const [a, b] = pair(m, 9);
  put(me, a);
  put(foe, b);
  me.safeUntil = m.tickNo + 100;
  m.receive(me, still({ buttons: BTN.trait }));
  m.tick();
  expect(me.cloaked).toBe(true);
  m.strike(me, 30, foe, "attack", null, 0);
  expect(me.health).toBe(me.maxHealth);
});

test("what is held cannot lunge away", () => {
  const m = quiet(["parasite", "fungus"]);
  const [me, foe] = m.fighters;
  const [a, b] = pair(m, 9);
  put(me, a);
  put(foe, b);
  m.hold(me, 2);
  const from = { ...me.body };
  run(m, 1.5, () => m.receive(me, still({ ...look(foe.body, me.body), buttons: BTN.attack })), () => false);
  expect(gap(from, me.body)).toBeLessThan(0.5);
});

test("under a killer T cell the infection stops, and there is time to get out", () => {
  const m = quiet(["virus", "virus"]);
  m.tickNo = m.emptyTick;
  const [me, other] = m.fighters;
  put(other, nav.spots[nav.tissue[1][0]]);
  const cell = world.data.cells.findIndex((c, i) => c.enter && c.organ === 0 && c.type !== "fatcell" && nav.cellSpot.has(i));
  put(me, nav.spots[nav.cellSpot.get(cell) as number]);
  me.body.where = cell;
  run(m, 1, () => m.receive(me, still()), () => false);
  const [x, y, z] = world.data.cells[cell].p;
  const at = nav.spots[nav.nearest({ x, y, z }, TISSUE)];
  const killer = make(m, "tcell", at);
  expect(run(m, 12, () => m.receive(me, still()), () => killer.windup > 0)).not.toBeNull();
  const before = m.sick.get(cell)?.progress ?? 0;
  expect(m.view(me, me).immune[0].target).toBe(me.id);
  run(m, 1.5, () => m.receive(me, still()), () => false);
  expect(m.sick.get(cell)?.progress).toBeCloseTo(before, 1);
  expect(m.space.burst[cell]).toBe(0);
  run(m, 1.5, () => m.receive(me, still()), () => false);
  expect(m.space.burst[cell]).toBe(1);
  expect(me.infected).toBe(0);
  expect(me.health).toBeLessThan(me.maxHealth);
});

test("nobody immune hunts during the quiet start", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const [a, b] = pair(m, 14);
  put(me, a);
  put(other, nav.spots[nav.tissue[1][0]]);
  m.tickNo = m.emptyTick;
  me.hunted = HUNT.kill;
  make(m, "neutrophil", b);
  run(m, 6, () => m.receive(me, still()), () => false);
  expect(me.health).toBe(me.maxHealth);
  expect(m.immune.cells[0].mood).toBe("calm");
});

test("only one bot at a time goes for a person while the body is still large, but whoever is hit hits back", () => {
  const m = new Match("solo", [{ name: "P0", germ: "virus", tint: 0, team: 0, touch: false }], 5, world, nav);
  const [me, ...bots] = m.fighters;
  const [a] = pair(m, 12);
  // Five of them in plain sight, and nobody else to fight.
  const ring = nav.tissue[0].map((i) => nav.spots[i]).filter((p) => gap(p, a) > 8 && gap(p, a) < 22 && m.space.reach(TISSUE, p, a, 1.2) >= 1).slice(0, 5);
  expect(ring).toHaveLength(5);
  for (const f of bots.slice(5)) {
    f.setLife("alive");
    f.setLife("dead");
  }
  for (const f of bots) Object.assign(f, { team: 1 });
  m.immune.cells.length = 0;
  m.tickNo = m.emptyTick + 13 * TICK_HZ;
  const after = () => bots.filter((f) => f.mind?.after === me).length;
  const hold = () => {
    put(me, a);
    me.health = me.maxHealth;
    bots.slice(0, 5).forEach((f, i) => {
      if (f.life === "riding") f.setLife("alive");
      f.body = newBody(ring[i].x, ring[i].y, ring[i].z, TISSUE);
    });
    m.receive(me, still());
  };
  let most = 0;
  run(m, 5, () => {
    hold();
    most = Math.max(most, after());
  }, () => false);
  expect(most).toBe(1);
  const idle = bots.slice(0, 5).find((f) => f.mind?.after !== me) as Fighter;
  m.strike(idle, 5, me, "attack", null, 0);
  expect(idle.mind?.after).toBe(me);
});

test("what a bot throws at somebody else goes past a person, and what it throws at them does not", () => {
  const m = new Match("solo", [{ name: "P", germ: "virus", tint: 0, team: 0, touch: false }], 5, world, nav);
  run(m, 60, () => {}, () => !m.quiet && m.tickNo > m.emptyTick);
  const [me, bot, other] = m.fighters;
  const [a, b] = pair(m, 10);
  for (const f of [me, bot, other]) put(f, f === bot ? b : a);
  bot.mind?.wasHit(m, other);
  const after = bot.mind?.after;
  expect(after).toBeDefined();
  const hits = () => m.foesNear(bot, a, 4, TISSUE);
  if (after !== other) throw new Error("The bot was after somebody already");
  expect(hits()).toContain(other);
  expect(hits()).not.toContain(me);
  // A person's shots know no such manners.
  expect(m.foesNear(me, b, 4, TISSUE)).toContain(bot);
  other.setLife("dead");
  bot.mind?.think(m, bot);
  bot.mind?.wasHit(m, me);
  expect(bot.mind?.after).toBe(me);
  expect(hits()).toContain(me);
});

test("a bot that a person has just hit can hurt them, though it is after somebody else", () => {
  const m = new Match("solo", [{ name: "P", germ: "virus", tint: 0, team: 0, touch: false }], 5, world, nav);
  run(m, 60, () => {}, () => !m.quiet && m.tickNo > m.emptyTick);
  const [me, bot, other] = m.fighters;
  const [a, b] = pair(m, 10);
  for (const f of [me, bot, other]) put(f, f === bot ? b : a);
  bot.mind?.wasHit(m, other);
  expect(m.foesNear(bot, a, 4, TISSUE)).not.toContain(me);
  m.strike(bot, 5, me, "attack", null, 0);
  expect(bot.mind?.after).toBe(other);
  expect(m.foesNear(bot, a, 4, TISSUE)).toContain(me);
});

test("when the hunt is over it is over: nobody waits outside the cell, unless the player has hurt it", () => {
  const m = quiet(["virus", "virus"]);
  m.tickNo = m.emptyTick + 20 * TICK_HZ;
  const [me] = m.fighters;
  const [a] = pair(m, 12);
  put(me, a);
  // Right next to the player, so that they bump into it.
  const c = make(m, "neutrophil", { x: a.x + 5, y: a.y, z: a.z });
  // Somebody else had hurt it, a long time ago.
  c.angry = { at: 1, until: Infinity };
  me.hunted = 1;
  let lost = 0;
  const wait = (seconds: number, until = () => false) => run(m, seconds, () => {
    const h = me.health;
    put(me, a);
    Object.assign(c, { x: a.x + 5, y: a.y, z: a.z });
    me.health = me.maxHealth;
    if (h < me.maxHealth) lost++;
    m.receive(me, still());
  }, until);
  wait(0.8);
  expect(c.target).toBe(me);
  wait(0.6, () => me.hunted === 0);
  lost = 0;
  wait(HUNT.lost - 1);
  expect(c.target).not.toBe(me);
  expect(lost).toBe(0);
  // A cell that bursts beside it, or a cloud meant for somebody else, does not make it angry. What is meant for it does.
  m.immune.hurt(c, 5, me, "burst");
  m.immune.hurt(c, 5, me, "attack");
  wait(1);
  expect(c.target).not.toBe(me);
  me.marked = cellMark(c.id);
  m.immune.hurt(c, 5, me, "attack");
  wait(1);
  expect(c.target).toBe(me);
});

test("a kill right after a hunt starts a new one at once", () => {
  const m = quiet(["virus", "virus", "virus"]);
  m.tickNo = m.emptyTick + 20 * TICK_HZ;
  const [me, victim] = m.fighters;
  const [a, b] = pair(m, 14);
  put(me, a);
  put(victim, b);
  const c = make(m, "neutrophil", b);
  m.immune.forget(me);
  victim.health = 1;
  m.strike(victim, 5, me, "attack", null, 0);
  run(m, 1.5, () => {
    put(me, a);
    m.receive(me, still());
  }, () => c.target === me);
  expect(c.target).toBe(me);
});

test("nobody goes from a full bar to dead in one volley of bots or white cells, but another person may do that", () => {
  const m = new Match("solo", [0, 1].map((i) => ({ name: `P${i}`, germ: "virus" as const, tint: 0, team: i, touch: false })), 5, world, nav);
  m.tickNo = m.emptyTick + 20 * TICK_HZ;
  const [me, person, bot] = m.fighters;
  const full = () => {
    put(me, pair(m, 12)[0]);
    me.health = me.maxHealth;
    me.membrane = me.pain = 0;
    me.kills = 1;
  };
  const hail = (by: Fighter | null, w: "attack" | "neutrophil", dmg: number) => {
    full();
    for (let i = 0; i < 10; i++) if (me.life === "alive") m.strike(me, dmg, by, w, null, 0);
    return me.maxHealth - me.health;
  };
  // A hundred units of health at once, after what a bot's hits are worth on a person.
  expect(hail(null, "neutrophil", 10)).toBeLessThan(65);
  expect(hail(bot, "attack", 35)).toBeLessThan(65);
  full();
  m.strike(me, 60, person, "attack", null, 0);
  expect(me.maxHealth - me.health).toBeCloseTo(60, 0);
});

test("a germ's own white cells and twins do not care how quiet the enemy is", () => {
  for (const kind of ["twin", "neutrophil"] as const) {
    const m = quiet(["bacterium", "virus"]);
    const [me, foe] = m.fighters;
    const [a, b] = pair(m, 12);
    m.tickNo = m.emptyTick + 30 * TICK_HZ;
    const c = make(m, "neutrophil", { x: a.x, y: a.y, z: a.z });
    Object.assign(c, { kind, rule: IMMUNE[kind], health: 1000, team: me.team, owner: me, left: 30 });
    const at = run(m, 6, () => {
      put(me, a);
      put(foe, b);
      m.receive(me, still());
      m.receive(foe, still());
    }, () => foe.health < foe.maxHealth);
    expect(at, kind).not.toBeNull();
    expect(foe.hunted).toBe(0);
  }
});

test("white cells let everybody be who has not killed, a kill brings all of them, and a cell ends it", () => {
  const m = quiet(["bacterium", "virus", "virus"]);
  const [me, victim, other] = m.fighters;
  const [a, b] = pair(m, 14);
  put(other, nav.spots[nav.tissue[1][0]]);
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  const white = make(m, "neutrophil", b);
  /** Seconds like this, with the germ held in place. */
  const wait = (seconds: number, where = TISSUE, buttons = 0) => run(m, seconds, () => {
    put(me, a);
    me.body.where = where;
    m.receive(me, still({ buttons, ...look(a, { x: a.x - (b.x - a.x), y: a.y, z: a.z - (b.z - a.z) }) }));
  }, () => false);

  // In plain sight, and shooting as well: a fight alone is no reason to be hunted.
  wait(4, TISSUE, BTN.attack);
  expect(me.hunted).toBe(0);
  expect(me.health).toBe(me.maxHealth);
  expect(white.mood).toBe("calm");

  put(victim, nav.spots[nav.tissue[0][7]]);
  victim.health = 1;
  m.strike(victim, 5, me, "attack", null, 0);
  expect(me.kills).toBe(1);
  expect(me.hunted).toBeGreaterThan(HUNT.kill - 1);
  wait(1.5);
  expect(white.target).toBe(me);

  const cell = world.data.cells.findIndex((c, i) => c.enter && c.organ === 0 && nav.cellSpot.has(i));
  wait(2, cell);
  expect(me.hunted).toBe(0);
});

test("the way to a marked enemy leads round whatever is in between, and into a cell", () => {
  const rng = makeRng(21);
  let there = 0;
  let tried = 0;
  for (let n = 0; n < 24; n++) {
    const m = quiet(["fungus", "virus"]);
    m.fever.at.forEach((_, i) => (m.fever.at[i] = 1e6 + i));
    const [me, foe] = m.fighters;
    const from = nav.random(nav.tissue[2], rng);
    // Somebody near, but behind something: every third time in a cell.
    const cells = [...nav.cellSpot].filter(([c, id]) => world.data.cells[c].organ === 2 && gap(nav.spots[id], from) < 45);
    const inCell = n % 3 === 0 && cells.length > 0;
    const to = inCell ? nav.spots[cells[Math.floor(rng() * cells.length)][1]] : nav.spots[nav.tissue[2].filter((id) => gap(nav.spots[id], from) > 15 && gap(nav.spots[id], from) < 50 && m.space.reach(TISSUE, from, nav.spots[id], 0.3) < 0.8)[Math.floor(rng() * 5)] ?? -1];
    if (!to) continue;
    tried++;
    put(me, from);
    put(foe, to);
    foe.body.where = to.where;
    const stay = { ...foe.body };
    const at = run(m, 14, () => {
      foe.body = { ...stay };
      foe.health = foe.maxHealth;
      const t = me.way?.to === "foe" ? me.way : foe.body;
      const door = me.way?.to === "foe" && (me.where !== TISSUE || (gap(me.body, t) < 5 && world.tube(t.x, t.y, t.z) < 0));
      m.receive(me, still({ ...look(me.body, t), mz: 1, target: foe.id, buttons: BTN.chase | (door ? BTN.act : 0) }));
    }, () => me.where === foe.where && gap(me.body, foe.body) < 11);
    if (at !== null) there++;
  }
  console.log(`${there} of ${tried} marked enemies reached who were behind something`);
  expect(tried).toBeGreaterThan(15);
  expect(there / tried).toBeGreaterThan(0.9);
});

test("there is a way to an enemy in the middle of nowhere, and looking for one that does not exist costs little", () => {
  const m = quiet(["virus", "virus"]);
  m.tickNo = m.emptyTick + 20 * TICK_HZ;
  const [me, foe] = m.fighters;
  const spots = nav.tissue[0].map((i) => nav.spots[i]);
  // A place in the open far from every spot that ways are made of.
  const rng = makeRng(4);
  let lone: V3 | null = null;
  const o = world.data.organs[0];
  for (let i = 0; i < 40_000 && !lone; i++) {
    const p = { x: o.c[0] + (rng() - 0.5) * o.r * 1.4, y: o.c[1] + (rng() - 0.5) * o.r * 1.4, z: o.c[2] + (rng() - 0.5) * o.r * 1.4 };
    if (world.organAt(p.x, p.y, p.z) === 0 && m.space.clearance(TISSUE, p.x, p.y, p.z) > 1.5 && spots.every((s) => gap(s, p) > 9.5)) lone = p;
  }
  if (!lone) return; // every place has one by now
  put(foe, lone);
  const start = spots.filter((s) => gap(s, foe.body) > 25 && gap(s, foe.body) < 60 && m.space.reach(TISSUE, s, foe.body, 0.3) < 0.8)[0];
  put(me, start);
  run(m, 1, () => {
    foe.body = newBody((lone as V3).x, (lone as V3).y, (lone as V3).z, TISSUE);
    me.body = newBody(start.x, start.y, start.z, TISSUE);
    m.receive(me, still({ target: foe.id, buttons: BTN.chase }));
  }, () => me.way?.to === "foe");
  expect(me.way?.to).toBe("foe");
});

test("leaving the needle early lands in the tissue, staying to the end in the blood", () => {
  const m = quiet(["virus", "virus"]);
  const [early, late] = m.fighters;
  run(m, 40, () => {
    m.receive(early, still({ yaw: 2, buttons: m.depth > 0.5 ? BTN.leave : 0 }));
    m.receive(late, still());
  }, () => early.life === "alive" && late.life === "alive");
  expect(early.where).toBe(TISSUE);
  expect(late.where).toBe(TUBE);
  expect(m.space.clearance(TISSUE, early.body.x, early.body.y, early.body.z)).toBeGreaterThan(0.5);
  expect(m.organOf(early.body)).toBe(ORGANS.indexOf("skin"));
});

test("organs close in pairs, never the skin first, and the last circle shrinks to nothing", () => {
  for (let seed = 0; seed < 30; seed++) {
    const m = new Match("solo", [], seed, world, nav);
    const f = m.fever;
    expect(new Set(f.order).size).toBe(5);
    expect(f.order[0]).not.toBe(ORGANS.indexOf("skin"));
    expect(f.at[0]).toBe(f.at[1]);
    expect(f.at[2]).toBe(f.at[3]);
    expect(organStatus(f, f.order[0], f.at[0])).toBe("closed");
    expect(organStatus(f, f.order[4], f.at[3])).toBe("last");
    expect(circleAt(f, f.at[4]).r).toBeGreaterThan(world.data.organs[f.order[4]].r);
    expect(circleAt(f, f.endTick + 60 * TICK_HZ).r).toBe(0);
    // Its middle has to be somewhere a germ can be.
    expect(m.space.clearance(TISSUE, f.x, f.y, f.z)).toBeGreaterThan(0.9);
  }
});

/** Swims straight at a point, as someone would who only follows the sign. */
const towards = (f: Fighter, p: V3): Partial<Input> => ({ ...look(f.body, p), mz: 1 });

test("whoever simply follows the sign gets out of a burning organ", () => {
  for (const [organ, id] of ORGANS.entries()) {
    const m = quiet(["virus", "virus"]);
    const [me, other] = m.fighters;
    put(other, nav.spots[nav.tissue[(organ + 1) % 5][0]]);
    // The order of closing is made up so that this one is on its last seconds.
    m.fever.order = [organ, ...m.fever.order.filter((o) => o !== organ)];
    const starts = nav.tissue[organ].filter((_, i, all) => i % Math.ceil(all.length / 36) === 0);
    const times: number[] = [];
    for (const start of starts) {
      m.tickNo = m.fever.at[0] - 20 * TICK_HZ;
      put(me, nav.spots[start]);
      me.health = other.health = 1e6;
      me.way = null;
      const t = run(m, 40, () => m.receive(me, still(me.way ? towards(me, me.way) : {})), () => me.where === TUBE);
      times.push(t ?? Infinity);
    }
    times.sort((a, b) => a - b);
    const out = times.filter((t) => t < Infinity).length;
    console.log(`${id}: ${out} of ${times.length} get out, half within ${times[times.length >> 1].toFixed(1)} s, nine in ten within ${times[Math.floor(times.length * 0.9)].toFixed(1)} s`);
    expect(out / times.length, id).toBeGreaterThan(0.94);
  }
}, 30_000);

test("whoever is in the blood of an organ that will burn stays in it, even when swimming ahead", () => {
  const m = quiet(["virus"]);
  for (const organ of [0, 2, 4]) {
    m.fever.order = [organ, ...m.fever.order.filter((o) => o !== organ)];
    shutOrgans(m.space, m.fever, m.fever.at[0] - FEVER.warn * TICK_HZ + 1);
    expect(m.space.shut[organ]).toBe(0);
    for (const id of nav.vessels[organ].filter((_, i, all) => i % Math.ceil(all.length / 12) === 0)) {
      const b = newBody(nav.spots[id].x, nav.spots[id].y, nav.spots[id].z, TUBE);
      for (let t = 0; t < 20 * TICK_HZ; t++) stepBody(b, still({ mz: 1, yaw: id, pitch: (id % 5) / 5 - 0.4 }), m.space, { speed: 1, rooted: false });
      expect(b.where).toBe(TUBE);
    }
  }
});

test("the sign also leads into the last circle, from between the cells and from the blood", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const last = m.fever.order[4];
  put(other, nav.spots[nav.tissue[(last + 1) % 5][0]]);
  let arrived = 0;
  const some = (list: number[], n: number) => list.filter((_, i, all) => i % Math.ceil(all.length / n) === 0);
  const starts = [...some(nav.tissue[last], 24), ...some(nav.vessels[last], 24)];
  for (const start of starts) {
    m.tickNo = m.fever.at[4] + 20 * TICK_HZ;
    put(me, nav.spots[start]);
    me.body.where = nav.spots[start].where;
    me.health = other.health = 1e6;
    me.way = null;
    const t = run(m, 60, () => m.receive(me, still(me.way ? towards(me, me.way) : {})), () => me.where !== TUBE && gap(me.body, m.circle) < Math.max(m.circle.r, 12));
    if (t !== null) arrived++;
  }
  console.log(`last circle: ${arrived} of ${starts.length} get there`);
  expect(arrived / starts.length).toBeGreaterThan(0.85);
}, 30_000);

test("a teammate's spore wakes when someone stays with it", () => {
  const m = quiet(["virus", "fungus", "amoeba"], "duo", [0, 0, 1]);
  const [a, b, foe] = m.fighters;
  const [p, q] = pair(m, 13);
  put(a, p);
  put(b, q);
  put(foe, nav.spots[nav.tissue[1][0]]);
  m.strike(b, 500, null, "neutrophil", null, 0);
  expect(b.life).toBe("spore");
  put(a, { x: b.body.x + 1.5, y: b.body.y, z: b.body.z });
  const t = run(m, 6, () => m.receive(a, still()), () => b.life === "alive");
  expect(t).toBeCloseTo(REVIVE_SECONDS, 0);
  // Freshly woken it is protected for a moment.
  m.strike(b, 500, null, "neutrophil", null, 0);
  expect(b.life).toBe("alive");
  run(m, 2, () => m.receive(a, still()), () => false);
  m.strike(b, 500, null, "neutrophil", null, 0);
  m.strike(a, 500, null, "neutrophil", null, 0);
  expect(a.life).toBe("dead");
  expect(b.life).toBe("dead");
  expect(() => b.setLife("alive")).toThrow("Illegal life change");
});

test("a weapon stays when another one lies in the way, and a used-up one gives way to the germ's own attack", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const [a, b] = pair(m, 14);
  put(me, a);
  put(other, nav.spots[nav.tissue[1][0]]);
  const drop = (kind: "clot" | "nerve", charges: number) => m.items.set(999, { id: 999, kind, charges, ...a, where: TISSUE });
  drop("nerve", WEAPONS.nerve.charges);
  run(m, 0.2, () => m.receive(me, still()), () => false);
  expect(me.weapon?.id).toBe("nerve");
  drop("clot", WEAPONS.clot.charges);
  run(m, 0.2, () => m.receive(me, still()), () => false);
  expect(me.weapon?.id).toBe("nerve");
  me.weapon = { id: "clot", charges: 1 };
  m.items.clear();
  run(m, 0.3, () => m.receive(me, still({ ...look(a, b), buttons: BTN.attack })), () => me.weapon === null);
  expect(me.weapon).toBeNull();
});

test("bots finish matches in every mode, and every team gets its own place", () => {
  for (const mode of ["solo", "duo", "squad"] as const) {
    const m = new Match(mode, [], 11, world, nav);
    while (!m.over && m.tickNo < 420 * TICK_HZ) {
      m.tick();
      m.drain();
      for (const f of m.fighters) if (f.life === "alive" && f.body.crossT <= 0) expect(m.space.clearance(f.where, f.body.x, f.body.y, f.body.z)).toBeGreaterThan(-0.4);
    }
    expect(m.over).toBe(true);
    const places = m.standings().map((s) => s.place);
    expect(places[0]).toBe(1);
    expect(places.every((p) => p >= 1 && p <= 24)).toBe(true);
  }
}, 90_000);

test("inputs and snapshots survive the wire", () => {
  const i = still({ seq: 70000, mx: -1, mz: 0.5, yaw: 4.2, pitch: -0.7, buttons: 41, seenTick: 1234 });
  const back = decodeInput(encodeInput(i));
  expect(back?.seq).toBe(70000);
  expect(back?.yaw).toBeCloseTo(4.2, 3);
  expect(decodeInput(new ArrayBuffer(3))).toBeNull();

  const m = new Match("squad", [{ name: "A", germ: "prion", tint: 2, team: 0, touch: true }], 5, world, nav);
  while (m.tickNo < m.emptyTick + 25 * TICK_HZ) m.tick();
  const me = m.fighters[0];
  me.weapon = { id: "phages", charges: 5 };
  const sent = m.view(me, me);
  const got = decodeSnapshot(encodeSnapshot(sent, me.body));
  expect(got.tick).toBe(sent.tick);
  expect(got.self?.weapon).toEqual({ id: "phages", charges: 5 });
  expect(got.self?.body.where).toBe(me.where);
  expect(got.fighters.map((f) => f.id)).toEqual(sent.fighters.map((f) => f.id));
  got.fighters.forEach((f, k) => {
    expect(f.x).toBeCloseTo(sent.fighters[k].x, 1);
    expect(f.where).toBe(sent.fighters[k].where);
    expect(f.flags).toBe(sent.fighters[k].flags);
  });
  got.immune.forEach((c, k) => expect([c.kind, c.mood, c.target]).toEqual([sent.immune[k].kind, sent.immune[k].mood, sent.immune[k].target]));
  expect(got.mates).toHaveLength(sent.mates.length);
  for (const to of ["blood", "zone", "cell"] as const) {
    if (!sent.self) throw new Error("Whoever plays gets news of themselves");
    const way = { x: me.body.x + 20, y: me.body.y - 10, z: me.body.z, to };
    const { self } = decodeSnapshot(encodeSnapshot({ ...sent, self: { ...sent.self, way } }, me.body));
    expect(self?.way?.to).toBe(to);
    expect(self?.way?.x).toBeCloseTo(way.x, 1);
  }
  expect(decodeSnapshot(encodeSnapshot({ ...sent, self: sent.self && { ...sent.self, way: null } }, me.body)).self?.way).toBeNull();
});

test("only well-formed messages get through", () => {
  expect(parseClientMsg('{"t":"join","name":"x","germ":"virus","tint":1,"code":null,"mode":"solo","touch":true}')?.t).toBe("join");
  expect(parseClientMsg('{"t":"join","name":"x","germ":"dragon","tint":1,"code":null,"mode":"solo"}')).toBeNull();
  expect(parseClientMsg('{"t":"join","germ":"virus","mode":"__proto__"}')).toBeNull();
  expect(parseClientMsg('{"t":"join","name":"x","germ":"virus","tint":1,"code":"ABC","mode":"solo"}')).toBeNull();
  expect(parseClientMsg('{"t":"ping","x":1,"y":null,"z":2}')).toBeNull();
  expect(parseClientMsg('{"t":"go","organ":2}')).toEqual({ t: "go", organ: 2 });
  expect(parseClientMsg('{"t":"go","organ":-1}')).toEqual({ t: "go", organ: -1 });
  for (const organ of ["5", "-2", "1.5", '"liver"', "null"]) expect(parseClientMsg(`{"t":"go","organ":${organ}}`)).toBeNull();
  expect(parseClientMsg("[]")).toBeNull();
  expect(parseClientMsg("{")).toBeNull();
});

test("only what is of use is taken, and the signs follow the same rule", () => {
  const m = quiet(["virus", "virus"]);
  const [me] = m.fighters;
  put(me, nav.spots[nav.tissue[0][0]]);
  const lay = (kind: Item["kind"], charges = 0) => {
    m.items.clear();
    m.items.set(1, { id: 1, kind, charges, x: me.body.x, y: me.body.y, z: me.body.z, where: TISSUE });
    const wanted = takes(me, m.items.get(1) as Item);
    run(m, 0.2, () => m.receive(me, still()), () => false);
    expect(m.items.has(1), `${kind} ${charges}`).toBe(!wanted);
    return wanted;
  };
  me.health = me.maxHealth;
  me.membrane = MAX_MEMBRANE;
  expect(lay("sugar")).toBe(false);
  expect(lay("membrane")).toBe(false);
  me.health = me.maxHealth - 20;
  expect(lay("sugar")).toBe(true);
  const weapon = (): Carried | null => me.weapon;
  me.weapon = null;
  expect(lay("clot", 6)).toBe(true);
  expect(weapon()).toEqual({ id: "clot", charges: 6 });
  // Full already, and nobody loses a full one by swimming past something. Nearly used up it is swapped, but not for one with even less in it.
  expect(lay("clot", 6)).toBe(false);
  expect(lay("nerve", 8)).toBe(false);
  me.weapon = { id: "clot", charges: 2 };
  expect(lay("nerve", 1)).toBe(false);
  expect(lay("nerve", 8)).toBe(true);
  expect(weapon()).toEqual({ id: "nerve", charges: 8 });
  me.weapon = { id: "nerve", charges: 3 };
  expect(lay("nerve", 2)).toBe(true);
  expect(weapon()).toEqual({ id: "nerve", charges: 5 });
});

test("what lay in a cell that stands in the wall of the skin comes within reach when it bursts", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  put(other, nav.spots[nav.tissue[1][0]]);
  let looked = 0;
  for (const [cell, id] of nav.cellSpot) {
    const c = world.data.cells[cell];
    if (c.organ !== 0 || c.p[1] < 30 || looked >= 12) continue;
    looked++;
    m.items.clear();
    m.items.set(1, { id: 1, kind: "nerve", charges: 8, x: c.p[0], y: c.p[1] + c.r[1] * 0.6, z: c.p[2], where: cell });
    put(me, nav.spots[id]);
    me.body.where = cell;
    run(m, INFECT_SECONDS + 1, () => m.receive(me, still()), () => m.space.burst[cell] === 1);
    const item = m.items.get(1);
    if (item) expect(m.space.clearance(TISSUE, item.x, item.y, item.z), `cell ${cell}`).toBeGreaterThan(0.9);
    else expect(me.weapon?.id).toBe("nerve");
    me.weapon = null;
  }
  expect(looked).toBe(12);
});

test("a teammate's health is told as a share of what that germ can have", () => {
  const m = quiet(["virus", "fungus", "amoeba"], "duo", [0, 0, 1]);
  const [me, mate] = m.fighters;
  mate.health = mate.maxHealth / 2;
  expect(m.view(me, me).mates[0].health).toBeCloseTo(50, 5);
});

test("the fever does half its damage to whoever is already in the blood", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const organ = m.fever.order[0];
  m.tickNo = m.fever.at[0] + 5 * TICK_HZ;
  // In the middle of the organ, or the stream would have it outside within these two seconds.
  const inside = nav.vessels[organ].map((id) => nav.spots[id]).filter((p) => {
    world.tube(p.x, p.y, p.z);
    return world.organAt(p.x, p.y, p.z) === organ && world.data.tubes[world.nearTube].kind === "capillary";
  });
  put(me, inside[Math.floor(inside.length / 2)]);
  me.body.where = TUBE;
  put(other, nav.spots[nav.tissue[organ][5]]);
  me.health = other.health = 1e6;
  run(m, 2, () => {
    m.receive(me, still());
    m.receive(other, still());
  }, () => false);
  const [inBlood, outside] = [1e6 - me.health, 1e6 - other.health];
  expect(outside).toBeCloseTo(2 * FEVER.dps[1], 0);
  expect(inBlood / outside).toBeCloseTo(FEVER.inBlood, 1);
});

test("every cell that stands open can be got into from the open, and has a nucleus to show it", () => {
  const open = nav.openCells();
  expect(world.data.cells.flatMap((c, i) => (c.enter && !(open.has(i) && c.n[3] > 0) ? [i] : []))).toEqual([]);
});
