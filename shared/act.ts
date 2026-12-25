import { BODY_R, BTN, swimKeys, type Body } from "./body.ts";
import { clamp, gap, len3, lookDir, pitchOf, yawOf, type V3 } from "./math.ts";
import { DT } from "./rules.ts";
import { TISSUE, TUBE, WALL, type Space, type Where, type World } from "./world.ts";

/**
 * The one action button. It always says what it does right now, and then the germ does it by itself while the player looks around and shoots.
 * Swimming to an exact spot in three dimensions and pushing against a wall that gives way after a while is what people gave up on.
 * The game and the made-up beginners in scripts/ both use this, so what is measured is what is played.
 */
export type Act =
  /** Into a cell, which infects it. */
  | { do: "enter"; cell: number; at: V3 }
  /** Out of the cell or out of the blood. `at` is the place on the wall, `dir` the way to push. */
  | { do: "out"; at: V3; dir: V3 }
  | { do: "blood"; at: V3; dir: V3 }
  /** Along a way the server has found, spot by spot. */
  | { do: "way"; to: Way["to"]; at: V3 }
  /** To a teammate's spore, and to stay there until it wakes. */
  | { do: "wake"; id: number; at: V3 }
  /** In the great vessels the germ gets off at the next organ by itself. This lets that one go by. */
  | { do: "ride"; organ: number; at: V3 };

/** Where to swim next: into the blood out of a burning organ, into the last circle, or to a cell that is behind something. */
export interface Way extends V3 {
  to: "blood" | "zone" | "cell";
}

/** What a player holds down, and where they look. */
export interface Keys {
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  buttons: number;
}

/** What the button has to know. */
export interface Scene {
  space: Space;
  p: V3;
  where: Where;
  yaw: number;
  pitch: number;
  way: Way | null;
  /** Cells with an enemy in them. */
  taken: ReadonlySet<number>;
  /** Cells a killer T cell is putting down, with whoever is in them. */
  doomed: ReadonlySet<number>;
  /** The cell the germ one is fighting has gone into, or -1. */
  refuge: number;
  /** Teammates who can be woken. */
  spores: readonly (V3 & { id: number; where: Where })[];
  /** Whether getting off at an organ is worth it: open, and for a while yet. */
  worth: (organ: number) => boolean;
  /** In a fight, so this is not the moment to be taken anywhere. */
  busy: boolean;
}

/** How far away a cell may be, from its surface. */
const SIGHT = 60;
/** A bit slimmer than a germ: one that brushes against something slides past it. */
const SLIM = 0.55;
/** Units ahead at which it starts to cross the great vessels towards an opening: two and a half seconds. */
const TURN_OFF = 380;
/** Units across that it manages for each unit the stream carries it along. */
const ACROSS = 0.33;
/** How far past an opening it still tries to get in. */
const PAST = 90;
/** How far inside the branch it aims in the end. Aiming at the edge would let the stream win. */
const INSIDE = 40;
/** Units before an opening at which it can still be avoided. */
const TOO_LATE = 330;
/** How near a vessel has to be, and for how many looks (ten a second), before the button offers it instead of a cell. In the lungs they are everywhere. */
const AT_VESSEL = 3.5;
const GAZE = 8;
/** Looks for which something new has to stay before the button says so. It must not change under a thumb. */
const STEADY = 3;
/** Ticks in an organ's vessels after which a germ that the stream has brought there gets out by itself. */
const OUT_BY_ITSELF = 75;
/** Of those, the ticks that are left for one who is only passing through a vessel and has lost the way. */
const PASSING = 45;
/** Seconds it takes to get out. A vessel that has no room behind its wall by then has to be left now. */
const TO_GET_OUT = 1;
/** Units a second down the middle of the great vessels, and the seconds it takes to get across to an opening and in. Measured. */
const RIDE = 181;
const GET_OFF = 2.1;
/** Ticks between two looks at what there is to do. */
const LOOK = 3;
/** Ticks after a press in which another one is only somebody making sure. */
const TWICE = 15;
/** Ticks after the button has changed in which a press still means what it said before. */
const LATE = 8;

