import { cell as cellAhead, type Way } from "../shared/act.ts";
import { newBody, stepBody, BTN, type Input, type Limits } from "../shared/body.ts";
import { circleAt, closedCount, feverDps, organStatus, shutOrgans } from "../shared/fever.ts";
import { NO_MARK, canSee, lensOf } from "../shared/aim.ts";
import { ITEM_WEIGHTS, MEMBRANE_PIECE, SUGAR_HEAL, TAKE_REACH, WEAPONS, isWeapon, takes, type Item, type ItemKind } from "../shared/items.ts";
import { clamp, gap, lerp, lookDir, makeRng, type Rng, type V3 } from "../shared/math.ts";
import { NEEDLE_R, needleTip, riderAt } from "../shared/needle.ts";
import { FLAG, type DeathCause, type FeverState, type FighterSnap, type GameEvent, type SelfSnap, type Snapshot, type Standing } from "../shared/protocol.ts";
import { BITE, BOT_HITS, BURST_DMG, BURST_RADIUS, DT, EXECUTE, FEVER, HUNT, IMMUNE, INFECT_HEAL, INFECT_SECONDS, LEVEL, MAX_MEMBRANE, MERCY, MODES, NOISE, PATIENT_LINES, REGEN_AFTER, REGEN_PER_SEC, REVIVED_HEALTH, REVIVE_REACH, REVIVE_SECONDS, SLOTS, SPORE_HEALTH, SPORE_SECONDS, TICK_HZ, TRAIT, VISIT, count, strain, type Germ, type Mode } from "../shared/rules.ts";
import { ORGANS, Space, TISSUE, TUBE, type Where, type World } from "../shared/world.ts";
import { BOT_NAMES, BotMind } from "./bots.ts";
import { fight } from "./combat.ts";
import { Fighter } from "./fighter.ts";
import { Immune, type ImmuneCell } from "./immune.ts";
import type { Nav } from "./nav.ts";
import { Shots, type Prey } from "./shots.ts";
import { reset, tickTrait, useTrait } from "./traits.ts";

export interface Entrant {
  name: string;
  germ: Germ;
  tint: number;
  team: number;
  touch: boolean;
}
/** Ticks between two looks for the way out. */
const GUIDE_EVERY = 8;
const NOBODY: ReadonlySet<number> = new Set();
const MAX_QUEUE = 12;
/** Inputs that may wait their turn, to even out a line that delivers in bursts. */
const KEEP_QUEUED = 2;
const TAPS = BTN.dash | BTN.trait | BTN.leave;
const STILL: Input = { seq: 0, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: 0, target: NO_MARK };
const NO_INPUT_GRACE = 6;
/** Seconds after the needle is empty in which no bot attacks a person and no immune cell hunts. */
const QUIET_SECONDS = 12;
/** How far a client sees. The haze hides everything beyond. */
const VIEW = 170;
const ITEMS_PER_ORGAN = { skin: 12, brain: 13, liver: 13, spleen: 20, lungs: 13 } as const;

export class Match {
  readonly rng: Rng;
  readonly space: Space;
  readonly fighters: Fighter[] = [];
  readonly items = new Map<number, Item>();
  /** Cells that are being infected: who is at it, and how far, 0..1. */
  readonly sick = new Map<number, { by: Fighter; progress: number }>();
  readonly shots: Shots;
  readonly immune: Immune;
  readonly fever: FeverState;
  readonly downTick = BITE.intro * TICK_HZ;
  readonly emptyTick = (BITE.intro + BITE.descend) * TICK_HZ;
  tickNo = 0;
  over = false;
  /** Long searches for a way, still allowed this tick. Without a limit, everyone leaving the needle at once stalls the match. */
  searches = 0;
  private events: GameEvent[] = [];
  private itemId = 0;
  private lastLost = 0;

  constructor(readonly mode: Mode, people: readonly Entrant[], seed: number, readonly world: World, readonly nav: Nav) {
    this.rng = makeRng(seed);
    this.space = new Space(world);
    const size = MODES[mode];
    const free = new Array<number>(SLOTS / size).fill(size);
    for (const p of people) free[p.team]--;
    people.forEach((p, i) => {
      const f = new Fighter(i, p.name, p.germ, p.tint, p.team, null);
      f.touch = p.touch;
      this.fighters.push(f);
    });
    const names = [...BOT_NAMES].sort(() => this.rng() - 0.5);
    const germs: Germ[] = ["virus", "bacterium", "fungus", "amoeba", "parasite", "prion"];
    for (let id = people.length; id < SLOTS; id++) {
      const team = free.findIndex((n) => n > 0);
      free[team]--;
      this.fighters.push(new Fighter(id, names[id % names.length], germs[(id + Math.floor(this.rng() * 6)) % 6], Math.floor(this.rng() * 6), team, new BotMind(this.rng)));
    }
    this.fever = this.planFever();
    this.shots = new Shots(this);
    this.immune = new Immune(this);
    ORGANS.forEach((id, organ) => {
      for (let i = 0; i < ITEMS_PER_ORGAN[id]; i++) {
        const p = nav.random(nav.tissue[organ], this.rng);
        this.addItem(this.rollItem(), p, TISSUE);
      }
    });
    for (const f of this.fighters) this.ride(f);
  }

