import type { ItemKind } from "../../shared/items.ts";
import type { Germ } from "../../shared/rules.ts";

/**
 * Flat line icons on a 24 by 24 grid, as path data: the DOM shows them as SVG and the marker canvas draws the
 * same strings with Path2D. Stroke them; none of them needs a fill to be read.
 */
export const ITEM_ICON: Record<ItemKind, string> = {
  antibody: "M5 4l7 8 7-8M12 12v9",
  acid: "M12 3c4 5 6.5 8 6.5 11.5a6.5 6.5 0 0 1-13 0C5.500 11 8 8 12 3zM9 14.500a3 3 0 0 0 3 3",
  phages: "M12 3l4 2.300v4.600L12 12.200 8 9.900V5.300zM12 12.200V16M12 16l-6 5M12 16l6 5M12 16l-2 5M12 16l2 5",
  clot: "M12 3v18M4.200 7.500l15.600 9M19.800 7.500l-15.600 9M12 7.500l3.900 2.250v4.500L12 16.500l-3.900-2.250v-4.500z",
  nerve: "M13.500 2L5 13.500h6L10 22l9-12h-6z",
  sugar: "M12 3l7.800 4.500v9L12 21l-7.800-4.500v-9zM12 3v4M19.800 16.500l-3.500-2M4.200 16.500l3.500-2",
  membrane: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7.500a4.500 4.500 0 1 0 0 9a4.500 4.500 0 0 0 0-9z",
};

export const GERM_ICON: Record<Germ, string> = {
  virus: "M12 6.500a5.500 5.500 0 1 0 0 11a5.500 5.500 0 0 0 0-11zM12 6.500V2.500M12 17.500v4M6.500 12h-4M17.500 12h4M8.100 8.100L5.300 5.300M15.900 15.900l2.800 2.800M15.900 8.100l2.800-2.800M8.100 15.900l-2.800 2.800",
  bacterium: "M9.500 5.500h5a4 4 0 0 1 4 4v0a4 4 0 0 1-4 4h-5a4 4 0 0 1-4-4v0a4 4 0 0 1 4-4zM8 13.500c-2 2 1 3-1 5s0 2.500-1 3.500M10 9.500h.1M14 9.500h.1",
  fungus: "M9 11a4.500 4.500 0 1 0 0 9a4.500 4.500 0 0 0 0-9zM16 7a3.500 3.500 0 1 0 0 7a3.500 3.500 0 0 0 0-7zM10.500 3a3 3 0 1 0 0 6a3 3 0 0 0 0-6z",
  amoeba: "M7 5c3-2 5 1.500 8 1s6 1 5 5-4 2.500-4 6-3 4.500-6 3-1.500-4-5-5-3.500-8 2-10zM11.500 11a2 2 0 1 0 0 4a2 2 0 0 0 0-4z",
  parasite: "M19 4C9 3 3.500 9 4 15c.3 4 3.500 6 6 4.500S11 15 13 12s6-3 6-8zM8.500 14.500h.1",
  prion: "M5 17c-3-3 1-9 5-7s0 8 4 7 1-9 4-11 4 3 1 4-9-1-9-5 6-3 6 1M9 20h7",
};

export const ICON = {
  attack: "M12 3v4M12 17v4M3 12h4M17 12h4M12 8.500a3.500 3.500 0 1 0 0 7a3.500 3.500 0 0 0 0-7z",
  dash: "M5 5l7 7-7 7M12 5l7 7-7 7",
  menu: "M4 6.500h16M4 12h16M4 17.500h16",
  close: "M6 6l12 12M18 6L6 18",
  out: "M5 12h13M12 5.500l6.500 6.500-6.500 6.500",
  enter: "M20 12a8 8 0 1 1-8-8M20 4l-7.500 7.500M12.500 6v5.500H18",
  leave: "M10.500 4.300a8 8 0 1 0 9.200 9.200M12.500 11.500L20 4M14.500 4H20v5.500",
  blood: "M12 3c4 5 6.500 8 6.500 11.500a6.500 6.500 0 0 1-13 0C5.500 11 8 8 12 3zM9 13l3 3 3-3",
  ride: "M3 8c3-2.500 6-2.500 9 0s6 2.500 9 0M3 15.500c3-2.500 6-2.500 9 0s6 2.500 9 0",
  wake: "M12 5v14M5 12h14",
  stop: "M7.500 7.500h9v9h-9z",
  lock: "M7 10V7.500a5 5 0 0 1 10 0V10M5.500 10h13v10h-13z",
} as const;

const NS = "http://www.w3.org/2000/svg";
export function icon(d: string): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}
/** Swaps the drawing only when it changes. */
export function setIcon(svg: SVGSVGElement, d: string): void {
  const path = svg.firstElementChild as SVGPathElement;
  if (path.getAttribute("d") !== d) path.setAttribute("d", d);
}
