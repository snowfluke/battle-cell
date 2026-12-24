import { penetration, pushOut } from "../shared/arena.ts";
import { LYMPH_NODES } from "../shared/human.ts";
import { angleDelta, clamp, hypot, yawTo } from "../shared/math.ts";
import type { CellSnap } from "../shared/protocol.ts";
import { ALERT_SENSE, CELLS, DT, HEAT_MAX, TICK_HZ, TRAIT, type CellKind } from "../shared/rules.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";
import type { Point } from "./nav.ts";

export interface Cell {
  id: number;
  kind: CellKind;
  /** The team it fights for. Null is the body. */
  team: number | null;
  /** Which germ made or turned it, for kill credit. */
  owner: Fighter | null;
  x: number;
  y: number;
  z: number;
  kx: number;
  kz: number;
  yaw: number;
  health: number;
  cooldown: number;
  target: Fighter | Cell | null;
  goal: Point | null;
  path: Point[];
  repathAt: number;
  /** Turned cells and twins do not last. */
  dieAt: number | null;
  slowedUntil: number;
  rootedUntil: number;
}
const THINK_EVERY = 9;
/** Bodies wanted at each fever phase: the worse the illness, the stronger the answer. */
const WANTED: Record<"neutrophil" | "macrophage" | "tcell", readonly number[]> = {
  neutrophil: [9, 11, 11, 8, 5],
  macrophage: [4, 5, 5, 3, 2],
  tcell: [0, 1, 2, 3, 3],
};
const RESPAWN_SECONDS = 4;

const isFighter = (t: Fighter | Cell): t is Fighter => "germ" in t;
const spotOf = (t: Fighter | Cell): { x: number; y: number; z: number } => (isFighter(t) ? t.body : t);

/** The body's defence: white blood cells that patrol, notice, hunt and call for more. */
export class Immune {
  readonly cells: Cell[] = [];
  private nextId = 0;
  private respawnAt = 0;

  constructor(private readonly match: Match) {
    for (const n of LYMPH_NODES) {
      for (const side of [-1, 1]) {
        const p = match.nav.randomIn(match.rng, n.x + side * 4, n.z + side * 2.2, 2.6);
        if (p) this.spawn("bcell", p.x, p.z);
      }
    }
    for (const kind of ["neutrophil", "macrophage"] as const) {
      for (let i = 0; i < WANTED[kind][0]; i++) {
        const p = match.nav.cells[Math.floor(match.rng() * match.nav.cells.length)];
        this.spawn(kind, p.x, p.z);
      }
    }
  }

  spawn(kind: CellKind, x: number, z: number, team: number | null = null, owner: Fighter | null = null): Cell {
    const { match } = this;
    this.nextId = (this.nextId + 1) & 0xffff;
    const c: Cell = {
      id: this.nextId, kind, team, owner, x, y: match.arena.floorAt(x, z, 1e3, 0), z, kx: 0, kz: 0, yaw: match.rng() * 6.28, health: CELLS[kind].health,
      cooldown: 0.5, target: null, goal: null, path: [], repathAt: 0, dieAt: null, slowedUntil: 0, rootedUntil: 0,
    };
    this.cells.push(c);
    return c;
  }

  /** Whether a team may attack this cell. */
  hostileTo(c: Cell, team: number): boolean {
    return c.team !== team;
  }

  update(): void {
    const { match } = this;
    this.reinforce();
    for (const c of this.cells) {
      if (c.dieAt !== null && match.tickNo >= c.dieAt) c.health = 0;
      if (c.health <= 0) continue;
      if ((match.tickNo + c.id) % THINK_EVERY === 0) this.think(c);
      this.act(c);
    }
    for (let i = this.cells.length - 1; i >= 0; i--) if (this.cells[i].health <= 0) this.cells.splice(i, 1);
  }

  /** New cells arrive where the tissue is inflamed, or out of the bone marrow when nothing is wrong. */
  private reinforce(): void {
    const { match } = this;
    if (match.tickNo < match.rideTicks || match.tickNo < this.respawnAt) return;
    this.respawnAt = match.tickNo + RESPAWN_SECONDS * TICK_HZ;
    const phase = match.fever.state.phase;
    for (const kind of ["tcell", "macrophage", "neutrophil"] as const) {
      const have = this.cells.filter((c) => c.kind === kind && c.team === null).length;
      if (have >= WANTED[kind][phase]) continue;
      const hot = match.fever.hottest();
      const from = hot.heat > HEAT_MAX * 0.35 ? hot : { x: (match.rng() < 0.5 ? -1 : 1) * 36, z: 76 };
      const p = match.nav.randomIn(match.rng, from.x, from.z, 20);
      if (!p || match.fighters.some((f) => f.life === "alive" && hypot(f.body.x - p.x, f.body.z - p.z) < 9)) continue;
      this.spawn(kind, p.x, p.z);
      return;
    }
  }

