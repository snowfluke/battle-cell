import * as THREE from "three";
import { Pilot, type Scene } from "../shared/act.ts";
import { ARM, canSee, cellMark, highest, leanAt, LEVEL, NO_MARK } from "../shared/aim.ts";
import { BODY_R, BTN, RUN, type Input } from "../shared/body.ts";
import { FIGHT, Fight, type Candidate } from "../shared/fight.ts";
import { circleAt, feverHeat, mustRun, nextCircle, safety, stepAt, timeToGo, willBurn } from "../shared/fever.ts";
import { GLIDE_REACH, glideTo, needleAt, riderAt } from "../shared/flight.ts";
import { WEAPONS, isWeapon, itemName, takes, type Item, type ItemKind } from "../shared/items.ts";
import { OPEN, PLACES, type PlaceId, type Space, type Where } from "../shared/land.ts";
import { angleDelta, clamp, gap, lerp, lookDir, pitchOf, smoothstep, yawOf, type V3 } from "../shared/math.ts";
import { FLAG, encodeInput, type DeathCause, type FighterInfo, type FighterSnap, type GameEvent, type MatchMsg, type Snapshot } from "../shared/protocol.ts";
import { ASSIST, BITE, DROP, DT, GERM, IMMUNE, LOW, PLACE_NAME, TICK_HZ, TRAIT, strain, type Germ } from "../shared/rules.ts";
import { WayIn, along, straightInto, type Ways } from "../shared/ways.ts";
import { Sounds } from "./audio.ts";
import type { ChaseCamera } from "./camera.ts";
import { IMMUNE_WORD, type Coach, type Thing } from "./coach.ts";
import type { Controls } from "./input.ts";
import { OPENER_CUES, type Opener } from "./intro/opener.ts";
import type { Link } from "./net.ts";
import { Predictor } from "./predict.ts";
import type { Fx } from "./render/fx.ts";
import type { GermsView } from "./render/germs-view.ts";
import type { ImmuneView } from "./render/immune-view.ts";
import type { ItemsView } from "./render/items-view.ts";
import type { Beacon } from "./render/beacon.ts";
import type { LandView } from "./render/land-view.ts";
import type { NeedleView } from "./render/needle-view.ts";
import { env } from "./render/shaders.ts";
import type { Caster, Shadows } from "./render/shadows.ts";
import type { ShotsView } from "./render/shots-view.ts";
import type { Settings } from "./settings.ts";
import { Signs, type Foe } from "./signs.ts";
import type { Cause, Doer, GermState, HudState, ImmuneState, ItemState, MapState, Place, ShotState, Side } from "./state.ts";
import { Timeline } from "./timeline.ts";
import { ordinal } from "./ui/dom.ts";
import type { Hud } from "./ui/hud.ts";

/** Everything that outlives a match and is handed from one to the next. */
export interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  space: Space;
  ways: Ways;
  land: LandView;
  shadows: Shadows;
  beacon: Beacon;
  germs: GermsView;
  items: ItemsView;
  immune: ImmuneView;
  /** Whatever flies: what germs throw, and what they have found. */
  shots: ShotsView;
  fx: Fx;
  needle: NeedleView;
  opener: Opener;
  chase: ChaseCamera;
  hud: Hud;
  controls: Controls;
  sounds: Sounds;
  coach: Coach;
}

/** How far the camera stays from the needle's tip. */
const NEEDLE_ARM = 64;
/** Units within which the way to the nearest enemy is shown when none is on the screen. Further off, the map shows who attacks. */
const SCENT = 150;
/** Units by which each germ is drawn higher than the ball that stands for it, so that it stands on the ground and not in it. */
const STANDS: Record<Germ, number> = { virus: 0.55, bacterium: 0.2, fungus: 0.5, amoeba: 0.25, parasite: 0.3, prion: 0.6 };
/** Units over the ground from which an airdrop falls, and seconds for which its light stays after it is down. */
const AIRDROP = { high: 78, shows: 16 } as const;
/** Which way on the land somebody runs who pushes like this and looks that way. */
function ranBy({ mx, mz }: { mx: number; mz: number }, yaw: number): { x: number; z: number } | null {
  const f = lookDir(yaw, 0);
  return Math.hypot(mx, mz) < 0.3 ? null : { x: f.x * mz - f.z * mx, z: f.z * mz + f.x * mx };
}
/** What a trait does to its owner for as long as it runs. Somebody pressed Engulf, "and saw nothing happen". */
const DOING: Partial<Record<Germ, string>> = { amoeba: "Soaking up", parasite: "Unseen" };
/** Seconds in the needle for which a new player is only asked where to land. */
const ASKED = 7;
/** Units ahead on the way into the circle at which its sign stands. */
const GUIDE = 45;
/** Units per second downwards from which on a landing is one. */
const FALL = 9;
/** Units beyond which an enemy who shoots is not heard, and seconds for which one stays on the map. */
const NOISE = { far: 170, stay: 3 } as const;
/** How fast the view goes after whom the germ is fighting, in radians a second. */
const FOLLOW = { top: 4.2, gain: 9 } as const;
/** Units within which other germs show through whatever is in between, and at which that begins to fade. */
const VEIL = { fades: FIGHT.through, ends: FIGHT.away } as const;
/** Units from a spot that was marked at which one is there. */
const ARRIVED = 14;
/** Seconds by which a press may come too early. */
const EARLY = 0.6;
/** Seconds for which whoever has hurt the player is named and pointed at. */
const NAMED = 3;

/** Who has hurt the player can be heard as well: the body's blow is high and brittle like ice, the fever's low. */
const HURT_PITCH: Record<Cause, number> = { foe: 1, body: 1.45, fever: 0.7 };

/** What of the body it was, before "got you". Null for what a germ does. */
function culprit(w: DeathCause): string | null {
  if (w === "fever") return "The fever";
  if (w === "tcell") return "A killer T cell";
  return w === "neutrophil" || w === "macrophage" ? "A white cell" : null;
}

export class Game {
  private readonly line: Timeline;
  private readonly me: Predictor;
  private readonly signs: Signs;
  /** The action button, and what the germ does by itself. */
  private readonly pilot: Pilot;
  /** What the player has marked on the map for themselves. `landing`: to come down at. */
  private pin: { x: number; z: number; landing: boolean; /** The tick it was marked at, and how near the needle has come to it. */ since: number; least: number } | null = null;
  /** The germ that hurt the player last, and the white cell that did, and until when that is worth turning round for. */
  private hurtBy: { id: number; until: number } | null = null;
  private bitten: { id: number; until: number } | null = null;
  /** Whom the player hit last. If it goes into a cell, the button leads after it. */
  private fought: { id: number; until: number } | null = null;
  /** Whom the germ goes for, and how it gets there. */
  private readonly fight: Fight;
  private readonly wayIn: WayIn;
  /** Where the sign stands that leads into the circle. */
  private guide: { x: number; z: number } | null = null;
  /** The way into it, once it is time to go. */
  private flight: MapState["way"] = null;
  private readonly info: FighterInfo[];
  private readonly items = new Map<number, Item>();
  private seq = 0;
  /** What was held down with the last input. */
  private pressed = 0;
  private due = 0;
  private cells = 0;
  private kills: number;
  private readonly at = new THREE.Vector3();
  private where: Where = OPEN;
  private over = false;
  /** When this germ let go of the needle, and when it came down. */
  private outAt = Infinity;
  private downAt = Infinity;
  /** How high the germ was when it left the ground. */
  private tookOff = 0;
  /** Seconds for which a press of the action button still counts that came before it had anything to offer. */
  private early = 0;
  /** Seconds the picture still stands still, after a kill. */
  private hold = 0;
  /** Who or what ended it, and how many were still there then. */
  private killer = "";
  private place: number | null = null;
  /** Lights out, for the moment in which the hunt begins. */
  private night = 0;
  private wasHunted = false;
  /** Seconds in which nobody was being told anything. */
  private quietFor = 0;
  /** What is said of white cells met for the first time, and until when. */
  private readonly words = new Map<number, number>();
  private skipped = false;
  private cue = 0;
  private readonly pings: { by: string; at: V3; /** Near enough for a sign to point at it. */ near: boolean; until: number }[] = [];
  private lastPlace: PlaceId | null = null;
  /** The place the player is in, and since when. On a border it goes to and fro. */
  private inPlace: { at: PlaceId | null; since: number } = { at: null, since: 0 };
  /** Enemies who have just attacked near by, and when. */
  private readonly noises = new Map<number, { x: number; z: number; at: number }>();
  /** The step of the fever that has been told, and whether it was told that it closes in. */
  private told: { step: number; closing: boolean } | null = null;
  private wasIn: Where | null = null;
  /** The cell the player has to themselves. */
  private alone: Where | null = null;
  private wasReady = true;
  private lastWeapon: ItemKind | null = null;
  /** How far each cell nearby is infected, eased, for its glow. */
  private readonly glow = new Map<number, number>();
  /** `help` is read all the time, so a change in the settings counts at once. */
  constructor(private readonly s: Stage, private readonly net: Link, private readonly m: MatchMsg, private readonly help: Readonly<Pick<Settings, "auto" | "turns">>) {
    s.space.burst.fill(0);
    for (const c of m.burst) s.space.burst[c] = 1;
    for (const i of m.items) this.items.set(i.id, i);
    this.info = m.fighters;
    this.line = new Timeline(s.space);
    this.me = new Predictor(s.space);
    this.signs = new Signs();
    this.pilot = new Pilot(s.ways);
    this.fight = new Fight(s.ways);
    this.wayIn = new WayIn(s.ways);
    s.controls.enabled = true;
    // Along the way of the needle, and down at the land.
    s.controls.yaw = yawOf(m.flight.to.x - m.flight.from.x, m.flight.to.z - m.flight.from.z);
    s.controls.pitch = -0.62;
    s.controls.leaning = 0;
    this.drop = m.drop;
    this.kills = m.kills;
    s.hud.visible(false);
    s.sounds.music(null, 0);
  }

  /** The opening is still running. */
  get opening(): boolean {
    return this.line.latest !== null && this.line.clock < this.m.downTick;
  }
  skip(): void {
    if (!this.opening || this.skipped) return;
    this.skipped = true;
    this.net.send({ t: "skip" });
  }

  onSnapshot(s: Snapshot): void {
    this.line.push(s);
    if (s.self) {
      const mine = s.fighters.find((f) => f.id === this.m.you);
      this.me.correct(s.self, mine?.life === "alive");
    }
  }

  // ---------- News ----------

