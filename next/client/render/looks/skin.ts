import { MITO, type OrganLook } from "./look.ts";

export const skin: OrganLook = {
  name: "Skin",
  tissue: { a: "#93695f", b: "#2c1622", density: 0.0108 },
  cell: { a: "#2f6f80", b: "#0b1c30", density: 0.026, wall: ["#0f3a4c", "#5fb0b4"], nucleus: { cyto: "#a37ae0", deep: "#4a2a96", nuc: "#2c1470", org: "#d8c0ff", rim: 0.6, wobble: 0.14 }, mito: MITO },
  vessel: ["#6e2a28", "#a8574c"],
  wall: ["#5a3038", "#b88474"],
  threads: { collagen: { color: "#cbab98", band: 1 }, elastin: { color: "#a9767e", band: 0 } },
  cells: {
    skincell: { cyto: "#c98f92", deep: "#7d4358", nuc: "#4d2f6e", org: "#e2b0a0", rim: 0.4, fibre: 1, spots: 0.5 },
    flatcell: { cyto: "#c7a08a", deep: "#85584f", nuc: "#5a3a5e", org: "#e0bd9a", rim: 0.4, grain: 0.9 },
    fibroblast: { cyto: "#cf9d9c", deep: "#7c4560", nuc: "#53357a", org: "#e6bba8", fibre: 0.85, spots: 0.5 },
    fatcell: { cyto: "#e2c08a", deep: "#c79a55", nuc: "#5d3b62", org: "#f0dbae", grain: 0.2, rim: 0.7, wobble: 0.12, spots: 0.35 },
    mastcell: { cyto: "#b98fae", deep: "#6d3f74", nuc: "#43285f", org: "#dcc0dd", grain: 1.3 },
  },
};
