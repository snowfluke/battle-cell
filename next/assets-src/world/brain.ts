import { mesh, prune, solveFlow, spread, tree, wind, type Builder, type Net, type Recipe } from "./builder.ts";
import { add, cross, dist, dot, len, mix, norm, quatTo, sub, xyz, type P, type PR } from "./vec.ts";

/**
 * Grey matter of the cortex, thinned until a germ can swim in it. Pyramidal neurons all stand the same way up, like trees:
 * a trunk (the apical dendrite) to the surface, roots (basal dendrites) at the foot, and an axon that drops into the white
 * matter below, where bundles of myelinated axons run like cables. Astrocytes hold the capillaries with their feet.
 * Everything thick enough to look solid is solid: it is built of long cells that overlap end to end.
 */

/** The free space: balls that melt into each other, so the edge of the organ is rounded and never a box. */
const DOMES: PR[] = [
  [-94, 4, -54, 68],
  [-96, -6, 54, 68],
  [-34, -12, -52, 76],
  [-30, 12, 54, 74],
  [28, 14, -54, 74],
  [34, -12, 52, 76],
  [95, -4, -54, 68],
  [93, 8, 54, 68],
  [-6, 0, 0, 84],
  [88, 0, 0, 72],
  [-88, 0, 0, 72],
];
/** Open water among the branches, where you can see across and fight. */
const CLEARINGS: PR[] = [
  [-62, 14, 8, 27],
  [48, 6, -34, 29],
  [66, 22, 52, 25],
  [-20, -16, -70, 24],
];
const UP: P = [0, 1, 0];

/** How far inside the free space a point is. */
const inside = (p: P): number => Math.max(...DOMES.map(([x, y, z, r]) => r - dist(p, [x, y, z])));
const open = (p: P, r: number): boolean => CLEARINGS.every(([x, y, z, c]) => dist(p, [x, y, z]) > c + r);

/** What is already standing, as balls, so branches of different cells leave each other a way through. */
interface Ball {
  p: P;
  r: number;
  owner: number;
}

class Forest {
  private readonly balls: Ball[] = [];
  constructor(private readonly b: Builder) {}

  take(p: P, r: number, owner: number): void {
    this.balls.push({ p, r, owner });
  }
  /** True when a ball of radius r at p keeps a germ's width from everything that is not `owner`'s. */
  free(p: P, r: number, owner: number, gap = 3): boolean {
    return this.balls.every((o) => o.owner === owner || dist(o.p, p) > o.r + r + gap) && this.b.vessel(p) > Math.min(7.5, r + 1);
  }

  /** A thick branch: a chain of long cells. Returns where it got to and which way it was heading. */
  limb(o: { type: string; from: P; dir: P; r0: number; r1: number; long: number; wander: number; pull: P; owner: number }): { p: P; dir: P; r: number } {
    let at = o.from;
    let dir = norm(o.dir);
    let gone = 0;
    let r = o.r0;
    while (gone < o.long) {
      r = o.r0 + (o.r1 - o.r0) * (gone / o.long);
      const half = r * 3.3;
      let placed = false;
      // Turn aside from whatever is in the way; give up after a few tries.
      for (let k = 0; k < 7 && !placed; k++) {
        const next = k === 0 ? norm(add(add(dir, this.b.unit(), o.wander), o.pull, 0.3)) : norm(add(dir, this.b.unit(), 0.3 + k * 0.2));
        const c = add(at, next, half * 0.6);
        const probe = [c, add(c, next, half * 0.65)];
        if (!probe.every((p) => inside(p) > -4 && open(p, r) && this.free(p, r, o.owner))) continue;
        this.b.cell({ type: o.type, p: c, r: [r, r, half], q: quatTo(next, this.b.range(0, 6)), n: [0, 0, 0, 0], enter: false });
        for (const p of [add(c, next, -half * 0.55), ...probe]) this.take(p, r, o.owner);
        at = add(at, next, half * 1.15);
        gone += half * 1.15;
        dir = next;
        placed = true;
      }
      if (!placed) break;
    }
    return { p: at, dir, r };
  }

