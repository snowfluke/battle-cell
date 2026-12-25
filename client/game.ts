import * as THREE from "three";
import { Pilot, type Scene } from "../shared/act.ts";
import { NO_MARK, canSee, cellMark } from "../shared/aim.ts";
import { BTN, type Input } from "../shared/body.ts";
import { FIGHT, Fight, type Candidate } from "../shared/fight.ts";
import { circleAt, feverDps, feverHeat, organStatus, shutOrgans } from "../shared/fever.ts";
import { WEAPONS, isWeapon, takes, type Item, type ItemKind } from "../shared/items.ts";
import { angleDelta, clamp, gap, lookDir, pitchOf, smoothstep, yawOf, type V3 } from "../shared/math.ts";
import { riderAt } from "../shared/needle.ts";
import { FLAG, encodeInput, type DeathCause, type FighterInfo, type FighterSnap, type GameEvent, type MatchMsg, type Snapshot } from "../shared/protocol.ts";
import { ASSIST, BITE, DT, GERM, IMMUNE, LOW, ORGAN_TEXT, TICK_HZ, strain } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE, type OrganId, type Space, type Where } from "../shared/world.ts";
import { Sounds } from "./audio.ts";
import type { ChaseCamera } from "./camera.ts";
import { IMMUNE_WORD, type Coach, type Thing } from "./coach.ts";
import type { Controls } from "./input.ts";
import { OPENER_CUES, type Opener } from "./intro/opener.ts";
import type { Net } from "./net.ts";
import { Predictor } from "./predict.ts";
import type { Fx } from "./render/fx.ts";
import type { GermsView } from "./render/germs-view.ts";
import type { ImmuneView } from "./render/immune-view.ts";
import type { ItemsView } from "./render/items-view.ts";
import type { NeedleView } from "./render/needle-view.ts";
import { env } from "./render/shaders.ts";
import type { ShotsView } from "./render/shots-view.ts";
import type { WorldView } from "./render/world-view.ts";
import type { Settings } from "./settings.ts";
import { Signs, type Foe } from "./signs.ts";
import type { Cause, Doer, GermState, HudState, ImmuneState, ItemState, MapSpot, OrganStatus, Place, ShotState, Side } from "./state.ts";
import { Timeline } from "./timeline.ts";
import { ordinal } from "./ui/dom.ts";
import type { Hud } from "./ui/hud.ts";

/** Everything that outlives a match and is handed from one to the next. */
export interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  space: Space;
  world: WorldView;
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

/** Units per second of the middle of the great vessels, for the red cells there. */
const TORRENT = 150;
/** How far the camera stays from the needle's tip. */
const NEEDLE_ARM = 27;
/** Seconds an organ has to stay open after the germ has got there, or it does not get off there by itself. */
const WORTH_SECONDS = 38;
/** How fast the view goes after whom the germ is fighting, in radians a second. */
const FOLLOW = { top: 4.2, gain: 9 } as const;
/** Units within which other germs show through whatever is in between, and at which that begins to fade. In a body this full one was near for half of the time, and in sight for a thirtieth. */
const VEIL = { fades: FIGHT.through, ends: FIGHT.away } as const;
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
const burns = (organ: OrganId): string => `${ORGAN_TEXT[organ].name} ${organ === "lungs" ? "burn" : "burns"}`;

