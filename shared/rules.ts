import type { PlaceId } from "./land.ts";

export const TICK_HZ = 30;
export const DT = 1 / TICK_HZ;
/** One tick off a countdown. Without the threshold, rounding would leave a speck, and everything would come one tick late. */
export const count = (left: number): number => (left - DT < 1e-6 ? 0 : left - DT);
/** Ticks between snapshots: 15 a second. */
export const SNAP_EVERY = 2;
export const SLOTS = 24;

export const MODES = { solo: 1, duo: 2, squad: 4 } as const;
export type Mode = keyof typeof MODES;

export const GERMS = ["virus", "bacterium", "fungus", "amoeba", "parasite", "prion"] as const;
export type Germ = (typeof GERMS)[number];

/** What the attack button does. Every germ can hurt from the first second, without finding anything first. */
export type AttackDef = {
  name: string;
  dmg: number;
  /** Seconds between attacks. */
  every: number;
  range: number;
} & (
  | { kind: "shots"; count: number; speed: number; /** How sharply a shot turns after its target, radians a second. */ homing: number }
  | { kind: "cloud"; /** Half angle in radians. */ arc: number }
  | { kind: "lash"; pull: number }
  | { kind: "lunge"; seconds: number }
  /** Hurts more the longer it stays on one target: `dmg` a second at first, `top` after `ramp` seconds. */
  | { kind: "beam"; top: number; ramp: number }
);
export interface GermDef {
  name: string;
  health: number;
  speed: number;
  attack: AttackDef;
  /** `hostile`: it hurts others, so using it gives up the protection after landing. */
  trait: { name: string; cooldown: number; hostile: boolean };
}
export const GERM: Record<Germ, GermDef> = {
  virus: {
    name: "Virus", health: 90, speed: 1.06,
    attack: { name: "Virions", kind: "shots", dmg: 12, every: 0.9, range: 36, count: 3, speed: 38, homing: 5 },
    trait: { name: "Drain", cooldown: 8, hostile: true },
  },
  bacterium: {
    name: "Bacterium", health: 108, speed: 1.03,
    attack: { name: "Toxin", kind: "shots", dmg: 13, every: 0.3, range: 40, count: 1, speed: 60, homing: 1.6 },
    trait: { name: "Divide", cooldown: 16, hostile: true },
  },
  fungus: {
    name: "Fungus", health: 130, speed: 1,
    attack: { name: "Spores", kind: "cloud", dmg: 24, every: 0.5, range: 15, arc: 0.65 },
    trait: { name: "Sprout", cooldown: 11, hostile: true },
  },
  amoeba: {
    name: "Amoeba", health: 118, speed: 0.95,
    attack: { name: "Lash", kind: "lash", dmg: 36, every: 0.8, range: 13, pull: 9 },
    trait: { name: "Engulf", cooldown: 13, hostile: false },
  },
  parasite: {
    name: "Malaria", health: 95, speed: 1.12,
    attack: { name: "Drill", kind: "lunge", dmg: 38, every: 0.95, range: 14, /** Long enough to get as far as it marks. */ seconds: 0.32 },
    trait: { name: "New Coat", cooldown: 13, hostile: false },
  },
  prion: {
    name: "Prion", health: 95, speed: 1,
    attack: { name: "Misfold ray", kind: "beam", dmg: 24, every: 0.1, range: 25, top: 63, ramp: 2.5 },
    trait: { name: "Convert", cooldown: 18, hostile: true },
  },
};
/** Numbers behind the traits. The rules that use them are in server/traits.ts. */
export const TRAIT = {
  /** Lunges at a target and drinks its health. */
  inject: { seconds: 0.5, reach: 22, dmg: 40 },
  /** A twin fights beside you. */
  divide: { seconds: 15, health: 45 },
  /** Threads hold and hurt everyone near. */
  sprout: { radius: 11, dmg: 27, hold: 1.3 },
  /** Soaks up damage, then heals from it. */
  engulf: { seconds: 2, heals: 0.5, radius: 7, shove: 26 },
  /** Nearly invisible, and the immune system forgets you. */
  coat: { seconds: 4.5, speed: 1.2 },
  /** Turns the nearest immune cell to your side. */
  convert: { seconds: 18, reach: 34 },
} as const;

/**
 * Bots hit softer than people, because they never miss a beat. The first number sets how long bots fight each other, and with it how long a
 * match lasts. The others are what makes a match hard or easy, without making anything harder to do: on people bots begin gently, because nobody
 * wants to be out before they have understood anything, and they get dangerous until the last circle, slowly at first.
 */
