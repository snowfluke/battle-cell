import { canSee, cellMark } from "../shared/aim.ts";
import { safety } from "../shared/fever.ts";
import { OPEN, PLACES, type PlaceId, type Where } from "../shared/land.ts";
import { gap, len3, lookDir, yawOf, type V3 } from "../shared/math.ts";
import type { DeathCause, ImmuneSnap, Mood } from "../shared/protocol.ts";
import { DT, EXECUTE, HUNT, IMMUNE, TICK_HZ, TRAIT, type ImmuneKind, type ImmuneRule } from "../shared/rules.ts";
import { Route } from "../shared/ways.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";
import type { Prey } from "./shots.ts";

export interface ImmuneCell extends V3 {
  id: number;
  kind: ImmuneKind;
  rule: ImmuneRule;
  /** The team it fights for, and who turned or made it. Null is the body. */
  team: number | null;
  owner: Fighter | null;
  /** Where it keeps watch: it wanders about there while nothing happens. */
  home: { x: number; z: number; r: number };
  where: Where;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  health: number;
  mood: Mood;
  target: Prey | null;
  /** Where it last knew its target to be. */
  trace: V3 | null;
  traceT: number;
  /** Where it is going, and how it gets there. */
  goal: V3 | null;
  route: Route;
  thinkT: number;
  windup: number;
  cooldown: number;
  /** Seconds left of squeezing out of a cell, and where to. */
  squeezeT: number;
  exit: V3 | null;
  /** Seconds a twin or a converted cell has left. */
  left: number;
  heldUntil: number;
  /** It was hit, so it fights back even while the body is still calm. */
  angry: { at: number; until: number } | null;
  /** The sick cell a killer T cell is working on. */
  patient: number | null;
  stuckT: number;
}
/** The guards of each place at the start. The spleen is their barracks, and marrow, in the thigh, is where they are made. */
const START: Partial<Record<PlaceId | "open", Partial<Record<ImmuneKind, number>>>> = {
  scalp: { neutrophil: 1 }, brain: { macrophage: 3 }, mouth: { neutrophil: 2 }, lungs: { macrophage: 4, neutrophil: 2 }, heart: { macrophage: 1, neutrophil: 1 }, liver: { macrophage: 3, neutrophil: 1 },
  stomach: { macrophage: 1, neutrophil: 1 }, spleen: { neutrophil: 4, macrophage: 3 }, kidneys: { macrophage: 1, neutrophil: 1 }, gut: { macrophage: 2, neutrophil: 2 }, bladder: { neutrophil: 1 }, biceps: { macrophage: 1, neutrophil: 1 },
  hand: { neutrophil: 2 }, thigh: { neutrophil: 4, macrophage: 1 }, knee: { macrophage: 1 }, foot: { neutrophil: 2 }, open: { neutrophil: 4, macrophage: 3 },
};
/** Most of them within so many units of a noise that calls for more. */
const CROWD = 9;
const HEARD = 120;
/** Units they come from when they are called: out of the blood, if a river is there. */
const COMES = { from: 45, to: 95 };
/** How far one wanders from the place it guards. */
const BEAT = 60;
const SQUEEZE_SECONDS = 0.5;
/** Units from its surface at which any germ is felt. */
const BUMP = 1.5;
/** Noise at a spot that calls for one more neutrophil. */
const CALL = 40;

export class Immune {
  readonly cells: ImmuneCell[] = [];
  /** Where there was noise, and how much of it nobody has answered yet. */
  private readonly noises: { x: number; z: number; loud: number }[] = [];
  private nextId = 1;
  private sentKillers = 0;

  constructor(private readonly match: Match) {
    const { ground, rng } = match;
    for (const [place, kinds] of Object.entries(START) as [PlaceId | "open", Partial<Record<ImmuneKind, number>>][]) for (const [kind, n] of Object.entries(kinds) as [ImmuneKind, number][]) {
      for (let i = 0; i < n; i++) {
        const p = ground.random(rng, place === "open" ? -1 : PLACES.indexOf(place));
        this.add(kind, p, OPEN, { x: p.x, z: p.z, r: BEAT }, null);
      }
    }
  }

