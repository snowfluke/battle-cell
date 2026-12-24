import { BTN, type Input } from "../shared/body.ts";
import { heldWeapon, isWeapon, WEAPONS, type Loot, type WeaponDef } from "../shared/items.ts";
import { angleDelta, clamp, forwardX, forwardZ, hypot, pick, yawTo, type Rng } from "../shared/math.ts";
import { feverAt } from "../shared/protocol.ts";
import { CELLS, DT, MAX_MEMBRANE, TICK_HZ, TRAIT } from "../shared/rules.ts";
import type { Fighter } from "./fighter.ts";
import type { Cell } from "./immune.ts";
import type { Match } from "./match.ts";
import type { Point } from "./nav.ts";

const NAMES = [
  "Sneezy Rider", "Typhoid Barry", "Flu Fighter", "Mumps Daisy", "Bad Cough Bob", "Achoo Norris", "Cough Medley", "Itchy Scratchy", "Sir Sniffles",
  "Phlegm Fatale", "Runny Dave", "Gastro Gary", "Rash Decision", "Chill Phil", "Fever Pitch", "Swab the Deck", "Snot Rocket", "Germ Warfare",
  "Septic Hank", "Lurgy Lou", "Plague Ground", "Mucus Finch", "Pox Populi", "Wheezy F", "Bile High Club", "Croup Dogg", "Hacking Cough",
  "Vomit Comet", "Ty Fuss", "Al Lergy", "Sal Monella", "Nora Virus", "Colin Fection", "Barb Iturate", "Ma Laria", "Polly O", "Anna Phylaxis", "Dee Zeese",
];
export function botName(rng: Rng, taken: Set<string>): string {
  const free = NAMES.filter((n) => !taken.has(n));
  const name = pick(rng, free.length > 0 ? free : NAMES);
  taken.add(name);
  return name;
}

const THINK_EVERY = 6;
type Plan = "roam" | "loot" | "infect" | "fight" | "cool" | "dodge" | "revive" | "feed" | "heal";

/** Drives one fighter by producing the same inputs a player would. */
export class BotMind {
  /** 0.25 clumsy to 0.95 sharp. */
  private readonly skill: number;
  private readonly jumpAt: number;
  private plan: Plan = "roam";
  private goal: Point | null = null;
  private path: Point[] = [];
  private pathGoal: Point | null = null;
  private repathAt = 0;
  private target: Fighter | null = null;
  /** An immune cell that is close enough to be the more urgent problem. */
  private cell: Cell | null = null;
  private sawTargetAt = 0;
  private lootGoal: Loot | null = null;
  private strafe = 1;
  private aimNoise = 0;
  private yaw = 0;
  private noticedNeedle = 0;
  private dodges = true;
  private stuckT = 0;
  private lastX = 0;
  private lastZ = 0;
  private readonly offset: number;

  constructor(private readonly rng: Rng) {
    this.skill = 0.25 + rng() * 0.7;
    this.jumpAt = 0.12 + rng() * 0.7;
    this.offset = Math.floor(rng() * THINK_EVERY);
  }

  wasHit(match: Match, by: Fighter): void {
    if (by.life !== "alive" || (this.target && this.rng() < 0.6)) return;
    this.target = by;
    this.sawTargetAt = match.tickNo;
  }

  think(match: Match, me: Fighter): Input {
    const input: Input = { seq: 0, mx: 0, mz: 0, yaw: this.yaw, pitch: 0, buttons: 0, slot: me.inv.active, seenTick: match.tickNo, alt: false };
    if (me.life === "riding") {
      if (match.tickNo > match.rideTicks * this.jumpAt) input.buttons |= BTN.jump;
      return input;
    }
    if (me.life === "falling") {
      this.goal ??= match.nav.randomIn(this.rng, me.body.x, me.body.z, 70);
      if (this.goal) this.walkStraight(input, me, this.goal);
      return input;
    }
    if ((match.tickNo + this.offset) % THINK_EVERY === 0) this.decide(match, me);
    input.slot = this.chooseSlot(me);
    switch (this.plan) {
      case "fight":
        this.fight(match, me, input);
        break;
      case "revive":
        if (match.sporeNear(me)) input.buttons |= BTN.use;
        else this.follow(match, me, input);
        break;
      case "infect":
        if (match.cellNear(me) !== null) input.buttons |= BTN.use;
        else this.follow(match, me, input);
        break;
      case "feed":
        input.buttons |= BTN.use;
        break;
      case "heal":
        input.buttons |= BTN.heal;
        this.follow(match, me, input);
        break;
      case "loot":
        this.follow(match, me, input);
        if (this.lootGoal && hypot(this.lootGoal.x - me.body.x, this.lootGoal.z - me.body.z) < 2 && this.rng() < 0.2) input.buttons |= BTN.use;
        break;
      default:
        this.follow(match, me, input);
    }
    this.useTrait(match, me, input);
    return input;
  }