export const BOT_HITS = { bots: 0.28, people: { first: 0.28, last: 0.75, /** Share of that for as long as somebody has not killed anybody. Nobody should be out before their first kill. */ novice: 0.3 } };
/**
 * Health that bots and white cells together can take from a person at once, and per second after that, at the start and at the end of a match. What comes on
 * top counts a third. A volley could take half of somebody's health, and players said "I went from a full bar to dead with nothing I could react to".
 */
export const MERCY = { at: { first: 26, last: 60 }, per: { first: 12, last: 28 }, rest: 0.35 } as const;

/**
 * How many bots go for the same person at once: early, in the middle of a match, and at its end. Whoever that person has hit may always hit
 * back. Without this, three of them took somebody from full health to nothing within a second, before there was anything to understand.
 */
export const BOT_CROWD = [1, 2, 3] as const;

/**
 * The land is so large that somebody who only infected cells met nobody for a minute. Whoever has had no enemy within `near` units for `after` seconds gets
 * a visitor: the nearest bot that has nothing better to do, from up to `from` units away, comes close and stays around for up to `stay` seconds, because people
 * spend half their time in cells. In the quiet start it does not hit back.
 */
export const VISIT = { near: 55, after: 2.5, stay: 16, from: 420, /** So many bots come down near everybody who jumps, this far away. Nobody should have to look for the first enemy. */ land: { bots: 2, from: 45, to: 90 } };

/**
 * The airdrop. The needle comes back and lets a drop of spit fall that is full of things: `at` so many seconds after it was empty. From then on everybody
 * sees where, and `warn` seconds later it is down. The last `fall` of them it is on its way.
 */
export const DROP = { at: [36, 94], warn: 11, fall: 2.4, /** Units from its middle at which the things lie. */ ring: 4.2, weapons: 3, membranes: 2, sugar: 1 } as const;

/** How far off the crosshair a target may be and still be picked, in radians. Thumbs get more help than a mouse. */
export const ASSIST = { mouse: 0.4, touch: 0.62 } as const;

// ---------- Growing stronger ----------

/** Seconds inside a cell until it bursts. Being inside is all it takes. */
export const INFECT_SECONDS = 3;
export const INFECT_HEAL = 35;
export const MAX_LEVEL = 5;
/** Cells it takes to reach each strain level. The first one pays at once, the last takes most of a match. */
export const CELLS_FOR = [0, 1, 3, 7, 13, 21] as const;
/** Strain level as a number with a fraction: 2.5 is half way from 2 to 3. */
export function strain(cells: number): number {
  if (cells >= CELLS_FOR[MAX_LEVEL]) return MAX_LEVEL;
  const level = CELLS_FOR.findIndex((_, i) => cells < CELLS_FOR[i + 1]);
  return level + (cells - CELLS_FOR[level]) / (CELLS_FOR[level + 1] - CELLS_FOR[level]);
}
/** What each strain level adds. `pace` is for infecting: the tenth cell should not take as long as the first. */
export const LEVEL = { dmg: 0.07, health: 8, pace: 0.12 } as const;
export const BURST_DMG = 24;
export const BURST_RADIUS = 7;

/** Share of health below which a person is nearly dead: the picture gets dark, the bar blinks, and the button says "Hide". */
export const LOW = 0.35;
/** Out of danger for this long, wounds close by themselves. */
export const REGEN_AFTER = 5;
export const REGEN_PER_SEC = 7;
export const MAX_MEMBRANE = 60;

export const REVIVE_SECONDS = 2.4;
export const REVIVE_REACH = 4;
export const SPORE_SECONDS = 40;
export const SPORE_HEALTH = 50;
export const REVIVED_HEALTH = 50;

// ---------- The match ----------

/** The opening: seconds from the person to the inside of the skin, then seconds the needle feels its way over the land. */
export const BITE = {
  intro: 15, flight: 17,
  /** A key pressed this soon after the film was meant to skip the film, not to leave the needle. */ hold: 0.5,
  /** Nobody can be hurt this long after coming down. */ safe: 3.5,
} as const;

/**
 * The circle, round by round: seconds until it begins to shrink, seconds that takes, how large it is then, and the health it costs a second to be outside
 * of it. The clock starts when the needle is empty.
 */