  private add(kind: ImmuneKind, p: V3, where: Where, home: ImmuneCell["home"], owner: Fighter | null): ImmuneCell {
    const rule = IMMUNE[kind];
    const c: ImmuneCell = {
      id: this.nextId++ & 0xffff, kind, rule, team: owner?.team ?? null, owner, home, where, x: p.x, y: this.match.space.land.floor(p.x, p.z) + rule.core, z: p.z, vx: 0, vy: 0, vz: 0, yaw: this.match.rng() * 6.28,
      health: rule.health, mood: "calm", target: null, trace: null, traceT: 0, goal: null, route: new Route(this.match.ground.ways), thinkT: this.match.rng() * 0.5, windup: 0, cooldown: 0, squeezeT: 0, exit: null,
      left: Infinity, heldUntil: 0, angry: null, patient: null, stuckT: 0,
    };
    this.cells.push(c);
    return c;
  }
  addTwin(f: Fighter): void {
    const p = this.beside(f, 0.5);
    const c = this.add("twin", p, f.where, { x: p.x, z: p.z, r: BEAT }, f);
    c.left = TRAIT.divide.seconds;
    this.match.space.settle(c.where, c, c.rule.core, 3);
  }
  /** Where a twin stays while there is nobody to fight: ahead of its owner and to their left. Born inside of them, and trailing behind, it was never seen by anybody. */
  private beside(f: Fighter, share = 1): V3 {
    const a = lookDir(f.yaw, 0);
    const { x, y, z } = f.body;
    return { x: x + (a.x * 5 + a.z * 4.5) * share, y, z: z + (a.z * 5 - a.x * 4.5) * share };
  }
  convert(c: ImmuneCell, f: Fighter): void {
    c.team = f.team;
    c.owner = f;
    c.left = TRAIT.convert.seconds;
    c.target = null;
    c.patient = null;
    c.windup = 0;
    c.mood = "calm";
    c.thinkT = 0;
  }

  /** A hunt is over. Those that were waiting outside the cell bit whoever came out of it, right after "They have lost you". */
  forget(f: Fighter): void {
    f.lostUntil = this.match.tickNo + HUNT.lost * TICK_HZ;
    for (const c of this.cells) {
      if (c.team !== null) continue;
      if (c.angry?.at === f.id) c.angry = null;
      if (c.target === f) c.target = c.trace = null;
    }
  }
  /** Noise from a fight or a burst cell calls help to that spot. */
  hear(p: V3, amount: number): void {
    const near = this.noises.find((n) => Math.hypot(n.x - p.x, n.z - p.z) < HEARD * 0.6);
    if (near) Object.assign(near, { x: p.x, z: p.z, loud: near.loud + amount });
    else this.noises.push({ x: p.x, z: p.z, loud: amount });
  }

  hurt(c: ImmuneCell, amount: number, by: Fighter | null, w: DeathCause): void {
    if (!this.cells.includes(c)) return;
    c.health -= amount;
    this.match.emit({ e: "cellhit", by: by?.id ?? 255, id: c.id, dmg: Math.max(1, Math.round(amount)), x: c.x, y: c.y, z: c.z });
    // A cell that bursts splashes those that wait around it, and a cloud meant for a germ whoever stands beside it. Only what was meant for one makes it angry:
    // in eleven of eleven hiding places people were bitten as they came out, right after "They have lost you".
    if (by && c.team !== by.team && w !== "burst" && (by.mind !== null || by.marked === cellMark(c.id))) {
      c.angry = { at: by.id, until: this.match.tickNo + HUNT.kill * TICK_HZ };
      if (!c.target) {
        c.target = by;
        c.mood = "hunting";
      }
    }
    if (c.health > 0) return;
    this.cells.splice(this.cells.indexOf(c), 1);
    if (by) by.cellsKilled++;
    this.match.emit({ e: "cellkill", by: by?.id ?? null, kind: c.kind, x: c.x, y: c.y, z: c.z });
    if (c.team === null && c.kind !== "twin" && w !== "fever") this.match.dropFromImmune(c);
  }

  update(): void {
    const { match } = this;
    this.reinforce();
    for (const c of [...this.cells]) {
      if (c.left !== Infinity) {
        c.left -= DT;
        if (c.left <= 0) {
          if (c.kind === "twin") this.hurt(c, 1e4, null, "fever");
          else {
            // The body takes its cell back.
            c.team = null;
            c.owner = null;
            c.left = Infinity;
            c.target = null;
          }
          continue;
        }
      }
      // What the fire has overtaken is gone.
      if (c.team === null && safety(match.circle, c.x, c.z) < -70) {
        this.cells.splice(this.cells.indexOf(c), 1);
        continue;
      }
      this.step(c);
    }
  }

