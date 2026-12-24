import { BODY_H, BODY_R } from "../shared/body.ts";
import { pushOut } from "../shared/arena.ts";
import { ACID_SPLASH, THROWABLES, type ThrowableId, type ThrownDef } from "../shared/items.ts";
import { hypot } from "../shared/math.ts";
import type { ShotKind, ShotSnap } from "../shared/protocol.ts";
import { CELLS, DT, TICK_HZ } from "../shared/rules.ts";
import type { Fighter } from "./fighter.ts";
import type { Cell } from "./immune.ts";
import { aimDir, type Match } from "./match.ts";

type Flight = "disc" | "boomerang" | "glob" | "swarm" | "bomb" | "tag";
interface Shot {
  id: number;
  kind: ShotKind;
  flight: Flight;
  /** Null when an immune cell fired it. */
  owner: Fighter | null;
  /** The team it cannot hurt. */
  team: number | null;
  prey: Fighter | null;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  radius: number;
  dmg: number;
  knock: number;
  lift: number;
  age: number;
  life: number;
  returning: boolean;
  /** Fighters by id, cells by -1 - id. */
  hit: Set<number>;
}
interface Puddle {
  x: number;
  z: number;
  y: number;
  r: number;
  team: number | null;
  until: number;
}
const TURN_AFTER = 0.62;
const PUDDLE_SECONDS = 4;
const TAG_SECONDS = 7;

/** Everything in flight, and the acid and nets it leaves behind. */
export class Shots {
  private list: Shot[] = [];
  private puddles: Puddle[] = [];
  private nextId = 0;

  constructor(private readonly match: Match) {}

  private spawn(f: Fighter, kind: ShotKind, flight: Flight, s: { yaw: number; pitch: number; speed: number; gravity: number; radius: number; life: number; dmg: number; knock: number; lift: number }): void {
    const d = aimDir(s.yaw, s.pitch);
    const { x, y, z } = f.body;
    this.nextId = (this.nextId + 1) & 0xffff;
    this.list.push({
      id: this.nextId, kind, flight, owner: f, team: f.team, prey: null, x: x + d.x * 0.7, y: y + 1.15 + d.y * 0.5, z: z + d.z * 0.7,
      vx: d.x * s.speed, vy: d.y * s.speed, vz: d.z * s.speed, gravity: s.gravity, radius: s.radius,
      dmg: s.dmg, knock: s.knock, lift: s.lift, age: 0, life: s.life, returning: false, hit: new Set(),
    });
  }

  fire(f: Fighter, def: ThrownDef, mult: number): void {
    const base = { yaw: f.yaw, pitch: f.pitch, speed: def.speed, gravity: def.gravity, radius: def.radius, life: def.life, dmg: def.dmg * mult, knock: def.knock, lift: def.lift };
    switch (def.kind) {
      case "disc":
        this.spawn(f, "platelets", "disc", base);
        break;
      case "boomerang":
        f.boomerangOut = true;
        this.spawn(f, "antibody", "boomerang", base);
        break;
      case "glob":
        this.spawn(f, "acid", "glob", { ...base, pitch: f.pitch + 0.16 });
        break;
      case "swarm":
        for (const spread of [-0.45, 0, 0.45]) this.spawn(f, "phages", "swarm", { ...base, yaw: f.yaw + spread, pitch: 0 });
        break;
    }
  }
  throwItem(f: Fighter, kind: ThrowableId): void {
    this.spawn(f, kind, "bomb", { yaw: f.yaw, pitch: f.pitch + 0.2, speed: 26, gravity: 24, radius: 0.4, life: 5, dmg: 0, knock: 0, lift: 0 });
  }

  /** A B cell's antibody: slow, but it follows its target and marks it for every other immune cell. */
  tag(from: Cell, prey: Fighter): void {
    const dx = prey.body.x - from.x;
    const dz = prey.body.z - from.z;
    const l = hypot(dx, dz) || 1;
    this.nextId = (this.nextId + 1) & 0xffff;
    this.list.push({
      id: this.nextId, kind: "tag", flight: "tag", owner: from.owner, team: from.team, prey, x: from.x, y: from.y + 2, z: from.z,
      vx: (dx / l) * 15, vy: 0, vz: (dz / l) * 15, gravity: 0, radius: 0.55, dmg: CELLS.bcell.dmg, knock: 0, lift: 0, age: 0, life: 2.6, returning: false, hit: new Set(),
    });
  }
  /** Sticky ground that slows every germ. */
  net(x: number, z: number, r: number): void {
    this.puddles.push({ x, z, y: this.match.arena.groundAt(x, z), r, team: null, until: this.match.tickNo + PUDDLE_SECONDS * TICK_HZ });
  }

