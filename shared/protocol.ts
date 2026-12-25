import type { Body, Input } from "./body.ts";
import type { FeverState } from "./fever.ts";
import type { Flight } from "./flight.ts";
import { WEAPON_IDS, type Carried, type Item, type ItemKind, type WeaponId } from "./items.ts";
import { TAU, clamp } from "./math.ts";
import { DT, IMMUNE_KINDS, type Germ, type ImmuneKind, type Mode } from "./rules.ts";
import type { Where } from "./land.ts";

/** What a room code looks like. Long enough that nobody guesses their way into someone else's room. */
export const CODE_LENGTH = 5;
export const ROOM_CODE = new RegExp(`^[A-Z]{${CODE_LENGTH}}$`);

// ---------- Client to server ----------

/** Goes up whenever a page from before no longer understands the server. */
export const PROTOCOL = 1;
export interface JoinMsg {
  t: "join";
  v: number;
  name: string;
  germ: Germ;
  tint: number;
  /** Quick play when null. */
  code: string | null;
  mode: Mode;
  private: boolean;
  /** Returned by the server on a first join, so a dropped phone gets its germ back. */
  key: string | null;
  /** Thumbs get more aim help. */
  touch: boolean;
}
export type ClientMsg =
  | JoinMsg
  | { t: "team"; team: number }
  | { t: "start" }
  /** The link has been handed out. */
  | { t: "invite" }
  /** Has seen enough of the opening, or of the results. When everyone has, it ends early. */
  | { t: "skip" }
  | { t: "setup"; mode: Mode }
  | { t: "germ"; germ: Germ; tint: number }
  /** While dead: look through the next one's eyes. The server picks, so both sides always mean the same germ. */
  | { t: "watch" }
  | { t: "ping"; x: number; y: number; z: number }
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
  /** A room among friends: whoever is out waits for the next match with them. */
  private: boolean;
  /** Your fighter, or null when you only watch. */
  you: number | null;
  /** How many it has killed already, for whoever comes back. */
  kills: number;
  fighters: FighterInfo[];
  items: Item[];
  /** The bite: when the needle is through the skin and sets out over the land, when it is at the end of its way and empty, and that way. */
  downTick: number;
  emptyTick: number;
  flight: Flight;
  fever: FeverState;
  /** The airdrop that has been told already, for whoever comes in while it is under way. */
  drop: Extract<GameEvent, { e: "drop" }> | null;
  /** Every cell that has burst. */
  burst: number[];
  /** True when you took over a living bot. */
  tookOver: boolean;
}

/** Who or what did it. */
export type DeathCause = "attack" | "trait" | WeaponId | "burst" | ImmuneKind | "fever";
export type GameEvent =
  | { e: "hit"; by: number | null; to: number; dmg: number; w: DeathCause; x: number; y: number; z: number }
  | { e: "kill"; by: number | null; to: number; w: DeathCause; spore: boolean }
  | { e: "gone"; id: number }
  | { e: "revive"; by: number; id: number }
  | { e: "cellhit"; by: number; id: number; dmg: number; x: number; y: number; z: number }
  | { e: "cellkill"; by: number | null; kind: ImmuneKind; x: number; y: number; z: number }
  /** A cell has burst: `by` infected it, or null when a killer T cell put it down. */
  | { e: "burst"; cell: number; by: number | null; /** Cells this germ has infected so far. */ count: number }
  | { e: "trait"; by: number; x: number; y: number; z: number }
  /** A cloud of spores, a lash, an arc. `pts` are x, y, z in a row: from the attacker to what it hit. */
  | { e: "strike"; by: number; kind: "cloud" | "lash" | "arc"; pts: number[] }
  | { e: "boom"; kind: "acid" | "clot"; by: number; x: number; y: number; z: number; r: number }
  | { e: "items"; list: Item[] }
  /** An airdrop: where it will come down, at which tick, and what is in it. */
  | { e: "drop"; x: number; z: number; tick: number; list: { kind: ItemKind; x: number; z: number }[] }
  | { e: "took"; id: number; by: number }
  | { e: "say"; text: string }
  | { e: "ping"; by: number; x: number; y: number; z: number }
  | { e: "swap"; id: number; name: string; germ: Germ; tint: number; bot: boolean };