  private reinforce(): void {
    const { match } = this;
    if (match.tickNo % 30 !== 0 || match.quiet) return;
    for (const n of this.noises) {
      n.loud = Math.max(0, n.loud - 1.5);
      if (n.loud < CALL || this.cells.filter((c) => c.team === null && Math.hypot(c.x - n.x, c.z - n.z) < HEARD).length >= CROWD) continue;
      n.loud -= CALL;
      this.send(match.closed > 0 && match.rng() < 0.4 ? "tcell" : "neutrophil", n);
    }
    for (let i = this.noises.length - 1; i >= 0; i--) if (this.noises[i].loud === 0) this.noises.splice(i, 1);
    // With each circle that has closed in, the body knows better what it is looking for.
    if (match.closed <= this.sentKillers) return;
    this.sentKillers = match.closed;
    const c = match.circle;
    for (let i = 0; i < 5; i++) {
      const p = match.ground.near(match.rng, c, 0, Math.max(30, c.r * 0.9));
      if (p) this.send("tcell", p);
    }
  }
  /** One more comes to a spot. White cells travel in the blood, so it climbs out of a river if there is one near, and never right beside somebody. */
  private send(kind: ImmuneKind, to: { x: number; z: number }): void {
    const { match } = this;
    const alone = (p: V3) => !match.fighters.some((f) => f.inPlay && gap(f.body, p) < 35) && safety(match.circle, p.x, p.z) > 0;
    const wet: V3[] = [];
    for (const { pts } of match.space.land.data.rivers) for (let i = 0; i < pts.length; i += 5) {
      const d = Math.hypot(pts[i] - to.x, pts[i + 2] - to.z);
      if (d > COMES.from && d < COMES.to) wet.push({ x: pts[i], y: pts[i + 1], z: pts[i + 2] });
    }
    const river = wet.filter(alone);
    const p = river.length > 0 ? river[Math.floor(match.rng() * river.length)] : match.ground.near(match.rng, to, COMES.from, COMES.to, alone);
    if (p) this.add(kind, p, OPEN, { x: to.x, z: to.z, r: BEAT }, null);
  }

  // ---------- One cell ----------

  private step(c: ImmuneCell): void {
    const { match } = this;
    c.cooldown = Math.max(0, c.cooldown - DT);
    c.thinkT -= DT;
    if (c.squeezeT > 0 && c.exit) {
      const k = Math.min(1, DT / c.squeezeT);
      c.x += (c.exit.x - c.x) * k;
      c.y += (c.exit.y - c.y) * k;
      c.z += (c.exit.z - c.z) * k;
      c.squeezeT -= DT;
      if (c.squeezeT < SQUEEZE_SECONDS / 2) c.where = OPEN;
      if (c.squeezeT <= 0) c.exit = null;
      return;
    }
    if (match.tickNo < c.heldUntil) {
      c.vx = c.vy = c.vz = 0;
      return;
    }
    if (c.windup > 0) {
      this.strike(c);
      return;
    }
    if (c.thinkT <= 0) {
      c.thinkT = 0.22 + match.rng() * 0.16;
      this.think(c);
    }
    this.move(c);
  }

  /** Tissue cells that killer T cells are putting down. */
  get doomed(): ReadonlySet<number> {
    return new Set(this.cells.flatMap((c) => (c.patient !== null && c.windup > 0 ? [c.patient] : [])));
  }
  /** A tissue cell has burst: what was in it is now in the space around it. */
  release(cell: number): void {
    for (const c of this.cells) {
      if (c.where === cell) c.where = OPEN;
    }
  }

  /** Whether a germ gives itself away to this cell. */
  private notices(c: ImmuneCell, f: Fighter): boolean {
    const { match } = this;
    // Germs in tissue cells are out of sight, except for a twin in the same one.
    if (f.life !== "alive" || f.body.glide || f.cloaked || (f.where >= 0 && f.where !== c.where) || match.tickNo < f.safeUntil) return false;
    // Only at whoever has hurt it. Before, one that anybody had ever hit went on hunting the next germ it saw, long after the screen had said that it was over.
    const angry = c.angry !== null && c.angry.at === f.id && match.tickNo < c.angry.until;
    if (c.team === null && !angry && (match.quiet || match.tickNo < f.lostUntil)) return false;
    const d = gap(c, f.body) - c.rule.r;
    if (c.team === null) {
      if (f.hunted > 0 && d < HUNT.far) return true;
      // It lets every other germ be, unless that one bumps into it or has hurt it.
      if (d > BUMP && !angry) return false;
    }
    if (d > c.rule.sense) return false;
    return canSee(c, { ...at(f), where: f.where, r: 1 }, match.space);
  }

