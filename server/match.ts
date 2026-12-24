import type { Arena } from "../shared/arena.ts";
import { BODY_H, BODY_R, BTN, newBody, stepBody, type Input, type Limits } from "../shared/body.ts";
import { getBody } from "../shared/human.ts";
import {
  heldWeapon, isThrowable, isWeapon, LOOT_WEIGHTS, MAX_SUGAR, SHOCK, THROWABLES, TIERS, WEAPONS,
  type Carried, type Loot, type LootKind, type MeleeDef,
} from "../shared/items.ts";
import { angleDelta, forwardX, forwardZ, hypot, makeRng, yawTo, type Rng } from "../shared/math.ts";
import { feverAt, FLAG, type DeathCause, type FighterSnap, type GameEvent, type SelfSnap, type Snapshot, type Standing } from "../shared/protocol.ts";
import {
  CELLS, DT, FEED_PER_SEC, FEVER_PHASES, GERMS, INFECT_SECONDS, MAX_MEMBRANE, MODES, NEEDLE, REACH, REVIVE_SECONDS, REVIVED_HEALTH, SLOTS,
  SPORE_HEALTH, SPORE_SECONDS, SUGAR_HEAL, SUGAR_SECONDS, TICK_HZ, TRAIT, type CellKind, type Germ, type Mode,
} from "../shared/rules.ts";
import { BotMind, botName } from "./bots.ts";
import { Fever } from "./fever.ts";
import { Fighter } from "./fighter.ts";
import { Immune } from "./immune.ts";
import { getNav, type Nav } from "./nav.ts";
import { Shots } from "./shots.ts";
import { tickTrait, useTrait } from "./traits.ts";

const LOOT_COUNT = 78;
const MAX_QUEUE = 12;
const NO_INPUT_GRACE = 8;
/** Bots never miss a timing by thumb-slip, so they hit softer than people do. */
const BOT_DAMAGE = 0.62;
const ACID_DPS = 9;
/** How fast the immune system loses interest in a quiet germ. */
const CALM_PER_SEC = 9;

export interface Entrant {
  name: string;
  germ: Germ;
  tint: number;
  team: number;
}

/** One whole match, with no knowledge of sockets. Feed it inputs, call tick(), drain events. */
export class Match {
  readonly arena: Arena = getBody();
  readonly nav: Nav = getNav();
  readonly rng: Rng;
  readonly fever: Fever;
  readonly shots: Shots;
  readonly immune: Immune;
  readonly fighters: Fighter[] = [];
  readonly loot = new Map<number, Loot>();
  /** Body cells that already burst. */
  readonly infected = new Set<number>();
  readonly rideTurn: number;
  tickNo = 0;
  over = false;
  private events: GameEvent[] = [];
  private lootId = 0;
  private pill: { x: number; y: number; z: number; landTick: number } | null = null;
  private pillsSent = 0;
  private lastLost = 0;

  constructor(
    readonly mode: Mode,
    entrants: Entrant[],
    seed: number,
  ) {
    this.rng = makeRng(seed);
    this.rideTurn = this.rng();
    const size = MODES[mode];
    const open: number[] = [];
    for (let team = 0; team < SLOTS / size; team++) {
      const here = entrants.filter((e) => e.team === team).length;
      for (let i = here; i < size; i++) open.push(team);
    }
    for (const e of entrants) this.fighters.push(new Fighter(this.fighters.length, e.name, e.germ, e.tint, e.team, null));
    const taken = new Set(entrants.map((e) => e.name));
    for (const team of open) {
      if (this.fighters.length >= SLOTS) break;
      const germ = GERMS[Math.floor(this.rng() * GERMS.length)];
      this.fighters.push(new Fighter(this.fighters.length, botName(this.rng, taken), germ, Math.floor(this.rng() * 6), team, new BotMind(this.rng)));
    }
    this.fever = new Fever(this.nav, this.rng, this.rideTicks, (e) => this.emit(e));
    this.shots = new Shots(this);
    this.immune = new Immune(this);
    this.placeLoot();
    for (const f of this.fighters) this.followRide(f);
  }

  get rideTicks(): number {
    return Math.round(this.arena.spec.rideSeconds * TICK_HZ);
  }
  emit(e: GameEvent): void {
    this.events.push(e);
  }
  drain(): GameEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  // ---------- Loot ----------

