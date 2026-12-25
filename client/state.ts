import type { ItemKind, WeaponId } from "../shared/items.ts";
import type { V3 } from "../shared/math.ts";
import type { Life, Mood, ShotKind } from "../shared/protocol.ts";
import type { Germ, ImmuneKind, Wanted } from "../shared/rules.ts";
import type { OrganId, Where } from "../shared/world.ts";

/** What the game loop hands to everything that draws, once per frame. Positions are already smoothed. */

/** Whose side something is on, seen from this player. */
export type Side = "me" | "mate" | "foe";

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
  /** On the stage only: how large it is drawn, and how strong its rim is. */
  size?: number;
  rim?: number;
}
export interface ImmuneState extends V3 {
  id: number;
  kind: ImmuneKind;
  /** "foe" for the body and enemy twins. */
  side: Side;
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
  | { kind: "hit" | "crit" | "heal" | "take" | "death" | "revive" | "cross" | "squish"; at: V3; side: Side }
  /** `side`: whose doing it was, if any germ's. */
  | { kind: "lysis"; at: V3; size: number; side: Side | null }
  /** Rings that close in on the spot in a wall to go through. `urgent`: because the organ burns. */
  | { kind: "door"; at: V3; urgent: boolean }
  | { kind: "acid" | "clot" | "sprout" | "engulf"; at: V3; radius: number }
  | { kind: "cloud"; at: V3; dir: V3; range: number; arc: number; side: Side }
  | { kind: "lash" | "arc"; pts: V3[]; side: Side };

// ---------- HUD ----------

export type Place =
  | { in: "needle" }
  | { in: "trunk" }
  | { in: "blood"; organ: OrganId }
  | { in: "tissue"; organ: OrganId }
  | { in: "cell"; organ: OrganId };

/** A sign in the world, already projected. x and y are CSS pixels; `edge` means it is out of view and x, y sit at the screen's border. */
export type Marker = { x: number; y: number; dist: number; edge: boolean } & (
  /** Only the one the player fights. All others have their rim and nothing else. */
  | { kind: "foe"; id: number; name: string; health: number; level: number }
  /** `level` is null while they are where one cannot see them. */
  | { kind: "mate"; id: number; name: string; health: number; level: number | null }
  /** A white cell that looks for this player or comes for them, or the first of its kind that comes by. `word`: what it is, and when to fear it. */
  | { kind: "white"; id: number; mood: ImmuneState["mood"]; word: readonly [string, string] | null }
  /** The nearest enemy, while none has been in sight for a while. */
  | { kind: "scent" }
  /** Where the germ gets off next. */
  | { kind: "exit"; organ: OrganId; closing: boolean }
  /** The player's own germ, named for the first moments. */
  | { kind: "you" }
  | { kind: "spore"; name: string }
  | { kind: "ping"; name: string }
);

export type OrganStatus = "open" | "closing" | "closed" | "last";
export interface HudState {
  /** Null while watching. */
  self: {
    germ: Germ;
    health: number;
    maxHealth: number;
    membrane: number;
    /** Level with a fraction: 2.5 is half way from 2 to 3. */
    strain: number;
    wanted: Wanted;
    /** Seconds left, 0 when ready. */
    traitIn: number;
    dashIn: number;
    weapon: { id: WeaponId; charges: number } | null;
    /** 0..1 while infecting or waking somebody, else 0. */
    progress: number;
  } | null;
  place: Place;
  /** An attack would reach somebody. */
  locked: boolean;
  alive: number;
  /** The next thing the fever does, for the map. */
  next: { seconds: number; organs: readonly OrganId[] } | null;
  /** Seconds in which the player has to be out of here, or in the last circle. */
  hurry: { organ: OrganId; seconds: number } | null;
  /** Standing in a closed organ or outside what is still safe in the last one, or in medicine. */
  burning: "fever" | "medicine" | null;
  organs: Record<OrganId, OrganStatus>;
  /** Everyone's place on the body map: 0..1 along the loop, or in an organ. `goal` is where the germ is on its way to. */
  map: { me: MapSpot | null; goal: OrganId | null; mates: { name: string; spot: MapSpot }[]; /** Spots the team has marked. */ pings: MapSpot[]; medicine: number[] };
  markers: Marker[];
  /** The player's own germ on the screen. */
  body: { x: number; y: number; r: number } | null;
  /** The action button: what it does right now. Null while there is nothing to do. */
  act: {
    /** One or two words. */
    word: string;
    icon: "enter" | "leave" | "out" | "blood" | "ride" | "wake" | "stop";
    /** `quiet`: possible, but not what most people want now. */
    tone: "main" | "quiet" | "urgent";
    /** The germ is at it. */
    busy: boolean;
  } | null;
  /** Set while not playing. `over`: for good, a spore may still be woken. `again`: another match can be had at once. */
  out: { title: string; text: string; over: boolean; again: boolean } | null;
}
/** `loop` is 0..1 along the large vessels, starting at the heart. `u` and `v` (-1..1) are the place inside the organ. */
export type MapSpot = { organ: OrganId; u: number; v: number } | { organ: null; loop: number };
