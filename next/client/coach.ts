import { IMMUNE, ORGAN_TEXT, type ImmuneKind } from "../shared/rules.ts";
import type { OrganId } from "../shared/world.ts";
import type { Place } from "./state.ts";

const KEY = "battlecell.learned";

/** What a player has done or met before, so nothing is explained twice. */
export class Coach {
  private readonly known: Set<string>;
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

  /** The one line of help that fits right now, or null. The most pressing thing comes first. */
  hint(s: { place: Place; closing: boolean; foeMarked: boolean; foeNear: boolean; touch: boolean; full: boolean }): string | null {
    const { place } = s;
    if (place.in === "needle") return s.touch ? "Tap anywhere to leave the needle" : "Press any key to leave the needle";
    if (s.closing) {
      if (place.in === "tissue") return "This organ is closing. Swim into the vessel with the sign.";
      if (place.in === "cell") return "This organ is closing. Get out and find a vessel.";
      if (place.in === "blood") return "Let the blood carry you out.";
    }
    if (s.foeMarked && !this.knows("attack")) return s.touch ? "Hold Attack. Shots go for the marked germ." : "Hold the left button. Shots go for the marked germ.";
    if (place.in === "cell" && !this.knows("infect")) return "Stay inside until it bursts.";
    if (place.in === "tissue" && !this.knows("infect")) return "Swim into the marked cell to infect it.";
    if (place.in === "trunk" && !this.knows("exit")) return "Swim into a lit opening to reach that organ.";
    if (place.in === "blood" && !this.knows("leave-blood")) return "Push against the wall to squeeze out.";
    return null;
  }
}

export const IMMUNE_CARDS: Record<Exclude<ImmuneKind, "twin">, string> = {
  neutrophil: "10 µm across. It comes when you make noise and follows you through vessel walls. A cell is safe from it.",
  macrophage: "20 µm across. Slow, but it swallows whatever it reaches. When it opens up, dash.",
  tcell: "8 µm across. It cannot see you inside a cell, but it sees that the cell is sick, and kills it with you in it.",
};
export const immuneCard = (kind: Exclude<ImmuneKind, "twin">): [string, string] => [IMMUNE[kind].name, IMMUNE_CARDS[kind]];
export const organCard = (organ: OrganId): [string, string] => [ORGAN_TEXT[organ].name, ORGAN_TEXT[organ].fact];
export const TRUNK_CARD: [string, string] = ["Great vessels", "Really three centimetres wide. Here they are narrow and short, so the ride takes seconds. Everything else is true to scale."];