const at = (p: V3, d: V3, s: number): V3 => ({ x: p.x + d.x * s, y: p.y + d.y * s, z: p.z + d.z * s });
const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
function toward(a: V3, b: V3): V3 {
  const l = gap(a, b) || 1;
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: (b.z - a.z) / l };
}
/** Where a straight swim ends, at most `far` units away. */
function ahead(space: Space, where: Where, p: V3, d: V3, far: number, r: number): { p: V3; s: number } {
  const s = space.reach(where, p, at(p, d, far), r) * far;
  return { p: at(p, d, s), s };
}
/** Twenty-six directions, all round. */
const ROUND: V3[] = Array.from({ length: 27 }, (_, i) => [(i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1])
  .filter(([x, y, z]) => x !== 0 || y !== 0 || z !== 0)
  .map(([x, y, z]) => ({ x: x / len3(x, y, z), y: y / len3(x, y, z), z: z / len3(x, y, z) }));

// ---------- What there is to do ----------

/** What there is to do here, but for a vessel to go into. `before` is what the button did a moment ago: that stays unless something else is clearly better. */
export function offer(s: Scene, before: Act | null): Act | null {
  const organ = s.space.world.organAt(s.p.x, s.p.y, s.p.z);
  // The stream leads out of a burning organ, and its walls hold until then.
  if (s.where === TUBE) return organ < 0 || s.space.leaving[organ] ? null : outOfVessel(s, before);
  if (s.way && s.way.to !== "cell") return { do: "way", to: s.way.to, at: s.way };
  // It burns or soon will, so the way out is all that matters, and the server is still looking for it.
  if (organ >= 0 && s.space.leaving[organ]) return null;
  if (s.where !== TISSUE) return outOfCell(s, before);
  return spore(s) ?? cell(s, before, organ) ?? (s.way ? { do: "way", to: s.way.to, at: s.way } : null);
}

/** Whether a cell can be swum into in a straight line. */
export function straight(space: Space, p: V3, i: number): boolean {
  const [x, y, z] = space.world.data.cells[i].p;
  const k = space.reach(TISSUE, p, { x, y, z }, SLIM);
  return space.world.cellDistance(i, p.x + (x - p.x) * k, p.y + (y - p.y) * k, p.z + (z - p.z) * k) < BODY_R + 0.6;
}
/** The cell to infect: near, and near to where the player looks. */
export function cell(s: Pick<Scene, "space" | "p" | "yaw" | "pitch" | "taken" | "doomed" | "refuge">, before: Act | null, organ: number): Act | null {
  const { space, p } = s;
  const { cells } = space.world.data;
  const look = lookDir(s.yaw, s.pitch);
  const list: { i: number; score: number }[] = [];
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c.organ !== organ || !c.enter || space.burst[i] || s.doomed.has(i)) continue;
    const dx = c.p[0] - p.x;
    const dy = c.p[1] - p.y;
    const dz = c.p[2] - p.z;
    const l = len3(dx, dy, dz) || 1;
    const r = (c.r[0] + c.r[1] + c.r[2]) / 3;
    const far = Math.max(0, l - r);
    if (far > SIGHT) continue;
    const off = Math.max(0, Math.acos(Math.max(-1, Math.min(1, (dx * look.x + dy * look.y + dz * look.z) / l))) - Math.atan2(r, l));
    // One with an enemy in it is for those who look straight at it, or who have driven it in there.
    const score = far / 30 + off * 0.6 + (i === s.refuge ? -3 : s.taken.has(i) && off > 0 ? 2 : 0) - (before?.do === "enter" && before.cell === i ? 0.4 : 0);
    list.push({ i, score });
  }
  list.sort((a, b) => a.score - b.score);
  for (const { i } of list.slice(0, 12)) if (straight(space, p, i)) return { do: "enter", cell: i, at: { x: cells[i].p[0], y: cells[i].p[1], z: cells[i].p[2] } };
  return null;
}
function spore(s: Scene): Act | null {
  let best: (V3 & { id: number }) | null = null;
  for (const o of s.spores) {
    const d = gap(o, s.p);
    if (o.where !== s.where || d > 45 || (best && d >= gap(best, s.p)) || s.space.reach(s.where, s.p, o, SLIM) * d < d - 3) continue;
    best = o;
  }
  return best && { do: "wake", id: best.id, at: { x: best.x, y: best.y, z: best.z } };
}
/** A vessel under the crosshair. Only what one looks at, or people would be drawn back into the blood they have just left. */
/** The vessel the player has swum up to and looks at. */
function vessel(s: Scene): Act | null {
  const { space } = s;
  const { world } = space;
  const look = lookDir(s.yaw, s.pitch);
  const end = ahead(space, TISSUE, s.p, look, AT_VESSEL, 0.35).p;
  const d = world.tube(end.x, end.y, end.z);
  const kind = world.data.tubes[world.nearTube]?.kind;
  if (d > WALL + 1.3 || kind === undefined || kind === "trunk" || world.organAt(end.x, end.y, end.z) < 0) return null;
  const n = world.tubeNormal(end.x, end.y, end.z, { x: 0, y: 0, z: 0 });
  const wall = at(end, n, 1 - d);
  if (space.beyond(TISSUE, wall, n.x, n.y, n.z, BODY_R)?.where !== TUBE) return null;
  return { do: "blood", at: wall, dir: { x: -n.x, y: -n.y, z: -n.z } };
}
/** Straight across the stream, where there is room behind the wall, as near as possible to where the player looks. */
function outOfVessel(s: Scene, before: Act | null): Act | null {
  const { space, p } = s;
  const { world } = space;
  const f = space.flow(p, { x: 0, y: 0, z: 0 });
  const v = len3(f.x, f.y, f.z);
  const look = lookDir(s.yaw, s.pitch);
  const u = v > 1 ? { x: f.x / v, y: f.y / v, z: f.z / v } : look;
  // Two directions across the vessel.
  const up = Math.abs(u.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  let a = { x: u.y * up.z - u.z * up.y, y: u.z * up.x - u.x * up.z, z: u.x * up.y - u.y * up.x };
  a = at({ x: 0, y: 0, z: 0 }, a, 1 / len3(a.x, a.y, a.z));
  const b = { x: u.y * a.z - u.z * a.y, y: u.z * a.x - u.x * a.z, z: u.x * a.y - u.y * a.x };
  let best: Act | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i < 12; i++) {
    const w = (i / 6) * Math.PI;
    const dir = { x: a.x * Math.cos(w) + b.x * Math.sin(w), y: a.y * Math.cos(w) + b.y * Math.sin(w), z: a.z * Math.cos(w) + b.z * Math.sin(w) };
    const end = ahead(space, TUBE, p, dir, 40, BODY_R * 0.75);
    const n = world.tubeNormal(end.p.x, end.p.y, end.p.z, { x: 0, y: 0, z: 0 });
    // Pressed against the wall, a step away from it ends at once as well.
    if (dot(n, dir) < 0.3) continue;
    const hit = space.beyond(TUBE, end.p, -n.x, -n.y, -n.z, BODY_R);
    if (!hit || hit.where === TUBE) continue;
    const score = dot(dir, look) * 1.5 - end.s / 12 + (before?.do === "out" ? dot(dir, before.dir) * 0.6 : 0);
    if (score <= bestScore) continue;
    bestScore = score;
    // The stream goes on while the germ crosses it: this is about where it gets to the wall.
    const spot = at(end.p, u, 2 + v * 0.02 * (end.s + 4));
    const depth = world.tube(spot.x, spot.y, spot.z);
    const out = world.tubeNormal(spot.x, spot.y, spot.z, { x: 0, y: 0, z: 0 });
    best = { do: "out", at: at(spot, out, -depth), dir };
  }
  return best;
}
/** Through the membrane, as near as possible to where the player looks. */
function outOfCell(s: Scene, before: Act | null): Act | null {
  const { space, p, where } = s;
  const look = lookDir(s.yaw, s.pitch);
  let best: Act | null = null;
  let bestScore = -Infinity;
  for (const dir of ROUND) {
    const end = ahead(space, where, p, dir, 40, BODY_R * 0.75);
    // Leaves the outside of the membrane in `cellN`, unless it was the nucleus that was in the way.
    if (space.world.cellDistance(where, end.p.x, end.p.y, end.p.z) < -BODY_R - 1) continue;
    const { x, y, z } = space.world.cellN;
    if (x * dir.x + y * dir.y + z * dir.z < 0.3) continue;
    const hit = space.beyond(where, end.p, -x, -y, -z, BODY_R);
    if (!hit) continue;
    // Better into the open than into the next cell, and into a vessel only if there is nothing else: nobody who wants out means the blood.
    const score = dot(dir, look) - end.s / 25 + (hit.where === TISSUE ? 0.6 : hit.where === TUBE ? -6 : 0) + (before?.do === "out" ? dot(dir, before.dir) * 0.6 : 0);
    if (score <= bestScore) continue;
    bestScore = score;
    best = { do: "out", at: at(end.p, dir, BODY_R), dir };
  }
  return best;
}

