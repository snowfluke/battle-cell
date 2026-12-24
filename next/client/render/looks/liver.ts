import { MITO, type OrganLook } from "./look.ts";

/** Warm brown and ochre, the colour of the organ itself. Everything stays well below the gold of the item bubbles. */
export const liver: OrganLook = {
  name: "Liver",
  tissue: { a: "#76502c", b: "#1d0e07", density: 0.0102 },
  cell: { a: "#2f6f80", b: "#0b1c30", density: 0.026, wall: ["#0f3a4c", "#5fb0b4"], nucleus: { cyto: "#a37ae0", deep: "#4a2a96", nuc: "#2c1470", org: "#d8c0ff", rim: 0.6, wobble: 0.14 }, mito: MITO },
  vessel: ["#4e2016", "#8c4a32"],
  wall: ["#32200f", "#6e5030"],
  threads: {
    canaliculus: { color: "#4a4c1e", band: 0 },
    reticulin: { color: "#714630", band: 0 },
    collagen: { color: "#97795a", band: 1 },
  },
  cells: {
    hepatocyte: { cyto: "#99663a", deep: "#56301a", nuc: "#3b1c26", org: "#a9773f", rim: 0.34, grain: 1.3, wobble: 0.12 },
    fattyhep: { cyto: "#a88552", deep: "#6b4824", nuc: "#43222a", org: "#bfa474", rim: 0.36, grain: 0.34, wobble: 0.12 },
    cholangio: { cyto: "#77702f", deep: "#3e3a18", nuc: "#2a1a14", org: "#8f8a4a", rim: 0.3, wobble: 0.08 },
  },
};
