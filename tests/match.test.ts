import { expect, test } from "bun:test";
import { BTN, newBody, stepBody, type Input } from "../shared/body.ts";
import { getBody, ORGANS, regionAt, skin, VESSELS } from "../shared/human.ts";
import { hypot, yawTo } from "../shared/math.ts";
import { decodeInput, decodeSnapshot, encodeInput, encodeSnapshot } from "../shared/protocol.ts";
import { INFECT_SECONDS, NEEDLE, REVIVE_SECONDS, TICK_HZ, TRAITS, type Germ } from "../shared/rules.ts";
import { Fighter } from "../server/fighter.ts";
import { Match } from "../server/match.ts";
import { getNav } from "../server/nav.ts";
import { parseClientMsg } from "../server/parse.ts";

const still: Input = { seq: 1, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, slot: 2, seenTick: 0, alt: false };
const free = { speed: 1, rooted: false, gliding: false };

/** A match with every bot asleep and no immune system, so a test controls exactly two germs. */
function arrange(mode: "solo" | "duo", a: Germ = "bacterium", b: Germ = "bacterium") {
  const m = new Match(mode, [
    { name: "A", germ: a, tint: 0, team: 0 },
    { name: "B", germ: b, tint: 0, team: mode === "duo" ? 0 : 1 },
  ], 7);
  m.immune.cells.length = 0;
  const put = (f: Fighter, x: number, z: number) => {
    f.body = newBody(x, m.arena.groundAt(x, z), z);
    f.body.grounded = true;
  };
  m.fighters.forEach((f, i) => {
    f.setLife("falling");
    f.setLife("alive");
    const c = m.nav.cells[(i * 211) % m.nav.cells.length];
    put(f, c.x, c.z);
    if (f.mind) f.mind.think = () => still;
  });
  // An open, dry, level spot to fight on.
  const spot = m.nav.cells.find((c) => [0, 1.5, 3, 5].every((d) => m.nav.walkable(c.x + d, c.z) && !m.arena.isFluid(c.x + d, c.z) && m.cellNear({ body: { x: c.x + d, y: 0, z: c.z } } as Fighter) === null) && m.arena.lineClear(c.x, m.arena.groundAt(c.x, c.z) + 1, c.z, c.x + 5, m.arena.groundAt(c.x + 5, c.z) + 1, c.z));
  if (!spot) throw new Error("no open spot");
  const hold = (f: Fighter, seconds: number, input: Partial<Input>) => {
    for (let i = 0; i < seconds * TICK_HZ; i++) {
      m.receive(f, { ...still, seenTick: m.tickNo, ...input });
      m.tick();
    }
  };
  return { m, put, spot, hold };
}

test("the body: every place, pad, cell and vessel is inside the skin, and most of it is walkable", () => {
  const arena = getBody();
  expect(getNav().cells.length).toBeGreaterThan(1500);
  for (const p of [...arena.spec.pois, ...arena.pads, ...arena.hostCells]) expect(arena.spec.inside(p.x, p.z), `${p.x},${p.z}`).toBe(true);
  for (const v of VESSELS) for (const [x, z] of v.pts) expect(skin(x, z), `vessel ${x},${z}`).toBeLessThan(-4);
  expect(arena.hostCells.length).toBeGreaterThan(45);
  expect(regionAt(ORGANS.heart.x, ORGANS.heart.z)).toBe("heart");
  expect(regionAt(0, -122)).toBe("brain");
});

test("arteries carry you away from the heart and veins bring you back", () => {
  const arena = getBody();
  const ride = (x: number, z: number) => {
    const b = newBody(x, arena.groundAt(x, z), z);
    b.grounded = true;
    for (let i = 0; i < 60; i++) stepBody(b, still, arena, TRAITS.virus, free);
    return b;
  };
  expect(ride(6, -80).z).toBeLessThan(-88);
  expect(ride(-6, -80).z).toBeGreaterThan(-72);
});

for (const mode of ["solo", "duo", "squad"] as const) {
  test(`a ${mode} bot match ends with exactly one team in first place`, () => {
    const m = new Match(mode, [], 42);
    while (!m.over && m.tickNo < 6 * 60 * TICK_HZ) {
      m.tick();
      m.drain();
    }
    expect(m.over).toBe(true);
    const places = m.standings().map((s) => s.place);
    expect(places.filter((p) => p === 1)).toHaveLength(1);
    expect(places.every((p) => p >= 1)).toBe(true);
  }, 20_000);
}

