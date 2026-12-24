import { MITO, type OrganLook } from "./look.ts";

/** Dark plum and maroon with pale fibres. Cooler and darker than blood, so the cords are never mistaken for a vessel. */
export const spleen: OrganLook = {
  name: "Spleen",
  tissue: { a: "#4c2449", b: "#130615", density: 0.0102 },
  cell: { a: "#2f6f80", b: "#0b1c30", density: 0.026, wall: ["#0f3a4c", "#5fb0b4"], nucleus: { cyto: "#a37ae0", deep: "#4a2a96", nuc: "#2c1470", org: "#d8c0ff", rim: 0.6, wobble: 0.14 }, mito: MITO },
  vessel: ["#3e1030", "#702c50"],
  wall: ["#24081f", "#643a5a"],
  threads: {
    reticular: { color: "#58405a", band: 0 },
    stave: { color: "#6c3a60", band: 1 },
    hoop: { color: "#765c74", band: 0 },
    capsule: { color: "#73496a", band: 1 },
  },
  cells: {
    // Big eaters of the cords: rusty lumps inside are half-digested red cells.
    macrophage: { cyto: "#6e3660", deep: "#34112f", nuc: "#1e0a24", org: "#80363a", rim: 0.3, grain: 0.42, wobble: 0.44 },
    reticular: { cyto: "#7c5878", deep: "#442848", nuc: "#2a1430", org: "#9a7890", rim: 0.3, wobble: 0.34 },
    lymphocyte: { cyto: "#5a4872", deep: "#35264e", nuc: "#1c1034", org: "#5c4c74", rim: 0.1, wobble: 0.22 },
    germinal: { cyto: "#604668", deep: "#3c2448", nuc: "#24103a", org: "#80647e", rim: 0.3, wobble: 0.14 },
    oldred: { cyto: "#69202c", deep: "#3a0a18", nuc: "#3a0a18", org: "#7a2a34", rim: 0.22, grain: 0.5, wobble: 0.3 },
  },
};
