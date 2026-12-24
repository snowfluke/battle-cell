import type { Germ } from "../../shared/rules.ts";

/**
 * The six colour variants of each germ (body, accent), in the order of the `tint` number on the wire, so a swatch
 * shows the colour the germ will really be.
 * ponytail: a copy of TINTS in client/render/germs-view.ts, which does not export it; import it once it does.
 */
export const TINTS: Record<Germ, readonly (readonly [string, string])[]> = {
  virus: [["#d9b98a", "#f2e0b8"], ["#c99c5e", "#efd391"], ["#96b092", "#d3e4c6"], ["#94a3c4", "#d0d9ee"], ["#c4958f", "#efd0c8"], ["#a993ba", "#dfd0e8"]],
  bacterium: [["#8fab72", "#cfc885"], ["#b39c5c", "#dcc48a"], ["#6fa192", "#aecdb0"], ["#a3a498", "#d3ceb6"], ["#b58862", "#dcb388"], ["#8592ae", "#b9c2d2"]],
  fungus: [["#6f9486", "#c4d8b6"], ["#8b8d55", "#cec88a"], ["#b08e56", "#e6ca90"], ["#858992", "#c8c8cc"], ["#a37560", "#dcb298"], ["#9492ae", "#d2cde0"]],
  amoeba: [["#c6bd9c", "#8a7d58"], ["#afc2a8", "#62805f"], ["#cfb298", "#93694f"], ["#aeb8cc", "#616c8c"], ["#c4aac2", "#7d5f82"], ["#9fc2c0", "#52807e"]],
  parasite: [["#a89cd4", "#543088"], ["#8eaed2", "#33488c"], ["#c296c0", "#722a72"], ["#8ec2b8", "#2c6c66"], ["#bfa8c4", "#6c3c6a"], ["#a4aecc", "#3c4070"]],
  prion: [["#aab0c2", "#e6e8f0"], ["#c2b494", "#f1e8cc"], ["#a37e72", "#e0c0ae"], ["#849294", "#d0dada"], ["#9c8ab2", "#ded0ee"], ["#8fa078", "#d6dec0"]],
};
