import { MITO, type OrganLook } from "./look.ts";

/**
 * The dark organ: slate and indigo with bone for nuclei and myelin. Violet is kept greyed and blue kept deep, because
 * bright violet means an immune cell and bright blue a teammate.
 */
export const brain: OrganLook = {
  name: "Brain",
  tissue: { a: "#465070", b: "#0d0f1c", density: 0.0092 },
  cell: { a: "#2f6f80", b: "#0b1c30", density: 0.026, wall: ["#0f3a4c", "#5fb0b4"], nucleus: { cyto: "#a37ae0", deep: "#4a2a96", nuc: "#2c1470", org: "#d8c0ff", rim: 0.6, wobble: 0.14 }, mito: MITO },
  vessel: ["#5c222c", "#8e3f45"],
  wall: ["#181a2c", "#3b3e5c"],
  // The cut faces of fibres packed tight: what the edge of real neuropil looks like.
  paved: true,
  threads: {
    twig: { color: "#5f668c", band: 0, pulse: "#c9b98a" },
    glia: { color: "#776a7a", band: 1 },
    axon: { color: "#8f8676", band: 1, pulse: "#ffe9b0" },
    canopy: { color: "#5e6789", band: 0 },
    root: { color: "#4c5072", band: 1 },
  },
  cells: {
    neuron: { cyto: "#656c8f", deep: "#303356", nuc: "#857e72", org: "#53577c", rim: 0.55, grain: 0.95, wobble: 0.22, nucleolus: false },
    dendrite: { cyto: "#565d80", deep: "#282b48", nuc: "#282b48", org: "#3f4468", rim: 0.6, grain: 0.7, wobble: 0.1 },
    astrocyte: { cyto: "#6a5d6c", deep: "#30273c", nuc: "#766d66", org: "#63546a", rim: 0.45, wobble: 0.42 },
    endfoot: { cyto: "#625667", deep: "#352c42", nuc: "#352c42", org: "#685b6c", rim: 0.4, wobble: 0.3 },
    myelin: { cyto: "#9a9180", deep: "#625a50", nuc: "#625a50", org: "#968e7e", rim: 0.45, grain: 0.35, wobble: 0.05, spots: 0.12, gloss: 0.6 },
  },
};
