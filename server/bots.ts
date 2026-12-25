import { NO_MARK, canSee } from "../shared/aim.ts";
import { BTN, swimKeys, type Input } from "../shared/body.ts";
import { feverDps, organStatus } from "../shared/fever.ts";
import { WEAPONS, isWeapon, takes, type Item } from "../shared/items.ts";
import { angleDelta, clamp, gap, len3, pitchOf, yawOf, type Rng, type V3 } from "../shared/math.ts";
import { BOT_CROWD, DT, FEVER, MAX_MEMBRANE, TICK_HZ, TRAIT, VISIT } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE, type Where } from "../shared/world.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";

export const BOT_NAMES = [
  "Sneezy Rider", "Typhoid Barry", "Flu Fighter", "Mumps Daisy", "Bad Cough Bob", "Achoo Norris", "Cough Medley", "Sir Sniffles", "Germy Clarkson", "Colin Fever",
  "Petri Dishy", "Sick Jagger", "Ill Smith", "Pox Populi", "Rash Decision", "Miss Phlegm", "Snot Reynolds", "Vomit Kermit", "Fever Pitch", "Spore Losers",
  "Mould Trafford", "Viral Lynn", "Patient Hero", "Lurgy Bergman", "Infecto Patronum", "Hacking Cough", "Wheezy Jet", "Shingle Bells",
];

type Plan =
  | { do: "roam"; goal: number }
  | { do: "travel"; organ: number; goal: number }
  | { do: "infect"; cell: number; goal: number }
  | { do: "take"; item: Item; goal: number }
  | { do: "wake"; mate: Fighter; goal: number }
  | { do: "visit"; person: Fighter; goal: number }
  | { do: "hide"; goal: number };

/** Middle of the loop of great vessels. */
const LOOP_Z = 600;
/** Seconds for which a hit by a person keeps a bot from going about its business. */
const PINNED = 1.5;
/** How near each germ likes to fight. */
const DISTANCE = { shots: 17, cloud: 8, lash: 8, lunge: 9, beam: 14 } as const;

/** Plays one germ through the same inputs a person has. */
export class BotMind {
  private plan: Plan | null = null;
  private path: number[] = [];
  private planT = 0;
  private foe: Fighter | null = null;
  private seenT = 0;
  /** Seconds before it reacts to a new enemy. */
  private react = 0;
  private yaw = 0;
  private pitch = 0;
  private strafeT = 0;
  private sx = 0;
  private sy = 0;
  private burst = 0;
  private rest = 0;
  private stuckT = 0;
  private last: V3 = { x: 0, y: 0, z: 0 };
  private dodgeT = 0;
  private dodge: V3 = { x: 0, y: 0, z: 0 };
  private readonly skill: number;
  /** When it leaves the needle, as a share of the way down. Above 1 it stays in and goes into the blood. */
  private readonly leaveAt: number;
  private readonly wander: number;

  constructor(private readonly rng: Rng) {
    this.skill = 0.25 + rng() * 0.75;
    this.leaveAt = 0.3 + rng() * 1.5;
    this.wander = rng();
    this.yaw = rng() * 6.28;
  }

  /** Whom it is fighting. */
  get after(): Fighter | null {
    return this.foe;
  }
  /** The person it has been sent to. */
  private host: Fighter | null = null;
  private visitUntil = 0;
  /** Whom it is on its way to, or keeps company. */
  visiting(tick: number): Fighter | null {
    return this.host && this.visitUntil > tick ? this.host : null;
  }
  /** Whether it has nothing better to do than to visit somebody. */
  free(match: Match, f: Fighter): boolean {
    return f.life === "alive" && f.where !== TUBE && this.foe === null && this.visiting(match.tickNo) === null && this.plan?.do !== "hide" && this.plan?.do !== "travel" && f.health > f.maxHealth * 0.6;
  }
  send(match: Match, host: Fighter): void {
    this.host = host;
    // The way there takes its time as well.
    this.visitUntil = match.tickNo + (VISIT.stay + 10) * TICK_HZ;
    this.planT = 0;
  }
  wasHit(match: Match, by: Fighter): void {
    if (this.foe || match.quiet) return;
    this.foe = by;
    this.seenT = 0;
    this.react = 0.25 + (1 - this.skill) * 0.5;
  }

