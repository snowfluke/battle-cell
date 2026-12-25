import * as THREE from "three";
import { Pilot, type Keys, type Scene } from "../shared/act.ts";
import { canSee, pickTarget, type Target } from "../shared/aim.ts";
import { BTN, type Input } from "../shared/body.ts";
import { circleAt, feverDps, medicineAt, medicineFront, organStatus, shutOrgans } from "../shared/fever.ts";
import { WEAPONS, isWeapon, takes, type Item, type ItemKind } from "../shared/items.ts";
import { angleDelta, clamp, gap, lookDir, pitchOf, yawOf, type V3 } from "../shared/math.ts";
import { riderAt } from "../shared/needle.ts";
import { FLAG, encodeInput, type DeathCause, type FighterInfo, type FighterSnap, type GameEvent, type MatchMsg, type Snapshot } from "../shared/protocol.ts";
import { ASSIST, BITE, DT, GERM, IMMUNE, ORGAN_TEXT, TICK_HZ, strain, type Wanted } from "../shared/rules.ts";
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
import { Signs } from "./signs.ts";
import type { GermState, HudState, ImmuneState, ItemState, MapSpot, OrganStatus, Place, ShotState, Side } from "./state.ts";
import { Timeline } from "./timeline.ts";
import { ordinal } from "./ui/dom.ts";
import type { Call, Hud } from "./ui/hud.ts";

/** Everything that outlives a match and is handed from one to the next. */
export interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  space: Space;
  world: WorldView;
  germs: GermsView;
  items: ItemsView;
  immune: ImmuneView;
  /** The antibodies on the player's own germ. */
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
/** Seconds an organ has to stay open for the germ to get off there by itself. */
const WORTH_SECONDS = 45;
/** How fast the view goes after a marked target while Attack is held, in radians a second. */
const FOLLOW = {
  top: 4.2, gain: 9,
  /** After a sharp swing the view is the player's own for this long, in seconds. */ letGo: 0.45, /** The swing that counts, in radians. */ flick: 0.35,
  /** This near to the crosshair the player is on the target. */ on: 0.15,
  /** Seconds the view stays on somebody who is out of sight, and on somebody who has slipped into a cell: there one can go after them. */ lost: 0.6, hidden: 2.5,
} as const;