  private planFever(): FeverState {
    const order = ORGANS.map((_, i) => i).sort(() => this.rng() - 0.5);
    // Everybody starts in the skin, so it is never the first to burn.
    const skin = ORGANS.indexOf("skin");
    if (order[0] === skin) [order[0], order[1]] = [order[1], order[0]];
    const at = [...FEVER.close.map((s) => this.emptyTick + s * TICK_HZ), this.emptyTick + (FEVER.close[3] + FEVER.last.wait) * TICK_HZ];
    const last = order[4];
    const o = this.world.data.organs[last];
    const near = this.nav.tissue[last].filter((id) => gap(this.nav.spots[id], { x: o.c[0], y: o.c[1], z: o.c[2] }) < o.r * 0.5);
    const centre = this.nav.random(near.length > 0 ? near : this.nav.tissue[last], this.rng);
    return { order, at, endTick: at[4] + FEVER.last.shrink * TICK_HZ, x: centre.x, y: centre.y, z: centre.z, r0: o.r * 1.5, r1: FEVER.last.r };
  }

  // ---------- Questions others ask ----------

  /** Nobody hunts people yet. */
  get quiet(): boolean {
    return this.tickNo < this.emptyTick + QUIET_SECONDS * TICK_HZ;
  }
  /** How far the match has come, 0 when the needle is empty to 1 when the last organ closes in. */
  private get late(): number {
    return clamp((this.tickNo - this.emptyTick) / (this.fever.at[4] - this.emptyTick), 0, 1);
  }
  get closed(): number {
    return closedCount(this.fever, this.tickNo);
  }
  organOf(p: V3): number {
    return this.world.organAt(p.x, p.y, p.z);
  }
  canBeHit(t: Prey): boolean {
    if ("germ" in t) return (t.life === "alive" || t.life === "spore") && t.body.crossT <= 0 && this.tickNo >= t.safeUntil;
    return t.health > 0;
  }
  spotOf(t: Prey): V3 {
    return "germ" in t ? t.body : t;
  }
  placeOf(t: Prey): Where {
    return "germ" in t ? t.body.where : t.where;
  }
  speedOf(t: Prey): V3 {
    if (!("germ" in t)) return { x: t.vx, y: t.vy, z: t.vz };
    const before = t.at(this.tickNo - 3, this.tickNo);
    return { x: (t.body.x - before.x) * (TICK_HZ / 3), y: (t.body.y - before.y) * (TICK_HZ / 3), z: (t.body.z - before.z) * (TICK_HZ / 3) };
  }
  /** What a bot throws at somebody else goes past a person, unless they have just hit it. A seventh of all early damage came like that, out of nowhere for whoever it hit. */
  spares(f: Fighter, o: Fighter): boolean {
    return f.mind !== null && o.mind === null && f.mind.after?.team !== o.team && f.mind.hunter(this, f)?.team !== o.team;
  }
  /** Everything this fighter can hurt that touches a ball. */
  foesNear(f: Fighter, p: V3, r: number, where: Where): Prey[] {
    const out: Prey[] = [];
    for (const o of this.fighters) if (o.team !== f.team && o.body.where === where && this.canBeHit(o) && gap(o.body, p) < r + 1.15 && !this.spares(f, o)) out.push(o);
    for (const c of this.immune.cells) if (c.team !== f.team && c.where === where && gap(c, p) < r + c.rule.r * 0.85) out.push(c);
    return out;
  }
  away(from: V3, t: V3 | Prey): V3 {
    const p = "germ" in t || "rule" in t ? this.spotOf(t as Prey) : (t as V3);
    const d = gap(from, p) || 1;
    return { x: (p.x - from.x) / d, y: (p.y - from.y) / d, z: (p.z - from.z) / d };
  }

  emit(e: GameEvent): void {
    this.events.push(e);
  }
  drain(): GameEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  // ---------- Items ----------