test("a germ can climb a bone strut on to its top, and cannot walk through it", () => {
  const arena = getBody();
  const strut = arena.props.find((p) => p.model === "strut");
  const c = arena.colliders.find((k) => k.x === strut?.x && k.z === strut?.z);
  if (!c || c.kind !== "cyl") throw new Error("no strut");
  const b = newBody(c.x + c.r + 1.2, arena.groundAt(c.x + c.r + 1.2, c.z), c.z);
  for (let i = 0; i < 80 && b.y < c.y1 - 0.1; i++) {
    stepBody(b, { ...still, mz: 1, yaw: yawTo(c.x - b.x, c.z - b.z) }, arena, TRAITS.amoeba, free);
    if (b.y < c.y1 - 0.5) expect(hypot(b.x - c.x, b.z - c.z)).toBeGreaterThan(c.r);
  }
  expect(b.y).toBeGreaterThan(c.y1 - 0.6);
});

test("bare hands hurt an enemy in front, and not one behind", () => {
  const { m, put, spot, hold } = arrange("solo");
  const [a, b] = m.fighters;
  put(a, spot.x, spot.z);
  put(b, spot.x + 2, spot.z);
  hold(a, 0.5, {});
  const swing = (yaw: number) => {
    const before = b.health;
    hold(a, 0.04, { yaw, buttons: BTN.attack });
    hold(a, 0.4, { yaw });
    return before - b.health;
  };
  expect(swing(yawTo(-1, 0))).toBe(0);
  expect(swing(yawTo(1, 0))).toBeGreaterThan(5);
});

test("infecting a body cell bursts it once, spills loot, and gets you noticed", () => {
  const { m, put, hold } = arrange("solo");
  const [a] = m.fighters;
  const index = m.arena.hostCells.findIndex((c) => m.nav.walkable(c.x + 3.2, c.z));
  const c = m.arena.hostCells[index];
  put(a, c.x + 1.75 * c.scale + 1, c.z);
  a.inv.slots = [{ id: "spike", tier: 2, ammo: 0 }, { id: "whip", tier: 2, ammo: 0 }];
  m.loot.clear();
  hold(a, INFECT_SECONDS + 0.2, { buttons: BTN.use });
  expect(m.infected.has(index)).toBe(true);
  expect(a.infected).toBe(1);
  expect(a.alert).toBeGreaterThan(15);
  expect(m.drain().some((e) => e.e === "loot")).toBe(true);
  expect(m.cellNear(a)).toBeNull();
});

test("a macrophage goes for a loud germ and ignores a quiet one at the same distance", () => {
  const { m, put, spot } = arrange("solo");
  const [a] = m.fighters;
  put(a, spot.x, spot.z);
  const cell = m.immune.spawn("macrophage", spot.x + 4.9, spot.z);
  cell.goal = null;
  const hunts = (alert: number, away: number) => {
    cell.target = null;
    cell.x = spot.x + away;
    for (let i = 0; i < 12; i++) {
      a.alert = alert;
      a.health = 100;
      cell.x = spot.x + away;
      cell.z = spot.z;
      m.tick();
    }
    return cell.target === a;
  };
  expect(hunts(0, 4.9)).toBe(true);
  a.alert = 0;
  // Out past its normal sense, only a tagged or noisy germ is worth the walk.
  a.taggedUntil = m.tickNo + 99999;
  expect(hunts(100, 24)).toBe(true);
  a.taggedUntil = 0;
  expect(hunts(0, 24)).toBe(false);
});

test("traits: divide makes a twin, misfold turns a cell, engulf soaks damage, sprout holds, a new coat clears the alert", () => {
  const use = (germ: Germ) => {
    const s = arrange("solo", germ);
    const [a, b] = s.m.fighters;
    s.put(a, s.spot.x, s.spot.z);
    s.put(b, s.spot.x + 3, s.spot.z);
    const cell = s.m.immune.spawn("neutrophil", s.spot.x + 5, s.spot.z);
    a.alert = 80;
    s.hold(a, 0.1, { yaw: yawTo(1, 0), buttons: BTN.trait });
    return { ...s, a, b, cell };
  };
  const split = use("bacterium");
  expect(split.m.immune.cells.filter((c) => c.kind === "twin" && c.team === 0)).toHaveLength(1);
  expect(split.a.traitCd).toBeGreaterThan(5);
  expect(use("prion").cell.team).toBe(0);
  const blob = use("amoeba");
  blob.m.hurt(blob.a, 50, blob.b, "spike", 0, 0, 0);
  expect(blob.a.health).toBeGreaterThan(80);
  expect(blob.a.absorbed).toBeGreaterThan(0);
  const net = use("fungus");
  expect(net.b.rootedUntil).toBeGreaterThan(net.m.tickNo);
  expect(net.b.health).toBeLessThan(100);
  const coat = use("parasite");
  expect(coat.a.cloaked).toBe(true);
  expect(coat.a.alert).toBeLessThan(5);
  const lunge = use("virus");
  lunge.hold(lunge.a, 0.4, { yaw: yawTo(1, 0) });
  expect(lunge.b.health).toBeLessThan(90);
});