/** What of the body it was, before "got you". Null for what a germ does. */
function culprit(w: DeathCause): string | null {
  if (w === "fever" || w === "medicine") return `The ${w}`;
  if (w === "burst") return "A bursting cell";
  return w in IMMUNE ? `A ${IMMUNE[w as keyof typeof IMMUNE].name.toLowerCase().replace("t cell", "T cell")}` : null;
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
  /** Who hurt the player last, and until when that is worth turning round for. */
  private hurtBy: { id: number; until: number } | null = null;
  /** Whom the player hit last. If it goes into a cell, the button leads after it. */
  private fought: { id: number; until: number } | null = null;
  private letGoUntil = 0;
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
  /** Seconds the picture still stands still, after a kill. */
  private hold = 0;
  /** Who or what ended it, and how many were still there then. */
  private killer = "";
  private place: number | null = null;
  /** Lights out, for the moment in which the hunt begins. */
  private night = 0;
  private wasWanted: Wanted = 0;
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
  private lastWeapon: string | null = null;
  /** How far each cell nearby is infected, eased, for its glow. */
  private readonly glow = new Map<number, number>();
  private announced = new Set<string>();
  private target: { germ: number | null; immune: number | null } = { germ: null, immune: null };
  private readonly targetAt: V3 = { x: 0, y: 0, z: 0 };
  /** Where the view should go while Attack is held: the marked target, or whoever is to be found. */
  private prey: V3 | null = null;
  /** The germ to go after, if there is one in sight or one that has just slipped into a cell. */
  private quarry: (V3 & { where: Where }) | null = null;
  /** How far the player's attack reaches. */
  private range = 0;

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
          const ambient = e.w === "fever" || e.w === "medicine";
          if (e.to === you) {
            if (e.by !== null) this.hurtBy = { id: e.by, until: this.line.clock + 2.5 * TICK_HZ };
            hud.hurt(ambient ? null : this.bearing(e.by, at), clamp(e.dmg / 30, 0.15, 1));
            sounds.play(e.dmg > 14 ? "hurt1" : "hurt0", { gain: ambient ? 0.5 : 0.9 });
            if (!ambient) chase.jolt(e.dmg / 50);
          }
          if (!ambient) fx.spawn({ kind: "hit", at, side: this.side(e.by) });
          if (e.by === you && e.to !== you) {
            this.fought = { id: e.to, until: this.line.clock + 6 * TICK_HZ };
            sounds.play(`hit${Math.floor(Math.random() * 3)}` as "hit0", { gain: 0.8 });
            coach.learn("attack");
          } else if (e.to !== you && !ambient) sounds.play("hit1", { at, gain: 0.35 });
          break;
        }
        case "cellhit":
          fx.spawn({ kind: "hit", at: e, side: this.side(e.by) });
          if (e.by === you) sounds.play("hit_cell", { gain: 0.7 });
          break;
        case "cellkill":
          fx.spawn({ kind: "squish", at: e, side: this.side(e.by) });
          sounds.play("immune_die", { at: e });
          break;
        case "kill": {
          const victim = this.info[e.to];
          const by = e.by === null ? null : this.info[e.by];
          if (e.by === you && e.to !== you) {
            // The picture holds its breath for a moment. The match does not.
            this.hold = 0.09;
            hud.say("kill", `You killed ${victim.name}`);
            sounds.play("kill");
          }
          const dead = this.line.latest?.fighters.find((f) => f.id === e.to);
          if (dead) {
            fx.spawn({ kind: "death", at: dead, side: this.side(e.to) });
            sounds.play("death", { at: dead });
          }
          if (e.to === you) this.killer = by && by.id !== you ? by.name : (culprit(e.w) ?? WEAPONS[e.w as keyof typeof WEAPONS]?.name ?? "The body");
          if (e.spore && this.side(e.to) === "mate") hud.say("news", `Wake ${victim.name}`);
          break;
        }
        case "burst": {
          const c = space.world.data.cells[e.cell];
          space.burst[e.cell] = 1;
          this.glow.delete(e.cell);
          const at = { x: c.p[0], y: c.p[1], z: c.p[2] };
          fx.spawn({ kind: "lysis", at, size: Math.cbrt(c.r[0] * c.r[1] * c.r[2]), side: e.by === null ? null : this.side(e.by) });
          sounds.play("lysis", { at, range: 150, gain: e.by === you ? 1.1 : 0.9 });
          if (gap(at, this.at) < 40) chase.jolt(e.by === you ? 0.5 : 0.15);
          if (e.by === you) {
            coach.learn("infect");
            sounds.play("level_up", { gain: 0.8 });
            this.cells = e.count;
            const [before, after] = [strain(e.count - 1), strain(e.count)].map(Math.floor);
            // Everybody begins at level 1, so the first cell makes a germ level 2. How far the next one is shows on the germ.
            if (after > before) this.explain("level", `Level ${after + 1}`, "level", "More health, harder hits");
          }
          break;
        }
        case "trait": {
          const g = this.info[e.by].germ;
          if (e.by === you) coach.learn(`trait-${g}`);
          sounds.play(`trait_${g}`, { at: e, range: 120 });
          if (g === "fungus") fx.spawn({ kind: "sprout", at: e, radius: 11 });
          else if (g === "amoeba") fx.spawn({ kind: "engulf", at: e, radius: 7 });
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
          fx.spawn({ kind: e.kind, at: e, radius: e.r });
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
  /** Where something is, seen from the player: radians clockwise from straight ahead. */
  private bearing(by: number | null, _at: V3): number | null {
    const from = by === null ? this.line.latest?.immune.filter((c) => c.target === this.m.you).sort((a, b) => gap(a, this.at) - gap(b, this.at))[0] : this.line.latest?.fighters.find((f) => f.id === by);
    if (!from) return null;
    return -angleDelta(this.s.controls.yaw, yawOf(from.x - this.at.x, from.z - this.at.z));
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
    // What a germ was on its way to is over when it falls. Woken up again it stays with whoever woke it.
    if (!alive && !riding) this.pilot.stopIt();
    if (this.help.turns && !this.followPrey(dt, alive) && !this.followAct(dt, alive)) this.followStream(dt, alive);
    const { yaw, pitch } = s.controls;
    s.chase.update(this.at, this.where, yaw, pitch, s.space, dt, now * 1000, riding ? NEEDLE_ARM : undefined);
    env.uMe.value.copy(this.at);
    env.uMyVeil.value += ((this.hidesTarget() ? 0.6 : 0) - env.uMyVeil.value) * (1 - Math.exp(-dt * 9));

    // The colour goes at once and comes back slowly. Where it burns that is what counts, and the picture stays as it is.
    const dread = alive && this.huntedNow() && !this.hurried ? 1 : 0;
    env.uDread.value += (dread - env.uDread.value) * (1 - Math.exp(-dt * (dread ? 12 : 2.2)));
    this.night = Math.max(0, this.night - dt);
    env.uNight.value = clamp(this.night / 0.25, 0, 1);

    // Above zero for the player's own team, below for an enemy, which shows in another colour.
    for (const c of latest.sick) this.glow.set(c.cell, (this.glow.get(c.cell) ?? 0) * 0.85 + (this.side(c.by) === "foe" ? -c.progress : c.progress) * 0.15);
    for (const [cell, v] of this.glow) if (!latest.sick.some((c) => c.cell === cell)) Math.abs(v) < 0.02 ? this.glow.delete(cell) : this.glow.set(cell, v * 0.94);
    const act = alive ? this.shownAct : null;
    const picked = act?.do === "enter" ? act.cell : -1;
    s.world.update(s.chase.camera, this.where, this.drift, (c) => (this.glow.get(c) ?? 0) + (c === picked ? 4 : 0), dt);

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
    const door = act && (act.do === "out" || act.do === "blood" || (act.do === "way" && act.to === "blood" && this.where === TISSUE)) ? act : null;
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
    s.immune.update(immune.filter((c) => c.kind !== "twin"), dt, this.target.germ === null ? [this.at] : [this.at, this.targetAt]);
    s.items.update(items, now);
    s.shots.update(shots, dt, now);
    s.fx.update(dt, now);
    const needleOut = (this.line.clock - this.m.emptyTick) / TICK_HZ;
    s.needle.group.visible = needleOut < 9 && this.where === TISSUE;
    if (s.needle.group.visible) s.needle.update(depth + Math.max(0, needleOut) * 0.12, now);

    if (!this.over) {
      this.aim(germs, immune, alive);
      const hud = this.hudState(germs, immune, items, riding, watching, dt);
      s.hud.update(hud, dt);
      this.listen(hud, now);
      this.tell(hud, germs, dt, now);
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
    if (this.opening || !this.shownAct || !this.line.latest?.self) return;
    this.pilot.press();
    this.s.sounds.play("ui", { gain: 0.7 });
  }
  /** What the button shows. In a cell with nothing to fear it stays silent: whoever presses it out of habit would leave before the cell bursts. */
  private get shownAct() {
    const { going, offer } = this.pilot;
    const a = going ?? offer;
    // On a journey the player has chosen it would only be a way to break it off by accident.
    const onTheWay = this.where === TUBE && this.pilot.goal >= 0;
    return a?.do === "out" && (this.where === TISSUE || onTheWay || (this.where >= 0 && !this.inDanger)) ? null : a;
  }
  /** Nobody outside can get at a germ in a cell. That leaves an enemy in the same one, and the killer T cell. */
  private get inDanger(): boolean {
    return this.condemned || this.held().has(this.where);
  }
  /** So little health that the cell is the better choice: it heals. */
  private get weak(): boolean {
    const own = this.line.latest?.fighters.find((f) => f.id === this.m.you);
    return own !== undefined && own.health < own.maxHealth * 0.4;
  }
  /** Cells with an enemy in them. Nobody can go on infecting one until only one side is left in it. */
  private held(): Set<Where> {
    const cloaked = (f: FighterSnap) => (f.flags & FLAG.trait) !== 0 && this.info[f.id].germ === "parasite";
    return new Set((this.line.latest?.fighters ?? []).filter((f) => f.where >= 0 && f.life === "alive" && this.side(f.id) === "foe" && !cloaked(f)).map((f) => f.where));
  }
  /** Every white cell around comes for the player. */
  private huntedNow(): boolean {
    return this.line.latest?.self?.wanted === 2;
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
    if (this.target.germ !== null || this.target.immune !== null) at = { ...this.targetAt };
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
      space, p: b, where: b.where, yaw: controls.yaw, pitch: controls.pitch, way: l?.self?.way ?? null,
      taken: this.held(),
      doomed: this.doomed(),
      refuge: this.fought && this.fought.until > this.line.clock ? (l?.fighters.find((f) => f.id === this.fought?.id && f.life === "alive")?.where ?? -1) : -1,
      spores: (l?.fighters ?? []).filter((f) => f.life === "spore" && this.side(f.id) === "mate"),
      worth: (organ) => fever.order.indexOf(organ) === fever.order.length - 1 || (fever.at[fever.order.indexOf(organ)] - this.line.clock) / TICK_HZ > WORTH_SECONDS,
      busy: this.target.germ !== null && (controls.attacking || (this.help.auto && controls.touch)),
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
      const angry = this.line.latest?.immune.some((c) => c.id === this.target.immune && (c.mood === "hunting" || c.mood === "striking"));
      if (alive && this.help.auto && controls.touch && !this.line.latest?.self?.weapon && (this.target.germ !== null || angry)) buttons |= BTN.attack;
      let keys = { mx, mz, yaw: controls.yaw, pitch: controls.pitch, buttons };
      if (alive) {
        keys = this.goAfter(keys);
        const { led, ...driven } = this.pilot.drive(this.scene(), this.me.body, keys);
        keys = led || mz < 0.6 || Math.abs(mx) > 0.4 || (buttons & (BTN.attack | BTN.trait)) !== 0 ? driven : { ...driven, ...this.course() };
      }
      const input: Input = { seq: ++this.seq, ...keys, seenTick: this.line.shown };
      // The server gets the rounded numbers, so the prediction has to use them too.
      const wire = encodeInput(input);
      this.net.sendInput(wire);
      if (alive) this.me.step(quantize(input));
    }
  }

  /**
   * Attack alone is enough to fight: the germ goes after its target until that is well within reach, into a cell as well. A key or a thumb of
   * the player's own ends that. Without it, whoever fights with a short arm and holds nothing but Attack hits the water.
   */
  private goAfter(keys: Keys): Keys {
    const q = this.quarry;
    if (!q || this.swims || !this.s.controls.attacking || (keys.buttons & (BTN.up | BTN.down)) !== 0) return keys;
    const b = this.me.body;
    if (q.where === this.where && gap(q, b) < this.range * 0.7) return keys;
    return { ...keys, mz: 1, yaw: yawOf(q.x - b.x, q.z - b.z), pitch: pitchOf(q.x - b.x, q.y - b.y, q.z - b.z) };
  }

  /** The player's own germ stands before the one they fight. */
  private hidesTarget(): boolean {
    if (this.target.germ === null) return false;
    const me = this.s.chase.spot(this.at, 1.9);
    const foe = this.s.chase.spot(this.targetAt, 1.2);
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
   * While Attack is held the view goes with the target. Something that swims in three dimensions cannot be kept under a crosshair by hand,
   * and it takes a few seconds to kill it. A sharp swing of the view lets go of it, to pick another one.
   */
  private followPrey(dt: number, alive: boolean): boolean {
    const { controls, chase } = this.s;
    if (!alive || !controls.attacking || !this.prey) {
      this.caught = false;
      return false;
    }
    // From the lens, not from the germ: then the target ends up under the crosshair and not behind the player's own back.
    const eye = chase.camera.position;
    const d = { x: this.prey.x - eye.x, y: this.prey.y - eye.y, z: this.prey.z - eye.z };
    // Only a swing away from somebody one was on lets go. People also swing their view to get to a target, just as they start to attack.
    if (!this.caught && Math.hypot(angleDelta(controls.yaw, yawOf(d.x, d.z)), pitchOf(d.x, d.y, d.z) - controls.pitch) < FOLLOW.on) {
      this.caught = true;
      controls.settle();
    } else if (this.caught && controls.flick > FOLLOW.flick) {
      this.caught = false;
      this.letGoUntil = performance.now() + FOLLOW.letGo * 1000;
    }
    if (performance.now() < this.letGoUntil) return false;
    this.turnTo(d, dt, FOLLOW.gain, FOLLOW.top);
    return true;
  }
  /** The view has been on the target since Attack was pressed. */
  private caught = false;
  /** While the germ goes somewhere by itself the view turns there, unless the player looks around. */
  private followAct(dt: number, alive: boolean): boolean {
    const { going } = this.pilot;
    if (!alive || !going || this.s.controls.lookIdle < 0.3 || this.s.controls.attacking) return false;
    const d = going.do === "out" || (going.do === "blood" && gap(going.at, this.at) < 4) ? going.dir : { x: going.at.x - this.at.x, y: going.at.y - this.at.y, z: going.at.z - this.at.z };
    if (Math.hypot(d.x, d.y, d.z) > 0.5) this.turnTo(d, dt, 4, 3.2);
    return true;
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
    if (controls.attacking || controls.lookIdle < 0.6 || (aims && (this.swims || controls.lookIdle < 1.6))) return;
    const k = 1 - Math.exp(-dt * clamp(v / 26, 0.8, 2.6));
    controls.nudge(angleDelta(controls.yaw, yawOf(f.x, f.z)) * k, (clamp(pitchOf(f.x, f.y, f.z), -0.9, 0.9) - controls.pitch) * k * 0.7);
  }

  // ---------- What is around ----------

  private germStates(list: ReturnType<Timeline["fighters"]>, meId: number | null, dt: number, riding: boolean, depth: number): GermState[] {
    void dt;
    const byId = new Map(list.map((f) => [f.id, f]));
    return list.flatMap((f) => {
      const me = f.id === meId;
      if (!me && !this.visible(f.where)) return [];
      const info = this.info[f.id];
      let { x, y, z, yaw, pitch, flags } = f;
      if (f.life === "riding") ({ x, y, z } = riderAt(this.s.space.world.data.needle, depth, me ? 0 : f.id === 0 ? (meId ?? 0) : f.id)); // the player sits in front
      else if (me && f.life === "alive") {
        ({ x, y, z } = this.at);
        ({ yaw, pitch } = this.s.controls);
        const b = this.me.body;
        flags = (flags & ~(FLAG.dashing | FLAG.crossing)) | (b.dashT > 0 ? FLAG.dashing : 0) | (b.crossT > 0 ? FLAG.crossing : 0);
      }
      const aim = f.aim === 255 ? undefined : byId.get(f.aim);
      const prev = this.speeds.get(f.id);
      const b = this.me.body;
      const speed = me ? Math.hypot(b.vx, b.vy, b.vz) : (prev?.v ?? 0);
      const state: GermState = {
        id: f.id, germ: info.germ, tint: info.tint, name: info.name, side: me ? "me" : this.side(f.id), life: f.life, where: f.where, x, y, z, yaw, pitch, speed, health: f.health, maxHealth: f.maxHealth,
        membrane: f.membrane, level: f.level, weapon: f.weapon, flags, attacks: f.attacks, ray: aim ? (aim.id === meId && !riding ? { x: this.at.x, y: this.at.y, z: this.at.z } : { x: aim.x, y: aim.y, z: aim.z }) : null,
      };
      this.measure(f.id, x, y, z);
      return [state];
    });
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
        id: c.id, kind: c.kind, side: c.team === null || c.team !== mine ? "foe" : this.m.mode === "solo" ? "me" : "mate", where: c.where, x: c.x, y: c.y, z: c.z, yaw: c.yaw, speed: this.speeds.get(1000 + c.id)?.v ?? 0, health: c.health, mood: c.mood,
        onMe: c.target === this.m.you && c.target !== 255,
      };
    });
  }

  /** Marks what an attack would go for, with the same rule the server uses. */
  private aim(germs: GermState[], immune: ImmuneState[], alive: boolean): void {
    this.target = { germ: null, immune: null };
    this.quarry = null;
    const self = this.line.latest?.self;
    if (!alive || !self || this.m.you === null) {
      this.prey = null;
      this.preyId = null;
      return;
    }
    const range = self.weapon ? WEAPONS[self.weapon.id].range : GERM[this.info[this.m.you].germ].attack.range;
    this.range = range;
    type T = Target & { germ: number | null; immune: number | null };
    const list: T[] = [];
    for (const g of germs) if (g.side === "foe" && (g.life === "alive" || g.life === "spore") && !(g.flags & FLAG.safe)) list.push({ x: g.x, y: g.y, z: g.z, where: g.where, r: 1, faint: (g.flags & FLAG.trait) !== 0 && g.germ === "parasite", germ: g.id, immune: null });
    for (const c of immune) {
      if (c.side !== "foe" || (c.mood === "calm" && c.kind !== "twin" && gap(c, this.at) > IMMUNE[c.kind].r + 7)) continue;
      list.push({ x: c.x, y: c.y, z: c.z, where: c.where, r: IMMUNE[c.kind].r * 0.8, second: c.kind !== "twin", germ: null, immune: c.id });
    }
    const { controls, space } = this.s;
    const from = { x: this.at.x, y: this.at.y, z: this.at.z, where: this.where };
    // The nearest enemy, wherever it is, but rather one in the same kind of place: nobody can be hit through the wall of a vessel or a cell.
    const near = list.filter((x) => x.germ !== null && !x.faint).sort((x, y) => Number(x.where !== this.where) - Number(y.where !== this.where) || gap(x, from) - gap(y, from));
    const t = pickTarget(from, controls.yaw, controls.pitch, range, controls.touch ? ASSIST.touch : ASSIST.mouse, list, space);
    if (t) {
      this.target = { germ: t.germ, immune: t.immune };
      Object.assign(this.targetAt, { x: t.x, y: t.y, z: t.z });
    }
    if (!controls.attacking) {
      this.prey = null;
      this.preyId = null;
      return;
    }
    // Stays on the one it is on for as long as that is there to be seen, a little beyond the range as well.
    const key = (x: T) => (x.germ !== null ? x.germ : 1000 + (x.immune ?? 0));
    const seen = (x: T) => gap(x, from) - x.r < Math.max(range * 1.4, 45) && canSee(from, x, space);
    const held = this.preyId === null ? undefined : list.find((x) => key(x) === this.preyId);
    if (held && seen(held)) {
      this.preySeen = this.line.clock;
      this.sure = true;
    }
    const patience = held && held.where >= 0 && held.where !== this.where ? FOLLOW.hidden : FOLLOW.lost;
    const keep = held && this.line.clock - this.preySeen < patience * TICK_HZ && performance.now() >= this.letGoUntil ? held : null;
    // Nothing marked: whoever has just hurt the player, or else the nearest enemy.
    let next: T | null = keep ?? t;
    if (!keep) this.sure = t !== null;
    // Looking through all of them takes a while, so not in every frame.
    if (!next && performance.now() > this.lookAgainAt) {
      this.lookAgainAt = performance.now() + 100;
      const hunter = this.hurtBy && this.hurtBy.until > this.line.clock ? list.find((x) => x.germ === this.hurtBy?.id && seen(x)) : undefined;
      next = hunter ?? near.slice(0, 5).find(seen) ?? null;
      this.sure = next !== null;
      // Nobody in sight: the view turns towards the one it smells, the same one the arrow points at.
      next ??= near[0] ?? null;
    }
    if (next && next.germ !== null && this.sure) this.quarry = { x: next.x, y: next.y, z: next.z, where: next.where };
    if (next && !keep) {
      this.preySeen = this.line.clock;
      this.caught = false;
    }
    this.preyId = next ? key(next) : null;
    this.prey = next ? { x: next.x, y: next.y, z: next.z } : null;
  }
  private preyId: number | null = null;
  private preySeen = 0;
  /** It has been in sight, so there is a way to it. */
  private sure = false;
  private lookAgainAt = 0;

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
    const burning = !alive ? null : this.where === TUBE && here < 0 && medicineAt(this.m.medicine, tick, this.along(), this.loop) >= 0 ? "medicine" : feverDps(fever, world, this.at, tick) > 0 ? "fever" : null;

    const upcoming = fever.at.findIndex((t, i) => i < 4 && t > tick);
    const seconds = upcoming < 0 ? 0 : (fever.at[upcoming] - tick) / TICK_HZ;
    const next = upcoming < 0 ? null : { seconds, organs: fever.order.filter((_, i) => i < 4 && fever.at[i] === fever.at[upcoming]).map((o) => ORGANS[o]) };
    const hurry = alive && status === "closing" ? { organ: ORGANS[here], seconds } : null;
    this.hurried = hurry !== null || burning === "fever";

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

    const marked = this.target.germ !== null;
    const markers = this.signs.build(chase.camera, {
      eye: this.at, where: this.where, germs, immune, items, mates: l.mates, nameOf: (id) => this.info[id].name, fighting: this.target.germ ?? (this.fought && this.fought.until > tick + 3 * TICK_HZ ? this.fought.id : null), alive, wanted: self?.wanted ?? 0,
      act: alive ? this.shownAct : null, stop: alive ? this.pilot.stop : null, pings: this.pings.filter((p) => p.near && p.until > tick), tag: riding || (alive && tick < this.outAt + 3 * TICK_HZ) ? this.at : null, wordFor: (c) => this.wordFor(c), scent: this.scentOf(germs, alive && !riding && !hurry && self?.wanted !== 2, dt), touch: this.s.controls.touch, tick: Math.round(tick), fever,
    });
    // With two in it nothing grows, and the ring would only cover the enemy.
    const contested = this.where >= 0 && !this.condemned && this.held().has(this.where);
    // Some walls take a while. Without a sign of progress people stop pushing too early.
    const wall = here >= 0 && this.where < 0 ? world.data.organs[here].wall : 0;
    const squeeze = wall >= 0.5 && this.me.body.push > 0.12 ? clamp(this.me.body.push / wall, 0, 1) : 0;
    const goal = this.pilot.goal >= 0 ? this.pilot.goal : (this.pilot.stop?.organ ?? -1);
    return {
      self: self && own && own.life !== "spore" ? {
        germ: this.info[own.id].germ, health: own.health, maxHealth: own.maxHealth, membrane: own.membrane, strain: Math.max(own.level, strain(this.cells)), wanted: self.wanted,
        traitIn: self.traitIn, dashIn: this.me.body.dashCd, weapon: self.weapon, progress: contested ? 0 : self.progress > 0 ? self.progress : squeeze,
      } : null,
      place, locked: marked || this.target.immune !== null, alive: l.alive, next, hurry, burning, organs,
      map: {
        me: this.spot(this.at), goal: alive && goal >= 0 ? ORGANS[goal] : null, mates: l.mates.map((m) => ({ name: this.info[m.id].name, spot: this.spot(m) })), pings: this.pings.filter((p) => p.until > tick).map((p) => this.spot(p.at)),
        medicine: this.m.medicine.flatMap((t) => {
          const front = medicineFront(t, tick, this.loop);
          return front === null ? [] : [Math.min(1, front / this.loop)];
        }),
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
    if (until === undefined && this.target.germ === null && this.s.coach.learn(`white-${c.kind}`)) this.words.set(c.id, (until = this.line.clock + 5 * TICK_HZ));
    return until !== undefined && until > this.line.clock ? IMMUNE_WORD[c.kind] : null;
  }
  /** Seconds since an enemy was last in sight. */
  private lonely = 0;
  /** The nearest enemy, once none has been seen for a while. In a cell there is something to do, and in the great vessels nobody can go to anybody. */
  private scentOf(germs: readonly GermState[], looks: boolean, dt: number): V3 | null {
    const seen = germs.some((g) => {
      if (g.side !== "foe" || g.life !== "alive" || g.where !== this.where || gap(g, this.at) > 48) return false;
      const p = this.signs.project(this.s.chase.camera, g);
      return !p.behind && p.x > 0 && p.x < innerWidth && p.y > 0 && p.y < innerHeight;
    });
    this.lonely = seen || !looks || this.where >= 0 ? 0 : this.lonely + dt;
    if (this.lonely < 2.5 || this.s.space.world.organAt(this.at.x, this.at.y, this.at.z) < 0) return null;
    const near = germs.filter((g) => g.side === "foe" && g.life === "alive" && !(g.flags & FLAG.trait && g.germ === "parasite")).sort((a, b) => gap(a, this.at) - gap(b, this.at))[0];
    return near ?? null;
  }
  /** It burns here, or will in a moment: nothing else counts. */
  private hurried = false;
  private deadFor = 0;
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
    switch (a.do) {
      case "enter": {
        // Hunted, a cell is the way out, and that is what the button says.
        if (this.huntedNow()) return { word: "Hide", icon: "enter", tone: "urgent", busy };
        const foe = this.held().has(a.cell);
        // With an enemy in reach a cell is a way to break off the fight. It is there, but nobody should be talked into it before it is needed.
        return { word: foe ? "Go in" : "Infect", icon: "enter", tone: !foe && this.target.germ !== null && !this.weak ? "quiet" : "main", busy };
      }
      case "out": return { word: "Get out", icon: "leave", tone: this.where === TUBE ? "main" : this.condemned ? "urgent" : "quiet", busy };
      case "blood": return { word: "Into blood", icon: "blood", tone: "quiet", busy };
      case "way":
        if (busy) return { word: "Stop", icon: "stop", tone: "quiet", busy };
        if (a.to === "cell") return { word: this.huntedNow() ? "Hide" : "Find a cell", icon: "enter", tone: this.huntedNow() ? "urgent" : "main", busy };
        return { word: a.to === "zone" ? "To safety" : "Way out", icon: "out", tone: "urgent", busy };
      case "wake": return busy ? { word: "Stop", icon: "stop", tone: "quiet", busy } : { word: "Wake", icon: "wake", tone: "main", busy };
      case "ride": return { word: `Skip ${ORGAN_TEXT[ORGANS[a.organ]].name.toLowerCase()}`, icon: "ride", tone: "quiet", busy: false };
    }
  }
  private along(): number {
    const { world } = this.s.space;
    world.tube(this.at.x, this.at.y, this.at.z);
    return world.nearAlong;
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
    // Hunted, it is one's own that races.
    const hunted = hud.self?.wanted === 2 && !hud.hurry;
    sounds.heartbeat(now, Sounds.tempo(urgency) * (hunted ? 1.8 : 1), hunted ? 1.5 : place.in === "trunk" ? 1 : 0.75);
    sounds.loop("infect", hud.self && place.in === "cell" && hud.self.progress > 0 ? 0.7 + hud.self.progress * 0.3 : 0, 1 + (hud.self?.progress ?? 0) * 0.6);
    sounds.loop("burn", hud.burning === "fever" ? 0.9 : 0);
    sounds.loop("medicine", hud.burning === "medicine" ? 1 : 0);
    const firing = this.line.latest?.fighters.some((f) => f.aim !== 255 && gap(f, this.at) < 60) ?? false;
    sounds.loop("beam", firing ? 0.7 : 0);

    const self = hud.self;
    if (self) {
      if (self.traitIn === 0 && !this.wasReady) sounds.play("trait_ready", { gain: 0.6 });
      this.wasReady = self.traitIn === 0;
      if (this.lastWeapon && !self.weapon) sounds.play("empty");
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
      const sound = f.weapon === "antibody" || f.weapon === "acid" || f.weapon === "phages" || f.weapon === "clot" ? f.weapon : f.weapon === "nerve" ? null : kind === "shots" ? (this.info[f.id].germ === "virus" ? "virion" : "toxin") : kind === "lunge" ? "drill" : null;
      if (sound) this.s.sounds.play(sound, { at, gain: at ? 0.7 : 0.6 });
    }
  }

  /** Everything that is said, and that is not much: one line at a time, and only what the picture cannot say by itself. */
  private tell(hud: HudState, germs: readonly GermState[], dt: number, now: number): void {
    const { coach, hud: ui, sounds, chase, controls } = this.s;
    const l = this.line.latest;
    if (!l) return;
    this.wasIn = this.where;
    const me = hud.self;
    const wanted = me?.wanted ?? 0;
    if (me && wanted !== this.wasWanted) {
      // Light and sound at once. The word waits until the kill has been told that brought it about.
      if (wanted === 2) {
        // A blink of darkness with nothing in it but the own germ. A change of light is seen from the corner of the eye, a word is not.
        this.night = 0.32;
        chase.jolt(0.5);
      }
      sounds.play(wanted < this.wasWanted ? "ui_back" : wanted === 2 ? "hunted" : "noticed");
    }
    this.wasWanted = wanted;
    if (!me) this.told = 0;
    else if (wanted !== this.told) {
      // From hunted to noticed is only half way, and no news.
      const said = wanted === 2 ? this.explain("hunted", "Hunted", "hunted", "Hide in a cell") : wanted === 0 ? ui.say("news", "Hidden") || true : this.told === 2 || this.explain("noticed", "Noticed", "noticed", "White cells heard you. Hide in a cell");
      if (said) this.told = wanted;
    }

    if (hud.hurry && !this.wasHurried) this.explain("danger", burns(hud.hurry.organ), "closing", "Take the way out");
    this.wasHurried = hud.hurry !== null;

    const { place } = hud;
    const here = place.in === "needle" ? "" : place.in === "trunk" ? trunkName(this.along() / this.loop) : ORGAN_TEXT[place.organ].name;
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
    if (doomed && !this.wasDoomed) this.explain("danger", "Get out", "tcell", "A white cell kills this cell");
    this.wasDoomed = doomed;
    // The border of the picture says it for as long as it lasts.
    if (me && hud.burning !== this.wasBurning) {
      if (hud.burning === "fever") this.explain("danger", "You burn", "fever", "Take the way out");
      else if (hud.burning === "medicine") this.explain("news", "Medicine", "medicine", "It hurts whoever is in the blood");
      this.wasBurning = hud.burning;
    }

    const news = ORGANS.filter((id) => hud.organs[id] !== "open" && !this.announced.has(`${id}-${hud.organs[id]}`));
    for (const id of news) this.announced.add(`${id}-${hud.organs[id]}`);
    const some = (status: OrganStatus) => news.filter((id) => hud.organs[id] === status);
    const [last] = some("last");
    if (last && me) ui.say("news", `Last organ: ${ORGAN_TEXT[last].name}`);
    if (some("closing").length > 0) {
      sounds.play("organ_warning");
      ui.alarm();
    }
    if (some("closed").length > 0) sounds.play("organ_closed", { gain: 0.8 });
    while (this.pings.length > 0 && this.pings[0].until < this.line.clock) this.pings.shift();

    // One thing to learn at a time, and only while nothing else is being said.
    if (ui.mapOpen) coach.learn("map");
    this.quietFor = ui.silent ? this.quietFor + dt : 0;
    const germ = me?.germ ?? null;
    if (me && germ && this.quietFor > 0.6 && !hud.hurry && !ui.mapOpen) {
      const lesson = coach.lesson({ place: hud.place, act: hud.act, foe: this.target.germ !== null, wanted: wanted > 0, trait: me.traitIn === 0 ? germ : null, found: this.found && this.found.until > this.line.clock ? this.found.kind : null, touch: controls.touch }, now);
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
      const done = id.startsWith("about-") ? coach.knows(id.replace("about", "trait")) : id.startsWith("item-") ? false : coach.knows(id);
      if (now > until || done || (id === "infect" && this.where >= 0)) this.pointed = null;
    }
    ui.point(this.pointed?.at ?? null);
    const grown = coach.knows("infect");
    ui.known({ attack: coach.knows("attack"), trait: germ !== null && coach.knows(`trait-${germ}`), dash: coach.knows("dash"), map: coach.knows("map"), showTrait: grown, showDash: grown });
  }
  /** Says something, and the first time what it means. That counts as explained only if it was really shown. */
  private explain(kind: Call, text: string, key: string, line: string): boolean {
    const { hud, coach } = this.s;
    const shown = hud.say(kind, text, coach.knows(key) ? null : line);
    if (shown) coach.learn(key);
    return shown;
  }
  private wasDoomed = false;
  /** The first of a kind that was picked up, until it is old news. */
  private found: { kind: ItemKind; until: number } | null = null;
  /** The last thing said of what the immune system thinks. A kill is told first, and what is over by then need not be told at all. */
  private told: Wanted = 0;
  private wasHurried = false;
  private wasBurning: HudState["burning"] = null;
  private pointed: { id: string; at: Thing | null; until: number } | null = null;

  end(): void {
    this.over = true;
    this.s.controls.enabled = false;
    this.s.hud.visible(false);
    for (const loop of ["infect", "burn", "medicine", "beam"] as const) this.s.sounds.loop(loop, 0);
  }
  dispose(): void {
    if (!this.over) this.end();
    env.uMyVeil.value = env.uDread.value = env.uNight.value = 0;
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
/** What the stretch of the loop is called in a real body. `at`: 0..1 along it. */
function trunkName(at: number): string {
  if (at < 0.05 || at > 0.95) return "Heart";
  if (at < 0.44) return "Aorta";
  return at < 0.56 ? "Leg" : "Vena cava";
}
export type { OrganId };