  private rollItem(): ItemKind {
    let n = this.rng() * ITEM_WEIGHTS.reduce((s, [, w]) => s + w, 0);
    for (const [k, w] of ITEM_WEIGHTS) if ((n -= w) < 0) return k;
    return "sugar";
  }
  private addItem(kind: ItemKind, p: V3, where: Where): Item {
    const item: Item = { id: ++this.itemId, kind, charges: isWeapon(kind) ? WEAPONS[kind].charges : 0, x: p.x, y: p.y, z: p.z, where };
    this.items.set(item.id, item);
    return item;
  }
  private spill(kinds: { kind: ItemKind; charges?: number }[], p: V3, where: Where): void {
    const list = kinds.map(({ kind, charges }) => {
      const at = { x: p.x + (this.rng() - 0.5) * 7, y: p.y + (this.rng() - 0.5) * 5, z: p.z + (this.rng() - 0.5) * 7 };
      if (!this.space.settle(where, at, 1.3, 12)) Object.assign(at, { x: p.x, y: p.y, z: p.z });
      const item = this.addItem(kind, at, where);
      if (charges !== undefined) item.charges = charges;
      return item;
    });
    if (list.length > 0) this.emit({ e: "items", list });
  }
  dropFromImmune(c: ImmuneCell): void {
    if (c.kind === "macrophage" || this.rng() < 0.35) this.spill(c.kind === "macrophage" ? [{ kind: this.rollItem() }, { kind: "membrane" }] : [{ kind: this.rollItem() }], c, c.where);
  }
  private take(f: Fighter): void {
    for (const item of this.items.values()) {
      if (item.where !== f.where || gap(item, f.body) > TAKE_REACH || !takes(f, item)) continue;
      if (isWeapon(item.kind)) {
        const left = f.weapon?.id === item.kind ? f.weapon.charges : 0;
        f.weapon = { id: item.kind, charges: Math.min(WEAPONS[item.kind].charges, left + item.charges) };
      } else if (item.kind === "sugar") {
        // What the wounds do not need goes into the membrane, so sugar is never useless.
        const spare = Math.max(0, SUGAR_HEAL - (f.maxHealth - f.health));
        this.heal(f, SUGAR_HEAL);
        f.membrane = Math.min(MAX_MEMBRANE, f.membrane + spare * 0.35);
      } else f.membrane = Math.min(MAX_MEMBRANE, f.membrane + MEMBRANE_PIECE);
      this.items.delete(item.id);
      this.emit({ e: "took", id: item.id, by: f.id });
    }
  }

  // ---------- The clock ----------

  tick(): void {
    if (this.over) return;
    this.tickNo++;
    this.searches = 2;
    shutOrgans(this.space, this.fever, this.tickNo);
    for (const f of this.fighters) {
      if (f.life === "dead") continue;
      if (f.life === "spore") {
        if (this.tickNo - f.sporeTick > SPORE_SECONDS * TICK_HZ) this.finish(f);
        // In a vessel it goes along with the blood, like the teammate who comes for it. Hanging still, nobody could reach it.
        else if (f.where === TUBE) stepBody(f.body, STILL, this.space, { speed: 1, rooted: false });
        continue;
      }
      if (f.mind) this.play(f, f.mind.think(this, f));
      else {
        this.playQueued(f);
        if ((this.tickNo + f.id) % GUIDE_EVERY === 0) {
          f.way = this.wayFor(f);
          if (f.life === "alive") this.keepCompany(f);
        }
      }
      if (f.life !== "alive") continue;
      f.cooldown = count(f.cooldown);
      tickTrait(this, f);
      f.calmT += DT;
      // In a cell nobody sees it, and in the great vessels it is gone before anybody comes.
      f.pain = Math.max(0, f.pain - DT * lerp(MERCY.per.first, MERCY.per.last, this.late));
      const before = f.hunted;
      f.hunted = Math.max(0, f.hunted - DT * (f.where >= 0 || this.organOf(f.body) < 0 ? HUNT.inside : 1));
      if (before > 0 && f.hunted === 0) this.immune.forget(f);
      if (f.calmT > REGEN_AFTER && f.health < f.maxHealth) this.heal(f, REGEN_PER_SEC * DT);
    }
    this.infect();
    this.shots.update();
    if (this.tickNo > this.downTick) this.immune.update();
    if (this.tickNo > this.emptyTick) this.burn();
    if (this.tickNo > this.emptyTick && this.tickNo % (22 * TICK_HZ) === 0) this.emit({ e: "say", text: PATIENT_LINES[Math.floor(this.rng() * PATIENT_LINES.length)] });
    for (const f of this.fighters) f.remember(this.tickNo);
    this.checkEnd();
  }