  private think(c: ImmuneCell): void {
    const { match } = this;
    if (c.kind === "tcell" && c.team === null && this.findPatient(c)) return;
    let best: Prey | null = null;
    let bestD = 1e9;
    for (const f of match.fighters) {
      if (f.team === c.team || !this.notices(c, f) || (c.owner && match.spares(c.owner, f))) continue;
      // The one it hunts draws it away from others.
      const d = gap(c, f.body) - (f.hunted > 0 ? 25 : 0);
      if (d < bestD) {
        best = f;
        bestD = d;
      }
    }
    for (const o of this.cells) {
      if (o === c || o.team === c.team || (c.team === null && o.team === null) || o.where !== c.where) continue;
      const d = gap(c, o);
      if (d < c.rule.sense + o.rule.r && d < bestD) {
        best = o;
        bestD = d;
      }
    }
    if (best) {
      c.target = best;
      c.trace = { ...match.spotOf(best) };
      c.traceT = 5;
      c.mood = "hunting";
      if ("germ" in best) this.go(c, match.spotOf(best));
      return;
    }
    c.target = null;
    c.traceT -= 0.3;
    if (c.trace && c.traceT > 0) {
      c.mood = "searching";
      if (!c.goal) this.go(c, c.trace);
      return;
    }
    c.trace = null;
    c.mood = "calm";
    if (c.owner?.inPlay) {
      // Turned cells and twins stay with whoever they fight for.
      c.goal = null;
      // In a cell it is with them anyway, and a step aside would take it out through the membrane.
      const [to, far] = c.kind === "twin" && c.where === OPEN ? [this.beside(c.owner), 2] : [c.owner.body, 9 + c.rule.r];
      if (c.where !== c.owner.where || gap(c, to) > far) this.go(c, to);
    } else if (!c.goal) {
      // White cells drift towards trouble long before they find it: of a few places to go, take the one nearest to a germ that is hunted.
      const near = Array.from({ length: 6 }, () => match.ground.near(match.rng, c.home, 0, c.home.r)).filter((p) => p !== null);
      const trouble = (p: V3) => Math.min(...match.fighters.map((f) => (f.life === "alive" && !f.cloaked && f.hunted > 0 ? gap(f.body, p) : 1e9)));
      const goal = near.sort((a, b) => trouble(a) - trouble(b))[0];
      if (goal) this.go(c, goal);
    }
  }

  /** Killer T cells look for tissue cells that are being infected. True when it has one. */
  private findPatient(c: ImmuneCell): boolean {
    const { match } = this;
    if (c.patient !== null && !match.sick.has(c.patient)) c.patient = null;
    if (c.patient === null) {
      let bestD = c.rule.sense + 26;
      for (const [cell, s] of match.sick) {
        const { p } = match.space.land.data.cells[cell];
        const d = gap(c, { x: p[0], y: p[1], z: p[2] });
        if (s.progress > 0.12 && d < bestD) {
          bestD = d;
          c.patient = cell;
        }
      }
    }
    if (c.patient === null) return false;
    const [x, y, z] = match.space.land.data.cells[c.patient].p;
    const d = match.space.land.cellDistance(c.patient, c.x, c.y, c.z);
    c.mood = "hunting";
    if (d < c.rule.r + 2.5 && c.where === OPEN) {
      c.windup = EXECUTE.seconds;
      c.mood = "striking";
      c.goal = null;
    } else this.go(c, { x, y, z });
    return true;
  }

  private go(c: ImmuneCell, goal: V3): void {
    c.goal = { x: goal.x, y: goal.y, z: goal.z };
    if (c.where === OPEN) return;
    // A twin born in a cell squeezes out after its owner.
    const out = this.match.space.room(c, c.rule.core, 6, 30);
    if (!out) return;
    c.exit = out;
    c.squeezeT = SQUEEZE_SECONDS;
  }

  /** After a kill whoever did it has a moment to get away. The big one that happened to stand beside them had swallowed half their health before they had read a word. */
  private holdsBack(c: ImmuneCell, prey: Prey): boolean {
    return c.team === null && "germ" in prey && this.match.tickNo < prey.headStart && c.angry?.at !== prey.id;
  }
  private move(c: ImmuneCell): void {
    const { match } = this;
    let { goal } = c;
    const prey = c.target && match.canBeHit(c.target) ? c.target : null;
    if (prey && match.placeOf(prey) === c.where) {
      const p = match.spotOf(prey);
      const d = gap(c, p);
      const close = c.kind === "twin" ? c.rule.reach : c.rule.r + c.rule.reach;
      if (c.kind === "twin") {
        if (d < close && c.cooldown <= 0 && c.owner && canSee(c, { ...p, where: c.where, r: 1 }, match.space)) {
          match.shots.add("toxin", c.owner, { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z }, 55, c.rule.dmg * c.owner.power, close * 1.4, prey, 2, c);
          c.cooldown = c.rule.every;
        }
        if (d < 9) {
          c.vx = c.vy = c.vz = 0;
          return;
        }
      } else if (d < close && c.cooldown <= 0 && !this.holdsBack(c, prey)) {
        c.windup = c.rule.windup;
        c.mood = "striking";
        return;
      }
      goal = p;
    }
    if (!goal) {
      c.vx *= 0.8;
      c.vy *= 0.8;
      c.vz *= 0.8;
      return;
    }
    const pace = c.kind === "twin" ? 1 : c.mood === "hunting" ? 1 : c.mood === "searching" ? 0.65 : 0.34;
    const slowed = c.team !== null && c.kind !== "twin" ? 1.25 : 1;
    this.glide(c, goal, c.rule.speed * pace * slowed);
  }