// ---------- The great vessels ----------

/**
 * How far along a vessel a point is, which way the vessel runs there, and whether the point is in it. Where a branch meets the vessel,
 * `World.tube` would answer for the branch.
 */
function along(pts: readonly number[], p: V3): { s: number; u: V3; /** The nearest point in the middle of it, and how wide it is there. */ q: V3; r: number; inside: boolean } {
  let best = { s: 0, u: { x: 0, y: 0, z: 1 }, q: p, r: 0, inside: false };
  let near = Infinity;
  let walked = 0;
  for (let i = 0; i + 7 < pts.length; i += 4) {
    const a = { x: pts[i], y: pts[i + 1], z: pts[i + 2] };
    const b = { x: pts[i + 4], y: pts[i + 5], z: pts[i + 6] };
    const l = gap(a, b);
    const u = toward(a, b);
    const t = Math.max(0, Math.min(l, dot({ x: p.x - a.x, y: p.y - a.y, z: p.z - a.z }, u)));
    const d = gap(p, at(a, u, t));
    if (d < near) {
      near = d;
      const r = pts[i + 3] + ((pts[i + 7] - pts[i + 3]) * t) / l;
      best = { s: walked + t, u, q: at(a, u, t), r, inside: d < r };
    }
    walked += l;
  }
  return best;
}

