export const TICK_HZ = 30;
export const DT = 1 / TICK_HZ;
/** Ticks between snapshots: 15 a second. */
export const SNAP_EVERY = 2;
export const SLOTS = 24;

export const MODES = { solo: 1, duo: 2, squad: 4 } as const;
export type Mode = keyof typeof MODES;

export const GERMS = ["virus", "bacterium", "fungus", "amoeba", "parasite", "prion"] as const;
export type Germ = (typeof GERMS)[number];
export interface Traits {
  health: number;
  speed: number;
  climb: number;
  jump: number;
  /** Health from infecting tissue. */
  feed: number;
  /** How far the bloodstream carries it. */
  swim: number;
  /** How quickly the immune system notices it. */
  alert: number;
  /** Seconds before the trait can be used again. */
  cooldown: number;
}
const BASE: Traits = { health: 100, speed: 1, climb: 1, jump: 1, feed: 1, swim: 1, alert: 1, cooldown: 14 };
export const TRAITS: Record<Germ, Traits> = {
  virus: { ...BASE, health: 85, speed: 1.08, cooldown: 7 },
  bacterium: { ...BASE, feed: 1.7, cooldown: 16 },
  fungus: { ...BASE, health: 130, speed: 0.94, cooldown: 12 },
  amoeba: { ...BASE, health: 110, climb: 1.5, cooldown: 14 },
  parasite: { ...BASE, health: 108, swim: 1.6, cooldown: 12 },
  prion: { ...BASE, health: 90, alert: 0.5, cooldown: 19 },
};
export const GERM_TEXT: Record<Germ, { name: string; trait: string; does: string; also: string }> = {
  virus: { name: "Virus", trait: "Inject", does: "Lunges at a target and steals its health.", also: "Small and quick, with less health." },
  bacterium: { name: "Bacterium", trait: "Divide", does: "Splits off a twin that fights for you.", also: "Heals fast from tissue." },
  fungus: { name: "Fungus", trait: "Sprout", does: "Grows threads that hold and hurt everyone near you.", also: "Tough, but slower." },
  amoeba: { name: "Amoeba", trait: "Engulf", does: "Absorbs all damage for a moment and heals from it.", also: "Climbs fast." },
  parasite: { name: "Parasite", trait: "New Coat", does: "Turns nearly invisible, and the immune system forgets you.", also: "Rides the blood much faster." },
  prion: { name: "Prion", trait: "Misfold", does: "Turns the nearest immune cell to your side.", also: "Barely noticed by the immune system." },
};
/** Numbers behind the traits. The rules that use them are in server/traits.ts. */
export const TRAIT = {
  inject: { seconds: 0.36, reach: 2.1, dmg: 24 },
  divide: { seconds: 14, health: 45 },
  sprout: { radius: 7, dmg: 18, hold: 1.2 },
  engulf: { seconds: 1.8, heals: 0.45, radius: 5, shove: 20 },
  coat: { seconds: 4.5, speed: 1.2 },
  misfold: { seconds: 18, reach: 17 },
} as const;

export const MAX_MEMBRANE = 50;
export const FEED_PER_SEC = 9;
export const SUGAR_HEAL = 40;
export const SUGAR_SECONDS = 1.3;
export const INFECT_SECONDS = 1.7;
export const REVIVE_SECONDS = 3.5;
export const SPORE_SECONDS = 40;
export const SPORE_HEALTH = 60;
export const REVIVED_HEALTH = 45;
export const REACH = 3.4;

/** The fever closes in. Seconds, then radius after the shrink, health lost per second outside, and the patient's temperature. */
export const FEVER_START_R = 210;
export const FEVER_PHASES = [
  { wait: 45, shrink: 28, r: 92, dps: 2, temp: 37.8 },
  { wait: 28, shrink: 24, r: 54, dps: 4, temp: 38.6 },
  { wait: 24, shrink: 20, r: 28, dps: 7, temp: 39.5 },
  { wait: 18, shrink: 16, r: 12, dps: 10, temp: 40.4 },
  { wait: 12, shrink: 14, r: 0, dps: 16, temp: 41.6 },
] as const;

/** Inflammation grid over the whole body. Full means the doctor treats that spot. */
export const HEAT_N = 18;
export const HEAT_MAX = 100;
export const NEEDLE = { warn: 2.8, radius: 11, dmg: 62, lift: 12, drugSeconds: 6, drugDps: 9 } as const;

export type CellKind = "neutrophil" | "macrophage" | "bcell" | "tcell" | "twin";
export const CELL_KINDS: readonly CellKind[] = ["neutrophil", "macrophage", "bcell", "tcell", "twin"];
export interface CellRule {
  name: string;
  health: number;
  speed: number;
  r: number;
  h: number;
  dmg: number;
  reach: number;
  cooldown: number;
  /** How far it notices a germ that is keeping quiet. */
  sense: number;
}
export const CELLS: Record<CellKind, CellRule> = {
  neutrophil: { name: "Neutrophil", health: 38, speed: 8.4, r: 0.95, h: 1.8, dmg: 6, reach: 1.9, cooldown: 0.95, sense: 8 },
  macrophage: { name: "Macrophage", health: 190, speed: 5.4, r: 2.1, h: 3.8, dmg: 21, reach: 3.1, cooldown: 2.6, sense: 8 },
  bcell: { name: "B cell", health: 80, speed: 0, r: 1.5, h: 2.8, dmg: 4, reach: 26, cooldown: 1.7, sense: 15 },
  tcell: { name: "Killer T cell", health: 105, speed: 10.1, r: 1.15, h: 2.2, dmg: 14, reach: 2.2, cooldown: 0.8, sense: 16 },
  twin: { name: "Twin", health: 45, speed: 9.2, r: 0.7, h: 1.6, dmg: 7, reach: 2, cooldown: 0.7, sense: 20 },
};
/** Extra notice distance at full alert. */
export const ALERT_SENSE = 26;
/** Below this the immune system has lost you; above the second it is hunting. */
export const ALERT_STEPS = { noticed: 25, hunted: 60 } as const;

export const PATIENT_LINES = [
  "it's just a cold", "I'll sleep it off", "is it hot in here?", "I looked it up online", "my mum said drink water", "do I feel warm to you?",
  "can't call in sick again", "it was fine yesterday", "I touched a handrail once", "soup. I need soup",
] as const;
