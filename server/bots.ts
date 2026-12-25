import { NO_MARK, canSee } from "../shared/aim.ts";
import { BTN, GLIDE, runKeys, type Input } from "../shared/body.ts";
import { nextCircle, safety } from "../shared/fever.ts";
import { WEAPONS, isWeapon, takes, type Item } from "../shared/items.ts";
import { OPEN, PLACES, type PlaceId } from "../shared/land.ts";
import { angleDelta, clamp, gap, len3, pitchOf, yawOf, type Rng, type V3 } from "../shared/math.ts";
import { BOT_CROWD, DT, MAX_MEMBRANE, TICK_HZ, TRAIT, VISIT } from "../shared/rules.ts";
import { Route, type Ways } from "../shared/ways.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";

export const BOT_NAMES = [
  "Sneezy Rider", "Typhoid Barry", "Flu Fighter", "Mumps Daisy", "Bad Cough Bob", "Achoo Norris", "Cough Medley", "Sir Sniffles", "Germy Clarkson", "Measley Snipes",
  "Petri Dishy", "Sick Jagger", "Ill Smith", "Pox Populi", "Rash Decision", "Miss Phlegm", "Snot Reynolds", "Vomit Kermit", "Pus in Boots", "Spore Losers",
  "Mould Trafford", "Viral Lynn", "Patient Hero", "Lurgy Bergman", "Infecto Patronum", "Hacking Cough", "Wheezy Jet", "Shingle Bells",
];

type Plan =
  | { do: "roam"; to: V3 }
  /** Into the circle, or into the next one. */
  | { do: "circle"; to: V3 }
  | { do: "infect"; cell: number; to: V3 }
  | { do: "take"; item: Item; to: V3 }
  | { do: "wake"; mate: Fighter; to: V3 }
  | { do: "visit"; person: Fighter; to: V3 };

/** Seconds for which a hit by a person keeps a bot from going about its business. */
const PINNED = 1.5;
/** How near each germ likes to fight. */
const DISTANCE = { shots: 17, cloud: 8, lash: 8, lunge: 9, beam: 14 } as const;
/** Where bots like to come down. The best places draw the most, as everywhere. */
const LIKES: Partial<Record<PlaceId, number>> = {
  heart: 2.2, lungs: 2.5, liver: 2.2, gut: 2.4, stomach: 1.9, spleen: 2.1, kidneys: 2.1, brain: 2.8, scalp: 1.7, mouth: 1.5, biceps: 2.1, hand: 1.4, thigh: 2.4, knee: 1.5, foot: 1.4, bladder: 1.1,
};
/** Units over the ground that one gets on with each unit of the way down. */
const REACH = (GLIDE.run / GLIDE.fall) * 0.85;

/** Plays one germ through the same inputs a person has. */
export class BotMind {
  private plan: Plan | null = null;
  private readonly route: Route;
  private planT = 0;
  private foe: Fighter | null = null;
  private seenT = 0;
  /** Seconds before it reacts to a new enemy. */
  private react = 0;
  private yaw = 0;
  private pitch = 0;
  private strafeT = 0;
  private sx = 0;
  private burst = 0;
  private rest = 0;
  private stuckT = 0;
  private last: V3 = { x: 0, y: 0, z: 0 };
  private dodgeT = 0;
  private dodge = { x: 0, z: 0 };
  private readonly skill: number;
  private readonly wander: number;
  /** Where it wants to come down, and how far along its way the needle is then. */
  private landing: { x: number; z: number; at: number } | null = null;

  constructor(private readonly rng: Rng, ways: Ways) {
    this.skill = 0.25 + rng() * 0.75;
    this.wander = rng();
    this.yaw = rng() * 6.28;
    this.route = new Route(ways);
  }