  private placeLoot(): void {
    const tops = this.arena.colliders.filter((c) => c.climbTo >= c.y1 && c.y1 - this.arena.groundAt(c.x, c.z) > 2);
    for (let i = 0; i < LOOT_COUNT; i++) {
      if (this.rng() < 0.2) {
        const c = tops[Math.floor(this.rng() * tops.length)];
        this.addLoot(this.rollLoot(), Math.min(2, this.rollTier() + 1), c.x, c.y1, c.z);
      } else {
        const p = this.nav.cells[Math.floor(this.rng() * this.nav.cells.length)];
        if (this.arena.isFluid(p.x, p.z)) continue;
        this.addLoot(this.rollLoot(), this.rollTier(), p.x, this.arena.floorAt(p.x, p.z, 1e3, 0), p.z);
      }
    }
  }
  private rollTier(): number {
    const r = this.rng();
    return r < 0.62 ? 0 : r < 0.9 ? 1 : 2;
  }
  private rollLoot(): LootKind {
    let r = this.rng() * LOOT_WEIGHTS.reduce((s, [, w]) => s + w, 0);
    for (const [kind, w] of LOOT_WEIGHTS) if ((r -= w) < 0) return kind;
    return "sugar";
  }
  addLoot(kind: LootKind, tier: number, x: number, y: number, z: number, ammo?: number): Loot {
    const def = isWeapon(kind) ? WEAPONS[kind] : null;
    const full = def && def.kind !== "melee" ? (def.ammo ?? 0) : 0;
    const item: Loot = { id: ++this.lootId, kind, tier: def ? tier : 0, ammo: ammo ?? full, x, y, z };
    this.loot.set(item.id, item);
    return item;
  }
  /** Drops things in a ring around a point. */
  private scatterLoot(x: number, y: number, z: number, r: number, things: { kind: LootKind; tier: number; ammo?: number }[]): void {
    if (things.length === 0) return;
    const turn = this.rng() * 6.3;
    const items = things.map((t, i) => {
      const a = turn + (i / things.length) * 6.283;
      let px = x + Math.cos(a) * r;
      let pz = z + Math.sin(a) * r;
      if (!this.arena.spec.inside(px, pz)) {
        px = x;
        pz = z;
      }
      return this.addLoot(t.kind, t.tier, px, this.arena.floorAt(px, pz, y + 1, 0), pz, t.ammo);
    });
    this.emit({ e: "loot", items });
  }
  dropFromCell(kind: CellKind, x: number, y: number, z: number): void {
    if (kind === "macrophage") this.scatterLoot(x, y, z, 1.8, [{ kind: this.rollLoot(), tier: 1 }, { kind: "membrane", tier: 0 }, { kind: "sugar", tier: 0 }]);
    else if (kind === "tcell") this.scatterLoot(x, y, z, 1.4, [{ kind: this.rollLoot(), tier: 2 }, { kind: "membrane", tier: 0 }]);
    else if (kind === "bcell") this.scatterLoot(x, y, z, 2, [{ kind: "antibody", tier: 1 + Math.floor(this.rng() * 2) }]);
    else if (this.rng() < 0.3) this.scatterLoot(x, y, z, 0.8, [{ kind: this.rng() < 0.6 ? "sugar" : "membrane", tier: 0 }]);
  }

  private takeLoot(f: Fighter, item: Loot): void {
    this.loot.delete(item.id);
    f.invDirty = true;
    this.emit({ e: "took", id: item.id, by: f.id });
  }

  /** Picks up anything that needs no decision. */
  private autoPickup(f: Fighter): void {
    for (const item of this.loot.values()) {
      const dx = item.x - f.body.x;
      const dz = item.z - f.body.z;
      if (dx * dx + dz * dz > 4.4 || Math.abs(item.y - f.body.y) > 2) continue;
      const { inv } = f;
      if (item.kind === "sugar") {
        if (inv.sugar >= MAX_SUGAR) continue;
        inv.sugar++;
      } else if (item.kind === "membrane") {
        if (f.membrane >= MAX_MEMBRANE) continue;
        f.membrane = Math.min(MAX_MEMBRANE, f.membrane + 25);
      } else if (isThrowable(item.kind)) {
        if (inv[item.kind] >= THROWABLES[item.kind].max) continue;
        if (inv.histamine + inv.clot === 0) inv.throwable = item.kind;
        inv[item.kind]++;
      } else {
        const same = inv.slots.find((s) => s?.id === item.kind);
        if (same) {
          if (item.tier <= same.tier && item.ammo === 0) continue;
          same.tier = Math.max(same.tier, item.tier);
          same.ammo = Math.min(99, same.ammo + item.ammo);
        } else {
          const empty = inv.slots.indexOf(null);
          if (empty < 0) continue;
          inv.slots[empty as 0 | 1] = { id: item.kind, tier: item.tier, ammo: item.ammo };
        }
      }
      this.takeLoot(f, item);
    }
  }

