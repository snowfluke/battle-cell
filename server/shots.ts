import { gap, len3, type V3 } from "../shared/math.ts";
import type { ShotKind, ShotSnap } from "../shared/protocol.ts";
import { DT } from "../shared/rules.ts";
import { OPEN, type Where } from "../shared/land.ts";
import { WEAPONS } from "../shared/items.ts";
import type { Fighter } from "./fighter.ts";
import type { ImmuneCell } from "./immune.ts";
import type { Match } from "./match.ts";

export type Prey = Fighter | ImmuneCell;
export interface Shot extends V3 {
  id: number;
  kind: ShotKind;
  owner: Fighter;
  where: Where;
  vx: number;
  vy: number;
  vz: number;
  dmg: number;
  life: number;
  /** Follows this one, turning at most so many radians a second. */
  target: Prey | null;
  homing: number;
  /** For things that cut through: who has been hit on this leg. */
  hit: Set<Prey>;
  back: boolean;
  /** Units by which the ground has lifted it so far. */
  lifted: number;
}
/** A cloud of acid that hangs where it burst. */
interface Cloud extends V3 {
  owner: Fighter;
  where: Where;
  r: number;
  dps: number;
  left: number;
}
/** Units over the ground at which shots fly at least, and by how much bumps may lift one: what is higher also hides whoever is behind it. */
const SKIM = 0.7;
const BUMPS = 3.2;
const SIZE: Record<ShotKind, number> = { virion: 0.5, toxin: 0.5, sickle: 1.4, acid: 0.9, phage: 0.5, clot: 0.8 };

export class Shots {
  readonly list: Shot[] = [];
  readonly clouds: Cloud[] = [];
  private nextId = 1;
  constructor(private readonly match: Match) {}

  add(kind: ShotKind, owner: Fighter, dir: V3, speed: number, dmg: number, range: number, target: Prey | null, homing: number, from: V3 & { where: Where } = owner.body): void {
    const b = from;
    const l = len3(dir.x, dir.y, dir.z) || 1;
    this.list.push({
      id: this.nextId++ & 0xffff, kind, owner, where: b.where, x: b.x + (dir.x / l) * 1.2, y: b.y + 0.5 + (dir.y / l) * 1.2, z: b.z + (dir.z / l) * 1.2,
      vx: (dir.x / l) * speed, vy: (dir.y / l) * speed, vz: (dir.z / l) * speed, dmg, life: range / speed, target, homing, hit: new Set(), back: false, lifted: 0,
    });
  }

  update(): void {
    for (let i = this.list.length - 1; i >= 0; i--) if (!this.fly(this.list[i])) this.list.splice(i, 1);
    for (let i = this.clouds.length - 1; i >= 0; i--) {
      const c = this.clouds[i];
      c.left -= DT;
      // Five times a second is enough for the numbers to read as burning.
      if (this.match.tickNo % 6 === 0) for (const t of this.match.foesNear(c.owner, c, c.r, c.where)) this.match.strike(t, c.dps * DT * 6, c.owner, "acid", null, 0);
      if (c.left <= 0) this.clouds.splice(i, 1);
    }
  }