/** Along with the stream, and away from the wall, where it is slow. */
function withStream(space: Space, p: V3): V3 {
  const f = space.flow(p, { x: 0, y: 0, z: 0 });
  const v = len3(f.x, f.y, f.z) || 1;
  const n = space.world.tubeNormal(p.x, p.y, p.z, { x: 0, y: 0, z: 0 });
  const k = clamp((2.6 + space.world.tube(p.x, p.y, p.z)) / 2, 0, 0.7);
  return { x: f.x / v - n.x * k, y: f.y / v - n.y * k, z: f.z / v - n.z * k };
}

/** The openings on the way round, in the order of the stream. */
export class Loop {
  readonly length: number;
  /** The point the great vessels run around. */
  readonly middle: V3;
  private readonly pts: readonly number[];
  private readonly stops: { organ: number; along: number; mouth: V3; into: V3; /** The branch that leads into it. */ branch: readonly number[] }[];
  constructor(private readonly world: World) {
    const { tubes, organs } = world.data;
    const trunk = tubes.findIndex((t) => t.kind === "trunk");
    this.length = world.tubeLength[trunk];
    this.pts = tubes[trunk].pts;
    const mean = (k: number) => this.pts.reduce((sum, v, i) => sum + (i % 4 === k ? v : 0), 0) / (this.pts.length / 4);
    this.middle = { x: mean(0), y: mean(1), z: mean(2) };
    this.stops = organs.map((o, organ) => {
      const [x, y, z] = o.mouth;
      const gate = tubes.find((t) => t.gate && t.organ === organ);
      if (!gate) throw new Error(`No way into organ ${organ}`);
      const { pts } = gate;
      let i = 0;
      const from = (k: number) => len3(pts[k] - x, pts[k + 1] - y, pts[k + 2] - z);
      for (let k = 0; k < pts.length; k += 4) if (from(k) < from(i)) i = k;
      while (i + 4 < pts.length && from(i) < INSIDE) i += 4;
      return { organ, along: along(this.pts, { x, y, z }).s, mouth: { x, y, z }, into: { x: pts[i], y: pts[i + 1], z: pts[i + 2] }, branch: pts };
    });
  }
  /** Units along the stream from a point in the great vessels to an organ's opening. Null anywhere else. */
  to(p: V3, organ: number): number | null {
    const here = this.inside(p);
    return here === null ? null : (this.stops[organ].along - here + this.length) % this.length;
  }
  /** Across the stream, away from the side an organ hangs on. Most are inside the loop, the lungs are outside. */
  besides(p: V3, organ: number): V3 {
    const { mouth, into } = this.stops[organ];
    const branch = { x: into.x - mouth.x, y: into.y - mouth.y, z: into.z - mouth.z };
    const out = this.outward(p);
    return dot(branch, this.outward(mouth)) < 0 ? out : { x: -out.x, y: -out.y, z: -out.z };
  }
  /**
   * Down the middle, where the stream is three times as quick as at the wall. Past the opening of `pass` it keeps to the other side, because
   * openings draw in whatever comes close.
   */
  ride(p: V3, pass: number): V3 {
    const { q, r, u } = along(this.pts, p);
    const lane = pass < 0 ? q : at(q, this.besides(p, pass), r * 0.4);
    return toward(p, at(lane, u, 60));
  }
  /** Down the middle of the branch into an organ, or null outside of it. */
  branch(p: V3, organ: number): V3 | null {
    const { q, u, inside } = along(this.stops[organ].branch, p);
    return inside ? toward(p, at(q, u, 60)) : null;
  }
  /** Whether a point is in the great vessels, and not in one that joins them. */
  has(p: V3): boolean {
    return this.inside(p) !== null;
  }
  /** Away from the middle of the loop, straight across the stream. */
  private outward(p: V3): V3 {
    const { u } = along(this.pts, p);
    const out = toward({ x: this.middle.x, y: p.y, z: this.middle.z }, p);
    return toward({ x: 0, y: 0, z: 0 }, at(out, u, -dot(out, u)));
  }
  /** The place along the great vessels, or null outside of them. */
  private inside(p: V3): number | null {
    if (this.world.organAt(p.x, p.y, p.z) >= 0) return null;
    const here = along(this.pts, p);
    return here.inside ? here.s : null;
  }
  /**
   * Not in the great vessels: null. Otherwise the next opening that is worth it and can still be reached. `chosen` stays chosen until it is
   * behind, or a rider would be sent back and forth between two of them. `any`: also one that can no longer be reached.
   */
  next(p: V3, worth: (organ: number) => boolean, chosen = -1, any = false): Stop | null {
    const here = this.inside(p);
    if (here === null) return null;
    let best: Stop | null = null;
    for (const s of this.stops) {
      let far = (s.along - here + this.length) % this.length;
      const d = gap(p, s.mouth);
      // Right in front of the opening the germ is a little past it, and that is where it goes in.
      if (s.organ === chosen && far > this.length - PAST && d < PAST) far -= this.length;
      if (!worth(s.organ) || (best && far >= best.far)) continue;
      const across = Math.sqrt(Math.max(0, d * d - far * far));
      if (!any && s.organ !== chosen && across > far * ACROSS + 25) continue;
      best = { organ: s.organ, mouth: s.mouth, into: s.into, far, seconds: far / RIDE + GET_OFF };
    }
    return best;
  }
}
export interface Stop {
  organ: number;
  mouth: V3;
  /** A little way into the branch. */
  into: V3;
  /** Units along the stream until there, and how long that takes. */
  far: number;
  seconds: number;
}

