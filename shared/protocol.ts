import type { Body, Input } from "./body.ts";
import { TAU, clamp } from "./math.ts";
import { WEAPON_IDS, type Inventory, type Loot, type ThrowableId, type WeaponId } from "./items.ts";
import { CELL_KINDS, type CellKind, type Germ, type Mode } from "./rules.ts";

// ---------- Client to server ----------

export interface JoinMsg {
  t: "join";
  name: string;
  germ: Germ;
  tint: number;
  /** Quick play when null. */
  code: string | null;
  mode: Mode;
  private: boolean;
  /** Returned by the server on a first join, so a dropped phone gets its germ back. */
  key: string | null;
}
export type ClientMsg =
  | JoinMsg
  | { t: "team"; team: number }
  | { t: "start" }
  | { t: "setup"; mode: Mode }
  | { t: "ping"; x: number; z: number }
  | { t: "sync"; at: number };

// ---------- Server to client ----------

export interface RoomPlayer {
  id: number;
  name: string;
  germ: Germ;
  tint: number;
  team: number;
}
export interface RoomMsg {
  t: "room";
  code: string;
  key: string;
  you: number;
  host: number;
  private: boolean;
  mode: Mode;
  phase: "lobby" | "match" | "results";
  /** Seconds until the phase ends by itself, or null when it waits for someone. */
  endsIn: number | null;
  players: RoomPlayer[];
}
export interface FighterInfo {
  id: number;
  name: string;
  germ: Germ;
  tint: number;
  team: number;
  bot: boolean;
}
export interface MatchMsg {
  t: "match";
  mode: Mode;
  /** Your fighter, or null when you only watch. */
  you: number | null;
  fighters: FighterInfo[];
  loot: Loot[];
  rideTurn: number;
  fever: FeverState;
  needle: NeedleEvent | null;
  /** Index of every body cell that is already infected. */
  infected: number[];
  inv: Inventory | null;
  /** True when you took over a living bot. */
  tookOver: boolean;
}
export interface FeverState {
  phase: number;
  /** The circle holds until startTick, then moves to the next one until endTick. */
  startTick: number;
  endTick: number;
  x0: number;
  z0: number;
  r0: number;
  x1: number;
  z1: number;
  r1: number;
}
/** The doctor treats the worst spot. */
export interface NeedleEvent {
  e: "needle";
  hitTick: number;
  x: number;
  z: number;
}
/** Who or what did it. Germs' weapons and traits come first, then the body. */
export type DeathCause = WeaponId | ThrowableId | "trait" | CellKind | "fever" | "needle" | "acidpool";
export type GameEvent =
  | { e: "hit"; by: number; to: number; dmg: number; w: DeathCause; x: number; y: number; z: number }
  | { e: "kill"; by: number | null; to: number; w: DeathCause; spore: boolean }
  | { e: "gone"; id: number }
  | { e: "revive"; by: number; id: number }
  | { e: "cellhit"; by: number; id: number; dmg: number; x: number; y: number; z: number }
  | { e: "cellkill"; by: number | null; kind: CellKind; x: number; y: number; z: number }
  | { e: "infect"; by: number; cell: number }
  | { e: "trait"; by: number; x: number; y: number; z: number }
  | { e: "boom"; kind: "acid" | ThrowableId; x: number; y: number; z: number; r: number }
  | { e: "zap"; pts: number[] }
  | { e: "loot"; items: Loot[] }
  | { e: "took"; id: number; by: number }
  | { e: "pill"; x: number; y: number; z: number; landTick: number }
  | { e: "fever"; fever: FeverState }
  | { e: "heat"; cells: number[] }
  | { e: "say"; text: string }
  | { e: "ping"; by: number; x: number; z: number }
  | { e: "swap"; id: number; name: string; bot: boolean }
  | { e: "inv"; inv: Inventory }
  | NeedleEvent;

export interface Standing {
  team: number;
  place: number;
  members: { id: number; name: string; bot: boolean; kills: number; cells: number; infected: number }[];
}
export type ServerMsg =
  | RoomMsg
  | MatchMsg
  | { t: "ev"; list: GameEvent[] }
  | { t: "results"; standings: Standing[] }
  | { t: "skipping" }
  | { t: "error"; text: string }
  | { t: "sync"; at: number };

// ---------- Binary: inputs and snapshots ----------

const INPUT_BYTES = 15;

export function encodeInput(i: Input): ArrayBuffer {
  const v = new DataView(new ArrayBuffer(INPUT_BYTES));
  v.setUint32(0, i.seq);
  v.setInt8(4, Math.round(clamp(i.mx, -1, 1) * 127));
  v.setInt8(5, Math.round(clamp(i.mz, -1, 1) * 127));
  v.setUint16(6, Math.round((((i.yaw % TAU) + TAU) % TAU) * (65535 / TAU)));
  v.setInt8(8, Math.round((clamp(i.pitch, -1.5, 1.5) / 1.5) * 127));
  v.setUint8(9, i.buttons);
  v.setUint8(10, i.slot | (i.alt ? 4 : 0));
  v.setUint32(11, i.seenTick);
  return v.buffer;
}

