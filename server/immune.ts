import { canSee, cellMark } from "../shared/aim.ts";
import { organStatus } from "../shared/fever.ts";
import { gap, len3, yawOf, type V3 } from "../shared/math.ts";
import type { DeathCause, ImmuneSnap, Mood } from "../shared/protocol.ts";
import { DT, EXECUTE, HUNT, IMMUNE, TICK_HZ, TRAIT, type ImmuneKind, type ImmuneRule } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE, type OrganId, type Where } from "../shared/world.ts";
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
  organ: number;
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
  path: number[];
  thinkT: number;
  windup: number;
  cooldown: number;
  /** Squeezing through a vessel wall: seconds left and where it comes out. */
  squeezeT: number;
  exit: { x: number; y: number; z: number; where: Where } | null;
  /** Seconds a twin or a converted cell has left. */
  left: number;
  heldUntil: number;
  /** It was hit, so it fights back even while the body is still calm. */
  angry: { at: number; until: number } | null;
  /** The sick cell a killer T cell is working on. */
  patient: number | null;
  stuckT: number;
}
const START: Record<OrganId, Partial<Record<ImmuneKind, number>>> = {
  skin: { neutrophil: 4, macrophage: 3 },
  brain: { neutrophil: 1, macrophage: 5 },
  liver: { neutrophil: 3, macrophage: 5 },
  spleen: { neutrophil: 7, macrophage: 5 },
  lungs: { neutrophil: 3, macrophage: 5 },
};
/** Most the body sends to one organ. */
const CROWD = 13;
const SQUEEZE_SECONDS = 0.8;
/** Units from its surface at which any germ is felt. */
const BUMP = 1.5;
/** Noise in an organ that calls for one more neutrophil. */
const CALL = 40;

export class Immune {
  readonly cells: ImmuneCell[] = [];
  /** How much noise each organ has heard. */
  private readonly noise = new Float32Array(ORGANS.length);
  private nextId = 1;
  private sentKillers = 0;

  constructor(private readonly match: Match) {
    ORGANS.forEach((id, organ) => {
      for (const [kind, n] of Object.entries(START[id]) as [ImmuneKind, number][]) for (let i = 0; i < n; i++) this.spawn(kind, organ);
    });
  }

  private spawn(kind: ImmuneKind, organ: number): void {
    const { nav, rng } = this.match;
    // Neutrophils travel in the blood; the others live in the tissue.
    const list = kind === "neutrophil" ? nav.vessels[organ] : nav.tissue[organ];
    let at = nav.random(list, rng);
    for (let i = 0; i < 20 && this.match.fighters.some((f) => f.inPlay && gap(f.body, at) < 50); i++) at = nav.random(list, rng);
    this.add(kind, at, at.where, organ, null);
  }
  private add(kind: ImmuneKind, p: V3, where: Where, organ: number, owner: Fighter | null): ImmuneCell {
    const rule = IMMUNE[kind];
    const c: ImmuneCell = {
      id: this.nextId++ & 0xffff, kind, rule, team: owner?.team ?? null, owner, organ, where, x: p.x, y: p.y, z: p.z, vx: 0, vy: 0, vz: 0, yaw: this.match.rng() * 6.28,
      health: rule.health, mood: "calm", target: null, trace: null, traceT: 0, path: [], thinkT: this.match.rng() * 0.5, windup: 0, cooldown: 0, squeezeT: 0, exit: null,
      left: Infinity, heldUntil: 0, angry: null, patient: null, stuckT: 0,
    };
    this.cells.push(c);
    return c;
  }
  addTwin(f: Fighter, p: V3): void {
    const c = this.add("twin", p, f.where, this.match.organOf(p), f);
    c.left = TRAIT.divide.seconds;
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
  /** Noise from a fight or a burst cell calls help to that organ. */
  hear(organ: number, amount: number): void {
    if (organ >= 0) this.noise[organ] += amount;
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
      if (c.organ < 0 && c.team === null) {
        // Taken back by the body somewhere in the great vessels: the stream carries it off.
        this.cells.splice(this.cells.indexOf(c), 1);
        continue;
      }
      if (c.organ >= 0 && organStatus(match.fever, c.organ, match.tickNo - 12 * TICK_HZ) === "closed") {
        this.cells.splice(this.cells.indexOf(c), 1);
        continue;
      }
      this.step(c);
    }
  }

