import { PerspectiveCamera, Vector3, type Scene } from "three";
import type { Arena } from "../shared/arena.ts";
import { BTN, stepBody, type Body, type Input, type Limits } from "../shared/body.ts";
import { heldWeapon, isWeapon, lootName, WEAPONS, type Inventory, type Loot, type WeaponId } from "../shared/items.ts";
import { getBody, regionAt } from "../shared/human.ts";
import { angleDelta, clamp, forwardX, forwardZ, hypot, lerp, yawTo } from "../shared/math.ts";
import {
  decodeInput, encodeInput, FLAG, feverAt, type DeathCause, type FeverState, type FighterInfo, type FighterSnap, type GameEvent, type MatchMsg, type SelfSnap, type Snapshot,
} from "../shared/protocol.ts";
import { ALERT_STEPS, CELLS, DT, FEVER_PHASES, GERM_TEXT, NEEDLE, REACH, TICK_HZ, TRAITS } from "../shared/rules.ts";
import type { Sound, Sounds } from "./audio.ts";
import type { Controls } from "./input.ts";
import type { Net } from "./net.ts";
import { BodyView } from "./render/body-view.ts";
import { GermView, type GermPose, type Relation } from "./render/germ-view.ts";
import { Fx } from "./render/fx.ts";
import { HostView } from "./render/host-view.ts";
import { shared } from "./render/materials.ts";
import type { Models } from "./render/models.ts";
import { Things, type CellView, type ShotView } from "./render/things.ts";
import { fate, type Hud, type MateRow } from "./ui/hud.ts";
import { MiniMap } from "./ui/map.ts";
import { byId, show } from "./ui/dom.ts";

/** Other germs are drawn this many ticks in the past, so there is always a next position to move toward. */
const DELAY = 4;
/** What sprays out of a germ, out of acid, out of the ground and out of an immune cell. */
const JUICE = ["#9be01a", "#d8ff5a", "#4f7a0a"] as const;
const ACID = ["#c8f01a", "#f4ffb0", "#7aa80a"] as const;
const CRUMBS = ["#ff9ac0", "#ffe2ee", "#c85a90"] as const;
const PLASMA = ["#ffffff", "#e4dcf4", "#7d4cc4"] as const;
const SWING_SOUND: Record<WeaponId, Sound> = {
  bare: "swing", spike: "stab", whip: "swing", hammer: "swing_big", platelets: "disc", antibody: "nail", acid: "squeeze", phages: "mites",
};

export interface GameDeps {
  scene: Scene;
  camera: PerspectiveCamera;
  models: Models;
  sounds: Sounds;
  hud: Hud;
  controls: Controls;
  net: Net;
  detail: "low" | "high";
}

/** One match as this player sees it: predicts their own germ, plays back everyone else. */
export class Game {
  private readonly arena: Arena;
  private readonly view: BodyView;
  private readonly host: HostView;
  private readonly things: Things;
  private readonly fx: Fx;
  private readonly map: MiniMap;
  private readonly infos = new Map<number, FighterInfo>();
  private readonly germs = new Map<number, GermView>();
  private readonly loot = new Map<number, Loot>();
  private readonly me: number | null;
  private readonly myTeam: number | null;

  private snaps: Snapshot[] = [];
  private tickBase = 0;
  private self: SelfSnap | null = null;
  private inv: Inventory | null;
  private fever: FeverState;
  private heat: number[] = [];
  private readonly infected: Set<number>;
  private kills = 0;
  /** Cells hit in the last moment, for the white flash. */
  private readonly stung = new Map<number, number>();
  private noticed = false;
  private wasTagged = false;

  private body: Body | null = null;
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;
  private offX = 0;
  private offY = 0;
  private offZ = 0;
  private pending: Input[] = [];
  private seq = 0;
  private acc = 0;
  private slot: 0 | 1 | 2 = 2;
  private alt = false;
  private localCooldown = 0;
  private strideLeft = 0;

  private readonly look = new Vector3();
  private readonly eye = new Vector3();
  private shake = 0;
  private dist = 6;
  private rolling = 0;
  private watchId: number | null = null;
  private deadNote = "";
  private asSpore = false;
  private pings: { x: number; z: number; until: number }[] = [];
  private pills: { x: number; z: number; until: number }[] = [];
  private mapLarge = false;
  private mapDue = 0;
  private now = 0;
  private ended = false;

  constructor(
    private readonly d: GameDeps,
    private readonly msg: MatchMsg,
  ) {
    this.arena = getBody();
    this.view = new BodyView(d.scene, this.arena, d.models, d.detail);
    this.host = new HostView(d.scene, this.arena, d.models, this.view.ground, msg.rideTurn);
    this.things = new Things(d.scene, this.arena, d.models);
    this.fx = new Fx(d.scene, this.arena);
    this.map = new MiniMap(byId<HTMLCanvasElement>("map"), this.arena);
    this.me = msg.you;
    this.inv = msg.inv;
    this.fever = msg.fever;
    this.infected = new Set(msg.infected);
    for (const f of msg.fighters) this.infos.set(f.id, f);
    this.myTeam = msg.you === null ? null : (this.infos.get(msg.you)?.team ?? null);
    for (const l of msg.loot) this.loot.set(l.id, l);
    if (msg.needle) this.host.start(msg.needle);

    d.hud.reset();
    d.hud.visible(true);
    d.hud.playing(msg.you !== null);
    d.controls.enabled = msg.you !== null;
    d.controls.pitch = -0.35;
    d.controls.yaw = this.arena.spec.ride(0, msg.rideTurn).yaw;
    d.controls.onSlot = (s) => this.select(s);
    d.controls.onSwap = () => this.cycle();
    d.controls.onThrowable = () => {
      this.alt = !this.alt;
    };
    d.controls.onPing = () => this.pingAhead();
    d.controls.onMap = () => this.toggleMap();
    d.controls.onTap = () => this.watchNext();
    byId("map").onclick = (e) => this.tapMap(e);
    this.toggleMap(false);
    d.sounds.music(null);
    d.sounds.play("start");
    d.sounds.play("mosquito", { gain: 0.35 });
    if (msg.tookOver && msg.you !== null) d.hud.message(`You took over a ${GERM_TEXT[this.germ(msg.you)].name.toLowerCase()} in a running match`);
    else if (msg.you !== null) d.hud.message(d.controls.touch ? "Tap Jump to drop" : "Press Space to drop", 5);
    else d.hud.watching("the match", "You join the next one");
  }