  private nearestWeapon(f: Fighter): Loot | null {
    let best: Loot | null = null;
    let bestD = REACH;
    for (const item of this.loot.values()) {
      if (!isWeapon(item.kind) || Math.abs(item.y - f.body.y) > 2.2) continue;
      const d = hypot(item.x - f.body.x, item.z - f.body.z);
      if (d < bestD) {
        bestD = d;
        best = item;
      }
    }
    return best;
  }
  private swapWeapon(f: Fighter, item: Loot): void {
    if (!isWeapon(item.kind)) return;
    const slot = f.inv.active === 2 ? 0 : f.inv.active;
    const old = f.inv.slots[slot];
    f.inv.slots[slot] = { id: item.kind, tier: item.tier, ammo: item.ammo };
    this.takeLoot(f, item);
    if (old) this.dropCarried(f, [old]);
  }
  private dropCarried(f: Fighter, items: Carried[]): void {
    this.scatterLoot(f.body.x, f.body.y, f.body.z, 1.6, items.map((c) => ({ kind: c.id, tier: c.tier, ammo: c.ammo })));
  }

  // ---------- Tick ----------

  tick(): void {
    if (this.over) return;
    this.tickNo++;
    for (const f of this.fighters) {
      if (f.life === "dead") continue;
      if (f.life === "spore") {
        if (this.tickNo - f.sporeTick > SPORE_SECONDS * TICK_HZ) this.finish(f);
        continue;
      }
      if (f.mind) this.play(f, f.mind.think(this, f));
      else this.playQueued(f);
      f.cooldown = Math.max(0, f.cooldown - DT);
      if (f.life === "alive") tickTrait(this, f);
      if (f.windup > 0) {
        f.windup -= DT;
        if (f.windup <= 0) this.release(f);
      }
      f.quietT += DT;
      if (f.quietT > 1.5) f.alert = Math.max(0, f.alert - CALM_PER_SEC * DT);
    }
    this.shots.update();
    if (this.tickNo > this.rideTicks) this.fever.update(this.tickNo);
    this.immune.update();
    this.applyBody();
    this.updatePill();
    for (const f of this.fighters) f.remember(this.tickNo);
    this.checkEnd();
  }

  /** The immune system notices noise. */
  notice(f: Fighter, amount: number): void {
    f.alert = Math.min(100, f.alert + amount * f.traits.alert);
    f.quietT = 0;
  }

  receive(f: Fighter, input: Input): void {
    if (f.mind || f.queue.length >= MAX_QUEUE) return;
    f.queue.push(input);
  }

  private playQueued(f: Fighter): void {
    f.budget = Math.min(f.budget + 1, 5);
    let played = 0;
    while (f.queue.length > 0 && f.budget >= 1) {
      const input = f.queue.shift() as Input;
      f.budget--;
      f.ack = input.seq;
      this.play(f, input);
      played++;
    }
    if (played > 0) {
      f.idleTicks = 0;
      return;
    }
    // A silent phone still falls, slides and stops; it does not hang in the air.
    if (++f.idleTicks > NO_INPUT_GRACE) {
      f.budget = 0;
      this.play(f, { seq: f.ack, mx: 0, mz: 0, yaw: f.yaw, pitch: f.pitch, buttons: 0, slot: f.inv.active, seenTick: this.tickNo, alt: false });
    }
  }

  private followRide(f: Fighter): void {
    const p = this.arena.spec.ride(Math.min(1, this.tickNo / this.rideTicks), this.rideTurn);
    const col = (f.id % 4) - 1.5;
    const row = Math.floor(f.id / 4) - 2.5;
    f.body.x = p.x + Math.cos(p.yaw) * col * 1.7 + Math.sin(p.yaw) * row * 1.9;
    f.body.z = p.z - Math.sin(p.yaw) * col * 1.7 + Math.cos(p.yaw) * row * 1.9;
    f.body.y = p.y;
  }