export interface Standing {
  team: number;
  place: number;
  members: { id: number; name: string; germ: Germ; bot: boolean; kills: number; cells: number; infected: number }[];
}
export type ServerMsg =
  | RoomMsg
  | MatchMsg
  | { t: "ev"; list: GameEvent[] }
  | { t: "results"; standings: Standing[] }
  | { t: "skipping" }
  /** The end of this line, worded for the player. `again`: when the server opens again, in milliseconds since 1970. */
  | { t: "error"; text: string; again?: number }
  /** The page is older than the server and has to be loaded again. */
  | { t: "stale" }
  /** Nobody else has come, or there is no place. The page plays this match by itself: see client/alone.ts. */
  | { t: "alone" }
  /** Something to know. Nothing changes because of it. */
  | { t: "notice"; text: string }
  | { t: "sync"; at: number };

// ---------- Binary: inputs and snapshots ----------

const INPUT_BYTES = 18;

export function encodeInput(i: Input): ArrayBuffer {
  const v = new DataView(new ArrayBuffer(INPUT_BYTES));
  v.setUint32(0, i.seq);
  v.setInt8(4, Math.round(clamp(i.mx, -1, 1) * 127));
  v.setInt8(5, Math.round(clamp(i.mz, -1, 1) * 127));
  v.setUint16(6, Math.round((((i.yaw % TAU) + TAU) % TAU) * (65535 / TAU)));
  v.setInt8(8, Math.round((clamp(i.pitch, -1.5, 1.5) / 1.5) * 127));
  v.setUint16(10, i.buttons);
  v.setUint32(12, i.seenTick);
  v.setUint16(16, i.target);
  return v.buffer;
}
/** Inputs that go into one message. On the free plan of Cloudflare every message counts, and the day has only so many. */
export const INPUTS_AT_ONCE = 2;
export function joinInputs(list: readonly ArrayBuffer[]): ArrayBuffer {
  const all = new Uint8Array(list.length * INPUT_BYTES);
  list.forEach((one, i) => all.set(new Uint8Array(one), i * INPUT_BYTES));
  return all.buffer;
}
/** The inputs of one message, or none when the bytes are not that. */
export function decodeInputs(buf: ArrayBuffer | ArrayBufferView): Input[] {
  const n = buf.byteLength / INPUT_BYTES;
  if (!Number.isInteger(n) || n > INPUTS_AT_ONCE) return [];
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return Array.from({ length: n }, (_, i) => decodeInput(bytes.subarray(i * INPUT_BYTES, (i + 1) * INPUT_BYTES))).filter((i) => i !== null);
}
/** Null when the bytes are not a well-formed input. */
export function decodeInput(buf: ArrayBuffer | ArrayBufferView): Input | null {
  if (buf.byteLength !== INPUT_BYTES) return null;
  const v = buf instanceof ArrayBuffer ? new DataView(buf) : new DataView(buf.buffer, buf.byteOffset, INPUT_BYTES);
  return {
    seq: v.getUint32(0),
    mx: Math.max(-1, v.getInt8(4) / 127),
    mz: Math.max(-1, v.getInt8(5) / 127),
    yaw: v.getUint16(6) * (TAU / 65535),
    pitch: Math.max(-1.5, (v.getInt8(8) / 127) * 1.5),
    buttons: v.getUint16(10),
    seenTick: v.getUint32(12),
    target: v.getUint16(16),
  };
}

export const LIVES = ["riding", "alive", "spore", "dead"] as const;
export type Life = (typeof LIVES)[number];

