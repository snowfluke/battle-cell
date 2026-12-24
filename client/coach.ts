import { GERM, GERM_TEXT, IMMUNE, ORGAN_TEXT, type Germ, type ImmuneKind } from "../shared/rules.ts";
import type { OrganId } from "../shared/world.ts";
import type { Place } from "./state.ts";

const KEY = "battlecell.learned";

/** What a player has done or met before, so nothing is explained twice. */
export class Coach {
  private readonly known: Set<string>;
  /** Seconds each hint has been on screen. After its share it gives up, or it would only be in the way. */
  private readonly shown = new Map<string, number>();
  private last = 0;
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
  hint(s: { place: Place; /** The organ burns soon, in `time` seconds. */ closing: boolean; time: number; /** It will burn before long, even if that is not urgent yet. */ doomed: boolean; /** It burns. The warning says so, and nothing else matters until one is out. */ burning: boolean; /** Outside the last circle. The sign and the warning say where to go. */ outside: boolean; /** A killer T cell is putting down the cell the player is in. */ condemned: boolean; foeMarked: boolean; cellMarked: boolean; touch: boolean; /** Set while the trait is ready and there is someone to use it on. */ trait: Germ | null }): string | null {
    const now = performance.now() / 1000;
    const dt = Math.min(0.1, now - this.last);
    this.last = now;
    const text = this.advice(s);
    if (text === null || s.closing || s.condemned) return text;
    const spent = this.shown.get(text) ?? 0;
    if (spent > 9) return null;
    this.shown.set(text, spent + dt);
    return text;
  }
  private advice(s: Parameters<Coach["hint"]>[0]): string | null {
    const { place } = s;
    if (place.in === "needle") return "Infect cells to grow stronger. The last germ alive wins.";
    if (s.burning) return place.in === "blood" ? "Let the blood carry you out." : null;
    if (s.outside) return null;
    if (s.condemned) return "A killer T cell has found this cell and kills it. Get out!";
    if (s.closing) {
      if (place.in === "tissue") return "This organ burns soon. Follow the sign to the way out.";
      if (place.in === "cell") return s.time > 15 ? "This organ burns soon. Finish the cell, then follow the sign." : "This organ burns soon. Leave the cell and follow the sign.";
      if (place.in === "blood") return "Let the blood carry you out.";
    }
    if (s.foeMarked && !this.knows("attack")) return s.touch ? "Hold Attack. Shots go for the marked germ." : "Hold the left button. Shots go for the marked germ.";
    if (place.in === "cell" && !this.knows("infect")) return "Stay inside until the cell bursts. It makes you stronger.";
    if (s.cellMarked && !this.knows("infect")) return "Swim into the marked cell to infect it.";
    if (place.in === "trunk" && !this.knows("exit")) return "Swim to a sign with an organ's name to go there.";
    if (s.trait && !this.knows(`trait-${s.trait}`)) return `${s.touch ? "Tap" : "Press E for"} ${GERM[s.trait].trait.name}. ${GERM_TEXT[s.trait].trait}`;
    if (place.in === "blood" && s.doomed) return "Let the blood carry you out.";
    if (place.in === "blood" && !this.knows("leave-blood")) return place.thick ? "This wall is too thick. Ride on to the small vessels." : "Push against the wall to squeeze out.";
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
export const TRUNK_CARD: [string, string] = ["Great vessels", "In life they are three centimetres wide. Here they are narrow, so the ride takes seconds."];