  // ---------- Deciding ----------

  private decide(match: Match, me: Fighter): void {
    const { x, z } = me.body;
    const { fever, tickNo, nav } = match;
    if (this.target && (this.target.life !== "alive" || hypot(this.target.body.x - x, this.target.body.z - z) > 42)) this.target = null;

    const { needle } = fever;
    if (needle && fever.needleNear(x, z, 1)) {
      if (this.noticedNeedle !== needle.hitTick) {
        this.noticedNeedle = needle.hitTick;
        this.dodges = this.rng() < 0.3 + this.skill * 0.5;
      }
      if (this.dodges) {
        const d = hypot(x - needle.x, z - needle.z) || 1;
        const out = { x: needle.x + ((x - needle.x) / d) * 16, z: needle.z + ((z - needle.z) / d) * 16 };
        this.setPlan("dodge", nav.walkable(out.x, out.z) ? out : nav.randomIn(this.rng, out.x, out.z, 12));
        return;
      }
    }
    this.cell = this.nearCell(match, me);

    const now = feverAt(fever.state, tickNo);
    const next = { x: fever.state.x1, z: fever.state.z1, r: fever.state.r1 };
    const outNow = hypot(x - now.x, z - now.z) > now.r - 3;
    const outSoon = hypot(x - next.x, z - next.z) > next.r && fever.state.startTick - tickNo < (6 + this.skill * 12) * TICK_HZ;
    if (outNow || (outSoon && !this.target)) {
      if (this.plan !== "cool" || !this.goal || hypot(this.goal.x - next.x, this.goal.z - next.z) > next.r + 1) {
        this.setPlan("cool", nav.randomIn(this.rng, next.x, next.z, Math.max(2, next.r * 0.7)));
      }
      return;
    }

    const spore = match.fighters.find((f) => f.life === "spore" && f.team === me.team && hypot(f.body.x - x, f.body.z - z) < 60);
    const threat = this.findTarget(match, me);
    if (spore && (!threat || hypot(threat.body.x - x, threat.body.z - z) > 14)) {
      this.setPlan("revive", spore.body);
      return;
    }
    const near = threat ? hypot(threat.body.x - x, threat.body.z - z) : Infinity;
    if (me.health < 45 && me.inv.sugar > 0 && near > 9) {
      this.setPlan("heal", threat ? this.awayFrom(match, me, threat.body) : { x, z });
      return;
    }
    // Attacking would give a cloaked parasite away. The point is to be somewhere else when it wears off.
    if (me.cloaked && (threat || this.cell)) {
      this.setPlan("roam", this.awayFrom(match, me, threat ? threat.body : (this.cell as Cell)));
      return;
    }
    if (threat && me.health < 32 && near > 5) {
      this.setPlan("roam", this.awayFrom(match, me, threat.body));
      return;
    }
    // A macrophage is slow. Walking away beats trading blows with it, unless the bot can throw things.
    const armed = WEAPONS[heldWeapon(me.inv).id].kind !== "melee";
    if (this.cell?.kind === "macrophage" && !threat && (me.health < 65 || !armed)) {
      this.setPlan("roam", this.awayFrom(match, me, this.cell));
      return;
    }
    if (threat || this.cell) {
      this.setPlan("fight", threat ? threat.body : this.cell);
      return;
    }
    if (me.health < 60 && !this.cell && near > 26 && match.canFeed(me)) {
      this.setPlan("feed", null);
      return;
    }
    const body = this.findCell(match, me);
    if (body) {
      this.setPlan("infect", body);
      return;
    }
    const item = this.findLoot(match, me);
    if (item) {
      this.lootGoal = item;
      this.setPlan("loot", item);
      return;
    }
    const leader = this.leader(match, me);
    if (leader && hypot(leader.body.x - x, leader.body.z - z) > 11) {
      this.setPlan("roam", { x: leader.body.x + (this.rng() - 0.5) * 8, z: leader.body.z + (this.rng() - 0.5) * 8 });
      return;
    }
    if (this.plan !== "roam" || !this.goal || hypot(this.goal.x - x, this.goal.z - z) < 4) {
      this.setPlan("roam", nav.randomIn(this.rng, next.x, next.z, Math.max(5, next.r * 0.9)));
    }
  }