  update(): void {
    for (const s of this.list) this.step(s);
    this.list = this.list.filter((s) => s.life > 0);
    const { tickNo, fighters } = this.match;
    this.puddles = this.puddles.filter((p) => p.until > tickNo);
    for (const p of this.puddles) {
      for (const f of fighters) {
        if (f.life === "alive" && f.team !== p.team && f.body.grounded && hypot(f.body.x - p.x, f.body.z - p.z) < p.r) f.slowedUntil = tickNo + 6;
      }
      if (p.team === null) continue;
      for (const c of this.match.immune.cells) if (c.team !== p.team && hypot(c.x - p.x, c.z - p.z) < p.r) c.slowedUntil = tickNo + 6;
    }
  }

  private end(s: Shot): void {
    s.life = 0;
    if (s.flight === "boomerang" && s.owner) s.owner.boomerangOut = false;
  }

  private step(s: Shot): void {
    s.age += DT;
    if (s.age > s.life) {
      if (s.flight === "glob" || s.flight === "bomb") this.burst(s);
      this.end(s);
      return;
    }
    if (s.flight === "swarm") {
      this.crawl(s);
      return;
    }
    if (s.flight === "boomerang") this.steerBoomerang(s);
    if (s.flight === "tag") this.steerTag(s);
    s.vy -= s.gravity * DT;
    const speed = Math.sqrt(s.vx ** 2 + s.vy ** 2 + s.vz ** 2);
    const steps = Math.max(1, Math.ceil((speed * DT) / 0.6));
    for (let i = 0; i < steps && s.life > 0; i++) {
      s.x += (s.vx * DT) / steps;
      s.y += (s.vy * DT) / steps;
      s.z += (s.vz * DT) / steps;
      const victim = this.touching(s);
      if (victim) {
        if (s.flight === "glob" || s.flight === "bomb") this.burst(s);
        else this.strike(s, victim);
        if (s.flight !== "boomerang") this.end(s);
        continue;
      }
      if (this.match.arena.solidAt(s.x, s.y, s.z, 0)) {
        if (s.flight === "boomerang") {
          if (!s.returning) this.turnBack(s);
        } else {
          if (s.flight === "glob" || s.flight === "bomb") this.burst(s);
          this.end(s);
        }
      }
    }
  }