  dispose(): void {
    const { controls, hud, sounds } = this.d;
    controls.enabled = false;
    controls.release();
    controls.onTap = () => {};
    if (document.pointerLockElement) document.exitPointerLock();
    hud.visible(false);
    byId("map").onclick = null;
    this.toggleMap(false);
    sounds.loop("foam", 0);
    sounds.loop("feed", 0);
    for (const b of this.germs.values()) this.drop(b);
    this.view.dispose();
    this.host.dispose();
    this.things.dispose();
    this.fx.dispose();
  }
  private drop(b: GermView): void {
    this.d.scene.remove(b.root);
    b.dispose();
  }
  private germ(id: number): FighterInfo["germ"] {
    return this.infos.get(id)?.germ ?? "virus";
  }
  /** Results are on screen: keep drawing, stop playing. */
  end(): void {
    this.ended = true;
    this.d.controls.enabled = false;
    this.d.hud.visible(false);
    this.toggleMap(false);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  // ---------- From the server ----------

  onSnapshot(s: Snapshot): void {
    const measured = s.tick - (performance.now() / 1000) * TICK_HZ;
    if (this.snaps.length === 0 || Math.abs(measured - this.tickBase) > 12) this.tickBase = measured;
    else this.tickBase += (measured - this.tickBase) * 0.06;
    this.snaps.push(s);
    while (this.snaps.length > 12) this.snaps.shift();
    const mine = this.me === null ? undefined : s.fighters.find((f) => f.id === this.me);
    if (s.self && mine) this.reconcile(s.self, mine);
    else this.self = null;
  }

  private limits(self: SelfSnap, life: FighterSnap["life"]): Limits {
    return { speed: self.speed, rooted: self.rooted, gliding: life === "falling" };
  }

  /** Starts from the server's answer and replays what it has not seen yet. */
  private reconcile(self: SelfSnap, mine: FighterSnap): void {
    this.self = self;
    this.pending = this.pending.filter((i) => i.seq > self.ack);
    if (mine.life !== "alive" && mine.life !== "falling") {
      this.body = null;
      return;
    }
    const info = this.infos.get(mine.id);
    if (!info) return;
    const next = { ...self.body };
    const lim = this.limits(self, mine.life);
    for (const i of this.pending) stepBody(next, i, this.arena, TRAITS[info.germ], lim);
    if (this.body) {
      const dx = this.body.x - next.x;
      const dy = this.body.y - next.y;
      const dz = this.body.z - next.z;
      if (dx * dx + dy * dy + dz * dz < 25) {
        this.offX += dx;
        this.offY += dy;
        this.offZ += dz;
      } else this.offX = this.offY = this.offZ = 0;
      this.prevX -= dx;
      this.prevY -= dy;
      this.prevZ -= dz;
    } else {
      this.prevX = next.x;
      this.prevY = next.y;
      this.prevZ = next.z;
      this.offX = this.offY = this.offZ = 0;
    }
    this.body = next;
  }

  onEvents(list: GameEvent[]): void {
    for (const e of list) this.onEvent(e);
  }
  private name(id: number): string {
    return this.infos.get(id)?.name ?? "Someone";
  }

  private onEvent(e: GameEvent): void {
    const { hud, sounds } = this.d;
    switch (e.e) {
      case "hit": {
        const at = { x: e.x, y: e.y, z: e.z };
        const by = this.germs.get(e.by)?.root.position;
        const dx = by ? e.x - by.x : 0;
        const dz = by ? e.z - by.z : 0;
        const l = hypot(dx, dz) || 1;
        const quiet = e.w === "fever" || e.w === "acidpool";
        this.fx.burst({ ...at, count: Math.min(18, 5 + e.dmg / 2.5), colours: e.w === "fever" ? ["#ff8a1f", "#ffd23f"] : JUICE, speed: 4.5, size: 0.2, dx: dx / l, dz: dz / l });
        this.germs.get(e.to)?.hit();
        if (e.to === this.me) {
          hud.hurt(e.dmg);
          this.shake = Math.min(1.2, this.shake + e.dmg * 0.022);
          sounds.play(e.w === "macrophage" ? "gulp" : "hurt", { gain: clamp(0.3 + e.dmg / 45, 0.3, 1) });
          navigator.vibrate?.(Math.min(90, 15 + e.dmg * 2));
        } else if (!quiet) this.hitSound(e.w === "whip" ? "kick" : e.w === "platelets" ? "disc_hit" : null, at, e.by === this.me);
        if (e.by === this.me && e.to !== this.me) this.scored(e.x, e.y, e.z, e.dmg);
        return;
      }
      case "cellhit": {
        this.fx.burst({ x: e.x, y: e.y, z: e.z, count: Math.min(14, 4 + e.dmg / 3), colours: PLASMA, speed: 4, size: 0.24 });
        this.stung.set(e.id, this.now + 0.14);
        this.hitSound(null, e, e.by === this.me);
        if (e.by === this.me) this.scored(e.x, e.y, e.z, e.dmg);
        return;
      }
      case "cellkill": {
        this.fx.burst({ x: e.x, y: e.y + 0.8, z: e.z, count: e.kind === "macrophage" ? 60 : 30, colours: e.kind === "twin" ? JUICE : PLASMA, speed: e.kind === "macrophage" ? 9 : 6, size: 0.36, life: 1 });
        if (e.kind === "neutrophil") this.fx.puddle(e.x, e.z, e.y, 3, "#cbb6ee", 4, 0.65);
        sounds.play("cell_die", { at: e, gain: 0.8, range: 55, rate: e.kind === "macrophage" ? 0.65 : 1.1 });
        if (e.by === this.me && e.kind !== "neutrophil") hud.message(`You destroyed a ${CELLS[e.kind].name}`);
        return;
      }
      case "infect": {
        this.infected.add(e.cell);
        const c = this.arena.hostCells[e.cell];
        this.fx.burst({ x: c.x, y: c.y + 2.5, z: c.z, count: 48, colours: [...CRUMBS, ...JUICE], speed: 8, up: 9, size: 0.4, life: 1.1 });
        this.fx.puddle(c.x, c.z, c.y, 3.2, "#8fb81a", 7, 0.55);
        sounds.play("splat", { at: c, gain: 0.95, range: 60 });
        return;
      }
      case "trait": {
        const germ = this.germ(e.by);
        sounds.play(`trait_${germ}`, { at: e, gain: e.by === this.me ? 0.9 : 0.7, range: 50 });
        if (germ === "fungus") {
          this.fx.puddle(e.x, e.z, e.y, 7, "#4f7a2a", 1.6, 0.7);
          this.fx.burst({ x: e.x, y: e.y + 0.2, z: e.z, count: 60, colours: ["#6a8a3a", "#c8e08a", "#3a4f1a"], speed: 9, up: 5, size: 0.3, spread: 5 });
        } else if (germ === "bacterium") this.fx.burst({ x: e.x, y: e.y + 0.9, z: e.z, count: 26, colours: JUICE, speed: 5, size: 0.3 });
        else if (germ === "parasite") this.fx.burst({ x: e.x, y: e.y + 0.9, z: e.z, count: 40, colours: ["#d8a8ff", "#ffffff", "#8a5cf0"], speed: 4, up: 4, size: 0.3, gravity: 5, life: 1 });
        else if (germ === "prion") this.fx.ring(e.x, e.y, e.z, 6, "#d8203a", 0.5);
        return;
      }
      case "kill": {
        const mine = e.by === this.me || e.to === this.me;
        hud.kill(e.by === null ? null : this.name(e.by), this.name(e.to), e.w, mine);
        const b = this.germs.get(e.to);
        if (b) {
          const p = b.root.position;
          this.fx.burst({ x: p.x, y: p.y + 0.8, z: p.z, count: 46, colours: JUICE, speed: 7, size: 0.34, life: 1 });
          this.fx.puddle(p.x, p.z, p.y, 1.9, "#7aa81a", 9, 0.6);
          sounds.play("death", { at: { x: p.x, y: p.y, z: p.z }, gain: 0.8, range: 60 });
          if (!e.spore) b.dying = 0.01;
        }
        if (e.by === this.me && e.to !== this.me) {
          this.kills++;
          sounds.play("kill", { gain: 0.8 });
          hud.message(e.spore ? `${this.name(e.to)} left a spore. Break it to finish the job` : `You killed ${this.name(e.to)}`);
        }
        if (e.to === this.me) this.onMyDeath(e.by, e.w, e.spore);
        return;
      }
      case "gone": {
        const s = this.latest(e.id);
        if (s) {
          this.fx.burst({ x: s.x, y: s.y + 0.7, z: s.z, count: 26, colours: ["#e0f58a", "#5a7a1a", "#3a5010"], speed: 5, size: 0.26 });
          sounds.play("crack", { at: s, gain: 0.8 });
        }
        if (e.id === this.me) {
          this.deadNote = "Your spore died";
          this.finalDeath();
        }
        return;
      }
      case "revive": {
        const s = this.latest(e.id);
        if (s) {
          this.fx.burst({ x: s.x, y: s.y + 0.8, z: s.z, count: 34, colours: ["#e0f58a", "#9be01a", "#ffffff"], speed: 6, up: 8, size: 0.26 });
          sounds.play("hatch", { at: s, gain: 0.95, range: 60 });
        }
        if (e.id === this.me) {
          this.watchId = null;
          this.asSpore = false;
          this.d.controls.enabled = true;
          hud.playing(true);
          hud.watching(null, "");
          hud.message(`${this.name(e.by)} woke you up`);
        } else if (e.by === this.me) hud.message(`You woke ${this.name(e.id)}`);
        return;
      }
      case "boom": {
        const at = { x: e.x, y: e.y, z: e.z };
        if (e.kind === "acid") {
          this.fx.burst({ ...at, count: 34, colours: ACID, speed: 7.5, size: 0.3 });
          this.fx.puddle(e.x, e.z, e.y, e.r, "#b4e018", 4);
          sounds.play("splat", { at, gain: 0.9, range: 55 });
        } else if (e.kind === "clot") {
          this.fx.burst({ ...at, count: 28, colours: ["#d8283a", "#ffe8b0", "#7a0a1c"], speed: 6, size: 0.34 });
          this.fx.puddle(e.x, e.z, e.y, e.r, "#a81430", 2.2);
          sounds.play("wax", { at, gain: 0.95, range: 70 });
        } else {
          this.fx.burst({ ...at, count: 60, colours: ["#ff8a1f", "#ff4a1a", "#ffe04a"], speed: 5, up: 6, size: 0.26, life: 1.5, gravity: 4, spread: e.r * 0.6 });
          this.fx.ring(e.x, e.y, e.z, e.r * 1.6, "#ff4a1a", 0.6);
          sounds.play("powder", { at, gain: 0.9, range: 60 });
        }
        return;
      }
      case "zap":
        this.fx.zap(e.pts);
        sounds.play("zap", { at: { x: e.pts[0], y: e.pts[1], z: e.pts[2] }, range: 60 });
        return;
      case "loot":
        for (const l of e.items) this.loot.set(l.id, l);
        return;
      case "took": {
        const l = this.loot.get(e.id);
        this.loot.delete(e.id);
        if (l && e.by === this.me) sounds.play(isWeapon(l.kind) ? "pickup_weapon" : "pickup", { gain: 0.7 });
        else if (l) sounds.play("pickup", { at: l, gain: 0.35, range: 18 });
        return;
      }
      case "pill":
        this.things.dropPill(e);
        this.pills.push({ x: e.x, z: e.z, until: this.now + 45 });
        sounds.play("crate_fall", { at: e, range: 150, gain: 0.7 });
        hud.message("The patient took a pill. It is full of severe weapons");
        return;
      case "fever":
        this.fever = e.fever;
        sounds.play("tick");
        return;
      case "heat":
        this.heat = e.cells;
        this.view.setHeat(e.cells);
        return;
      case "say":
        hud.patientSays(e.text);
        return;
      case "ping":
        this.pings.push({ x: e.x, z: e.z, until: this.now + 7 });
        this.fx.ring(e.x, this.arena.groundAt(e.x, e.z), e.z, 4, "#0050d8", 0.9);
        sounds.play("tick", { rate: 1.6 });
        if (e.by !== this.me) hud.message(`${this.name(e.by)} marked a spot`, 1.8);
        return;
      case "swap": {
        const i = this.infos.get(e.id);
        if (i) {
          i.name = e.name;
          i.bot = e.bot;
          this.germs.get(e.id)?.setName(e.name);
        }
        return;
      }
      case "inv":
        this.onInventory(e.inv);
        return;
      case "needle":
        this.host.start(e);
        this.needlePlayed = false;
        sounds.play("warn", { gain: 0.6 });
        return;
    }
  }

  private hitSound(special: Sound | null, at: { x: number; y: number; z: number }, mine: boolean): void {
    this.d.sounds.play(special ?? (`hit${Math.floor(Math.random() * 3)}` as Sound), { at, gain: mine ? 0.95 : 0.6 });
  }
  private scored(x: number, y: number, z: number, dmg: number): void {
    this.d.hud.marker();
    const p = this.project(x, y + 0.8, z);
    if (p) this.d.hud.number(p.x, p.y, dmg, dmg >= 28);
  }

  private onInventory(inv: Inventory): void {
    const old = this.inv;
    this.inv = inv;
    // Take a new weapon in hand when holding nothing better, and let go of an empty one.
    for (const i of [0, 1] as const) {
      if (inv.slots[i] && !old?.slots[i] && this.slot === 2) this.slot = i;
    }
    if (this.slot !== 2 && !inv.slots[this.slot]) this.slot = inv.slots[0] ? 0 : inv.slots[1] ? 1 : 2;
    if (this.alt ? inv.clot === 0 && inv.histamine > 0 : inv.histamine === 0 && inv.clot > 0) this.alt = !this.alt;
    if (old && inv.sugar < old.sugar) this.d.sounds.play("healed", { gain: 0.6 });
  }

  private onMyDeath(by: number | null, how: DeathCause, spore: boolean): void {
    const { hud, controls } = this.d;
    this.body = null;
    this.watchId = by;
    this.pending = [];
    const cause = by !== null ? `${this.name(by)} killed you` : `You ${fate(how).replace(/^was /, "were ")}`;
    this.deadNote = spore ? `${cause}. A teammate can wake your spore` : cause;
    controls.enabled = false;
    this.asSpore = spore;
    if (!spore) this.finalDeath();
    hud.playing(false);
    hud.setPrompt(null);
    hud.setDanger(null);
    navigator.vibrate?.([60, 50, 140]);
  }

  /** No way back into this match: free the mouse, so the buttons can be clicked. */
  private finalDeath(): void {
    this.asSpore = false;
    this.d.controls.enabled = false;
    if (document.pointerLockElement) document.exitPointerLock();
  }

  // ---------- Choices the player makes ----------

  private select(s: 0 | 1 | 2): void {
    if (s !== 2 && !this.inv?.slots[s]) return;
    if (this.slot !== s) this.d.sounds.play("tick", { gain: 0.5 });
    this.slot = s;
  }
  private cycle(): void {
    for (let i = 1; i <= 2; i++) {
      const s = ((this.slot + i) % 3) as 0 | 1 | 2;
      if (s === 2 || this.inv?.slots[s]) {
        this.select(s);
        return;
      }
    }
  }
  private pingAhead(): void {
    const a = this.aim();
    this.d.net.send({ t: "ping", x: clamp(a.x, -150, 150), z: clamp(a.z, -150, 150) });
  }
  private toggleMap(on = !this.mapLarge): void {
    this.mapLarge = on;
    this.mapDue = 0;
    byId("map").classList.toggle("large", on);
    show(byId("map-hint"), on && this.msg.mode !== "solo");
  }
  private tapMap(e: MouseEvent): void {
    if (this.mapLarge && this.me !== null && this.msg.mode !== "solo") {
      const p = this.map.locate(e.clientX, e.clientY);
      this.d.net.send({ t: "ping", x: clamp(p.x, -150, 150), z: clamp(p.z, -150, 150) });
    }
    this.toggleMap();
  }
  private watchNext(): void {
    if (this.ended || this.d.controls.enabled) return;
    const last = this.snaps[this.snaps.length - 1];
    const alive = last?.fighters.filter((f) => f.life === "alive") ?? [];
    const mates = alive.filter((f) => this.infos.get(f.id)?.team === this.myTeam);
    const pool = mates.length > 0 ? mates : alive;
    if (pool.length === 0) return;
    const at = pool.findIndex((f) => f.id === this.watchId);
    this.watchId = pool[(at + 1) % pool.length].id;
  }

  // ---------- One tick of the local germ ----------

  private get serverTick(): number {
    return (performance.now() / 1000) * TICK_HZ + this.tickBase;
  }
  private latest(id: number): FighterSnap | undefined {
    for (let i = this.snaps.length - 1; i >= 0; i--) {
      const f = this.snaps[i].fighters.find((x) => x.id === id);
      if (f) return f;
    }
    return undefined;
  }

  /** What the middle of the screen points at. */
  private aim(): { x: number; y: number; z: number; target: boolean } {
    const { camera } = this.d;
    camera.getWorldDirection(this.look);
    const { x: ox, y: oy, z: oz } = camera.position;
    const { x: dx, y: dy, z: dz } = this.look;
    let far = 75;
    for (let s = this.dist + 1; s < far; s += 0.8) {
      if (this.arena.solidAt(ox + dx * s, oy + dy * s, oz + dz * s, 0)) {
        far = s;
        break;
      }
    }
    let enemy: number | null = null;
    for (const [id, b] of this.germs) {
      if (b.relation !== "enemy" || b.dying > 0) continue;
      const p = b.root.position;
      const t = (p.x - ox) * dx + (p.y + 0.9 - oy) * dy + (p.z - oz) * dz;
      if (t < this.dist * 0.7 || t > far) continue;
      if (Math.hypot(ox + dx * t - p.x, oy + dy * t - p.y - 0.9, oz + dz * t - p.z) < 1.05) {
        far = t;
        enemy = id;
      }
    }
    let cell = false;
    for (const c of this.cellViews) {
      if (c.side === "mate") continue;
      const rule = CELLS[c.kind];
      const t = (c.x - ox) * dx + (c.y + rule.h * 0.5 - oy) * dy + (c.z - oz) * dz;
      if (t < this.dist * 0.7 || t > far) continue;
      if (Math.hypot(ox + dx * t - c.x, oy + dy * t - c.y - rule.h * 0.5, oz + dz * t - c.z) < rule.r * 1.15) {
        far = t;
        cell = true;
      }
    }
    return { x: ox + dx * far, y: oy + dy * far, z: oz + dz * far, target: cell || enemy !== null };
  }

  private weapon(): WeaponId {
    return this.inv ? heldWeapon({ ...this.inv, active: this.slot }).id : "bare";
  }

  /** Thumbs cannot track a target through hair, so touch players' shots bend to one near the crosshair. */
  private assist(from: Body, yaw: number): { yaw: number; pitch: number } | null {
    if (!this.d.controls.touch) return null;
    const def = WEAPONS[this.weapon()];
    const reach = def.kind === "melee" ? def.range + 2 : def.kind === "swarm" ? 24 : 32;
    let best: { yaw: number; pitch: number } | null = null;
    let bestScore = 1;
    const marks = [...this.germs.values()].filter((b) => b.relation === "enemy" && b.dying === 0 && b.uniforms.uSolid.value > 0.3).map((b) => b.root.position as { x: number; y: number; z: number });
    for (const c of this.cellViews) if (c.side !== "mate") marks.push({ x: c.x, y: c.y + CELLS[c.kind].h * 0.3, z: c.z });
    for (const p of marks) {
      const dx = p.x - from.x;
      const dz = p.z - from.z;
      const d = hypot(dx, dz);
      if (d > reach) continue;
      const off = Math.abs(angleDelta(yaw, yawTo(dx, dz)));
      const cone = def.kind === "melee" ? 1.3 : lerp(0.6, 0.2, d / reach);
      const score = off / cone + d / reach / 3;
      if (off > cone || score > bestScore) continue;
      if (!this.arena.lineClear(from.x, from.y + 1.1, from.z, p.x, p.y + 1, p.z)) continue;
      bestScore = score;
      const rise = p.y - from.y - 0.2;
      let pitch = Math.atan2(rise, d);
      if (def.kind === "glob") {
        const s2 = def.speed ** 2;
        const disc = s2 * s2 - def.gravity * (def.gravity * d * d + 2 * rise * s2);
        pitch = (disc < 0 ? 0.75 : Math.atan((s2 - Math.sqrt(disc)) / (def.gravity * d))) - 0.16;
      }
      best = { yaw: yawTo(dx, dz), pitch };
    }
    return best;
  }

  private step(): void {
    const { controls, sounds, net } = this.d;
    const raw = controls.sample();
    const { self, body } = this;
    if (!self || this.me === null || !this.inv) return;
    const life = this.latest(this.me)?.life;
    if (life !== "alive" && life !== "falling" && life !== "riding") return;

    let yaw = controls.yaw;
    let pitch = controls.pitch;
    if (body) {
      const a = this.aim();
      const dx = a.x - body.x;
      const dz = a.z - body.z;
      const d = hypot(dx, dz);
      // The camera sits beside the germ, so a hair right in front of it would pull the aim sideways.
      // Follow the crosshair's exact point only when it is far enough away for that not to show.
      const far = clamp((d - 5) / 8, 0, 1);
      yaw += angleDelta(yaw, yawTo(dx, dz)) * far;
      pitch += (Math.atan2(a.y - body.y - 1.15, Math.max(d, 1)) - pitch) * far;
      const help = this.assist(body, controls.yaw);
      if (help && controls.attacking) {
        yaw = help.yaw;
        pitch = help.pitch;
      }
    }
    // Walk where the camera looks, even when the germ aims a little to the side.
    const turn = angleDelta(yaw, controls.yaw);
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const wire = encodeInput({
      seq: ++this.seq, mx: raw.mx * c - raw.mz * s, mz: raw.mx * s + raw.mz * c, yaw, pitch, buttons: raw.buttons, slot: this.slot,
      seenTick: Math.max(0, Math.round(this.serverTick - DELAY)), alt: this.alt,
    });
    net.sendInput(wire);
    // Predict with the rounded numbers the server will read, not the exact ones.
    const input = decodeInput(wire);
    if (!input || !body || life === "riding") return;
    this.pending.push(input);
    if (this.pending.length > 60) this.pending.shift();

    const info = this.infos.get(this.me);
    if (!info) return;
    const wasUp = body.grounded;
    const wasClimbing = body.climbing;
    const fall = body.vy;
    const dashing = body.dashT > 0;
    this.prevX = body.x;
    this.prevY = body.y;
    this.prevZ = body.z;
    stepBody(body, input, this.arena, TRAITS[info.germ], this.limits(self, life));

    if (!body.grounded && body.vy > 18 && fall <= 0) {
      sounds.play("bounce", { gain: 0.9 });
      this.fx.burst({ x: body.x, y: body.y, z: body.z, count: 26, colours: CRUMBS, speed: 7, size: 0.28 });
    } else if (wasUp && !body.grounded && body.vy > 5) sounds.play("jump", { gain: 0.45 });
    if (!wasUp && body.grounded && fall < -9) {
      sounds.play("land", { gain: clamp(-fall / 30, 0.25, 0.9) });
      this.fx.burst({ x: body.x, y: body.y + 0.1, z: body.z, count: 8, colours: CRUMBS, speed: 3.4, up: 2, size: 0.16 });
      if (fall < -16) this.shake = Math.max(this.shake, 0.3);
    }
    if (!dashing && body.dashT > 0) {
      sounds.play("dash", { gain: 0.6 });
      this.fx.burst({ x: body.x, y: body.y + 0.3, z: body.z, count: 10, colours: CRUMBS, speed: 4, up: 2, size: 0.18 });
    }
    this.strideLeft -= hypot(body.x - this.prevX, body.z - this.prevZ) + Math.abs(body.climbing ? body.y - this.prevY : 0);
    if (this.strideLeft <= 0) {
      this.strideLeft = body.climbing ? 1.1 : 2.3;
      if (body.climbing) sounds.play("climb", { gain: 0.4 });
      else if (body.grounded) sounds.play(`step${Math.floor(Math.random() * 3)}` as Sound, { gain: this.arena.isFluid(body.x, body.z) ? 0.5 : 0.28 });
    }
    if (!wasClimbing && body.climbing) sounds.play("climb", { gain: 0.5 });
    this.attackLocally(input);
  }

  /** Plays the player's own swing now instead of after a round trip. The server still decides the hit. */
  private attackLocally(input: Input): void {
    this.localCooldown -= DT;
    if ((input.buttons & BTN.attack) === 0 || this.localCooldown > 0 || this.me === null) return;
    const id = this.weapon();
    if (id === "antibody" && this.snaps[this.snaps.length - 1]?.shots.some((s) => s.kind === "antibody" && s.owner === this.me)) return;
    this.localCooldown = WEAPONS[id].cooldown;
    this.germs.get(this.me)?.startSwing(id);
    this.d.sounds.play(SWING_SOUND[id], { gain: 0.6 });
  }

  // ---------- One frame ----------

  private pose(id: number, tick: number): FighterSnap | null {
    const { snaps } = this;
    for (let i = snaps.length - 1; i > 0; i--) {
      if (snaps[i - 1].tick > tick) continue;
      const a = snaps[i - 1].fighters.find((f) => f.id === id);
      const b = snaps[i].fighters.find((f) => f.id === id);
      if (!a || !b) return b ?? null;
      const k = clamp((tick - snaps[i - 1].tick) / (snaps[i].tick - snaps[i - 1].tick), 0, 1.4);
      if (hypot(b.x - a.x, b.z - a.z) > 12) return b;
      return { ...b, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k), yaw: a.yaw + angleDelta(a.yaw, b.yaw) * k, pitch: lerp(a.pitch, b.pitch, k) };
    }
    return snaps[snaps.length - 1]?.fighters.find((f) => f.id === id) ?? null;
  }