  think(match: Match, f: Fighter): Input {
    if (f.life === "riding") {
      this.yaw += DT * 0.4;
      return this.input(match, 0, 0, 0, match.depth > this.leaveAt ? BTN.leave : 0);
    }
    this.planT -= DT;
    this.watch(match, f);
    if ((this.planT <= 0 || !this.plan || this.done(match, f)) && match.searches > 0) {
      match.searches--;
      this.choose(match, f);
    }
    this.unstick(f);

    const hunter = this.hunter(match, f);
    if (hunter) return this.fightFoe(match, f, hunter);

    let buttons = 0;
    if (this.foe && this.react <= 0) {
      const p = this.foe.body;
      const seen = this.foe.where === f.where && this.seenT < 0.3;
      if (seen && !this.fleeing(match, f) && !this.leaving(match, f)) return this.fightFoe(match, f, this.foe);
      if (seen && f.body.dashCd === 0 && gap(p, f.body) < 14) buttons |= BTN.dash;
    }
    if (this.useTraitNow(match, f)) buttons |= BTN.trait;
    const goal = this.steer(match, f);
    if (!goal) return this.input(match, 0, 0, 0, buttons);
    const dx = goal.x - f.body.x;
    const dy = goal.y - f.body.y;
    const dz = goal.z - f.body.z;
    const d = len3(dx, dy, dz) || 1;
    if (d > 0.6) this.turn(yawOf(dx, dz), pitchOf(dx, dy, dz), 9);
    if (this.through(match, f)) buttons |= BTN.act;
    if (this.plan?.do === "travel" && d > 25 && f.where === TISSUE && f.body.dashCd === 0 && this.rng() < 0.02) buttons |= BTN.dash;
    return this.input(match, dx / d, dy / d, dz / d, buttons);
  }

  /**
   * The person who has just hit this bot. As long as they do, it stays and faces them, in the open. A target that slips into a cell or a vessel
   * with its last bit of health is what made people say that killing is hard.
   */
  hunter(match: Match, f: Fighter): Fighter | null {
    const hit = f.lastHit;
    if (!hit || match.tickNo - hit.tick > PINNED * TICK_HZ || f.where === TUBE) return null;
    const by = match.fighters[hit.by];
    return !by.mind && by.life === "alive" && !by.cloaked && by.where === f.where && gap(by.body, f.body) < 45 && !this.leaving(match, f) ? by : null;
  }

  private input(match: Match, dx: number, dy: number, dz: number, buttons: number): Input {
    if (this.dodgeT > 0) {
      dx = this.dodge.x;
      dy = this.dodge.y;
      dz = this.dodge.z;
    }
    const k = swimKeys(dx, dy, dz, this.yaw, this.pitch);
    return { seq: 0, mx: k.mx, mz: k.mz, yaw: this.yaw, pitch: this.pitch, buttons: buttons | (k.up > 0.3 ? BTN.up : k.up < -0.3 ? BTN.down : 0), seenTick: match.tickNo, target: NO_MARK };
  }
  private turn(yaw: number, pitch: number, rate: number): void {
    const k = Math.min(1, rate * DT);
    this.yaw += angleDelta(this.yaw, yaw) * k;
    this.pitch = clamp(this.pitch + (pitch - this.pitch) * k, -1.3, 1.3);
  }

  // ---------- Seeing ----------

