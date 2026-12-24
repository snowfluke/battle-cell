import { mesh, prune, solveFlow, spread, tree, wind, type Net, type Recipe } from "./builder.ts";
import { add, cross, dist, mix, norm, quatTo, rope, spline, sub, type P, type PR } from "./vec.ts";

const HALF: P = [140, 62, 120];
/**
 * Height of the membrane the epidermis stands on. Germs live below it: the lowest cells bulge through and can be entered from there, the
 * layers above are only seen while the needle passes. A space between those would be a maze under a ceiling, with nothing in it to find.
 */
const MEMBRANE = 35;

/**
 * The inner forearm where the mosquito bites. Living epidermis on top, two to three cells deep, over the loose dermis:
 * collagen, spindle-shaped fibroblasts and a bed of capillaries between an arteriole and a venule.
 */
export const skin: Recipe = {
  id: "skin",
  seed: 41,
  inlet: [-205, -14, 26, 13],
  outlet: [205, -14, -26, 16],
  radius: 215,
  wall: 0.3,
  build(b) {
    b.boxRoom([0, (MEMBRANE - HALF[1]) / 2, 0], [HALF[0], (MEMBRANE + HALF[1]) / 2, HALF[2]]);
    /** Underside of the epidermis: pegs of cells reach down between the tips of the dermis. */
    const under = (x: number, z: number) => 19 + 7 * Math.sin(x * 0.047 + 1.1) * Math.cos(z * 0.055) + 4 * Math.sin(x * 0.09 - z * 0.07);

    const net: Net = { nodes: spread(6000, 41, () => [b.range(-126, 126), b.range(-50, 22), b.range(-106, 106)], (p) => p[1] < under(p[0], p[2]) - 8), edges: [] };
    // 10 micrometres across: the widest a capillary gets. Inflamed skin widens them, and the bite saw to that.
    net.edges = mesh(net.nodes, 80, () => b.range(4.1, 4.7));
    const side = (s: number, n: number) => {
      const out: number[] = [];
      const order = net.nodes.map((_, i) => i).filter((i) => net.nodes[i][0] * s > HALF[0] * 0.12).sort(() => b.rng() - 0.5);
      for (const i of order) if (out.length < n && out.every((k) => dist(net.nodes[k], net.nodes[i]) > 62)) out.push(i);
      return out;
    };
    const arterial = side(-1, 5);
    const venous = side(1, 6);
    const inlet = tree(net, skin.inlet, arterial, "artery", 7);
    const outlet = tree(net, skin.outlet, venous, "vein", 8.5);
    prune(net, [inlet, outlet]);
    solveFlow(net, inlet, outlet);
    wind(net, b.rng);
    b.net(net);

    // The needle comes in at a slant and ends in the largest vein.
    const vein = net.edges.filter((e) => e.kind === "vein" && Math.abs(e.pts[0][0]) < 110).sort((p, q) => q.r1 + q.r0 - p.r1 - p.r0)[0];
    const end = vein.pts[Math.floor(vein.pts.length / 2)];
    const to: P = [end[0], end[1], end[2]];
    const from: P = [to[0] - 46, HALF[1] + 4, to[2] + 30];
    b.needle = { from, to };
    const clearOfNeedle = (p: P, r: number) => {
      const d = sub(to, from);
      const t = Math.max(0, Math.min(1, ((p[0] - from[0]) * d[0] + (p[1] - from[1]) * d[1] + (p[2] - from[2]) * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2)));
      return dist(p, mix(from, to, t)) > r + 21;
    };

    // Epidermis: cells side by side like cobbles, flatter toward the surface.
    const step = 21.5;
    for (let layer = 0; layer < 3; layer++) {
      const flat = [10.6, 9.4, 7.8][layer];
      for (let i = -7; i <= 7; i++) {
        for (let k = -6; k <= 6; k++) {
          const x = (i + (k % 2) * 0.5 + (layer % 2) * 0.5) * step + b.range(-1.2, 1.2);
          const z = (k + (layer % 2) * 0.4) * step * 0.9 + b.range(-1.2, 1.2);
          if (Math.abs(x) > HALF[0] - 8 || Math.abs(z) > HALF[2] - 8) continue;
          const y = under(x, z) + 11.5 + layer * 18.5 - (layer === 2 ? 2 : 0);
          if (y - flat > HALF[1] - 1) continue;
          const p: P = [x, y, z];
          if (!clearOfNeedle(p, 11)) continue;
          b.cell({ type: layer === 2 ? "flatcell" : "skincell", p, r: [10.4, flat, 9.6], q: quatTo([b.range(-0.12, 0.12), b.range(-0.1, 0.1), 1], b.range(-0.1, 0.1)), box: true, enter: y - flat < MEMBRANE - 2.5 });
        }
      }
    }

    // Dermis.
    const low = () => {
      const x = b.range(-HALF[0] + 9, HALF[0] - 9);
      const z = b.range(-HALF[2] + 9, HALF[2] - 9);
      return [x, b.range(-HALF[1] + 9, under(x, z) - 12), z] as P;
    };
    const dermis = (r: number) => () => {
      for (;;) {
        const p = low();
        if (clearOfNeedle(p, r)) return p;
      }
    };
    // Fibroblasts lie along the collagen, which runs mostly sideways.
    for (let i = 0; i < 900 && b.cells.filter((c) => c.type === "fibroblast").length < 38; i++) {
      const p = dermis(12)();
      const dir = norm([b.range(-1, 1), b.range(-0.25, 0.25), b.range(-1, 1)]);
      const long = b.range(17, 24);
      const spots = [-0.62, 0, 0.62].map((t) => add(p, dir, t * long));
      if (!spots.every((s, n) => b.free(s, n === 1 ? 8.4 : 6, 2.6, 2.6)) || Math.abs(p[1] + dir[1] * long) > HALF[1] - 4) continue;
      b.cell({ type: "fibroblast", p, r: [8.4, 7.8, long], q: quatTo(dir, b.range(0, 3)), n: [0, 0, b.range(-0.2, 0.2), 0.4] });
    }
    b.scatter({ type: "fatcell", tries: 500, most: 9, r: [15, 19], gap: 3, at: () => { const p = dermis(19)(); return [p[0], b.range(-HALF[1] + 20, -30), p[2]]; }, shape: () => ({ n: [0.62, -0.5, 0.3, 0.2] }) });
    b.scatter({ type: "mastcell", tries: 5000, most: 46, r: [7.8, 9], gap: 2.7, at: dermis(9) });

    // Collagen: wavy ropes, mostly level. Elastin: thin threads in every direction.
    for (let i = 0; i < 210; i++) {
      const a = low();
      const dir = norm([b.range(-1, 1), b.range(-0.18, 0.18), b.range(-1, 1)]);
      const side1 = norm(cross(dir, [0, 1, 0]));
      const pts: PR[] = [];
      const wave = b.range(2, 6);
      const l = b.range(50, 130);
      const thick = b.range(0.35, 1.5);
      for (let s = 0; s <= 14; s++) {
        const t = s / 14;
        const p = add(add(a, dir, (t - 0.5) * l), side1, Math.sin(t * 9 + i) * wave);
        // Thin out slowly towards both ends, or the last bit looks like a folded strip.
        pts.push([p[0], p[1] + Math.cos(t * 8 + i) * wave * 0.4, p[2], 0.02 + thick * Math.sin(Math.PI * t) ** 0.65]);
      }
      if (pts.every((p) => Math.abs(p[0]) < HALF[0] && Math.abs(p[2]) < HALF[2] && p[1] > -HALF[1] && p[1] < under(p[0], p[2]) + 2)) {
        if (thick > 0.7) for (const s of rope(spline(pts, 3.4), 3, 18)) b.strands.push({ type: "collagen", pts: s });
        else b.strands.push({ type: "elastin", pts: spline(pts, 5) });
      }
    }
  },
};