  /** Sends somebody to a person who has been alone for a while. */
  private keepCompany(f: Fighter): void {
    if (this.fighters.some((o) => o.team !== f.team && o.life === "alive" && gap(o.body, f.body) < VISIT.near)) {
      f.aloneT = 0;
      return;
    }
    f.aloneT += GUIDE_EVERY * DT;
    const here = this.organOf(f.body);
    if (f.aloneT < VISIT.after || f.where === TUBE || here < 0 || this.fighters.some((o) => o.mind?.visiting(this.tickNo) === f)) return;
    const free = this.fighters.filter((o) => o.team !== f.team && o.mind?.free(this, o) && this.organOf(o.body) === here);
    free.sort((a, b) => gap(a.body, f.body) - gap(b.body, f.body))[0]?.mind?.send(this, f);
  }

  /** Where someone has to swim next who must get out of a burning organ or into the last circle, or who has no cell in plain sight. */
  private wayFor(f: Fighter): Way | null {
    const organ = this.organOf(f.body);
    if (f.life !== "alive" || organ < 0) return null;
    const along = (to: Way["to"], p: V3 | null): Way | null => p && { x: p.x, y: p.y, z: p.z, to };
    const status = organStatus(this.fever, organ, this.tickNo);
    if (f.goal === organ || (f.goal >= 0 && ["closing", "closed"].includes(organStatus(this.fever, f.goal, this.tickNo)))) f.goal = -1;
    if (status === "closing" || status === "closed" || f.goal >= 0) return f.where === TUBE ? null : along("blood", this.nav.guide(this.space, f.body, f.where, (s) => s.where === TUBE));
    const c = this.circle;
    if (status === "last" && this.tickNo >= this.fever.at[4] && gap(f.body, c) >= c.r * 0.8) {
      return along("zone", this.nav.guide(this.space, f.body, f.where, (s) => s.where === TISSUE && gap(s, c) < Math.max(8, c.r * 0.6), c) ?? c);
    }
    const prey = f.chasing ? this.fighters[f.marked] : undefined;
    if (prey && prey.team !== f.team && this.canBeHit(prey) && this.organOf(prey.body) === organ) {
      // Straight at whoever is in plain sight, and round whatever is in between to everybody else.
      if (canSee(f.body, { ...at(prey), where: prey.where, r: 1 }, this.space) || this.tickNo < f.blindUntil) return null;
      const near = this.nav.spots[this.nav.nearest(prey.body, prey.where)];
      const way = near && this.nav.guide(this.space, f.body, f.where, (s) => s === near, prey.body);
      // No way at all takes a hundred times as long to find out as a way.
      if (!way) f.blindUntil = this.tickNo + 2 * TICK_HZ;
      return along("foe", way ?? null);
    }
    // An air sac is walled in by vessels, so the way to the next cell may lead through one. In there it goes on.
    const passing = f.where === TUBE && f.way?.to === "cell";
    const { doomed } = this.immune;
    if (!passing && (f.where !== TISSUE || cellAhead({ space: this.space, p: f.body, eye: lensOf(f.body, f.yaw, f.pitch), yaw: f.yaw, pitch: f.pitch, taken: NOBODY, doomed, refuge: -1, hiding: false }, null, organ))) return null;
    // Whoever hides is not led to an enemy.
    const full = f.hunted > 0 ? new Set(this.fighters.filter((o) => o.team !== f.team && o.life === "alive").map((o) => o.where)) : NOBODY;
    return along("cell", this.nav.guide(this.space, f.body, f.where, (s) => s.where >= 0 && this.space.burst[s.where] === 0 && !doomed.has(s.where) && !full.has(s.where)));
  }

  receive(f: Fighter, input: Input): void {
    if (f.mind || f.life === "spore" || f.life === "dead") return;
    f.queue.push(input);
    if (f.queue.length > MAX_QUEUE) f.queue.shift();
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
    // One input comes in per tick and one is played, so what a stalled line delivers late would stay late for the rest of the match.
    if (f.queue.length > KEEP_QUEUED + 1) {
      // A button tapped meanwhile still counts.
      const late = f.queue.splice(0, f.queue.length - KEEP_QUEUED);
      f.queue[0] = { ...f.queue[0], buttons: late.reduce((all, i) => all | (i.buttons & TAPS), f.queue[0].buttons) };
    }
    if (played > 0) {
      f.idleTicks = 0;
      return;
    }
    // A silent phone still drifts with the blood; it does not hang in the stream.
    if (++f.idleTicks > NO_INPUT_GRACE) {
      f.budget = 0;
      this.play(f, { seq: f.ack, mx: 0, mz: 0, yaw: f.yaw, pitch: f.pitch, buttons: 0, seenTick: this.tickNo, target: NO_MARK });
    }
  }

