import { GERM, GERM_TEXT, type Germ, type ImmuneKind } from "../shared/rules.ts";
import { WEAPONS, isWeapon, itemName, type ItemKind } from "../shared/items.ts";
import type { HudState } from "./state.ts";

/** With a new number everybody learns the changed rules again. */
const KEY = "battlecell.learned.4";

/** What to point at while a lesson is told. */
export type Thing = "btn-act" | "btn-attack" | "btn-trait" | "btn-dash" | "btn-jump" | "body";
export interface Lesson {
  id: string;
  text: string;
  line: string | null;
  point: Thing | null;
}
export interface Moment {
  place: HudState["place"];
  act: HudState["act"];
  /** The player has marked a spot to come down at. */
  marked: boolean;
  /** The player is infecting a cell, with a ring round their germ. With an enemy in there as well there is none. */
  ring: boolean;
  /** An enemy is marked. */
  foe: boolean;
  /** The blood carries the player along. */
  river: boolean;
  /** Something is after the player, or it burns: no time for lessons. */
  busy: boolean;
  /** The player's disease, while its trait is ready. */
  trait: Germ | null;
  /** The first of its kind that was picked up a moment ago. */
  found: ItemKind | null;
  touch: boolean;
}

/** What a player has done or met before, so nothing is explained twice. */
export class Coach {
  private readonly known: Set<string>;
  /** When each lesson was last told. One that goes unheeded comes once more, after a while. */
  private readonly told = new Map<string, number>();
  constructor() {
    let list: unknown = [];
    try {
      list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    } catch (err) {
      console.warn("What you learned could not be read", err);
    }
    this.known = new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
  }
  /** Marks something as done. True the first time. */
  learn(what: string): boolean {
    if (this.known.has(what)) return false;
    this.known.add(what);
    try {
      localStorage.setItem(KEY, JSON.stringify([...this.known]));
    } catch (err) {
      console.warn("What you learned could not be saved", err);
    }
    return true;
  }
  knows(what: string): boolean {
    return this.known.has(what);
  }

  /** The one thing to teach right now, or null. In the order in which a first match needs them, and never two at a time. */
  lesson(m: Moment, now: number): Lesson | null {
    const { touch } = m;
    const next = ((): Lesson | null => {
      // Whoever pressed at once was in a green room with a ring round them, and did not know what it was.
      if (!this.knows("inside") && m.ring) return { id: "inside", text: "Inside a cell", line: "It bursts when the ring is full, and you grow", point: null };
      if (!this.knows("goal")) return { id: "goal", text: "Last germ wins", line: touch ? "Tap where you want to land" : "Click where you want to land", point: null };
      if (m.marked && m.place.in === "needle") return this.knows("steer") ? null : { id: "wait", text: "You jump by yourself", line: "As soon as you can glide there", point: null };
      if (!this.knows("act") && m.act && m.place.in === "needle") return { id: "act", text: "Jump", line: touch ? "Over the place you like" : "Press F over the place you like", point: "btn-act" };
      if (!this.knows("steer") && m.place.in === "air" && m.marked) return { id: "steer", text: "You land there by yourself", line: touch ? "Steer with your left thumb if you like" : "Steer with W A S D if you like", point: null };
      if (!this.knows("steer") && m.place.in === "air") return { id: "steer", text: "Steer to a place", line: touch ? "Left thumb. Look down to fall faster" : "W A S D. Look down to fall faster", point: null };
      // On the way down there is time for it, and the map still shows the whole body.
      if (!this.knows("circle") && m.place.in === "air") return { id: "circle", text: "The fever closes in", line: "Stay in the circle on your map", point: "body" };
      if (m.place.in === "needle" || m.place.in === "air") return null;
      if (m.busy) return null;
      if (!this.knows("attack") && m.foe) return { id: "attack", text: touch ? "Tap the pink button" : "Click to attack", line: "Your germ goes after them", point: "btn-attack" };
      if (!this.knows("infect") && m.place.in === "land" && m.act?.icon === "enter") return { id: "infect", text: "Infect cells to grow", line: touch ? "Any cell with a dark core" : "Press F. Any cell with a dark core", point: "btn-act" };
      // Nobody reads with an enemy before them.
      if (!this.knows("infect") || m.foe) return null;
      if (!this.knows("circle") && m.place.in === "land") return { id: "circle", text: "The fever closes in", line: "Stay in the circle on your map", point: "body" };
      // It is the car of this game: with the stream one is nearly twice as fast as on foot, and nobody found out.
      if (!this.knows("river") && m.river) return { id: "river", text: "The blood carries you", line: "Bright away from the heart, dark back to it", point: null };
      if (touch && !this.knows("jump")) return { id: "jump", text: "Jump", line: "On yellow fat you fly", point: "btn-jump" };
      if (m.trait && !this.knows(`about-${m.trait}`)) return { id: `about-${m.trait}`, text: GERM[m.trait].trait.name, line: touch ? GERM_TEXT[m.trait].trait : `Press E. ${GERM_TEXT[m.trait].trait}`, point: "btn-trait" };
      if (m.found) return { id: `item-${m.found}`, text: itemName(m.found), line: isWeapon(m.found) ? WEAPONS[m.found].does : m.found === "sugar" ? "Closes wounds" : "Armour. It is hit before you are", point: isWeapon(m.found) ? "btn-attack" : null };
      return null;
    })();
    if (!next || now - (this.told.get(next.id) ?? -1e9) < 9) return null;
    return next;
  }
  /** It is on the screen now. Those that ask for nothing are learned by that alone. */
  tell(l: Lesson, now: number): void {
    // Whoever has been told twice and does not do it does not want to.
    if (l.id === "goal" || l.id === "inside" || l.id === "circle" || l.id === "river" || l.id === "steer" || l.id.startsWith("about-") || l.id.startsWith("item-") || this.told.has(l.id)) this.learn(l.id);
    this.told.set(l.id, now);
  }
}

/** Said at the first white cell of each kind that comes by: what it is, and what to know about it. */
export const IMMUNE_WORD: Record<Exclude<ImmuneKind, "twin">, readonly [string, string]> = {
  neutrophil: ["White cell", "Hunts you after a kill"], macrophage: ["Big white cell", "Swallows whoever touches it"], tcell: ["Killer T cell", "Kills a cell with you in it"],
};
