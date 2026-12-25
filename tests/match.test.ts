import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Pilot } from "../shared/act.ts";
import { ARM, NO_MARK, canSee, cellMark, lensFrom, lensOf, offAxis } from "../shared/aim.ts";
import { BODY_R, BTN, newBody, type Input } from "../shared/body.ts";
import { circleAt, nextCircle, safety } from "../shared/fever.ts";
import { Fight, type Candidate, type Look } from "../shared/fight.ts";
import { WEAPONS, takes, type Carried, type Item } from "../shared/items.ts";
import { OPEN, PLACES, type PlaceId } from "../shared/land.ts";
import { gap, lookDir, makeRng, pitchOf, yawOf, type V3 } from "../shared/math.ts";
import { FLAG, decodeInput, decodeInputs, decodeSnapshot, encodeInput, encodeSnapshot, joinInputs } from "../shared/protocol.ts";
import { BITE, DROP, FEVER, GERM, GERMS, HUNT, IMMUNE, INFECT_SECONDS, MAX_MEMBRANE, REVIVE_SECONDS, TICK_HZ, type Germ, type ImmuneKind, type Mode } from "../shared/rules.ts";
import type { Fighter } from "../server/fighter.ts";
import type { ImmuneCell } from "../server/immune.ts";
import type { Ground } from "../server/ground.ts";
import { loadLand } from "../server/land-file.ts";
import { preyOf } from "../server/combat.ts";
import { Match } from "../server/match.ts";
import { parseClientMsg } from "../server/parse.ts";
import { sceneOf } from "../scripts/scene.ts";

// All files run at once, and on a busy machine even loading the land can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let ground: Ground;
beforeAll(async () => {
  ground = await loadLand();
});

const still = (over: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: 0, target: NO_MARK, ...over });
/** Where a germ's middle is when it stands at a spot. */
const on = (x: number, z: number): V3 => ({ x, y: ground.land.floor(x, z) + BODY_R, z });
const person = (germ: Germ, team: number, name = "P") => ({ name, germ, tint: 0, team, touch: false });

/** A match with only the people given: every bot is taken out, so nothing disturbs the test. */
function quiet(germs: Germ[], mode: Mode = "solo", teams = germs.map((_, i) => i)): Match {
  const m = new Match(mode, germs.map((germ, i) => person(germ, teams[i], `P${i}`)), 3, ground);
  for (const f of m.fighters.slice(germs.length)) if (f.life === "riding") {
    f.setLife("alive");
    f.setLife("dead");
  }
  m.immune.cells.length = 0;
  m.items.clear();
  return m;
}
/** Puts someone at an open spot, ready to play. */
function put(f: Fighter, p: V3): void {
  if (f.life === "riding") f.setLife("alive");
  f.body = Object.assign(newBody(p.x, ground.land.floor(p.x, p.z) + BODY_R, p.z), { ground: true });
  f.safeUntil = 0;
}
/** Puts someone into a cell. */
function hide(f: Fighter, cell: number): void {
  put(f, cellSpot(cell));
  f.body.where = cell;
}
const cellSpot = (cell: number): V3 => on(ground.land.data.cells[cell].p[0], ground.land.data.cells[cell].p[2]);
/** The nth cell of a place. */
function cellIn(place: PlaceId, n = 0): number {
  const found = ground.land.data.cells.flatMap((c, i) => (c.place === PLACES.indexOf(place) ? [i] : []))[n];
  if (found === undefined) throw new Error(`No cell ${n} in the ${place}`);
  return found;
}
/** Somewhere at the other end of the body, out of everybody's way. */
const far = (n = 0): V3 => ground.random(makeRng(90 + n), PLACES.indexOf("foot"));

/** Level, dry, open ground: two spots so far apart, with nothing between them or beside them. */
function pair(m: Match, apart: number, seed = 1): [V3, V3] {
  const { land } = ground;
  const rng = makeRng(seed);
  for (let n = 0; n < 40_000; n++) {
    const a = ground.random(rng);
    const way = rng() * 6.28;
    const [dx, dz] = [Math.cos(way), Math.sin(way)];
    const [ya, yb] = [a.y, land.floor(a.x + dx * apart, a.z + dz * apart)];
    let fine = land.edge(a.x, a.z) > 25 && Math.abs(yb - ya) < 1.5;
    // Level behind the first one as well: that is where the lens of somebody is who looks at the second.
    for (let d = -13; fine && d <= apart + 3; d += 1.5) for (const side of [-3, 0, 3]) {
      const [x, z] = [a.x + dx * d - dz * side, a.z + dz * d + dx * side];
      const y = land.floor(x, z);
      if (land.wet(x, z) || Math.abs(y - (ya + ((yb - ya) * d) / apart)) > 1.2 || m.space.clearance(OPEN, x, y + 2.5, z) < 2) fine = false;
    }
    if (fine) return [on(a.x, a.z), on(a.x + dx * apart, a.z + dz * apart)];
  }
  throw new Error(`No level ground for two ${apart} apart`);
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
    const l = lensFrom(ARM.open, view.yaw, view.pitch);
    const d = lookDir(view.yaw, view.pitch);
    const p = { x: a.x + l.x + d.x * ARM.open, y: a.y + l.y + d.y * ARM.open, z: a.z + l.z + d.z * ARM.open };
    view = before ? look(b, p) : look(p, b);
  }
  return view;
}
/** Runs until something is true. Returns the seconds it took, or null. */
function run(m: Match, seconds: number, each: () => void, until: () => boolean): number | null {
  for (let i = 0; i < seconds * TICK_HZ; i++) {
    each();
    m.tick();
    if (until()) return i / TICK_HZ;
  }
  return null;
}
/** One of the body's own, put where the test needs it. */
function make(m: Match, kind: ImmuneKind, p: V3): ImmuneCell {
  const immune = m.immune as unknown as { add(kind: ImmuneKind, p: V3, where: number, home: ImmuneCell["home"], owner: null): ImmuneCell };
  return immune.add(kind, p, OPEN, { x: p.x, z: p.z, r: 60 }, null);
}

test("every germ can kill with nothing but its own attack, in a few seconds", () => {
  for (const germ of GERMS) {
    const m = quiet([germ, "bacterium"]);
    const [me, foe] = m.fighters;
    const [a, b] = pair(m, Math.min(GERM[germ].attack.range * 0.6, 16));
    put(me, a);
    put(foe, b);
    const t = run(m, 15, () => {
      me.budget = 1;
      m.receive(me, still({ ...look(me.body, foe.body), buttons: BTN.attack, seenTick: m.tickNo }));
    }, () => foe.life === "dead");
    expect(t, germ).not.toBeNull();
    // Long enough to turn round and get away, too short to do that while one is being followed.
    expect(t as number, germ).toBeGreaterThan(1.4);
    expect(t as number, germ).toBeLessThan(5);
    expect(me.kills).toBe(1);
  }
});

test("whoever is in the middle of the picture gets hit, near or far, though the player's own germ is right there", () => {
  let tried = 0;
  for (const germ of GERMS) for (const apart of [3.9, 5, 7, 10]) for (const seed of [1, 2]) {
    // Out of its reach.
    if (apart > GERM[germ].attack.range) continue;
    const m = quiet([germ, "bacterium"]);
    const [me, foe] = m.fighters;
    const [a, q] = pair(m, 14, seed);
    const b = on(a.x + ((q.x - a.x) * apart) / 14, a.z + ((q.z - a.z) * apart) / 14);
    put(me, a);
    put(foe, b);
    const view = sight(a, b);
    // Not a test of the rule itself, but of whether this is the picture it is meant to be.
    expect(offAxis(lensOf(me.body, view.yaw, view.pitch, m.space), view.yaw, view.pitch, b), `${apart}`).toBeLessThan(0.05);
    // Both stand still, so that it is the same picture all the time. A hit counts where the enemy was seen, so there has to be a moment before it.
    const stay = () => Object.assign(foe.body, b);
    run(m, 0.6, () => (stay(), m.receive(me, still(view))), () => false);
    run(m, 1.2, () => (stay(), m.receive(me, still({ ...view, buttons: BTN.attack }))), () => foe.health < foe.maxHealth);
    expect(foe.health, `${germ}, ${apart} units off`).toBeLessThan(foe.maxHealth);
    tried++;
  }
  expect(tried).toBeGreaterThan(40);
});