  /** Ends the opening early. Nothing has happened yet, so the clock can simply jump. */
  skipIntro(): void {
    if (this.tickNo < this.downTick - TICK_HZ) this.tickNo = this.downTick - TICK_HZ;
  }
  get depth(): number {
    return clamp((this.tickNo - this.downTick) / (this.emptyTick - this.downTick), 0, 1);
  }
  private ride(f: Fighter): void {
    const p = riderAt(this.world.data.needle, this.depth, f.id);
    f.body = newBody(p.x, p.y, p.z, TISSUE);
  }
  private leaveNeedle(f: Fighter): void {
    const { needle } = this.world.data;
    const out = this.tickNo >= this.emptyTick;
    if (out) {
      const [x, y, z] = needle.to;
      const p = { x: x + (this.rng() - 0.5) * 8, y: y + (this.rng() - 0.5) * 6, z: z + (this.rng() - 0.5) * 8 };
      this.space.settle(TUBE, p, 1, 20);
      f.body = newBody(p.x, p.y, p.z, TUBE);
    } else {
      const tip = needleTip(needle, this.depth);
      const d = lookDir(f.yaw, f.pitch);
      // Sideways out of the needle, never back up into it.
      const p = { x: tip.x + d.x * (NEEDLE_R + 3), y: Math.min(tip.y, tip.y + d.y * (NEEDLE_R + 3)), z: tip.z + d.z * (NEEDLE_R + 3) };
      if (!this.space.settle(TISSUE, p, 1, 30)) {
        const spot = this.nav.spots[this.nav.nearest(p, TISSUE)];
        Object.assign(p, { x: spot.x, y: spot.y, z: spot.z });
      }
      f.body = newBody(p.x, p.y, p.z, TISSUE);
      f.body.kx = d.x * 14;
      f.body.ky = d.y * 14;
      f.body.kz = d.z * 14;
    }
    f.safeUntil = this.tickNo + BITE.safe * TICK_HZ;
    f.setLife("alive");
  }

  private play(f: Fighter, input: Input): void {
    f.yaw = input.yaw;
    f.pitch = input.pitch;
    f.seenTick = input.seenTick;
    f.marked = input.target;
    f.chasing = (input.buttons & BTN.chase) !== 0;
    if (f.life === "riding") {
      this.ride(f);
      const wants = (input.buttons & BTN.leave) !== 0 && this.tickNo > this.downTick + BITE.hold * TICK_HZ;
      if (wants || this.tickNo >= this.emptyTick) this.leaveNeedle(f);
      return;
    }
    if (f.life !== "alive") return;
    const trait = (input.buttons & BTN.trait) !== 0;
    // Hitting out ends the protection: it is for getting away, not for a free first shot.
    const struck = f.attacks;
    if (trait && !f.traitPressed && useTrait(this, f) && f.def.trait.hostile) f.safeUntil = Math.min(f.safeUntil, this.tickNo);
    f.traitPressed = trait;
    fight(this, f, (input.buttons & BTN.attack) !== 0);
    if (f.firing || f.attacks !== struck) f.safeUntil = Math.min(f.safeUntil, this.tickNo);
    const before = f.where;
    stepBody(f.body, input, this.space, this.limits(f));
    if (before !== f.where) f.reviveT = 0;
    this.take(f);
    this.wake(f);
  }

  limits(f: Fighter): Limits {
    const slow = this.tickNo < f.slowedUntil ? 0.6 : 1;
    const wrapped = f.engulfing ? 0.6 : 1;
    const coat = f.cloaked ? TRAIT.coat.speed : 1;
    return { speed: f.def.speed * slow * wrapped * coat, rooted: this.tickNo < f.rootedUntil };
  }

  // ---------- Infecting ----------