  private watch(match: Match, f: Fighter): void {
    this.react = Math.max(0, this.react - DT);
    if (this.foe) {
      const o = this.foe;
      this.seenT += DT;
      if (o.life !== "alive" || o.cloaked || this.seenT > 3 || gap(o.body, f.body) > 62) this.foe = null;
      else if ((match.tickNo + f.id) % 4 === 0 && o.where === f.where && canSee(f.body, { x: o.body.x, y: o.body.y, z: o.body.z, where: o.where, r: 1 }, match.space)) this.seenT = 0;
    }
    if ((match.tickNo + f.id) % 9 !== 0 || match.quiet) return;
    let best: Fighter | null = null;
    let bestD = 24 + this.skill * 22;
    for (const o of match.fighters) {
      if (o.team === f.team || o.where !== f.where || !match.canBeHit(o) || o.life !== "alive" || o.cloaked) continue;
      // People are not picked out of a crowd: bots prefer each other a little.
      const d = gap(o.body, f.body) * (o.mind ? 1 : 1.25);
      // A person who has their hands full is left to those who are already at it.
      const full = !o.mind && o !== this.foe && match.fighters.filter((x) => x.mind?.after === o && x.life === "alive").length >= BOT_CROWD[Math.min(2, match.closed >> 1)];
      if (d < bestD && !full && canSee(f.body, { x: o.body.x, y: o.body.y, z: o.body.z, where: o.where, r: 1 }, match.space)) {
        best = o;
        bestD = d;
      }
    }
    if (!best || best === this.foe) return;
    if (!this.foe) this.react = 0.35 + (1 - this.skill) * 0.7;
    this.foe = best;
    this.seenT = 0;
  }
  private fleeing(match: Match, f: Fighter): boolean {
    if (this.plan?.do === "hide") return true;
    // The clumsy ones notice too late that they are losing, and that is what makes them prey.
    return f.health + f.membrane < f.maxHealth * (0.1 + this.skill * 0.18) || feverDps(match.fever, match.world, f.body, match.tickNo) > 0;
  }

  /** On the way out of a closing organ, or in the great vessels: whoever stops to fight there misses the exit. */
  private leaving(match: Match, f: Fighter): boolean {
    if (this.plan?.do !== "travel") return false;
    const here = match.organOf(f.body);
    return here < 0 || (here !== match.fever.order[4] && match.fever.at[match.fever.order.indexOf(here)] - match.tickNo < (FEVER.warn - 2) * TICK_HZ);
  }

  private fightFoe(match: Match, f: Fighter, o: Fighter): Input {
    const p = o.body;
    const b = f.body;
    const dx = p.x - b.x;
    const dy = p.y - b.y;
    const dz = p.z - b.z;
    const d = len3(dx, dy, dz) || 1;
    // Aim lags behind a moving target and wanders, more so for the clumsy ones.
    const sway = (1 - this.skill) * 0.16;
    this.turn(yawOf(dx, dz) + Math.sin(match.tickNo * 0.07 + this.wander * 40) * sway, pitchOf(dx, dy, dz) + Math.cos(match.tickNo * 0.09 + this.wander * 30) * sway * 0.6, 5 + this.skill * 6);
    this.strafeT -= DT;
    if (this.strafeT <= 0) {
      this.strafeT = 0.6 + this.rng() * 1.1;
      this.sx = this.rng() * 2 - 1;
      this.sy = (this.rng() * 2 - 1) * 0.7;
    }
    const like = f.weapon ? WEAPONS[f.weapon.id].range * 0.5 : DISTANCE[f.def.attack.kind];
    const push = clamp((d - like) / 5, -1, 1);
    const side = { x: -dz / d, z: dx / d };
    const mx = (dx / d) * push + side.x * this.sx * 0.8;
    const my = (dy / d) * push + this.sy * 0.7;
    const mz = (dz / d) * push + side.z * this.sx * 0.8;
    const range = f.weapon ? WEAPONS[f.weapon.id].range : f.def.attack.range;
    this.burst -= DT;
    if (this.burst < -this.rest) {
      this.burst = 0.9 + this.rng() * 1.6;
      this.rest = (1 - this.skill) * 0.9 + 0.15;
    }
    const aimed = Math.abs(angleDelta(this.yaw, yawOf(dx, dz))) < 0.5;
    // In the quiet start nobody hits back at people yet.
    const mayHit = !(match.quiet && !o.mind);
    let buttons = d < range && aimed && this.burst > 0 && mayHit ? BTN.attack : 0;
    if (mayHit && this.useTraitNow(match, f)) buttons |= BTN.trait;
    if (b.dashCd === 0 && (d > range * 0.9 || f.calmT < 0.2) && this.rng() < 0.015 + this.skill * 0.03) buttons |= BTN.dash;
    return this.input(match, mx, my, mz, buttons);
  }