  private relation(id: number): Relation {
    if (id === this.me) return "self";
    return this.infos.get(id)?.team === this.myTeam ? "mate" : "enemy";
  }

  frame(dt: number, t: number): void {
    this.now = t;
    const { camera, sounds } = this.d;
    if (this.snaps.length === 0) return;
    this.acc = Math.min(this.acc + dt, DT * 6);
    while (this.acc >= DT) {
      this.acc -= DT;
      this.step();
    }
    const fade = Math.exp(-11 * dt);
    this.offX *= fade;
    this.offY *= fade;
    this.offZ *= fade;

    const tick = this.serverTick;
    const past = tick - DELAY;
    const last = this.snaps[this.snaps.length - 1];
    const feet: { x: number; y: number; z: number }[] = [];
    const spores: { x: number; y: number; z: number; waking: number }[] = [];
    const drills: { x: number; z: number }[] = [];
    this.cellViews = this.viewCells(past);
    const seen = new Set<number>();
    let feedNear = 0;
    for (const f of last.fighters) {
      seen.add(f.id);
      const seenAt = this.pose(f.id, past);
      if (!seenAt) continue;
      let pose: GermPose = { ...seenAt, most: TRAITS[this.germ(f.id)].health };
      if (f.id === this.me && this.body) {
        const k = this.acc / DT;
        const b = this.body;
        pose = {
          ...f, most: pose.most, yaw: this.d.controls.yaw, pitch: this.d.controls.pitch, weapon: this.weapon(),
          x: lerp(this.prevX, b.x, k) + this.offX, y: lerp(this.prevY, b.y, k) + this.offY, z: lerp(this.prevZ, b.z, k) + this.offZ,
          flags: (f.flags & ~(FLAG.grounded | FLAG.climbing)) | (b.grounded ? FLAG.grounded : 0) | (b.climbing ? FLAG.climbing : 0),
        };
      }
      if (f.life === "spore") {
        const waking = last.fighters.some((o) => (o.flags & FLAG.reviving) !== 0 && hypot(o.x - f.x, o.z - f.z) < REACH) ? 1 : 0;
        spores.push({ x: f.x, y: f.y, z: f.z, waking });
        const b = this.germs.get(f.id);
        if (b) b.root.visible = false;
        continue;
      }
      if ((f.flags & FLAG.infecting) !== 0) drills.push(f);
      this.drawGerm(f, pose, dt, t);
      feet.push(pose);
      if ((f.flags & (FLAG.feeding | FLAG.infecting)) !== 0) feedNear = Math.max(feedNear, f.id === this.me ? 1 : 1 - hypot(f.x - camera.position.x, f.z - camera.position.z) / 20);
    }
    for (const [id, b] of this.germs) {
      if (seen.has(id)) continue;
      if (b.dying > 0) b.update({} as GermPose, dt, t, 0);
      if (b.dying === 0 || b.gone) {
        this.drop(b);
        this.germs.delete(id);
      }
    }
    sounds.loop("feed", Math.max(0, feedNear) * 0.5);

    const subject = this.moveCamera(dt, last);
    const fever = feverAt(this.fever, tick);
    const next = { x: this.fever.x1, z: this.fever.z1, r: this.fever.r1 };
    this.view.update(dt, fever, next);
    const quake = this.host.update(tick, subject.x, subject.z);
    this.shake = Math.max(this.shake, quake * 0.9);
    this.updateNeedleSound(tick);
    this.things.update({ loot: this.loot.values(), shots: this.shotViews(past), spores, cells: this.cellViews, infected: this.infected, drills, feet, t, tick, camX: camera.position.x, camZ: camera.position.z });
    this.fx.setScale(innerHeight * Math.min(2, devicePixelRatio), camera.fov);
    this.fx.update(dt);

    sounds.hear(subject.x, subject.y + 1, subject.z, this.d.controls.yaw);
    const edge = fever.r - hypot(subject.x - fever.x, subject.z - fever.z);
    if (!this.ended) sounds.ambience(regionAt(subject.x, subject.z));
    sounds.loop("foam", clamp(1 - edge / 26, 0, 1) * 0.42);
    const alive = last.fighters.filter((f) => f.life === "alive" || f.life === "falling" || f.life === "riding");
    const late = clamp(1 - alive.length / 16, 0, 1);
    sounds.loop("music_tense", !this.ended && this.fever.phase >= 2 ? 0.12 + 0.22 * late : 0);
    sounds.heartbeat(t, 62 + 78 * late, 0.16 + 0.34 * late);
    if (!this.ended) this.updateHud(last, fever, next, subject, alive, tick, t);
  }

