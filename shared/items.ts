import { MAX_MEMBRANE } from "./rules.ts";

/** Things found in the body. Touching one takes it. */
export const WEAPON_IDS = ["antibody", "acid", "phages", "clot", "nerve"] as const;
export type WeaponId = (typeof WEAPON_IDS)[number];

export type WeaponDef = {
  name: string;
  does: string;
  dmg: number;
  every: number;
  range: number;
  charges: number;
  /** How much more it is worth than nothing: a weapon is only swapped for a better one. */
  worth: number;
} & (
  | { kind: "boomerang"; speed: number; radius: number }
  | { kind: "blob"; speed: number; radius: number; /** The cloud it leaves. */ cloud: { seconds: number; dps: number } }
  | { kind: "swarm"; count: number; speed: number; homing: number }
  | { kind: "net"; speed: number; radius: number; hold: number }
  | { kind: "arc"; jumps: number; reach: number; jumpDmg: number }
);
export const WEAPONS: Record<WeaponId, WeaponDef> = {
  antibody: { name: "Antibody", does: "Flies out and comes back, cutting both ways.", kind: "boomerang", dmg: 40, every: 0.75, range: 36, charges: 14, worth: 2, speed: 46, radius: 1.6 },
  acid: { name: "Stomach acid", does: "Bursts and leaves a burning cloud.", kind: "blob", dmg: 46, every: 1, range: 40, charges: 8, worth: 3, speed: 36, radius: 6.5, cloud: { seconds: 3, dps: 15 } },
  phages: { name: "Phage swarm", does: "Five hunters that find their own way.", kind: "swarm", dmg: 15, every: 1.3, range: 46, charges: 7, worth: 4, count: 5, speed: 26, homing: 7 },
  clot: { name: "Clot bomb", does: "Holds everyone it catches.", kind: "net", dmg: 40, every: 1.2, range: 34, charges: 6, worth: 2, speed: 38, radius: 7, hold: 1.5 },
  nerve: { name: "Nerve shock", does: "Jumps from one target to the next.", kind: "arc", dmg: 42, every: 1, range: 24, charges: 8, worth: 4, jumps: 3, reach: 15, jumpDmg: 24 },
};

export type ItemKind = WeaponId | "sugar" | "membrane";
export const ITEM_KINDS: readonly ItemKind[] = [...WEAPON_IDS, "sugar", "membrane"];
export const isWeapon = (k: ItemKind): k is WeaponId => k in WEAPONS;
export const itemName = (k: ItemKind): string => (isWeapon(k) ? WEAPONS[k].name : k === "sugar" ? "Sugar" : "Membrane");
export const SUGAR_HEAL = 40;
export const MEMBRANE_PIECE = 30;
/** How near an item has to be to be taken. */
export const TAKE_REACH = 3.2;
export const ITEM_WEIGHTS: readonly [ItemKind, number][] = [["antibody", 12], ["acid", 9], ["phages", 7], ["clot", 8], ["nerve", 7], ["sugar", 24], ["membrane", 22]];

/**
 * Whether touching an item takes it: nobody swaps a weapon for one that is worth less than what is left of it, or eats when nothing is missing.
 * The screen puts signs only on what this lets through, so nobody swims at something that will not be taken.
 */
export function takes(who: { health: number; maxHealth: number; membrane: number; weapon: Carried | null }, item: { kind: ItemKind; charges: number }): boolean {
  if (!isWeapon(item.kind)) return who.membrane < MAX_MEMBRANE || (item.kind === "sugar" && who.health < who.maxHealth);
  const mine = who.weapon;
  if (!mine) return true;
  // The same one fills up.
  if (mine.id === item.kind) return mine.charges < WEAPONS[item.kind].charges;
  const worth = (id: WeaponId, charges: number) => WEAPONS[id].worth * (0.4 + charges / WEAPONS[id].charges);
  return worth(item.kind, item.charges) > worth(mine.id, mine.charges);
}

export interface Item {
  id: number;
  kind: ItemKind;
  charges: number;
  x: number;
  y: number;
  z: number;
  where: number;
}
export interface Carried {
  id: WeaponId;
  charges: number;
}