export const FLAG = {
  dashing: 1, crossing: 2, rooted: 4, slowed: 8,
  /** The trait is running: cloaked, engulfing or lunging, depending on the germ. */
  trait: 16,
  safe: 32, reviving: 64, infecting: 128,
  /** Holding the attack: a prion's ray is on. */
  firing: 256,
  /** On the way down from the needle, in a drop of spit. */
  gliding: 512,
} as const;

export interface FighterSnap {
  id: number;
  life: Life;
  x: number;
  y: number;
  z: number;
  where: Where;
  yaw: number;
  pitch: number;
  health: number;
  maxHealth: number;
  membrane: number;
  level: number;
  weapon: WeaponId | null;
  flags: number;
  /** Goes up by one per attack, so other germs can play it. */
  attacks: number;
  /** Who a ray is on, or 255. */
  aim: number;
}
/** A teammate, wherever they are. */
export interface MateSnap {
  id: number;
  life: Life;
  x: number;
  y: number;
  z: number;
  /** In percent of what this germ can have. */
  health: number;
}
export const SHOT_KINDS = ["virion", "toxin", "sickle", "acid", "phage", "clot"] as const;
export type ShotKind = (typeof SHOT_KINDS)[number];
export interface ShotSnap {
  id: number;
  kind: ShotKind;
  owner: number;
  x: number;
  y: number;
  z: number;
  where: Where;
}
/** An immune cell, or a germ's twin. */
export interface ImmuneSnap {
  id: number;
  kind: ImmuneKind;
  /** The team it fights for. Null is the body. */
  team: number | null;
  x: number;
  y: number;
  z: number;
  where: Where;
  yaw: number;
  /** 0..1 */
  health: number;
  mood: Mood;
  /** The germ it is after, or 255. */
  target: number;
}
/** Calm, looking for something it noticed, hunting, or about to hit. */
export const MOODS = ["calm", "searching", "hunting", "striking"] as const;
export type Mood = (typeof MOODS)[number];

export interface SelfSnap {
  ack: number;
  body: Body;
  speed: number;
  rooted: boolean;
  weapon: Carried | null;
  /** Seconds for which every white cell near by is still after this germ. */
  hunted: number;
  /** Seconds until the trait is ready. */
  traitIn: number;
  /** 0..1: the infection of the cell you are in, or the revival of a teammate. */
  progress: number;
}
/** Cells near the player that are being infected: the cell, who does it, how far 0..1. */
export interface SickSnap {
  cell: number;
  by: number;
  progress: number;
}
export interface Snapshot {
  tick: number;
  /** Teams still in the match and fighters still in play. */
  teams: number;
  alive: number;
  /** The fighter this client looks through. */
  eye: number;
  self: SelfSnap | null;
  fighters: FighterSnap[];
  mates: MateSnap[];
  immune: ImmuneSnap[];
  shots: ShotSnap[];
  sick: SickSnap[];
}

/** Positions of things near the player go out relative to a corner, in 1/128 units: enough for 250 units either way. */
const FINE = 128;
/** Mates can be anywhere on the land. */
const COARSE = 16;
const SELF_BYTES = 4 + 17 * 4 + 2 + 2 + 8;
const FIGHTER_BYTES = 22;
const MATE_BYTES = 9;
const IMMUNE_BYTES = 16;
const SHOT_BYTES = 12;
const SICK_BYTES = 4;
const HEAD_BYTES = 4 + 3 + 6 + 6;

const angle16 = (a: number) => Math.round((((a % TAU) + TAU) % TAU) * (65535 / TAU));