  private needlePlayed = true;
  private updateNeedleSound(tick: number): void {
    const n = this.host.danger;
    if (!n || this.needlePlayed || tick < n.hitTick - 8) return;
    this.needlePlayed = true;
    this.d.sounds.play("needle", { at: { x: n.x, y: 0, z: n.z }, range: 130 });
  }

  private cellViews: CellView[] = [];
  /** The body's cells, between the last two snapshots. */
  private viewCells(past: number): CellView[] {
    const { snaps } = this;
    let i = snaps.length - 1;
    while (i > 1 && snaps[i - 1].tick > past) i--;
    const b = snaps[i];
    const a = snaps[i - 1] ?? b;
    const k = clamp((past - a.tick) / Math.max(1, b.tick - a.tick), 0, 1.3);
    return b.cells.map((c) => {
      const o = a.cells.find((x) => x.id === c.id) ?? c;
      const flash = clamp(((this.stung.get(c.id) ?? 0) - this.now) / 0.14, 0, 1);
      const side = c.team === null ? null : c.team === this.myTeam ? "mate" : "enemy";
      return { ...c, x: lerp(o.x, c.x, k), y: lerp(o.y, c.y, k), z: lerp(o.z, c.z, k), yaw: o.yaw + angleDelta(o.yaw, c.yaw) * k, flash, side };
    });
  }

