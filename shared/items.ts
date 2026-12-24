export type WeaponId = "bare" | "spike" | "whip" | "hammer" | "platelets" | "antibody" | "acid" | "phages";
export const WEAPON_IDS: readonly WeaponId[] = ["bare", "spike", "whip", "hammer", "platelets", "antibody", "acid", "phages"];

interface Common {
  name: string;
  dmg: number;
  cooldown: number;
  /** Seconds between pressing attack and the hit or throw. */
  windup: number;
  knock: number;
  lift: number;
  /** How much an attack inflames the tissue under it. */
  heat: number;
}
export interface MeleeDef extends Common {
  kind: "melee";
  range: number;
  /** Half angle in radians. */
  arc: number;
}
export interface ThrownDef extends Common {
  kind: "disc" | "boomerang" | "glob" | "swarm";
  speed: number;
  gravity: number;
  radius: number;
  life: number;
  /** null never runs out. */
  ammo: number | null;
}
export type WeaponDef = MeleeDef | ThrownDef;

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  bare: { kind: "melee", name: "Bare hands", dmg: 9, cooldown: 0.38, windup: 0.06, knock: 4, lift: 0, heat: 1.5, range: 2.8, arc: 1 },
  spike: { kind: "melee", name: "Spike Protein", dmg: 17, cooldown: 0.58, windup: 0.1, knock: 6, lift: 0, heat: 3, range: 5.4, arc: 0.42 },
  whip: { kind: "melee", name: "Flagellum Whip", dmg: 15, cooldown: 0.8, windup: 0.12, knock: 27, lift: 10, heat: 3, range: 4.4, arc: 1.1 },
  hammer: { kind: "melee", name: "Nerve Hammer", dmg: 29, cooldown: 1.1, windup: 0.26, knock: 11, lift: 3, heat: 8, range: 4, arc: 1.2 },
  platelets: { kind: "disc", name: "Platelets", dmg: 12, cooldown: 0.27, windup: 0.05, knock: 2, lift: 0, heat: 1, speed: 44, gravity: 3, radius: 0.55, life: 1.3, ammo: 30 },
  antibody: { kind: "boomerang", name: "Antibody", dmg: 23, cooldown: 0.45, windup: 0.12, knock: 6, lift: 0, heat: 2, speed: 32, gravity: 0, radius: 0.95, life: 2.6, ammo: null },
  acid: { kind: "glob", name: "Stomach Acid", dmg: 25, cooldown: 0.75, windup: 0.12, knock: 5, lift: 4, heat: 7, speed: 27, gravity: 24, radius: 0.6, life: 4, ammo: 10 },
  phages: { kind: "swarm", name: "Phage Swarm", dmg: 9, cooldown: 1.5, windup: 0.15, knock: 2, lift: 0, heat: 3, speed: 13.5, gravity: 0, radius: 0.8, life: 5, ammo: 7 },
};
export const ACID_SPLASH = 4.2;
/** A charged nerve hammer jumps to this many more targets. */
export const SHOCK = { chargeDistance: 34, dmg: 14, targets: 3, reach: 10 };

export type ThrowableId = "histamine" | "clot";
export const THROWABLES: Record<ThrowableId, { name: string; dmg: number; radius: number; heat: number; root: number; max: number }> = {
  histamine: { name: "Histamine", dmg: 5, radius: 5, heat: 95, root: 0, max: 3 },
  clot: { name: "Clot Bomb", dmg: 12, radius: 5, heat: 4, root: 1.7, max: 3 },
};

export const TIERS = [
  { name: "Mild", mult: 1, color: "#8a7f95" },
  { name: "Acute", mult: 1.15, color: "#1493c7" },
  { name: "Severe", mult: 1.35, color: "#ffab00" },
] as const;

export type LootKind = Exclude<WeaponId, "bare"> | ThrowableId | "sugar" | "membrane";
export interface Loot {
  id: number;
  kind: LootKind;
  tier: number;
  ammo: number;
  x: number;
  y: number;
  z: number;
}
export const isWeapon = (k: LootKind): k is Exclude<WeaponId, "bare"> => k in WEAPONS;
export const isThrowable = (k: LootKind): k is ThrowableId => k in THROWABLES;
export const lootName = (k: LootKind): string =>
  isWeapon(k) ? WEAPONS[k].name : isThrowable(k) ? THROWABLES[k].name : k === "sugar" ? "Sugar" : "Membrane";

export const LOOT_WEIGHTS: readonly [LootKind, number][] = [
  ["spike", 11], ["whip", 9], ["hammer", 8], ["platelets", 13], ["antibody", 9], ["acid", 9], ["phages", 6],
  ["histamine", 8], ["clot", 8], ["sugar", 14], ["membrane", 13],
];
export const MAX_SUGAR = 4;

export interface Carried {
  id: Exclude<WeaponId, "bare">;
  tier: number;
  ammo: number;
}
export interface Inventory {
  /** Two loot weapons. Bare hands are always slot 2. */
  slots: [Carried | null, Carried | null];
  active: 0 | 1 | 2;
  sugar: number;
  histamine: number;
  clot: number;
  /** Which throwable the throw button uses. */
  throwable: ThrowableId;
}
export const emptyInventory = (): Inventory => ({ slots: [null, null], active: 2, sugar: 1, histamine: 0, clot: 0, throwable: "histamine" });
export function heldWeapon(inv: Inventory): { id: WeaponId; tier: number } {
  const c = inv.active === 2 ? null : inv.slots[inv.active];
  return c ? { id: c.id, tier: c.tier } : { id: "bare", tier: 0 };
}