  private play(f: Fighter, input: Input): void {
    f.yaw = input.yaw;
    f.pitch = input.pitch;
    f.seenTick = input.seenTick;
    if (f.life === "riding") {
      this.followRide(f);
      const pressed = (input.buttons & BTN.jump) !== 0 && this.tickNo > TICK_HZ;
      const clear = this.arena.spec.inside(f.body.x, f.body.z);
      if ((pressed && clear) || this.tickNo >= this.rideTicks) {
        const { x, y, z } = this.landable(f.body);
        f.body = newBody(x, y, z);
        f.body.jumpHeld = true;
        f.setLife("falling");
      }
      return;
    }
    if (f.life !== "falling" && f.life !== "alive") return;
    const alive = f.life === "alive";
    const useHeld = alive && (input.buttons & BTN.use) !== 0;
    const newUse = useHeld && !f.usePressed;
    f.usePressed = useHeld;

    if (alive) {
      if (f.inv.active !== input.slot && f.windup <= 0) {
        f.inv.active = input.slot;
        f.chargeRun = 0;
        f.cooldown = Math.max(f.cooldown, 0.18);
      }
      this.useThings(f, input, useHeld, newUse);
      const trait = (input.buttons & BTN.trait) !== 0;
      if (trait && !f.traitPressed) useTrait(this, f);
      f.traitPressed = trait;
    }

    const x0 = f.body.x;
    const z0 = f.body.z;
    stepBody(f.body, input, this.arena, f.traits, this.limits(f));
    if (!alive) {
      // Bouncing off a pad counts as landing: only a pad can send a glider up.
      if (f.body.grounded || f.body.climbing || f.body.vy > 0) f.setLife("alive");
      return;
    }
    if (heldWeapon(f.inv).id === "hammer" && f.body.grounded) {
      f.chargeRun = Math.min(SHOCK.chargeDistance, f.chargeRun + hypot(f.body.x - x0, f.body.z - z0));
    }
    this.autoPickup(f);
    this.fight(f, input);
  }