/** `eye` is what the client looks from: only things within 250 units of it may be in the snapshot. */
export function encodeSnapshot(s: Snapshot, eye: { x: number; y: number; z: number }): ArrayBuffer {
  const size = HEAD_BYTES + (s.self ? SELF_BYTES : 0) + s.fighters.length * FIGHTER_BYTES + s.mates.length * MATE_BYTES + s.immune.length * IMMUNE_BYTES + s.shots.length * SHOT_BYTES + s.sick.length * SICK_BYTES;
  const v = new DataView(new ArrayBuffer(size));
  let o = 0;
  const u8 = (n: number) => v.setUint8(o++, n);
  const i16 = (n: number) => {
    v.setInt16(o, clamp(Math.round(n), -32768, 32767));
    o += 2;
  };
  const u16 = (n: number) => {
    v.setUint16(o, n);
    o += 2;
  };
  const f32 = (n: number) => {
    v.setFloat32(o, n);
    o += 4;
  };
  const ox = Math.round(eye.x);
  const oy = Math.round(eye.y);
  const oz = Math.round(eye.z);
  const near = (p: { x: number; y: number; z: number }) => {
    i16((p.x - ox) * FINE);
    i16((p.y - oy) * FINE);
    i16((p.z - oz) * FINE);
  };
  v.setUint32(0, s.tick);
  o = 4;
  u8(s.teams);
  u8(s.alive);
  u8(s.eye);
  u8(s.self ? 1 : 0);
  u8(s.fighters.length);
  u8(s.mates.length);
  u8(s.immune.length);
  u8(s.shots.length);
  u8(s.sick.length);
  i16(ox);
  i16(oy);
  i16(oz);
  if (s.self) {
    const { body: b } = s.self;
    v.setUint32(o, s.self.ack);
    o += 4;
    for (const n of [b.x, b.y, b.z, b.vx, b.vy, b.vz, b.kx, b.ky, b.kz, b.crossT, b.tx, b.ty, b.tz, b.dashT, b.dashX, b.dashY, b.dashZ]) f32(n);
    i16(b.where);
    i16(b.to);
    u8((b.dashHeld ? 1 : 0) | (s.self.rooted ? 2 : 0) | (s.self.weapon ? 4 + (WEAPON_IDS.indexOf(s.self.weapon.id) << 3) : 0));
    u8(s.self.weapon?.charges ?? 0);
    u8(Math.round(s.self.speed * 100));
    // In whole ticks, or the page would now and then wait one tick longer than the server before it dashes again.
    u8(Math.round(b.dashCd / DT));
    u8(Math.ceil(s.self.hunted * 10));
    u8((b.jumpHeld ? 1 : 0) | (b.ground ? 2 : 0) | (b.glide ? 4 : 0));
    u8(Math.min(255, Math.ceil(s.self.traitIn * 10)));
    u8(Math.round(clamp(s.self.progress, 0, 1) * 255));
  }
  for (const f of s.fighters) {
    u8(f.id);
    u8(LIVES.indexOf(f.life) | (f.level << 2));
    near(f);
    i16(f.where);
    u16(angle16(f.yaw));
    v.setInt8(o++, Math.round((clamp(f.pitch, -1.5, 1.5) / 1.5) * 127));
    u8(Math.ceil(clamp(f.health, 0, 255)));
    u8(Math.min(255, f.maxHealth));
    u8(Math.ceil(f.membrane));
    u8(f.weapon ? WEAPON_IDS.indexOf(f.weapon) + 1 : 0);
    u16(f.flags);
    u8(f.attacks & 255);
    u8(f.aim);
  }
  for (const m of s.mates) {
    u8(m.id);
    u8(LIVES.indexOf(m.life));
    i16(m.x * COARSE);
    i16(m.y * COARSE);
    i16(m.z * COARSE);
    u8(Math.ceil(clamp(m.health, 0, 255)));
  }
  for (const c of s.immune) {
    u16(c.id);
    u8(IMMUNE_KINDS.indexOf(c.kind) | (MOODS.indexOf(c.mood) << 4));
    u8(c.team ?? 255);
    near(c);
    i16(c.where);
    u16(angle16(c.yaw));
    u8(Math.ceil(clamp(c.health, 0, 1) * 255));
    u8(c.target);
  }
  for (const p of s.shots) {
    u16(p.id);
    u8(SHOT_KINDS.indexOf(p.kind));
    u8(p.owner);
    near(p);
    i16(p.where);
  }
  for (const c of s.sick) {
    u16(c.cell);
    u8(c.by);
    u8(Math.round(clamp(c.progress, 0, 1) * 255));
  }
  return v.buffer;
}