test("an enemy close behind the germ, between it and the lens, is hit by whoever looks towards them as far as the ground lets them", () => {
  for (const germ of GERMS) for (const apart of [3.9, 5]) {
    const m = quiet([germ, "bacterium"]);
    const [me, foe] = m.fighters;
    const [a, q] = pair(m, 14);
    const b = on(a.x + ((q.x - a.x) * apart) / 14, a.z + ((q.z - a.z) * apart) / 14);
    put(me, a);
    put(foe, b);
    // The lens cannot go under the ground, so what is this close behind cannot be brought to the very middle: a level look at it.
    const view = { yaw: look(b, a).yaw, pitch: -0.45 };
    const stay = () => Object.assign(foe.body, b);
    run(m, 0.6, () => (stay(), m.receive(me, still(view))), () => false);
    run(m, 1.2, () => (stay(), m.receive(me, still({ ...view, buttons: BTN.attack }))), () => foe.health < foe.maxHealth);
    expect(foe.health, `${germ}, ${apart} units behind`).toBeLessThan(foe.maxHealth);
  }
});

test("what is marked on the player's screen is what gets hit, and nothing out of reach or out of sight", () => {
  const m = quiet(["bacterium", "fungus", "fungus"]);
  const [me, near, off] = m.fighters;
  const [a, b] = pair(m, 12);
  put(me, a);
  put(near, b);
  // Both are to be seen. The one that is marked is a little off, the other one is right under the crosshair.
  const way = { x: (b.x - a.x) / 12, z: (b.z - a.z) / 12 };
  put(off, on(a.x + way.x * 7 - way.z * 2.4, a.z + way.z * 7 + way.x * 2.4));
  run(m, 0.6, () => m.receive(me, still(sight(me.body, near.body))), () => false);
  run(m, 0.8, () => m.receive(me, still({ ...sight(me.body, near.body), target: off.id, buttons: BTN.attack })), () => off.health < off.maxHealth);
  expect(off.health).toBeLessThan(off.maxHealth);
  const before = near.health;
  // A mark on somebody who is a hundred units away counts for nothing: then it is whoever is under the crosshair.
  const gone = off.body.x > 0 ? -100 : 100;
  off.body.x += gone;
  off.body.y = ground.land.floor(off.body.x, off.body.z) + BODY_R;
  run(m, 1, () => m.receive(me, still({ ...sight(me.body, near.body), target: off.id, buttons: BTN.attack })), () => near.health < before);
  expect(near.health).toBeLessThan(before);
});

/** Spots with something between them: a hill, or else a cell. */
function hidden(m: Match, between: "hill" | "cell", least: number, most: number): [V3, V3] {
  const rng = makeRng(between === "hill" ? 5 : 6);
  const { land } = ground;
  for (let n = 0; n < 20_000; n++) {
    const a = between === "hill" ? ground.random(rng) : null;
    const cell = between === "cell" ? land.data.cells[Math.floor(rng() * land.data.cells.length)] : null;
    const way = rng() * 6.28;
    const d = least + rng() * (most - least);
    const p = a ?? { x: (cell as { p: number[] }).p[0] - (Math.cos(way) * d) / 2, z: (cell as { p: number[] }).p[2] - (Math.sin(way) * d) / 2 };
    const q = { x: p.x + Math.cos(way) * d, z: p.z + Math.sin(way) * d };
    const fits = (s: { x: number; z: number }) => ground.ways.reaches(s.x, s.z) && m.space.clearance(OPEN, s.x, land.floor(s.x, s.z) + 1, s.z) > 0.9;
    if (!fits(p) || !fits(q)) continue;
    const [u, v] = [on(p.x, p.z), on(q.x, q.z)];
    // How high the ground stands over the straight line between the two, and how near that line passes the middle of the cell.
    let rise = -Infinity;
    for (let k = 1; k < 20; k++) rise = Math.max(rise, land.floor(u.x + ((v.x - u.x) * k) / 20, u.z + ((v.z - u.z) * k) / 20) - (u.y + ((v.y - u.y) * k) / 20));
    if (between === "hill" && rise > 5) return [u, v];
    if (cell && rise < 0.5 && cell.p[1] + cell.r[1] > Math.max(u.y, v.y) + 3) return [u, v];
  }
  throw new Error(`Nothing hides behind a ${between}`);
}

test("the mark and the shot go over small bumps, and not through hills or cells", () => {
  const { land } = ground;
  const m = quiet(["bacterium", "virus"]);
  const rng = makeRng(8);
  let bumpy = 0;
  let unseen = 0;
  for (let n = 0; n < 40_000 && bumpy < 300; n++) {
    const a = ground.random(rng);
    const way = rng() * 6.28;
    const d = 12 + rng() * 20;
    const b = on(a.x + Math.cos(way) * d, a.z + Math.sin(way) * d);
    const u = on(a.x, a.z);
    let fine = ground.ways.reaches(b.x, b.z);
    let rough = 0;
    for (let t = 0; fine && t <= 1; t += 1 / d) {
      const [x, z] = [u.x + (b.x - u.x) * t, u.z + (b.z - u.z) * t];
      const over = land.floor(x, z) - (u.y - BODY_R + (b.y - u.y) * t);
      // Bumps of up to two units, and nothing standing anywhere near.
      if (over > 2 || m.space.clearance(OPEN, x, land.floor(x, z) + 7, z) < 6.5) fine = false;
      rough = Math.max(rough, over);
    }
    if (!fine || rough < 0.6) continue;
    bumpy++;
    if (!canSee({ ...u, where: OPEN }, { ...b, where: OPEN, r: 1 }, m.space)) unseen++;
  }
  expect(bumpy).toBeGreaterThan(100);
  expect(unseen).toBe(0);
  for (const between of ["hill", "cell"] as const) {
    const [a, b] = hidden(m, between, 14, 30);
    expect(canSee({ ...a, where: OPEN }, { ...b, where: OPEN, r: 1 }, m.space), between).toBe(false);
    const [me, foe] = m.fighters;
    put(me, a);
    put(foe, b);
    run(m, 0.6, () => m.receive(me, still()), () => false);
    // Marked or not, and however long the button is held: a cloud or a lash of one germ, or a ray, does not get through.
    for (const germ of ["fungus", "amoeba", "prion"] as const) {
      me.germ = germ;
      run(m, 2, () => (put(me, a), put(foe, b), m.receive(me, still({ ...look(a, b), target: foe.id, buttons: BTN.attack }))), () => false);
      expect(foe.health, `${germ} through a ${between}`).toBe(foe.maxHealth);
    }
    me.germ = "bacterium";
  }
});