  private landable(p: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
    if (this.arena.spec.inside(p.x, p.z)) return p;
    // The ride ended over open air: everyone still on it falls on the nearest part of the patient.
    let best = this.nav.cells[0];
    let bestD = Infinity;
    for (const c of this.nav.cells) {
      const d = hypot(c.x - p.x, c.z - p.z);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return { x: best.x, y: p.y, z: best.z };
  }

  limits(f: Fighter): Limits {
    const slow = f.slowedUntil > this.tickNo ? 0.55 : 1;
    const busy = f.healT > 0 ? 0.5 : f.feeding || f.reviving || f.infecting !== null ? 0.15 : 1;
    const trait = f.cloaked ? TRAIT.coat.speed : f.germ === "amoeba" && f.traitT > 0 ? 0.6 : 1;
    return { speed: slow * busy * trait, rooted: f.rootedUntil > this.tickNo, gliding: f.life === "falling" };
  }

  // ---------- Holding the use button: revive, infect, swap, feed ----------

  sporeNear(f: Fighter): Fighter | null {
    for (const o of this.fighters) {
      if (o.life === "spore" && o.team === f.team && hypot(o.body.x - f.body.x, o.body.z - f.body.z) < REACH && Math.abs(o.body.y - f.body.y) < 3) return o;
    }
    return null;
  }
  cellNear(f: Fighter): number | null {
    const i = this.arena.hostCells.findIndex((c, k) => !this.infected.has(k) && hypot(c.x - f.body.x, c.z - f.body.z) < 1.75 * c.scale + 1.9 && Math.abs(c.y - f.body.y) < 5);
    return i < 0 ? null : i;
  }
  /** Bare tissue under the feet, not a prop and not blood. */
  canFeed(f: Fighter): boolean {
    const { x, y, z, grounded } = f.body;
    return grounded && Math.abs(y - this.arena.groundAt(x, z)) < 0.15 && !this.arena.isFluid(x, z);
  }

  private useThings(f: Fighter, input: Input, held: boolean, pressed: boolean): void {
    const wasFeeding = f.feeding;
    f.feeding = f.reviving = false;
    const spore = held ? this.sporeNear(f) : null;
    f.reviveT = spore ? f.reviveT + DT : 0;
    const cell = held && !spore ? this.cellNear(f) : null;
    f.infectT = cell !== null && cell === f.infecting ? f.infectT + DT : 0;
    f.infecting = cell;
    if (spore) {
      f.reviving = true;
      if (f.reviveT >= REVIVE_SECONDS) {
        f.reviveT = 0;
        this.revive(f, spore);
      }
    } else if (cell !== null) {
      if (f.infectT >= INFECT_SECONDS) this.burstCell(f, cell);
    } else {
      const item = pressed ? this.nearestWeapon(f) : null;
      if (item) this.swapWeapon(f, item);
      else if (held && (wasFeeding || pressed) && f.health < f.traits.health && this.canFeed(f)) {
        f.feeding = true;
        f.health = Math.min(f.traits.health, f.health + FEED_PER_SEC * f.traits.feed * DT);
        this.fever.add(f.body.x, f.body.z, 7 * DT);
        this.notice(f, 7 * DT);
      }
    }
    if ((input.buttons & BTN.heal) !== 0 && f.healT === 0 && f.inv.sugar > 0 && f.health < f.traits.health) f.healT = DT;
    if (f.healT > 0) {
      f.healT += DT;
      if (f.healT >= SUGAR_SECONDS) {
        f.healT = 0;
        f.inv.sugar--;
        f.invDirty = true;
        f.health = Math.min(f.traits.health, f.health + SUGAR_HEAL);
      }
    }
  }

  /** An infected cell bursts, and everything inside it spills out. */
  private burstCell(f: Fighter, index: number): void {
    const c = this.arena.hostCells[index];
    this.infected.add(index);
    f.infecting = null;
    f.infectT = 0;
    f.infected++;
    this.emit({ e: "infect", by: f.id, cell: index });
    const weapon = () => LOOT_WEIGHTS[Math.floor(this.rng() * 7)][0];
    const extra: LootKind = this.rng() < 0.5 ? "sugar" : "membrane";
    this.scatterLoot(c.x, c.y + 0.5, c.z, 1.75 * c.scale + 1.2, [{ kind: weapon(), tier: this.rng() < 0.3 ? 2 : 1 }, { kind: this.rollLoot(), tier: 1 }, { kind: extra, tier: 0 }]);
    this.fever.add(c.x, c.z, 32);
    this.notice(f, 28);
  }

  // ---------- Fighting ----------

  private fight(f: Fighter, input: Input): void {
    f.inv.throwable = input.alt ? "clot" : "histamine";
    const throwing = (input.buttons & BTN.throw) !== 0;
    if (throwing && !f.throwPressed && f.cooldown <= 0 && f.inv[f.inv.throwable] > 0) {
      f.inv[f.inv.throwable]--;
      f.invDirty = true;
      f.attacks++;
      f.cooldown = 0.5;
      f.healT = 0;
      this.shots.throwItem(f, f.inv.throwable);
      this.notice(f, 3);
    }
    f.throwPressed = throwing;
    if ((input.buttons & BTN.attack) === 0 || f.cooldown > 0 || f.windup > 0) return;
    const { id } = heldWeapon(f.inv);
    if (id === "antibody" && f.boomerangOut) return;
    const def = WEAPONS[id];
    f.healT = 0;
    f.feeding = false;
    // Attacking gives a cloaked parasite away.
    if (f.cloaked) f.traitT = 0;
    f.attacks++;
    f.cooldown = def.cooldown;
    f.windup = def.windup;
  }

  /** The moment a swing lands or a throw leaves the hand. */
  private release(f: Fighter): void {
    f.windup = 0;
    if (f.life !== "alive") return;
    const { id, tier } = heldWeapon(f.inv);
    const def = WEAPONS[id];
    const mult = TIERS[tier].mult;
    if (def.kind === "melee") {
      this.swing(f, def, mult);
      return;
    }
    this.shots.fire(f, def, mult);
    this.fever.add(f.body.x, f.body.z, def.heat * 0.3);
    this.notice(f, 1.5);
    const slot = f.inv.active;
    const carried = slot === 2 ? null : f.inv.slots[slot];
    if (carried && slot !== 2 && def.ammo !== null) {
      carried.ammo--;
      if (carried.ammo <= 0) f.inv.slots[slot] = null;
      f.invDirty = true;
    }
  }

  private swing(f: Fighter, def: MeleeDef, mult: number): void {
    const weapon = heldWeapon(f.inv).id;
    const { x, y, z } = f.body;
    const inReach = (px: number, py: number, pz: number, r: number, h: number) => {
      const d = hypot(px - x, pz - z);
      if (d > def.range + r || py > y + 2.4 || py + h < y - 0.7) return false;
      if (d > r + 0.7 && Math.abs(angleDelta(f.yaw, yawTo(px - x, pz - z))) > def.arc + Math.atan2(r * 0.5, d)) return false;
      return this.arena.lineClear(x, y + 1, z, px, py + 1, pz);
    };
    let first: { x: number; y: number; z: number } | null = null;
    for (const o of this.fighters) {
      if (o.team === f.team || (o.life !== "alive" && o.life !== "spore")) continue;
      const p = f.mind ? o.body : o.at(f.seenTick, this.tickNo);
      if (!inReach(p.x, p.y, p.z, BODY_R, BODY_H)) continue;
      const l = hypot(p.x - x, p.z - z) || 1;
      this.hurt(o, def.dmg * mult, f, weapon, ((p.x - x) / l) * def.knock, ((p.z - z) / l) * def.knock, def.lift);
      first ??= { x: p.x, y: p.y, z: p.z };
    }
    for (const c of [...this.immune.cells]) {
      if (c.team === f.team || !inReach(c.x, c.y, c.z, CELLS[c.kind].r, CELLS[c.kind].h)) continue;
      const l = hypot(c.x - x, c.z - z) || 1;
      this.immune.hurt(c, def.dmg * mult, f, ((c.x - x) / l) * def.knock, ((c.z - z) / l) * def.knock);
      first ??= { x: c.x, y: c.y, z: c.z };
    }
    if (first) {
      this.fever.add(x, z, def.heat);
      this.notice(f, 4);
      if (weapon === "hammer" && f.chargeRun >= SHOCK.chargeDistance) this.shock(f, first);
    }
    if (weapon === "hammer") f.chargeRun = 0;
  }

  /** A charged nerve hammer fires like a nerve: from the first target on to the next ones. */
  private shock(f: Fighter, from: { x: number; y: number; z: number }): void {
    const pts = [f.body.x, f.body.y + 1, f.body.z, from.x, from.y + 1, from.z];
    const near = (x: number, z: number) => hypot(x - from.x, z - from.z) < SHOCK.reach;
    let left = SHOCK.targets;
    for (const o of this.fighters) {
      if (left === 0 || o.team === f.team || o.life !== "alive" || !near(o.body.x, o.body.z)) continue;
      left--;
      pts.push(o.body.x, o.body.y + 1, o.body.z);
      this.hurt(o, SHOCK.dmg, f, "hammer", 0, 0, 3);
    }
    for (const c of [...this.immune.cells]) {
      if (left === 0 || c.team === f.team || !near(c.x, c.z)) continue;
      left--;
      pts.push(c.x, c.y + 1, c.z);
      this.immune.hurt(c, SHOCK.dmg, f, 0, 0);
    }
    this.emit({ e: "zap", pts });
  }

  hurt(o: Fighter, amount: number, by: Fighter | null, w: DeathCause, kx: number, kz: number, lift: number): void {
    const { x, y, z } = o.body;
    if (o.life === "spore") {
      o.sporeHealth -= amount;
      this.emit({ e: "hit", by: by?.id ?? 255, to: o.id, dmg: Math.round(amount), w, x, y: y + 0.6, z });
      if (o.sporeHealth <= 0) this.finish(o);
      return;
    }
    if (o.life !== "alive") return;
    if (by?.mind) amount *= BOT_DAMAGE;
    const ambient = w === "fever" || w === "acidpool";
    if (o.germ === "amoeba" && o.traitT > 0 && !ambient) {
      o.absorbed += amount;
      return;
    }
    const soaked = ambient ? 0 : Math.min(o.membrane, amount);
    o.membrane -= soaked;
    o.health -= amount - soaked;
    if (!ambient) {
      o.healT = 0;
      o.reviveT = 0;
      o.infectT = 0;
      o.feeding = false;
      if (o.cloaked) o.traitT = 0;
    }
    o.body.kx += kx;
    o.body.kz += kz;
    if (lift > 0) {
      o.body.vy = Math.max(o.body.vy, lift);
      o.body.grounded = false;
      o.body.climbing = false;
    }
    if (by) {
      o.lastHit = { by: by.id, w, tick: this.tickNo };
      o.mind?.wasHit(this, by);
    }
    if (!ambient || this.tickNo % TICK_HZ === 0) {
      const shown = ambient ? amount * TICK_HZ : amount;
      this.emit({ e: "hit", by: by?.id ?? 255, to: o.id, dmg: Math.max(1, Math.round(shown)), w, x, y: y + BODY_H * 0.6, z });
    }
    if (o.health <= 0) this.fall(o, w);
  }

  /** Out of health: become a spore if a teammate can still revive it, else die. */
  private fall(o: Fighter, w: DeathCause): void {
    o.health = 0;
    const credit = o.lastHit && this.tickNo - o.lastHit.tick < 10 * TICK_HZ ? o.lastHit.by : null;
    if (credit !== null) {
      this.fighters[credit].kills++;
      this.notice(this.fighters[credit], 18);
    }
    const spore = this.fighters.some((m) => m !== o && m.team === o.team && m.inPlay);
    this.emit({ e: "kill", by: credit, to: o.id, w, spore });
    this.dropCarried(o, o.inv.slots.filter((s) => s !== null));
    const extras = (["sugar", "histamine", "clot"] as const).filter((k) => o.inv[k] > 0);
    this.scatterLoot(o.body.x, o.body.y, o.body.z, 1.1, extras.map((kind) => ({ kind, tier: 0 })));
    o.inv.slots = [null, null];
    o.inv.sugar = o.inv.histamine = o.inv.clot = 0;
    o.inv.active = 2;
    o.invDirty = true;
    o.traitT = 0;
    o.infecting = null;
    if (spore) {
      o.setLife("spore");
      o.sporeTick = this.tickNo;
      o.sporeHealth = SPORE_HEALTH;
      o.body.y = this.arena.floorAt(o.body.x, o.body.z, o.body.y, 0.5);
    } else {
      o.setLife("dead");
      this.closeTeam(o.team);
    }
    this.lastLost = o.team;
  }

  private finish(o: Fighter): void {
    if (o.life !== "spore") return;
    o.setLife("dead");
    this.emit({ e: "gone", id: o.id });
  }
  private revive(by: Fighter, o: Fighter): void {
    o.setLife("alive");
    o.health = REVIVED_HEALTH;
    o.membrane = 0;
    o.alert = 0;
    o.taggedUntil = 0;
    o.body = newBody(o.body.x, o.body.y + 0.2, o.body.z);
    o.inv.sugar = 1;
    o.invDirty = true;
    o.lastHit = null;
    this.emit({ e: "revive", by: by.id, id: o.id });
  }

  /** When the last germ of a team drops, its spores go cold and the team gets its place. */
  private closeTeam(team: number): void {
    const left = new Set(this.fighters.filter((f) => f.inPlay).map((f) => f.team));
    if (left.has(team)) return;
    for (const f of this.fighters) {
      if (f.team !== team) continue;
      this.finish(f);
      f.place = left.size + 1;
    }
  }

  // ---------- What the body does to everyone ----------

  private applyBody(): void {
    const circle = feverAt(this.fever.state, this.tickNo);
    const dps = FEVER_PHASES[this.fever.state.phase].dps;
    for (const f of this.fighters) {
      if (f.life !== "alive" && f.life !== "spore") continue;
      const { x, y, z } = f.body;
      if (hypot(x - circle.x, z - circle.z) > circle.r) this.hurt(f, dps * DT, null, "fever", 0, 0, 0);
      if (f.life === "alive" && f.body.grounded && this.arena.spec.isAcid(x, z) && this.arena.isFluid(x, z)) this.hurt(f, ACID_DPS * DT, null, "acidpool", 0, 0, 0);
      if (f.life !== "alive") continue;
      const jab = this.fever.needleOn(this.tickNo, f.id, x, z);
      if (jab === "prick" && y - this.arena.groundAt(x, z) < 14) this.hurt(f, NEEDLE.dmg, null, "needle", 0, 0, NEEDLE.lift);
      else if (jab === "drug" && f.body.grounded && this.tickNo % 15 === 0) this.hurt(f, NEEDLE.drugDps / 2, null, "needle", 0, 0, 0);
    }
    // A needle does not ask whose cell it is.
    if (this.fever.needle?.hitTick === this.tickNo) {
      const { x, z } = this.fever.needle;
      for (const c of [...this.immune.cells]) if (hypot(c.x - x, c.z - z) < NEEDLE.radius) this.immune.hurt(c, NEEDLE.dmg, null, 0, 0);
    }
  }

  private updatePill(): void {
    const { phase, startTick, x1, z1, r1 } = this.fever.state;
    if (!this.pill && this.pillsSent < 3 && phase === this.pillsSent + 1 && this.tickNo > startTick - 15 * TICK_HZ) {
      const p = this.nav.randomIn(this.rng, x1, z1, Math.max(8, r1));
      if (!p) throw new Error("No walkable ground for the pill");
      this.pillsSent++;
      this.pill = { x: p.x, z: p.z, y: this.arena.groundAt(p.x, p.z), landTick: this.tickNo + 5 * TICK_HZ };
      this.emit({ e: "pill", ...this.pill });
    }
    if (this.pill && this.tickNo >= this.pill.landTick) {
      const { x, y, z } = this.pill;
      this.pill = null;
      const weapons = LOOT_WEIGHTS.map(([k]) => k).filter(isWeapon);
      const one = () => ({ kind: weapons[Math.floor(this.rng() * weapons.length)] as LootKind, tier: 2 });
      this.scatterLoot(x, y + 1, z, 2.2, [one(), one(), { kind: "sugar", tier: 0 }, { kind: "membrane", tier: 0 }, { kind: "membrane", tier: 0 }]);
    }
  }

  private checkEnd(): void {
    const teams = new Set(this.fighters.filter((f) => f.inPlay).map((f) => f.team));
    if (teams.size > 1) return;
    this.over = true;
    // If the last two went down on the same tick, the one that fell last takes it.
    const winner = teams.size === 1 ? [...teams][0] : this.lastLost;
    for (const f of this.fighters) if (f.team === winner) f.place = 1;
  }

  standings(): Standing[] {
    const teams = new Map<number, Standing>();
    for (const f of this.fighters) {
      const s = teams.get(f.team) ?? { team: f.team, place: f.place, members: [] };
      s.members.push({ id: f.id, name: f.name, bot: f.mind !== null, kills: f.kills, cells: f.cellsKilled, infected: f.infected });
      teams.set(f.team, s);
    }
    return [...teams.values()].sort((a, b) => a.place - b.place);
  }

  // ---------- People coming and going ----------

  /** Hands a living bot to a person, on `nearTeam` when that team has one. `kept` are waiting for their owner. */
  takeOver(who: Omit<Entrant, "team">, nearTeam: number | null, kept: ReadonlySet<Fighter>): Fighter | null {
    const bots = this.fighters.filter((f) => f.mind && f.inPlay && !kept.has(f));
    const f = bots.find((b) => b.team === nearTeam) ?? bots[Math.floor(this.rng() * bots.length)];
    if (!f) return null;
    // The germ stays what it was: everyone nearby has already seen it.
    f.mind = null;
    f.name = who.name;
    f.queue = [];
    f.ack = 0;
    f.invDirty = true;
    this.emit({ e: "swap", id: f.id, name: f.name, bot: false });
    return f;
  }
  /** Gives a fighter back to someone whose connection dropped. */
  giveBack(f: Fighter): void {
    const wasBot = f.mind !== null;
    f.mind = null;
    f.queue = [];
    f.ack = 0;
    f.invDirty = true;
    if (wasBot) this.emit({ e: "swap", id: f.id, name: f.name, bot: false });
  }
  /** Lets a bot play on for someone who left. */
  leaveToBot(f: Fighter): void {
    f.mind = new BotMind(this.rng);
    f.queue = [];
    this.emit({ e: "swap", id: f.id, name: f.name, bot: true });
  }

  // ---------- What clients see ----------

  view(): Pick<Snapshot, "tick" | "fighters" | "cells" | "shots"> {
    return { tick: this.tickNo, fighters: this.fighters.filter((f) => f.life !== "dead").map((f) => this.snap(f)), cells: this.immune.view(), shots: this.shots.view() };
  }
  private snap(f: Fighter): FighterSnap {
    const { x, y, z, grounded, climbing, dashT } = f.body;
    const held = heldWeapon(f.inv);
    const now = this.tickNo;
    const flags =
      (grounded ? FLAG.grounded : 0) | (climbing ? FLAG.climbing : 0) | (f.feeding ? FLAG.feeding : 0) | (f.healT > 0 ? FLAG.healing : 0) |
      (f.rootedUntil > now ? FLAG.rooted : 0) | (f.slowedUntil > now ? FLAG.slowed : 0) | (f.chargeRun >= SHOCK.chargeDistance ? FLAG.charged : 0) |
      (f.reviving ? FLAG.reviving : 0) | (dashT > 0 ? FLAG.dashing : 0) | (grounded && this.arena.isFluid(x, z) ? FLAG.fluid : 0) |
      (f.traitT > 0 ? FLAG.trait : 0) | (f.taggedUntil > now ? FLAG.tagged : 0) | (f.infecting !== null ? FLAG.infecting : 0);
    return {
      id: f.id, life: f.life, x, y, z, yaw: f.yaw, pitch: f.pitch, health: f.life === "spore" ? f.sporeHealth : f.health, membrane: f.membrane,
      weapon: held.id, tier: held.tier, flags, attacks: f.attacks,
    };
  }
  self(f: Fighter): SelfSnap {
    const lim = this.limits(f);
    const progress = f.healT > 0 ? f.healT / SUGAR_SECONDS : f.infectT > 0 ? f.infectT / INFECT_SECONDS : f.reviveT / REVIVE_SECONDS;
    return { ack: f.ack, body: f.body, speed: lim.speed, rooted: lim.rooted, progress, charge: f.chargeRun / SHOCK.chargeDistance, alert: f.alert, traitIn: f.traitCd };
  }
}

export const aimDir = (yaw: number, pitch: number) => ({
  x: forwardX(yaw) * Math.cos(pitch),
  y: Math.sin(pitch),
  z: forwardZ(yaw) * Math.cos(pitch),
});