  private turnBack(s: Shot): void {
    s.returning = true;
    s.hit.clear();
  }
  private steerBoomerang(s: Shot): void {
    if (!s.returning && s.age > TURN_AFTER) this.turnBack(s);
    if (!s.returning || !s.owner) return;
    const o = s.owner.body;
    const dx = o.x - s.x;
    const dy = o.y + 1 - s.y;
    const dz = o.z - s.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1.5 || s.owner.life !== "alive") {
      this.end(s);
      return;
    }
    const speed = 36;
    const turn = 0.22;
    s.vx += ((dx / d) * speed - s.vx) * turn;
    s.vy += ((dy / d) * speed - s.vy) * turn;
    s.vz += ((dz / d) * speed - s.vz) * turn;
  }

  private steerTag(s: Shot): void {
    const { prey } = s;
    if (!prey || prey.life !== "alive" || prey.cloaked) return;
    const dx = prey.body.x - s.x;
    const dy = prey.body.y + 0.9 - s.y;
    const dz = prey.body.z - s.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    s.vx += ((dx / d) * 15 - s.vx) * 0.1;
    s.vy += ((dy / d) * 15 - s.vy) * 0.1;
    s.vz += ((dz / d) * 15 - s.vz) * 0.1;
  }

  private touching(s: Shot): Fighter | Cell | null {
    for (const f of this.match.fighters) {
      if (f.team === s.team || (f.life !== "alive" && f.life !== "spore") || s.hit.has(f.id)) continue;
      const { x, y, z } = f.body;
      if (s.y < y - s.radius || s.y > y + BODY_H + s.radius) continue;
      if (hypot(x - s.x, z - s.z) < BODY_R + s.radius) return f;
    }
    for (const c of this.match.immune.cells) {
      if (c.team === s.team || c.health <= 0 || s.hit.has(-1 - c.id)) continue;
      const rule = CELLS[c.kind];
      if (s.y > c.y - s.radius && s.y < c.y + rule.h + s.radius && hypot(c.x - s.x, c.z - s.z) < rule.r + s.radius) return c;
    }
    return null;
  }

  private strike(s: Shot, t: Fighter | Cell): void {
    const { match } = this;
    const l = hypot(s.vx, s.vz) || 1;
    const kx = (s.vx / l) * s.knock;
    const kz = (s.vz / l) * s.knock;
    if (!("germ" in t)) {
      s.hit.add(-1 - t.id);
      match.immune.hurt(t, s.dmg, s.owner, kx, kz);
      return;
    }
    s.hit.add(t.id);
    if (s.kind === "histamine" || s.kind === "clot") return;
    if (s.kind === "tag") {
      match.hurt(t, s.dmg, s.owner, "bcell", 0, 0, 0);
      if (t.life === "alive") t.taggedUntil = match.tickNo + TAG_SECONDS * TICK_HZ;
      return;
    }
    match.hurt(t, s.dmg, s.owner, s.kind, kx, kz, s.lift);
    match.fever.add(t.body.x, t.body.z, 2);
    if (s.owner) match.notice(s.owner, 3);
  }

  private burst(s: Shot): void {
    const { match } = this;
    if (s.kind !== "histamine" && s.kind !== "clot" && s.kind !== "acid") return;
    const bomb = s.kind === "acid" ? null : THROWABLES[s.kind];
    const r = bomb ? bomb.radius : ACID_SPLASH;
    const y = Math.max(s.y, match.arena.groundAt(s.x, s.z));
    match.emit({ e: "boom", kind: s.kind, x: s.x, y, z: s.z, r });
    match.fever.add(s.x, s.z, bomb ? bomb.heat : 7);
    const hold = bomb && bomb.root > 0 ? match.tickNo + Math.round(bomb.root * TICK_HZ) : 0;
    const dmg = bomb ? bomb.dmg : s.dmg;
    for (const f of match.fighters) {
      if (f.team === s.team || (f.life !== "alive" && f.life !== "spore")) continue;
      const dx = f.body.x - s.x;
      const dz = f.body.z - s.z;
      const d = hypot(dx, dz);
      if (d > r + BODY_R || Math.abs(f.body.y + 0.8 - y) > r) continue;
      const l = d || 1;
      match.hurt(f, dmg * (1 - 0.5 * Math.min(1, d / r)), s.owner, s.kind, (dx / l) * s.knock, (dz / l) * s.knock, s.lift);
      if (f.life !== "alive") continue;
      if (hold > 0) f.rootedUntil = hold;
      // Histamine is the body's own alarm: whoever it lands on is suddenly very interesting.
      if (s.kind === "histamine") f.alert = 100;
    }
    for (const c of [...match.immune.cells]) {
      const d = hypot(c.x - s.x, c.z - s.z);
      if (c.team === s.team || d > r + CELLS[c.kind].r) continue;
      if (hold > 0) c.rootedUntil = hold;
      match.immune.hurt(c, dmg * (1 - 0.5 * Math.min(1, d / r)), s.owner, 0, 0);
    }
    if (s.kind === "acid") this.puddles.push({ x: s.x, z: s.z, y, r, team: s.team, until: match.tickNo + PUDDLE_SECONDS * TICK_HZ });
  }

  /** Phages scuttle along the ground at the nearest enemy, germ or cell. */
  private crawl(s: Shot): void {
    const { arena, fighters } = this.match;
    let target: { x: number; z: number } | null = null;
    let best = 24;
    for (const f of fighters) {
      if (f.team === s.team || f.life !== "alive" || f.cloaked) continue;
      const d = hypot(f.body.x - s.x, f.body.z - s.z);
      if (d < best) {
        best = d;
        target = f.body;
      }
    }
    for (const c of this.match.immune.cells) {
      const d = hypot(c.x - s.x, c.z - s.z);
      if (c.team !== s.team && d < best * 0.6) {
        best = d;
        target = c;
      }
    }
    const speed = hypot(s.vx, s.vz) || 1;
    if (target && s.age > 0.2) {
      const d = best || 1;
      s.vx += (((target.x - s.x) / d) * speed - s.vx) * 0.16;
      s.vz += (((target.z - s.z) / d) * speed - s.vz) * 0.16;
      const k = 13.5 / (hypot(s.vx, s.vz) || 1);
      s.vx *= k;
      s.vz *= k;
    }
    const p = { x: s.x + s.vx * DT, z: s.z + s.vz * DT };
    arena.eachNear(p.x, p.z, 0.5, (c) => {
      if (s.y < c.y1 - 0.5 && s.y > c.y0) pushOut(c, p, 0.4);
    });
    if (!arena.spec.inside(p.x, p.z)) {
      this.end(s);
      return;
    }
    s.x = p.x;
    s.z = p.z;
    const hop = Math.abs(Math.sin(s.age * 9 + s.id)) * 0.7;
    s.y = arena.floorAt(s.x, s.z, s.y, 1.2) + 0.25 + hop;
    const victim = this.touching(s);
    if (victim) {
      this.strike(s, victim);
      this.end(s);
    }
  }

  view(): ShotSnap[] {
    return this.list.map(({ id, kind, owner, x, y, z }) => ({ id, kind, owner: owner?.id ?? 255, x, y, z }));
  }
}