  /** Like `side`, but for what no germ has done: that is the body's own doing. */
  private doer(id: number | null): Doer {
    return id === null ? "body" : this.side(id);
  }
  private side(id: number | null | undefined): Side {
    if (id === null || id === undefined) return "foe";
    if (id === this.m.you) return "me";
    const mine = this.m.you === null ? -1 : this.info[this.m.you].team;
    return this.info[id]?.team === mine ? "mate" : "foe";
  }
  onEvents(list: GameEvent[]): void {
    const { fx, hud, sounds, coach, space, chase } = this.s;
    const you = this.m.you;
    for (const e of list) {
      switch (e.e) {
        case "hit": {
          const at = { x: e.x, y: e.y, z: e.z };
          const fever = e.w === "fever";
          const white = e.by === null && e.w in IMMUNE;
          if (e.to === you) {
            const until = this.line.clock + NAMED * TICK_HZ;
            let from: V3 | null = null;
            if (e.by !== null) {
              this.hurtBy = { id: e.by, until };
              from = this.line.latest?.fighters.find((f) => f.id === e.by) ?? null;
            } else if (white) {
              from = this.line.latest?.immune.filter((c) => c.kind === e.w).sort((a, b) => Number(b.target === you) - Number(a.target === you) || gap(a, this.at) - gap(b, this.at))[0] ?? null;
              if (from) this.bitten = { id: (from as { id: number } & V3).id, until };
            }
            const cause: Cause = fever ? "fever" : e.by === null ? "body" : "foe";
            hud.hurt(cause, clamp(e.dmg / 30, 0.15, 1), from);
            sounds.play(e.dmg > 14 ? "hurt1" : "hurt0", { gain: fever ? 0.5 : 0.9, rate: HURT_PITCH[cause] });
            if (!fever) chase.jolt(e.dmg / 50);
          }
          if (!fever) fx.spawn({ kind: "hit", at, side: this.doer(e.by) });
          if (e.by === you && e.to !== you) {
            this.fought = { id: e.to, until: this.line.clock + 6 * TICK_HZ };
            sounds.play(`hit${Math.floor(Math.random() * 3)}` as "hit0", { gain: 0.8 });
            hud.hit("hit");
            coach.learn("attack");
          } else if (e.to !== you && !fever) sounds.play("hit1", { at, gain: 0.35 });
          break;
        }
        case "cellhit":
          fx.spawn({ kind: "hit", at: e, side: this.side(e.by) });
          if (e.by === you) sounds.play("hit_cell", { gain: 0.7 });
          break;
        case "cellkill":
          fx.spawn({ kind: "squish", at: e, side: this.doer(e.by) });
          sounds.play("immune_die", { at: e });
          break;
        case "kill": {
          const victim = this.info[e.to];
          const by = e.by === null ? null : this.info[e.by];
          if (e.by === you && e.to !== you) {
            // The picture holds its breath for a moment. The match does not.
            this.hold = 0.09;
            this.kills++;
            hud.hit("kill");
            hud.say("kill", `You killed ${victim.name}`);
            sounds.play("kill");
          }
          const dead = this.line.latest?.fighters.find((f) => f.id === e.to);
          if (dead) {
            fx.spawn({ kind: "death", at: dead, side: this.side(e.to) });
            sounds.play("death", { at: dead });
          }
          // Who did it, and not who gets the credit for it: "Pox Populi got you", said the screen, when a white cell had.
          if (e.to === you) this.killer = culprit(e.w) ?? (by && by.id !== you ? by.name : (WEAPONS[e.w as keyof typeof WEAPONS]?.name ?? "A bursting cell"));
          if (e.spore && this.side(e.to) === "mate") hud.say("news", `Wake ${victim.name}`);
          break;
        }
        case "burst": {
          const c = space.land.data.cells[e.cell];
          space.burst[e.cell] = 1;
          this.glow.delete(e.cell);
          const at = { x: c.p[0], y: c.p[1], z: c.p[2] };
          fx.spawn({ kind: "lysis", at, size: Math.cbrt(c.r[0] * c.r[1] * c.r[2]), side: this.doer(e.by) });
          sounds.play("lysis", { at, range: 150, gain: e.by === you ? 1.1 : 0.9 });
          if (gap(at, this.at) < 40) chase.jolt(e.by === you ? 0.5 : 0.15);
          if (e.by === you) {
            coach.learn("infect");
            sounds.play("level_up", { gain: 0.8 });
            this.cells = e.count;
            const [before, after] = [strain(e.count - 1), strain(e.count)].map(Math.floor);
            // Everybody begins at level 1, so the first cell makes a germ level 2. How far the next one is shows on the germ.
            if (after > before) hud.say("level", `Level ${after + 1}`, coach.learn("level") ? "More health, harder hits" : null);
          }
          break;
        }
        case "trait": {
          const g = this.info[e.by].germ;
          if (e.by === you) {
            coach.learn(`trait-${g}`);
            if (g === "bacterium") this.twinUntil = this.line.clock + 3.5 * TICK_HZ;
          }
          sounds.play(`trait_${g}`, { at: e, range: 120 });
          if (g === "fungus") fx.spawn({ kind: "sprout", at: e, radius: 11, side: this.side(e.by) });
          else if (g === "amoeba") fx.spawn({ kind: "engulf", at: e, radius: 7, side: this.side(e.by) });
          break;
        }
        case "strike": {
          const pts: V3[] = [];
          for (let i = 0; i + 2 < e.pts.length; i += 3) pts.push({ x: e.pts[i], y: e.pts[i + 1], z: e.pts[i + 2] });
          const [a, b] = pts;
          const side = this.side(e.by);
          if (e.kind === "cloud") {
            const range = gap(a, b) || 1;
            fx.spawn({ kind: "cloud", at: a, dir: { x: (b.x - a.x) / range, y: (b.y - a.y) / range, z: (b.z - a.z) / range }, range, arc: 0.6, side });
            sounds.play("spores", { at: a });
          } else {
            fx.spawn({ kind: e.kind, pts, side });
            sounds.play(e.kind === "lash" ? "lash" : "nerve", { at: a });
          }
          break;
        }
        case "boom":
          fx.spawn({ kind: e.kind, at: e, radius: e.r, side: this.side(e.by) });
          sounds.play(e.kind === "acid" ? "acid_burst" : "clot", { at: e, range: 110 });
          break;
        case "items":
          for (const i of e.list) this.items.set(i.id, i);
          break;
        case "drop": {
          this.drop = e;
          const place = this.placeAt({ x: e.x, y: 0, z: e.z });
          hud.say("news", "Airdrop", place && PLACE_NAME[place]);
          sounds.play("take_weapon", { gain: 0.6 });
          sounds.play("eject", { at: { x: e.x, y: AIRDROP.high, z: e.z }, range: 700 });
          break;
        }
        case "took": {
          const i = this.items.get(e.id);
          this.items.delete(e.id);
          if (!i) break;
          fx.spawn({ kind: i.kind === "sugar" ? "heal" : "take", at: i, side: this.side(e.by) });
          if (e.by === you) {
            sounds.play(isWeapon(i.kind) ? "take_weapon" : i.kind === "sugar" ? "heal" : "membrane");
            // Only what changes the button. Sugar and membrane show on the bar.
            if (isWeapon(i.kind)) this.got = { name: itemName(i.kind), until: this.line.clock + 1.5 * TICK_HZ };
            if (!coach.knows(`item-${i.kind}`)) this.found = { kind: i.kind, until: this.line.clock + 14 * TICK_HZ };
          }
          break;
        }
        case "revive":
          sounds.play("revive");
          if (e.id === you) {
            // This news comes before the snapshot that ends the line about the spore.
            hud.hush("out");
            hud.say("news", `${this.info[e.by].name} woke you`);
          }
          break;
        case "say":
          // The patient is heard and not read.
          sounds.play((e.text.includes("?") ? "hum" : e.text.includes("sick") || e.text.includes("cold") ? "cough" : "groan") as "hum", { gain: 0.8 });
          break;
        case "ping": {
          const at = { x: e.x, y: e.y, z: e.z };
          const near = gap(at, this.at) < 200;
          this.pings.push({ by: this.info[e.by].name, at, near, until: this.line.clock + (near ? 6 : 14) * TICK_HZ });
          const place = this.placeAt(at);
          if (!near && place) hud.say("news", `${e.by === you ? "You" : this.info[e.by].name}: ${PLACE_NAME[place]}`);
          sounds.play("tick");
          break;
        }
        case "swap": {
          const f = this.info[e.id];
          Object.assign(f, { name: e.name, germ: e.germ, tint: e.tint, bot: e.bot });
          break;
        }
        case "gone":
          break;
      }
    }
  }
  // ---------- Every frame ----------

