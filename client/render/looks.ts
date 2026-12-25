import type { CellLook } from "./cells-view.ts";

/** What a cell looks like from outside, by its type. Its dark core and its soft edge are the same everywhere: those say that one can go in. */
export const CELL_LOOKS: Record<string, CellLook> = {
  keratinocyte: { cyto: "#d9ab8c", deep: "#8f5b46", nuc: "#5a2f30", org: "#e6c3a6", rim: 0.4, grain: 0.8, wobble: 0.12 },
  neuron: { cyto: "#a79ac0", deep: "#54486f", nuc: "#857e92", org: "#c6bbd8", rim: 0.55, grain: 0.95, wobble: 0.2 },
  astrocyte: { cyto: "#b08fa6", deep: "#5e4358", nuc: "#766d76", org: "#caa9c0", rim: 0.45, wobble: 0.34 },
  taste: { cyto: "#d98b84", deep: "#8b4144", nuc: "#5c2832", org: "#eaa9a0", rim: 0.45, wobble: 0.14 },
  pneumocyte: { cyto: "#e8b3ad", deep: "#a0605f", nuc: "#6a3640", org: "#f3cdc6", rim: 0.5, wobble: 0.2 },
  cardiomyocyte: { cyto: "#c4504a", deep: "#701a20", nuc: "#3d1118", org: "#dc7a6a", rim: 0.4, grain: 1.2, wobble: 0.1 },
  hepatocyte: { cyto: "#a8653f", deep: "#5f3020", nuc: "#3b1c26", org: "#bf8352", rim: 0.34, grain: 1.3, wobble: 0.12 },
  chief: { cyto: "#dd9a78", deep: "#8f4d36", nuc: "#542820", org: "#efb892", rim: 0.45, wobble: 0.18 },
  lymph: { cyto: "#a98bb8", deep: "#533c68", nuc: "#2f2042", org: "#c0a4cc", rim: 0.4, wobble: 0.16 },
  tubular: { cyto: "#c48468", deep: "#73402f", nuc: "#4a2520", org: "#d9a384", rim: 0.36, grain: 1.1, wobble: 0.1 },
  enterocyte: { cyto: "#eba598", deep: "#a1564f", nuc: "#642f34", org: "#f7c3b4", rim: 0.45, wobble: 0.14 },
  goblet: { cyto: "#dcb59e", deep: "#93634f", nuc: "#5c3630", org: "#efd3bd", rim: 0.5, grain: 0.4, wobble: 0.16 },
  umbrella: { cyto: "#e2c39a", deep: "#97724a", nuc: "#5c4028", org: "#f0d9b4", rim: 0.45, wobble: 0.16 },
  myocyte: { cyto: "#c06055", deep: "#6d2224", nuc: "#40141a", org: "#d8857a", rim: 0.4, grain: 0.8, fibre: 0.4, wobble: 0.12 },
  osteoblast: { cyto: "#d8c7a4", deep: "#8a7756", nuc: "#544632", org: "#ecdfc2", rim: 0.4, wobble: 0.18 },
  stem: { cyto: "#b8605c", deep: "#631f28", nuc: "#351018", org: "#d28a80", rim: 0.45, wobble: 0.16 },
  fibroblast: { cyto: "#d49c90", deep: "#84504a", nuc: "#532c30", org: "#e6bcae", rim: 0.45, fibre: 0.35, wobble: 0.24 },
};