  private drawGerm(f: FighterSnap, pose: GermPose, dt: number, t: number): void {
    let b = this.germs.get(f.id);
    if (!b) {
      const info = this.infos.get(f.id);
      if (!info) return;
      b = new GermView(this.d.models, info, this.relation(f.id));
      this.germs.set(f.id, b);
      this.d.scene.add(b.root);
    }
    const p = this.d.camera.position;
    const d = Math.hypot(pose.x - p.x, pose.y - p.y, pose.z - p.z);
    b.root.visible = d < 170 && !(f.id === this.me && this.dist < 1.6);
    if (f.id !== this.me && this.germSwung(b, pose)) this.d.sounds.play(SWING_SOUND[pose.weapon], { at: pose, gain: 0.45, range: 34 });
    b.update(pose, dt, t, d);
  }
  private readonly swings = new WeakMap<GermView, number>();
  private germSwung(b: GermView, pose: GermPose): boolean {
    const old = this.swings.get(b);
    this.swings.set(b, pose.attacks);
    return old !== undefined && old !== pose.attacks;
  }

  private shotViews(past: number): ShotView[] {
    const { snaps } = this;
    const out: ShotView[] = [];
    const b = snaps[snaps.length - 1];
    const a = snaps[snaps.length - 2];
    if (!b || !a) return out;
    const span = Math.max(1, b.tick - a.tick);
    for (const s of b.shots) {
      const o = a.shots.find((x) => x.id === s.id);
      const vx = o ? (s.x - o.x) / span : 0;
      const vy = o ? (s.y - o.y) / span : 0;
      const vz = o ? (s.z - o.z) / span : 0;
      // The player's own shots run on current time so they leave the hand at once; others match the germs around them.
      const k = clamp((s.owner === this.me ? this.serverTick : past + 2) - b.tick, -span, 3);
      out.push({ id: s.id, kind: s.kind, x: s.x + vx * k, y: s.y + vy * k, z: s.z + vz * k, vx, vz });
    }
    return out;
  }