  /** False when it is over. */
  private fly(s: Shot): boolean {
    const { match } = this;
    s.life -= DT;
    const speed = len3(s.vx, s.vy, s.vz);
    if (s.kind === "sickle" && !s.back && s.life <= 0) {
      s.back = true;
      s.life = 2.5;
      s.hit.clear();
    }
    if (s.life <= 0) return this.end(s);
    const goal: V3 | null = s.back ? s.owner.body : s.target && match.canBeHit(s.target) && match.placeOf(s.target) === s.where ? match.spotOf(s.target) : null;
    if (s.back && (s.owner.life !== "alive" || gap(s, s.owner.body) < 2.5 || s.owner.where !== s.where)) return false;
    if (goal) {
      const dx = goal.x - s.x;
      const dy = goal.y - s.y;
      const dz = goal.z - s.z;
      const d = len3(dx, dy, dz) || 1;
      const turn = Math.min(1, (s.back ? 12 : s.homing) * DT);
      s.vx += ((dx / d) * speed - s.vx) * turn;
      s.vy += ((dy / d) * speed - s.vy) * turn;
      s.vz += ((dz / d) * speed - s.vz) * turn;
      const k = speed / (len3(s.vx, s.vy, s.vz) || 1);
      s.vx *= k;
      s.vy *= k;
      s.vz *= k;
    }
    // One that is after a germ gets past the white cells: they are everywhere, and each of them was a shield for whoever stood behind it.
    const past = s.kind !== "sickle" && s.target !== null && "germ" in s.target;
    const steps = Math.max(1, Math.ceil((speed * DT) / 1.2));
    for (let i = 0; i < steps; i++) {
      s.x += (s.vx * DT) / steps;
      s.y += (s.vy * DT) / steps;
      s.z += (s.vz * DT) / steps;
      // They skim over the bumps of the ground, and only a slope stops them.
      const under = s.where === OPEN ? match.space.land.floor(s.x, s.z) + SKIM - s.y : 0;
      if (under > 0) {
        s.lifted += under;
        if (s.lifted > BUMPS && !s.back) return s.kind === "sickle" ? this.home(s) : this.end(s);
        s.y += under;
        if (s.vy < 0) s.vy *= 0.5;
      }
      const size = SIZE[s.kind];
      for (const t of match.foesNear(s.owner, s, size, s.where)) {
        if (s.hit.has(t) || (past && !("germ" in t) && t.kind !== "twin")) continue;
        s.hit.add(t);
        if (s.kind === "acid" || s.kind === "clot") return this.end(s);
        const cause = s.kind === "sickle" ? "sickle" : s.kind === "phage" ? "phages" : "attack";
        match.strike(t, s.dmg, s.owner, cause, { x: s.vx / speed, y: s.vy / speed, z: s.vz / speed }, s.kind === "sickle" ? 7 : 2);
        if (s.kind !== "sickle") return false;
      }
      if (!s.back && match.space.clearance(s.where, s.x, s.y, s.z) < 0.15) {
        if (s.kind !== "sickle") return this.end(s);
        return this.home(s);
      }
    }
    return true;
  }

  /** A sickle cell bounces home instead of sticking in a wall. */
  private home(s: Shot): true {
    s.back = true;
    s.life = 2.5;
    s.hit.clear();
    return true;
  }
  /** What is left of a shot when it stops: a burst, or nothing. */
  private end(s: Shot): false {
    const { match } = this;
    if (s.kind === "acid") {
      const def = WEAPONS.acid;
      if (def.kind !== "blob") throw new Error("Acid is a blob");
      match.emit({ e: "boom", kind: "acid", by: s.owner.id, x: s.x, y: s.y, z: s.z, r: def.radius });
      for (const t of match.foesNear(s.owner, s, def.radius, s.where)) match.strike(t, s.dmg, s.owner, "acid", match.away(s, t), 9);
      this.clouds.push({ owner: s.owner, where: s.where, x: s.x, y: s.y, z: s.z, r: def.radius * 0.9, dps: def.cloud.dps * s.owner.power, left: def.cloud.seconds });
    } else if (s.kind === "clot") {
      const def = WEAPONS.clot;
      if (def.kind !== "net") throw new Error("Clot is a net");
      match.emit({ e: "boom", kind: "clot", by: s.owner.id, x: s.x, y: s.y, z: s.z, r: def.radius });
      for (const t of match.foesNear(s.owner, s, def.radius, s.where)) {
        match.strike(t, s.dmg, s.owner, "clot", null, 0);
        match.hold(t, def.hold);
      }
    }
    return false;
  }

  snaps(): ShotSnap[] {
    return this.list.map((s) => ({ id: s.id, kind: s.kind, owner: s.owner.id, x: s.x, y: s.y, z: s.z, where: s.where }));
  }
}
