import type { ItemKind } from "../../shared/items.ts";
import type { Germ } from "../../shared/rules.ts";

/**
 * Flat line icons on a 24 by 24 grid, as path data: the DOM shows them as SVG and the marker canvas draws the
 * same strings with Path2D. Stroke them; none of them needs a fill to be read.
 */
export const ITEM_ICON: Record<ItemKind, string> = {
  sickle: "M4 5c9-5 20 4 15 16-2-7-7-11-15-16z",
  acid: "M12 3c4 5 6.5 8 6.5 11.5a6.5 6.5 0 0 1-13 0C5.500 11 8 8 12 3zM9 14.500a3 3 0 0 0 3 3",
  phages: "M12 3l4 2.300v4.600L12 12.200 8 9.900V5.300zM12 12.200V16M12 16l-6 5M12 16l6 5M12 16l-2 5M12 16l2 5",
  clot: "M12 3v18M4.200 7.500l15.600 9M19.800 7.500l-15.600 9M12 7.500l3.900 2.250v4.500L12 16.500l-3.900-2.250v-4.500z",
  nerve: "M13.500 2L5 13.500h6L10 22l9-12h-6z",
  sugar: "M12 3l7.800 4.500v9L12 21l-7.800-4.500v-9zM12 3v4M19.800 16.500l-3.500-2M4.200 16.500l3.500-2",
  membrane: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7.500a4.500 4.500 0 1 0 0 9a4.500 4.500 0 0 0 0-9z",
};

/** What each trait does: drinks, divides, sprouts, closes round something, cannot be seen, turns somebody. */
export const TRAIT_ICON: Record<Germ, string> = {
  virus: "M12 3c4 5 6.500 8 6.500 11.500a6.500 6.500 0 0 1-13 0C5.500 11 8 8 12 3zM12 18v-5.500M9.300 14.700L12 12l2.700 2.700",
  bacterium: "M7 7.500a4.500 4.500 0 1 0 0 9a4.500 4.500 0 0 0 0-9zM17 7.500a4.500 4.500 0 1 0 0 9a4.500 4.500 0 0 0 0-9z",
  fungus: "M12 21V4M12 16l-6-4.500V7M12 12.500l6-4.500V4.500M9.500 4L12 3l2.500 1",
  amoeba: "M19 7.500a8.500 8.500 0 1 0 0 9M12.500 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4z",
  parasite: "M3 12c3-4.300 6-6.200 9-6.200s6 1.900 9 6.200c-3 4.300-6 6.200-9 6.200S6 16.300 3 12zM5 19.500L19 4.500",
  prion: "M4 8.500h14M14.500 5L18 8.500 14.500 12M20 15.500H6M9.500 12L6 15.500 9.500 19",
};

export const ICON = {
  attack: "M12 3v4M12 17v4M3 12h4M17 12h4M12 8.500a3.500 3.500 0 1 0 0 7a3.500 3.500 0 0 0 0-7z",
  dash: "M5 5l7 7-7 7M12 5l7 7-7 7",
  jump: "M5 13l7-7 7 7M12 6v9M6 20.5h12",
  germ: "M12 5.500a6.500 6.500 0 1 0 0 13a6.500 6.500 0 0 0 0-13zM12 5.500V2.800M17.600 8.800l2.300-1.400M17.600 15.200l2.300 1.400M12 18.500v2.700M6.400 15.200l-2.300 1.400M6.400 8.800L4.100 7.400M9.600 11.300h.1M14.400 11.300h.1",
  gear: "M4 8h6M18.500 8H20M14.200 4.800a3.200 3.200 0 1 0 0 6.400a3.200 3.200 0 0 0 0-6.400zM4 16h1.500M14 16h6M9.800 12.800a3.200 3.200 0 1 0 0 6.400a3.200 3.200 0 0 0 0-6.400z",
  friends: "M9 5a3.500 3.500 0 1 0 0 7a3.500 3.500 0 0 0 0-7zM2.500 20c0-4 2.500-6 6.500-6s6.500 2 6.500 6M16 5.500a3 3 0 0 1 0 6M18 14.500c2.300.7 3.500 2.500 3.500 5.500",
  back: "M19 12H5M11.500 5.500L5 12l6.500 6.500",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  out: "M5 12h13M12 5.500l6.500 6.500-6.500 6.500",
  enter: "M20 12a8 8 0 1 1-8-8M20 4l-7.500 7.500M12.500 6v5.500H18",
  leave: "M10.500 4.300a8 8 0 1 0 9.200 9.200M12.500 11.500L20 4M14.500 4H20v5.500",
  /** The three things that hurt. */
  white: "M12 5.500c1.600-3 5-2.400 5.200.4 2.900 0 4.200 3 2.100 5 2.100 2.200.8 5.200-2.100 5.100-.3 3-3.700 3.600-5.200.9-1.500 2.700-4.900 2.100-5.200-.9-2.900.1-4.200-2.900-2.100-5.100-2.100-2-.8-5 2.100-5 .2-2.800 3.600-3.400 5.200-.4z",
  fire: "M12 21.500c-4.200 0-6.800-2.700-6.800-6.300 0-3.400 2.400-5 3.400-8.200.6 1.700 1.400 2.600 2.500 3.100.6-2.800 1.200-5.300.2-7.600 4.300 1.800 7.500 6 7.500 11 0 4.900-2.700 8-6.800 8z",
  wake: "M12 5v14M5 12h14",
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