export const FEVER = {
  /** Everybody is in the first circle: it goes round the whole body. */
  middle: { x: 0, z: -60 }, whole: 1080,
  rounds: [
    { wait: 58, shrink: 42, r: 430, dps: 3 },
    { wait: 26, shrink: 30, r: 235, dps: 5 },
    { wait: 22, shrink: 26, r: 115, dps: 8 },
    { wait: 18, shrink: 24, r: 45, dps: 11 },
    { wait: 14, shrink: 34, r: 0, dps: 15 },
  ],
} as const;

// ---------- The immune system ----------

export type ImmuneKind = "neutrophil" | "macrophage" | "tcell" | "twin";
export const IMMUNE_KINDS: readonly ImmuneKind[] = ["neutrophil", "macrophage", "tcell", "twin"];
export interface ImmuneRule {
  name: string;
  health: number;
  speed: number;
  /** Real size, half across. It squeezes through gaps, so walls only stop its core. */
  r: number;
  core: number;
  dmg: number;
  /** From its surface. */
  reach: number;
  every: number;
  /** Seconds between raising an arm and the hit. Long enough to see it coming. */
  windup: number;
  /** How far it notices an enemy. Germs that it does not hunt it leaves alone. */
  sense: number;
}
export const IMMUNE: Record<ImmuneKind, ImmuneRule> = {
  neutrophil: { name: "Neutrophil", health: 60, speed: 10.8, r: 4.4, core: 1.3, dmg: 14, reach: 1.6, every: 1.2, windup: 0.3, sense: 13 },
  macrophage: { name: "Macrophage", health: 190, speed: 5.6, r: 8, core: 1.9, dmg: 32, reach: 3.2, every: 2.4, windup: 0.75, sense: 14 },
  tcell: { name: "Killer T cell", health: 85, speed: 12.8, r: 3.3, core: 1.2, dmg: 19, reach: 1.6, every: 1.1, windup: 0.3, sense: 26 },
  twin: { name: "Twin", health: 45, speed: 19, r: 1.1, core: 0.95, dmg: 10, reach: 16, every: 0.7, windup: 0, sense: 34 },
};
/**
 * Seconds for which every white cell near by hunts a germ after it has killed somebody, and how much faster they run out in a cell, where nobody finds it. One cause, one cure. It used to be noise, and fights made it: then the alarm went off in the middle of every fight,
 * and the screen said to hide just as the enemy was about to fall.
 */
export const HUNT = { kill: 14, /** Seconds before any of them strikes, to read what the screen says and to get away. */ start: 3, inside: 9, /** Seconds after it for which they do not even mind being bumped into. */ lost: 6, /** Units within which they hear of it. */ far: 110 } as const;
/** What calls more white cells to a place. */
export const NOISE = { kill: 60, burst: 8 } as const;
/** Killer T cells do not see germs in cells. They see sick cells, and kill those. Seconds it takes. */
export const EXECUTE = { seconds: 2.4, dmg: 34 } as const;

// ---------- Words ----------

/** Short enough for one line each on the start screen. */
export const GERM_TEXT: Record<Germ, { attack: string; trait: string; size: string }> = {
  virus: { attack: "They chase their target.", trait: "Lunges and drinks health.", size: "0.1 µm. You are a bubble of dozens." },
  bacterium: { attack: "Fast, and reaches far.", trait: "A twin fights beside you.", size: "3 µm long, as you see it." },
  fungus: { attack: "A cloud over everything ahead.", trait: "Threads hold everyone near.", size: "3 µm across, as you see it." },
  amoeba: { attack: "One long arm pulls its target in.", trait: "Soaks up damage, then heals.", size: "15 µm. This one has not eaten in weeks." },
  parasite: { attack: "Dashes straight at its target.", trait: "Hides you from everyone.", size: "14 µm long, but only 1 µm thin." },
  prion: { attack: "Hurts more while it holds.", trait: "An immune cell changes sides.", size: "Far below 0.1 µm. You are a tangle." },
};
export const PLACE_NAME: Record<PlaceId, string> = {
  scalp: "Scalp", brain: "Brain", mouth: "Mouth", lungs: "Lungs", heart: "Heart", liver: "Liver", stomach: "Stomach", spleen: "Spleen", kidneys: "Kidneys", gut: "Gut", bladder: "Bladder", biceps: "Biceps",
  hand: "Hand", thigh: "Thigh", knee: "Knee", foot: "Foot",
};
export const PATIENT_LINES = [
  "it's just a mosquito bite", "is it hot in here?", "I'll sleep it off", "I looked it up online", "my mum said drink water", "do I feel warm to you?",
  "can't call in sick again", "it was fine yesterday", "why is it so itchy", "soup. I need soup",
] as const;