// ---------- Doing it ----------

const same = (a: Act | null, b: Act | null): boolean =>
  a === b || (a !== null && b !== null && a.do === b.do && (a.do !== "enter" || a.cell === (b as typeof a).cell) && (a.do !== "way" || a.to === (b as typeof a).to) && (a.do !== "ride" || a.organ === (b as typeof a).organ));

/** A journey, not a step through a wall. The button then says "Stop". */
const long = (a: Act): boolean => a.do === "way" || a.do === "wake";

/** Holds what the button offers and what the germ is doing by itself. One per player. */
export class Pilot {
  offer: Act | null = null;
  /** What it offered until it changed, and the tick at which it did. */
  private before: Act | null = null;
  private changed = 0;
  going: Act | null = null;
  /** The next organ on the way round, if the germ is in the great vessels. It gets off there. */
  stop: Stop | null = null;
  /** The organ picked on the body map, or -1. The germ goes there: into the blood, round, off, and out. */
  goal = -1;
  /** Organs let go by, until they are behind, and the tick at which the last one was. */
  private readonly past = new Set<number>();
  private passedAt = -TWICE;
  private readonly loop: Loop;
  private ticks = 0;
  private since = 0;
  /** Ticks since it last left the blood. */
  private outFor = 1e9;
  /** Ticks in this organ's vessels, or null when it went in there itself: then it stays until it is told otherwise. */
  private broughtFor: number | null = 0;
  private gaze = 0;
  private fresh = 0;
  private wasIn: Where = TISSUE;
  private wasAt = -1;
  constructor(world: World) {
    this.loop = new Loop(world);
  }

