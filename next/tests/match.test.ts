import { beforeAll, expect, test } from "bun:test";
import { BTN, newBody, type Input } from "../shared/body.ts";
import { circleAt, organStatus } from "../shared/fever.ts";
import { WEAPONS } from "../shared/items.ts";
import { gap, yawOf, pitchOf, type V3 } from "../shared/math.ts";
import { decodeInput, decodeSnapshot, encodeInput, encodeSnapshot } from "../shared/protocol.ts";
import { GERM, GERMS, INFECT_SECONDS, REVIVE_SECONDS, TICK_HZ, type Germ, type Mode } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE, type World } from "../shared/world.ts";
import { wayOut } from "../shared/wayout.ts";
import { loadBody } from "../server/body-file.ts";
import type { Fighter } from "../server/fighter.ts";
import { Match } from "../server/match.ts";
import type { Nav } from "../server/nav.ts";
import { parseClientMsg } from "../server/parse.ts";

let world: World;
let nav: Nav;
beforeAll(async () => {
  ({ world, nav } = await loadBody());
});

const still = (over: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: 0, ...over });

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
    expect(t as number).toBeGreaterThan(2.2);
    expect(t as number).toBeLessThan(9);
    expect(me.kills).toBe(1);
  }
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

test("a cell shelters from every immune cell but the killer T cell", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  put(other, nav.spots[nav.tissue[1][0]]);
  m.tickNo = m.emptyTick + 30 * TICK_HZ;
  const cell = world.data.cells.findIndex((c, i) => c.enter && c.organ === 0 && nav.cellSpot.has(i) && m.space.clearance(TISSUE, c.p[0], c.p[1] - c.r[1] - 7, c.p[2]) > 1.5);
  put(me, nav.spots[nav.cellSpot.get(cell) as number]);
  me.body.where = cell;
  me.alert = 100;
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

test("nobody immune hunts during the quiet start", () => {
  const m = quiet(["virus", "virus"]);
  const [me, other] = m.fighters;
  const [a, b] = pair(m, 14);
  put(me, a);
  put(other, nav.spots[nav.tissue[1][0]]);
  m.tickNo = m.emptyTick;
  me.alert = 100;
  make(m, "neutrophil", b);
  run(m, 6, () => m.receive(me, still()), () => false);
  expect(me.health).toBe(me.maxHealth);
  expect(m.immune.cells[0].mood).toBe("calm");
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

test("from anywhere in an organ there is a vessel to swim to", () => {
  const m = quiet(["virus"]);
  for (let organ = 0; organ < 5; organ++) {
    let straight = 0;
    const list = nav.tissue[organ].filter((_, i) => i % 40 === 0);
    for (const id of list) {
      const p = nav.spots[id];
      const way = wayOut(m.space, p);
      expect(way).not.toBeNull();
      if (way && m.space.reach(TISSUE, p, way, 0.8) * gap(p, way) > gap(p, way) - 3) straight++;
    }
    console.log(`${ORGANS[organ]}: straight way out from ${Math.round((100 * straight) / list.length)}% of the places`);
    expect(straight / list.length).toBeGreaterThan(0.5);
  }
});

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

test("a better weapon replaces a worse one, and a used-up one gives way to the germ's own attack", () => {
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
}, 25_000);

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
});

test("only well-formed messages get through", () => {
  expect(parseClientMsg('{"t":"join","name":"x","germ":"virus","tint":1,"code":null,"mode":"solo","touch":true}')?.t).toBe("join");
  expect(parseClientMsg('{"t":"join","name":"x","germ":"dragon","tint":1,"code":null,"mode":"solo"}')).toBeNull();
  expect(parseClientMsg('{"t":"join","germ":"virus","mode":"__proto__"}')).toBeNull();
  expect(parseClientMsg('{"t":"watch","id":99}')).toBeNull();
  expect(parseClientMsg('{"t":"ping","x":1,"y":null,"z":2}')).toBeNull();
  expect(parseClientMsg("[]")).toBeNull();
  expect(parseClientMsg("{")).toBeNull();
});