  frame(dt: number, now: number): void {
    const { s } = this;
    this.step = dt;
    this.line.advance(dt);
    env.uTime.value = now % 3600;
    const latest = this.line.latest;
    if (!latest) return;
    if (this.opening) {
      this.playOpening();
      return;
    }
    if (this.wasIn === null) {
      s.hud.visible(true);
      s.opener.rest();
    }

    const own = latest.fighters.find((f) => f.id === this.m.you);
    const riding = own?.life === "riding";
    const alive = own?.life === "alive";
    this.input(dt, alive, riding);
    const fighters = this.line.fighters();
    const depth = clamp((this.line.clock - this.m.downTick) / (this.m.emptyTick - this.m.downTick), 0, 1);
    let watching: string | null = null;
    if (alive && latest.self) {
      this.me.place(this.due, dt, this.at);
      this.where = this.me.body.where;
    } else if (riding && this.m.you !== null) {
      Object.assign(this.at, riderAt(this.m.flight, depth, 0));
      this.where = OPEN;
    } else {
      const f = fighters.find((x) => x.id === (own?.life === "spore" ? own.id : latest.eye));
      if (f) {
        this.at.lerp(new THREE.Vector3(f.x, f.y, f.z), this.at.distanceTo(new THREE.Vector3(f.x, f.y, f.z)) > 40 ? 1 : 1 - Math.exp(-dt * 14));
        this.where = f.where;
        watching = f.id === this.m.you ? null : this.info[f.id].name;
      }
    }
    if (alive && this.outAt === Infinity) this.outAt = this.line.clock;
    const gliding = alive && this.me.body.glide;
    if (alive && !gliding && this.downAt === Infinity) this.downAt = this.line.clock;
    // It has done its work when one is down, or there. Left standing it was taken for the way into the circle.
    if (this.pin && alive && !gliding && (this.pin.landing || Math.hypot(this.pin.x - this.at.x, this.pin.z - this.at.z) < ARRIVED)) this.pin = null;
    this.early = alive ? this.early - dt : 0;
    // "Get out" is no answer to it: nobody pressed that, and it would throw them out of their hiding place.
    if (this.early > 0 && this.shownAct && this.shownAct.do !== "out" && !this.pilot.going) {
      this.early = 0;
      this.pilot.press();
    }
    // What a germ was on its way to is over when it falls. Woken up again it stays with whoever woke it.
    if (!alive && !riding) this.pilot.stopIt();
    if (this.help.turns && !gliding && !this.followPrey(dt, alive) && !this.followAct(dt, alive)) this.showEnemy(dt, alive);
    if (this.help.turns && gliding && this.pin && s.controls.lookIdle > 0.4) this.turnTo({ x: this.pin.x - this.at.x, y: -0.7 * Math.hypot(this.pin.x - this.at.x, this.pin.z - this.at.z) - 1, z: this.pin.z - this.at.z }, dt, 2.5, 1.6);
    // Whoever comes down looks down. On the ground the view comes up again, unless they look around themselves.
    if (alive && !gliding && this.line.clock < this.downAt + 1.2 * TICK_HZ && s.controls.lookIdle > 0.25 && s.controls.pitch < LEVEL + s.controls.leaning) s.controls.nudge(0, (LEVEL + s.controls.leaning - s.controls.pitch) * (1 - Math.exp(-dt * 5)));
    const onFoot = alive && !gliding && this.where === OPEN;
    // A fight turns the view up or down. It comes back to level for whoever runs on without touching it.
    if (this.help.turns && onFoot && !this.fighting && !this.pilot.going && s.controls.lookIdle > 1.5 && Math.hypot(this.me.body.vx, this.me.body.vz) > 6) s.controls.nudge(0, (LEVEL + s.controls.leaning - s.controls.pitch) * (1 - Math.exp(-dt * 1.6)));
    s.controls.lean(this.fight.on ? s.controls.leaning : onFoot ? leanAt(this.at, s.controls.yaw, s.space) : 0, dt);
    if (onFoot) {
      const most = highest(this.at, s.controls.yaw, s.controls.pitch, s.space);
      if (most < s.controls.pitch) s.controls.nudge(0, (most - s.controls.pitch) * (1 - Math.exp(-dt * 14)));
    }
    const { yaw, pitch } = s.controls;
    if (!onFoot || this.me.body.ground) this.tookOff = this.at.y;
    s.chase.update(this.at, this.where, yaw, pitch, s.space, dt, now * 1000, Math.max(0, this.at.y - this.tookOff), riding ? NEEDLE_ARM : gliding ? ARM.glide : undefined);
    env.uMe.value.copy(this.at);
    env.uMyVeil.value += ((this.hidesTarget() ? 0.6 : 0) - env.uMyVeil.value) * (1 - Math.exp(-dt * 9));

    // The colour goes at once and comes back slowly. Where it burns that is what counts, and the picture stays as it is.
    const dread = alive && this.hunted > 0 && this.heat < 1 ? 1 : 0;
    env.uDread.value += (dread - env.uDread.value) * (1 - Math.exp(-dt * (dread ? 12 : 2.2)));
    this.night = Math.max(0, this.night - dt);
    env.uNight.value = clamp(this.night / 0.25, 0, 1);
    // The fever shows in the picture itself. It comes fast and goes slowly.
    this.heat = alive && !gliding ? feverHeat(this.m.fever, this.at, this.line.clock) : 0;
    env.uHeat.value += (this.heat - env.uHeat.value) * (1 - Math.exp(-dt * (this.heat > env.uHeat.value ? 6 : 2.2)));

    // Above zero for the player's own team, below for an enemy, which shows in another colour.
    for (const c of latest.sick) this.glow.set(c.cell, (this.glow.get(c.cell) ?? 0) * 0.85 + (this.side(c.by) === "foe" ? -c.progress : c.progress) * 0.15);
    for (const [cell, v] of this.glow) if (!latest.sick.some((c) => c.cell === cell)) Math.abs(v) < 0.02 ? this.glow.delete(cell) : this.glow.set(cell, v * 0.94);
    const act = alive ? this.shownAct : null;
    const picked = act?.do === "enter" ? act.cell : -1;
    const held = this.held();
    const doomed = this.doomed();
    // The edge of the circle is a wall of fire one can see from far away. While it holds the whole body there is nothing to be seen of it.
    const circle = circleAt(this.m.fever, this.line.clock);
    s.land.setFever(this.line.clock >= this.m.fever.steps[1].from ? circle : null);
    s.land.update(s.chase.camera, this.where, (c) => {
      const v = this.glow.get(c) ?? 0;
      // An enemy in a cell shows at once, before anything has grown.
      return (held.has(c) ? -Math.max(Math.abs(v), 0.01) : v) + (c === picked ? 4 : 0) + (doomed.has(c) ? 8 : 0);
    }, dt);

    const germs = this.germStates(fighters, own?.id ?? null, dt, riding, depth);
    const immune = this.immuneStates();
    const carries = latest.self && own ? { health: own.health, maxHealth: own.maxHealth, membrane: own.membrane, weapon: latest.self.weapon } : null;
    const items: ItemState[] = [...this.items.values()].filter((i) => gap(i, this.at) < 130 && this.visible(i.where)).map((i) => ({ ...i, useful: !carries || takes(carries, i) }));
    const shots: ShotState[] = this.line.shots().filter((x) => this.visible(x.where)).map((x) => ({ id: x.id, kind: x.kind, side: this.side(x.owner), x: x.x, y: x.y, z: x.z, dir: x.dir, where: x.where }));
    s.germs.update(germs, dt, now);
    s.germs.updateTwins(immune.filter((c) => c.kind === "twin"));
    s.immune.update(immune.filter((c) => c.kind !== "twin"), dt, this.marked?.germ == null ? [this.at] : [this.at, this.marked]);
    s.items.update([...items, ...this.airdrop(now)], now);
    s.shots.update(shots, dt, now);
    s.fx.update(dt, now);
    const { flight } = this.m;
    if (!this.drop) s.needle.ride(needleAt(flight, depth), (this.line.clock - this.m.emptyTick) / TICK_HZ);
    const casters: Caster[] = germs.filter((g) => !g.hidden && g.where === OPEN && g.life !== "riding").map((g) => ({ x: g.x, y: g.y, z: g.z, r: 1.5 }));
    for (const c of immune) if (c.where === OPEN) casters.push({ x: c.x, y: c.y, z: c.z, r: IMMUNE[c.kind].r * 0.95 });
    for (const i of items) if (gap(i, this.at) < 70) casters.push({ x: i.x, y: i.y, z: i.z, r: 1 });
    s.shadows.update(casters);

    if (!this.over) {
      this.aim(fighters, immune, alive);
      const hud = this.hudState(germs, immune, items, riding, watching, dt);
      s.hud.update(hud, dt);
      this.listen(hud, now);
      this.tell(hud, dt, now);
    }
    this.hold -= dt;
    if (this.hold <= 0) s.renderer.render(s.scene, s.chase.camera);
  }

  private playOpening(): void {
    const { s } = this;
    const t = this.line.clock / TICK_HZ;
    if (!this.rehearsed) this.rehearse();
    // On a slow line the film may still be on its way. Better an empty screen that says so than the menu's picture, frozen.
    if (!s.opener.ready) s.renderer.clear();
    s.opener.render(clamp(t, 0, this.m.downTick / TICK_HZ));
    while (this.cue < OPENER_CUES.length && OPENER_CUES[this.cue].at <= t) {
      const c = OPENER_CUES[this.cue++];
      // Late joiners do not need every sound they missed at once.
      if (t - c.at < 0.4) s.sounds.cue(c.what);
    }
  }

  private rehearsed = false;
  /** Draws the scene in the needle once, out of sight, while the film runs. Otherwise the moment it is needed would freeze while everything is handed to the graphics card. */
  private rehearse(): void {
    this.rehearsed = true;
    const { s } = this;
    const { flight } = this.m;
    const riders = this.info.map((f): GermState => ({
      id: f.id, germ: f.germ, tint: f.tint, name: f.name, side: this.side(f.id), life: "riding", where: OPEN, ...riderAt(flight, 0, f.id), yaw: 0, pitch: 0, speed: 0, health: 1, maxHealth: 1, membrane: 0, level: 0, weapon: null, flags: 0, attacks: 0, ray: null,
    }));
    const at = riderAt(flight, 0, 0);
    s.chase.update(at, OPEN, s.controls.yaw, s.controls.pitch, s.space, DT, 0, 0, NEEDLE_ARM);
    env.uMe.value.set(at.x, at.y, at.z);
    s.land.setFever(null);
    s.land.update(s.chase.camera, OPEN, () => 0, DT);
    s.germs.update(riders, DT, 0);
    s.items.update([...this.items.values()].slice(0, 12).map((i) => ({ ...i, useful: true })), 0);
    s.needle.ride(at, -1);
    const picture = new THREE.WebGLRenderTarget(64, 36);
    s.renderer.setRenderTarget(picture);
    s.renderer.render(s.scene, s.chase.camera);
    s.renderer.setRenderTarget(null);
    picture.dispose();
  }

