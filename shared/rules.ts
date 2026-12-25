import type { OrganId } from "./world.ts";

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
    attack: { name: "Virions", kind: "shots", dmg: 12, every: 0.85, range: 36, count: 3, speed: 38, homing: 5 },
    trait: { name: "Drain", cooldown: 8, hostile: true },
  },
  bacterium: {
    name: "Bacterium", health: 108, speed: 1.03,
    attack: { name: "Toxin", kind: "shots", dmg: 12, every: 0.3, range: 40, count: 1, speed: 60, homing: 1.6 },
    trait: { name: "Divide", cooldown: 16, hostile: true },
  },
  fungus: {
    name: "Fungus", health: 130, speed: 0.98,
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
 * wants to be out before they have understood anything, and they get dangerous until the last organ closes in, slowly at first.
 */
export const BOT_HITS = { bots: 0.28, people: { first: 0.28, last: 0.75 } };

/**
 * How many bots go for the same person at once: with five organs open, with three, and in the last one. Whoever that person has hit may always hit
 * back. Without this, three of them took somebody from full health to nothing within a second, before there was anything to understand.
 */
export const BOT_CROWD = [1, 2, 3] as const;

/**
 * In a body this size people would hardly meet anybody by chance. Whoever has seen no enemy for `after` seconds gets a visitor: a bot that comes
 * close and stays around for up to `stay` seconds, because people spend half their time in cells.
 */
export const VISIT = { after: 8, stay: 14 };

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

/** The opening: seconds from the person to the skin, then seconds the needle takes from the skin to the vein. */
export const BITE = {
  intro: 15, descend: 11,
  /** A key pressed this soon after the film was meant to skip the film, not to leave the needle. */ hold: 0.5,
  /** Nobody can be hurt this long after leaving the needle. */ safe: 4,
} as const;

/** Organs close in pairs: five are open, then three, then one, and that one shrinks to nothing. Seconds after the needle is empty. */
export const FEVER = {
  /** When each of the first four organs starts to burn. The warning comes `warn` seconds before. */
  close: [62, 62, 122, 122],
  warn: 22,
  /** Health lost a second in a closed organ, by how many are closed. */
  dps: [5, 5, 9, 9],
  /** Share of that for whoever has made it into the blood there. */
  inBlood: 0.5,
  /** The last organ: from its full size to `r` over `shrink` seconds, after `wait`. */
  last: { wait: 26, shrink: 60, r: 9, dps: 12, /** Until the great vessels burn too. */ grace: 24 },
  temps: [37, 38, 39, 40, 41, 41.6],
} as const;
/** Medicine runs through the large vessels, so nobody can sit out the match in the blood. */
export const MEDICINE = { first: 40, every: 34, faster: 0.86, length: 260, speed: 330, dps: 16, /** Added with every wave: the first ones are a warning, the last ones kill. */ more: 9 } as const;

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
  /** How far it notices a germ that keeps quiet. */
  sense: number;
}
export const IMMUNE: Record<ImmuneKind, ImmuneRule> = {
  neutrophil: { name: "Neutrophil", health: 60, speed: 10.8, r: 4.4, core: 1.3, dmg: 14, reach: 1.6, every: 1.2, windup: 0.3, sense: 13 },
  macrophage: { name: "Macrophage", health: 190, speed: 5.6, r: 8, core: 1.9, dmg: 32, reach: 3.2, every: 2.4, windup: 0.75, sense: 14 },
  tcell: { name: "Killer T cell", health: 85, speed: 12.8, r: 3.3, core: 1.2, dmg: 19, reach: 1.6, every: 1.1, windup: 0.3, sense: 26 },
  twin: { name: "Twin", health: 45, speed: 14, r: 1.1, core: 0.95, dmg: 10, reach: 16, every: 0.7, windup: 0, sense: 34 },
};
/** Extra notice distance at full alert. */
export const ALERT_SENSE = 34;
/** 0: the immune system does not know this germ and lets it be. 1: it looks for it. 2: every white cell of the organ comes for it. */
export type Wanted = 0 | 1 | 2;
/** The noise at which each begins, and the lower one at which it is over. With one number for both it came and went every two seconds, and nobody took notice. */
export const ALERT_STEPS = { noticed: 25, hunted: 60 } as const;
const ALERT_OVER = { noticed: 8, hunted: 30 } as const;
export function wantedAt(alert: number, before: Wanted): Wanted {
  if (alert >= ALERT_STEPS.hunted || (before === 2 && alert > ALERT_OVER.hunted)) return 2;
  return alert >= ALERT_STEPS.noticed || (before > 0 && alert > ALERT_OVER.noticed) ? 1 : 0;
}
/**
 * What makes noise. Fights do, and cells are the way out of it: whoever only infects stays hidden, a fight gets a germ noticed, a kill or two in a row
 * get it hunted, and a few seconds in a cell wash all of it off. For beginners that comes to being hunted once every two minutes, for seven seconds.
 */
export const NOISE = { /** Per second of attacking. */ attack: 5, /** Per point of damage done to a germ. */ hurt: 0.25, kill: 25, burst: 8, trait: 6, /** Quiet, per second: out in the open after `after` seconds, and in a cell or the great vessels. */ calm: 5, after: 2.5, cell: 34 } as const;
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
export const ORGAN_TEXT: Record<OrganId, { name: string; fact: string }> = {
  skin: { name: "Skin", fact: "Room to swim, few places to hide." },
  brain: { name: "Brain", fact: "Narrow gaps between large nerve cells." },
  liver: { name: "Liver", fact: "Packed with cells to infect." },
  spleen: { name: "Spleen", fact: "Home of the immune system. The best loot." },
  lungs: { name: "Lungs", fact: "Wide air sacs. Few cells, long views." },
};
export const PATIENT_LINES = [
  "it's just a mosquito bite", "is it hot in here?", "I'll sleep it off", "I looked it up online", "my mum said drink water", "do I feel warm to you?",
  "can't call in sick again", "it was fine yesterday", "why is it so itchy", "soup. I need soup",
] as const;