  private useTraitNow(match: Match, f: Fighter): boolean {
    if (f.traitCd > 0 || this.rng() > 0.02 + this.skill * 0.06) return false;
    const o = this.foe;
    const d = o && o.where === f.where && this.seenT < 0.4 ? gap(o.body, f.body) : 1e9;
    switch (f.germ) {
      case "virus": return d < TRAIT.inject.reach * 0.8;
      case "bacterium": return d < 30;
      case "fungus": return d < TRAIT.sprout.radius * 0.85;
      case "amoeba": return d < 25 && f.calmT < 0.5;
      case "parasite": return f.health < f.maxHealth * 0.55 && f.calmT < 1.5;
      case "prion": return match.immune.cells.some((c) => c.team !== f.team && c.kind !== "twin" && c.mood !== "calm" && gap(c, f.body) < TRAIT.convert.reach);
    }
  }

  // ---------- Deciding ----------

  private done(match: Match, f: Fighter): boolean {
    const p = this.plan;
    if (!p) return true;
    switch (p.do) {
      case "infect": return match.space.burst[p.cell] === 1;
      case "take": return !match.items.has(p.item.id);
      case "wake": return p.mate.life !== "spore";
      case "travel": return match.organOf(f.body) === p.organ && f.where !== TUBE;
      // At the end of the way it waits for them to come out of their cell, and goes after them when they move on.
      case "visit": return this.visiting(match.tickNo) !== p.person || !this.atHome(match, f, p.person) || (this.path.length === 0 && gap(p.person.body, f.body) > 24);
      default: return this.path.length === 0;
    }
  }

  /** Somebody who can be visited: in the same organ, not in the blood, and not where it burns. */
  private atHome(match: Match, f: Fighter, o: Fighter): boolean {
    return o.life === "alive" && o.where !== TUBE && match.organOf(o.body) === match.organOf(f.body) && feverDps(match.fever, match.world, o.body, match.tickNo) === 0;
  }

