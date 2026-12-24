import { mesh, prune, solveFlow, spread, tree, wind, type Net, type Recipe } from "./builder.ts";

/** Placeholder: loose tissue. */
export const spleen: Recipe = {
  id: "spleen",
  seed: 74,
  inlet: [-205, 0, 26, 13],
  outlet: [205, 0, -26, 16],
  radius: 215,
  wall: 0.3,
  build(b) {
    b.boxRoom([0, 0, 0], [140, 45, 120]);
    const net: Net = { nodes: spread(6000, 44, () => [b.range(-126, 126), b.range(-34, 34), b.range(-106, 106)]), edges: [] };
    net.edges = mesh(net.nodes, 84, () => b.range(4.1, 4.7));
    const side = (s: number, n: number) => net.nodes.map((_, i) => i).filter((i) => net.nodes[i][0] * s > 40).slice(0, n);
    const inlet = tree(net, this.inlet, side(Math.sign(this.inlet[0]), 5), "artery", 7);
    const outlet = tree(net, this.outlet, side(Math.sign(this.outlet[0]), 6), "vein", 8.5);
    prune(net, [inlet, outlet]);
    solveFlow(net, inlet, outlet);
    wind(net, b.rng);
    b.net(net);
    b.scatter({ type: "skincell", tries: 5000, most: 120, r: [8, 11], gap: 2.7, at: () => [b.range(-128, 128), b.range(-34, 34), b.range(-108, 108)] });
  },
};