  /** The button. People press it twice, so a step through a wall goes on when it is pressed again. A journey stops, but not at once. */
  press(): void {
    if (this.going) {
      if (long(this.going) && this.since > TWICE) this.stopIt();
      return;
    }
    const act = this.before && this.ticks - this.changed < LATE ? this.before : this.offer;
    if (!act) return;
    if (act.do === "ride") {
      if (this.ticks - this.passedAt < TWICE) return;
      this.passedAt = this.ticks;
      this.past.add(act.organ);
      this.stop = null;
      this.offer = null;
      return;
    }
    if (act.do !== "way") this.goal = -1;
    this.begin(act);
  }
  private begin(act: Act): void {
    this.going = act;
    this.since = 0;
    this.before = null;
  }
  /** The player has something else in mind. */
  stopIt(): void {
    this.going = null;
    this.goal = -1;
  }
  /** Picked on the body map. */
  travel(organ: number): void {
    this.goal = organ;
    this.going = null;
    this.past.clear();
  }
  /** Seconds until it gets out of the blood by itself, or null when it will not. */
  get leavesIn(): number | null {
    return this.wasIn === TUBE && this.wasAt >= 0 && this.broughtFor !== null && this.goal < 0 ? Math.max(0, OUT_BY_ITSELF - this.broughtFor) * DT : null;
  }

  /** Up and down are only keys, so what they cannot say is saved up and they are pressed in turns. */
  private lift = 0;
  /**
   * One tick of the player's keys and the pilot's, made into one. `led` tells whether the germ goes somewhere by itself.
   *
   * The player may want to swim elsewhere meanwhile. A step into a cell or through a wall takes half a second and goes on; only "back" stops
   * it. On a long way whoever swims aside or back does so for as long as they like, to dodge or to pick something up.
   */
  drive(s: Scene, b: Body, keys: Keys): Keys & { led: boolean } {
    const lead = this.step(s, b);
    const short = this.going !== null && !long(this.going);
    const own = short ? keys.mz < -0.5 : Math.abs(keys.mx) > 0.5 || keys.mz < -0.35 || (keys.buttons & (BTN.up | BTN.down)) !== 0;
    if (short && own) this.stopIt();
    if (!lead || own) return { ...keys, led: false };
    const { dir } = lead;
    const still = len3(dir.x, dir.y, dir.z) < 0.5;
    const buttons = (keys.buttons & ~(BTN.up | BTN.down)) | lead.buttons;
    if ((keys.buttons & (BTN.attack | BTN.trait)) === 0) return { mx: 0, mz: still ? 0 : 1, yaw: still ? keys.yaw : yawOf(dir.x, dir.z), pitch: still ? keys.pitch : pitchOf(dir.x, dir.y, dir.z), buttons, led: true };
    // The shots go where the player looks, and the germ goes where it has to.
    const k = swimKeys(dir.x, dir.y, dir.z, keys.yaw, keys.pitch);
    this.lift += k.up;
    const up = Math.round(clamp(this.lift, -1, 1));
    this.lift -= up;
    return { mx: k.mx, mz: k.mz, yaw: keys.yaw, pitch: keys.pitch, buttons: buttons | (up > 0 ? BTN.up : up < 0 ? BTN.down : 0), led: true };
  }