  private choose(match: Match, f: Fighter): void {
    this.planT = 5 + this.rng() * 4;
    const { nav, fever, tickNo } = match;
    const here = match.organOf(f.body);
    const status = here >= 0 ? organStatus(fever, here, tickNo) : null;
    const last = fever.order[fever.order.length - 1];
    const mate = match.fighters.find((o) => o.team === f.team && o.life === "spore" && match.organOf(o.body) === here);
    if (mate && this.go(match, f, { do: "wake", mate, goal: nav.nearest(mate.body, mate.where) })) return;

    const burning = feverDps(fever, match.world, f.body, tickNo) > 0;
    const left = here >= 0 && here !== last ? (fever.at[fever.order.indexOf(here)] - tickNo) / TICK_HZ : Infinity;
    if (here < 0 || status === "closed" || (status === "closing" && left < FEVER.warn - 6 + this.wander * 9 + match.world.data.organs[here].wall * 6) || (this.plan === null && f.where === TUBE && this.leaveAt > 1)) {
      // Somewhere that stays open for a while; often the last one, sometimes wherever.
      const open = ORGANS.map((_, i) => i).filter((i) => i !== here && (i === last || (fever.at[fever.order.indexOf(i)] - tickNo) / TICK_HZ > 58));
      // Once only one will be left there is no point in going anywhere else.
      const late = tickNo > fever.at[2] - 34 * TICK_HZ;
      const organ = late || open.length === 0 ? last : open[Math.floor(this.rng() * open.length)];
      const goal = nav.random(nav.tissue[organ], this.rng);
      this.planT = 30;
      if (this.go(match, f, { do: "travel", organ, goal: nav.nearest(goal, TISSUE) })) return;
    }
    if (here === last && tickNo > fever.at[4] - 8 * TICK_HZ) {
      const c = match.circle;
      if (burning || gap(c, f.body) > c.r * 0.75) {
        const spots = nav.tissue[last].filter((id) => gap(nav.spots[id], c) < Math.max(10, c.r * 0.6));
        if (spots.length > 0 && this.go(match, f, { do: "roam", goal: spots[Math.floor(this.rng() * spots.length)] })) return;
      }
    }

    const weak = f.health < f.maxHealth * 0.5;
    const threat = this.foe !== null && this.seenT < 1.5;
    const near = (p: V3) => gap(p, f.body);
    const host = this.visiting(tickNo);
    if (host && !weak && !threat && this.atHome(match, f, host) && this.go(match, f, { do: "visit", person: host, goal: nav.nearest(host.body, TISSUE) })) return;
    this.host = null;
    if (!threat || weak) {
      let item: Item | null = null;
      let worth = 0;
      for (const i of match.items.values()) {
        const d = near(i);
        if (d > 45 || i.where !== TISSUE || !takes(f, i)) continue;
        const w = (isWeapon(i.kind) ? (f.weapon ? 0.3 : 1.6) : i.kind === "sugar" ? (weak ? 2.4 : 0) : f.membrane < MAX_MEMBRANE - 15 ? 1.2 : 0) / (8 + d);
        if (w > worth) {
          worth = w;
          item = i;
        }
      }
      if (item && this.rng() < 0.75 && this.go(match, f, { do: "take", item, goal: nav.nearest(item, TISSUE) })) return;
    }
    // A cell is food, a shelter and a level.
    if (f.level < 5 || weak || threat) {
      let cell = -1;
      let best = threat ? 26 : 52;
      for (const [c, id] of nav.cellSpot) {
        const s = nav.spots[id];
        const d = near(s) * (0.8 + this.rng() * 0.4);
        if (d >= best || match.space.burst[c] || s.organ !== here || (match.sick.has(c) && match.sick.get(c)?.by.team !== f.team)) continue;
        best = d;
        cell = c;
      }
      if (cell >= 0 && (weak || this.rng() < 0.8) && this.go(match, f, { do: "infect", cell, goal: nav.cellSpot.get(cell) as number })) return;
    }
    const roam = nav.random(nav.tissue[here < 0 ? last : here], this.rng);
    if (!this.go(match, f, { do: "roam", goal: nav.nearest(roam, TISSUE) })) {
      this.plan = null;
      this.planT = 0.5;
    }
  }

  private go(match: Match, f: Fighter, plan: Plan): boolean {
    const { nav } = match;
    if (!nav.spots[plan.goal]) return false;
    const path = nav.travel(nav.nearest(f.body, f.where), plan.goal, (id) => {
      const s = nav.spots[id];
      // A burst cell is a hole: the way through it is free.
      if (s.where >= 0) return match.space.burst[s.where] || id === plan.goal ? 0 : 1.2;
      // Blood is quick but hard to leave at the right spot, so it is for journeys, not for the way next door.
      if (s.where === TUBE && plan.do !== "travel") return 1.2;
      return 0;
    });
    if (!path) return false;
    this.plan = plan;
    this.path = path;
    return true;
  }

  // ---------- Moving ----------

