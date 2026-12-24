import * as THREE from "three";
import { pickTarget, type Target } from "../shared/aim.ts";
import { BTN, type Input } from "../shared/body.ts";
import { circleAt, closedCount, feverDps, inMedicine, medicineFront, organStatus, shutOrgans } from "../shared/fever.ts";
import { WEAPONS, itemName, isWeapon, type Item } from "../shared/items.ts";
import { angleDelta, clamp, gap, pitchOf, yawOf, type V3 } from "../shared/math.ts";
import { needleTip, riderAt } from "../shared/needle.ts";
import { FLAG, encodeInput, type DeathCause, type FighterInfo, type GameEvent, type MatchMsg, type Snapshot } from "../shared/protocol.ts";
import { ASSIST, DT, FEVER, GERM, IMMUNE, ORGAN_TEXT, TICK_HZ } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE, type OrganId, type Space, type Where } from "../shared/world.ts";
import { wayOut } from "../shared/wayout.ts";
import type { Sounds } from "./audio.ts";
import type { ChaseCamera } from "./camera.ts";
import { Coach, TRUNK_CARD, immuneCard, organCard } from "./coach.ts";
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
import { Signs } from "./signs.ts";
import type { GermState, HudState, ImmuneState, ItemState, MapSpot, Place, ShotState, Side } from "./state.ts";
import { Timeline } from "./timeline.ts";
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
const NEEDLE_ARM = 34;

export class Game {
  private readonly line: Timeline;
  private readonly me: Predictor;
  private readonly signs: Signs;
  private readonly info: FighterInfo[];
  private readonly items = new Map<number, Item>();
  private readonly loop: number;
  private seq = 0;
  private due = 0;
  private kills = 0;
  private readonly at = new THREE.Vector3();
  private where: Where = TISSUE;
  private travel = 0;
  private temperature = 37;
  private way: V3 | null = null;
  private wayT = 0;
  private over = false;
  private skipped = false;
  private cue = 0;
  private readonly pings: { by: string; at: V3; until: number }[] = [];
  private lastOrgan = -2;
  private wasIn: Where | null = null;
  private wasReady = true;
  private wasHunted = false;
  private lastWeapon: string | null = null;
  /** How far each cell nearby is infected, eased, for its glow. */
  private readonly glow = new Map<number, number>();
  private announced = new Set<string>();
  private auto: boolean;
  private target: { germ: number | null; immune: number | null } = { germ: null, immune: null };
  private readonly targetAt: V3 = { x: 0, y: 0, z: 0 };

  constructor(private readonly s: Stage, private readonly net: Net, private readonly m: MatchMsg, autoAttack: boolean) {
    s.space.burst.fill(0);
    s.space.shut.fill(0);
    for (const c of m.burst) s.space.burst[c] = 1;
    for (const i of m.items) this.items.set(i.id, i);
    this.info = m.fighters;
    this.line = new Timeline(s.space);
    this.me = new Predictor(s.space);
    this.signs = new Signs(s.space);
    this.loop = Math.max(...s.space.world.data.tubes.map((t, i) => (t.kind === "trunk" ? s.space.world.tubeLength[i] : 0)));
    this.auto = autoAttack;
    s.controls.enabled = true;
    s.controls.yaw = Math.PI * 0.75;
    s.controls.pitch = -0.25;
    s.hud.visible(false);
    s.sounds.music(null, 0);
    for (const id of ORGANS) void s.world.load(id);
    void s.world.load("trunk");
    if (m.tookOver) s.hud.banner("You take over a germ that was already in the match", "plain", 4);
  }