  private reinforce(): void {
    const { match } = this;
    if (match.tickNo % 30 !== 0 || match.quiet) return;
    const closed = match.closed;
    ORGANS.forEach((_, organ) => {
      this.noise[organ] = Math.max(0, this.noise[organ] - 1.5);
      if (this.noise[organ] < CALL || organStatus(match.fever, organ, match.tickNo) === "closed") return;
      if (this.cells.filter((c) => c.organ === organ && c.team === null).length >= CROWD) return;
      this.noise[organ] -= CALL;
      this.spawn(closed > 0 && match.rng() < 0.4 ? "tcell" : "neutrophil", organ);
    });
    // With the first organ that closes, the body has learned what it is looking for.
    if (closed > this.sentKillers) {
      this.sentKillers = closed;
      ORGANS.forEach((_, organ) => {
        if (organStatus(match.fever, organ, match.tickNo) !== "closed") this.spawn("tcell", organ);
      });
    }
  }

  // ---------- One cell ----------

  private step(c: ImmuneCell): void {
    const { match } = this;
    c.cooldown = Math.max(0, c.cooldown - DT);
    c.thinkT -= DT;
    // The body's cells keep to their organ. A germ's own go wherever it goes, even into the great vessels.
    if (c.owner) c.organ = match.organOf(c);
    if (c.squeezeT > 0 && c.exit) {
      const k = Math.min(1, DT / c.squeezeT);
      c.x += (c.exit.x - c.x) * k;
      c.y += (c.exit.y - c.y) * k;
      c.z += (c.exit.z - c.z) * k;
      c.squeezeT -= DT;
      if (c.squeezeT < SQUEEZE_SECONDS / 2) c.where = c.exit.where;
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
      if (c.where === cell) c.where = TISSUE;
      if (c.exit?.where === cell) c.exit.where = TISSUE;
    }
  }

  /** Whether a germ gives itself away to this cell. */
  private notices(c: ImmuneCell, f: Fighter): boolean {
    const { match } = this;
    // Germs in tissue cells are out of sight, except for a twin in the same one.
    if (f.life !== "alive" || f.cloaked || (f.where >= 0 && f.where !== c.where) || match.tickNo < f.safeUntil) return false;
    // Only at whoever has hurt it. Before, one that anybody had ever hit went on hunting the next germ it saw, long after the screen had said that it was over.
    const angry = c.angry !== null && c.angry.at === f.id && match.tickNo < c.angry.until;
    if (c.team === null && !angry && (match.quiet || match.tickNo < f.lostUntil)) return false;
    const d = gap(c, f.body) - c.rule.r;
    if (c.team === null) {
      if (f.hunted > 0 && match.organOf(f.body) === c.organ) return true;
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
      if ("germ" in best) this.route(c, match.spotOf(best), match.placeOf(best));
      return;
    }
    c.target = null;
    c.traceT -= 0.3;
    if (c.trace && c.traceT > 0) {
      c.mood = "searching";
      if (c.path.length === 0) this.route(c, c.trace, c.where);
      return;
    }
    c.trace = null;
    c.mood = "calm";
    if (c.owner?.inPlay) {
      // Turned cells and twins stay with whoever they fight for.
      if (gap(c, c.owner.body) > 9 + c.rule.r) this.route(c, c.owner.body, c.owner.where);
      else c.path = [];
    } else if (c.path.length === 0 && c.organ >= 0) {
      const list = c.where === TUBE ? match.nav.vessels[c.organ] : match.nav.tissue[c.organ];
      // White cells drift towards trouble long before they find it: of a few places to go, take the one nearest to a germ that is hunted.
      const near = Array.from({ length: 14 }, () => match.nav.random(list, match.rng)).filter((s) => gap(s, c) < 80);
      const trouble = (s: V3) => Math.min(...match.fighters.map((f) => (f.life === "alive" && !f.cloaked && f.hunted > 0 ? gap(f.body, s) : 1e9)));
      const goal = near.sort((a, b) => trouble(a) - trouble(b))[0];
      if (goal) this.route(c, goal, goal.where);
    }
  }

  /** Killer T cells look for tissue cells that are being infected. True when it has one. */
  private findPatient(c: ImmuneCell): boolean {
    const { match } = this;
    if (c.patient !== null && !match.sick.has(c.patient)) c.patient = null;
    if (c.patient === null) {
      let bestD = c.rule.sense + 26;
      for (const [cell, s] of match.sick) {
        const data = match.world.data.cells[cell];
        if (data.organ !== c.organ || s.progress < 0.12) continue;
        const d = gap(c, { x: data.p[0], y: data.p[1], z: data.p[2] });
        if (d < bestD) {
          bestD = d;
          c.patient = cell;
        }
      }
    }
    if (c.patient === null) return false;
    const [x, y, z] = match.world.data.cells[c.patient].p;
    const d = match.world.cellDistance(c.patient, c.x, c.y, c.z);
    c.mood = "hunting";
    if (d < c.rule.r + 2.5 && c.where === TISSUE) {
      c.windup = EXECUTE.seconds;
      c.mood = "striking";
      c.path = [];
    } else this.route(c, { x, y, z }, TISSUE);
    return true;
  }