  /** Which way to swim and what to press, or null when the player swims alone. */
  private step(s: Scene, b: Body): { dir: V3; buttons: number } | null {
    const organ = s.space.world.organAt(s.p.x, s.p.y, s.p.z);
    const moved = this.wasIn !== s.where;
    this.ticks++;
    this.since++;
    this.outFor = this.wasIn === TUBE && s.where !== TUBE ? 0 : this.outFor + 1;
    // It is there, or it burns by now.
    if (this.goal >= 0 && (organ === this.goal || s.space.leaving[this.goal])) this.goal = -1;
    if (s.where === TUBE) {
      // From the needle, out of the great vessels, or out of a cell that lies against a vessel: nobody chose to be in here. On the way to a cell it
      // is only passing through: an air sac is walled in by vessels, and the next cell may be in the one beside it.
      if (moved && this.ticks > 1) this.broughtFor = this.going?.do === "way" ? (this.going.to === "blood" ? null : OUT_BY_ITSELF - PASSING) : this.wasIn >= 0 ? 0 : null;
      else if (organ !== this.wasAt) this.broughtFor = 0;
      else if (this.broughtFor !== null) this.broughtFor++;
    }
    // What was begun in one kind of place is over in the next. Only a way goes through several, until it is in the blood or has got to a cell.
    if (moved && this.going && !(this.going.do === "way" && (s.where !== TUBE || this.going.to !== "blood"))) this.going = null;
    this.wasIn = s.where;
    this.wasAt = organ;
    if (moved || this.ticks % LOOK === 0) this.look(s, moved);
    if (!this.going && this.offer) {
      if ((this.leavesIn === 0 && this.offer.do === "out" && !s.busy) || (this.goal >= 0 && this.offer.do === "way" && this.offer.to === "blood")) this.begin(this.offer);
    }
    // The server shows the way spot by spot. What the player looks at meanwhile has nothing to do with it.
    if (this.going?.do === "way" && s.way?.to === this.going.to) this.going = { do: "way", to: s.way.to, at: s.way };
    const act = this.going;
    if (act) {
      const doing = this.carryOut(s, b, act);
      // It has taken too long: something is in the way that nobody thought of.
      if (!doing || (!long(act) && this.since > 120)) this.going = null;
      else return doing;
    }
    if (s.where !== TUBE) return null;
    // Out of an organ that burns, and on a journey: nobody wants to stay in here.
    if (organ >= 0) return s.space.leaving[organ] || this.goal >= 0 ? { dir: withStream(s.space, b), buttons: 0 } : null;
    const { stop } = this;
    if (!this.loop.has(b)) return { dir: (stop && this.loop.branch(b, stop.organ)) ?? withStream(s.space, b), buttons: 0 };
    const first = this.loop.next(b, () => true, stop?.organ ?? -1, true);
    const pass = first && first.far < TURN_OFF && first.organ !== stop?.organ ? first.organ : -1;
    if (!stop || stop.far > TURN_OFF || pass >= 0) return { dir: this.loop.ride(b, pass), buttons: 0 };
    return { dir: toward(b, gap(b, stop.mouth) < 70 ? stop.into : stop.mouth), buttons: stop.far < 200 ? BTN.act : 0 };
  }

  /** Every `LOOK` ticks: what there is to do. */
  private look(s: Scene, moved: boolean): void {
    for (const organ of this.past) if (s.where !== TUBE || this.wasAt >= 0 || (this.loop.to(s.p, organ) ?? 0) > this.loop.length * 0.9) this.past.delete(organ);
    if (s.where === TUBE && this.wasAt < 0) {
      // Where a vein joins the great vessels a germ is in neither for a moment. So it is in the branch it gets off by, where only time still runs.
      if (this.stop && !this.loop.has(s.p)) {
        this.stop = { ...this.stop, seconds: Math.max(0, this.stop.seconds - LOOK * DT) };
        return;
      }
      const chosen = this.stop?.organ;
      const open = (organ: number) => !this.past.has(organ) && !s.space.shut[organ];
      this.stop = (this.goal >= 0 ? this.loop.next(s.p, (organ) => organ === this.goal && open(organ), chosen) : null)
        ?? this.loop.next(s.p, (organ) => open(organ) && s.worth(organ), chosen) ?? this.loop.next(s.p, open, chosen);
      // Too close to an opening it draws the germ in whatever one does.
      this.offer = this.stop && this.stop.organ !== this.goal && this.stop.far > TOO_LATE ? { do: "ride", organ: this.stop.organ, at: this.stop.mouth } : null;
      this.before = null;
      return;
    }
    this.stop = null;
    let next = offer(s, this.going ?? this.offer);
    // Into a vessel only when somebody means it: they stay at its wall. Fresh out of the blood nobody wants back in.
    const wall = s.where === TISSUE && (next === null || next.do === "enter" || (next.do === "way" && next.to === "cell")) && !s.space.leaving[this.wasAt] ? vessel(s) : null;
    this.gaze = wall ? this.gaze + 1 : 0;
    if (wall && this.outFor > 90 && this.gaze >= GAZE) next = wall;
    if (next?.do === "out" && s.where === TUBE && !this.going && (this.broughtFor !== null || this.goal >= 0) && !this.lasts(s, next)) {
      // Whoever wants to be here is let out while there is time. On a journey the last stretch of a vessel is no place to get out any more.
      if (this.goal >= 0) next = null;
      else this.broughtFor = OUT_BY_ITSELF;
    }
    // There was something behind the wall, and there is not any more: no use pushing.
    this.lost = this.going?.do === "out" && next?.do !== "out" ? this.lost + 1 : 0;
    if (this.lost > 3) this.going = null;
    // The place on the wall moves along with the stream, and a way goes on from spot to spot. A cell that comes in sight ends the search for one.
    if (this.going && next && this.going.do !== "enter" && this.going.do !== "blood" && (same(this.going, next) || (this.going.do === "way" && this.going.to === "cell" && next.do === "enter"))) {
      if (this.going.do !== next.do) this.since = 0;
      this.going = next;
    }
    const gone = this.offer === null || (this.offer.do === "enter" && (s.space.burst[this.offer.cell] === 1 || s.doomed.has(this.offer.cell)));
    if (moved || gone || same(this.offer, next) || ++this.fresh >= STEADY) {
      this.fresh = 0;
      if (moved || gone) this.before = null;
      else if (this.offer?.do !== next?.do) {
        this.before = this.offer;
        this.changed = this.ticks;
      }
      this.offer = next;
    }
  }