/** Null when the bytes are not a well-formed input. */
export function decodeInput(buf: ArrayBuffer | ArrayBufferView): Input | null {
  if (buf.byteLength !== INPUT_BYTES) return null;
  const v = buf instanceof ArrayBuffer ? new DataView(buf) : new DataView(buf.buffer, buf.byteOffset, INPUT_BYTES);
  const slot = v.getUint8(10) & 3;
  if (slot === 3) return null;
  return {
    seq: v.getUint32(0),
    mx: Math.max(-1, v.getInt8(4) / 127),
    mz: Math.max(-1, v.getInt8(5) / 127),
    yaw: v.getUint16(6) * (TAU / 65535),
    pitch: (v.getInt8(8) / 127) * 1.5,
    buttons: v.getUint8(9),
    slot: slot as 0 | 1 | 2,
    alt: (v.getUint8(10) & 4) !== 0,
    seenTick: v.getUint32(11),
  };
}

export const LIVES = ["riding", "falling", "alive", "spore", "dead"] as const;
export type Life = (typeof LIVES)[number];

export const FLAG = {
  grounded: 1, climbing: 2, feeding: 4, healing: 8, rooted: 16, slowed: 32, charged: 64, reviving: 128, dashing: 256, fluid: 512,
  /** The trait is running: cloaked, engulfing or lunging, depending on the germ. */
  trait: 1024,
  /** Marked by antibodies: every immune cell knows where it is. */
  tagged: 2048,
  infecting: 4096,
} as const;

export interface FighterSnap {
  id: number;
  life: Life;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  health: number;
  membrane: number;
  weapon: WeaponId;
  tier: number;
  flags: number;
  /** Goes up by one per attack, so remote germs can play the swing. */
  attacks: number;
}
export const SHOT_KINDS = ["platelets", "antibody", "acid", "phages", "histamine", "clot", "tag"] as const;
export type ShotKind = (typeof SHOT_KINDS)[number];
export interface ShotSnap {
  id: number;
  kind: ShotKind;
  owner: number;
  x: number;
  y: number;
  z: number;
}
/** An immune cell, or a germ's twin. */
export interface CellSnap {
  id: number;
  kind: CellKind;
  /** The team it fights for. Null is the body. */
  team: number | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** 0..1 */
  health: number;
  /** Has a target. */
  hunting: boolean;
}
export interface SelfSnap {
  ack: number;
  body: Body;
  speed: number;
  rooted: boolean;
  /** 0..1 progress of whatever is being held: healing, infecting or reviving. */
  progress: number;
  /** 0..1 charge of a nerve hammer. */
  charge: number;
  /** 0..100, how strongly the immune system notices this germ. */
  alert: number;
  /** Seconds until the trait is ready. */
  traitIn: number;
}
export interface Snapshot {
  tick: number;
  self: SelfSnap | null;
  fighters: FighterSnap[];
  cells: CellSnap[];
  shots: ShotSnap[];
}

const SELF_BYTES = 4 + 4 * 14 + 6;
const FIGHTER_BYTES = 17;
const SHOT_BYTES = 10;
const CELL_BYTES = 12;
/** Steps per unit in 16 bits: enough for +-182 units, a little more than the body. */
const POS = 180;