  // ---------- Noticing ----------

  private sees(c: Cell, x: number, y: number, z: number): boolean {
    return this.match.arena.lineClear(c.x, c.y + 1.3, c.z, x, y + 1.1, z);
  }

  private think(c: Cell): void {
    const { match } = this;
    const rule = CELLS[c.kind];
    let best: Fighter | Cell | null = null;
    let bestD = Infinity;
    for (const f of match.fighters) {
      if (f.life !== "alive" || f.cloaked || f.team === c.team) continue;
      const d = hypot(f.body.x - c.x, f.body.z - c.z);
      const tagged = f.taggedUntil > match.tickNo;
      const notice = c.team !== null ? rule.sense + 14 : rule.sense * (f.traits.alert < 1 ? 0.6 : 1) + (f.alert / 100) * ALERT_SENSE + (tagged ? 22 : 0);
      if (d > notice || d >= bestD) continue;
      if (d > 5 && !tagged && !this.sees(c, f.body.x, f.body.y, f.body.z)) continue;
      best = f;
      bestD = d;
    }
    for (const o of this.cells) {
      if (o === c || o.team === c.team || o.health <= 0) continue;
      const d = hypot(o.x - c.x, o.z - c.z);
      if (d < 13 && d < bestD * 0.8) {
        best = o;
        bestD = d;
      }
    }
    c.target = best;
    if (best || rule.speed === 0) return;
    // Nothing in sight. A twin or a turned cell stays with its germ; the rest patrol toward trouble.
    if (c.owner && c.owner.life === "alive") {
      c.goal = hypot(c.owner.body.x - c.x, c.owner.body.z - c.z) > 5 ? { x: c.owner.body.x, z: c.owner.body.z } : null;
      return;
    }
    if (c.goal && hypot(c.goal.x - c.x, c.goal.z - c.z) > 3) return;
    const hot = match.fever.hottest();
    const drawn = hot.heat > 30 && match.rng() < 0.5;
    c.goal = drawn ? match.nav.randomIn(match.rng, hot.x, hot.z, 12) : match.nav.randomIn(match.rng, c.x, c.z, 34);
  }

  // ---------- Moving and biting ----------

  private act(c: Cell): void {
    const { match } = this;
    const rule = CELLS[c.kind];
    c.cooldown = Math.max(0, c.cooldown - DT);
    const t = c.target;
    const alive = t && (isFighter(t) ? t.life === "alive" && !t.cloaked : t.health > 0);
    if (t && !alive) c.target = null;
    if (t && alive) {
      const p = spotOf(t);
      const d = hypot(p.x - c.x, p.z - c.z);
      const gap = d - (isFighter(t) ? 0.6 : CELLS[t.kind].r);
      c.yaw += angleDelta(c.yaw, yawTo(p.x - c.x, p.z - c.z)) * 0.25;
      if (c.kind === "bcell") {
        if (d < rule.reach && c.cooldown === 0 && isFighter(t)) {
          c.cooldown = rule.cooldown;
          match.shots.tag(c, t);
        }
        return;
      }
      if (gap < rule.reach && Math.abs(p.y - c.y) < rule.h + 0.8) {
        if (c.cooldown === 0) this.bite(c, t, p);
      } else this.walk(c, p, rule.speed);
      return;
    }
    if (c.goal && rule.speed > 0) this.walk(c, c.goal, rule.speed * (c.team === null ? 0.5 : 0.95));
    this.drift(c, 0, 0);
  }

  private bite(c: Cell, t: Fighter | Cell, p: { x: number; z: number }): void {
    const { match } = this;
    const rule = CELLS[c.kind];
    c.cooldown = rule.cooldown;
    const d = hypot(p.x - c.x, p.z - c.z) || 1;
    const kx = ((p.x - c.x) / d) * 5;
    const kz = ((p.z - c.z) / d) * 5;
    if (!isFighter(t)) {
      this.hurt(t, rule.dmg * 1.4, c.owner, kx, kz);
      return;
    }
    // A macrophage swallows: the victim is held for a moment and pulled in, not pushed.
    if (c.kind === "macrophage") {
      match.hurt(t, rule.dmg, c.owner, c.kind, -kx * 1.3, -kz * 1.3, 0);
      if (t.life === "alive" && !(t.germ === "amoeba" && t.traitT > 0)) t.rootedUntil = Math.max(t.rootedUntil, match.tickNo + 14);
    } else match.hurt(t, rule.dmg, c.owner, c.kind, kx, kz, 0);
  }