  /** Looks in a row in which the way out that the germ is on was not there any more. */
  private lost = 0;

  /** Whether one could still get out a moment later, further down the stream. */
  private lasts(s: Scene, now: Act): boolean {
    const p = { x: s.p.x, y: s.p.y, z: s.p.z };
    const f = { x: 0, y: 0, z: 0 };
    const steps = 5;
    for (let i = 0; i < steps; i++) {
      s.space.flow(p, f);
      const v = len3(f.x, f.y, f.z) || 1;
      // Most people hold "ahead" and look along the stream.
      const k = ((v + 14) / v) * (TO_GET_OUT / steps);
      p.x += f.x * k;
      p.y += f.y * k;
      p.z += f.z * k;
    }
    return offer({ ...s, p }, now) !== null;
  }

  private carryOut(s: Scene, b: Body, act: Act): { dir: V3; buttons: number } | null {
    const { space } = s;
    const dash = (far: boolean) => (far && b.dashCd === 0 && !b.dashHeld ? BTN.dash : 0);
    switch (act.do) {
      case "enter": {
        if (space.burst[act.cell] || s.doomed.has(act.cell)) return null;
        const d = space.world.cellDistance(act.cell, b.x, b.y, b.z);
        // Through this wall and no other: on the way there it may brush against a vessel.
        return { dir: toward(b, act.at), buttons: (d < BODY_R + 1.2 ? BTN.act : 0) | dash(d > 7) };
      }
      case "out": return { dir: act.dir, buttons: BTN.act | dash(true) };
      case "blood": {
        const near = gap(b, act.at) < 3;
        return { dir: near ? act.dir : toward(b, act.at), buttons: near ? BTN.act : dash(gap(b, act.at) > 7) };
      }
      case "way": {
        // It has come to an end: the germ is where it was going.
        if (!s.way || s.way.to !== act.to || (act.to === "cell" && s.where >= 0)) return null;
        const d = gap(b, act.at);
        // Into a vessel only where the way itself leads into one, because on the way it brushes against vessels all the time. And out of a cell that lies on it.
        const door = d < 5 && space.world.tube(act.at.x, act.at.y, act.at.z) < 0;
        return { dir: toward(b, act.at), buttons: (door || s.where !== TISSUE ? BTN.act : 0) | dash(d > 14) };
      }
      case "wake": {
        const o = s.spores.find((x) => x.id === act.id && x.where === s.where);
        if (!o) return null;
        return { dir: gap(o, b) < 2.2 ? { x: 0, y: 0, z: 0 } : toward(b, o), buttons: 0 };
      }
      case "ride": return null;
    }
  }
}