  /** Crawls towards a spot, straight on where the way is free and round things where it is not. */
  private glide(c: ImmuneCell, goal: V3, speed: number): void {
    const { match } = this;
    const { space } = match;
    const d = Math.hypot(goal.x - c.x, goal.z - c.z) || 1;
    // In a tissue cell there is nothing to go round.
    let to: { x: number; z: number } | null = { x: (goal.x - c.x) / d, z: (goal.z - c.z) / d };
    if (c.where === OPEN && d > 7) {
      const may = match.searches > 0;
      const before = c.route.length(c);
      to = c.route.lead(space, c, goal, may);
      if (may && c.route.length(c) > before + 1) match.searches--;
      if (!to && c.route.lost) {
        c.goal = c.trace = null;
        return;
      }
    }
    if (!to || d < 1) {
      if (c.goal === goal || d < 2) c.goal = null;
      c.vx = c.vz = 0;
      return;
    }
    const [x0, z0] = [c.x, c.z];
    c.x += to.x * speed * DT;
    c.z += to.z * speed * DT;
    // They hold on to the ground, and the blood only nudges them.
    const f = space.flow(c, flow);
    c.x += f.x * 0.35 * DT;
    c.z += f.z * 0.35 * DT;
    space.settle(c.where, c, c.rule.core, 3);
    c.y = space.land.floor(c.x, c.z) + c.rule.core;
    c.vx = (c.x - x0) / DT;
    c.vz = (c.z - z0) / DT;
    c.vy = 0;
    if (len3(c.vx, 0, c.vz) > 0.5) c.yaw = yawOf(c.vx, c.vz);
    if (len3(c.vx, 0, c.vz) < speed * 0.25) {
      c.stuckT += DT;
      if (c.stuckT > 1.2) {
        c.stuckT = 0;
        c.goal = c.trace = null;
        c.route.clear();
      }
    } else c.stuckT = 0;
  }

  private strike(c: ImmuneCell): void {
    const { match } = this;
    c.windup -= DT;
    c.vx = c.vy = c.vz = 0;
    if (c.patient !== null) {
      if (!match.sick.has(c.patient)) {
        c.windup = 0;
        c.patient = null;
      } else if (c.windup <= 0) {
        match.execute(c.patient);
        c.patient = null;
        c.cooldown = c.rule.every;
      }
      return;
    }
    const t = c.target;
    if (t) {
      const p = match.spotOf(t);
      c.yaw = yawOf(p.x - c.x, p.z - c.z);
    }
    if (c.windup > 0) return;
    c.cooldown = c.rule.every;
    c.mood = "hunting";
    if (!t || !match.canBeHit(t) || match.placeOf(t) !== c.where) return;
    // Dashing away in time is meant to work.
    if (gap(c, match.spotOf(t)) > c.rule.r + c.rule.reach + 1.4) return;
    match.strike(t, c.rule.dmg, c.owner, c.kind, match.away(t instanceof Object && "germ" in t ? (t as Fighter).body : (t as ImmuneCell), c), c.kind === "macrophage" ? 10 : 0);
    if (c.kind === "macrophage") match.hold(t, 0.45);
    else match.slow(t, 0.7);
  }

  snaps(): ImmuneSnap[] {
    return this.cells.map((c) => ({
      id: c.id, kind: c.kind, team: c.team, x: c.x, y: c.y, z: c.z, where: c.where, yaw: c.yaw, health: c.health / c.rule.health, mood: c.mood,
      // One that puts a tissue cell down is after whoever is in it.
      target: c.patient !== null && c.windup > 0 ? (this.match.sick.get(c.patient)?.by.id ?? 255) : c.target && "germ" in c.target ? c.target.id : 255,
    }));
  }
}
const flow: V3 = { x: 0, y: 0, z: 0 };
const at = (f: Fighter): V3 => ({ x: f.body.x, y: f.body.y, z: f.body.z });