test("shots skim over the bumps of the ground, and a steep slope stops them", () => {
  const { land } = ground;
  const m = quiet(["bacterium", "virus"]);
  const [me] = m.fighters;
  const rng = makeRng(9);
  const tried = { bumps: 0, wall: 0 };
  /** Nothing that stands anywhere near the line. */
  const bare = (x: number, z: number) => {
    const y = land.floor(x, z) + 1;
    return !land.cellsNear(x, z).some((i) => land.cellDistance(i, x, y, z) < 4) && !land.solidsNear(x, z).some((i) => land.solidDistance(i, x, y, z) < 4);
  };
  for (let n = 0; n < 400_000 && (tried.bumps < 100 || tried.wall < 40); n++) {
    const p = ground.random(rng);
    const way = rng() * 6.28;
    const [dx, dz] = [Math.cos(way), Math.sin(way)];
    let high = 0;
    let low = 0;
    let wall = 99;
    for (let d = 1; d <= 26; d += 1) {
      const h = land.floor(p.x + dx * d, p.z + dz * d) - p.y;
      // It starts half a unit over the middle of the germ.
      if (h > 4.6) wall = Math.min(wall, d);
      high = Math.max(high, h);
      low = Math.min(low, h);
    }
    const bumpy = high > 1.2 && high < 3 && low > -3;
    const kind = bumpy && tried.bumps < 100 ? "bumps" : wall < 20 && tried.wall < 40 ? "wall" : null;
    if (!kind) continue;
    let room = true;
    for (let d = 0; d <= 26 && room; d += 2) room = bare(p.x + dx * d, p.z + dz * d);
    if (!room) continue;
    tried[kind]++;
    put(me, p);
    m.shots.list.length = 0;
    m.shots.add("toxin", me, { x: dx, y: 0, z: dz }, 60, 1, 26, null, 0);
    const [shot] = m.shots.list;
    let went = 0;
    while (m.shots.list.length > 0) {
      m.shots.update();
      went = Math.hypot(shot.x - p.x, shot.z - p.z);
    }
    if (kind === "bumps") expect(went, `over bumps from ${p.x},${p.z} towards ${way}`).toBeGreaterThan(24);
    else expect(went, `into a slope from ${p.x},${p.z} towards ${way}`).toBeLessThan(wall + 2);
  }
  expect(tried).toEqual({ bumps: 100, wall: 40 });
});

