import type { ItemKind, WeaponId } from "../shared/items.ts";
import type { V3 } from "../shared/math.ts";
import type { Life, Mood, ShotKind } from "../shared/protocol.ts";
import type { Germ, ImmuneKind, Mode } from "../shared/rules.ts";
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
  | { kind: "lysis"; at: V3; size: number }
  /** Rings that close in on the spot in a wall to go through. `urgent`: because the organ burns. */
  | { kind: "door"; at: V3; urgent: boolean }
  | { kind: "acid" | "clot" | "sprout" | "engulf"; at: V3; radius: number }
  | { kind: "cloud"; at: V3; dir: V3; range: number; arc: number; side: Side }
  | { kind: "lash" | "arc"; pts: V3[]; side: Side };

// ---------- HUD ----------

export type Place =
  /** `seconds` until it has reached the vein and lets everyone out. */
  | { in: "needle"; seconds: number }
  | { in: "trunk"; name: string }
  | { in: "blood"; organ: OrganId }
  | { in: "tissue"; organ: OrganId }
  | { in: "cell"; organ: OrganId; type: string };

/** A sign in the world, already projected. x and y are CSS pixels; `edge` means it is out of view and x, y sit at the screen's border. */
export type Marker = { x: number; y: number; dist: number; edge: boolean } & (
  /** `walled`: it is there, but something is in between, so no attack reaches it. */
  | { kind: "foe"; name: string; health: number; level: number; locked: boolean; walled: boolean }
  | { kind: "mate"; name: string; health: number; life: Life; far: boolean }
  | { kind: "immune"; name: string; mood: Mood; onMe: boolean; health: number; friendly: boolean }
  | { kind: "item"; item: ItemKind }
  /** What the action button means: a cell to go into, or a place in a wall. `key` on the sign when there is a keyboard. */
  | { kind: "act"; what: "cell" | "door"; label: string; key: string | null }
  /** The player's own germ, named for the first moments. */
  | { kind: "you" }
  /** Somebody infects or has begun to infect it. `held`: with an enemy in it right now. */
  | { kind: "sick"; progress: number; side: Side; held: boolean }
  /** Where the germ gets off next. */
  | { kind: "exit"; organ: OrganId; closing: boolean; seconds: number }
  /** The next spot on the way out of a burning organ (`into` false) or into the last circle. */
  | { kind: "way"; into: boolean }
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
    /** Strain level with a fraction: 2.5 is half way from 2 to 3. */
    strain: number;
    /** 0..100 */
    alert: number;
    /** Something immune is after this player right now. */
    hunted: boolean;
    /** Seconds left, 0 when ready. */
    traitIn: number;
    dashIn: number;
    weapon: { id: WeaponId; charges: number } | null;
    /** 0..1 while infecting or reviving, else 0. */
    progress: number;
    progressText: string;
    safe: boolean;
  } | null;
  place: Place;
  /** Nearest target under the crosshair. */
  locked: boolean;
  alive: number;
  teams: number;
  kills: number;
  mode: Mode;
  /** Degrees Celsius. */
  temperature: number;
  /** The next thing the fever does. */
  next: {
    text: string;
    seconds: number;
    /** Whether the seconds are told at the top. Long before it matters they only make people nervous; the map has them. */
    told: boolean;
    urgent: boolean;
    /** The organs it is about. */
    organs: readonly OrganId[];
  } | null;
  /** Standing in a closed organ, in the last organ but outside what is still safe there (`circle`), or in medicine. */
  burning: "fever" | "circle" | "medicine" | null;
  organs: Record<OrganId, OrganStatus>;
  /** Everyone's place on the body map: 0..1 along the loop, or in an organ. */
  map: { me: MapSpot | null; mates: { name: string; spot: MapSpot }[]; /** Spots the team has marked. */ pings: MapSpot[]; medicine: number[] };
  markers: Marker[];
  /** The player's own germ on the screen, so no sign is put on top of it. */
  body: { x: number; y: number; r: number } | null;
  /** The action button: what it does right now. Null while there is nothing to do. */
  act: {
    label: string;
    /** For the round button on a phone. */
    short: string;
    icon: "enter" | "leave" | "out" | "blood" | "ride" | "wake" | "stop";
    /** `quiet`: possible, but not what most people want now. */
    tone: "main" | "quiet" | "urgent";
    /** The germ is at it. */
    busy: boolean;
  } | null;
  /** One line of help, or what the germ is doing by itself, or null. */
  hint: string | null;
  /** Set while not playing: what happened, and whom one looks at. `again` offers another match. */
  out: { title: string; text: string; again: boolean } | null;
}
/** `loop` is 0..1 along the large vessels, starting at the heart. `u` and `v` (-1..1) are the place inside the organ. */
export type MapSpot = { organ: OrganId; u: number; v: number } | { organ: null; loop: number };