  /** The person beside whom it comes down. */
  private beside: { who: Fighter; turn: number; far: number } | null = null;
  /** Comes down near somebody who has jumped. False when it has other plans. */
  landBy(who: Fighter): boolean {
    if (this.beside) return false;
    const { from, to } = VISIT.land;
    this.beside = { who, turn: this.rng() * 6.28, far: from + this.rng() * (to - from) };
    return true;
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
    return f.life === "alive" && !f.body.glide && this.foe === null && this.visiting(match.tickNo) === null && this.plan?.do !== "circle" && this.plan?.do !== "wake" && f.health > f.maxHealth * 0.6;
  }
  send(match: Match, host: Fighter): void {
    this.host = host;
    // The way there takes its time as well.
    this.visitUntil = match.tickNo + (VISIT.stay + 20) * TICK_HZ;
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
      const l = (this.landing ??= this.pickLanding(match));
      if (this.beside) return this.input(match, f, 0, 0, match.tickNo % 7 === f.id % 7 ? BTN.leave : 0);
      return this.input(match, f, 0, 0, match.tickNo > match.downTick && match.depth >= l.at ? BTN.leave : 0);
    }
    if (f.body.glide) return this.comeDown(match, f);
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
      const seen = this.foe.where === f.where && this.seenT < 0.3;
      if (seen && !this.fleeing(match, f) && !this.leaving(match, f)) return this.fightFoe(match, f, this.foe);
      if (seen && f.body.dashCd === 0 && gap(this.foe.body, f.body) < 14) buttons |= BTN.dash;
    }
    if (this.useTraitNow(match, f)) buttons |= BTN.trait;
    const to = this.steer(match, f);
    if (!to) return this.input(match, f, 0, 0, buttons);
    this.turn(yawOf(to.x, to.z), 0, 9);
    const p = this.plan;
    // Through the membrane of the cell it wants to get into, and out of any other.
    if (p?.do === "infect" ? f.where === OPEN && match.space.land.cellDistance(p.cell, f.body.x, f.body.y, f.body.z) < 2.2 : f.where >= 0) buttons |= BTN.act;
    if (p?.do === "circle" && f.body.ground && f.body.dashCd === 0 && this.rng() < 0.03) buttons |= BTN.dash;
    return this.input(match, f, to.x, to.z, buttons);
  }

  /**
   * The person who has just hit this bot. As long as they do, it stays and faces them, in the open. A target that slips into a cell with its last bit of health
   * is what made people say that killing is hard.
   */
  hunter(match: Match, f: Fighter): Fighter | null {
    const hit = f.lastHit;
    if (!hit || match.tickNo - hit.tick > PINNED * TICK_HZ) return null;
    const by = match.fighters[hit.by];
    return !by.mind && by.life === "alive" && !by.cloaked && by.where === f.where && gap(by.body, f.body) < 60 && !this.leaving(match, f) ? by : null;
  }

  private input(match: Match, f: Fighter, dx: number, dz: number, buttons: number): Input {
    if (this.dodgeT > 0) ({ x: dx, z: dz } = this.dodge);
    void f;
    return { seq: 0, ...runKeys(dx, dz, this.yaw), yaw: this.yaw, pitch: this.pitch, buttons, seenTick: match.tickNo, target: NO_MARK };
  }
  private turn(yaw: number, pitch: number, rate: number): void {
    const k = Math.min(1, rate * DT);
    this.yaw += angleDelta(this.yaw, yaw) * k;
    this.pitch = clamp(this.pitch + (pitch - this.pitch) * k, -1.3, 1.3);
  }

  // ---------- Coming down ----------

  /** A place it likes that can be reached from somewhere along the needle's way. Those near that way win. */
  private pickLanding(match: Match): { x: number; z: number; at: number } {
    const { places } = match.space.land.data;
    const { from, to } = match.flight;
    const [dx, dz] = [to.x - from.x, to.z - from.z];
    const l = dx * dx + dz * dz;
    const list = Array.from({ length: 9 }, () => {
      const place = Math.floor(this.rng() * places.length);
      const p = match.ground.random(this.rng, place);
      const at = clamp(((p.x - from.x) * dx + (p.z - from.z) * dz) / l, 0.05, 0.95);
      const off = Math.hypot(from.x + dx * at - p.x, from.z + dz * at - p.z);
      const likes = LIKES[PLACES[place]] ?? 1;
      return { x: p.x, z: p.z, at: clamp(at - 0.05 - this.wander * 0.05, 0.03, 0.97), worth: (likes * (0.4 + 1.2 * this.rng())) / (1 + (off / 340) ** 2) - (off > 480 ? 9 : 0) };
    });
    return list.sort((a, b) => b.worth - a.worth)[0];
  }
  private comeDown(match: Match, f: Fighter): Input {
    let l = (this.landing ??= { ...match.ground.random(this.rng), at: 0 });
    const b = f.body;
    if (this.beside) {
      const { who, turn, far } = this.beside;
      const ways = match.ground.ways;
      const o = ways.nearest(who.body.x + Math.cos(turn) * far, who.body.z + Math.sin(turn) * far);
      if (o >= 0) {
        const [x, z] = ways.at(o);
        l = this.landing = { x, z, at: 0 };
      }
    }
    const [dx, dz] = [l.x - b.x, l.z - b.z];
    const d = Math.hypot(dx, dz) || 1;
    const high = b.y - match.space.land.floor(b.x, b.z);
    this.turn(yawOf(dx, dz), 0, 4);
    // Straight down once it is over the place.
    this.pitch = d < high / REACH ? -1.2 : -0.3;
    const k = Math.min(1, d / 14);
    return this.input(match, f, (dx / d) * k, (dz / d) * k, 0);
  }

  // ---------- Seeing ----------

  private watch(match: Match, f: Fighter): void {
    this.react = Math.max(0, this.react - DT);
    if (this.foe) {
      const o = this.foe;
      this.seenT += DT;
      if (o.life !== "alive" || o.cloaked || this.seenT > 3 || gap(o.body, f.body) > 85) this.foe = null;
      else if ((match.tickNo + f.id) % 4 === 0 && o.where === f.where && canSee({ ...f.body, where: f.where }, { x: o.body.x, y: o.body.y, z: o.body.z, where: o.where, r: 1 }, match.space)) this.seenT = 0;
    }
    if ((match.tickNo + f.id) % 9 !== 0 || match.quiet) return;
    let best: Fighter | null = null;
    let bestD = 32 + this.skill * 30;
    for (const o of match.fighters) {
      if (o.team === f.team || o.where !== f.where || !match.canBeHit(o) || o.life !== "alive" || o.cloaked) continue;
      // People are not picked out of a crowd: bots prefer each other a little.
      const d = gap(o.body, f.body) * (o.mind ? 1 : 1.25);
      if (d >= bestD) continue;
      // A person who has their hands full is left to those who are already at it.
      const full = !o.mind && o !== this.foe && match.fighters.filter((x) => x.mind?.after === o && x.life === "alive").length >= BOT_CROWD[Math.min(2, match.closed)];
      if (full || !canSee({ ...f.body, where: f.where }, { x: o.body.x, y: o.body.y, z: o.body.z, where: o.where, r: 1 }, match.space)) continue;
      best = o;
      bestD = d;
    }
    if (!best || best === this.foe) return;
    if (!this.foe) this.react = 0.35 + (1 - this.skill) * 0.7;
    this.foe = best;
    this.seenT = 0;
  }
  private fleeing(match: Match, f: Fighter): boolean {
    // The clumsy ones notice too late that they are losing, and that is what makes them prey.
    return f.health + f.membrane < f.maxHealth * (0.1 + this.skill * 0.18) || safety(match.circle, f.body.x, f.body.z) < 0;
  }
  /** On the way out of the fire or ahead of it: whoever stops to fight there burns. */
  private leaving(match: Match, f: Fighter): boolean {
    return this.plan?.do === "circle" && safety(match.circle, f.body.x, f.body.z) < 14;
  }

  private fightFoe(match: Match, f: Fighter, o: Fighter): Input {
    const [p, b] = [o.body, f.body];
    const [dx, dy, dz] = [p.x - b.x, p.y - b.y, p.z - b.z];
    const d = len3(dx, dy, dz) || 1;
    const flat = Math.hypot(dx, dz) || 1;
    // Aim lags behind a moving target and wanders, more so for the clumsy ones.
    const sway = (1 - this.skill) * 0.16;
    this.turn(yawOf(dx, dz) + Math.sin(match.tickNo * 0.07 + this.wander * 40) * sway, pitchOf(dx, dy, dz) + Math.cos(match.tickNo * 0.09 + this.wander * 30) * sway * 0.6, 5 + this.skill * 6);
    this.strafeT -= DT;
    if (this.strafeT <= 0) {
      this.strafeT = 0.6 + this.rng() * 1.1;
      this.sx = this.rng() * 2 - 1;
    }
    const range = f.weapon ? WEAPONS[f.weapon.id].range : f.def.attack.range;
    const like = f.weapon ? range * 0.5 : DISTANCE[f.def.attack.kind];
    const push = clamp((d - like) / 5, -1, 1);
    let [mx, mz] = [(dx / flat) * push - (dz / flat) * this.sx * 0.8, (dz / flat) * push + (dx / flat) * this.sx * 0.8];
    // Round a hill or a cell rather than against it.
    if (d > range && this.seenT > 0.4) {
      const way = this.route.lead(match.space, b, p, match.searches > 0);
      if (way) [mx, mz] = [way.x, way.z];
    }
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
    // Now and then it hops, like everybody who is shot at.
    if (b.ground && f.calmT < 0.5 && this.rng() < 0.02 * this.skill) buttons |= BTN.jump;
    return this.input(match, f, mx, mz, buttons);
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
      // At the end of the way it waits for them to come out of their cell, and goes after them when they move on.
      case "visit": return this.visiting(match.tickNo) !== p.person || !this.atHome(match, p.person);
      default: return Math.hypot(p.to.x - f.body.x, p.to.z - f.body.z) < 5 || this.route.lost;
    }
  }
  /** Somebody who can be visited: on the land, and not where it burns. */
  private atHome(match: Match, o: Fighter): boolean {
    return o.life === "alive" && !o.body.glide && safety(match.circle, o.body.x, o.body.z) > 0;
  }
  private set(plan: Plan, seconds?: number): void {
    this.plan = plan;
    this.route.clear();
    if (seconds !== undefined) this.planT = seconds;
  }

  private choose(match: Match, f: Fighter): void {
    this.planT = 5 + this.rng() * 4;
    const { ground, fever, tickNo, space } = match;
    const near = (p: V3) => gap(p, f.body);
    const mate = match.fighters.find((o) => o.team === f.team && o.life === "spore" && near(o.body) < 220 && safety(match.circle, o.body.x, o.body.z) > 0);
    if (mate) return this.set({ do: "wake", mate, to: mate.body }, 14);

    // Into the next circle in good time: as many seconds before it closes as the way takes, and a little more for the careful ones.
    const now = safety(match.circle, f.body.x, f.body.z);
    const next = nextCircle(fever, tickNo);
    if (next) {
      const off = -safety(next, f.body.x, f.body.z);
      const left = (next.to - tickNo) / TICK_HZ;
      if (now < 6 || (off > 0 && left < (off / 11) * 1.3 + 6 + this.wander * 16)) {
        const to = ground.near(this.rng, next, 0, Math.max(4, next.r * 0.75)) ?? { x: next.x, y: 0, z: next.z };
        return this.set({ do: "circle", to }, 9);
      }
    }

    // Half of those who are near enough run for the airdrop, as half of all people do.
    const { drop } = match;
    if (drop && f.health > f.maxHealth * 0.5 && (f.id * 5 + drop.tick) % 7 < 4 && Math.hypot(drop.x - f.body.x, drop.z - f.body.z) < 200 && Math.hypot(drop.x - f.body.x, drop.z - f.body.z) > 14) {
      return this.set({ do: "roam", to: { x: drop.x, y: 0, z: drop.z } }, 10);
    }

    const weak = f.health < f.maxHealth * 0.5;
    const threat = this.foe !== null && this.seenT < 1.5;
    const host = this.visiting(tickNo);
    if (host && !weak && !threat && this.atHome(match, host)) return this.set({ do: "visit", person: host, to: host.body }, 4);
    this.host = null;
    const safe = (x: number, z: number) => safety(match.circle, x, z) > 12 && (!next || safety(next, x, z) > 0 || (next.from - tickNo) / TICK_HZ > 16);
    if (!threat || weak) {
      let item: Item | null = null;
      let worth = 0;
      for (const i of match.items.values()) {
        const d = near(i);
        if (d > 65 || i.where !== OPEN || !takes(f, i) || !safe(i.x, i.z)) continue;
        const w = (isWeapon(i.kind) ? (f.weapon ? 0.3 : 1.6) : i.kind === "sugar" ? (weak ? 2.4 : 0) : f.membrane < MAX_MEMBRANE - 15 ? 1.2 : 0) / (8 + d);
        if (w > worth) [worth, item] = [w, i];
      }
      if (item && this.rng() < 0.75) return this.set({ do: "take", item, to: item }, 7);
    }
    // A cell is food, a shelter and a level.
    if (f.level < 5 || weak || threat) {
      let cell = -1;
      let best = threat ? 32 : 75;
      const { cells } = space.land.data;
      for (let i = 0; i < cells.length; i++) {
        if (space.burst[i]) continue;
        const [x, y, z] = cells[i].p;
        const d = near({ x, y, z }) * (0.8 + this.rng() * 0.4);
        if (d >= best || !safe(x, z) || (match.sick.has(i) && match.sick.get(i)?.by.team !== f.team)) continue;
        [best, cell] = [d, i];
      }
      if (cell >= 0 && (weak || this.rng() < 0.8)) {
        const [x, y, z] = cells[cell].p;
        return this.set({ do: "infect", cell, to: { x, y, z } }, 11);
      }
    }
    // Somewhere else, not too far, and rather towards the middle of what will be left.
    const c = next ?? match.circle;
    const roam = ground.near(this.rng, f.body, 40, 150, (p) => safe(p.x, p.z)) ?? ground.near(this.rng, c, 0, Math.max(6, c.r * 0.7));
    if (roam) this.set({ do: "roam", to: roam }, 12);
    else this.plan = null;
  }

  // ---------- Moving ----------

  /** Which way to run right now. */
  private steer(match: Match, f: Fighter): { x: number; z: number } | null {
    const p = this.plan;
    const b = f.body;
    if (!p) return null;
    // Inside it waits until the cell bursts.
    if (p.do === "infect" && f.where === p.cell) return null;
    if (f.where >= 0) {
      const d = Math.hypot(p.to.x - b.x, p.to.z - b.z) || 1;
      return { x: (p.to.x - b.x) / d, z: (p.to.z - b.z) / d };
    }
    const far = gap(p.to, b);
    if (p.do === "wake" && far < 2.5) return null;
    if (p.do === "visit" && far < 20) return null;
    // The last bit straight on: a cell stands in its own way, and a thing may lie close to a wall.
    if ((p.do === "take" && far < 6) || (p.do === "infect" && match.space.land.cellDistance(p.cell, b.x, b.y, b.z) < 4.5)) {
      const d = Math.hypot(p.to.x - b.x, p.to.z - b.z) || 1;
      return { x: (p.to.x - b.x) / d, z: (p.to.z - b.z) / d };
    }
    const c = match.circle;
    // The fire is no way to anywhere.
    return this.route.lead(match.space, b, p.to, match.searches > 0, safety(c, b.x, b.z) > 0 ? (x, z) => (safety(c, x, z) < 0 ? 4 : 0) : null);
  }

  /** Notices when it does not get anywhere, and tries something else. */
  private unstick(f: Fighter): void {
    this.dodgeT = Math.max(0, this.dodgeT - DT);
    const waiting = f.body.crossT > 0 || (this.plan?.do === "infect" && f.where === this.plan.cell) || this.plan?.do === "wake" || this.plan?.do === "visit" || (this.foe !== null && this.seenT < 0.5);
    if (waiting || gap(f.body, this.last) > 2.2) {
      this.last = { x: f.body.x, y: f.body.y, z: f.body.z };
      this.stuckT = 0;
      return;
    }
    this.stuckT += DT;
    if (this.stuckT < 1.1) return;
    this.stuckT = 0;
    this.planT = 0.55;
    this.dodgeT = 0.4;
    this.route.clear();
    const a = this.rng() * 6.28;
    this.dodge = { x: Math.cos(a), z: Math.sin(a) };
  }
}