export function encodeSnapshot(s: Snapshot): ArrayBuffer {
  const v = new DataView(
    new ArrayBuffer(8 + (s.self ? SELF_BYTES : 0) + s.fighters.length * FIGHTER_BYTES + s.cells.length * CELL_BYTES + s.shots.length * SHOT_BYTES),
  );
  let o = 0;
  const f32 = (n: number) => {
    v.setFloat32(o, n);
    o += 4;
  };
  const u8 = (n: number) => v.setUint8(o++, n);
  const pos = (n: number) => {
    v.setInt16(o, clamp(Math.round(n * POS), -32768, 32767));
    o += 2;
  };
  v.setUint32(0, s.tick);
  o = 4;
  u8(s.self ? 1 : 0);
  u8(s.fighters.length);
  u8(s.cells.length);
  u8(s.shots.length);
  if (s.self) {
    const { body: b } = s.self;
    v.setUint32(o, s.self.ack);
    o += 4;
    for (const n of [b.x, b.y, b.z, b.vx, b.vy, b.vz, b.kx, b.kz, b.dashT, b.dashCd, b.dashX, b.dashZ, b.pushT, b.stamina]) f32(n);
    u8((b.grounded ? 1 : 0) | (b.climbing ? 2 : 0) | (b.jumpHeld ? 4 : 0) | (b.dashHeld ? 8 : 0) | (s.self.rooted ? 16 : 0));
    u8(Math.round(s.self.speed * 100));
    u8(Math.round(clamp(s.self.progress, 0, 1) * 255));
    u8(Math.round(clamp(s.self.charge, 0, 1) * 255));
    u8(Math.round(clamp(s.self.alert, 0, 100)));
    u8(Math.min(255, Math.ceil(s.self.traitIn * 10)));
  }
  for (const f of s.fighters) {
    u8(f.id);
    u8(LIVES.indexOf(f.life));
    pos(f.x);
    pos(f.y);
    pos(f.z);
    v.setUint16(o, Math.round((((f.yaw % TAU) + TAU) % TAU) * (65535 / TAU)));
    o += 2;
    v.setInt8(o++, Math.round((f.pitch / 1.5) * 127));
    u8(Math.ceil(clamp(f.health, 0, 255)));
    u8(Math.ceil(f.membrane));
    u8(WEAPON_IDS.indexOf(f.weapon) | (f.tier << 4));
    v.setUint16(o, f.flags);
    o += 2;
    u8(f.attacks & 255);
  }
  for (const c of s.cells) {
    v.setUint16(o, c.id);
    o += 2;
    u8(CELL_KINDS.indexOf(c.kind) | (c.hunting ? 8 : 0));
    u8(c.team ?? 255);
    pos(c.x);
    pos(c.y);
    pos(c.z);
    u8(Math.round((((c.yaw % TAU) + TAU) % TAU) * (255 / TAU)));
    u8(Math.ceil(clamp(c.health, 0, 1) * 255));
  }
  for (const p of s.shots) {
    v.setUint16(o, p.id);
    o += 2;
    u8(SHOT_KINDS.indexOf(p.kind));
    u8(p.owner);
    pos(p.x);
    pos(p.y);
    pos(p.z);
  }
  return v.buffer;
}

export function decodeSnapshot(buf: ArrayBuffer): Snapshot {
  const v = new DataView(buf);
  let o = 0;
  const f32 = () => {
    o += 4;
    return v.getFloat32(o - 4);
  };
  const u8 = () => v.getUint8(o++);
  const u16 = () => {
    o += 2;
    return v.getUint16(o - 2);
  };
  const pos = () => {
    o += 2;
    return v.getInt16(o - 2) / POS;
  };
  const tick = v.getUint32(0);
  o = 4;
  const hasSelf = u8() === 1;
  const nFighters = u8();
  const nCells = u8();
  const nShots = u8();
  let self: SelfSnap | null = null;
  if (hasSelf) {
    const ack = v.getUint32(o);
    o += 4;
    const [x, y, z, vx, vy, vz, kx, kz, dashT, dashCd, dashX, dashZ, pushT, stamina] = Array.from({ length: 14 }, f32);
    const bits = u8();
    const speed = u8() / 100;
    const progress = u8() / 255;
    const charge = u8() / 255;
    const alert = u8();
    const traitIn = u8() / 10;
    self = {
      ack, speed, progress, charge, alert, traitIn, rooted: (bits & 16) !== 0,
      body: {
        x, y, z, vx, vy, vz, kx, kz, dashT, dashCd, dashX, dashZ, pushT, stamina,
        grounded: (bits & 1) !== 0, climbing: (bits & 2) !== 0, jumpHeld: (bits & 4) !== 0, dashHeld: (bits & 8) !== 0,
      },
    };
  }
  const fighters: FighterSnap[] = [];
  for (let i = 0; i < nFighters; i++) {
    const id = u8();
    const life = LIVES[u8()];
    const x = pos();
    const y = pos();
    const z = pos();
    const yaw = u16() * (TAU / 65535);
    const pitch = (v.getInt8(o++) / 127) * 1.5;
    const health = u8();
    const membrane = u8();
    const w = u8();
    const flags = u16();
    fighters.push({ id, life, x, y, z, yaw, pitch, health, membrane, weapon: WEAPON_IDS[w & 15], tier: w >> 4, flags, attacks: u8() });
  }
  const cells: CellSnap[] = [];
  for (let i = 0; i < nCells; i++) {
    const id = u16();
    const k = u8();
    const team = u8();
    cells.push({
      id, kind: CELL_KINDS[k & 7], hunting: (k & 8) !== 0, team: team === 255 ? null : team, x: pos(), y: pos(), z: pos(), yaw: u8() * (TAU / 255), health: u8() / 255,
    });
  }
  const shots: ShotSnap[] = [];
  for (let i = 0; i < nShots; i++) shots.push({ id: u16(), kind: SHOT_KINDS[u8()], owner: u8(), x: pos(), y: pos(), z: pos() });
  return { tick, self, fighters, cells, shots };
}

/** The circle at a given tick. Server damage and client drawing both use this. */
export function feverAt(z: FeverState, tick: number): { x: number; z: number; r: number } {
  const t = clamp((tick - z.startTick) / Math.max(1, z.endTick - z.startTick), 0, 1);
  return { x: z.x0 + (z.x1 - z.x0) * t, z: z.z0 + (z.z1 - z.z0) * t, r: z.r0 + (z.r1 - z.r0) * t };
}
