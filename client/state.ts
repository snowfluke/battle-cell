import type { ItemKind, WeaponId } from "../shared/items.ts";
import type { V3 } from "../shared/math.ts";
import type { Life, Mood, ShotKind } from "../shared/protocol.ts";
import type { Germ, ImmuneKind } from "../shared/rules.ts";
import type { Circle } from "../shared/fever.ts";
import type { PlaceId, Where } from "../shared/land.ts";

/** What the game loop hands to everything that draws, once per frame. Positions are already smoothed. */

/** Whose side something is on, seen from this player. */
export type Side = "me" | "mate" | "foe";
/** What hurts the player: another germ, the immune system, or the fever. Each has one colour, everywhere: magenta, icy white, orange. */
export type Cause = "foe" | "body" | "fever";
/** Whose doing something is: a germ's side, or the immune system's. */
export type Doer = Side | "body";

export interface GermState extends V3 {
  id: number;
  germ: Germ;
  /** 0..5: which of the germ's colour variants. */
  tint: number;
  name: string;
  side: Side;
  life: Life;
  where: Where;
  yaw: number;
  pitch: number;
  /** Units per second through the fluid around it. */
  speed: number;
  health: number;
  maxHealth: number;
  membrane: number;
  level: number;
  weapon: WeaponId | null;
  /** FLAG bits from shared/protocol.ts. */
  flags: number;
  /** Goes up by one per attack. */
  attacks: number;
  /** Where a prion's ray ends while it fires, else null. */
  ray: V3 | null;
  /** 0..1: how much of it is behind something. Then its shape shows through. `hidden`: nothing else of it does. */
  veil?: number;
  hidden?: boolean;
  /** Whose threads hold it, while it is rooted. */
  held?: Doer;
  /** On the stage only: how large it is drawn, and how strong its rim is. */
  size?: number;
  rim?: number;
}
export interface ImmuneState extends V3 {
  id: number;
  kind: ImmuneKind;
  /** "body" for the body's own cells; a side for a twin and for a cell that a prion has turned. */
  side: Doer;
  where: Where;
  yaw: number;
  /** Units per second. */
  speed: number;
  /** 0..1 */
  health: number;
  mood: Mood;
  /** It is after this player. */
  onMe: boolean;
}
export interface ItemState extends V3 {
  id: number;
  kind: ItemKind;
  where: Where;
  /** False when the player would get nothing out of it, and touching it does not take it. */
  useful: boolean;
}
export interface ShotState extends V3 {
  id: number;
  kind: ShotKind;
  side: Side;
  /** Direction of flight, length 1. */
  dir: V3;
  where: Where;
}

/** Short-lived effects at a point. */
export type Burst =
  | { kind: "crit" | "heal" | "take" | "death" | "revive" | "cross"; at: V3; side: Side }
  | { kind: "hit" | "squish"; at: V3; side: Doer }
  | { kind: "lysis"; at: V3; size: number; side: Doer }
  | { kind: "acid" | "clot" | "sprout" | "engulf"; at: V3; radius: number; side: Side }
  | { kind: "cloud"; at: V3; dir: V3; range: number; arc: number; side: Side }
  | { kind: "lash" | "arc"; pts: V3[]; side: Side };

// ---------- HUD ----------

/** Where the player is: still in the needle, on the way down, on the land or in a cell. `at` is the place with a name, or null between them. */
export type Place = { in: "needle" | "air" | "land" | "cell"; at: PlaceId | null };

