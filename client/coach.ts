import { GERM, GERM_TEXT, type Germ, type ImmuneKind } from "../shared/rules.ts";
import { WEAPONS, isWeapon, itemName, type ItemKind } from "../shared/items.ts";
import type { HudState } from "./state.ts";

/** With a new number everybody learns the changed rules again. */
const KEY = "battlecell.learned.3";

/** What to point at while a lesson is told. */
export type Thing = "btn-act" | "btn-attack" | "btn-trait" | "btn-dash" | "body";
export interface Lesson {
  id: string;
  text: string;
  line: string | null;
  point: Thing | null;
}
export interface Moment {
  place: HudState["place"];
  act: HudState["act"];
  /** An enemy is marked. */
  foe: boolean;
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
      if (!this.knows("inside") && m.place.in === "cell") return { id: "inside", text: "Inside a cell", line: "It bursts when the ring is full, and you grow", point: null };
      if (!this.knows("goal")) return { id: "goal", text: "Last germ wins", line: touch ? null : "W A S D and the mouse to swim", point: null };
      if (!this.knows("act") && m.act && m.place.in === "needle") return { id: "act", text: "Jump out", line: touch ? null : "Press F", point: "btn-act" };
      if (m.place.in === "needle") return null;
      if (m.busy) return null;
      if (!this.knows("attack") && m.foe) return { id: "attack", text: touch ? "Tap Attack" : "Click to attack", line: "Your germ goes after them", point: "btn-attack" };
      if (!this.knows("infect") && m.place.in === "tissue" && m.act?.icon === "enter") return { id: "infect", text: "Infect cells to grow", line: touch ? "Any cell with a dark core" : "Press F. Any cell with a dark core", point: "btn-act" };
      if (!this.knows("infect")) return null;
      if (m.trait && !this.knows(`about-${m.trait}`)) return { id: `about-${m.trait}`, text: GERM[m.trait].trait.name, line: GERM_TEXT[m.trait].trait, point: "btn-trait" };
      if (m.found) return { id: `item-${m.found}`, text: itemName(m.found), line: isWeapon(m.found) ? WEAPONS[m.found].does : m.found === "sugar" ? "Closes wounds" : "Armour. It is hit before you are", point: isWeapon(m.found) ? "btn-attack" : null };
      return null;
    })();
    if (!next || now - (this.told.get(next.id) ?? -1e9) < 9) return null;
    return next;
  }
  /** It is on the screen now. Those that ask for nothing are learned by that alone. */
  tell(l: Lesson, now: number): void {
    // Whoever has been told twice and does not do it does not want to.
    if (l.id === "goal" || l.id === "inside" || l.id.startsWith("about-") || l.id.startsWith("item-") || this.told.has(l.id)) this.learn(l.id);
    this.told.set(l.id, now);
  }
}

/** Said at the first white cell of each kind that comes by: what it is, and what to know about it. */
export const IMMUNE_WORD: Record<Exclude<ImmuneKind, "twin">, readonly [string, string]> = {
  neutrophil: ["White cell", "Hunts you after a kill"], macrophage: ["Big white cell", "Swallows whoever touches it"], tcell: ["Killer T cell", "Kills a cell with you in it"],
};