  private infect(): void {
    const inside = new Map<number, Fighter[]>();
    for (const f of this.fighters) {
      if (f.life !== "alive" || f.where < 0 || f.body.crossT > 0) continue;
      const list = inside.get(f.where);
      if (list) list.push(f);
      else inside.set(f.where, [f]);
    }
    for (const [cell, list] of inside) {
      const s = this.sick.get(cell);
      const by = s && list.includes(s.by) ? s.by : list[0];
      // With two sides in it nothing grows, and whoever is left gets the cell. A cell that went on growing was a trap door: the one who fled
      // into it was healed when it burst, and the one who had followed them in got hurt.
      const fight = list.some((f) => f.team !== by.team);
      // Under the hands of a killer T cell nothing grows either. There is still time to get out.
      const pace = fight || this.immune.doomed.has(cell) ? 0 : (1 + LEVEL.pace * by.level) * (1 + 0.5 * (list.length - 1));
      const progress = (s?.progress ?? 0) + (DT / INFECT_SECONDS) * pace;
      if (progress >= 1) this.lysis(cell, by, list);
      else this.sick.set(cell, { by, progress });
    }
    for (const [cell, s] of this.sick) {
      if (inside.has(cell)) continue;
      // Leaving for a moment does not start it over.
      s.progress -= (DT / INFECT_SECONDS) * 0.35;
      if (s.progress <= 0) this.sick.delete(cell);
    }
  }
  private open(cell: number): V3 {
    const c = this.world.data.cells[cell];
    this.space.burst[cell] = 1;
    this.sick.delete(cell);
    for (const f of this.fighters) {
      if (f.body.where !== cell && f.body.to !== cell) continue;
      if (f.body.where === cell) f.body.where = TISSUE;
      f.body.crossT = 0;
      f.body.to = f.body.where;
      if (!this.space.settle(f.body.where, f.body, 0.95, 20)) {
        const spot = this.nav.spots[this.nav.nearest(f.body, TISSUE)];
        Object.assign(f.body, { x: spot.x, y: spot.y, z: spot.z });
      }
    }
    const loose = [...this.items.values()].filter((i) => i.where === cell);
    for (const i of loose) {
      i.where = TISSUE;
      // Some cells stand in the wall of the organ. What lay in that part has to come where someone can get at it.
      if (!this.space.settle(TISSUE, i, 1.3, 20)) {
        const { x, y, z } = this.nav.spots[this.nav.nearest(i, TISSUE)];
        Object.assign(i, { x, y, z });
      }
    }
    if (loose.length > 0) this.emit({ e: "items", list: loose.map((i) => ({ ...i })) });
    this.immune.release(cell);
    for (const s of [...this.shots.list, ...this.shots.clouds]) if (s.where === cell) s.where = TISSUE;
    return { x: c.p[0], y: c.p[1], z: c.p[2] };
  }
  private lysis(cell: number, by: Fighter, inside: Fighter[]): void {
    const p = this.open(cell);
    for (const f of inside) if (f.team === by.team) this.heal(f, INFECT_HEAL);
    by.infected++;
    const level = Math.floor(strain(by.infected));
    if (level > by.level) {
      by.level = level;
      this.heal(by, LEVEL.health);
    }
    this.emit({ e: "burst", cell, by: by.id, count: by.infected });
    for (const t of this.foesNear(by, p, BURST_RADIUS + 3, TISSUE)) this.strike(t, BURST_DMG, by, "burst", this.away(p, t), 16);
    this.spill([{ kind: this.rollItem() }, { kind: this.rng() < 0.5 ? "sugar" : this.rollItem() }], p, TISSUE);
    this.immune.hear(this.organOf(by.body), NOISE.burst);
  }
  /** A killer T cell has put a sick cell down, with whoever is in it. */
  execute(cell: number): void {
    const inside = this.fighters.filter((f) => f.life === "alive" && f.where === cell);
    const p = this.open(cell);
    this.emit({ e: "burst", cell, by: null, count: 0 });
    for (const f of inside) this.strike(f, EXECUTE.dmg, null, "tcell", this.away(p, f), 12);
  }

  // ---------- Damage ----------

  heal(f: Fighter, amount: number): void {
    f.health = Math.min(f.maxHealth, f.health + amount);
  }
  hold(t: Prey, seconds: number): void {
    const until = this.tickNo + Math.round(seconds * TICK_HZ);
    if ("germ" in t) {
      if (!t.engulfing) t.rootedUntil = Math.max(t.rootedUntil, until);
    } else t.heldUntil = Math.max(t.heldUntil, until);
  }
  slow(t: Prey, seconds: number): void {
    if ("germ" in t) t.slowedUntil = this.tickNo + Math.round(seconds * TICK_HZ);
  }
  shove(t: Prey, dir: V3, speed: number): void {
    if (!("germ" in t)) return;
    t.body.kx += dir.x * speed;
    t.body.ky += dir.y * speed;
    t.body.kz += dir.z * speed;
  }