  private route(c: ImmuneCell, goal: V3, where: Where): void {
    const { nav } = this.match;
    if (c.where >= 0 && where !== c.where) {
      // A twin born in a tissue cell squeezes out after its owner.
      const spot = nav.spots[nav.nearest(c, TISSUE)];
      c.exit = { x: spot.x, y: spot.y, z: spot.z, where: TISSUE };
      c.squeezeT = SQUEEZE_SECONDS;
      return;
    }
    if (where === c.where && gap(c, goal) < 60 && this.match.space.reach(c.where, c, goal, c.rule.core * 0.8) > 0.97) {
      c.path = [];
      c.trace = { x: goal.x, y: goal.y, z: goal.z };
      return;
    }
    // Following a path that still leads there is steadier than a new one every time.
    if (c.path.length > 0 && gap(nav.spots[c.path[c.path.length - 1]], goal) < 16) return;
    const from = nav.nearest(c, c.where);
    const to = nav.nearest(goal, where >= 0 ? TISSUE : where);
    // Some pockets can only be reached through cells, where it cannot go.
    const cut = from < 0 || to < 0 || nav.zone[from] !== nav.zone[to];
    const path = cut ? null : nav.path(from, to, (id) => ((nav.spots[id].where >= 0 && !this.match.space.burst[nav.spots[id].where]) || (c.team === null && nav.spots[id].organ !== c.organ) ? Infinity : 0));
    c.path = path ?? [];
    // No use asking again at once.
    if (!path) c.thinkT = 1.5;
  }

  private move(c: ImmuneCell): void {
    const { match } = this;
    const spots = match.nav.spots;
    let goal: V3 | null = null;
    while (c.path.length > 0) {
      const next = spots[c.path[0]];
      const place = next.where >= 0 ? TISSUE : next.where;
      if (place === c.where && gap(c, next) < 3.5 + c.rule.core) {
        c.path.shift();
        continue;
      }
      if (place !== c.where) {
        c.exit = { x: next.x, y: next.y, z: next.z, where: place };
        c.squeezeT = SQUEEZE_SECONDS;
        c.path.shift();
        return;
      }
      goal = next;
      break;
    }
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
      } else if (d < close && c.cooldown <= 0) {
        c.windup = c.rule.windup;
        c.mood = "striking";
        return;
      }
      if (c.path.length === 0) goal = p;
    } else if (!goal && c.mood === "searching" && c.trace) goal = c.trace;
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

  private glide(c: ImmuneCell, goal: V3, speed: number): void {
    const { space, world } = this.match;
    const d = gap(c, goal) || 1;
    const x0 = c.x;
    const y0 = c.y;
    const z0 = c.z;
    c.x += ((goal.x - c.x) / d) * speed * DT;
    c.y += ((goal.y - c.y) / d) * speed * DT;
    c.z += ((goal.z - c.z) / d) * speed * DT;
    if (c.where === TUBE) {
      // White cells roll along the wall; the stream only nudges them.
      const f = world.flow(c.x, c.y, c.z, flow);
      const k = Math.min(1, 9 / (len3(f.x, f.y, f.z) || 1)) * 0.5;
      c.x += f.x * k * DT;
      c.y += f.y * k * DT;
      c.z += f.z * k * DT;
    }
    space.settle(c.where, c, c.rule.core, 3);
    c.vx = (c.x - x0) / DT;
    c.vy = (c.y - y0) / DT;
    c.vz = (c.z - z0) / DT;
    if (len3(c.vx, 0, c.vz) > 0.5) c.yaw = yawOf(c.vx, c.vz);
    if (len3(c.vx, c.vy, c.vz) < speed * 0.25) {
      c.stuckT += DT;
      if (c.stuckT > 1.2) {
        c.stuckT = 0;
        c.path = [];
        c.trace = null;
        const spot = this.match.nav.nearest(c, c.where);
        if (spot >= 0) c.path = [spot];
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

  snaps(): (ImmuneSnap & { organ: number })[] {
    return this.cells.map((c) => ({
      id: c.id, kind: c.kind, team: c.team, x: c.x, y: c.y, z: c.z, where: c.where, yaw: c.yaw, health: c.health / c.rule.health, mood: c.mood,
      // One that puts a tissue cell down is after whoever is in it.
      target: c.patient !== null && c.windup > 0 ? (this.match.sick.get(c.patient)?.by.id ?? 255) : c.target && "germ" in c.target ? c.target.id : 255, organ: c.organ,
    }));
  }
}
const flow: V3 = { x: 0, y: 0, z: 0 };
const at = (f: Fighter): V3 => ({ x: f.body.x, y: f.body.y, z: f.body.z });