  private setPlan(plan: Plan, goal: Point | null): void {
    this.plan = plan;
    this.goal = goal;
  }

  /** People lead; a bot follows a human teammate first, else the lowest id. */
  private leader(match: Match, me: Fighter): Fighter | null {
    const mates = match.fighters.filter((f) => f.team === me.team && f.life === "alive");
    const lead = mates.find((f) => !f.mind) ?? mates[0];
    return lead && lead !== me ? lead : null;
  }

  /**
   * How far away a bot will pick a fight. Short after landing, so people get time to loot, and
   * longer as the circle closes, so the end is not a hiding contest.
   */
  private temper(match: Match): number {
    const seconds = (match.tickNo - match.rideTicks) / TICK_HZ;
    return 3.5 + clamp((seconds - 50) / 170, 0, 1) * 28 + this.skill * 3;
  }

  private nearCell(match: Match, me: Fighter): Cell | null {
    let best: Cell | null = null;
    let bestD = 9;
    for (const c of match.immune.cells) {
      if (c.team === me.team || (c.target !== me && c.kind !== "twin")) continue;
      const d = hypot(c.x - me.body.x, c.z - me.body.z) - CELLS[c.kind].r;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }
  /** A healthy cell worth the walk: closer when the bot still has an empty hand. */
  private findCell(match: Match, me: Fighter): Point | null {
    let best: Point | null = null;
    let bestD = me.inv.slots.includes(null) ? 34 : 13;
    match.arena.hostCells.forEach((c, i) => {
      const d = hypot(c.x - me.body.x, c.z - me.body.z);
      if (d < bestD && !match.infected.has(i)) {
        bestD = d;
        best = c;
      }
    });
    return best;
  }

  private useTrait(match: Match, me: Fighter, input: Input): void {
    if (me.traitCd > 0 || me.traitT > 0 || this.rng() > 0.03 + this.skill * 0.05) return;
    const d = this.target ? hypot(this.target.body.x - me.body.x, this.target.body.z - me.body.z) : Infinity;
    const cell = this.cell !== null;
    const hurt = me.health < me.traits.health * 0.5;
    const now = {
      virus: d > 3 && d < 8,
      bacterium: d < 14 || cell,
      fungus: d < TRAIT.sprout.radius - 1,
      amoeba: hurt && (d < 12 || cell),
      parasite: hurt && (d < 16 || cell),
      prion: d < 20 || cell,
    }[me.germ];
    if (now) input.buttons |= BTN.trait;
  }

  private findTarget(match: Match, me: Fighter): Fighter | null {
    const { x, y, z } = me.body;
    let best: Fighter | null = null;
    let bestScore = this.temper(match);
    for (const f of match.fighters) {
      if (f.team === me.team || f.life !== "alive" || f.cloaked) continue;
      const d = hypot(f.body.x - x, f.body.z - z);
      const score = d + Math.abs(f.body.y - y) * 2 + f.health * 0.05 - (f === this.target ? 9 : 0);
      if (score >= bestScore || !match.arena.lineClear(x, y + 1.2, z, f.body.x, f.body.y + 1.2, f.body.z)) continue;
      bestScore = score;
      best = f;
    }
    if (best && best !== this.target) this.sawTargetAt = match.tickNo;
    this.target = best;
    return best;
  }

  private findLoot(match: Match, me: Fighter): Loot | null {
    const { x, y, z } = me.body;
    const { inv } = me;
    const empty = inv.slots.filter((s) => s === null).length;
    let best: Loot | null = null;
    let bestD = 46;
    for (const item of match.loot.values()) {
      let want: number;
      if (isWeapon(item.kind)) {
        const worst = Math.min(...inv.slots.map((s) => s?.tier ?? -1));
        want = empty > 0 ? 1.7 : item.tier > worst && !inv.slots.some((s) => s?.id === item.kind) ? 0.7 : 0;
      } else if (item.kind === "sugar") want = inv.sugar < 3 ? 1 : 0;
      else if (item.kind === "membrane") want = me.membrane < MAX_MEMBRANE ? 1 : 0;
      else want = inv[item.kind] < 2 ? 0.7 : 0;
      if (want === 0 || Math.abs(item.y - match.arena.groundAt(item.x, item.z)) > 1.2 || !match.nav.walkable(item.x, item.z)) continue;
      const d = (hypot(item.x - x, item.z - z) + Math.abs(item.y - y)) / want;
      if (d < bestD) {
        bestD = d;
        best = item;
      }
    }
    return best;
  }

  private awayFrom(match: Match, me: Fighter, threat: Point): Point {
    const dx = me.body.x - threat.x;
    const dz = me.body.z - threat.z;
    const l = hypot(dx, dz) || 1;
    const p = { x: me.body.x + (dx / l) * 16, z: me.body.z + (dz / l) * 16 };
    return match.nav.walkable(p.x, p.z) ? p : (match.nav.randomIn(this.rng, p.x, p.z, 14) ?? me.body);
  }

  private chooseSlot(me: Fighter): 0 | 1 | 2 {
    const { slots } = me.inv;
    if (!slots[0] && !slots[1]) return 2;
    const d = this.target ? hypot(this.target.body.x - me.body.x, this.target.body.z - me.body.z) : 12;
    const score = (i: 0 | 1) => {
      const s = slots[i];
      if (!s) return -1;
      if (s.id === "antibody" && me.boomerangOut) return 0.1;
      return s.tier * 0.3 + (WEAPONS[s.id].kind === "melee" ? (d < 6 ? 2 : 0.5) : d < 6 ? 1 : 2);
    };
    const [a, b] = [score(0), score(1)];
    // Stay with the current weapon unless the other is clearly better, or bots flicker between slots.
    if (me.inv.active === 0 && a >= b - 0.4 && a > 0) return 0;
    if (me.inv.active === 1 && b >= a - 0.4 && b > 0) return 1;
    return a >= b ? 0 : 1;
  }

  // ---------- Doing ----------

  private fight(match: Match, me: Fighter, input: Input): void {
    const { x, y, z } = me.body;
    const t = this.quarry(me);
    if (!t) return;
    const dx = t.x - x;
    const dz = t.z - z;
    const d = hypot(dx, dz) || 1;
    const def: WeaponDef = WEAPONS[heldWeapon(me.inv).id];
    if (this.rng() < 0.04) this.strafe = -this.strafe;
    if (this.rng() < 0.12) this.aimNoise = (this.rng() - 0.5) * (1.15 - this.skill) * 0.6;

    const lead = def.kind === "melee" ? 0 : clamp(d / def.speed, 0, 1) * this.skill;
    const aimX = dx + t.vx * lead;
    const aimZ = dz + t.vz * lead;
    this.turn(yawTo(aimX, aimZ) + this.aimNoise, 0.2 + this.skill * 0.25);
    input.yaw = this.yaw;
    const rise = t.y - y;
    if (def.kind === "glob") input.pitch = clamp(this.lob(d, rise, def.speed, def.gravity) - 0.16, -1.2, 1);
    else input.pitch = Math.atan2(rise - 0.1, d);

    const melee = def.kind === "melee";
    const want = melee ? def.range * 0.7 : def.kind === "swarm" ? 12 : def.kind === "boomerang" ? 13 : 15;
    const reach = melee ? def.range : def.kind === "glob" ? 27 : def.kind === "disc" ? 34 : 24;
    const ready = match.tickNo - this.sawTargetAt > (0.65 - this.skill * 0.45) * TICK_HZ;
    const aimed = Math.abs(angleDelta(this.yaw, yawTo(aimX, aimZ) + this.aimNoise)) < 0.25;
    if (ready && aimed && d < reach && Math.abs(rise) < (melee ? 2.2 : 12) && this.rng() < 0.035 + this.skill * 0.09) input.buttons |= BTN.attack;

    const blocked = !match.arena.lineClear(x, y + 1, z, t.x, t.y + 1, t.z);
    if (blocked || d > want + 7) {
      const yaw = this.yaw;
      this.goal = t;
      this.follow(match, me, input);
      if (!blocked) this.faceKeeping(input, yaw);
      return;
    }
    const forward = clamp((d - want) * 0.5, -0.8, 1);
    input.mz = forward;
    input.mx = this.strafe * (melee ? 0.45 : 0.8);
    if (!this.safeStep(match, me, input)) this.strafe = -this.strafe;
    if (this.rng() < 0.012 + (melee ? 0.008 : 0)) input.buttons |= BTN.jump;
    if (melee && d > want + 2.5 && d < 10 && this.rng() < 0.05 * this.skill) input.buttons |= BTN.dash;
    if (me.inv.clot > 0 && d > 6 && d < 18 && this.rng() < 0.012) {
      input.alt = true;
      input.buttons |= BTN.throw;
    } else if (me.inv.histamine > 0 && d > 12 && d < 22 && this.rng() < 0.008) input.buttons |= BTN.throw;
  }

  /** Who to hit now: the germ in sight, unless an immune cell is already on top of the bot. */
  private quarry(me: Fighter): { x: number; y: number; z: number; vx: number; vz: number } | null {
    const { cell, target } = this;
    const d = target ? hypot(target.body.x - me.body.x, target.body.z - me.body.z) : Infinity;
    if (cell && cell.health > 0 && hypot(cell.x - me.body.x, cell.z - me.body.z) < d) return { x: cell.x, y: cell.y, z: cell.z, vx: 0, vz: 0 };
    return target ? target.body : null;
  }

  /** Launch angle that drops a glob on a point `d` away and `rise` up. */
  private lob(d: number, rise: number, speed: number, g: number): number {
    const s2 = speed * speed;
    const disc = s2 * s2 - g * (g * d * d + 2 * rise * s2);
    return disc < 0 ? 0.75 : Math.atan((s2 - Math.sqrt(disc)) / (g * d));
  }

  private safeStep(match: Match, me: Fighter, input: Input): boolean {
    const wx = forwardX(input.yaw) * input.mz - forwardZ(input.yaw) * input.mx;
    const wz = forwardZ(input.yaw) * input.mz + forwardX(input.yaw) * input.mx;
    if (match.nav.walkable(me.body.x + wx * 2.5, me.body.z + wz * 2.5)) return true;
    input.mx = -input.mx;
    return false;
  }

  /** Keeps the walking direction but looks along `yaw`. */
  private faceKeeping(input: Input, yaw: number): void {
    const wx = forwardX(input.yaw) * input.mz;
    const wz = forwardZ(input.yaw) * input.mz;
    input.yaw = this.yaw = yaw;
    input.mz = wx * forwardX(yaw) + wz * forwardZ(yaw);
    input.mx = -wx * forwardZ(yaw) + wz * forwardX(yaw);
  }

  private turn(to: number, rate: number): void {
    this.yaw += angleDelta(this.yaw, to) * rate;
  }

  private walkStraight(input: Input, me: Fighter, to: Point): number {
    const dx = to.x - me.body.x;
    const dz = to.z - me.body.z;
    this.turn(yawTo(dx, dz), 0.35);
    input.yaw = this.yaw;
    const d = hypot(dx, dz);
    input.mz = d < 0.8 ? 0 : 1;
    return d;
  }

  /** Walks the path to the goal, planning again when the goal moves or it gets stuck. */
  private follow(match: Match, me: Fighter, input: Input): void {
    const { goal } = this;
    if (!goal) return;
    const { x, z } = me.body;
    if (hypot(goal.x - x, goal.z - z) < 1.2) return;
    const moved = !this.pathGoal || hypot(this.pathGoal.x - goal.x, this.pathGoal.z - goal.z) > 5;
    const stuck = this.stuckT > 0.7;
    if (((this.path.length === 0 || moved) && match.tickNo >= this.repathAt) || stuck) {
      this.path = match.nav.path(me.body, goal);
      this.pathGoal = { x: goal.x, z: goal.z };
      this.repathAt = match.tickNo + 20 + Math.floor(this.rng() * 20);
      if (stuck) {
        input.buttons |= BTN.jump;
        this.stuckT = 0;
      }
    }
    if (this.path.length > 0 && hypot(this.path[0].x - x, this.path[0].z - z) < 1.6) this.path.shift();
    const hurry = this.plan === "dodge" || this.plan === "cool";
    this.walkStraight(input, me, this.path[0] ?? goal);
    if (hurry && this.rng() < 0.03 + this.skill * 0.05) input.buttons |= BTN.dash;
    this.stuckT = hypot(x - this.lastX, z - this.lastZ) < 2 * DT ? this.stuckT + DT : Math.max(0, this.stuckT - DT);
    this.lastX = x;
    this.lastZ = z;
    if (me.body.climbing && this.stuckT > 0.3) input.buttons |= BTN.jump;
  }
}