  private moveCamera(dt: number, last: Snapshot): { x: number; y: number; z: number } {
    const { camera, controls } = this.d;
    let id = this.me;
    const mine = this.me === null ? undefined : last.fighters.find((f) => f.id === this.me);
    const playing = mine && (mine.life === "alive" || mine.life === "falling" || mine.life === "riding");
    if (!playing) {
      const target = this.watchId === null ? undefined : last.fighters.find((f) => f.id === this.watchId && f.life !== "spore");
      if (!target) this.watchNextQuietly(last);
      id = this.watchId;
      this.d.hud.watching(id === null ? null : this.name(id), this.deadNote || "You join the next match", !this.asSpore);
    }
    const b = id === null ? undefined : this.germs.get(id);
    const at = b ? b.root.position : this.eye;
    if (b) this.eye.lerp(at, playing ? 1 : clamp(dt * 6, 0, 1));
    const riding = mine?.life === "riding" && playing;
    const falling = mine?.life === "falling" && playing;

    const cy = Math.cos(controls.pitch);
    this.look.set(forwardX(controls.yaw) * cy, Math.sin(controls.pitch), forwardZ(controls.yaw) * cy);
    const portrait = innerHeight > innerWidth;
    const want = riding ? 17 : falling ? 10 : portrait ? 7.4 : 6.2;
    const side = riding || falling ? 0 : portrait ? 0.55 : 1.05;
    const px = this.eye.x - this.look.z * side * (cy > 0.1 ? 1 / cy : 1) * 0.9;
    const pz = this.eye.z + this.look.x * side * (cy > 0.1 ? 1 / cy : 1) * 0.9;
    const py = this.eye.y + (riding ? 3 : 2.15);
    let far = want;
    for (let s = 0.6; s <= want; s += 0.35) {
      const x = px - this.look.x * s;
      const y = py - this.look.y * s;
      const z = pz - this.look.z * s;
      // Only the ground stops the camera. Everything else dissolves when it is in the way.
      if (y < this.arena.groundAt(x, z) + 0.45) {
        far = Math.max(0.6, s - 0.5);
        break;
      }
    }
    // Pull in fast when something is behind, ease back out slowly.
    this.dist = far < this.dist ? lerp(this.dist, far, clamp(dt * 22, 0, 1)) : lerp(this.dist, far, clamp(dt * 4, 0, 1));
    this.shake = Math.max(0, this.shake - dt * 2.2);
    const k = this.shake ** 2 * 0.5;
    this.rolling += dt * 34;
    camera.position.set(
      px - this.look.x * this.dist + Math.sin(this.rolling * 1.3) * k,
      py - this.look.y * this.dist + Math.sin(this.rolling * 1.7) * k,
      pz - this.look.z * this.dist + Math.cos(this.rolling) * k,
    );
    if (camera.view) camera.clearViewOffset();
    camera.rotation.set(controls.pitch, controls.yaw, Math.sin(this.rolling * 0.9) * k * 0.05, "YXZ");
    camera.updateMatrixWorld();
    shared.uSubject.value.set(this.eye.x, this.eye.y + 0.95, this.eye.z).applyMatrix4(camera.matrixWorldInverse);
    return { x: this.eye.x, y: this.eye.y, z: this.eye.z };
  }
  private watchNextQuietly(last: Snapshot): void {
    const alive = last.fighters.filter((f) => f.life !== "spore");
    const mate = alive.find((f) => this.infos.get(f.id)?.team === this.myTeam && f.id !== this.me);
    this.watchId = (mate ?? alive[0])?.id ?? null;
  }

