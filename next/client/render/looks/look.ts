import type { CellLook } from "../cells-view.ts";

/** The light in one place: haze above, haze below, and how thick it is. */
export interface Air {
  a: string;
  b: string;
  density: number;
}
export interface OrganLook {
  name: string;
  tissue: Air;
  /** Inside this organ's cells. */
  cell: Air & { wall: [string, string]; nucleus: CellLook; mito: CellLook };
  vessel: [string, string];
  /** The lining seen from inside this organ's vessels, when it differs from the usual red. */
  lining?: [string, string];
  wall: [string, string];
  /** The edge is a pavement of flat cells instead of felted fibres. */
  paved?: boolean;
  threads: Record<string, { color: string; band: number }>;
  cells: Record<string, CellLook>;
}

export const BLOOD: Record<"small" | "trunk", Air> = {
  small: { a: "#9a2a1c", b: "#30060c", density: 0.0165 },
  trunk: { a: "#7e1a12", b: "#1d0208", density: 0.0115 },
};
/** Vessel lining seen from inside. */
export const LINING: [string, string] = ["#7d1f1c", "#d8674f"];

/** Mitochondria look the same everywhere. */
export const MITO: CellLook = { cyto: "#ff9a4a", deep: "#b3401c", nuc: "#7a2408", org: "#ffd9a0", rim: 0.6, wobble: 0.22, grain: 0.5 };
