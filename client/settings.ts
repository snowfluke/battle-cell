import { GERMS, MODES, type Germ, type Mode } from "../shared/rules.ts";

export interface Settings {
  name: string;
  germ: Germ;
  tint: number;
  mode: Mode;
  volume: number;
  look: number;
  graphics: "auto" | "low" | "high";
  /** On touch screens: attack by itself while a target is marked. */
  auto: boolean;
  /** The view turns with the stream, on a journey and after a target. A picture that moves on its own makes some people sick. */
  turns: boolean;
}
const KEY = "battlecell.settings";
const DEFAULTS: Settings = { name: "", germ: "virus", tint: 0, mode: "solo", volume: 0.8, look: 1, graphics: "auto", auto: true, turns: !matchMedia("(prefers-reduced-motion: reduce)").matches };

/** Reads saved choices, dropping any value an older version wrote that no longer exists. */
export function loadSettings(): Settings {
  let raw: Partial<Settings> = {};
  try {
    raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
  } catch (err) {
    // Private browsing can refuse storage. The game works without it.
    console.warn("Settings could not be read", err);
  }
  const s = { ...DEFAULTS, ...raw };
  return {
    name: String(s.name).slice(0, 16),
    germ: GERMS.includes(s.germ) ? s.germ : DEFAULTS.germ,
    tint: Number.isInteger(s.tint) && s.tint >= 0 && s.tint < 6 ? s.tint : 0,
    mode: s.mode in MODES ? s.mode : DEFAULTS.mode,
    volume: Number.isFinite(s.volume) ? Math.min(1, Math.max(0, s.volume)) : DEFAULTS.volume,
    look: Number.isFinite(s.look) ? Math.min(3, Math.max(0.2, s.look)) : 1,
    graphics: ["auto", "low", "high"].includes(s.graphics) ? s.graphics : "auto",
    auto: s.auto !== false,
    turns: typeof s.turns === "boolean" ? s.turns : DEFAULTS.turns,
  };
}
export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch (err) {
    console.warn("Settings could not be saved", err);
  }
}