  private project(x: number, y: number, z: number): { x: number; y: number } | null {
    const v = this.look.set(x, y, z).project(this.d.camera);
    if (v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight };
  }

  // ---------- HUD ----------

  private updateHud(last: Snapshot, fever: { x: number; z: number; r: number }, next: { x: number; z: number; r: number }, at: { x: number; y: number; z: number }, alive: FighterSnap[], tick: number, t: number): void {
    const { hud, controls } = this.d;
    const mine = this.me === null ? undefined : last.fighters.find((f) => f.id === this.me);
    const teams = new Set(alive.map((f) => this.infos.get(f.id)?.team)).size;
    const moving = tick >= this.fever.startTick;
    const toSafe = hypot(at.x - next.x, at.z - next.z) - next.r;
    const { phase, startTick, endTick } = this.fever;
    const lastPhase = phase === FEVER_PHASES.length - 1;
    const before = phase === 0 ? 37 : FEVER_PHASES[phase - 1].temp;
    const germ = this.me === null ? "virus" : this.germ(this.me);
    const alert = this.self?.alert ?? 0;
    const tagged = ((mine?.flags ?? 0) & FLAG.tagged) !== 0;
    hud.update({
      left: alive.length, teamsLeft: teams, kills: this.kills, mode: this.msg.mode,
      health: mine && mine.life !== "spore" ? mine.health : 0, most: TRAITS[germ].health, membrane: mine?.membrane ?? 0,
      feverSeconds: ((moving ? endTick : startTick) - tick) / TICK_HZ, feverMoving: moving,
      temperature: lerp(before, FEVER_PHASES[phase].temp, clamp((tick - startTick) / (endTick - startTick), 0, 1)),
      toSafe: mine && !lastPhase && toSafe > 0.5 ? toSafe : 0, outside: hypot(at.x - fever.x, at.z - fever.z) > fever.r,
      charge: this.weapon() === "hammer" ? (this.self?.charge ?? 0) : 0,
      boomerangOut: this.weapon() === "antibody" && last.shots.some((s) => s.kind === "antibody" && s.owner === this.me), progress: this.self?.progress ?? 0,
      alert, tagged, germ, traitIn: this.self?.traitIn ?? 0, traitOf: TRAITS[germ].cooldown,
    });
    const hunted = alert >= ALERT_STEPS.hunted;
    if (hunted && !this.noticed) this.d.sounds.play("noticed", { gain: 0.6 });
    if (tagged && !this.wasTagged) this.d.sounds.play("tagged", { gain: 0.7 });
    this.noticed = hunted;
    this.wasTagged = tagged;
    if (this.inv && mine) hud.inventory(this.inv, this.slot, this.alt);
    if (this.msg.mode !== "solo") {
      const rows: MateRow[] = [];
      for (const i of this.infos.values()) {
        if (i.team !== this.myTeam || i.id === this.me) continue;
        const f = last.fighters.find((x) => x.id === i.id);
        rows.push({ id: i.id, name: i.name, health: (f?.health ?? 0) / TRAITS[i.germ].health, state: !f ? "dead" : f.life === "spore" ? "spore" : "alive" });
      }
      hud.team(rows);
    }
    if (mine?.life === "alive" && this.body) {
      this.updatePrompt(last, mine, this.body);
      const a = this.aim();
      hud.aim(a.target);
      const n = this.host.danger;
      const near = n !== null && tick < n.hitTick + 4 && hypot(this.body.x - n.x, this.body.z - n.z) < NEEDLE.radius + 1;
      hud.setDanger(near ? "Needle" : null, "Get out of the circle");
    }
    if (t > this.mapDue) {
      this.mapDue = t + 0.1;
      this.pings = this.pings.filter((p) => p.until > t);
      this.pills = this.pills.filter((p) => p.until > t);
      const n = this.host.danger;
      this.map.draw({
        x: at.x, z: at.z, yaw: controls.yaw, fever, next, heat: this.heat, pings: this.pings, pills: this.pills,
        needle: n ? { x: n.x, z: n.z, r: NEEDLE.radius } : null,
        mates: last.fighters.filter((f) => f.id !== this.me && this.infos.get(f.id)?.team === this.myTeam).map((f) => ({ x: f.x, z: f.z, spore: f.life === "spore" })),
      }, this.mapLarge);
    }
  }