  setAuto(on: boolean): void {
    this.auto = on;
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
  private how(w: DeathCause, by: number | null): string {
    if (w === "attack") return by === null ? "" : GERM[this.info[by].germ].attack.name;
    if (w === "trait") return by === null ? "" : GERM[this.info[by].germ].trait.name;
    if (w === "fever") return "the fever";
    if (w === "medicine") return "the medicine";
    if (w === "burst") return "a bursting cell";
    return w in WEAPONS ? WEAPONS[w as keyof typeof WEAPONS].name : IMMUNE[w as keyof typeof IMMUNE].name;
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
            hud.hurt(ambient ? null : this.bearing(e.by, at), clamp(e.dmg / 30, 0.15, 1));
            sounds.play(e.dmg > 14 ? "hurt1" : "hurt0", { gain: ambient ? 0.5 : 0.9 });
            if (!ambient) chase.jolt(e.dmg / 50);
          }
          if (!ambient) fx.spawn({ kind: "hit", at, side: this.side(e.by) });
          if (e.by === you && e.to !== you) {
            const p = this.signs.project(chase.camera, at, 1.6);
            if (!p.behind) hud.damage(p.x, p.y, e.dmg, "mine");
            sounds.play(`hit${Math.floor(Math.random() * 3)}` as "hit0", { gain: 0.8 });
            coach.learn("attack");
          } else if (e.to !== you && !ambient) sounds.play("hit1", { at, gain: 0.35 });
          break;
        }
        case "cellhit":
          fx.spawn({ kind: "hit", at: e, side: this.side(e.by) });
          if (e.by === you) {
            const p = this.signs.project(chase.camera, e, 2);
            if (!p.behind) hud.damage(p.x, p.y, e.dmg, "mine");
            sounds.play("hit_cell", { gain: 0.7 });
          }
          break;
        case "cellkill":
          fx.spawn({ kind: "squish", at: e, side: this.side(e.by) });
          sounds.play("immune_die", { at: e });
          break;
        case "kill": {
          const victim = this.info[e.to];
          const by = e.by === null ? null : this.info[e.by];
          hud.feed({ by: by?.name ?? null, bySide: by ? this.side(by.id) : null, to: victim.name, toSide: this.side(e.to), how: this.how(e.w, e.by) });
          if (e.by === you && e.to !== you) {
            this.kills++;
            hud.banner(`You killed ${victim.name}`, "good", 1.8);
            sounds.play("kill");
          }
          const dead = this.line.latest?.fighters.find((f) => f.id === e.to);
          if (dead) {
            fx.spawn({ kind: "death", at: dead, side: this.side(e.to) });
            sounds.play("death", { at: dead });
          }
          if (e.to === you) hud.banner(by && by.id !== you ? `Killed by ${by.name}` : `Killed by ${this.how(e.w, null)}`, "bad", 4);
          else if (e.spore && this.side(e.to) === "mate") hud.banner(`${victim.name} left a spore. Get to it to wake them`, "bad", 3);
          break;
        }
        case "burst": {
          const c = space.world.data.cells[e.cell];
          space.burst[e.cell] = 1;
          this.glow.delete(e.cell);
          const at = { x: c.p[0], y: c.p[1], z: c.p[2] };
          fx.spawn({ kind: "lysis", at, size: Math.cbrt(c.r[0] * c.r[1] * c.r[2]) });
          sounds.play("lysis", { at, range: 150, gain: e.by === you ? 1.1 : 0.9 });
          if (gap(at, this.at) < 40) chase.jolt(e.by === you ? 0.8 : 0.35);
          if (e.by === you) {
            coach.learn("infect");
            sounds.play("level_up", { gain: 0.8 });
            hud.banner(e.level < 5 ? `Strain level ${e.level}` : "Strain level 5, as strong as it gets", "good", 1.8);
          }
          break;
        }
        case "trait": {
          const g = this.info[e.by].germ;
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
          if (e.by === you) sounds.play(isWeapon(i.kind) ? "take_weapon" : i.kind === "sugar" ? "heal" : "membrane");
          if (e.by === you && coach.learn(`item-${i.kind}`)) hud.card(itemName(i.kind), isWeapon(i.kind) ? WEAPONS[i.kind].does : i.kind === "sugar" ? "Closes wounds at once." : "Armour. It is hit before you are.");
          break;
        }
        case "revive":
          sounds.play("revive");
          if (e.id === you) hud.banner(`${this.info[e.by].name} woke you`, "good", 2.4);
          break;
        case "say":
          hud.say(e.text);
          break;
        case "ping":
          this.pings.push({ by: this.info[e.by].name, at: { x: e.x, y: e.y, z: e.z }, until: this.line.clock + 6 * TICK_HZ });
          sounds.play("tick");
          break;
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
    this.travel += dt * TORRENT;
    env.uTime.value = now % 3600;
    const latest = this.line.latest;
    if (!latest) return;
    if (this.opening) {
      this.playOpening();
      return;
    }
    if (this.wasIn === null) s.hud.visible(true);
    shutOrgans(s.space, this.m.fever, Math.round(this.line.clock));

    const own = latest.fighters.find((f) => f.id === this.m.you);
    const riding = own?.life === "riding";
    const alive = own?.life === "alive";
    this.input(dt, riding, alive);