  strike(t: Prey, amount: number, by: Fighter | null, w: DeathCause, dir: V3 | null, knock: number): void {
    if (!("germ" in t)) {
      this.immune.hurt(t, amount, by, w);
      return;
    }
    const { x, y, z } = t.body;
    const ambient = w === "fever";
    // The fever hurts a little in every tick. It is told once a second, with what that second cost.
    const tell = () => {
      if (!ambient || this.tickNo % TICK_HZ === 0) this.emit({ e: "hit", by: by?.id ?? null, to: t.id, dmg: Math.max(1, Math.round(ambient ? amount * TICK_HZ : amount)), w, x, y, z });
    };
    if (t.life === "spore") {
      t.sporeHealth -= amount;
      tell();
      if (t.sporeHealth <= 0) this.finish(t);
      return;
    }
    if (t.life !== "alive") return;
    if (by?.mind) amount *= t.mind ? BOT_HITS.bots : lerp(BOT_HITS.people.first, BOT_HITS.people.last, this.late ** 2) * (t.kills === 0 ? BOT_HITS.people.novice : 1);
    if (!ambient && this.tickNo < t.safeUntil) return;
    if (t.engulfing && !ambient) {
      t.absorbed += amount;
      return;
    }
    if (!t.mind && (by ? by.mind !== null : w in IMMUNE)) {
      if (t.pain > lerp(MERCY.at.first, MERCY.at.last, this.late)) amount *= MERCY.rest;
      t.pain += amount;
    }
    const soaked = ambient ? 0 : Math.min(t.membrane, amount);
    t.membrane -= soaked;
    t.health -= amount - soaked;
    t.calmT = 0;
    if (!ambient && t.cloaked) t.traitT = 0;
    if (dir) this.shove(t, dir, knock);
    if (by) {
      t.lastHit = { by: by.id, w, tick: this.tickNo };
      t.mind?.wasHit(this, by);
    }
    tell();
    if (t.health <= 0) this.fall(t, w);
  }