export function decodeSnapshot(buf: ArrayBuffer): Snapshot {
  const v = new DataView(buf);
  let o = 4;
  const u8 = () => v.getUint8(o++);
  const i16 = () => {
    o += 2;
    return v.getInt16(o - 2);
  };
  const u16 = () => {
    o += 2;
    return v.getUint16(o - 2);
  };
  const f32 = () => {
    o += 4;
    return v.getFloat32(o - 4);
  };
  const tick = v.getUint32(0);
  const teams = u8();
  const alive = u8();
  const eye = u8();
  const hasSelf = u8() === 1;
  const [nFighters, nMates, nImmune, nShots, nSick] = [u8(), u8(), u8(), u8(), u8()];
  const ox = i16();
  const oy = i16();
  const oz = i16();
  const near = () => ({ x: ox + i16() / FINE, y: oy + i16() / FINE, z: oz + i16() / FINE });
  const angle = () => u16() * (TAU / 65535);
  let self: SelfSnap | null = null;
  if (hasSelf) {
    const ack = v.getUint32(o);
    o += 4;
    const [x, y, z, vx, vy, vz, kx, ky, kz, crossT, tx, ty, tz, dashT, dashX, dashY, dashZ] = Array.from({ length: 17 }, f32);
    const where = i16();
    const to = i16();
    const bits = u8();
    const charges = u8();
    const speed = u8() / 100;
    const dashCd = u8() * DT;
    const hunted = u8() / 10;
    const feet = u8();
    const traitIn = u8() / 10;
    const progress = u8() / 255;
    self = {
      ack, speed, hunted, traitIn, progress, rooted: (bits & 2) !== 0,
      weapon: bits & 4 ? { id: WEAPON_IDS[(bits >> 3) & 7], charges } : null,
      body: { x, y, z, vx, vy, vz, kx, ky, kz, crossT, tx, ty, tz, dashT, dashX, dashY, dashZ, dashCd, where, to, dashHeld: (bits & 1) !== 0, jumpHeld: (feet & 1) !== 0, ground: (feet & 2) !== 0, glide: (feet & 4) !== 0 },
    };
  }
  const fighters: FighterSnap[] = [];
  for (let i = 0; i < nFighters; i++) {
    const id = u8();
    const l = u8();
    const p = near();
    const where = i16();
    const yaw = angle();
    const pitch = (v.getInt8(o++) / 127) * 1.5;
    const health = u8();
    const maxHealth = u8();
    const membrane = u8();
    const w = u8();
    const flags = u16();
    fighters.push({ id, life: LIVES[l & 3], level: l >> 2, ...p, where, yaw, pitch, health, maxHealth, membrane, weapon: w ? WEAPON_IDS[w - 1] : null, flags, attacks: u8(), aim: u8() });
  }
  const mates: MateSnap[] = [];
  for (let i = 0; i < nMates; i++) mates.push({ id: u8(), life: LIVES[u8()], x: i16() / COARSE, y: i16() / COARSE, z: i16() / COARSE, health: u8() });
  const immune: ImmuneSnap[] = [];
  for (let i = 0; i < nImmune; i++) {
    const id = u16();
    const k = u8();
    const team = u8();
    immune.push({ id, kind: IMMUNE_KINDS[k & 15], mood: MOODS[k >> 4], team: team === 255 ? null : team, ...near(), where: i16(), yaw: angle(), health: u8() / 255, target: u8() });
  }
  const shots: ShotSnap[] = [];
  for (let i = 0; i < nShots; i++) shots.push({ id: u16(), kind: SHOT_KINDS[u8()], owner: u8(), ...near(), where: i16() });
  const sick: SickSnap[] = [];
  for (let i = 0; i < nSick; i++) sick.push({ cell: u16(), by: u8(), progress: u8() / 255 });
  return { tick, teams, alive, eye, self, fighters, mates, immune, shots, sick };
}