  private walk(c: Cell, to: Point, speed: number): void {
    const { match } = this;
    const d = hypot(to.x - c.x, to.z - c.z);
    const straight = d < 7 && match.arena.lineClear(c.x, c.y + 0.9, c.z, to.x, match.arena.groundAt(to.x, to.z) + 0.9, to.z);
    let next: Point = to;
    if (!straight) {
      if (match.tickNo >= c.repathAt) {
        c.path = match.nav.path(c, to);
        c.repathAt = match.tickNo + 28 + Math.floor(match.rng() * 22);
      }
      while (c.path.length > 0 && hypot(c.path[0].x - c.x, c.path[0].z - c.z) < 1.8) c.path.shift();
      next = c.path[0] ?? to;
    }
    const dx = next.x - c.x;
    const dz = next.z - c.z;
    const l = hypot(dx, dz) || 1;
    if (!c.target) c.yaw += angleDelta(c.yaw, yawTo(dx, dz)) * 0.15;
    const slow = (c.slowedUntil > match.tickNo ? 0.5 : 1) * (c.rootedUntil > match.tickNo ? 0 : 1);
    this.drift(c, (dx / l) * speed * slow, (dz / l) * speed * slow);
  }

  private drift(c: Cell, vx: number, vz: number): void {
    const { match } = this;
    const { arena } = match;
    const rule = CELLS[c.kind];
    const p = { x: c.x + (vx + c.kx) * DT, z: c.z + (vz + c.kz) * DT };
    c.kx *= 0.84;
    c.kz *= 0.84;
    for (const o of this.cells) {
      if (o === c) continue;
      const d = hypot(p.x - o.x, p.z - o.z);
      const want = (rule.r + CELLS[o.kind].r) * 0.9;
      if (d > 0.01 && d < want) {
        p.x += ((p.x - o.x) / d) * (want - d) * 0.3;
        p.z += ((p.z - o.z) / d) * (want - d) * 0.3;
      }
    }
    // Big cells squeeze past scenery: they are soft.
    const r = Math.min(rule.r, 0.9);
    arena.eachNear(p.x, p.z, r + 0.2, (k) => {
      if (c.y < k.y1 - 0.6 && c.y + 1 > k.y0 && penetration(k, p.x, p.z, r) > 0) pushOut(k, p, r);
    });
    if (!arena.spec.inside(p.x, p.z)) return;
    c.x = p.x;
    c.z = p.z;
    // White cells ride high in the blood, so a germ on the bank can see them coming.
    const floor = Math.max(arena.floorAt(c.x, c.z, c.y, 0.8), arena.spec.fluidY - 0.6);
    c.y += clamp(floor - c.y, -14 * DT, 14 * DT);
  }

  // ---------- Damage and turning ----------

  hurt(c: Cell, amount: number, by: Fighter | null, kx: number, kz: number): void {
    if (c.health <= 0) return;
    const { match } = this;
    c.health -= amount;
    const heavy = c.kind === "macrophage" || c.kind === "bcell" ? 0.2 : 0.8;
    c.kx += kx * heavy;
    c.kz += kz * heavy;
    match.emit({ e: "cellhit", by: by?.id ?? 255, id: c.id, dmg: Math.max(1, Math.round(amount)), x: c.x, y: c.y + CELLS[c.kind].h * 0.6, z: c.z });
    if (by && by.life === "alive" && by.team !== c.team && !c.target) c.target = by;
    if (c.health > 0) return;
    if (by) by.cellsKilled++;
    match.emit({ e: "cellkill", by: by?.id ?? null, kind: c.kind, x: c.x, y: c.y, z: c.z });
    if (c.kind === "twin" || c.team !== null) return;
    // A dying neutrophil throws its own DNA out as a sticky net.
    if (c.kind === "neutrophil") match.shots.net(c.x, c.z, 3);
    match.dropFromCell(c.kind, c.x, c.y, c.z);
  }

  /** Nearest immune cell a prion could turn. */
  turnable(f: Fighter): Cell | null {
    let best: Cell | null = null;
    let bestD: number = TRAIT.misfold.reach;
    for (const c of this.cells) {
      if (c.team !== null || c.health <= 0) continue;
      const d = hypot(c.x - f.body.x, c.z - f.body.z);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }
  turn(c: Cell, f: Fighter): void {
    c.team = f.team;
    c.owner = f;
    c.target = null;
    c.goal = null;
    c.health = CELLS[c.kind].health;
    c.dieAt = this.match.tickNo + TRAIT.misfold.seconds * TICK_HZ;
  }

  view(): CellSnap[] {
    return this.cells.map((c) => ({ id: c.id, kind: c.kind, team: c.team, x: c.x, y: c.y, z: c.z, yaw: c.yaw, health: c.health / CELLS[c.kind].health, hunting: c.target !== null }));
  }
}