  /** The point to swim to right now. */
  private steer(match: Match, f: Fighter): V3 | null {
    const { nav, space, world } = match;
    const b = f.body;
    if (this.plan?.do === "infect" && f.where === this.plan.cell) {
      // Inside: drift about until it bursts.
      const s = nav.spots[this.plan.goal];
      return gap(s, b) > 2.5 ? s : null;
    }
    if (this.plan?.do === "take" && f.where === this.plan.item.where && gap(this.plan.item, b) < 16) return this.plan.item;
    if (this.plan?.do === "wake" && f.where === this.plan.mate.where && gap(this.plan.mate.body, b) < 12) return gap(this.plan.mate.body, b) > 2.5 ? this.plan.mate.body : null;
    if (f.where === TUBE) {
      world.tube(b.x, b.y, b.z);
      if (world.nearTube >= 0 && world.data.tubes[world.nearTube].kind === "trunk") {
        if (this.plan?.do === "travel" && space.shut[this.plan.organ]) {
          // It closed while we were on the way.
          this.planT = 0;
          return null;
        }
        // At this speed only what lies ahead counts: look for the branch to take, else ride.
        const flow = space.flow(b, { x: 0, y: 0, z: 0 });
        const target = this.plan ? nav.spots[this.plan.goal].organ : -1;
        for (let i = 0; i < this.path.length; i++) {
          const s = nav.spots[this.path[i]];
          const ahead = (s.x - b.x) * flow.x + (s.y - b.y) * flow.y + (s.z - b.z) * flow.z;
          // The route still holds the way out of the last organ. That is behind us.
          if (s.organ !== target) continue;
          // Two and a half seconds ahead: time enough to cross the stream.
          if (gap(s, b) > 380) break;
          if (ahead < -20 * len3(flow.x, flow.y, flow.z)) continue;
          this.path.splice(0, i);
          return s;
        }
        // Openings pull in whatever passes close by, and they are all on the inside of the loop. So ride on the outside.
        const side = len3(b.x, 0, b.z - LOOP_Z) || 1;
        const c = nav.spots[nav.nearest(b, TUBE)];
        return { x: c.x + flow.x * 0.4 + (b.x / side) * 18, y: c.y + flow.y * 0.4, z: c.z + flow.z * 0.4 + ((b.z - LOOP_Z) / side) * 18 };
      }
    }
    const place = (w: Where): Where => (w >= 0 && space.burst[w] ? TISSUE : w);
    for (;;) {
      const next = this.path[0];
      if (next === undefined) return null;
      const s = nav.spots[next];
      if (gap(s, b) > 70) {
        // Swept off course: think again.
        this.path = [];
        this.planT = 0;
        return null;
      }
      const reach = s.where === TUBE ? 6 : 3;
      if (place(s.where) === f.where && gap(s, b) < reach) {
        this.path.shift();
        continue;
      }
      const after = this.path[1];
      if (after !== undefined && (match.tickNo + f.id) % 5 === 0) {
        const t = nav.spots[after];
        if (place(t.where) === f.where && gap(t, b) < 34 && space.reach(f.where as Where, b, t, 0.85) >= 1) {
          this.path.shift();
          continue;
        }
      }
      return s;
    }
  }

  /** The way goes on behind a wall: into the blood, or out of a cell that is not worth staying in. */
  private through(match: Match, f: Fighter): boolean {
    const next = match.nav.spots[this.path[0]];
    if (!next || (this.plan?.do === "infect" && f.where === this.plan.cell)) return false;
    const where = next.where >= 0 && match.space.burst[next.where] ? TISSUE : next.where;
    return where !== f.where && (where === TUBE || f.where >= 0);
  }

  /** Notices when it does not get anywhere, and tries something else. */
  private unstick(f: Fighter): void {
    this.dodgeT = Math.max(0, this.dodgeT - DT);
    const waiting = f.body.crossT > 0 || (this.plan?.do === "infect" && f.where === this.plan.cell) || this.plan?.do === "wake" || (this.plan?.do === "visit" && this.path.length === 0) || (this.foe !== null && this.seenT < 0.5);
    if (waiting || gap(f.body, this.last) > 2.2) {
      this.last = { x: f.body.x, y: f.body.y, z: f.body.z };
      this.stuckT = 0;
      return;
    }
    this.stuckT += DT;
    if (this.stuckT < 1.1) return;
    this.stuckT = 0;
    this.planT = 0.55;
    this.dodgeT = 0.5;
    const a = this.rng() * 6.28;
    const u = this.rng() * 2 - 1;
    const c = Math.sqrt(1 - u * u);
    this.dodge = { x: Math.cos(a) * c, y: u, z: Math.sin(a) * c };
  }
}