export class Game {
  private readonly line: Timeline;
  private readonly me: Predictor;
  private readonly signs: Signs;
  /** The action button, and what the germ does by itself. */
  private readonly pilot: Pilot;
  /** What the server was last told about the organ picked on the map. */
  private goal = -1;
  /** The germ that hurt the player last, and the white cell that did, and until when that is worth turning round for. */
  private hurtBy: { id: number; until: number } | null = null;
  private bitten: { id: number; until: number } | null = null;
  /** Whom the player hit last. If it goes into a cell, the button leads after it. */
  private fought: { id: number; until: number } | null = null;
  /** Whom the germ goes for, and how it gets there. */
  private readonly fight = new Fight();
  private readonly info: FighterInfo[];
  private readonly items = new Map<number, Item>();
  private readonly loop: number;
  private seq = 0;
  private due = 0;
  private cells = 0;
  private readonly at = new THREE.Vector3();
  private where: Where = TISSUE;
  /** How far the blood in the great vessels has come. */
  private drift = 0;
  private over = false;
  /** When this germ left the needle. */
  private outAt = Infinity;
  /** Seconds until the next ring round the way out. */
  private doorT = 0;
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
  private readonly pings: { by: string; at: V3; /** In the same place, so a sign can point at it. */ near: boolean; until: number }[] = [];
  private lastPlace = "";
  private wasIn: Where | null = null;
  /** The cell the player has to themselves. */
  private alone: Where | null = null;
  private wasReady = true;
  private lastWeapon: ItemKind | null = null;
  /** How far each cell nearby is infected, eased, for its glow. */
  private readonly glow = new Map<number, number>();
  private announced = new Set<string>();
  /** `help` is read all the time, so a change in the settings counts at once. */
  constructor(private readonly s: Stage, private readonly net: Net, private readonly m: MatchMsg, private readonly help: Readonly<Pick<Settings, "auto" | "turns">>) {
    s.space.burst.fill(0);
    s.space.shut.fill(0);
    s.space.leaving.fill(0);
    for (const c of m.burst) s.space.burst[c] = 1;
    for (const i of m.items) this.items.set(i.id, i);
    this.info = m.fighters;
    this.line = new Timeline(s.space);
    this.me = new Predictor(s.space);
    this.signs = new Signs();
    this.pilot = new Pilot(s.space.world);
    this.loop = Math.max(...s.space.world.data.tubes.map((t, i) => (t.kind === "trunk" ? s.space.world.tubeLength[i] : 0)));
    s.controls.enabled = true;
    s.controls.yaw = Math.PI * 0.75;
    s.controls.pitch = -0.25;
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
            if (e.by !== null) this.hurtBy = { id: e.by, until };
            else if (white) {
              const biter = this.line.latest?.immune.filter((c) => c.kind === e.w).sort((a, b) => Number(b.target === you) - Number(a.target === you) || gap(a, this.at) - gap(b, this.at))[0];
              if (biter) this.bitten = { id: biter.id, until };
            }
            const cause: Cause = fever ? "fever" : e.by === null ? "body" : "foe";
            hud.hurt(cause, clamp(e.dmg / 30, 0.15, 1));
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
          const c = space.world.data.cells[e.cell];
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
          if (e.by === you) coach.learn(`trait-${g}`);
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
        case "took": {
          const i = this.items.get(e.id);
          this.items.delete(e.id);
          if (!i) break;
          fx.spawn({ kind: i.kind === "sugar" ? "heal" : "take", at: i, side: this.side(e.by) });
          if (e.by === you) {
            sounds.play(isWeapon(i.kind) ? "take_weapon" : i.kind === "sugar" ? "heal" : "membrane");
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
          const { world } = this.s.space;
          const organ = world.organAt(e.x, e.y, e.z);
          const near = organ === world.organAt(this.at.x, this.at.y, this.at.z) && gap(at, this.at) < 200;
          this.pings.push({ by: this.info[e.by].name, at, near, until: this.line.clock + (near ? 6 : 10) * TICK_HZ });
          // The way to another organ leads through the blood, so an arrow straight at it would only mislead.
          if (!near && organ >= 0) hud.say("news", `${e.by === you ? "You" : this.info[e.by].name}: ${ORGAN_TEXT[ORGANS[organ]].name}`);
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
    this.line.advance(dt);
    this.drift += dt * TORRENT;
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
    shutOrgans(s.space, this.m.fever, Math.round(this.line.clock));

    const own = latest.fighters.find((f) => f.id === this.m.you);
    const riding = own?.life === "riding";
    const alive = own?.life === "alive";
    this.input(dt, alive);
    if (this.pilot.goal !== this.goal) {
      this.goal = this.pilot.goal;
      this.net.send({ t: "go", organ: this.goal });
    }

    const fighters = this.line.fighters();
    const depth = clamp((this.line.clock - this.m.downTick) / (this.m.emptyTick - this.m.downTick), 0, 1);
    let watching: string | null = null;
    if (alive && latest.self) {
      this.me.place(this.due, dt, this.at);
      this.where = this.me.body.where;
    } else if (riding && this.m.you !== null) {
      Object.assign(this.at, riderAt(s.space.world.data.needle, depth, 0));
      this.where = TISSUE;
    } else {
      const f = fighters.find((x) => x.id === (own?.life === "spore" ? own.id : latest.eye));
      if (f) {
        this.at.lerp(new THREE.Vector3(f.x, f.y, f.z), this.at.distanceTo(new THREE.Vector3(f.x, f.y, f.z)) > 40 ? 1 : 1 - Math.exp(-dt * 14));
        this.where = f.where;
        watching = f.id === this.m.you ? null : this.info[f.id].name;
      }
    }
    if (alive && this.outAt === Infinity) this.outAt = this.line.clock;
    this.early = alive ? this.early - dt : 0;
    // "Get out" is no answer to it: nobody pressed that, and it would throw them out of their hiding place.
    if (this.early > 0 && this.shownAct && this.shownAct.do !== "out" && !this.pilot.going) {
      this.early = 0;
      this.pilot.press();
    }
    // What a germ was on its way to is over when it falls. Woken up again it stays with whoever woke it.
    if (!alive && !riding) this.pilot.stopIt();
    if (this.help.turns && !this.followPrey(dt, alive) && !this.followAct(dt, alive) && !this.showEnemy(dt, alive)) this.followStream(dt, alive);
    const { yaw, pitch } = s.controls;
    s.chase.update(this.at, this.where, yaw, pitch, s.space, dt, now * 1000, riding ? NEEDLE_ARM : undefined);
    env.uMe.value.copy(this.at);
    env.uMyVeil.value += ((this.hidesTarget() ? 0.6 : 0) - env.uMyVeil.value) * (1 - Math.exp(-dt * 9));

    // The colour goes at once and comes back slowly. Where it burns that is what counts, and the picture stays as it is.
    const dread = alive && this.hunted > 0 && this.heat < 1 ? 1 : 0;
    env.uDread.value += (dread - env.uDread.value) * (1 - Math.exp(-dt * (dread ? 12 : 2.2)));
    this.night = Math.max(0, this.night - dt);
    env.uNight.value = clamp(this.night / 0.25, 0, 1);
    // The fever shows in the picture itself. It comes fast and goes slowly.
    this.heat = alive ? feverHeat(this.m.fever, s.space.world, this.at, this.line.clock) : 0;
    env.uHeat.value += (this.heat - env.uHeat.value) * (1 - Math.exp(-dt * (this.heat > env.uHeat.value ? 6 : 2.2)));

    // Above zero for the player's own team, below for an enemy, which shows in another colour.
    for (const c of latest.sick) this.glow.set(c.cell, (this.glow.get(c.cell) ?? 0) * 0.85 + (this.side(c.by) === "foe" ? -c.progress : c.progress) * 0.15);
    for (const [cell, v] of this.glow) if (!latest.sick.some((c) => c.cell === cell)) Math.abs(v) < 0.02 ? this.glow.delete(cell) : this.glow.set(cell, v * 0.94);
    const act = alive ? this.shownAct : null;
    const picked = act?.do === "enter" ? act.cell : -1;
    const held = this.held();
    const doomed = this.doomed();
    s.world.update(s.chase.camera, this.where, this.drift, (c) => {
      const v = this.glow.get(c) ?? 0;
      // An enemy in a cell shows at once, before anything has grown.
      return (held.has(c) ? -Math.max(Math.abs(v), 0.01) : v) + (c === picked ? 4 : 0) + (doomed.has(c) ? 8 : 0);
    }, dt);

    s.world.setRings((organ) => {
      const st = organStatus(this.m.fever, organ, this.line.clock);
      return st === "closed" || st === "closing" ? st : "open";
    });
    // The edge of the last circle is a wall of heat one can see.
    const circle = circleAt(this.m.fever, this.line.clock);
    s.world.setDome(this.line.clock >= this.m.fever.at[4] && circle.r > 0 ? circle : null);
    const germs = this.germStates(fighters, own?.id ?? null, dt, riding, depth);
    this.doorT -= dt;
    // A sign alone does not show which spot of all those walls it means.
    const door = act && (act.do === "out" || (act.do === "way" && act.to === "blood" && this.where === TISSUE)) ? act : null;
    if (door && this.doorT <= 0) {
      this.doorT = 0.8; // often enough that there is always one to be seen
      // A little this side of the wall, or it would be hidden in there.
      const k = Math.min(1, (door.do === "way" ? 3 : 1) / Math.max(gap(door.at, this.at), 0.1));
      s.fx.spawn({ kind: "door", urgent: door.do === "way", at: { x: door.at.x + (this.at.x - door.at.x) * k, y: door.at.y + (this.at.y - door.at.y) * k, z: door.at.z + (this.at.z - door.at.z) * k } });
    }
    const immune = this.immuneStates();
    const carries = latest.self && own ? { health: own.health, maxHealth: own.maxHealth, membrane: own.membrane, weapon: latest.self.weapon } : null;
    const items: ItemState[] = [...this.items.values()].filter((i) => gap(i, this.at) < 130 && this.visible(i.where)).map((i) => ({ ...i, useful: !carries || takes(carries, i) }));
    const shots: ShotState[] = this.line.shots().filter((x) => this.visible(x.where)).map((x) => ({ id: x.id, kind: x.kind, side: this.side(x.owner), x: x.x, y: x.y, z: x.z, dir: x.dir, where: x.where }));
    s.germs.update(s.chase.inside && !riding ? germs.filter((g) => g.side !== "me") : germs, dt, now);
    s.germs.updateTwins(immune.filter((c) => c.kind === "twin"));
    s.immune.update(immune.filter((c) => c.kind !== "twin"), dt, this.marked?.germ == null ? [this.at] : [this.at, this.marked]);
    s.items.update(items, now);
    s.shots.update(shots, dt, now);
    s.fx.update(dt, now);
    const needleOut = (this.line.clock - this.m.emptyTick) / TICK_HZ;
    s.needle.group.visible = needleOut < 9 && this.where === TISSUE;
    if (s.needle.group.visible) s.needle.update(depth + Math.max(0, needleOut) * 0.12, now);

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
    if (!this.rehearsed && s.world.has("skin")) this.rehearse();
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
    const { needle } = s.space.world.data;
    const riders = this.info.map((f): GermState => ({
      id: f.id, germ: f.germ, tint: f.tint, name: f.name, side: this.side(f.id), life: "riding", where: TISSUE, ...riderAt(needle, 0, f.id), yaw: 0, pitch: 0, speed: 0, health: 1, maxHealth: 1, membrane: 0, level: 0, weapon: null, flags: 0, attacks: 0, ray: null,
    }));
    const at = riderAt(needle, 0, 0);
    s.chase.update(at, TISSUE, s.controls.yaw, s.controls.pitch, s.space, DT, 0, NEEDLE_ARM);
    env.uMe.value.set(at.x, at.y, at.z);
    s.world.update(s.chase.camera, TISSUE, 0, () => 0, DT);
    s.germs.update(riders, DT, 0);
    s.items.update([...this.items.values()].filter((i) => i.where === TISSUE && gap(i, at) < 130).map((i) => ({ ...i, useful: true })), 0);
    s.needle.group.visible = true;
    const picture = new THREE.WebGLRenderTarget(64, 36);
    s.renderer.setRenderTarget(picture);
    s.renderer.render(s.scene, s.chase.camera);
    s.renderer.setRenderTarget(null);
    picture.dispose();
  }

  /** Things in a vessel show through its wall from the tissue; everything else only shows from the same place. */
  private visible(where: Where): boolean {
    return where === this.where || (where < 0 && (this.where === TISSUE || (this.where >= 0 && this.s.world.lensOut)));
  }
  /** Next one to watch. */
  next(): void {
    if (this.line.latest && !this.line.latest.self) this.net.send({ t: "watch" });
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
    return a?.do === "out" && (this.where === TISSUE || (this.where >= 0 && !this.inDanger)) ? null : a;
  }
  /** Nobody outside can get at a germ in a cell. That leaves an enemy in the same one, and the killer T cell. */
  private get inDanger(): boolean {
    return this.condemned || this.held().has(this.where);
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
  /** An organ was picked on the body map: go there, and let the team know. */
  travel(organ: OrganId): void {
    const own = this.line.latest?.fighters.find((f) => f.id === this.m.you);
    const i = ORGANS.indexOf(organ);
    // In the needle one may already plan ahead.
    if (own?.life !== "alive" && own?.life !== "riding") return;
    const status = organStatus(this.m.fever, i, this.line.clock);
    if (status === "closing" || status === "closed") {
      this.s.hud.say("news", burns(organ));
      return;
    }
    const { world } = this.s.space;
    if (world.organAt(this.at.x, this.at.y, this.at.z) !== i) {
      this.pilot.travel(i);
      this.s.hud.hush("lesson");
      this.s.hud.say("news", `To the ${ORGAN_TEXT[organ].name.toLowerCase()}`);
    } else this.pilot.stopIt();
    if (this.m.mode === "solo") return;
    const [x, y, z] = world.data.organs[i].c;
    this.net.send({ t: "ping", x, y, z });
  }
  /** Marks what is under the crosshair for the team. */
  ping(): void {
    if (this.m.mode === "solo" || !this.line.latest?.self) return;
    const { space, controls } = this.s;
    let at: V3 = { x: this.at.x, y: this.at.y, z: this.at.z };
    if (this.marked) at = { x: this.marked.x, y: this.marked.y, z: this.marked.z };
    else {
      const d = lookDir(controls.yaw, controls.pitch);
      for (let t = 2; t <= 60; t += 2) {
        const p = { x: this.at.x + d.x * t, y: this.at.y + d.y * t, z: this.at.z + d.z * t };
        if (space.clearance(this.where, p.x, p.y, p.z) < 0.5) break;
        at = p;
      }
    }
    this.net.send({ t: "ping", ...at });
  }
  /** What the pilot has to know. */
  private scene(): Scene {
    const l = this.line.latest;
    const { space, controls } = this.s;
    const b = this.me.body;
    const { fever } = this.m;
    return {
      space, p: b, where: b.where, eye: this.s.chase.camera.position, yaw: controls.yaw, pitch: controls.pitch, way: l?.self?.way ?? null,
      taken: this.held(),
      doomed: this.doomed(),
      hiding: this.hunted > 0 || this.weak,
      refuge: this.fought && this.fought.until > this.line.clock ? (l?.fighters.find((f) => f.id === this.fought?.id && f.life === "alive")?.where ?? -1) : -1,
      spores: (l?.fighters ?? []).filter((f) => f.life === "spore" && this.side(f.id) === "mate"),
      worth: (organ, seconds) => fever.order.indexOf(organ) === fever.order.length - 1 || (fever.at[fever.order.indexOf(organ)] - this.line.clock) / TICK_HZ - seconds > WORTH_SECONDS,
      busy: this.marked?.germ != null && (this.fighting || (this.help.auto && controls.touch && this.marked.reached)),
    };
  }

  /**
   * Which way "ahead" is. The camera looks past the germ's shoulder, so straight ahead passes two units beside whatever the crosshair is on,
   * which is as much as a gap between two cells. Whoever swims at a sign is taken right to it.
   */
  private course(): { yaw: number; pitch: number } {
    const { controls } = this.s;
    const to = this.signs.under;
    const b = this.me.body;
    const { yaw: y, pitch: p } = controls;
    if (!to || gap(to, b) < 1.5) return { yaw: y, pitch: p };
    const yaw = yawOf(to.x - b.x, to.z - b.z);
    const pitch = pitchOf(to.x - b.x, to.y - b.y, to.z - b.z);
    return Math.hypot(angleDelta(y, yaw), pitch - p) < 0.75 ? { yaw, pitch } : { yaw: y, pitch: p };
  }
  private swims = false;
  private input(dt: number, alive: boolean): void {
    const { controls } = this.s;
    this.due = Math.min(this.due + dt, 0.25);
    while (this.due >= DT) {
      this.due -= DT;
      const c = controls.sample();
      const { mx, mz } = c;
      let { buttons } = c;
      this.swims = Math.abs(mx) + Math.abs(mz) > 0.3;
      // On a phone the marked target is attacked by itself, if the player wants that. Not with a found weapon: nobody wants to see its few
      // charges go without having pressed anything. And not a white cell that means no harm: that would only wake it.
      const t = this.marked;
      const angry = this.line.latest?.immune.some((c) => c.id === t?.immune && (c.mood === "hunting" || c.mood === "striking"));
      if (alive && this.help.auto && controls.touch && !this.line.latest?.self?.weapon && t?.reached && (t.germ !== null || angry)) buttons |= BTN.attack;
      if (alive && this.fight.on && t?.reached) buttons |= BTN.attack;
      let keys = { mx, mz, yaw: controls.yaw, pitch: controls.pitch, buttons };
      if (alive) {
        keys = this.fight.steer(keys, this.me.body, this.line.latest?.self?.way ?? null, this.s.space);
        const { led, ...driven } = this.pilot.drive(this.scene(), this.me.body, keys);
        keys = led || mz < 0.6 || Math.abs(mx) > 0.4 || (buttons & (BTN.attack | BTN.trait)) !== 0 ? driven : { ...driven, ...this.course() };
      }
      const input: Input = { seq: ++this.seq, ...keys, seenTick: this.line.shown, target: this.marked?.mark ?? NO_MARK };
      // The server gets the rounded numbers, so the prediction has to use them too.
      const wire = encodeInput(input);
      this.net.sendInput(wire);
      if (alive) this.me.step(quantize(input));
    }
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
   * The view goes with whoever the germ fights. Something that swims in three dimensions cannot be kept under a crosshair by hand, and it takes a few
   * seconds to kill it. A sharp swing of the view lets go of it.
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
    // Out of the great vessels: with the stream, as whoever just drifts.
    if (going.do === "off") return false;
    const d = going.do === "out" ? going.dir : { x: going.at.x - this.at.x, y: going.at.y - this.at.y, z: going.at.z - this.at.z };
    if (Math.hypot(d.x, d.y, d.z) > 0.5) this.turnTo(d, dt, 4, 3.2);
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
    if (!alive || this.outside > 1.6 || this.where === TUBE || this.fighting || this.s.controls.lookIdle < 0.8 || (this.pilot.going && this.where < 0)) return false;
    const near = this.nearest();
    if (!near || gap(near, this.at) > VEIL.fades) return false;
    const eye = this.s.chase.camera.position;
    this.turnTo({ x: near.x - eye.x, y: near.y - eye.y, z: near.z - eye.z }, dt, 3, 2.2);
    return true;
  }
  /** Somebody is near enough for a click to go for them, on the screen or not. */
  private get near(): boolean {
    const foe = this.where === TUBE ? null : this.nearest();
    return foe !== null && gap(foe, this.at) < FIGHT.through;
  }
  /** The enemy nearest to the player, wherever it is, but for one in its coat. */
  private nearest(): FighterSnap | null {
    const cloaked = (f: FighterSnap) => (f.flags & FLAG.trait) !== 0 && this.info[f.id].germ === "parasite";
    return (this.line.latest?.fighters ?? []).filter((f) => f.life === "alive" && this.side(f.id) === "foe" && !cloaked(f)).sort((a, b) => gap(a, this.at) - gap(b, this.at))[0] ?? null;
  }

  /** The player looks somewhere else than where the stream goes, on purpose. */
  private aims = false;
  /**
   * In a vessel the view turns with the stream, so that a ride needs no steering. Never against the player's will: whoever has aimed at a
   * wall or an opening and swims there keeps that aim.
   */
  private followStream(dt: number, alive: boolean): void {
    const { controls, space } = this.s;
    if (!alive || this.where !== TUBE) {
      this.aims = false;
      return;
    }
    const f = space.flow(this.at, { x: 0, y: 0, z: 0 });
    const v = Math.hypot(f.x, f.y, f.z);
    // Along the wall of a small vessel it creeps at five units a second, and still has a direction.
    if (v < 2) return;
    if (controls.lookIdle < 0.15) {
      const d = lookDir(controls.yaw, controls.pitch);
      const great = space.world.organAt(this.at.x, this.at.y, this.at.z) < 0;
      this.aims = Math.acos(clamp((d.x * f.x + d.y * f.y + d.z * f.z) / v, -1, 1)) > (great ? 0.12 : 0.45);
    }
    // Out of an organ that burns, the stream leads whatever one was swimming at.
    const organ = space.world.organAt(this.at.x, this.at.y, this.at.z);
    const aims = this.aims && !(organ >= 0 && space.leaving[organ]);
    if (this.fighting || controls.lookIdle < 0.6 || (aims && (this.swims || controls.lookIdle < 1.6))) return;
    const k = 1 - Math.exp(-dt * clamp(v / 26, 0.8, 2.6));
    controls.nudge(angleDelta(controls.yaw, yawOf(f.x, f.z)) * k, (clamp(pitchOf(f.x, f.y, f.z), -0.9, 0.9) - controls.pitch) * k * 0.7);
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
      if (f.life === "riding") ({ x, y, z } = riderAt(this.s.space.world.data.needle, depth, me ? 0 : f.id === 0 ? (meId ?? 0) : f.id)); // the player sits in front
      else if (me && f.life === "alive") {
        ({ x, y, z } = this.at);
        ({ yaw, pitch } = this.s.controls);
        const b = this.me.body;
        // In a fight it faces whom it fights, and not the middle of the picture.
        if (this.fight.on && this.marked) [yaw, pitch] = [yawOf(this.marked.x - x, this.marked.z - z), pitchOf(this.marked.x - x, this.marked.y - y, this.marked.z - z)];
        flags = (flags & ~(FLAG.dashing | FLAG.crossing)) | (b.dashT > 0 ? FLAG.dashing : 0) | (b.crossT > 0 ? FLAG.crossing : 0);
      }
      const aim = f.aim === 255 ? undefined : byId.get(f.aim);
      const prev = this.speeds.get(f.id);
      const b = this.me.body;
      const speed = me ? Math.hypot(b.vx, b.vy, b.vz) : (prev?.v ?? 0);
      const state: GermState = {
        id: f.id, germ: info.germ, tint: info.tint, name: info.name, side: me ? "me" : this.side(f.id), life: f.life, where: f.where, x, y, z, yaw, pitch, speed, health: f.health, maxHealth: f.maxHealth,
        membrane: f.membrane, level: f.level, weapon: f.weapon, flags, attacks: f.attacks, held: flags & FLAG.rooted ? this.s.fx.heldBy({ x, y, z }, me ? "me" : this.side(f.id)) : undefined, ray: aim ? (aim.id === meId && !riding ? { x: this.at.x, y: this.at.y, z: this.at.z } : { x: aim.x, y: aim.y, z: aim.z }) : null, veil, hidden,
      };
      this.measure(f.id, x, y, z);
      return [state];
    });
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
        id: c.id, kind: c.kind, side: c.team === null ? "body" : c.team !== mine ? "foe" : this.m.mode === "solo" ? "me" : "mate", where: c.where, x: c.x, y: c.y, z: c.z, yaw: c.yaw, speed: this.speeds.get(1000 + c.id)?.v ?? 0, health: c.health, mood: c.mood,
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
    for (const f of fighters) if (this.side(f.id) === "foe" && (f.life === "alive" || f.life === "spore")) list.push({ x: f.x, y: f.y, z: f.z, where: f.where, r: 1, mark: f.id, germ: f.id, immune: null, safe: (f.flags & FLAG.safe) !== 0, faint: (f.flags & FLAG.trait) !== 0 && this.info[f.id].germ === "parasite" });
    for (const c of immune) {
      if (c.side === "me" || c.side === "mate" || (c.mood === "calm" && c.kind !== "twin" && gap(c, this.at) > IMMUNE[c.kind].r + 7)) continue;
      list.push({ x: c.x, y: c.y, z: c.z, where: c.where, r: IMMUNE[c.kind].r * 0.8, mark: cellMark(c.id), germ: null, immune: c.id, second: c.kind !== "twin" });
    }
    const picked = this.fight.look({
      space, from: { x: this.at.x, y: this.at.y, z: this.at.z, where: this.where }, eye: chase.camera.position, yaw: controls.yaw, pitch: controls.pitch, range: self.weapon ? WEAPONS[self.weapon.id].range : GERM[this.info[this.m.you].germ].attack.range,
      cone: controls.touch ? ASSIST.touch : ASSIST.mouse, list, hurtBy: this.hurtBy && this.hurtBy.until > this.line.clock ? this.hurtBy.id : null, held: controls.attacking, flick: controls.flick, now: performance.now() / 1000,
    });
    if (!picked) return;
    this.early = 0;
    controls.settle();
    this.pilot.letGo();
  }

  // ---------- The flat part ----------

  private placeNow(riding: boolean): Place {
    const { world } = this.s.space;
    if (riding) return { in: "needle" };
    const o = world.organAt(this.at.x, this.at.y, this.at.z);
    if (this.where >= 0) return { in: "cell", organ: ORGANS[world.data.cells[this.where].organ] };
    if (o < 0) return { in: "trunk" };
    if (this.where === TISSUE) return { in: "tissue", organ: ORGANS[o] };
    return { in: "blood", organ: ORGANS[o] };
  }
  private spot(p: V3): MapSpot {
    const { world } = this.s.space;
    const o = world.organAt(p.x, p.y, p.z);
    if (o >= 0) {
      const c = world.data.organs[o];
      return { organ: ORGANS[o], u: clamp((p.x - c.c[0]) / (c.r * 0.75), -1, 1), v: clamp((p.z - c.c[2]) / (c.r * 0.75), -1, 1) };
    }
    world.tube(p.x, p.y, p.z);
    return { organ: null, loop: world.nearTube >= 0 && world.data.tubes[world.nearTube].kind === "trunk" ? world.nearAlong / this.loop : 0 };
  }

  private hudState(germs: GermState[], immune: ImmuneState[], items: ItemState[], riding: boolean, watching: string | null, dt: number): HudState {
    const { space, chase } = this.s;
    const { world } = space;
    const l = this.line.latest as Snapshot;
    const tick = this.line.clock;
    const { fever } = this.m;
    const self = l.self;
    const own = l.fighters.find((f) => f.id === this.m.you);
    const place = this.placeNow(riding);
    const here = world.organAt(this.at.x, this.at.y, this.at.z);
    const status = here >= 0 ? organStatus(fever, here, tick) : "open";
    const organs = Object.fromEntries(ORGANS.map((id, i) => [id, organStatus(fever, i, tick)])) as HudState["organs"];
    const alive = own?.life === "alive";
    const burning = alive && feverDps(fever, world, this.at, tick) > 0;
    const upcoming = fever.at.findIndex((t, i) => i < 4 && t > tick);
    const seconds = upcoming < 0 ? 0 : (fever.at[upcoming] - tick) / TICK_HZ;
    const next = upcoming < 0 ? null : { seconds, organs: fever.order.filter((_, i) => i < 4 && fever.at[i] === fever.at[upcoming]).map((o) => ORGANS[o]) };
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
        text: fell && this.killer !== "" && this.deadFor < 5 ? `${this.killer} got you` : this.rushed ? "Only bots are left" : (watching ?? ""), over: true, again: !this.m.private,
      };

    const foes = new Map<number, Foe>();
    if (alive) {
      if (this.fought && this.fought.until > tick + 3 * TICK_HZ) foes.set(this.fought.id, { mark: "none", reached: false });
      if (this.hurtBy && this.hurtBy.until > tick) foes.set(this.hurtBy.id, { mark: "none", reached: false });
      if (this.marked?.germ != null) foes.set(this.marked.germ, { mark: this.fight.on ? "locked" : "aimed", reached: this.marked.reached });
    }
    // Whoever is out sees somebody else, and has to know whom.
    if (out?.over && l.eye !== own?.id) foes.set(l.eye, { mark: "none", reached: false });
    const { stop } = this.pilot;
    const markers = this.signs.build(chase.camera, {
      eye: this.at, where: this.where, germs, immune, items, mates: l.mates, nameOf: (id) => this.info[id].name, foes, biter: alive && this.bitten && this.bitten.until > tick ? this.bitten.id : null, alive,
      act: alive ? this.shownAct : null, exit: alive && stop ? { organ: stop.organ, at: stop.mouth, far: stop.far } : null, pings: this.pings.filter((p) => p.near && p.until > tick), tag: riding || (alive && tick < this.outAt + 3 * TICK_HZ) ? this.at : null, wordFor: (c) => this.wordFor(c),
      scent: alive && !riding && !this.fight.on ? this.scentOf(germs) : null, touch: this.s.controls.touch,
    });
    // With two in it nothing grows, and the ring would only cover the enemy.
    const contested = this.where >= 0 && !this.condemned && this.held().has(this.where);
    // Some walls take a while. Without a sign of progress people stop pushing too early.
    const wall = here >= 0 && this.where < 0 ? world.data.organs[here].wall : 0;
    const squeeze = wall >= 0.5 && this.me.body.push > 0.12 ? clamp(this.me.body.push / wall, 0, 1) : 0;
    const goal = this.pilot.goal >= 0 ? this.pilot.goal : this.pilot.bound;
    return {
      self: self && own && own.life !== "spore" ? {
        germ: this.info[own.id].germ, health: own.health, maxHealth: own.maxHealth, membrane: own.membrane, strain: Math.max(own.level, strain(this.cells)),
        traitIn: self.traitIn, dashIn: this.me.body.dashCd, weapon: self.weapon, progress: contested ? 0 : self.progress > 0 ? self.progress : squeeze,
      } : null,
      place, aim: !alive || riding || !self ? null : !this.marked ? "none" : this.marked.reached ? "near" : "far", chasing: alive && this.fight.on && this.marked?.reached === false, alive: l.alive, next, organs,
      banner: alive && !riding ? this.lasting(here, status, burning, seconds) : null,
      map: {
        me: this.spot(this.at), goal: alive && goal >= 0 ? ORGANS[goal] : null, mates: l.mates.map((m) => ({ name: this.info[m.id].name, spot: this.spot(m) })), pings: this.pings.filter((p) => p.until > tick).map((p) => this.spot(p.at)),
      },
      markers,
      body: (alive || own?.life === "spore") && !chase.inside ? chase.spot(this.at, 1.7) : null,
      act: this.button(riding, alive),
      out,
    };
  }
  /** What a white cell is, on the first of its kind that comes by. Not in the middle of a fight, when nobody reads. */
  private wordFor(c: ImmuneState): readonly [string, string] | null {
    if (c.kind === "twin") return null;
    let until = this.words.get(c.id);
    if (until === undefined && ![...this.words.values()].some((t) => t > this.line.clock) && this.marked?.germ == null && this.s.coach.learn(`white-${c.kind}`)) this.words.set(c.id, (until = this.line.clock + 5 * TICK_HZ));
    return until !== undefined && until > this.line.clock ? IMMUNE_WORD[c.kind] : null;
  }
  /** The nearest enemy, if none is on the screen: seen or showing through something, one there is enough. In the great vessels nobody can go to anybody. */
  private scentOf(germs: readonly GermState[]): V3 | null {
    if (this.s.space.world.organAt(this.at.x, this.at.y, this.at.z) < 0) return null;
    const shows = germs.some((g) => {
      if (g.side !== "foe" || g.life !== "alive" || gap(g, this.at) > VEIL.fades) return false;
      const p = this.signs.project(this.s.chase.camera, g);
      return !p.behind && p.x > 0 && p.x < innerWidth && p.y > 0 && p.y < innerHeight;
    });
    return shows ? null : this.nearest();
  }
  /** What lasts, and how much longer: only the most urgent. In the blood of a burning organ one is on the way out already, and that is what counts. */
  private lasting(here: number, status: OrganStatus, burning: boolean, seconds: number): HudState["banner"] {
    const { pilot } = this;
    const { leaving } = this.s.space;
    // A journey picked on the map begins between the cells, on the way to a vessel.
    if (this.where !== TUBE && pilot.goal >= 0 && !burning && here >= 0 && !leaving[here] && this.hunted === 0) return { kind: "ride", text: `To the ${ORGAN_TEXT[ORGANS[pilot.goal]].name.toLowerCase()}`, line: null, seconds: null };
    if (this.where === TUBE && pilot.bound >= 0 && (here < 0 || pilot.goal >= 0 || leaving[here] === 1)) return { kind: "ride", text: `To the ${ORGAN_TEXT[ORGANS[pilot.bound]].name.toLowerCase()}`, line: null, seconds: pilot.stop?.seconds ?? null };
    if (burning) return { kind: "burning", text: status === "last" ? "You burn" : `${burns(ORGANS[here])}`, line: status === "last" ? "Get back into the circle" : "Get out through the blood", seconds: null };
    const hunted = this.hunted > 0 ? { kind: "hunted" as const, text: "Hunted", line: "White cells are coming. Hide in a cell", seconds: this.hunted } : null;
    // The button says "Escape" as soon as this organ is on the way out. "Hide in a cell" above it was one order too many.
    if (status === "closing" && here >= 0) return { kind: "closing", text: `${burns(ORGANS[here])} in`, line: null, seconds };
    return hunted;
  }
  private deadFor = 0;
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
    if (riding) return this.line.clock > this.m.downTick + BITE.hold * TICK_HZ ? { word: "Jump out", icon: "leave", tone: "main", busy: false } : null;
    const a = alive ? this.shownAct : null;
    if (!a) return null;
    const busy = going !== null;
    // Hunted or nearly dead, a cell is the way out, and that is what the button says.
    const flee = this.hunted > 0 || (this.weak && this.where < 0);
    const into = flee ? { word: busy ? "Hiding" : "Hide", icon: "enter" as const, tone: "urgent" as const, busy } : { word: busy ? "Going in" : "Infect", icon: "enter" as const, tone: "main" as const, busy };
    switch (a.do) {
      // With an enemy marked nobody should be talked into a cell before it is needed.
      case "enter": return !flee && !busy && this.fight.on ? { ...into, tone: "quiet" } : into;
      case "out": return { word: busy ? "Getting out" : "Get out", icon: "leave", tone: this.condemned ? "urgent" : this.where === TUBE ? "main" : "quiet", busy };
      // In the great vessels nobody can get out on the spot. The stream takes them to the next organ, and all one can do is to hurry.
      case "off": return { word: "Faster", icon: "dash", tone: "main", busy };
      // On a journey there is nothing to press until it is in the blood: the banner says where it goes.
      case "way": return a.to === "cell" ? into : a.to === "blood" && this.pilot.goal >= 0 && this.heat === 0 ? null : { word: busy ? "Escaping" : "Escape", icon: "out", tone: "urgent", busy };
      case "wake": return { word: busy ? "Waking" : "Wake", icon: "wake", tone: "main", busy };
    }
  }

  // ---------- Sound and first meetings ----------

  private listen(hud: HudState, now: number): void {
    const { sounds, controls, chase, fx } = this.s;
    sounds.hear(this.at.x, this.at.y, this.at.z, controls.yaw);
    const { place } = hud;
    sounds.place(place.in, "organ" in place ? place.organ : null);
    const urgency = clamp(1 - (hud.alive - 1) / 23, 0, 1);
    sounds.music(hud.organs && Object.values(hud.organs).includes("last") ? "last" : "match", urgency);
    // The patient's heart is the clock of the match.
    // Hunted or nearly dead, it is one's own that races.
    const hunted = this.hunted > 0 || (hud.self !== null && hud.self.health < hud.self.maxHealth * LOW);
    sounds.heartbeat(now, Sounds.tempo(urgency) * (hunted ? 1.8 : 1), hunted ? 1.5 : place.in === "trunk" ? 1 : 0.75);
    sounds.loop("infect", hud.self && place.in === "cell" && hud.self.progress > 0 ? 0.7 + hud.self.progress * 0.3 : 0, 1 + (hud.self?.progress ?? 0) * 0.6);
    sounds.loop("burn", this.heat === 1 ? 0.9 : this.heat * 0.6);
    const firing = this.line.latest?.fighters.some((f) => f.aim !== 255 && gap(f, this.at) < 60) ?? false;
    sounds.loop("beam", firing ? 0.7 : 0);

    const self = hud.self;
    if (self) {
      if (self.traitIn === 0 && !this.wasReady) sounds.play("trait_ready", { gain: 0.6 });
      this.wasReady = self.traitIn === 0;
      if (this.lastWeapon && !self.weapon) {
        sounds.play("empty");
        if (isWeapon(this.lastWeapon)) this.s.hud.say("news", `${WEAPONS[this.lastWeapon].name} used up`);
      }
      this.lastWeapon = self.weapon?.id ?? null;
    }
    // Squeezing through a wall.
    const b = this.me.body;
    if (self && b.crossT > 0 && !this.crossing) {
      sounds.play(b.to >= 0 || b.to === TUBE ? "cross_in" : "cross_out");
      fx.spawn({ kind: "cross", at: { x: this.at.x, y: this.at.y, z: this.at.z }, side: "me" });
      chase.jolt(0.25);
    }
    this.crossing = b.crossT > 0;
    if (self && b.dashT > 0 && !this.dashing) {
      sounds.play("dash");
      this.s.coach.learn("dash");
    }
    this.dashing = b.dashT > 0;
    this.attackSounds();
    this.immuneSounds();
    if (self && this.wasRiding && place.in !== "needle") sounds.play("eject");
    this.wasRiding = place.in === "needle";
  }
  private wasRiding = false;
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
      if (before === undefined || before === f.attacks || gap(f, this.at) > 70) continue;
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
      } else ui.say("news", "They have lost you");
      sounds.play(hunted ? "hunted" : "ui_back");
    }
    this.wasHunted = me !== null && hunted;

    const { place } = hud;
    const here = "organ" in place && place.in !== "blood" ? ORGAN_TEXT[place.organ].name : this.lastPlace;
    if (here !== this.lastPlace) {
      this.lastPlace = here;
      if (me && here) ui.say("place", here);
    }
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
    const news = ORGANS.filter((id) => hud.organs[id] !== "open" && !this.announced.has(`${id}-${hud.organs[id]}`));
    for (const id of news) this.announced.add(`${id}-${hud.organs[id]}`);
    const some = (status: OrganStatus) => news.filter((id) => hud.organs[id] === status);
    const [last] = some("last");
    if (last && me) ui.say("news", `Last organ: ${ORGAN_TEXT[last].name}`);
    const soon = some("closing");
    if (soon.length > 0) {
      sounds.play("organ_warning");
      ui.alarm();
      // For whoever is in one of them there is the banner.
      if (me && !("organ" in place && soon.includes(place.organ))) ui.say("news", `${soon.map((id, i) => (i === 0 ? ORGAN_TEXT[id].name : ORGAN_TEXT[id].name.toLowerCase())).join(" and ")} will burn`);
    }
    if (some("closed").length > 0) sounds.play("organ_closed", { gain: 0.8 });
    while (this.pings.length > 0 && this.pings[0].until < this.line.clock) this.pings.shift();

    // One thing to learn at a time, and only while nothing else is being said.
    if (ui.mapOpen) coach.learn("map");
    this.quietFor = ui.silent ? this.quietFor + dt : 0;
    const germ = me?.germ ?? null;
    // The first cell bursts in three seconds, so what it is has to be said at once.
    const first = hud.place.in === "cell" && !coach.knows("inside");
    if (me && germ && (this.quietFor > 0.6 || first) && !ui.mapOpen) {
      const lesson = coach.lesson({ place: hud.place, act: hud.act, foe: this.marked?.germ != null || this.near, busy: (hud.banner !== null && hud.banner.kind !== "ride") || this.fight.on, trait: me.traitIn === 0 ? germ : null, found: this.found && this.found.until > this.line.clock ? this.found.kind : null, touch: controls.touch }, now);
      if (lesson) {
        ui.say("lesson", lesson.text, lesson.line);
        coach.tell(lesson, now);
        if (lesson.id.startsWith("item-")) this.found = null;
        this.pointed = lesson.id === "goal" ? null : { id: lesson.id, at: lesson.point, until: now + 5 };
      }
    }
    if (this.pointed) {
      const { id, until } = this.pointed;
      // What only explains something is known as soon as it is told. It goes on pointing until its time is up, or the trait is used.
      const tells = id.startsWith("about-") || id.startsWith("item-") || id === "inside";
      const done = tells ? coach.knows(id.replace("about", "trait")) && id.startsWith("about-") : coach.knows(id) || (id === "infect" && this.where >= 0) || (id === "act" && place.in !== "needle");
      // "Jump out" was still to be read in the blood, above a button that said something else.
      if (done && !tells) ui.hush("lesson");
      // Nobody reads what a trait does in the middle of a fight, and it stood right over the enemy.
      if (tells && this.fight.on) ui.hush("lesson");
      if (now > until || done) this.pointed = null;
    }
    ui.point(this.pointed?.at ?? null);
    const grown = coach.knows("infect");
    ui.known({ attack: coach.knows("attack"), trait: germ !== null && coach.knows(`trait-${germ}`), dash: coach.knows("dash"), map: coach.knows("map"), showTrait: grown, showDash: grown });
  }
  private wasDoomed = false;
  /** The first of a kind that was picked up, until it is old news. */
  private found: { kind: ItemKind; until: number } | null = null;
  private pointed: { id: string; at: Thing | null; until: number } | null = null;

  end(): void {
    this.over = true;
    this.s.controls.enabled = false;
    this.s.hud.visible(false);
    for (const loop of ["infect", "burn", "beam"] as const) this.s.sounds.loop(loop, 0);
  }
  dispose(): void {
    if (!this.over) this.end();
    env.uMyVeil.value = env.uDread.value = env.uNight.value = env.uHeat.value = 0;
    const { s } = this;
    s.germs.update([], 0, 0);
    s.germs.updateTwins([]);
    s.immune.update([], 0, []);
    s.items.update([], 0);
    s.shots.update([], 0, 0);
    s.needle.group.visible = false;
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
export type { OrganId };