test("in a duo, a dead mate becomes a spore that can be woken; alone, death is final", () => {
  const { m, put, spot, hold } = arrange("duo");
  const [a, b] = m.fighters;
  put(a, spot.x, spot.z);
  put(b, spot.x + 1.5, spot.z);
  m.hurt(b, 500, null, "needle", 0, 0, 0);
  expect(b.life).toBe("spore");
  hold(a, REVIVE_SECONDS + 0.3, { buttons: BTN.use });
  expect(b.life).toBe("alive");
  m.hurt(a, 500, null, "needle", 0, 0, 0);
  m.hurt(b, 500, null, "needle", 0, 0, 0);
  expect([a.life, b.life]).toEqual(["dead", "dead"]);
  expect(a.place).toBe(12);
  expect(() => b.setLife("alive")).toThrow("Illegal life change");
});

test("inflaming one patch past the limit brings the needle down on it", () => {
  const { m, put, spot } = arrange("solo");
  const [a, b] = m.fighters;
  while (m.tickNo < m.rideTicks + 19 * TICK_HZ) {
    m.tick();
    m.immune.cells.length = 0;
  }
  m.drain();
  m.fever.add(spot.x, spot.z, 300);
  m.tick();
  const needle = m.drain().find((e) => e.e === "needle");
  if (needle?.e !== "needle") throw new Error("no needle");
  put(a, needle.x, needle.z);
  const far = m.nav.cells.find((c) => hypot(c.x - needle.x, c.z - needle.z) > NEEDLE.radius + 12 && !m.arena.isFluid(c.x, c.z));
  if (far) put(b, far.x, far.z);
  a.health = b.health = 100;
  for (let i = 0; i < (NEEDLE.warn + 0.2) * TICK_HZ; i++) {
    m.tick();
    m.immune.cells.length = 0;
  }
  expect(a.health).toBeLessThan(45);
  expect(b.health).toBeGreaterThan(90);
});

test("a person can take over a living bot and get it back after a dropped connection", () => {
  const m = new Match("squad", [{ name: "A", germ: "virus", tint: 1, team: 2 }], 3);
  const f = m.takeOver({ name: "Friend", germ: "prion", tint: 2 }, 2, new Set());
  expect(f?.team).toBe(2);
  expect(f?.mind).toBeNull();
  if (!f) throw new Error("no fighter");
  m.leaveToBot(f);
  expect(f.mind).not.toBeNull();
  m.giveBack(f);
  expect(f.mind).toBeNull();
});

test("inputs and snapshots survive the wire", () => {
  const input: Input = { seq: 70000, mx: 1, mz: -0.5, yaw: 3, pitch: -0.4, buttons: 21, slot: 1, seenTick: 1234, alt: true };
  const back = decodeInput(encodeInput(input));
  expect(back).toMatchObject({ seq: 70000, mx: 1, buttons: 21, slot: 1, seenTick: 1234, alt: true });
  expect(back?.yaw).toBeCloseTo(3, 3);
  expect(back?.mz).toBeCloseTo(-0.5, 2);
  expect(decodeInput(new ArrayBuffer(4))).toBeNull();

  const m = new Match("duo", [{ name: "A", germ: "prion", tint: 0, team: 0 }], 9);
  for (let i = 0; i < 700; i++) m.tick();
  const snap = decodeSnapshot(encodeSnapshot({ ...m.view(), self: m.self(m.fighters[0]) }));
  expect(snap.tick).toBe(700);
  expect(snap.fighters).toHaveLength(m.view().fighters.length);
  expect(snap.cells).toHaveLength(m.view().cells.length);
  expect(snap.cells[0]).toMatchObject({ kind: m.view().cells[0].kind, team: m.view().cells[0].team, hunting: m.view().cells[0].hunting });
  expect(snap.self?.body.x).toBeCloseTo(m.fighters[0].body.x, 3);
  expect(snap.fighters[0].x).toBeCloseTo(m.view().fighters[0].x, 2);
});

test("malformed client messages are rejected", () => {
  const join = { t: "join", name: "x", germ: "virus", tint: 1, code: null, mode: "solo", private: false, key: null };
  expect(parseClientMsg(JSON.stringify(join))?.t).toBe("join");
  expect(parseClientMsg("not json")).toBeNull();
  expect(parseClientMsg("null")).toBeNull();
  expect(parseClientMsg(JSON.stringify({ ...join, mode: "constructor" }))).toBeNull();
  expect(parseClientMsg(JSON.stringify({ ...join, germ: "bacteriophage" }))).toBeNull();
  expect(parseClientMsg(JSON.stringify({ ...join, code: "AB<1" }))).toBeNull();
  expect(parseClientMsg(JSON.stringify({ t: "team", team: -1 }))).toBeNull();
  expect(parseClientMsg(JSON.stringify({ t: "ping", x: 1e9, z: 0 }))).toBeNull();
  const named = parseClientMsg(JSON.stringify({ ...join, name: "a\u202e\n\u0000b" }));
  expect(named?.t === "join" && named.name).toBe("a b");
});
