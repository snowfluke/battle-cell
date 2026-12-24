import { MITO, type OrganLook } from "./look.ts";

/**
 * The bright, airy organ: grey-blue water, walls from slate to bone, the blood net brick red on them.
 * Kept at middle brightness so white immune cells and gold items still stand out.
 */
export const lungs: OrganLook = {
  name: "Lungs",
  tissue: { a: "#94a6b2", b: "#414c5c", density: 0.0049 },
  cell: { a: "#2f6f80", b: "#0b1c30", density: 0.026, wall: ["#0f3a4c", "#5fb0b4"], nucleus: { cyto: "#a37ae0", deep: "#4a2a96", nuc: "#2c1470", org: "#d8c0ff", rim: 0.6, wobble: 0.14 }, mito: MITO },
  vessel: ["#86332f", "#ad574c"],
  wall: ["#6d8095", "#c2b8a1"],
  // Air sacs are lined by very flat cells side by side, over a net of capillaries.
  paved: true,
  net: "#a8483a",
  threads: {
    elastin: { color: "#a08f92", band: 1 },
    fibrin: { color: "#cac7b8", band: 0 },
    mucus: { color: "#9fada8", band: 0 },
  },
  cells: {
    pneumocyte2: { cyto: "#a88688", deep: "#654c62", nuc: "#453b60", org: "#aa969a", grain: 1.05, rim: 0.4, wobble: 0.22 },
  },
};
