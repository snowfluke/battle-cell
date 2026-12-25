import { GERM, GERM_TEXT, IMMUNE, type Germ, type ImmuneKind } from "../shared/rules.ts";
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

  /** The one line of help that fits right now, or null. What to do is on the action button; this is for what a button cannot say. */
  hint(s: { place: Place; /** A killer T cell is putting down the cell the player is in. */ condemned: boolean; /** An enemy is in the same cell, so nothing grows. */ contested: boolean; /** Little health left. */ weak: boolean; /** Hit by somebody out of view. */ struck: boolean; /** The view turns by itself (Settings). */ turns: boolean; /** What is written on the action button, if it has been lit for a while and nobody has pressed it. */ lit: string | null; foeMarked: boolean; touch: boolean; /** Set while the trait is ready and there is someone to use it on. */ trait: Germ | null }): string | null {
    const now = performance.now() / 1000;
    const dt = Math.min(0.1, now - this.last);
    this.last = now;
    const text = this.advice(s);
    if (text === null || s.condemned) return text;
    const spent = this.shown.get(text) ?? 0;
    if (spent > 9) return null;
    this.shown.set(text, spent + dt);
    return text;
  }
  private advice(s: Parameters<Coach["hint"]>[0]): string | null {
    const { place } = s;
    if (place.in === "needle") return "Infect cells to grow stronger. The last germ alive wins.";
    // Some take the sign on a cell for a direction to steer in, and never try the button.
    if (s.lit && !this.knows("act")) return `${s.touch ? `Tap ${s.lit}` : "Press F"}. Your germ does it by itself.`;
    if (s.condemned) return "A killer T cell has found this cell and kills it.";
    if (s.foeMarked && !this.knows("attack")) return `Hold ${s.touch ? "Attack" : "the left button"}. Your germ goes after the marked one.`;
    if (s.contested) return "Kill the enemy in here, and the cell is yours.";
    if (s.weak && place.in === "tissue") return "Little health left. A cell that bursts heals you.";
    if (s.struck) return s.turns ? `Hold ${s.touch ? "Attack" : "the left button"}. You turn to whoever hit you.` : "You are hit from out of view. The red arc shows from where.";
    if (place.in === "cell" && !this.knows("infect")) return "The cell bursts in a moment. That makes you stronger.";
    // One thing after the other: first how to grow.
    if (s.trait && this.knows("infect") && !this.knows(`trait-${s.trait}`)) return `${s.touch ? "Tap" : "Press E for"} ${GERM[s.trait].trait.name}. ${GERM_TEXT[s.trait].trait}`;
    return null;
  }
}

export const IMMUNE_CARDS: Record<Exclude<ImmuneKind, "twin">, string> = {
  neutrophil: "Comes when you make noise. Hide in a cell.",
  macrophage: "Slow, but it eats you. Dash away when it opens up.",
  tcell: "Kills the cell you are in. Get out in time.",
};
export const immuneCard = (kind: Exclude<ImmuneKind, "twin">): [string, string] => [IMMUNE[kind].name, IMMUNE_CARDS[kind]];