    const fighters = this.line.fighters();
    const depth = clamp((this.line.clock - this.m.downTick) / (this.m.emptyTick - this.m.downTick), 0, 1);
    let watching: string | null = null;
    if (alive && latest.self) {
      this.me.place(this.due, dt, this.at);
      this.where = this.me.body.where;
    } else if (riding && this.m.you !== null) {
      Object.assign(this.at, needleTip(s.space.world.data.needle, depth));
      this.where = TISSUE;
    } else {
      const eyes = own?.life === "spore" ? own : this.watched(fighters.map((f) => f.id));
      const f = fighters.find((x) => x.id === eyes?.id);
      if (f) {
        this.at.lerp(new THREE.Vector3(f.x, f.y, f.z), this.at.distanceTo(new THREE.Vector3(f.x, f.y, f.z)) > 40 ? 1 : 1 - Math.exp(-dt * 14));
        this.where = f.where;
        watching = f.id === this.m.you ? null : this.info[f.id].name;
      }
    }
    this.followStream(dt, alive);
    const { yaw, pitch } = s.controls;
    s.chase.update(this.at, this.where, yaw, pitch, s.space, dt, now * 1000, riding ? NEEDLE_ARM : undefined);
    env.uMe.value.copy(this.at);

    for (const c of latest.sick) this.glow.set(c.cell, (this.glow.get(c.cell) ?? 0) * 0.85 + c.progress * 0.15);
    for (const [cell, v] of this.glow) if (!latest.sick.some((c) => c.cell === cell)) v < 0.02 ? this.glow.delete(cell) : this.glow.set(cell, v * 0.94);
    s.world.update(s.chase.camera, this.where, this.travel, (c) => this.glow.get(c) ?? 0, dt);

    const germs = this.germStates(fighters, own?.id ?? null, dt, riding, depth);
    const immune = this.immuneStates();
    const items: ItemState[] = [...this.items.values()].filter((i) => gap(i, this.at) < 130 && this.visible(i.where));
    const shots: ShotState[] = this.line.shots().filter((x) => this.visible(x.where)).map((x) => ({ id: x.id, kind: x.kind, side: this.side(x.owner), x: x.x, y: x.y, z: x.z, dir: x.dir, where: x.where }));
    s.germs.update(germs, dt, now);
    s.germs.updateTwins(immune.filter((c) => c.kind === "twin"));
    s.immune.update(immune.filter((c) => c.kind !== "twin"), dt, now);
    s.items.update(items, now);
    s.shots.update(shots, dt, now);
    s.fx.update(dt, now);
    const needleOut = (this.line.clock - this.m.emptyTick) / TICK_HZ;
    s.needle.group.visible = needleOut < 9 && this.where === TISSUE;
    if (s.needle.group.visible) s.needle.update(depth + Math.max(0, needleOut) * 0.12, now);