test("a click always goes for somebody near: under the crosshair, else on the screen, else behind one's back", () => {
  const m = quiet(["virus", "virus", "virus", "virus"]);
  const [a, b] = pair(m, 16);
  const ahead = { yaw: look(a, b).yaw, pitch: 0 };
  const at = (turn: number, d: number, mark: number, over: Partial<Candidate> = {}): Candidate => {
    const dir = lookDir(ahead.yaw + turn, ahead.pitch);
    return { x: a.x + dir.x * d, y: a.y + dir.y * d, z: a.z + dir.z * d, where: OPEN, r: 1, mark, germ: mark, immune: null, ...over };
  };
  const click = (list: Candidate[], hurtBy: number | null = null) => {
    const fight = new Fight(ground.ways);
    const from = { ...a, where: OPEN };
    fight.look({ space: m.space, from, eye: lensOf(from, ahead.yaw, ahead.pitch, m.space), yaw: ahead.yaw, pitch: ahead.pitch, range: 30, cone: 0.4, list, hurtBy, held: true, sent: false, runs: null, flick: 0, now: 1 });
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
  const f = { ...from, where: OPEN };
  return { space: m.space, from: f, eye: lensOf(f, v.yaw, v.pitch, m.space), ...v, range: 30, cone: 0.4, list: [], hurtBy: null, held: false, sent: false, runs: null, flick: 0, now: 1, ...over };
}
const someone = (p: V3, mark: number, over: Partial<Candidate> = {}): Candidate => ({ x: p.x, y: p.y, z: p.z, where: OPEN, r: 1, mark, germ: mark, immune: null, ...over });

test("whoever sends the germ elsewhere while the button is down is not at it again before that is done", () => {
  const m = quiet(["virus", "virus"]);
  const [a, b] = pair(m, 16);
  const fight = new Fight(ground.ways);
  const go = (held: boolean, now: number, sent = false) => fight.look(eyes(m, a, b, { list: [someone(b, 1)], held, now, sent }));
  go(true, 1);
  go(true, 1.5);
  expect(fight.on).toBe(true);
  fight.stop();
  for (let now = 1.6; now < 4; now += 0.1) go(true, now, true);
  expect(fight.on).toBe(false);
  // It is there. Many never let go of the button: that must not be the end of all fighting.
  for (let now = 4; now < 4.4; now += 0.1) go(true, now);
  expect(fight.on).toBe(false);
  for (let now = 4.4; now < 5; now += 0.1) go(true, now);
  expect(fight.on).toBe(true);
  // Or at once, for whoever presses again.
  fight.stop();
  go(false, 5);
  go(true, 5.1);
  expect(fight.on).toBe(true);
});

test("a found weapon is saved for whoever is in reach, one's own is not, and one click always throws", () => {
  const m = quiet(["virus", "virus"]);
  const [a, b] = pair(m, 24);
  const at = (range: number) => {
    const fight = new Fight(ground.ways);
    for (let now = 1; now < 2; now += 0.1) fight.look(eyes(m, a, b, { list: [someone(b, 1)], range, held: true, now }));
    return fight;
  };
  const [near, far, nobody] = [at(30), at(10), new Fight(ground.ways)];
  expect([near, far].map((f) => f.on)).toEqual([true, true]);
  // The button is down: in reach, on the way there, and with nobody around.
  expect([near, far, nobody].map((f) => f.fires(true, false, true))).toEqual([true, false, false]);
  expect([near, far, nobody].map((f) => f.fires(true, false, false))).toEqual([true, true, true]);
  expect([near, far, nobody].map((f) => f.fires(true, true, true))).toEqual([true, false, true]);
  // And up: the germ goes on by itself.
  expect([near, far, nobody].map((f) => f.fires(false, false, true))).toEqual([true, false, false]);
});

test("one click goes after somebody into the cell they have slipped into", () => {
  const m = quiet(["virus", "virus"]);
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  const [me, foe] = m.fighters;
  const cell = cellIn("liver", 2);
  put(me, outside(m, cell, 14));
  hide(foe, cell);
  const stay = { ...foe.body };
  const fight = new Fight(ground.ways);
  let t = 0;
  const inside = run(m, 7, () => {
    foe.body = { ...stay };
    foe.health = foe.maxHealth;
    const view = look(me.body, foe.body);
    fight.look({ space: m.space, from: { ...me.body }, eye: lensOf(me.body, view.yaw, view.pitch, m.space), ...view, range: GERM.virus.attack.range, cone: 0.4, list: [{ ...someone(foe.body, foe.id), where: foe.where }], hurtBy: null, held: t === 0, sent: false, runs: null, flick: 0, now: t++ / TICK_HZ });
    m.receive(me, still(fight.steer({ mx: 0, mz: 0, ...view, buttons: 0 }, me.body, m.space)));
  }, () => me.where === cell);
  expect(inside).not.toBeNull();
  // And there it goes on by itself.
  expect(fight.on).toBe(true);
});

test("a button that is held down goes for whoever hurts the player from behind", () => {
  const m = quiet(["virus", "virus"]);
  const [a, b] = pair(m, 16);
  const away = { x: 2 * a.x - b.x, y: a.y, z: 2 * a.z - b.z };
  const fight = new Fight(ground.ways);
  for (let now = 1; now < 2; now += 0.1) fight.look(eyes(m, a, away, { list: [], held: true, now }));
  expect(fight.on).toBe(false);
  fight.look(eyes(m, a, away, { list: [someone(b, 1)], hurtBy: 1, held: true, now: 2 }));
  expect(fight.marked?.mark).toBe(1);

  // Not for whoever swings round and runs away from them, and never for somebody who has put on their coat by now.
  const go = (over: (now: number) => Partial<Look>, until: number) => {
    const f = new Fight(ground.ways);
    for (let now = 1; now < until; now += 0.1) f.look(eyes(m, a, away, { list: [someone(b, 1)], hurtBy: 1, held: true, now, ...over(now) }));
    return f.on;
  };
  const runs = { x: a.x - b.x, z: a.z - b.z };
  const flees = (now: number) => ({ runs, flick: now < 1.7 ? 1 : 0 });
  expect(go(flees, 5)).toBe(false);
  expect(go(flees, 12)).toBe(true);
  expect(go((now) => ({ list: [someone(b, 1, { faint: now > 1.5 })] }), 4)).toBe(false);
});

test("a germ is marked before a white cell, a wall keeps an attack from being held, and a coat ends the chase", () => {
  const m = quiet(["amoeba", "virus"]);
  const [a, b] = pair(m, 22);
  const white: Candidate = { x: a.x + (b.x - a.x) * 0.45, y: a.y + (b.y - a.y) * 0.45 + 1, z: a.z + (b.z - a.z) * 0.45, where: OPEN, r: 3, mark: cellMark(4), germ: null, immune: 4, second: true };
  const fight = new Fight(ground.ways);
  // The white cell is within reach, and the germ just beyond it.
  fight.look(eyes(m, a, b, { list: [white, someone(b, 1)], range: 13 }));
  expect(fight.marked?.mark).toBe(1);
  expect(fight.marked?.reached).toBe(false);
  // Two spots that cannot see each other, well within reach.
  const [from, behind] = hidden(m, "hill", 14, 26);
  const through = new Fight(ground.ways);
  through.look(eyes(m, from, behind, { list: [someone(behind, 1)], held: true }));
  expect(through.on).toBe(true);
  expect(through.marked?.reached).toBe(false);
  const chase = new Fight(ground.ways);
  chase.look(eyes(m, a, b, { list: [someone(b, 1)], held: true }));
  chase.look(eyes(m, a, b, { list: [someone(b, 1)], now: 1.1 }));
  expect(chase.on).toBe(true);
  chase.look(eyes(m, a, b, { list: [someone(b, 1, { faint: true })], now: 1.2 }));
  expect(chase.on).toBe(false);
  // The same with the button held down all the time.
  const holds = new Fight(ground.ways);
  for (let i = 0; i < 12; i++) holds.look(eyes(m, a, b, { list: [someone(b, 1, { faint: i > 5 })], held: true, now: 1 + i * 0.1 }));
  expect(holds.on).toBe(false);
});

test("the ray goes over to whoever is marked", () => {
  const m = quiet(["prion", "virus", "virus"]);
  const [me, one, two] = m.fighters;
  const [a, b] = pair(m, 12);
  // Three units beside the first one, which is within what the ray would hold on to.
  const side = on(b.x - ((b.z - a.z) / 12) * 3, b.z + ((b.x - a.x) / 12) * 3);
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
  const cell = cellIn("brain");
  hide(me, cell);
  put(other, far());
  me.health = 40;
  const t = run(m, 8, () => m.receive(me, still()), () => me.infected === 1);
  expect(t).toBeCloseTo(INFECT_SECONDS, 0);
  expect(me.level).toBe(1);
  expect(me.health).toBeGreaterThan(70);
  expect(me.where).toBe(OPEN);
  expect(m.space.burst[cell]).toBe(1);
  expect(m.items.size).toBe(2);
  expect(m.space.clearance(OPEN, me.body.x, me.body.y, me.body.z)).toBeGreaterThan(-0.05);
});

test("stepping out of a cell for a moment does not start the infection over", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const cell = cellIn("brain");
  put(other, far());
  hide(me, cell);
  run(m, 2.4, () => m.receive(me, still()), () => false);
  const before = m.sick.get(cell)?.progress ?? 0;
  expect(before).toBeGreaterThan(0.5);
  put(me, far(1));
  run(m, 1, () => m.receive(me, still()), () => false);
  expect(m.sick.get(cell)?.progress ?? 0).toBeGreaterThan(before * 0.75);
});

test("with two sides in one cell nothing grows, and whoever is left gets it", () => {
  const m = quiet(["virus", "fungus", "virus"]);
  const [first, second, other] = m.fighters;
  const cell = cellIn("brain");
  hide(first, cell);
  put(second, far(1));
  // Somebody has to be left, or the match would be over.
  put(other, far());
  const both = () => {
    m.receive(first, still());
    m.receive(second, still());
  };
  run(m, 2, both, () => false);
  const before = m.sick.get(cell)?.progress ?? 0;
  expect(before).toBeGreaterThan(0.5);
  hide(second, cell);
  second.body.x += 1;
  expect(run(m, 5, both, () => m.space.burst[cell] === 1)).toBeNull();
  expect(m.sick.get(cell)?.progress).toBeCloseTo(before, 1);
  // The one who came in later has won the fight, and goes on where the other one stopped.
  first.setLife("dead");
  const t = run(m, 5, () => m.receive(second, still()), () => m.space.burst[cell] === 1);
  expect(t as number).toBeLessThan(INFECT_SECONDS * 0.6);
  expect([first.infected, second.infected]).toEqual([0, 1]);
});

test("an attack goes for the germ behind a white cell, and gets there", () => {
  for (const germ of ["virus", "bacterium"] as const) {
    const m = new Match("solo", [person(germ, 0), person("fungus", 1, "Q")], 3, ground);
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
    const mid = on((a.x + b.x) / 2, (a.z + b.z) / 2);
    const between = () => {
      m.immune.cells.splice(0, Infinity, white);
      Object.assign(white, { x: mid.x, y: ground.land.floor(mid.x, mid.z) + white.rule.core, z: mid.z, vx: 0, vy: 0, vz: 0, where: OPEN, windup: 0, cooldown: 9 });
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
    put(other, far());
    run(m, 3, attack, () => false);
    expect(white.health, germ).toBeLessThan(whole);
  }
});

test("a bot faces the person who hits it, but not one it cannot see", () => {
  for (const coat of [false, true]) {
    const m = new Match("solo", [person("parasite", 0)], 3, ground);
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

/** A dry spot right beside a cell, about so far from its membrane. */
function outside(m: Match, cell: number, off: number): V3 {
  const c = ground.land.data.cells[cell];
  for (let r = c.r[0] * 0.5; r < c.r[0] + off + 12; r += 0.5) for (let k = 0; k < 36; k++) {
    const [x, z] = [c.p[0] + Math.cos((k / 36) * 6.28) * r, c.p[2] + Math.sin((k / 36) * 6.28) * r];
    const p = on(x, z);
    if (ground.land.cellDistance(cell, p.x, p.y, p.z) >= off && m.space.clearance(OPEN, x, p.y + 0.05, z) > 0.9 && ground.ways.reaches(x, z)) return p;
  }
  throw new Error(`No room beside cell ${cell}`);
}

test("a cell shelters from every immune cell but the killer T cell", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  put(other, far());
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  const cell = cellIn("brain");
  hide(me, cell);
  me.hunted = HUNT.kill;
  const beside = outside(m, cell, 3);
  make(m, "neutrophil", beside);
  make(m, "macrophage", beside);
  const health = me.health;
  run(m, 2.5, () => m.receive(me, still()), () => me.infected > 0);
  expect(me.health).toBeGreaterThanOrEqual(health);

  m.sick.set(cell, { by: me, progress: 0.3 });
  m.space.burst[cell] = 0;
  hide(me, cell);
  me.health = health;
  m.execute(cell);
  expect(me.health).toBeLessThan(health);
  expect(me.where).toBe(OPEN);
});

test("a twin born in a cell gets out, with its owner or when the cell bursts", () => {
  for (const burst of [false, true]) {
    const m = quiet(["bacterium", "virus"]);
    m.tickNo = m.emptyTick;
    const [me, other] = m.fighters;
    put(other, far());
    const cell = cellIn("brain");
    hide(me, cell);
    m.receive(me, still({ buttons: BTN.trait }));
    m.tick();
    const [twin] = m.immune.cells;
    // It stays with its owner: outside it would show everybody where they hide.
    run(m, 1, () => m.receive(me, still()), () => false);
    expect(twin.where).toBe(cell);
    if (!burst) put(me, outside(m, cell, 4));
    run(m, burst ? INFECT_SECONDS + 0.5 : 3, () => m.receive(me, still()), () => false);
    expect(twin.where).toBe(OPEN);
    expect(m.space.clearance(OPEN, twin.x, twin.y, twin.z)).toBeGreaterThan(-0.05);
  }
});

test("nobody is thrown out of their hiding place by their own attack or trait", () => {
  for (const germ of GERMS) for (const button of [BTN.attack, BTN.trait]) {
    const m = quiet([germ, "virus"]);
    const [me, other] = m.fighters;
    put(other, far());
    hide(me, cellIn("liver", 2));
    const at = me.where;
    run(m, 1.2, () => m.receive(me, still({ yaw: 1, buttons: button })), () => me.where !== at);
    expect(me.where, `${germ} with ${button}`).toBe(at);
  }
});

test("what somebody loses on top of a cell lies on the ground beside it, and their spore as well", () => {
  for (const n of [0, 4, 9, 14]) {
    const m = quiet(["virus", "virus", "virus"], "duo", [0, 0, 1]);
    const [me, mate, foe] = m.fighters;
    put(mate, far());
    put(foe, far(1));
    const cell = ground.land.data.cells[cellIn("lungs", n)];
    put(me, cellSpot(cellIn("lungs", n)));
    me.body.y = cell.p[1] + cell.r[1] + BODY_R;
    m.strike(me, 999, foe, "attack", null, 0);
    expect(m.items.size).toBeGreaterThan(0);
    for (const i of m.items.values()) {
      expect(i.y - ground.land.floor(i.x, i.z), `${n}`).toBeLessThan(1.5);
      expect(m.space.clearance(OPEN, i.x, i.y, i.z), `${n}`).toBeGreaterThan(0.7);
      expect(Math.hypot(i.x - cell.p[0], i.z - cell.p[2]), `${n}`).toBeLessThan(40);
    }
    expect(me.life).toBe("spore");
    expect(me.body.y - BODY_R - ground.land.floor(me.body.x, me.body.z), `${n}`).toBeLessThan(0.1);
  }
});

test("a line that sends one input in seven does not hang in the air for it", () => {
  const m = new Match("solo", [person("virus", 0)], 5, ground);
  const me = m.fighters[0];
  m.tickNo = m.downTick + BITE.hold * TICK_HZ + 2;
  let seq = 0;
  const down = run(m, 60, () => {
    if (m.tickNo % 7 === 0) m.receive(me, still({ seq: ++seq, buttons: BTN.leave }));
  }, () => me.life === "alive" && !me.body.glide);
  expect(down).not.toBeNull();
  expect(down as number).toBeLessThan(20);
  // Nor half way through a membrane, where nobody can be hit either.
  const o = quiet(["virus", "virus"]);
  const [me2, other] = o.fighters;
  put(other, far());
  hide(me2, cellIn("lungs", 1));
  Object.assign(me2.body, { crossT: 0.33, to: OPEN, tx: me2.body.x, ty: me2.body.y, tz: me2.body.z });
  const through = run(o, 5, () => {
    if (o.tickNo % 7 === 0) o.receive(me2, still({ seq: ++seq }));
  }, () => me2.body.crossT === 0);
  expect(through as number).toBeLessThan(1);
});

test("inputs that come in together are played one after the other, and a press at once", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  put(other, far());
  put(me, outside(m, cellIn("liver", 2), 14));
  let seq = 0;
  const send = (n: number, over: Partial<Input> = {}) => {
    for (let i = 0; i < n; i++) m.receive(me, still({ seq: ++seq, mz: 1, ...over }));
  };
  // Two at a time, as the page sends them: every tick plays one, so that nobody sees this germ stand and jump.
  const acks: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (i % 2 === 0) send(2);
    m.tick();
    acks.push(me.ack);
  }
  expect(acks).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  // With one more in reserve it is the same, until it shows that the reserve is never needed.
  send(1);
  for (let i = 0; i < 100; i++) {
    if (i % 2 === 0) send(2);
    m.tick();
  }
  expect(seq - me.ack).toBeLessThanOrEqual(1);
  // The line is silent for a moment. What was made meanwhile comes in late, and whoever presses something does not wait behind it. Nobody gets more turns
  // than time has passed, so the one input too many from above has to be paid for first.
  for (let i = 0; i < 4; i++) m.tick();
  send(2);
  send(1, { buttons: BTN.jump });
  m.tick();
  expect(me.ack).toBe(seq);
  expect(me.body.vy).toBeGreaterThan(0);
});

test("a message holds one input or two, and nothing else", () => {
  const one = encodeInput(still({ seq: 7, mz: 1 }));
  const two = encodeInput(still({ seq: 8, buttons: BTN.attack }));
  expect(decodeInputs(one).map((i) => i.seq)).toEqual([7]);
  expect(decodeInputs(new Uint8Array(joinInputs([one, two]))).map((i) => [i.seq, i.buttons])).toEqual([[7, 0], [8, BTN.attack]]);
  expect(decodeInputs(joinInputs([one, two, one]))).toEqual([]);
  expect(decodeInputs(new ArrayBuffer(0))).toEqual([]);
  expect(decodeInputs(new ArrayBuffer(17))).toEqual([]);
});

test("what lies in a cell that bursts is announced where it is now, and can be picked up", () => {
  for (const n of [0, 3, 7, 11]) {
    const m = quiet(["virus", "virus", "virus"]);
    const [me, other, third] = m.fighters;
    put(third, far());
    const cell = cellIn("brain", n);
    hide(me, cell);
    hide(other, cell);
    me.body.x += 4;
    // Whoever lacks nothing takes nothing, so what drops is still there when the cell bursts.
    me.membrane = MAX_MEMBRANE;
    m.strike(other, 999, me, "attack", null, 0);
    const inside = [...m.items.values()].map((i) => i.id);
    expect(inside.length).toBeGreaterThan(0);
    for (const id of inside) expect(m.items.get(id)?.where).toBe(cell);
    m.drain();
    run(m, 5, () => m.receive(me, still()), () => m.space.burst[cell] === 1);
    const told = m.drain().flatMap((e) => (e.e === "items" ? e.list : []));
    for (const id of inside) {
      const item = m.items.get(id) as Item;
      expect(item.where, `cell ${cell}`).toBe(OPEN);
      expect(told.find((i) => i.id === id)?.where, `cell ${cell}`).toBe(OPEN);
      expect(m.space.clearance(OPEN, item.x, item.y, item.z), `cell ${cell}`).toBeGreaterThan(0.9);
    }
  }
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

/** A spot in the middle of a river where it runs well and has a long way still to go. */
function stream(n = 40): V3 {
  const [{ pts }] = ground.land.data.rivers;
  return on(pts[n * 5], pts[n * 5 + 2]);
}

test("a spore in a river goes along with it, so a teammate who drifts there too can wake it", () => {
  const m = quiet(["virus", "virus", "virus"], "duo", [0, 0, 1]);
  const [me, mate, third] = m.fighters;
  put(third, far());
  const s = stream();
  put(me, s);
  put(mate, s);
  me.body.x += 1.5;
  m.strike(mate, 999, null, "burst", null, 0);
  expect(mate.life).toBe("spore");
  const from = { ...mate.body };
  const t = run(m, 6, () => m.receive(me, still({ ...look(me.body, mate.body), mz: gap(me.body, mate.body) > 2 ? 1 : 0 })), () => mate.life === "alive");
  expect(t).not.toBeNull();
  // It has been carried well out of the reach of somebody who stayed.
  expect(gap(from, mate.body)).toBeGreaterThan(15);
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

test("what is held cannot lunge away, and not jump", () => {
  const m = quiet(["parasite", "fungus"]);
  const [me, foe] = m.fighters;
  const [a, b] = pair(m, 9);
  put(me, a);
  put(foe, b);
  m.hold(me, 2);
  const from = { ...me.body };
  run(m, 1.5, () => m.receive(me, still({ ...look(foe.body, me.body), buttons: BTN.attack | (m.tickNo % 10 < 5 ? BTN.jump | BTN.dash : 0) })), () => false);
  expect(gap(from, me.body)).toBeLessThan(0.5);
});

test("under a killer T cell the infection stops, and there is time to get out", () => {
  const m = quiet(["virus", "virus"]);
  m.tickNo = m.emptyTick;
  const [me, other] = m.fighters;
  put(other, far());
  const cell = cellIn("brain");
  hide(me, cell);
  run(m, 1, () => m.receive(me, still()), () => false);
  const killer = make(m, "tcell", outside(m, cell, 2));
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
  put(other, far());
  m.tickNo = m.emptyTick;
  me.hunted = HUNT.kill;
  make(m, "neutrophil", b);
  run(m, 6, () => m.receive(me, still()), () => false);
  expect(me.health).toBe(me.maxHealth);
  expect(m.immune.cells[0].mood).toBe("calm");
});

test("only one bot at a time goes for a person while the circle is still large, but whoever is hit hits back", () => {
  const m = new Match("solo", [person("virus", 0, "P0")], 5, ground);
  const [me, ...bots] = m.fighters;
  const [a] = pair(m, 12);
  // Five of them in plain sight, and nobody else to fight.
  const ring: V3[] = [];
  for (let r = 9; r < 24 && ring.length < 5; r += 1) for (let k = 0; k < 24 && ring.length < 5; k++) {
    const p = on(a.x + Math.cos((k / 24) * 6.28) * r, a.z + Math.sin((k / 24) * 6.28) * r);
    if (ring.every((q) => gap(p, q) > 5) && m.space.clearance(OPEN, p.x, p.y + 0.05, p.z) > 0.9 && canSee({ ...p, where: OPEN }, { ...a, where: OPEN, r: 1 }, m.space)) ring.push(p);
  }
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
    bots.slice(0, 5).forEach((f, i) => put(f, ring[i]));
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
  const m = new Match("solo", [person("virus", 0)], 5, ground);
  run(m, 60, () => {}, () => !m.quiet && m.tickNo > m.emptyTick);
  const [me, bot, other] = m.fighters;
  const [a, b] = pair(m, 10);
  for (const f of [me, bot, other]) put(f, f === bot ? b : a);
  bot.mind?.wasHit(m, other);
  const after = bot.mind?.after;
  expect(after).toBeDefined();
  const hits = () => m.foesNear(bot, a, 4, OPEN);
  if (after !== other) throw new Error("The bot was after somebody already");
  expect(hits()).toContain(other);
  expect(hits()).not.toContain(me);
  // A person's shots know no such manners.
  expect(m.foesNear(me, b, 4, OPEN)).toContain(bot);
  other.setLife("dead");
  bot.mind?.think(m, bot);
  bot.mind?.wasHit(m, me);
  expect(bot.mind?.after).toBe(me);
  expect(hits()).toContain(me);
});

test("a bot that a person has just hit can hurt them, though it is after somebody else", () => {
  const m = new Match("solo", [person("virus", 0)], 5, ground);
  run(m, 60, () => {}, () => !m.quiet && m.tickNo > m.emptyTick);
  const [me, bot, other] = m.fighters;
  const [a, b] = pair(m, 10);
  for (const f of [me, bot, other]) put(f, f === bot ? b : a);
  bot.mind?.wasHit(m, other);
  expect(bot.mind?.after).toBe(other);
  expect(m.foesNear(bot, a, 4, OPEN)).not.toContain(me);
  m.strike(bot, 5, me, "attack", null, 0);
  expect(bot.mind?.after).toBe(other);
  expect(m.foesNear(bot, a, 4, OPEN)).toContain(me);
});

test("when the hunt is over it is over: nobody waits outside the cell, unless the player has hurt it", () => {
  const m = quiet(["virus", "virus"]);
  m.tickNo = m.emptyTick + 20 * TICK_HZ;
  const [me] = m.fighters;
  const [a, b] = pair(m, 12);
  put(me, a);
  // Right next to the player, so that they bump into it.
  const beside = on(a.x + ((b.x - a.x) / 12) * 5, a.z + ((b.z - a.z) / 12) * 5);
  const c = make(m, "neutrophil", beside);
  const there = { x: c.x, y: c.y, z: c.z };
  // Somebody else had hurt it, a long time ago.
  c.angry = { at: 1, until: Infinity };
  me.hunted = 1;
  let lost = 0;
  const wait = (seconds: number, until = () => false) => run(m, seconds, () => {
    const h = me.health;
    put(me, a);
    Object.assign(c, there);
    me.health = me.maxHealth;
    if (h < me.maxHealth) lost++;
    m.receive(me, still());
  }, until);
  wait(0.8);
  expect(c.target).toBe(me);
  wait(0.6, () => me.hunted === 0);
  lost = 0;
  // Another second comes below, and all of it has to lie within the time.
  wait(HUNT.lost - 1.5);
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
  const [me, victim, third] = m.fighters;
  const [a, b] = pair(m, 14);
  put(me, a);
  put(victim, b);
  put(third, far());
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
  const m = new Match("solo", [person("virus", 0, "P0"), person("virus", 1, "P1")], 5, ground);
  m.tickNo = m.emptyTick + 20 * TICK_HZ;
  const [me, other, bot] = m.fighters;
  const [a] = pair(m, 12);
  const full = () => {
    put(me, a);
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
  m.strike(me, 60, other, "attack", null, 0);
  expect(me.maxHealth - me.health).toBeCloseTo(60, 0);
});

test("an airdrop is announced in good time, comes down where the next circle will be, and can be reached and taken", () => {
  let drops = 0;
  for (let seed = 0; seed < 12; seed++) {
    const m = new Match("solo", [person("virus", 0), person("fungus", 1)], 40 + seed, ground);
    const [me] = m.fighters;
    for (const f of m.fighters.slice(2)) if (f.life === "riding") {
      f.setLife("alive");
      f.setLife("dead");
    }
    m.immune.cells.length = 0;
    m.items.clear();
    for (const f of m.fighters.slice(0, 2)) put(f, far(f.id));
    for (const after of DROP.at) {
      m.tickNo = m.emptyTick + after * TICK_HZ - 1;
      m.drain();
      for (const f of m.fighters.slice(0, 2)) f.health = f.maxHealth;
      m.tick();
      const told = m.drain().find((e) => e.e === "drop");
      if (told?.e !== "drop") throw new Error(`No airdrop ${after} s after the needle was empty`);
      drops++;
      const at = `match ${seed}, ${after} s: ${told.x},${told.z}`;
      expect(told.tick - m.tickNo, at).toBe(DROP.warn * TICK_HZ);
      const next = nextCircle(m.fever, m.tickNo);
      expect(next && safety(next, told.x, told.z), at).toBeGreaterThan(0);
      expect(told.list.length).toBe(DROP.weapons + DROP.membranes + DROP.sugar);
      // Nothing lies there before it is down.
      expect([...m.items.values()].filter((i) => gap(i, on(told.x, told.z)) < 12).length, at).toBe(0);
      m.tickNo = told.tick - 1;
      m.tick();
      const lies = [...m.items.values()].filter((i) => gap(i, on(told.x, told.z)) < 14);
      expect(lies.map((i) => i.kind).sort(), at).toEqual(told.list.map((i) => i.kind).sort());
      for (const i of lies) expect(ground.ways.reaches(i.x, i.z), `${at}, ${i.kind}`).toBe(true);
      const weapon = lies.find((i) => i.kind in WEAPONS) as Item;
      put(me, weapon);
      me.weapon = null;
      m.receive(me, still());
      m.tick();
      expect(me.weapon as Carried | null, at).not.toBeNull();
      m.items.clear();
    }
  }
  expect(drops).toBe(24);
});

test("a germ's own white cells and twins do not care how quiet the enemy is", () => {
  for (const kind of ["twin", "neutrophil"] as const) {
    const m = quiet(["bacterium", "virus"]);
    const [me, foe] = m.fighters;
    const [a, b] = pair(m, 12);
    m.tickNo = m.emptyTick + 30 * TICK_HZ;
    const c = make(m, "neutrophil", a);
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
  put(other, far());
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  const white = make(m, "neutrophil", b);
  // It strolls about, but not into the germ or into what that throws.
  Object.assign(white, { health: 1e5, home: { x: b.x, z: b.z, r: 1 } });
  /** Seconds like this, with the germ held in place. */
  const wait = (seconds: number, cell = OPEN, buttons = 0) => run(m, seconds, () => {
    if (cell === OPEN) put(me, a);
    else hide(me, cell);
    m.receive(me, still({ buttons, ...look(a, { x: a.x - (b.x - a.x), y: a.y, z: a.z - (b.z - a.z) }) }));
  }, () => false);

  // In plain sight, and shooting as well: a fight alone is no reason to be hunted.
  wait(4, OPEN, BTN.attack);
  expect(me.hunted).toBe(0);
  expect(me.health).toBe(me.maxHealth);
  expect(white.mood).toBe("calm");

  put(victim, far(1));
  victim.health = 1;
  m.strike(victim, 5, me, "attack", null, 0);
  expect(me.kills).toBe(1);
  expect(me.hunted).toBeGreaterThan(HUNT.kill - 1);
  wait(1.5);
  expect(white.target).toBe(me);

  wait(2, cellIn("brain"));
  expect(me.hunted).toBe(0);
});

test("after a kill nobody strikes before one can have got away, not even the big one right beside it", () => {
  const m = quiet(["bacterium", "virus", "virus"]);
  const [me, victim, other] = m.fighters;
  const [a, b] = pair(m, 9);
  put(me, a);
  put(other, far());
  put(victim, far(1));
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  const white = make(m, "macrophage", b);
  Object.assign(white, { health: 1e5 });
  victim.health = 1;
  m.strike(victim, 5, me, "attack", null, 0);
  const stands = () => (put(me, a), m.receive(me, still()));
  run(m, HUNT.start - 0.1, stands, () => false);
  expect(white.target).toBe(me);
  expect(me.health).toBe(me.maxHealth);
  run(m, 4, stands, () => false);
  expect(me.health).toBeLessThan(me.maxHealth);
});

test("the way to a marked enemy leads round whatever is in between, and the button follows it into a cell", () => {
  let there = 0;
  let tried = 0;
  for (let n = 0; n < 40; n++) {
    const m = quiet(["fungus", "virus"]);
    const [me, foe] = m.fighters;
    const [from, to] = hidden(m, n % 2 === 0 ? "hill" : "cell", 20 + (n % 5) * 3, 30 + (n % 5) * 8);
    put(me, from);
    put(foe, to);
    const stay = { ...foe.body };
    const fight = new Fight(ground.ways);
    const view = look(from, to);
    let t = 0;
    tried++;
    const at = run(m, 14, () => {
      foe.body = { ...stay };
      foe.health = foe.maxHealth;
      // One click, as on the screen: the germ goes on by itself.
      fight.look({ space: m.space, from: { ...me.body }, eye: lensOf(me.body, view.yaw, view.pitch, m.space), ...view, range: GERM.fungus.attack.range, cone: 0.4, list: [someone(foe.body, foe.id)], hurtBy: null, held: t === 0, sent: false, runs: null, flick: 0, now: t++ / TICK_HZ });
      m.receive(me, still(fight.steer({ mx: 0, mz: 0, ...view, buttons: 0 }, me.body, m.space)));
    }, () => fight.marked !== null && fight.marked.reached);
    if (at !== null) there++;
  }
  console.log(`${there} of ${tried} marked enemies reached who were behind something`);
  expect(tried).toBeGreaterThan(15);
  expect(there / tried).toBeGreaterThan(0.9);

  // Whoever the germ was fighting and has gone into a cell: the button means that cell, and gets there.
  let followed = 0;
  for (let n = 0; n < 20; n++) {
    const m = quiet(["fungus", "virus"]);
    const [me, foe] = m.fighters;
    const cell = cellIn("liver", n);
    hide(foe, cell);
    put(me, outside(m, cell, 8 + (n % 4) * 6));
    const pilot = new Pilot(ground.ways);
    const view = look(me.body, foe.body);
    let t = 0;
    const at = run(m, 8, () => {
      m.space.burst[cell] = 0;
      m.sick.clear();
      const { led: _, ...keys } = pilot.drive(sceneOf(m, me, { ...view, refuge: cell }), me.body, { mx: 0, mz: 0, ...view, buttons: 0 });
      if (++t === 12) pilot.press();
      m.receive(me, still(keys));
    }, () => me.where === cell);
    if (at !== null) followed++;
  }
  expect(followed).toBeGreaterThanOrEqual(19);
});

test("on the way down nobody can be hurt or marked, and after landing nobody for a moment", () => {
  const m = quiet(["virus", "bacterium"]);
  const [me, other] = m.fighters;
  const [a, b] = pair(m, 10);
  // Past the quiet start, with a white cell that is after this germ right under it.
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  put(me, a);
  put(other, b);
  Object.assign(me.body, { y: a.y + 30, glide: true, ground: false });
  const c = make(m, "neutrophil", on(a.x + 3, a.z));
  const there = { x: c.x, y: c.y, z: c.z };
  let landed = 0;
  const hail = () => {
    me.hunted = HUNT.kill;
    Object.assign(c, there);
    m.receive(me, still({ buttons: me.body.glide ? BTN.attack | BTN.trait : 0 }));
    m.receive(other, still({ ...look(other.body, me.body), target: me.id, buttons: BTN.attack }));
  };
  run(m, 10, () => {
    hail();
    if (me.body.glide) {
      expect(m.canBeHit(me)).toBe(false);
      expect(preyOf(m, other, 40).some((t) => t.prey === me)).toBe(false);
      expect(m.foesNear(other, me.body, 5, OPEN)).not.toContain(me);
      expect(m.view(me, me).fighters.find((f) => f.id === me.id)!.flags & FLAG.gliding).toBeTruthy();
    } else landed ||= m.tickNo;
  }, () => landed > 0 && m.tickNo > landed + (BITE.safe - 0.2) * TICK_HZ);
  expect(landed).toBeGreaterThan(0);
  // Neither the germ nor the white cell has hurt it, and its own attack and trait did nothing on the way down.
  expect(me.health).toBe(me.maxHealth);
  expect(me.attacks).toBe(0);
  expect(me.traitCd).toBe(0);
  expect(m.view(other, other).fighters.find((f) => f.id === me.id)!.flags & FLAG.safe).toBeTruthy();
  run(m, 3, hail, () => me.health < me.maxHealth);
  expect(me.health).toBeLessThan(me.maxHealth);
});

test("leaving the needle early or staying to the end, everybody comes down on the land, on their feet", () => {
  for (let seed = 1; seed <= 6; seed++) {
    const m = new Match("solo", [person("virus", 0, "P0"), person("virus", 1, "P1")], seed, ground);
    const [early, late] = m.fighters;
    for (const f of m.fighters.slice(2)) {
      f.setLife("alive");
      f.setLife("dead");
    }
    run(m, 70, () => {
      m.receive(early, still({ yaw: seed * 2, buttons: m.depth > 0.5 ? BTN.leave : 0 }));
      m.receive(late, still());
    }, () => m.tickNo > m.emptyTick && !early.body.glide && !late.body.glide);
    expect(early.life).toBe("alive");
    expect(late.life).toBe("alive");
    run(m, 6, () => (m.receive(early, still()), m.receive(late, still())), () => early.body.ground && late.body.ground);
    for (const f of [early, late]) {
      expect(f.body.where).toBe(OPEN);
      expect(ground.land.edge(f.body.x, f.body.z), `seed ${seed}`).toBeGreaterThan(4.5);
      expect(m.space.clearance(OPEN, f.body.x, f.body.y, f.body.z), `seed ${seed}`).toBeGreaterThan(-0.05);
      expect(f.health).toBe(f.maxHealth);
    }
  }
});

test("outside of the circle one loses health as the rules say, and inside not", () => {
  const m = quiet(["virus", "virus", "virus"]);
  const [inside, out, other] = m.fighters;
  const [, , second] = m.fever.steps;
  // The second circle stands still, and the third has not begun to shrink.
  m.tickNo = second.from - 10 * TICK_HZ;
  const circle = circleAt(m.fever, m.tickNo);
  const rng = makeRng(2);
  const where = (fits: (d: number) => boolean) => {
    for (;;) {
      const p = ground.random(rng);
      if (fits(safety(circle, p.x, p.z))) return p;
    }
  };
  put(inside, where((d) => d > 30));
  put(out, where((d) => d < -30));
  put(other, where((d) => d > 30));
  for (const f of [inside, out]) {
    f.health = 80;
    f.membrane = 30;
  }
  inside.health = out.health = 1000;
  m.drain();
  run(m, 2, () => {
    for (const f of [inside, out, other]) m.receive(f, still());
  }, () => false);
  expect(inside.health).toBeGreaterThanOrEqual(1000);
  expect(1000 - out.health).toBeCloseTo(2 * FEVER.rounds[0].dps, 0);
  // The membrane is no help against it.
  expect(out.membrane).toBe(30);
  expect(m.drain().filter((e) => e.e === "hit" && e.to === out.id && e.w === "fever")).toHaveLength(2);
});

test("bots get into the circle in time, and hardly any of them dies of the fever", () => {
  let inside = 0;
  let looked = 0;
  let fever = 0;
  let deaths = 0;
  for (let seed = 1; seed <= 4; seed++) {
    const m = new Match("solo", [], seed * 101, ground);
    while (!m.over && m.tickNo < 420 * TICK_HZ) {
      m.tick();
      for (const e of m.drain()) if (e.e === "kill") {
        deaths++;
        if (e.w === "fever") fever++;
      }
      const i = m.fever.steps.findIndex((s) => s.to === m.tickNo);
      // The last one is nothing but its middle.
      if (i > 0 && m.fever.steps[i].r > 0) for (const f of m.fighters) if (f.life === "alive") {
        looked++;
        if (safety(m.fever.steps[i], f.body.x, f.body.z) >= 0) inside++;
      }
    }
  }
  console.log(`${inside} of ${looked} bots were inside when a circle had closed; ${fever} of ${deaths} deaths were the fever's`);
  expect(looked).toBeGreaterThan(40);
  expect(inside / looked).toBeGreaterThan(0.85);
  // The last circle closes to nothing, so the fever takes somebody now and then.
  expect(fever / deaths).toBeLessThan(0.15);
  // Four whole matches. On a busy computer that takes longer than anything else here.
}, 150_000);

test("a teammate's spore wakes when someone stays with it", () => {
  const m = quiet(["virus", "fungus", "amoeba"], "duo", [0, 0, 1]);
  const [a, b, foe] = m.fighters;
  const [p, q] = pair(m, 13);
  put(a, p);
  put(b, q);
  put(foe, far());
  m.strike(b, 500, null, "neutrophil", null, 0);
  expect(b.life).toBe("spore");
  put(a, on(b.body.x + 1.5, b.body.z));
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
  put(other, far());
  const drop = (kind: "clot" | "nerve", charges: number) => m.items.set(999, { id: 999, kind, charges, ...a, where: OPEN });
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
    const m = new Match(mode, [], 11, ground);
    while (!m.over && m.tickNo < 420 * TICK_HZ) {
      m.tick();
      m.drain();
      for (const f of m.fighters) if (f.life === "alive" && f.body.crossT <= 0 && !f.body.glide) expect(m.space.clearance(f.where, f.body.x, f.body.y, f.body.z), `${mode}, tick ${m.tickNo}, ${f.body.x},${f.body.z}`).toBeGreaterThan(-0.4);
    }
    expect(m.over, mode).toBe(true);
    const places = m.standings().map((s) => s.place);
    expect(places[0]).toBe(1);
    expect(places.every((p) => p >= 1 && p <= 24)).toBe(true);
    expect(new Set(places).size).toBe(places.length);
  }
}, 90_000);

test("inputs and snapshots survive the wire", () => {
  const i = still({ seq: 70000, mx: -1, mz: 0.5, yaw: 4.2, pitch: -0.7, buttons: 41, seenTick: 1234 });
  const back = decodeInput(encodeInput(i));
  expect(back?.seq).toBe(70000);
  expect(back?.yaw).toBeCloseTo(4.2, 3);
  expect(back?.buttons).toBe(41);
  expect(decodeInput(new ArrayBuffer(3))).toBeNull();

  const m = new Match("squad", [{ name: "A", germ: "prion", tint: 2, team: 0, touch: true }], 5, ground);
  while (m.tickNo < m.emptyTick + 25 * TICK_HZ) m.tick();
  const me = m.fighters[0];
  me.weapon = { id: "phages", charges: 5 };
  const sent = m.view(me, me);
  const got = decodeSnapshot(encodeSnapshot(sent, me.body));
  expect(got.tick).toBe(sent.tick);
  expect(got.self?.weapon).toEqual({ id: "phages", charges: 5 });
  // Everything that the page needs to go on moving its germ.
  for (const [key, value] of Object.entries(me.body)) {
    const there = got.self?.body[key as keyof typeof me.body];
    if (typeof value === "number") expect(there as number, key).toBeCloseTo(value, 3);
    else expect(there, key).toBe(value);
  }
  expect(got.fighters.map((f) => f.id)).toEqual(sent.fighters.map((f) => f.id));
  got.fighters.forEach((f, k) => {
    expect(f.x).toBeCloseTo(sent.fighters[k].x, 1);
    expect(f.y).toBeCloseTo(sent.fighters[k].y, 1);
    expect(f.z).toBeCloseTo(sent.fighters[k].z, 1);
    expect(f.where).toBe(sent.fighters[k].where);
    expect(f.flags).toBe(sent.fighters[k].flags);
  });
  expect(got.immune).toHaveLength(sent.immune.length);
  got.immune.forEach((c, k) => expect([c.kind, c.mood, c.target]).toEqual([sent.immune[k].kind, sent.immune[k].mood, sent.immune[k].target]));
  expect(got.mates).toHaveLength(sent.mates.length);
  got.mates.forEach((f, k) => {
    for (const axis of ["x", "y", "z"] as const) expect(f[axis]).toBeCloseTo(sent.mates[k][axis], 0);
  });
});

test("from high up the news is still right: everything in it is near enough to be told", () => {
  const m = new Match("solo", [person("virus", 0)], 5, ground);
  const me = m.fighters[0];
  let gliding = 0;
  run(m, 45, () => {
    m.receive(me, still({ buttons: m.depth > 0.5 ? BTN.leave : 0 }));
    if (m.tickNo % 6 !== 0) return;
    const sent = m.view(me, me);
    const got = decodeSnapshot(encodeSnapshot(sent, me.body));
    if (me.body.glide) gliding++;
    for (const list of ["fighters", "immune", "shots"] as const) got[list].forEach((o, k) => expect(gap(o, sent[list][k]), list).toBeLessThan(0.05));
  }, () => false);
  expect(gliding).toBeGreaterThan(20);
});

test("only well-formed messages get through", () => {
  expect(parseClientMsg('{"t":"join","name":"x","germ":"virus","tint":1,"code":null,"mode":"solo","touch":true}')?.t).toBe("join");
  expect(parseClientMsg('{"t":"join","name":"x","germ":"dragon","tint":1,"code":null,"mode":"solo"}')).toBeNull();
  expect(parseClientMsg('{"t":"join","germ":"virus","mode":"__proto__"}')).toBeNull();
  expect(parseClientMsg('{"t":"join","name":"x","germ":"virus","tint":1,"code":"ABC","mode":"solo"}')).toBeNull();
  expect(parseClientMsg('{"t":"ping","x":1,"y":null,"z":2}')).toBeNull();
  expect(parseClientMsg('{"t":"ping","x":1,"y":30,"z":-900}')?.t).toBe("ping");
  expect(parseClientMsg('{"t":"go","organ":2}')).toBeNull();
  expect(parseClientMsg("[]")).toBeNull();
  expect(parseClientMsg("{")).toBeNull();
});

test("only what is of use is taken, and the signs follow the same rule", () => {
  const m = quiet(["virus", "virus"]);
  const [me] = m.fighters;
  put(me, pair(m, 12)[0]);
  const lay = (kind: Item["kind"], charges = 0) => {
    m.items.clear();
    m.items.set(1, { id: 1, kind, charges, x: me.body.x, y: me.body.y, z: me.body.z, where: OPEN });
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
  // Full already, and nobody loses a full one by running past something. Nearly used up it is swapped, but not for one with even less in it.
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

test("a teammate's health is told as a share of what that germ can have", () => {
  const m = quiet(["virus", "fungus", "amoeba"], "duo", [0, 0, 1]);
  const [me, mate] = m.fighters;
  mate.health = mate.maxHealth / 2;
  expect(m.view(me, me).mates[0].health).toBeCloseTo(50, 5);
});