/** A sign in the world, already projected. x and y are CSS pixels; `edge` means it is out of view and x, y sit at the screen's border. */
export type Marker = { x: number; y: number; dist: number; edge: boolean } & (
  /**
   * The enemies the player has to do with: whoever is marked and whoever has just hurt them. All others have their glow and nothing else. `mark`: under
   * the crosshair, or the germ is at them. `r`: how large they are on the screen.
   */
  | { kind: "foe"; id: number; name: string; health: number; level: number; mark: "none" | "aimed" | "locked"; reached: boolean; r: number }
  /** `level` is null while they are where one cannot see them. */
  | { kind: "mate"; id: number; name: string; health: number; level: number | null }
  /** A white cell that is after this player. `name`: it has just hurt them, or is the first of its kind to come by; `line`: what to know about it. */
  | { kind: "white"; id: number; mood: ImmuneState["mood"]; name: string | null; line: string | null }
  /** The nearest enemy, while none is on the screen. */
  | { kind: "scent" }
  /** The cell that the action button means. `hide`: to get away from something, so it says where that is and how far. */
  | { kind: "cell"; hide: boolean }
  /** The nearest thing worth taking. */
  | { kind: "item"; name: string }
  /** The way back into the circle, or into the next one. */
  | { kind: "safe" }
  /** The name of a place, while one comes down from the needle. `near`: the germ is right above it. `aimed`: a click now means that one. */
  | { kind: "place"; name: string; near: boolean; aimed: boolean }
  /** What the player has marked on the map for themselves, with the name of the place, if it is one. */
  | { kind: "pin"; name: string | null }
  /** The player's own germ, named for the first moments, and the twin that has just come out of it. */
  | { kind: "you"; name: string }
  | { kind: "spore"; name: string }
  | { kind: "ping"; name: string }
);

/** What the maps show, small and large. Everything in units of the land: x to the right, z down. */
export interface MapState {
  /** The player, or whoever they watch, and which way they look: yaw as everywhere, 0 is up on the map and it grows to the left. */
  me: { x: number; z: number; yaw: number } | null;
  /** The circle as it is now, or null while it holds the whole body, and the one it shrinks into next. */
  circle: Circle | null;
  next: Circle | null;
  /** For somebody outside of the next circle: the corners of the way into it. Null for whoever is in it, and as long as it is not known. */
  way: readonly { x: number; z: number }[] | null;
  /** Seconds until the circle begins to close in, or until it has. Null when there is nothing more to come. */
  timer: { closing: boolean; seconds: number } | null;
  mates: { name: string; x: number; z: number; /** A spore that can be woken. */ down: boolean }[];
  /** Spots the team has marked. */
  pings: { x: number; z: number }[];
  /** Enemies near by who have just attacked, and how long ago: 0 now, 1 long enough to be forgotten. */
  noises: { x: number; z: number; age: number }[];
  /** The way of the needle, and how far it has come, 0..1. Only while the player rides in it or has just jumped. */
  flight: { from: { x: number; z: number }; to: { x: number; z: number }; at: number } | null;
  /** What the player has marked for themselves. */
  pin: { x: number; z: number } | null;
  /** Where the airdrop comes down, or has just come down. */
  drop: { x: number; z: number } | null;
}

export interface HudState {
  /** Null while watching. */
  self: {
    germ: Germ;
    /** Somebody holds it, and it cannot run. */
    held: boolean;
    /** What its trait is doing to it: that it soaks up damage, that nobody sees it. */
    doing: string | null;
    /** The name of what it has just picked up. */
    got: string | null;
    health: number;
    maxHealth: number;
    membrane: number;
    /** Level with a fraction: 2.5 is half way from 2 to 3. */
    strain: number;
    /** Seconds left, 0 when ready. */
    traitIn: number;
    dashIn: number;
    weapon: { id: WeaponId; charges: number } | null;
    /** 0..1 while infecting or waking somebody, else 0. */
    progress: number;
  } | null;
  place: Place;
  /** What the crosshair is on: nobody, somebody out of reach, somebody who will be hit. Null: no crosshair. */
  aim: "none" | "far" | "near" | null;
  /** The germ is on its way to somebody, and not there yet. */
  chasing: boolean;
  /** The attack button calls: there is somebody in reach, and nothing more urgent to do. */
  strike: boolean;
  /** How many the player has killed. */
  kills: number;
  alive: number;
  /** What lasts for a while, and how much longer. Only the most urgent of them. */
  banner: { kind: "closing" | "burning" | "hunted"; text: string; line: string | null; seconds: number | null } | null;
  map: MapState;
  markers: Marker[];
  /** The player's own germ on the screen. */
  body: { x: number; y: number; r: number } | null;
  /** The action button: what it does right now. Null while there is nothing to do. */
  act: {
    /** One or two words. */
    word: string;
    icon: "enter" | "leave" | "wake" | "dash";
    /** `quiet`: possible, but not what most people want now. */
    tone: "main" | "quiet" | "urgent";
    /** The germ is at it. */
    busy: boolean;
  } | null;
  /** Set while not playing. `over`: for good, a spore may still be woken. `again`: another match can be had at once. */
  out: { title: string; text: string; over: boolean; again: boolean } | null;
}