  /** Out of health: become a spore if a teammate can still wake it, else die. */
  private fall(o: Fighter, w: DeathCause): void {
    o.health = 0;
    const credit = o.lastHit && this.tickNo - o.lastHit.tick < 10 * TICK_HZ ? o.lastHit.by : null;
    if (credit !== null) {
      const by = this.fighters[credit];
      by.kills++;
      // No immune system takes much notice of a prion: it is one of the body's own proteins, folded wrong.
      if (by.life === "alive") {
        by.hunted = HUNT.kill * (by.germ === "prion" ? 0.6 : 1);
        by.lostUntil = 0;
      }
      this.immune.hear(this.organOf(o.body), NOISE.kill);
    }
    const spore = this.fighters.some((m) => m !== o && m.team === o.team && m.inPlay);
    this.emit({ e: "kill", by: credit, to: o.id, w, spore });
    const loot: { kind: ItemKind; charges?: number }[] = [{ kind: "sugar" }];
    if (o.weapon) loot.push({ kind: o.weapon.id, charges: o.weapon.charges });
    if (o.level > 0) loot.push({ kind: "membrane" });
    this.spill(loot, o.body, o.where);
    o.weapon = null;
    o.traitT = 0;
    o.lunge = null;
    o.firing = false;
    o.goal = -1;
    o.way = null;
    if (spore) {
      o.setLife("spore");
      o.sporeTick = this.tickNo;
      o.sporeHealth = SPORE_HEALTH;
      o.body = newBody(o.body.x, o.body.y, o.body.z, o.where);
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
  /** Being near a teammate's spore is all it takes to wake it. */
  private wake(f: Fighter): void {
    const s = this.fighters.find((o) => o.team === f.team && o.life === "spore" && o.where === f.where && gap(o.body, f.body) < REVIVE_REACH);
    f.reviving = s !== undefined;
    if (!s) {
      f.reviveT = 0;
      return;
    }
    f.reviveT += DT;
    if (f.reviveT < REVIVE_SECONDS) return;
    f.reviveT = 0;
    s.setLife("alive");
    s.health = REVIVED_HEALTH;
    s.membrane = 0;
    s.lastHit = null;
    reset(s, this.tickNo);
    this.emit({ e: "revive", by: f.id, id: s.id });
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

  private burn(): void {
    for (const f of this.fighters) {
      if (f.life !== "alive" && f.life !== "spore") continue;
      const dps = feverDps(this.fever, this.world, f.body, this.tickNo);
      // In the vessels of an organ that has closed one is already on the way out, and the stream takes its time.
      const leaving = f.where === TUBE && this.space.shut[this.organOf(f.body)] === 1;
      if (dps > 0) this.strike(f, dps * (leaving ? FEVER.inBlood : 1) * DT, null, "fever", null, 0);
    }
  }
  get circle(): V3 & { r: number } {
    return circleAt(this.fever, this.tickNo);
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
      s.members.push({ id: f.id, name: f.name, germ: f.germ, bot: f.mind !== null, kills: f.kills, cells: f.cellsKilled, infected: f.infected });
      teams.set(f.team, s);
    }
    return [...teams.values()].sort((a, b) => a.place - b.place);
  }

  // ---------- People coming and going ----------

  takeOver(who: Omit<Entrant, "team">, nearTeam: number | null, kept: ReadonlySet<Fighter>): Fighter | null {
    const bots = this.fighters.filter((f) => f.mind && f.inPlay && !kept.has(f));
    const f = bots.find((b) => b.team === nearTeam) ?? bots[Math.floor(this.rng() * bots.length)];
    if (!f) return null;
    // The germ stays what it was: everyone nearby has already seen it.
    f.name = who.name;
    f.touch = who.touch;
    f.safeUntil = this.tickNo + BITE.safe * TICK_HZ;
    // Whatever the bot was in the middle of is over.
    f.lunge = null;
    f.rayOn = null;
    this.giveBack(f);
    return f;
  }
  giveBack(f: Fighter): void {
    const wasBot = f.mind !== null;
    f.mind = null;
    f.queue = [];
    f.ack = 0;
    // A journey belongs to whoever picked it. The page that comes back does not know of it and could never call it off.
    f.goal = -1;
    f.way = null;
    if (wasBot) this.emit({ e: "swap", id: f.id, name: f.name, germ: f.germ, tint: f.tint, bot: false });
  }
  leaveToBot(f: Fighter): void {
    f.mind = new BotMind(this.rng);
    f.queue = [];
    this.emit({ e: "swap", id: f.id, name: f.name, germ: f.germ, tint: f.tint, bot: true });
  }

  // ---------- What each client gets ----------

  /** `me` is the client's own fighter, `eyes` the one it looks through: itself, or whoever it watches. */
  view(me: Fighter | null, eyes: Fighter): Snapshot {
    const near = (p: V3) => gap(p, eyes.body) < VIEW;
    const alive = this.fighters.filter((f) => f.inPlay);
    const team = me?.team ?? eyes.team;
    return {
      tick: this.tickNo,
      teams: new Set(alive.map((f) => f.team)).size,
      alive: alive.length,
      eye: eyes.id,
      self: me && me.life !== "dead" ? this.self(me) : null,
      fighters: this.fighters.filter((f) => f.life !== "dead" && near(f.body)).map((f) => this.snap(f)),
      mates: this.fighters.filter((f) => f.team === team && f !== me && f.life !== "dead").map((f) => ({ id: f.id, life: f.life, x: f.body.x, y: f.body.y, z: f.body.z, health: (100 * f.health) / f.maxHealth })),
      immune: this.immune.snaps().filter(near),
      shots: this.shots.snaps().filter(near).slice(0, 200),
      sick: [...this.sick].filter(([cell]) => near({ x: this.world.data.cells[cell].p[0], y: this.world.data.cells[cell].p[1], z: this.world.data.cells[cell].p[2] })).slice(0, 60).map(([cell, s]) => ({ cell, by: s.by.id, progress: s.progress })),
    };
  }
  private snap(f: Fighter): FighterSnap {
    const b = f.body;
    const t = this.tickNo;
    return {
      id: f.id, life: f.life, x: b.x, y: b.y, z: b.z, where: b.where, yaw: f.yaw, pitch: f.pitch, health: f.life === "spore" ? f.sporeHealth : f.health, maxHealth: f.life === "spore" ? SPORE_HEALTH : f.maxHealth,
      membrane: f.membrane, level: f.level, weapon: f.weapon?.id ?? null, attacks: f.attacks, aim: f.rayOn && f.firing ? f.rayOn.id : 255,
      flags: (b.dashT > 0 ? FLAG.dashing : 0) | (b.crossT > 0 ? FLAG.crossing : 0) | (t < f.rootedUntil ? FLAG.rooted : 0) | (t < f.slowedUntil ? FLAG.slowed : 0) | (f.traitT > 0 || f.lunge?.cause === "trait" ? FLAG.trait : 0)
        | (t < f.safeUntil ? FLAG.safe : 0) | (f.reviving ? FLAG.reviving : 0) | (f.where >= 0 && this.sick.has(f.where) ? FLAG.infecting : 0) | (f.firing ? FLAG.firing : 0),
    };
  }
  self(f: Fighter): SelfSnap {
    const lim = this.limits(f);
    return {
      ack: f.ack, body: f.body, speed: lim.speed, rooted: lim.rooted, weapon: f.weapon, hunted: f.hunted, traitIn: f.traitCd,
      progress: f.where >= 0 ? (this.sick.get(f.where)?.progress ?? 0) : f.reviveT / REVIVE_SECONDS, way: f.life === "alive" ? f.way : null,
    };
  }
}
const at = (f: Fighter): V3 => ({ x: f.body.x, y: f.body.y, z: f.body.z });