  /** The use button does whatever the server would do first: wake a spore, infect a cell, swap, then feed. */
  private updatePrompt(last: Snapshot, mine: FighterSnap, body: Body): void {
    const { hud } = this.d;
    const spore = last.fighters.find((f) => f.life === "spore" && this.infos.get(f.id)?.team === this.myTeam && hypot(f.x - body.x, f.z - body.z) < REACH);
    if (spore) {
      hud.setPrompt(`Hold to wake ${this.name(spore.id)}`);
      return;
    }
    if (this.arena.hostCells.some((c, i) => !this.infected.has(i) && hypot(c.x - body.x, c.z - body.z) < 1.75 * c.scale + 1.9 && Math.abs(c.y - body.y) < 5)) {
      hud.setPrompt("Hold to infect");
      return;
    }
    let best: Loot | null = null;
    let bestD = REACH;
    for (const l of this.loot.values()) {
      if (!isWeapon(l.kind) || Math.abs(l.y - body.y) > 2.2) continue;
      const d = hypot(l.x - body.x, l.z - body.z);
      if (d < bestD) {
        bestD = d;
        best = l;
      }
    }
    if (best && isWeapon(best.kind) && this.inv?.slots.every((s) => s !== null)) {
      const old = this.inv.slots[this.slot === 2 ? 0 : this.slot];
      hud.setPrompt(`Swap ${old ? lootName(old.id) : "Bare hands"} for ${lootName(best.kind)}`);
      return;
    }
    const still = hypot(body.vx, body.vz) < 2;
    const skin = body.grounded && Math.abs(body.y - this.arena.groundAt(body.x, body.z)) < 0.15 && !this.arena.isFluid(body.x, body.z);
    hud.setPrompt(mine.health < TRAITS[this.germ(mine.id)].health * 0.85 && skin && (still || (mine.flags & FLAG.feeding) !== 0) ? "Hold to feed" : null);
  }
}