  /** A fine branch: only looked at, swimmers push through. Crooked and nearly even, so it never reads as a thorn. */
  twig(type: string, from: P, dir: P, long: number, thick: number, wander = 0.55): void {
    let p = from;
    let d = norm(dir);
    const pts: PR[] = [[...p, thick]];
    for (let i = 1; i <= 4; i++) {
      d = norm(add(d, this.b.unit(), wander));
      p = add(p, d, long / 4);
      if (inside(p) < -5 || this.b.vessel(p) < 1) break;
      pts.push([...p, i === 4 ? 0.1 : thick * (1 - 0.1 * i)]);
    }
    // Raw points: the mesher rounds the corners.
    if (pts.length > 2) this.b.strands.push({ type, pts });
  }
  /** The spray at the end of a thick branch. */
  spray(type: string, at: { p: P; dir: P; r: number }, many: number): void {
    const back = add(at.p, at.dir, -at.r);
    for (let i = 0; i < many; i++) this.twig(type, back, add(at.dir, this.b.unit(), 1.1), this.b.range(10, 20), Math.min(0.54, at.r * 0.3));
  }
}

export const brain: Recipe = {
  id: "brain",
  seed: 52,
  inlet: [-205, 0, 26, 13],
  outlet: [205, 0, -26, 16],
  radius: 215,
  wall: 1.5,
  build(b) {
    for (const [x, y, z, r] of DOMES) b.rooms.push({ c: [x, y, z], r, planes: [] });

    // ---- Capillaries: few, tight, and all the way through. ----
    const net: Net = {
      nodes: spread(9000, 66, () => [b.range(-134, 134), b.range(-48, 54), b.range(-100, 100)], (p) => inside(p) > 22 && open(p, 4)),
      edges: [],
    };
    net.edges = mesh(net.nodes, 118, () => b.range(4.1, 4.4));
    const side = (s: number, n: number) => {
      const out: number[] = [];
      const order = net.nodes.map((_, i) => i).filter((i) => net.nodes[i][0] * s > 45).sort(() => b.rng() - 0.5);
      for (const i of order) if (out.length < n && out.every((k) => dist(net.nodes[k], net.nodes[i]) > 66)) out.push(i);
      return out;
    };
    const arterial = side(-1, 4);
    const venous = side(1, 4);
    const inlet = tree(net, this.inlet, arterial, "artery", 6.2);
    const outlet = tree(net, this.outlet, venous, "vein", 7.4);
    prune(net, [inlet, outlet]);
    solveFlow(net, inlet, outlet, 6, 22);
    wind(net, b.rng, 0.8);
    b.net(net);
    const capillaries = net.edges.filter((e) => e.kind === "capillary");

    const forest = new Forest(b);
    let owner = 0;

    // ---- Neurons. The first is a giant one, the landmark you find your way by. ----
    interface Neuron {
      p: P;
      r: number;
      long: number;
      id: number;
    }
    const neurons: Neuron[] = [];
    const settle = (p: P, r: number, long: number): boolean => {
      const id = ++owner;
      const top = add(p, UP, long * 0.5);
      const foot = add(p, UP, -long * 0.5);
      if (![p, top, foot].every((q) => inside(q) > r * 0.6 && open(q, r * 0.6) && forest.free(q, r, id, 6.5))) return false;
      for (const q of [p, top, foot]) forest.take(q, r, id);
      const lean = norm(add(UP, b.unit(), 0.16));
      // Pear shaped: a broad body and a narrower neck where the trunk leaves it.
      b.cell({ type: "neuron", p, r: [r, r * b.range(0.92, 1), long], q: quatTo(lean, b.range(0, 6)), n: [b.range(-0.2, 0.2), b.range(-0.2, 0.2), -0.2, 0.45] });
      neurons.push({ p, r, long, id });
      return true;
    };
    settle([4, -14, 6], 15.5, 21);
    for (let i = 0; i < 4000 && neurons.length < 52; i++) {
      const r = b.range(9.4, 12);
      settle([b.range(-140, 140), b.range(-40, 36), b.range(-108, 108)], r, r * b.range(1.22, 1.4));
    }

    // Trunks first: they give the forest its grain, so they get the room they want.
    neurons.forEach((c, i) => {
      const giant = i === 0;
      const from = add(c.p, UP, c.long * 0.72);
      // The neck.
      b.cell({ type: "dendrite", p: add(c.p, UP, c.long * 0.9), r: [c.r * 0.46, c.r * 0.46, c.r * 0.8], q: quatTo(UP), n: [0, 0, 0, 0], enter: false });
      const reach = giant ? 80 : b.range(24, 62);
      const end = forest.limb({ type: "dendrite", from, dir: UP, r0: giant ? 6.4 : b.range(3.3, 4.2), r1: giant ? 3.2 : 2.2, long: reach, wander: 0.3, pull: UP, owner: c.id });
      for (let k = 0; k < (giant || i % 2 === 0 ? 2 : 1); k++) {
        const dir = norm([b.range(-1, 1), b.range(0.3, 0.9), b.range(-1, 1)]);
        const tuft = forest.limb({ type: "dendrite", from: end.p, dir, r0: Math.max(2, end.r * 0.85), r1: 1.9, long: b.range(9, 22), wander: 0.45, pull: UP, owner: c.id });
        forest.spray("twig", tuft, 3);
      }
      // Side shoots off the trunk.
      for (let k = 0; k < 3; k++) {
        const y = b.range(4, Math.max(6, end.p[1] - from[1]));
        forest.twig("twig", add(from, UP, y), [b.range(-1, 1), b.range(-0.1, 0.6), b.range(-1, 1)], b.range(12, 24), 0.54);
      }
    });
    neurons.forEach((c, i) => {
      const turn = b.range(0, 6.28);
      const roots = i === 0 ? 4 : 2;
      for (let k = 0; k < roots; k++) {
        const a = turn + (k / roots) * 6.28;
        const dir = norm([Math.cos(a), b.range(-0.75, -0.15), Math.sin(a)]);
        const from = add(add(c.p, dir, c.r * 0.7), UP, -c.long * 0.35);
        const end = forest.limb({ type: "dendrite", from, dir, r0: i === 0 ? 4.2 : b.range(2.5, 3.2), r1: 1.9, long: b.range(14, 30), wander: 0.4, pull: [0, -0.3, 0], owner: c.id });
        forest.spray("twig", end, 2);
      }
      // The axon: thin, straight down to the white matter and then away with it.
      const pts: PR[] = [[...add(c.p, UP, -c.long * 0.8), 1]];
      const floor = b.range(-66, -52);
      let p = add(c.p, UP, -c.long * 0.8);
      const way = c.p[0] > 0 ? 1 : -1;
      for (let k = 0; k < 7; k++) {
        const deep = p[1] > floor;
        p = add(p, norm(deep ? [b.range(-0.3, 0.3), -1, b.range(-0.3, 0.3)] : [way, b.range(-0.1, 0.1), b.range(-0.3, 0.3)]), 13);
        if (inside(p) < -4 || b.vessel(p) < 1.5) break;
        pts.push([...p, 0.55]);
      }
      if (pts.length > 2) b.strands.push({ type: "axon", pts });
    });

    // ---- White matter: two crossing bundles of myelinated axons, each a string of long beads. ----
    const cable = (start: P, dir: P, many: number, phase: number) => {
      const id = ++owner;
      const acrossway = norm(cross(dir, UP));
      const at = (s: number): P => add(add(add(start, dir, s), acrossway, Math.sin(s * 0.028 + phase) * 9), UP, Math.sin(s * 0.041 + phase * 2) * 4);
      const core: PR[] = [];
      for (let i = 0; i < many; i++) {
        const s = i * 20.2 + phase * 3;
        const from = at(s);
        const to = at(s + 18.8);
        const mid = mix(from, to, 0.5);
        const ok = [from, mid, to].every((p) => inside(p) > -3 && open(p, 3) && forest.free(p, 3.2, id, 2.8));
        if (ok) {
          b.cell({ type: "myelin", p: mid, r: [2.9, 2.9, 9.6], q: quatTo(sub(to, from), 0.785), box: true, n: [0, 0, 0, 0], enter: false });
          for (const p of [from, mid, to]) forest.take(p, 3.2, id);
        }
        if (inside(mid) > -6 && b.vessel(mid) > 2) core.push([...from, 1.5]);
      }
      if (core.length > 3) b.strands.push({ type: "axon", pts: core });
    };
    for (let i = 0; i < 9; i++) cable([-150, -56 - (i % 3) * 9, 12 + Math.floor(i / 3) * 19 + (i % 3) * 5], [1, 0, 0], 16, i * 1.7);
    for (let i = 0; i < 6; i++) cable([-66 + Math.floor(i / 2) * 18, -46 - (i % 2) * 11, -116], [0, 0, 1], 9, i * 2.3);

    // ---- Astrocytes: stars whose arms end in flat feet on the capillaries. ----
    const onVessel = capillaries.flatMap((e) => e.pts.filter((_, i) => i % 3 === 1));
    let stars = 0;
    for (let i = 0; i < 5000 && stars < 32; i++) {
      const r = b.range(8.5, 9.5);
      const p: P = [b.range(-140, 140), b.range(-36, 62), b.range(-108, 108)];
      const id = ++owner;
      if (inside(p) < r || !open(p, r) || !forest.free(p, r, id, 5)) continue;
      // Only where there is a vessel within reach.
      const near = onVessel.filter((q) => dist(xyz(q), p) < 46).sort((x, y) => dist(xyz(x), p) - dist(xyz(y), p));
      if (near.length === 0 && i < 3500) continue;
      stars++;
      forest.take(p, r, id);
      b.cell({ type: "astrocyte", p, r: [r, r * b.range(0.92, 1), r * b.range(0.92, 1)], q: quatTo(b.unit()), n: [0, 0, 0, 0.44] });
      for (let k = 0; k < 7; k++) {
        const dir = b.unit();
        const out = b.range(14, 22);
        const fork = add(p, dir, r + out * 0.6);
        forest.twig("glia", add(p, dir, r * 0.85), dir, out, 0.54, 0.65);
        for (let j = 0; j < 2; j++) forest.twig("glia", fork, add(dir, b.unit(), 1.2), b.range(8, 15), 0.3);
      }
      const feet: P[] = [];
      for (const q of near) {
        if (feet.length >= 3) break;
        const centre = xyz(q);
        if (feet.some((f) => dist(f, centre) < 16)) continue;
        const out = norm(add(norm(sub(p, centre)), b.unit(), 0.5));
        const foot = add(centre, out, q[3] + 0.3);
        if (len(sub(foot, p)) < r + 3) continue;
        feet.push(centre);
        b.cell({ type: "endfoot", p: foot, r: [4.4, 4.4, 1.1], q: quatTo(out, b.range(0, 6)), n: [0, 0, 0, 0], enter: false });
        const bend = add(mix(p, foot, 0.35), b.unit(), 8);
        const turn = add(mix(p, foot, 0.72), b.unit(), 6);
        b.strands.push({ type: "glia", pts: [[...add(p, norm(sub(foot, p)), r * 0.85), 1.1], [...bend, 0.6], [...turn, 0.55], [...add(foot, out, 0.5), 1.3]] });
      }
    }

    // ---- The neuropil: fine fibres everywhere else, denser than anywhere in the body. ----
    for (let i = 0, n = 0; i < 4000 && n < 300; i++) {
      const p: P = [b.range(-158, 158), b.range(-70, 62), b.range(-122, 122)];
      if (inside(p) < -2 || !open(p, 3) || b.vessel(p) < 3) continue;
      n++;
      forest.twig("twig", p, b.unit(), b.range(10, 24), b.range(0.24, 0.54), 0.65);
    }
    // The top layer: hardly any cells, only long fibres lying flat. It tells you which way is up.
    for (let i = 0, n = 0; i < 3000 && n < 80; i++) {
      let p: P = [b.range(-145, 145), b.range(48, 84), b.range(-112, 112)];
      if (inside(p) < 1) continue;
      let d = norm([b.range(-1, 1), 0, b.range(-1, 1)]);
      const pts: PR[] = [[...p, 0.08]];
      for (let k = 1; k <= 6; k++) {
        d = norm(add(d, b.unit(), 0.75));
        d = norm([d[0], d[1] * 0.45, d[2]]);
        p = add(p, d, 8);
        if (inside(p) < -2) break;
        pts.push([...p, k === 6 ? 0.06 : n % 4 === 0 ? 0.42 : 0.22]);
      }
      if (pts.length < 4 || pts.some((q) => b.vessel(xyz(q)) < 1.5)) continue;
      n++;
      b.strands.push({ type: "canopy", pts });
    }
    // Branches that run on into the edge, so the forest goes further than you can swim.
    for (let i = 0, n = 0; i < 20000 && n < 150; i++) {
      const p: P = [b.range(-165, 165), b.range(-90, 90), b.range(-130, 130)];
      const d = inside(p);
      if (d < 0 || d > 3) continue;
      n++;
      const out = norm([0, 1, 2].map((k) => inside(add(p, [k === 0 ? -1 : 0, k === 1 ? -1 : 0, k === 2 ? -1 : 0])) - inside(add(p, [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]))) as P);
      // Start beyond the wall and grow inward.
      const inward: P = [-out[0], -out[1], -out[2]];
      const side1 = norm(cross(out, dot(out, UP) > 0.9 ? [1, 0, 0] : UP));
      forest.twig("root", add(p, out, 4), add(inward, side1, b.range(-1.6, 1.6)), b.range(14, 30), b.range(0.4, 0.54), 0.55);
    }
  },
};