  /** What is on the land shows from the land, and out of a cell when the lens is outside of it. */
  private visible(where: Where): boolean {
    return where === this.where || (where === OPEN && this.s.land.lensOut);
  }
  /** Next one to watch. */
  next(): void {
    if (this.line.latest && !this.line.latest.self) this.net.send({ t: "watch" });
  }
  /** A click or a tap on the picture. Whoever watches goes on to the next germ. From the needle and on the way down it is where one wants to land. */
  tap(x: number, y: number): void {
    if (!this.line.latest?.self) this.next();
    else if (this.downAt === Infinity) {
      const spot = this.signs.placeAt(x, y) ?? this.landAt(x, y);
      if (spot) this.mark(spot.x, spot.z);
    }
  }
  /** What of the land shows at a point of the screen, or the nearest spot beside it that one can stand on. */
  private landAt(x: number, y: number): { x: number; z: number } | null {
    const { chase, space, ways } = this.s;
    const eye = chase.camera.position;
    const d = new THREE.Vector3((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2, 0.5).unproject(chase.camera).sub(eye).normalize();
    for (let t = 20; t < 1800; t += 4) {
      const [px, py, pz] = [eye.x + d.x * t, eye.y + d.y * t, eye.z + d.z * t];
      if (py > space.land.floor(px, pz)) continue;
      const o = ways.nearest(px, pz);
      if (o < 0) return null;
      const [ox, oz] = ways.at(o);
      return { x: ox, z: oz };
    }
    return null;
  }
  /** The action button. */
  act(): void {
    if (!this.opening) this.s.coach.learn("act");
    if (this.opening || !this.line.latest?.self) return;
    this.fight.stop();
    // A moment too early, while a cell was about to burst: it counts as soon as there is something to press.
    if (!this.shownAct) {
      this.early = EARLY;
      return;
    }
    this.pilot.press();
    this.s.sounds.play("ui", { gain: 0.7 });
  }
  /** What the button shows. In a cell with nothing to fear it stays silent: whoever presses it out of habit would leave before the cell bursts. */
  private get shownAct() {
    const { going, offer } = this.pilot;
    const a = going ?? offer;
    return a?.do === "out" && (this.where === OPEN || !this.inDanger) ? null : a;
  }
  /** Nobody outside can get at a germ in a cell. That leaves an enemy in the same one, and the killer T cell. */
  private get inDanger(): boolean {
    return this.condemned || this.held().has(this.where);
  }
  /** Still in the needle. */
  get aboard(): boolean {
    return this.line.latest?.fighters.find((f) => f.id === this.m.you)?.life === "riding";
  }
  /** So little health that the cell is the better choice: it heals. */
  private get weak(): boolean {
    const own = this.line.latest?.fighters.find((f) => f.id === this.m.you);
    return own !== undefined && own.health < own.maxHealth * LOW;
  }
  /** Cells with an enemy in them. Nobody can go on infecting one until only one side is left in it. */
  private held(): Set<Where> {
    const cloaked = (f: FighterSnap) => (f.flags & FLAG.trait) !== 0 && this.info[f.id].germ === "parasite";
    return new Set((this.line.latest?.fighters ?? []).filter((f) => f.where >= 0 && f.life === "alive" && this.side(f.id) === "foe" && !cloaked(f)).map((f) => f.where));
  }
  /** Cells a killer T cell is putting down, with whoever is in them. */
  private doomed(): Set<Where> {
    const { immune, fighters } = this.line.latest ?? { immune: [], fighters: [] };
    const prey = new Set(immune.filter((c) => c.kind === "tcell" && c.mood === "striking").map((c) => c.target));
    return new Set(fighters.filter((f) => f.where >= 0 && prey.has(f.id)).map((f) => f.where));
  }
  /** One of them is the cell the player is in. */
  private get condemned(): boolean {
    return this.doomed().has(this.where);
  }
  /** A spot was marked on the map, or its mark taken away: for the player, and for the team as well. */
  mark(x: number, z: number): void {
    this.pin = Number.isFinite(x) && Number.isFinite(z) ? { x, z, landing: this.downAt === Infinity, since: this.line.clock, least: Infinity } : null;
    this.s.sounds.play("tick");
    if (this.pin && this.m.mode !== "solo") this.net.send({ t: "ping", x, y: this.s.space.land.floor(x, z) + 1, z });
  }
  /** Marks what is under the crosshair for the team. */
  ping(): void {
    if (this.m.mode === "solo" || !this.line.latest?.self) return;
    const { space, controls } = this.s;
    let at: V3 = { x: this.at.x, y: this.at.y, z: this.at.z };
    if (this.marked) at = { x: this.marked.x, y: this.marked.y, z: this.marked.z };
    else {
      const eye = this.s.chase.camera.position;
      const d = lookDir(controls.yaw, controls.pitch);
      for (let t = 12; t <= 240; t += 2) {
        const p = { x: eye.x + d.x * t, y: eye.y + d.y * t, z: eye.z + d.z * t };
        at = p;
        if (space.clearance(OPEN, p.x, p.y, p.z) < 0.5) break;
      }
    }
    this.net.send({ t: "ping", ...at });
  }
  /** What the pilot has to know. */
  private scene(): Scene {
    const l = this.line.latest;
    const { space, controls } = this.s;
    const b = this.me.body;
    return {
      space, p: b, where: b.where, eye: this.s.chase.camera.position, yaw: controls.yaw, pitch: controls.pitch,
      taken: this.held(),
      doomed: this.doomed(),
      hiding: this.hunted > 0 || this.weak,
      refuge: this.fought && this.fought.until > this.line.clock ? (l?.fighters.find((f) => f.id === this.fought?.id && f.life === "alive")?.where ?? -1) : -1,
      spores: (l?.fighters ?? []).filter((f) => f.life === "spore" && this.side(f.id) === "mate"),
      burns: (x, z) => willBurn(this.m.fever, this.line.clock, x, z), way: this.flight,
      threats: (l?.immune ?? []).filter((c) => c.kind !== "twin" && c.mood !== "calm" && c.team !== this.info[this.m.you ?? 0]?.team).map((c) => ({ x: c.x, z: c.z, r: IMMUNE[c.kind].r })),
    };
  }

  /**
   * Which way "ahead" is. The camera looks past the germ's shoulder, so straight ahead passes two units beside whatever the crosshair is on. Whoever runs at
   * a thing is taken right to it.
   */
  private course(): number {
    const { controls } = this.s;
    const to = this.signs.under;
    const b = this.me.body;
    if (!to || gap(to, b) < 1.5) return controls.yaw;
    const yaw = yawOf(to.x - b.x, to.z - b.z);
    return Math.abs(angleDelta(controls.yaw, yaw)) < 0.6 ? yaw : controls.yaw;
  }
  /** Two traits need somebody, and stay ready where there is nobody (server/traits.ts). A press that does nothing has to say why. */
  private explain(): void {
    const l = this.line.latest;
    const mine = this.info[this.m.you ?? 0];
    if (!l?.self || l.self.traitIn > 0 || !mine) return;
    const { where } = this.me.body;
    const white = (reach: number, also: boolean) => l.immune.some((c) => c.team !== mine.team && (also || c.kind !== "twin") && gap(c, this.at) < reach + IMMUNE[c.kind].r);
    if (mine.germ === "prion" && !white(TRAIT.convert.reach, false)) this.s.hud.say("news", "No white cell near");
    if (mine.germ === "fungus" && !white(TRAIT.sprout.radius, true) && !l.fighters.some((f) => f.life === "alive" && f.where === where && this.side(f.id) === "foe" && gap(f, this.at) < TRAIT.sprout.radius + 2)) this.s.hud.say("news", "Nobody near enough");
  }
  private input(dt: number, alive: boolean, riding: boolean): void {
    const { controls } = this.s;
    const leaves = riding && this.canReach();
    this.due = Math.min(this.due + dt, 0.25);
    while (this.due >= DT) {
      this.due -= DT;
      const c = controls.sample();
      const { mx, mz } = c;
      let { buttons } = c;
      // On a phone the marked target is attacked by itself, if the player wants that. Not with a found weapon: nobody wants to see its few
      // charges go without having pressed anything. And not a white cell that means no harm: that would only wake it.
      const t = this.marked;
      const angry = this.line.latest?.immune.some((c) => c.id === t?.immune && (c.mood === "hunting" || c.mood === "striking"));
      const found = this.line.latest?.self?.weapon != null;
      if (alive && this.help.auto && controls.touch && !found && t?.reached && (t.germ !== null || angry)) buttons |= BTN.attack;
      if (leaves) buttons |= BTN.leave;
      if (alive && (c.pressed & BTN.trait) !== 0) this.explain();
      if (alive) buttons = this.fight.fires((buttons & BTN.attack) !== 0, (c.pressed & BTN.attack) !== 0, found) ? buttons | BTN.attack : buttons & ~BTN.attack;
      let keys = { mx, mz, yaw: controls.yaw, pitch: controls.pitch, buttons };
      if (alive && this.me.body.glide) keys = { ...keys, ...this.toPin(mx, mz) };
      else if (alive) {
        keys = this.fight.steer(keys, this.me.body, this.s.space);
        const { led, ...driven } = this.pilot.drive(this.scene(), this.me.body, keys);
        keys = led || mz < 0.6 || Math.abs(mx) > 0.4 || (buttons & (BTN.attack | BTN.trait)) !== 0 ? driven : { ...driven, yaw: this.course() };
      }
      const input: Input = { seq: ++this.seq, ...keys, seenTick: this.line.shown, target: this.marked?.mark ?? NO_MARK };
      // The server gets the rounded numbers, so the prediction has to use them too.
      const wire = encodeInput(input);
      // Nobody listens to the dead, and in the needle there is nothing to do but to jump. Every message counts.
      if (alive || (riding && (input.buttons & BTN.leave) !== 0)) this.net.sendInput(wire, (input.buttons & ~this.pressed) !== 0);
      this.pressed = input.buttons;
      if (alive) this.me.step(quantize(input));
    }
  }

  /**
   * Whether it is time to jump for the spot that is marked: once one can glide there, or once it only gets further away. A click on a place is all it takes. With
   * "Click where you want to land" and "Jump" side by side nobody knew which of the two it was.
   */
  private canReach(): boolean {
    const { pin } = this;
    if (!pin || this.line.clock < pin.since + 0.5 * TICK_HZ) return false;
    const far = Math.hypot(pin.x - this.at.x, pin.z - this.at.z);
    pin.least = Math.min(pin.least, far);
    return far < GLIDE_REACH || far > pin.least + 5;
  }
  /** With a spot marked on the map, whoever lets go of the needle and does not steer glides there by themselves. */
  private toPin(mx: number, mz: number): Partial<Input> {
    if (!this.pin || mx !== 0 || mz !== 0) return {};
    const { x, z } = this.pin;
    return glideTo(this.me.body, { x, y: this.s.space.land.floor(x, z), z });
  }

  /** The germ is at somebody, or the button is held. */
  private get fighting(): boolean {
    return this.fight.on || this.s.controls.attacking;
  }

  /** The player's own germ stands before the one they fight. */
  private hidesTarget(): boolean {
    if (this.marked?.germ == null) return false;
    const me = this.s.chase.spot(this.at, 1.9);
    const foe = this.s.chase.spot(this.marked, 1.2);
    return me !== null && foe !== null && Math.hypot(me.x - foe.x, me.y - foe.y) < me.r + foe.r * 0.5;
  }

  /** Turns the view towards a direction, quickly at first and gently in the end. */
  private turnTo(d: V3, dt: number, gain: number, top: number): void {
    const { controls } = this.s;
    const dy = angleDelta(controls.yaw, yawOf(d.x, d.z));
    const dp = pitchOf(d.x, d.y, d.z) - controls.pitch;
    const off = Math.hypot(dy, dp);
    if (off < 1e-3) return;
    const k = Math.min(1 - Math.exp(-dt * gain), (top * dt) / off);
    controls.nudge(dy * k, dp * k);
  }
  /**
   * The view goes with whoever the germ fights. Somebody who runs round one's own germ is hard to keep under a crosshair by hand, and it takes a few
   * seconds to kill them. A sharp swing of the view lets go of them.
   */
  private followPrey(dt: number, alive: boolean): boolean {
    const { chase } = this.s;
    if (!alive || !this.fight.on || !this.marked) return false;
    // From the lens, not from the germ: then the target ends up under the crosshair and not behind the player's own back.
    const eye = chase.camera.position;
    this.turnTo({ x: this.marked.x - eye.x, y: this.marked.y - eye.y, z: this.marked.z - eye.z }, dt, FOLLOW.gain, FOLLOW.top);
    return true;
  }
  /** While the germ goes somewhere by itself the view turns there, unless the player looks around. */
  private followAct(dt: number, alive: boolean): boolean {
    const { going } = this.pilot;
    if (!alive || !going || this.s.controls.lookIdle < 0.3 || this.fighting) return false;
    if (going.do === "run") {
      if (this.guide) this.turnTo({ x: this.guide.x - this.at.x, y: -6, z: this.guide.z - this.at.z }, dt, 3, 2.4);
    } else if (going.do !== "out") this.turnTo({ x: going.at.x - this.at.x, y: Math.min(0, going.at.y - this.at.y - 3), z: going.at.z - this.at.z }, dt, 4, 3.2);
    return true;
  }

  /** Seconds since the player's germ was last in a cell. */
  private outside = 9;
  /**
   * In a cell there is nothing to do but to wait. Meanwhile the view turns to the nearest enemy, who shows through its wall, and when it bursts there they
   * are: marked, and one click away. Whoever only pressed the action button went from cell to cell and saw nobody. A hand on the mouse ends it.
   */
  private showEnemy(dt: number, alive: boolean): boolean {
    this.outside = this.where >= 0 ? 0 : this.outside + dt;
    if (!alive || this.outside > 1.6 || this.fighting || this.s.controls.lookIdle < 0.8 || (this.pilot.going && this.where < 0)) return false;
    const near = this.nearest();
    if (!near || gap(near, this.at) > VEIL.fades) return false;
    const eye = this.s.chase.camera.position;
    this.turnTo({ x: near.x - eye.x, y: near.y - eye.y, z: near.z - eye.z }, dt, 3, 2.2);
    return true;
  }
  /** Somebody is near enough for a click to go for them, on the screen or not. */
  private get near(): boolean {
    const foe = this.nearest();
    return foe !== null && gap(foe, this.at) < FIGHT.through;
  }
  /** The enemy nearest to the player, wherever it is, but for one in its coat. */
  private nearest(): FighterSnap | null {
    const cloaked = (f: FighterSnap) => (f.flags & FLAG.trait) !== 0 && this.info[f.id].germ === "parasite";
    return (this.line.latest?.fighters ?? []).filter((f) => f.life === "alive" && this.side(f.id) === "foe" && !cloaked(f)).sort((a, b) => gap(a, this.at) - gap(b, this.at))[0] ?? null;
  }

  // ---------- What is around ----------

  private germStates(list: ReturnType<Timeline["fighters"]>, meId: number | null, dt: number, riding: boolean, depth: number): GermState[] {
    const byId = new Map(list.map((f) => [f.id, f]));
    this.looks++;
    return list.flatMap((f) => {
      const me = f.id === meId;
      const hidden = !me && !this.visible(f.where);
      const veil = me || riding ? 0 : this.veilOf(f, dt);
      if (hidden && veil < 0.02) return [];
      const info = this.info[f.id];
      let { x, y, z, yaw, pitch, flags } = f;
      if (f.life === "riding") ({ x, y, z } = riderAt(this.m.flight, depth, me ? 0 : f.id === 0 ? (meId ?? 0) : f.id)); // the player sits in front
      else if (me && f.life === "alive") {
        ({ x, y, z } = this.at);
        ({ yaw, pitch } = this.s.controls);
        const b = this.me.body;
        // In a fight it faces whom it fights, and not the middle of the picture.
        if (this.fight.on && this.marked) [yaw, pitch] = [yawOf(this.marked.x - x, this.marked.z - z), pitchOf(this.marked.x - x, this.marked.y - y, this.marked.z - z)];
        flags = (flags & ~(FLAG.dashing | FLAG.crossing | FLAG.gliding)) | (b.dashT > 0 ? FLAG.dashing : 0) | (b.crossT > 0 ? FLAG.crossing : 0) | (b.glide ? FLAG.gliding : 0);
      }
      if (f.life !== "riding") {
        // It lies along the slope it stands on, and stands on it and not in it.
        const { land } = this.s.space;
        const over = y - BODY_R - land.floor(x, z);
        if (over < 1.5) pitch = clamp(-(Math.sin(yaw) * land.gx + Math.cos(yaw) * land.gz) * 0.8, -0.7, 0.7);
        else pitch *= 0.4;
        y += STANDS[info.germ];
      }
      // Whoever comes down from the needle does so in a drop of spit.
      if (flags & FLAG.gliding) flags |= FLAG.safe;
      const aim = f.aim === 255 ? undefined : byId.get(f.aim);
      const prev = this.speeds.get(f.id);
      const b = this.me.body;
      const speed = me ? Math.hypot(b.vx, b.vz) : (prev?.v ?? 0);
      const state: GermState = {
        id: f.id, germ: info.germ, tint: info.tint, name: info.name, side: me ? "me" : this.side(f.id), life: f.life, where: f.where, x, y, z, yaw, pitch, speed, health: f.health, maxHealth: f.maxHealth,
        membrane: f.membrane, level: f.level, weapon: f.weapon, flags, attacks: f.attacks, held: flags & FLAG.rooted ? this.s.fx.heldBy({ x, y, z }, me ? "me" : this.side(f.id)) : undefined, ray: aim ? (aim.id === meId && !riding ? { x: this.at.x, y: this.at.y, z: this.at.z } : { x: aim.x, y: aim.y, z: aim.z }) : null, veil, hidden,
      };
      this.measure(f.id, x, y, z);
      return [state];
    });
  }
  private drop: Extract<GameEvent, { e: "drop" }> | null = null;
  private splashed = false;
  /** The airdrop: the needle comes down with it, lets go of it, and is drawn out again. Returns what is still in the air. */
  private airdrop(now: number): ItemState[] {
    const { needle, beacon, sounds, space } = this.s;
    const d = this.drop;
    const left = d ? (d.tick - this.line.clock) / TICK_HZ : -Infinity;
    if (!d || left < -AIRDROP.shows) {
      this.drop = null;
      this.splashed = false;
      beacon.update(null, 0);
      return [];
    }
    const floor = space.land.floor(d.x, d.z);
    const spot = { x: d.x, y: floor, z: d.z };
    beacon.update(spot, smoothstep(DROP.warn, DROP.warn - 2, left) * smoothstep(-AIRDROP.shows, 3 - AIRDROP.shows, left));
    const tip = floor + AIRDROP.high + 300 * (1 - smoothstep(DROP.warn, DROP.warn - 2.4, left));
    needle.update({ x: d.x, y: tip, z: d.z }, { x: 0.5, z: 1 }, DROP.fall - left, now);
    if (left <= 0) {
      if (!this.splashed) sounds.play("splash", { at: spot, range: 220 });
      this.splashed = true;
      return [];
    }
    // It hangs together, falls, and comes apart just before it is down.
    const k = clamp(1 - left / DROP.fall, 0, 1);
    const wide = 0.5 + 0.5 * k ** 6;
    return d.list.map((i, n) => ({
      id: -1 - n, kind: i.kind, where: OPEN, useful: true, x: d.x + (i.x - d.x) * wide, z: d.z + (i.z - d.z) * wide,
      y: lerp(tip - 4 - (n % 3) * 1.6, space.land.floor(i.x, i.z) + 1.3, k * k),
    }));
  }
  private looks = 0;
  private readonly veils = new Map<number, { blocked: boolean; shown: number }>();
  /** How much of a germ's shape shows through what is in between, 0..1. Looking at all of them takes a while, so but for the one marked each is looked at only now and then. */
  private veilOf(f: FighterSnap, dt: number): number {
    const v = this.veils.get(f.id) ?? { blocked: false, shown: 0 };
    this.veils.set(f.id, v);
    if ((this.looks + f.id) % 7 === 0 || f.id === this.marked?.germ) v.blocked = f.life === "alive" && !(f.flags & FLAG.trait && this.info[f.id].germ === "parasite") && !canSee({ x: this.at.x, y: this.at.y, z: this.at.z, where: this.where }, { x: f.x, y: f.y, z: f.z, where: f.where, r: 1 }, this.s.space);
    v.shown += ((v.blocked ? 1 : 0) - v.shown) * (1 - Math.exp(-dt * 7));
    return v.shown * (1 - smoothstep(VEIL.fades, VEIL.ends, gap(f, this.at)));
  }
  /** Speeds of the others, from how far they moved on screen. */
  private readonly speeds = new Map<number, { x: number; y: number; z: number; t: number; v: number }>();
  private measure(id: number, x: number, y: number, z: number): void {
    const t = this.line.clock / TICK_HZ;
    const p = this.speeds.get(id);
    if (!p) {
      this.speeds.set(id, { x, y, z, t, v: 0 });
      return;
    }
    if (t - p.t < 0.08) return;
    const v = Math.min(60, Math.hypot(x - p.x, y - p.y, z - p.z) / (t - p.t));
    Object.assign(p, { x, y, z, t, v: p.v * 0.6 + v * 0.4 });
  }
  private immuneStates(): ImmuneState[] {
    const mine = this.m.you === null ? -1 : this.info[this.m.you].team;
    // One that is after you shows from anywhere, like the killer T cell outside the cell you are in.
    return this.line.immune().filter((c) => this.visible(c.where) || c.target === this.m.you).map((c) => {
      this.measure(1000 + c.id, c.x, c.y, c.z);
      return {
        id: c.id, kind: c.kind, side: c.team === null ? "body" : c.team !== mine ? "foe" : this.m.mode === "solo" ? "me" : "mate", where: c.where, x: c.x, y: c.y + (c.kind === "twin" ? 0.2 : IMMUNE[c.kind].r * 0.42), z: c.z, yaw: c.yaw, speed: this.speeds.get(1000 + c.id)?.v ?? 0, health: c.health, mood: c.mood,
        onMe: c.target === this.m.you && c.target !== 255,
      };
    });
  }

  /** What is marked: whom the germ fights, or else what is under the crosshair. The server is told, so what is marked is what gets hit. */
  private get marked() {
    return this.fight.marked;
  }
  private aim(fighters: readonly FighterSnap[], immune: ImmuneState[], alive: boolean): void {
    const { controls, space, chase } = this.s;
    const self = this.line.latest?.self;
    if (!alive || !self || this.m.you === null) {
      this.fight.stop();
      this.fight.marked = null;
      return;
    }
    const list: Candidate[] = [];
    // All of them, drawn or not: whoever slips into a cell is still the one the germ is after.
    for (const f of fighters) if (this.side(f.id) === "foe" && (f.life === "alive" || f.life === "spore") && !(f.flags & FLAG.gliding)) list.push({ x: f.x, y: f.y, z: f.z, where: f.where, r: 1, mark: f.id, germ: f.id, immune: null, safe: (f.flags & FLAG.safe) !== 0, faint: (f.flags & FLAG.trait) !== 0 && this.info[f.id].germ === "parasite" });
    for (const c of immune) {
      if (c.side === "me" || c.side === "mate" || (c.mood === "calm" && c.kind !== "twin" && gap(c, this.at) > IMMUNE[c.kind].r + 7)) continue;
      list.push({ x: c.x, y: c.y, z: c.z, where: c.where, r: IMMUNE[c.kind].r * 0.8, mark: cellMark(c.id), germ: null, immune: c.id, second: c.kind !== "twin" });
    }
    const picked = this.fight.look({
      space, from: { x: this.at.x, y: this.at.y, z: this.at.z, where: this.where }, eye: chase.camera.position, yaw: controls.yaw, pitch: controls.pitch, range: self.weapon ? WEAPONS[self.weapon.id].range : GERM[this.info[this.m.you].germ].attack.range,
      cone: controls.touch ? ASSIST.touch : ASSIST.mouse, list, hurtBy: this.hurtBy && this.hurtBy.until > this.line.clock ? this.hurtBy.id : null, held: controls.attacking, sent: this.pilot.going !== null, runs: ranBy(controls.steer, controls.yaw), flick: controls.flick, now: performance.now() / 1000,
    });
    if (!picked) return;
    this.early = 0;
    controls.settle();
    this.pilot.letGo();
  }

  // ---------- The flat part ----------

  private placeAt(p: V3): PlaceId | null {
    const i = this.s.space.land.place(p.x, p.z);
    return i < 0 ? null : PLACES[i];
  }
  private placeNow(riding: boolean, alive: boolean): Place {
    const at = this.placeAt(this.at);
    return { in: riding ? "needle" : alive && this.me.body.glide ? "air" : this.where >= 0 ? "cell" : "land", at };
  }

  private hudState(germs: GermState[], immune: ImmuneState[], items: ItemState[], riding: boolean, watching: string | null, dt: number): HudState {
    const { space, chase } = this.s;
    const l = this.line.latest as Snapshot;
    const tick = this.line.clock;
    const { fever } = this.m;
    const self = l.self;
    const own = l.fighters.find((f) => f.id === this.m.you);
    const alive = own?.life === "alive";
    const place = this.placeNow(riding, alive);
    const circle = circleAt(fever, tick);
    const next = nextCircle(fever, tick);
    const inFire = alive && place.in !== "air" && safety(circle, this.at.x, this.at.z) < 0;
    this.hunted = alive ? (self?.hunted ?? 0) : 0;

    // The dead are in no snapshot. That it has happened is known by there being nothing left to steer.
    const fell = this.m.you !== null && !self && own?.life !== "spore";
    const beaten = fell && l.mates.every((m) => m.life === "dead");
    // A team that lives on may still come first. Whoever comes back after a lost line does not know any more.
    if (beaten && this.killer !== "") this.place ??= (this.m.mode === "solo" ? l.alive : l.teams) + 1;
    if (fell) this.deadFor += dt;
    const out = own?.life === "spore" ? { title: "Spore", text: "A teammate can wake you", over: false, again: false }
      : self ? null
      : {
        title: this.place !== null ? ordinal(this.place) : fell ? "Out" : "Watching",
        text: fell && this.killer !== "" && this.deadFor < 5 ? `${this.killer} got you` : watching === null ? "" : this.rushed ? `Bots play the rest at full speed. Watching ${watching}` : `Watching ${watching}`, over: true, again: !this.m.private,
      };

    const foes = new Map<number, Foe>();
    if (alive) {
      if (this.fought && this.fought.until > tick + 3 * TICK_HZ) foes.set(this.fought.id, { mark: "none", reached: false });
      if (this.hurtBy && this.hurtBy.until > tick) foes.set(this.hurtBy.id, { mark: "none", reached: false });
      if (this.marked?.germ != null) foes.set(this.marked.germ, { mark: this.fight.on ? "locked" : "aimed", reached: this.marked.reached });
    }
    // Whoever is out sees somebody else, and has to know whom.
    if (out?.over && l.eye !== own?.id) foes.set(l.eye, { mark: "none", reached: false });
    // Outside of the circle that comes next, and it comes soon: that is the one thing to know now.
    // Everything about the way into it goes by the way on foot. The straight line once led across the gap between the legs, into the skin.
    const goal = next ?? circle;
    const flies = place.in === "air";
    const outside = alive && !riding && safety(goal, this.at.x, this.at.z) < 0;
    const way = !outside ? null : flies ? [straightInto(this.at, goal)] : this.wayIn.from(this.at, goal);
    const ahead = along(this.at, way ?? [], GUIDE);
    const far = ahead.length;
    // The corners of the way change as one goes, and the sign must not jump with them.
    if (!way) this.guide = null;
    else if (!this.guide) this.guide = { x: ahead.x, z: ahead.z };
    const guide = this.guide;
    if (guide) for (const k of ["x", "z"] as const) guide[k] += (ahead[k] - guide[k]) * (1 - Math.exp(-dt * 5));
    const late = outside && !flies && timeToGo(this.m.fever, tick, far / RUN);
    this.flight = outside && !flies && mustRun(this.m.fever, this.at, tick, far) ? way : null;
    const markers = this.signs.build(chase.camera, {
      eye: this.at, where: this.where, germs, immune, items, mates: l.mates, nameOf: (id) => this.info[id].name, foes, biter: alive && this.bitten && this.bitten.until > tick ? this.bitten.id : null, alive,
      act: alive ? this.shownAct : null, safe: guide && (inFire || late) ? { at: { x: guide.x, y: space.land.floor(guide.x, guide.z) + 3, z: guide.z }, far } : null, pings: this.pings.filter((p) => p.near && p.until > tick), tag: riding || (alive && tick < this.downAt + 3 * TICK_HZ) ? this.at : null, twin: alive ? this.twin() : null, wordFor: (c) => this.wordFor(c),
      scent: alive && !riding && place.in !== "air" && !this.fight.on ? this.scentOf(germs) : null, touch: this.s.controls.touch,
      names: riding || flies ? this.names() : [], hiding: this.hunted > 0 || this.weak, calm: !this.fight.on && this.hunted === 0 && !inFire, pin: this.pin && (alive || riding) ? { x: this.pin.x, y: space.land.floor(this.pin.x, this.pin.z) + 3, z: this.pin.z } : null,
    });
    // With two in it nothing grows, and the ring would only cover the enemy.
    const contested = this.where >= 0 && !this.condemned && this.held().has(this.where);
    return {
      self: self && own && own.life !== "spore" ? {
        germ: this.info[own.id].germ, health: own.health, maxHealth: own.maxHealth, membrane: own.membrane, strain: Math.max(own.level, strain(this.cells)),
        traitIn: self.traitIn, dashIn: this.me.body.dashCd, weapon: self.weapon, progress: contested ? 0 : self.progress, held: self.rooted, doing: (own.flags & FLAG.trait) !== 0 ? (DOING[this.info[own.id].germ] ?? null) : null, got: this.got && this.line.clock < this.got.until ? this.got.name : null,
      } : null,
      place, aim: !self ? null : riding || flies ? (this.s.controls.touch ? null : "none") : !alive ? null : !this.marked ? "none" : this.marked.reached ? "near" : "far", chasing: alive && this.fight.on && this.marked?.reached === false, strike: alive && this.marked?.reached === true && (this.marked.germ !== null || this.fight.on || this.hunted === 0), alive: l.alive,
      banner: alive && !riding && place.in !== "air" ? this.lasting(inFire, late) : null,
      map: this.mapState(l, riding, alive, way),
      markers,
      body: alive || own?.life === "spore" ? chase.spot(this.at, 1.7) : null,
      act: this.button(riding, alive),
      out, kills: this.kills,
    };
  }
  private mapState(l: Snapshot, riding: boolean, alive: boolean, way: MapState["way"]): MapState {
    const tick = this.line.clock;
    const { fever, flight, downTick, emptyTick } = this.m;
    const i = stepAt(fever, tick);
    const next = nextCircle(fever, tick);
    const closing = next !== null && tick >= next.from;
    for (const [id, n] of this.noises) if (tick - n.at > NOISE.stay * TICK_HZ) this.noises.delete(id);
    return {
      me: { x: this.at.x, z: this.at.z, yaw: this.s.controls.yaw },
      circle: i > 1 || closing ? circleAt(fever, tick) : null, next: next && { x: next.x, z: next.z, r: next.r },
      timer: next && tick >= emptyTick ? { closing, seconds: ((closing ? next.to : next.from) - tick) / TICK_HZ } : null,
      mates: l.mates.filter((m) => m.life !== "dead").map((m) => ({ name: this.info[m.id].name, x: m.x, z: m.z, down: m.life === "spore" })),
      pings: this.pings.filter((p) => p.until > tick).map((p) => ({ x: p.at.x, z: p.at.z })),
      noises: [...this.noises.values()].map((n) => ({ x: n.x, z: n.z, age: clamp((tick - n.at) / (NOISE.stay * TICK_HZ), 0, 1) })),
      flight: riding || (alive && this.me.body.glide) ? { from: { x: flight.from.x, z: flight.from.z }, to: { x: flight.to.x, z: flight.to.z }, at: clamp((tick - downTick) / (emptyTick - downTick), 0, 1) } : null,
      pin: this.pin, drop: this.drop, way,
    };
  }
  /** Names over the places, for whoever looks for one to come down at. */
  private names(): { name: string; at: V3; near: boolean }[] {
    const { land } = this.s.space;
    // Twice for what there are two of, one on each side.
    return land.data.places.flatMap((p) => p.spots.filter(([x], i) => i === 0 || (i === 1 && Math.abs(x + p.spots[0][0]) < 20)).map(([x, z, r]) => ({ name: PLACE_NAME[p.id], at: { x, y: land.floor(x, z) + 22, z }, near: Math.hypot(x - this.at.x, z - this.at.z) < r + 45 })));
  }
  /** The twin that has just come out of the player. */
  private twin(): V3 | null {
    const l = this.line.latest;
    if (!l || this.line.clock > this.twinUntil) return null;
    const mine = l.immune.filter((c) => c.kind === "twin" && c.where === this.where && c.team === this.info[this.m.you ?? 0].team && gap(c, this.at) < 16);
    return mine.reduce<V3 | null>((a, b) => (a && gap(a, this.at) < gap(b, this.at) ? a : b), null);
  }
  /** What a white cell is, on the first of its kind that comes by. Not in the middle of a fight, when nobody reads. */
  private wordFor(c: ImmuneState): readonly [string, string] | null {
    if (c.kind === "twin") return null;
    let until = this.words.get(c.id);
    if (until === undefined && ![...this.words.values()].some((t) => t > this.line.clock) && this.marked?.germ == null && canSee({ ...this.at, where: this.where }, { ...c, r: IMMUNE[c.kind].r }, this.s.space) && this.s.coach.learn(`white-${c.kind}`)) this.words.set(c.id, (until = this.line.clock + 5 * TICK_HZ));
    return until !== undefined && until > this.line.clock ? IMMUNE_WORD[c.kind] : null;
  }
  /** The nearest enemy, if none is on the screen: seen or showing through something, one there is enough. */
  private scentOf(germs: readonly GermState[]): V3 | null {
    const shows = germs.some((g) => {
      if (g.side !== "foe" || g.life !== "alive" || gap(g, this.at) > VEIL.fades) return false;
      const p = this.signs.project(this.s.chase.camera, g);
      return !p.behind && p.x > 0 && p.x < innerWidth && p.y > 0 && p.y < innerHeight;
    });
    const near = shows ? null : this.nearest();
    return near && gap(near, this.at) < SCENT ? near : null;
  }
  /** What lasts, and how much longer: only the most urgent. */
  private lasting(inFire: boolean, late: boolean): HudState["banner"] {
    if (inFire) return { kind: "burning", text: "You burn", line: "Get into the circle", seconds: null };
    if (this.hunted > 0) return { kind: "hunted", text: "Hunted", line: late ? "Get into the circle" : this.where >= 0 ? (this.inDanger ? "Get out of here" : "Stay in here") : `Your kill woke the white cells. ${this.shownAct?.do === "enter" ? "Hide in a cell" : "Get away"}`, seconds: this.hunted };
    const next = nextCircle(this.m.fever, this.line.clock);
    if (!late || !next) return null;
    const closing = this.line.clock >= next.from;
    return { kind: "closing", text: closing ? "The fever is coming" : "Fever in", line: "Get into the circle", seconds: closing ? null : (next.from - this.line.clock) / TICK_HZ };
  }
  /** Somebody has just hurt the player. */
  private get struck(): boolean {
    return Math.max(this.hurtBy?.until ?? 0, this.bitten?.until ?? 0) > this.line.clock;
  }
  private deadFor = 0;
  /** Has been nearly dead, and has not recovered yet. */
  private wasLow = false;
  /** Seconds for which white cells still hunt the player. */
  private hunted = 0;
  /** 0..1: how hot it is here. */
  private heat = 0;
  /** Only bots are left, and the server plays the rest at full speed. */
  rushed = false;

  /** What is written on the action button. */
  private button(riding: boolean, alive: boolean): HudState["act"] {
    const { going } = this.pilot;
    // Not before it works: a button that does nothing looks broken.
    if (riding) {
      // One thing at a time: whoever is here for the first time is asked where to, and it jumps by itself. This is for those who do not say.
      const asked = !this.pin && !this.s.coach.knows("act") && this.line.clock < this.m.downTick + ASKED * TICK_HZ;
      return !asked && this.line.clock > this.m.downTick + BITE.hold * TICK_HZ ? { word: "Jump", icon: "leave", tone: "main", busy: false } : null;
    }
    const a = alive && !this.me.body.glide ? this.shownAct : null;
    if (!a) return null;
    const busy = going !== null;
    // Hunted or nearly dead, a cell is the way out, and that is what the button says.
    const flee = this.hunted > 0 || (this.weak && this.where < 0);
    switch (a.do) {
      case "enter": {
        // Into a cell with an enemy in it one goes after them.
        if (!flee && this.held().has(a.cell)) return { word: busy ? "Going in" : "Go in", icon: "enter", tone: this.fight.on && !busy ? "quiet" : "main", busy };
        const into = flee ? { word: busy ? "On the way" : "Hide", icon: "enter" as const, tone: "urgent" as const, busy } : { word: busy ? "Going in" : "Infect", icon: "enter" as const, tone: "main" as const, busy };
        // With an enemy marked nobody should be talked into a cell before it is needed.
        return !flee && !busy && this.fight.on ? { ...into, tone: "quiet" } : into;
      }
      case "run": return { word: busy ? "On the way" : "To the circle", icon: "dash", tone: "urgent", busy };
      case "out": return { word: busy ? "Getting out" : "Get out", icon: "leave", tone: this.condemned ? "urgent" : "quiet", busy };
      case "wake": return { word: busy ? "Waking" : "Wake", icon: "wake", tone: "main", busy };
    }
  }

  // ---------- Sound and first meetings ----------

  private listen(hud: HudState, now: number): void {
    const { sounds, controls, chase, fx } = this.s;
    sounds.hear(this.at.x, this.at.y, this.at.z, controls.yaw);
    const { place } = hud;
    sounds.place(place.in, place.at);
    const urgency = clamp(1 - (hud.alive - 1) / 23, 0, 1);
    const step = stepAt(this.m.fever, this.line.clock);
    sounds.music(step >= this.m.fever.steps.length - 1 ? "last" : "match", urgency);
    // The patient's heart is the clock of the match.
    // Hunted or nearly dead, it is one's own that races.
    const hunted = this.hunted > 0 || (hud.self !== null && hud.self.health < hud.self.maxHealth * LOW);
    sounds.heartbeat(now, Sounds.tempo(urgency) * (hunted ? 1.8 : 1), hunted ? 1.5 : 0.75);
    sounds.loop("infect", hud.self && place.in === "cell" && hud.self.progress > 0 ? 0.7 + hud.self.progress * 0.3 : 0, 1 + (hud.self?.progress ?? 0) * 0.6);
    sounds.loop("burn", this.heat === 1 ? 0.9 : 0);
    // The wall of fire, the rivers and the wind are heard from as near as they are.
    const circle = circleAt(this.m.fever, this.line.clock);
    const wall = this.line.clock >= this.m.fever.steps[1].from ? Math.abs(safety(circle, this.at.x, this.at.z)) : 1e9;
    const high = place.in === "needle" || place.in === "air";
    sounds.loop("fire", high ? 0 : clamp(1 - wall / 80, 0, 1) ** 1.5);
    sounds.loop("river", high ? 0 : clamp(1 - this.riverAway() / 40, 0, 1) ** 1.5);
    const b0 = this.me.body;
    if (place.in === "air") {
      const dive = smoothstep(22, 40, -b0.vy);
      sounds.loop("glide", 0.75 + 0.25 * dive, 1 + 0.2 * dive);
    }
    sounds.feet(this.step, Math.hypot(b0.vx, b0.vz), hud.self && b0.ground && !high ? this.s.space.land.kind(b0.x, b0.z) : null);
    this.feet(b0, place);
    const firing = this.line.latest?.fighters.some((f) => f.aim !== 255 && gap(f, this.at) < 60) ?? false;
    sounds.loop("beam", firing ? 0.7 : 0);

    const self = hud.self;
    if (self) {
      if (self.traitIn === 0 && !this.wasReady) sounds.play("trait_ready", { gain: 0.6 });
      this.wasReady = self.traitIn === 0;
      if (this.lastWeapon && !self.weapon) {
        sounds.play("empty");
        if (isWeapon(this.lastWeapon)) this.s.hud.say("news", `${WEAPONS[this.lastWeapon].name} used up`, this.s.coach.learn("spent") ? "Your own attack never runs out" : null);
      }
      this.lastWeapon = self.weapon?.id ?? null;
    }
    // Squeezing through a wall.
    const b = this.me.body;
    if (self && b.crossT > 0 && !this.crossing) {
      sounds.play(b.to >= 0 ? "cross_in" : "cross_out");
      fx.spawn({ kind: "cross", at: { x: this.at.x, y: this.at.y, z: this.at.z }, side: "me" });
      chase.jolt(0.25);
    }
    this.crossing = b.crossT > 0;
    if (self && b.dashT > 0 && !this.dashing) {
      sounds.play("dash");
      if (this.help.turns) chase.rush();
      this.s.coach.learn("dash");
    }
    this.dashing = b.dashT > 0;
    this.attackSounds();
    this.immuneSounds();
    if (self && this.wasRiding && place.in !== "needle") sounds.play("eject");
    this.wasRiding = place.in === "needle";
  }
  private wasRiding = false;
  /** Seconds since the last frame. */
  private step = 0;
  /** How the germ moved up and down in the last frame. */
  private foot = { ground: true, vy: 0, wet: false };
  /** Jumping, landing, being thrown up by a globe of fat, falling into a river. */
  private feet(b: { ground: boolean; vy: number; x: number; y: number; z: number; glide: boolean }, place: Place): void {
    const { sounds, chase, fx } = this.s;
    const was = this.foot;
    const wet = b.ground && this.s.space.land.wet(b.x, b.z);
    this.foot = { ground: b.ground, vy: b.vy, wet };
    if (place.in !== "land" && place.in !== "air") return;
    if (b.vy > 24 && was.vy < 5) sounds.play("bounce");
    else if (was.ground && !b.ground && b.vy > 8) {
      sounds.play("jump");
      this.s.coach.learn("jump");
    } else if (!was.ground && b.ground && was.vy < -FALL) {
      const hard = clamp(-was.vy / 40, 0.2, 1);
      sounds.play(wet ? "splash" : "land", { gain: 0.5 + hard });
      if (hard > 0.4) {
        chase.jolt(hard * 0.6);
        fx.spawn({ kind: "cross", at: { x: b.x, y: b.y, z: b.z }, side: "me" });
      }
    } else if (wet && !was.wet && was.ground) sounds.play("splash", { gain: 0.6 });
  }
  private riverAt = { d: 1e9, x: 1e9, z: 0 };
  /** Units to the nearest river. Worked out anew when the player has moved a little. */
  private riverAway(): number {
    const r = this.riverAt;
    if (Math.hypot(r.x - this.at.x, r.z - this.at.z) < 4) return r.d;
    let d = 1e9;
    for (const { pts } of this.s.space.land.data.rivers) for (let i = 0; i < pts.length; i += 5) d = Math.min(d, Math.hypot(pts[i] - this.at.x, pts[i + 2] - this.at.z) - pts[i + 3]);
    this.riverAt = { d: Math.max(0, d), x: this.at.x, z: this.at.z };
    return this.riverAt.d;
  }
  private readonly moods = new Map<number, string>();
  /** You hear an immune cell open up before it hits. */
  private immuneSounds(): void {
    for (const c of this.line.latest?.immune ?? []) {
      const before = this.moods.get(c.id);
      this.moods.set(c.id, c.mood);
      if (before === undefined || before === c.mood || c.kind === "twin") continue;
      const at = { x: c.x, y: c.y, z: c.z };
      if (c.mood === "striking" && c.kind === "macrophage") this.s.sounds.play("macrophage_windup", { at, range: 60 });
      else if (before === "striking") this.s.sounds.play(c.kind === "macrophage" ? "macrophage_strike" : c.kind === "tcell" ? "tcell_strike" : "neutrophil_strike", { at, range: 60 });
    }
  }
  private crossing = false;
  private dashing = false;
  private readonly heard = new Map<number, number>();
  /** Each germ's own attack, heard from where it happens. */
  private attackSounds(): void {
    for (const f of this.line.latest?.fighters ?? []) {
      const before = this.heard.get(f.id);
      this.heard.set(f.id, f.attacks);
      if (before === undefined || before === f.attacks) continue;
      // Whoever shoots shows on the map, as far as one can hear them.
      if (this.side(f.id) === "foe" && gap(f, this.at) < NOISE.far) this.noises.set(f.id, { x: f.x, z: f.z, at: this.line.clock });
      if (gap(f, this.at) > 90) continue;
      const at = f.id === this.m.you ? undefined : { x: f.x, y: f.y, z: f.z };
      const kind = GERM[this.info[f.id].germ].attack.kind;
      const sound = f.weapon === "sickle" || f.weapon === "acid" || f.weapon === "phages" || f.weapon === "clot" ? f.weapon : f.weapon === "nerve" ? null : kind === "shots" ? (this.info[f.id].germ === "virus" ? "virion" : "toxin") : kind === "lunge" ? "drill" : null;
      if (sound) this.s.sounds.play(sound, { at, gain: at ? 0.7 : 0.6 });
    }
  }

  /** Everything that is said, and that is not much: one line at a time, and only what the picture cannot say by itself. */
  private tell(hud: HudState, dt: number, now: number): void {
    const { coach, hud: ui, sounds, chase, controls } = this.s;
    const l = this.line.latest;
    if (!l) return;
    this.wasIn = this.where;
    const me = hud.self;
    const hunted = this.hunted > 0;
    if (me && hunted !== this.wasHunted) {
      if (hunted) {
        // A blink of darkness with nothing in it but the own germ. A change of light is seen from the corner of the eye, a word is not.
        this.night = 0.32;
        chase.jolt(0.5);
      } else if (!this.struck) ui.say("news", "They have lost you");
      sounds.play(hunted ? "hunted" : "ui_back");
    }
    this.wasHunted = me !== null && hunted;
    // Two of three went from half their health to nothing in a brawl and never knew that it was time to run, nor that a cell heals.
    const low = me !== null && me.health < me.maxHealth * LOW;
    if (low && !this.wasLow && !hunted && this.where === OPEN) ui.say("danger", "Nearly dead", this.shownAct?.do === "enter" ? "A cell heals you" : null);
    this.wasLow = me !== null && me.health < me.maxHealth * (this.wasLow ? 0.55 : LOW);

    const { place } = hud;
    if (place.at !== this.inPlace.at) this.inPlace = { at: place.at, since: now };
    // Once one is well inside, and if something else is being said a moment later: whoever has just come down wants to know where.
    if (place.at !== null && place.at !== this.lastPlace && place.in !== "needle" && place.in !== "air" && now - this.inPlace.since > 1 && (!me || (!hud.banner && ui.say("place", PLACE_NAME[place.at])))) this.lastPlace = place.at;
    // Whoever comes into the player's cell is announced: nobody watches its wall all the time, and it looked like any other infection.
    const guest = me !== null && this.where >= 0 && this.held().has(this.where);
    if (guest && this.alone === this.where) {
      ui.say("danger", "Enemy inside");
      sounds.play("hit_cell");
    }
    this.alone = me && this.where >= 0 && !guest ? this.where : null;
    const doomed = me !== null && this.condemned;
    if (doomed && !this.wasDoomed) ui.say("danger", "Get out", "A killer T cell is killing this cell");
    this.wasDoomed = doomed;
    // The circle: everybody is told when it begins to close in, and the corner map swells so that one looks.
    const step = Math.max(1, stepAt(this.m.fever, this.line.clock));
    const next = nextCircle(this.m.fever, this.line.clock);
    const closing = next !== null && this.line.clock >= next.from;
    // What was so when the player came in is no news.
    this.told ??= { step, closing };
    if (step !== this.told.step) {
      sounds.play("circle_closed");
      this.told = { step, closing: false };
      if (step < this.m.fever.steps.length) ui.alarm();
    }
    if (closing && !this.told.closing) {
      this.told.closing = true;
      sounds.play("circle_closes");
      ui.alarm();
      if (me && hud.banner === null) ui.say("news", step >= this.m.fever.steps.length - 1 ? "Last circle" : "The fever closes in");
    }
    while (this.pings.length > 0 && this.pings[0].until < this.line.clock) this.pings.shift();

    // One thing to learn at a time, and only while nothing else is being said.
    if (ui.mapOpen) coach.learn("map");
    this.quietFor = ui.silent ? this.quietFor + dt : 0;
    const germ = me?.germ ?? null;
    // The first cell bursts in three seconds, so what it is has to be said at once.
    // And what to do in the drop, or one presses the first key one can think of.
    const first = (hud.place.in === "cell" && !coach.knows("inside")) || (hud.place.in === "needle" && !coach.knows("goal"));
    if (me && germ && (this.quietFor > 0.6 || first) && !ui.mapOpen) {
      const lesson = coach.lesson({ place: hud.place, act: hud.act, marked: this.pin !== null, ring: me.progress > 0, foe: this.marked?.germ != null || this.near, river: this.s.space.drifts(this.me.body), busy: hud.banner !== null || this.fight.on || this.struck, trait: me.traitIn === 0 ? germ : null, found: this.found && this.found.until > this.line.clock ? this.found.kind : null, touch: controls.touch }, now);
      if (lesson) {
        ui.say("lesson", lesson.text, lesson.line);
        coach.tell(lesson, now);
        if (lesson.id.startsWith("item-")) this.found = null;
        this.pointed = { id: lesson.id, at: lesson.point, until: now + 5 };
      }
    }
    if (this.pointed) {
      const { id, until } = this.pointed;
      // What only explains something is known as soon as it is told. It goes on pointing until its time is up, or the trait is used.
      const tells = id.startsWith("about-") || id.startsWith("item-") || id === "inside" || id === "circle" || id === "goal";
      const done = tells ? coach.knows(id.replace("about", "trait")) && id.startsWith("about-") : coach.knows(id) || (id === "infect" && this.where >= 0) || (id === "act" && place.in !== "needle");
      // "Jump out" was still to be read in the blood, above a button that said something else.
      if (done) ui.hush("lesson");
      // Nobody reads what a trait does in the middle of a fight, and it stood right over the enemy.
      if (tells && this.fight.on) ui.hush("lesson");
      if (now > until || done) this.pointed = null;
    }
    ui.point(this.pointed?.at ?? null);
    const grown = coach.knows("infect");
    ui.known({ attack: coach.knows("attack"), trait: germ !== null && coach.knows(`trait-${germ}`), dash: coach.knows("dash"), jump: coach.knows("jump"), map: coach.knows("map"), showTrait: grown, showDash: grown });
  }
  private wasDoomed = false;
  /** The tick until which the twin is pointed out: it comes up beside its owner, and behind a hump of the ground nobody saw it. */
  private twinUntil = 0;
  /** What was picked up last, until it is old news. */
  private got: { name: string; until: number } | null = null;
  /** The first of a kind that was picked up, until it is old news. */
  private found: { kind: ItemKind; until: number } | null = null;
  private pointed: { id: string; at: Thing | null; until: number } | null = null;

  /** It is over. `place`: that of the player's team, or null for somebody who only watched. `won`: who did, as a sentence. */
  end(place: number | null, won: string): void {
    this.stop();
    // Whoever fell as the last one saw every sign vanish, and never knew that they were dead.
    const mine = this.killer !== "" && this.deadFor < 5;
    this.s.hud.finish(place === 1 ? "You win" : place === null ? "Over" : ordinal(place), place === 1 ? "" : mine ? `${this.killer} got you` : won);
  }
  private stop(): void {
    this.over = true;
    this.s.controls.enabled = false;
    for (const loop of ["infect", "burn", "beam", "fire", "river", "glide"] as const) this.s.sounds.loop(loop, 0);
  }
  dispose(): void {
    if (!this.over) this.stop();
    this.s.hud.visible(false);
    env.uMyVeil.value = env.uDread.value = env.uNight.value = env.uHeat.value = 0;
    const { s } = this;
    s.germs.update([], 0, 0);
    s.germs.updateTwins([]);
    s.immune.update([], 0, []);
    s.items.update([], 0);
    s.shots.update([], 0, 0);
    s.needle.group.visible = false;
    s.shadows.update([]);
    s.beacon.update(null, 0);
    s.land.setFever(null);
  }
}

/** Rounds an input the way the wire does. */
function quantize(i: Input): Input {
  const T = Math.PI * 2;
  return {
    ...i, mx: Math.max(-1, Math.round(clamp(i.mx, -1, 1) * 127) / 127), mz: Math.max(-1, Math.round(clamp(i.mz, -1, 1) * 127) / 127),
    yaw: Math.round((((i.yaw % T) + T) % T) * (65535 / T)) * (T / 65535), pitch: Math.max(-1.5, (Math.round((clamp(i.pitch, -1.5, 1.5) / 1.5) * 127) / 127) * 1.5),
  };
}