    this.aim(germs, immune, alive);
    const hud = this.hudState(germs, immune, items, riding, watching, dt);
    s.hud.update(hud, dt);
    this.listen(hud, now, dt);
    this.notes(hud, immune);
    s.renderer.render(s.scene, s.chase.camera);
  }

  private playOpening(): void {
    const { s } = this;
    const t = this.line.clock / TICK_HZ;
    s.opener.render(clamp(t, 0, this.m.downTick / TICK_HZ));
    while (this.cue < OPENER_CUES.length && OPENER_CUES[this.cue].at <= t) {
      const c = OPENER_CUES[this.cue++];
      // Late joiners do not need every sound they missed at once.
      if (t - c.at < 0.4) s.sounds.cue(c.what);
    }
  }

  /** Things in a vessel show through its wall from the tissue; everything else only shows from the same place. */
  private visible(where: Where): boolean {
    return where === this.where || (this.where === TISSUE && where === TUBE);
  }
  private watched(ids: number[]): { id: number } | null {
    const l = this.line.latest;
    if (!l) return null;
    const mate = l.mates.find((m) => m.life === "alive" && ids.includes(m.id));
    if (mate) return mate;
    // The server sends what is around the one being watched, and that one is in the middle of it.
    const near = [...l.fighters].filter((f) => f.life !== "dead").sort((a, b) => gap(a, this.at) - gap(b, this.at))[0];
    return near ?? null;
  }
  /** Next one to watch. */
  next(): void {
    const l = this.line.latest;
    if (!l || l.self) return;
    const alive = this.info.filter((f) => !this.dead.has(f.id));
    const now = alive.findIndex((f) => f.id === this.watchId);
    const to = alive[(now + 1) % alive.length];
    if (!to) return;
    this.watchId = to.id;
    this.net.send({ t: "watch", id: to.id });
  }
  private watchId = -1;
  private readonly dead = new Set<number>();

  private input(dt: number, riding: boolean, alive: boolean): void {
    const { controls } = this.s;
    this.due = Math.min(this.due + dt, 0.25);
    while (this.due >= DT) {
      this.due -= DT;
      const c = controls.sample();
      let { buttons } = c;
      if (riding && (Math.abs(c.mx) + Math.abs(c.mz) > 0.3 || buttons !== 0)) buttons |= BTN.leave;
      // On a phone the marked target is attacked by itself, if the player wants that.
      if (alive && this.auto && controls.touch && (this.target.germ !== null || this.target.immune !== null)) buttons |= BTN.attack;
      const input: Input = { seq: ++this.seq, mx: c.mx, mz: c.mz, yaw: controls.yaw, pitch: controls.pitch, buttons, seenTick: this.line.shown };
      // The server gets the rounded numbers, so the prediction has to use them too.
      const wire = encodeInput(input);
      this.net.sendInput(wire);
      if (alive) this.me.step(quantize(input));
    }
  }

  /** In a vessel the view turns with the stream while the player is not looking around. */
  private followStream(dt: number, alive: boolean): void {
    const { controls, space } = this.s;
    if (!alive || this.where !== TUBE || controls.lookIdle < 0.7 || controls.attacking) return;
    const f = space.flow(this.at, { x: 0, y: 0, z: 0 });
    const v = Math.hypot(f.x, f.y, f.z);
    if (v < 6) return;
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
      if (f.life === "riding") ({ x, y, z } = riderAt(this.s.space.world.data.needle, depth, f.id));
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
    return this.line.immune().filter((c) => this.visible(c.where)).map((c) => {
      this.measure(1000 + c.id, c.x, c.y, c.z);
      return {
        id: c.id, kind: c.kind, side: c.team === null || c.team !== mine ? "foe" : "mate", where: c.where, x: c.x, y: c.y, z: c.z, yaw: c.yaw, speed: this.speeds.get(1000 + c.id)?.v ?? 0, health: c.health, mood: c.mood,
        onMe: c.target === this.m.you && c.target !== 255,
      };
    });
  }

  /** Marks what an attack would go for, with the same rule the server uses. */
  private aim(germs: GermState[], immune: ImmuneState[], alive: boolean): void {
    this.target = { germ: null, immune: null };
    const self = this.line.latest?.self;
    if (!alive || !self || this.m.you === null) return;
    const range = self.weapon ? WEAPONS[self.weapon.id].range : GERM[this.info[this.m.you].germ].attack.range;
    type T = Target & { germ: number | null; immune: number | null };
    const list: T[] = [];
    for (const g of germs) if (g.side === "foe" && (g.life === "alive" || g.life === "spore") && !(g.flags & FLAG.safe)) list.push({ x: g.x, y: g.y, z: g.z, where: g.where, r: 1, germ: g.id, immune: null });
    for (const c of immune) {
      if (c.side !== "foe" || (c.mood === "calm" && c.kind !== "twin" && gap(c, this.at) > IMMUNE[c.kind].r + 7)) continue;
      list.push({ x: c.x, y: c.y, z: c.z, where: c.where, r: IMMUNE[c.kind].r * 0.8, germ: null, immune: c.id });
    }
    const { controls, space } = this.s;
    const t = pickTarget({ x: this.at.x, y: this.at.y, z: this.at.z, where: this.where }, controls.yaw, controls.pitch, range, controls.touch ? ASSIST.touch : ASSIST.mouse, list, space);
    if (!t) return;
    this.target = { germ: t.germ, immune: t.immune };
    Object.assign(this.targetAt, { x: t.x, y: t.y, z: t.z });
  }

  // ---------- The flat part ----------

  private placeNow(riding: boolean): Place {
    const { world } = this.s.space;
    if (riding) return { in: "needle" };
    const o = world.organAt(this.at.x, this.at.y, this.at.z);
    if (this.where >= 0) {
      const c = world.data.cells[this.where];
      return { in: "cell", organ: ORGANS[c.organ], type: c.type };
    }
    if (o < 0) return { in: "trunk", name: trunkName(this.spot(this.at)) };
    return { in: this.where === TUBE ? "blood" : "tissue", organ: ORGANS[o] };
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
    const { space, coach, controls, chase } = this.s;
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
    const closing = status === "closing" || status === "closed";
    const burning = own?.life === "alive" ? (this.where === TUBE && here < 0 && inMedicine(this.m.medicine, tick, this.along(), this.loop) ? "medicine" : feverDps(fever, world, this.at, tick) > 0 ? "fever" : null) : null;

    this.wayT -= dt;
    if (!(closing && this.where === TISSUE && own?.life === "alive")) this.way = null;
    else if (this.wayT <= 0) {
      this.wayT = 0.5;
      this.way = wayOut(space, this.at);
    }

    const closed = closedCount(fever, tick);
    const circle = circleAt(fever, tick);
    const started = tick >= fever.at[4];
    const heat = started ? 41.6 : FEVER.temps[closed];
    this.temperature += (heat - this.temperature) * (1 - Math.exp(-dt * 0.5));
    const names = (from: number) => fever.order.filter((_, i) => i < 4 && fever.at[i] === fever.at[from]).map((o) => ORGAN_TEXT[ORGANS[o]].name).join(" and ");
    const seconds = (t: number) => Math.max(0, (t - tick) / TICK_HZ);
    const upcoming = fever.at.findIndex((t, i) => i < 4 && t > tick);
    const next: HudState["next"] = upcoming >= 0
      ? { text: `${names(upcoming)} close`, seconds: seconds(fever.at[upcoming]), urgent: status === "closing" }
      : !started ? { text: "The last circle starts to shrink", seconds: seconds(fever.at[4]), urgent: status === "closed" }
        : { text: gap(circle, this.at) > circle.r ? "Get into the circle" : "The circle shrinks", seconds: seconds(fever.endTick), urgent: gap(circle, this.at) > circle.r };

    const marked = this.target.germ !== null;
    const full = self !== null && own !== undefined && own.level >= 5 && own.health >= own.maxHealth;
    const markers = this.signs.build(chase.camera, {
      eye: this.at, where: this.where, germs, immune, items, sick: l.sick, mates: l.mates, nameOf: (id) => this.info[id].name, meId: this.m.you, locked: this.target, hungry: own?.life === "alive" && !full && !closing,
      way: this.way, pings: this.pings.filter((p) => p.until > tick), tick: Math.round(tick), fever,
    });
    const inCell = this.where >= 0;
    return {
      self: self && own ? {
        germ: this.info[own.id].germ, health: own.health, maxHealth: own.maxHealth, membrane: own.membrane, level: own.level, alert: self.alert, hunted: l.immune.some((c) => c.target === this.m.you && (c.mood === "hunting" || c.mood === "striking")),
        traitIn: self.traitIn, dashIn: this.me.body.dashCd, weapon: self.weapon, progress: self.progress, progressText: inCell ? "Infecting" : self.progress > 0 ? "Waking" : "", safe: (own.flags & FLAG.safe) !== 0,
      } : null,
      place, locked: marked || this.target.immune !== null, alive: l.alive, teams: l.teams, kills: this.kills, mode: this.m.mode, temperature: this.temperature, next, burning, organs,
      map: {
        me: this.spot(this.at), mates: l.mates.map((m) => ({ name: this.info[m.id].name, spot: this.spot(m) })),
        medicine: this.m.medicine.flatMap((t) => {
          const front = medicineFront(t, tick, this.loop);
          return front === null ? [] : [Math.min(1, front / this.loop)];
        }),
      },
      markers,
      hint: own?.life === "alive" || riding ? coach.hint({ place, closing, foeMarked: marked, foeNear: germs.some((g) => g.side === "foe"), touch: controls.touch, full }) : null,
      spectating: watching,
    };
  }
  private along(): number {
    const { world } = this.s.space;
    world.tube(this.at.x, this.at.y, this.at.z);
    return world.nearAlong;
  }

  // ---------- Sound and first meetings ----------

  private listen(hud: HudState, now: number, dt: number): void {
    void dt;
    const { sounds, controls, chase, fx } = this.s;
    sounds.hear(this.at.x, this.at.y, this.at.z, controls.yaw);
    const { place } = hud;
    sounds.place(place.in, "organ" in place ? place.organ : null);
    const urgency = clamp(1 - (hud.alive - 1) / 23, 0, 1);
    sounds.music(hud.organs && Object.values(hud.organs).includes("last") ? "last" : "match", urgency);
    // The patient's heart is the clock of the match.
    sounds.heartbeat(now, 72 + (this.temperature - 37) * 16, place.in === "trunk" ? 0.5 : 0.28);
    sounds.loop("infect", hud.self && place.in === "cell" ? 0.35 + hud.self.progress * 0.4 : 0, 1 + (hud.self?.progress ?? 0) * 0.5);
    sounds.loop("burn", hud.burning === "fever" ? 0.5 : 0);
    sounds.loop("medicine", hud.burning === "medicine" ? 0.6 : 0);
    const firing = this.line.latest?.fighters.some((f) => f.aim !== 255 && gap(f, this.at) < 60) ?? false;
    sounds.loop("beam", firing ? 0.3 : 0);

    const self = hud.self;
    if (self) {
      if (self.traitIn === 0 && !this.wasReady) sounds.play("trait_ready", { gain: 0.6 });
      this.wasReady = self.traitIn === 0;
      if (self.hunted && !this.wasHunted) sounds.play("hunted");
      this.wasHunted = self.hunted;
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
    if (self && b.dashT > 0 && !this.dashing) sounds.play("dash");
    this.dashing = b.dashT > 0;
    this.attackSounds();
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

  private notes(hud: HudState, immune: ImmuneState[]): void {
    const { coach, hud: ui, space, sounds } = this.s;
    const l = this.line.latest;
    if (!l) return;
    if (this.wasIn !== null && this.wasIn !== this.where && hud.self) {
      if (this.wasIn === TUBE && this.where !== TUBE && this.lastOrgan >= 0) coach.learn("leave-blood");
    }
    this.wasIn = this.where;
    const organ = hud.place.in === "needle" ? -2 : space.world.organAt(this.at.x, this.at.y, this.at.z);
    if (organ !== this.lastOrgan) {
      if (this.lastOrgan === -1 && organ >= 0) coach.learn("exit");
      this.lastOrgan = organ;
      if (organ >= 0 && coach.learn(`organ-${ORGANS[organ]}`)) ui.card(...organCard(ORGANS[organ]));
      else if (organ === -1 && coach.learn("trunk")) ui.card(...TRUNK_CARD);
      else if (organ >= 0) ui.banner(ORGAN_TEXT[ORGANS[organ]].name, "plain", 1.6);
    }
    for (const c of immune) {
      if (c.kind === "twin" || c.side !== "foe" || c.where !== this.where || gap(c, this.at) > 42) continue;
      if (coach.learn(`immune-${c.kind}`)) ui.card(...immuneCard(c.kind));
    }
    for (const id of ORGANS) {
      const status = hud.organs[id];
      const key = `${id}-${status}`;
      if (status === "open" || this.announced.has(key)) continue;
      this.announced.add(key);
      if (status === "closing") {
        const both = ORGANS.filter((o) => hud.organs[o] === "closing");
        both.forEach((o) => this.announced.add(`${o}-closing`));
        ui.banner(`${both.map((o) => ORGAN_TEXT[o].name).join(" and ")} will close`, "bad", 3.4);
        sounds.play("organ_warning");
      } else if (status === "closed") sounds.play("organ_closed", { gain: 0.8 });
      else ui.banner(`${ORGAN_TEXT[id].name} is the last organ`, "bad", 3.4);
    }
    for (const f of l.fighters) if (f.life === "dead") this.dead.add(f.id);
    while (this.pings.length > 0 && this.pings[0].until < this.line.clock) this.pings.shift();
  }

  end(): void {
    this.over = true;
    this.s.controls.enabled = false;
    this.s.hud.visible(false);
    for (const loop of ["infect", "burn", "medicine", "beam"] as const) this.s.sounds.loop(loop, 0);
  }
  dispose(): void {
    if (!this.over) this.end();
    const { s } = this;
    s.germs.update([], 0, 0);
    s.germs.updateTwins([]);
    s.immune.update([], 0, 0);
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
/** What the stretch of the loop is called in a real body. */
function trunkName(spot: MapSpot): string {
  if (spot.organ !== null) return "Blood";
  const l = spot.loop;
  if (l < 0.05 || l > 0.95) return "Heart";
  if (l < 0.44) return "Aorta";
  if (l < 0.56) return "Leg";
  return "Vena cava";
}
export type { OrganId };
