import { prune, solveFlow, type Builder, type Edge, type Net, type Recipe } from "./builder.ts";
import { add, cross, dist, mix, norm, quatTo, rope, spline, sub, type P, type PR } from "./vec.ts";

/**
 * The spleen, the blood filter. Red pulp: cords, a loose net of reticular fibres with macrophages and worn-out red
 * cells caught in it, crossed by venous sinuses whose walls are long stave cells held by hoops, with slits between.
 * White pulp: one dense round follicle of small lymphocytes around its central arteriole, in the middle, with a few
 * ways in. Arterioles end in bunches, like the bristles of a brush.
 */

/** The outline is several balls run together, so the edge is lumpy and never a box: x, y, z, radius. */
const LOBES: PR[] = [
  [0, 0, 0, 84], [-82, 4, 30, 70], [-76, -6, -46, 68], [78, 8, 42, 72], [84, -6, -36, 74], [6, 10, 74, 56], [-4, -10, -74, 56],
];
const DEEP = 58;
const FOLLICLE: P = [-6, 2, 4];
const FOLLICLE_R = 25.5;
/** A sinus is ribbed where its hoops hold it: this far from one hoop to the next. */
const HOOP = 11;

/** How far a point is inside the outline. Negative outside. */
const depth = (p: P): number => Math.min(DEEP - Math.abs(p[1]), Math.max(...LOBES.map((l) => l[3] - dist(p, [l[0], l[1], l[2]]))));

/** A vessel between two places. `rib` pinches it at every hoop. */
function course(a: P, b: P, r0: number, r1: number, wander: number, rib: number, phase: number): PR[] {
  const length = dist(a, b);
  const dir = norm(sub(b, a));
  const side = norm(cross(dir, Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const up = cross(side, dir);
  const n = Math.max(3, Math.ceil(length / (rib > 0 ? HOOP / 3 : 5.5)));
  return Array.from({ length: n + 1 }, (_, i): PR => {
    const t = i / n;
    const bow = Math.sin(Math.PI * t);
    const p = add(add(mix(a, b, t), side, wander * bow * Math.sin(t * 5.3 + phase)), up, wander * bow * Math.cos(t * 3.7 + phase * 1.7));
    return [...p, r0 + (r1 - r0) * t - rib * bow * Math.max(0, Math.cos((t * length * Math.PI * 2) / HOOP)) ** 2];
  });
}

/** The blood's way through. Returns the middle lines of the sinuses, for their walls, and of the bristle arterioles. */
function vessels(b: Builder, inlet: PR, outlet: PR): { sinuses: PR[][]; bristles: PR[][] } {
  const net: Net = { nodes: [], edges: [] };
  const lines: { edge: Edge; from: number; pts: PR[]; sinus: boolean; bristle: boolean }[] = [];
  const node = (x: number, y: number, z: number): number => net.nodes.push([x, y, z]) - 1;
  const link = (a: number, z: number, kind: Edge["kind"], r0: number, r1: number, wander = 0, what: "sinus" | "bristle" | "" = ""): void => {
    const edge: Edge = { a, b: z, r0, r1, kind, pts: [], speed: 0 };
    net.edges.push(edge);
    const pts = course(net.nodes[a], net.nodes[z], r0, r1, wander, what === "sinus" ? 1.3 : 0, b.range(0, 6.3));
    lines.push({ edge, from: a, pts, sinus: what === "sinus", bristle: what === "bristle" });
  };

  const root = node(inlet[0], inlet[1], inlet[2]);
  const hilum = node(-148, 0, 14);
  link(root, hilum, "artery", inlet[3], 9.5);

  // The central arteriole runs through the middle of the follicle.
  const c1 = node(-100, 0, 8);
  const c2 = node(-52, 2, 4);
  const mid = node(...FOLLICLE);
  const c3 = node(40, 2, 2);
  const brushC = node(52, 1, 0);
  link(hilum, c1, "artery", 8, 6.5, 3);
  link(c1, c2, "artery", 6.5, 5.6, 2);
  link(c2, mid, "artery", 5.4, 5);
  link(mid, c3, "artery", 5, 4.8);
  link(c3, brushC, "artery", 4.8, 4.6);
  const u1 = node(-118, 22, -26);
  const brushU = node(-86, 24, -50);
  link(hilum, u1, "artery", 7, 5.8, 3);
  link(u1, brushU, "artery", 5.8, 5, 2);
  const l1 = node(-118, -20, 42);
  const brushL = node(-88, -22, 60);
  link(hilum, l1, "artery", 7, 5.8, 3);
  link(l1, brushL, "artery", 5.8, 5, 2);

  // Six long sinuses around the follicle: start, two places along the way, end.
  const lane = (y: number, z: number, from: number, to: number): number[] => {
    const at = [from, 20, 60, to].map((x) => node(x + b.range(-4, 4), y + b.range(-5, 5), z + b.range(-5, 5)));
    for (let i = 0; i < 3; i++) link(at[i], at[i + 1], "vein", 7.4, 7.4, 3.5, "sinus");
    return at;
  };
  const s0 = lane(25, -48, -40, 104);
  const s1 = lane(27, 45, -40, 104);
  const s2 = lane(-2, -86, -42, 92);
  const s3 = lane(0, 88, -36, 92);
  const s4 = lane(-30, -38, -42, 104);
  const s5 = lane(-28, 42, -40, 104);
  const across = (a: number, z: number) => link(a, z, "vein", 6, 6, 2, "sinus");
  across(s0[1], s2[1]);
  across(s1[1], s3[1]);
  across(s0[2], s4[2]);
  across(s1[1], s5[1]);
  across(s4[2], s5[2]);
  across(s2[2], s0[2]);
  across(s3[2], s5[2]);

  // The brushes: fine arterioles side by side, each ending in a sinus.
  const bristle = (from: number, to: number) => link(from, to, "capillary", 4.4, 4.2, 4, "bristle");
  for (const to of [s0[0], s2[0], s4[0], s0[1]]) bristle(brushU, to);
  for (const to of [s1[0], s3[0], s5[0], s1[1]]) bristle(brushL, to);
  for (const to of [s0[2], s1[2], s4[2], s5[2]]) bristle(brushC, to);

  // Sinuses run together into two collecting veins.
  const v1 = node(124, 6, -30);
  const v2 = node(124, -6, 30);
  const v = node(150, 0, -12);
  for (const s of [s0, s2, s4]) link(s[3], v1, "vein", 6.6, 8, 2);
  for (const s of [s1, s3, s5]) link(s[3], v2, "vein", 6.6, 8, 2);
  link(v1, v, "vein", 10, 12);
  link(v2, v, "vein", 10, 12);
  const end = node(outlet[0], outlet[1], outlet[2]);
  link(v, end, "vein", 14, outlet[3]);

  prune(net, [root, end]);
  solveFlow(net, root, end, 6, 21);
  const found = { sinuses: [] as PR[][], bristles: [] as PR[][] };
  for (const l of lines) {
    if (!net.edges.includes(l.edge)) continue;
    l.edge.pts = l.edge.a === l.from ? l.pts : [...l.pts].reverse();
    if (l.sinus) found.sinuses.push(l.pts);
    if (l.bristle) found.bristles.push(l.pts);
  }
  b.net(net);
  return found;
}

/** A frame around a line: at point i, the direction of travel and two directions across it. */
function frameAt(line: PR[], i: number): { dir: P; side: P; up: P } {
  const a = line[Math.max(0, i - 1)];
  const z = line[Math.min(line.length - 1, i + 1)];
  const dir = norm(sub([z[0], z[1], z[2]], [a[0], a[1], a[2]]));
  const side = norm(cross(dir, Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return { dir, side, up: cross(side, dir) };
}
/** The first point outward from a vessel's middle that is clear of every vessel wall by `clear`. */
function outside(b: Builder, p: PR, side: P, up: P, a: number, clear: number): P | null {
  for (let out = 0.2; out < 4; out += 0.35) {
    const q = add(add([p[0], p[1], p[2]], side, Math.cos(a) * (p[3] + out)), up, Math.sin(a) * (p[3] + out));
    if (b.vessel(q) > clear) return q;
  }
  return null;
}

/** The walls of the sinuses: long staves side by side, with slits between, held by hoops. */
function barrels(b: Builder, sinuses: PR[][]): void {
  const STAVES = 12;
  for (const course of sinuses) {
    const line = spline(course, 3.6);
    for (let k = 0; k < STAVES; k++) {
      let pts: PR[] = [];
      const flush = () => {
        if (pts.length > 3) {
          pts[0][3] = pts[pts.length - 1][3] = 0.15;
          b.strands.push({ type: "stave", pts });
        }
        pts = [];
      };
      for (let i = 0; i < line.length; i++) {
        const { side, up } = frameAt(line, i);
        const q = outside(b, line[i], side, up, (k / STAVES) * Math.PI * 2, 0.45);
        if (q) pts.push([...q, 1]);
        else flush();
      }
      flush();
    }
    // A hoop sits at every pinch.
    let along = 0;
    let next = HOOP;
    for (let i = 1; i + 1 < line.length; i++) {
      along += dist([line[i][0], line[i][1], line[i][2]], [line[i - 1][0], line[i - 1][1], line[i - 1][2]]);
      if (along < next) continue;
      next += HOOP;
      const { side, up } = frameAt(line, i);
      let pts: PR[] = [];
      for (let s = 0; s <= 16; s++) {
        const q = outside(b, line[i], side, up, (s / 16) * Math.PI * 2, 1.7);
        if (q) pts.push([...q, 0.38]);
        else {
          if (pts.length > 2) b.strands.push({ type: "hoop", pts });
          pts = [];
        }
      }
      if (pts.length > 2) b.strands.push({ type: "hoop", pts });
    }
  }
}

/** White pulp: a hollow ball of small lymphocytes with a few ways in, a sleeve of them along the arteriole, and inside it the larger cells of the germinal centre. */
function follicle(b: Builder): void {
  const lymphocyte = (p: P, out: P) => {
    const r = b.range(3.8, 4.3);
    if (b.vessel(p) < r - 0.2) return;
    // Pressed flat into one another, so the ball reads as packed tissue and not as a heap of beads.
    b.cell({ type: "lymphocyte", p, r: [r, r * b.range(0.85, 1), r * b.range(0.66, 0.76)], q: quatTo(out, b.range(0, 6)), enter: false, n: [b.range(-0.1, 0.1), b.range(-0.1, 0.1), 0, 0.72] });
  };
  // Germ-sized ways in: where each one points.
  const doors = ([[0.2, 1, 0.3], [-0.3, -0.8, 0.6], [0.3, -0.2, -1], [-0.2, 0.15, 1]] as P[]).map(norm);
  const N = 140;
  for (let i = 0; i < N; i++) {
    const y = 1 - (2 * (i + 0.5)) / N;
    const q = Math.sqrt(1 - y * y);
    const a = i * 2.39996;
    const d: P = [Math.cos(a) * q, y, Math.sin(a) * q];
    if (doors.some((o) => d[0] * o[0] + d[1] * o[1] + d[2] * o[2] > 0.935)) continue;
    lymphocyte(add(FOLLICLE, d, FOLLICLE_R + b.range(-0.3, 0.9)), d);
  }
  // The sleeve around the arteriole where it comes and goes.
  for (const x of [-44, -36.5, 25, 32.5]) {
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + x * 0.11;
      lymphocyte([x + b.range(-1, 1), 2 + Math.cos(a) * 10.5, 3.5 + Math.sin(a) * 10.5], [0, Math.cos(a), Math.sin(a)]);
    }
  }
  for (const d of [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as P[]) {
    const p = add(FOLLICLE, d, 14.2);
    b.cell({ type: "germinal", p, r: [7.7, 7.7, 7.7], enter: true, n: [d[0] * 0.15, d[1] * 0.15, d[2] * 0.15, 0.5] });
  }
}

/** The cords: macrophages and reticular cells, in the open spaces between the sinuses. */
function cordCells(b: Builder): void {
  const at = (r: number) => (): P => {
    for (;;) {
      const p: P = [b.range(-150, 156), b.range(-DEEP, DEEP), b.range(-128, 128)];
      if (depth(p) > r * 0.35 && dist(p, FOLLICLE) > FOLLICLE_R + r + 9) return p;
    }
  };
  b.scatter({
    type: "macrophage", tries: 9000, most: 92, r: [9.6, 13], gap: 5, vesselGap: 3.4, at: at(11),
    shape: (r) => ({ r: [r, Math.max(7.7, r * b.range(0.68, 0.85)), r * b.range(0.82, 1)], q: quatTo(b.unit(), b.range(0, 6)), enter: true, n: [b.range(-0.3, 0.3), b.range(-0.3, 0.3), b.range(-0.3, 0.3), b.range(0.3, 0.38)] }),
  });
  // Reticular cells are drawn out along the fibres they spin.
  for (let i = 0, n = 0; i < 4000 && n < 34; i++) {
    const p = at(12)();
    const dir = norm([b.range(-1, 1), b.range(-0.35, 0.35), b.range(-1, 1)]);
    const spots = [-7, 0, 7].map((t) => add(p, dir, t));
    if (!spots.every((s) => b.free(s, 9, 2.5, 3.4) && depth(s) > 2)) continue;
    b.cell({ type: "reticular", p, r: [8.2, 7.8, 14], q: quatTo(dir, b.range(0, 3)), enter: true, n: [0, 0, b.range(-0.2, 0.2), 0.4] });
    n++;
  }
}

/** The reticular net: fine wavy fibres joining knots that fill the cords. Returns the knots. */
function net(b: Builder): P[] {
  const STEP = 19;
  const knots = new Map<string, P>();
  for (let i = -9; i <= 9; i++) for (let j = -3; j <= 3; j++) for (let k = -7; k <= 7; k++) {
    const p: P = [i * STEP + b.range(-7, 7), j * STEP + b.range(-6, 6), k * STEP + b.range(-7, 7)];
    if (depth(p) > 1 && b.vessel(p) > 4 && dist(p, FOLLICLE) > FOLLICLE_R + 7) knots.set(`${i},${j},${k}`, p);
  }
  const fibre = (a: P, z: P) => {
    // Never straight: two bends, each its own way.
    const bend = (t: number): PR => [...add(mix(a, z, t), [b.range(-4.5, 4.5), b.range(-4.5, 4.5), b.range(-4.5, 4.5)]), 0];
    const thick = b.range(0.15, 0.3);
    const pts = spline([[...a, 0], bend(0.33), bend(0.67), [...z, 0]], 6.2).map((p, s, all): PR => [p[0], p[1], p[2], thick * (0.55 + 0.55 * Math.abs((2 * s) / (all.length - 1) - 1) ** 2)]);
    if (pts.every((p) => b.vessel([p[0], p[1], p[2]]) > 1.2)) b.strands.push({ type: "reticular", pts });
  };
  for (const [key, p] of knots) {
    const [i, j, k] = key.split(",").map(Number);
    for (const [di, dj, dk, share] of [[1, 0, 0, 0.55], [0, 1, 0, 0.38], [0, 0, 1, 0.55], [1, 1, 0, 0.1], [0, 1, 1, 0.1], [1, 0, -1, 0.1]]) {
      const q = knots.get(`${i + di},${j + dj},${k + dk}`);
      if (q && b.rng() < share) fibre(p, q);
    }
  }
  return [...knots.values()];
}

/** Old red cells, stiff and crumpled, stuck in the net where they will be eaten. */
function wornRedCells(b: Builder, knots: P[]): void {
  const order = [...knots].sort(() => b.rng() - 0.5);
  let clumps = 0;
  for (const k of order) {
    if (clumps >= 46) break;
    let n = 0;
    for (let i = 0; i < 3; i++) {
      const p = add(k, b.unit(), i === 0 ? 1 : 5);
      if (!b.free(p, 3.2, 0.3, 1.4)) continue;
      b.cell({ type: "oldred", p, r: [3.2, 1.25, b.range(2.6, 3.2)], q: quatTo(b.unit(), b.range(0, 6)), enter: false, n: [0, 0, 0, 0] });
      n++;
    }
    if (n > 0) clumps++;
  }
}

/** The capsule: ropes of collagen lying along the edge, so it reads as the tough skin of an organ. */
function capsule(b: Builder): void {
  for (let i = 0; i < 850; i++) {
    const lobe = LOBES[i % LOBES.length];
    const c: P = [lobe[0], lobe[1], lobe[2]];
    const p = add(c, b.unit(), lobe[3] + 0.5);
    // Only where this ball is the outline.
    if (Math.abs(p[1]) > DEEP || Math.abs(depth(p)) > 1.5) continue;
    const dir = norm(cross(sub(p, c), b.unit()));
    const half = b.range(10, 22);
    const across = norm(cross(dir, sub(p, c)));
    const thick = b.range(0.6, 1);
    const pts: PR[] = [-1, -0.33, 0.33, 1].map((t): PR => {
      const q = add(add(p, dir, t * half), across, b.range(-3.5, 3.5));
      const back = add(c, norm(sub(q, c)), lobe[3] + 0.5);
      return [back[0], Math.max(-DEEP - 1, Math.min(DEEP + 1, back[1])), back[2], Math.abs(t) === 1 ? thick * 0.6 : thick];
    });
    if (b.vessel([p[0], p[1], p[2]]) > 3) for (const s of rope(spline(pts, 6.5), 2, 20)) b.strands.push({ type: "capsule", pts: s });
  }
}

export const spleen: Recipe = {
  id: "spleen",
  seed: 74,
  inlet: [-205, 0, 26, 13],
  outlet: [205, 0, -26, 16],
  radius: 215,
  wall: 0.3,
  build(b) {
    for (const [x, y, z, r] of LOBES) b.rooms.push({ c: [x, y, z], r, planes: [0, 1, 0, DEEP, 0, -1, 0, DEEP] });
    const found = vessels(b, this.inlet, this.outlet);
    follicle(b);
    cordCells(b);
    wornRedCells(b, net(b));
    barrels(b, found.sinuses);
    // A sheath of fibres winds round the end of each bristle.
    for (const course of found.bristles) {
      const line = spline(course, 1.6).filter((_, i, all) => i > all.length * 0.45 && i < all.length * 0.85);
      const pts: PR[] = [];
      line.forEach((p, i) => {
        const { side, up } = frameAt(line, i);
        const q = outside(b, p, side, up, i * 0.55, 0.3);
        if (q) pts.push([...q, 0.25]);
      });
      if (pts.length > 2) b.strands.push({ type: "reticular", pts });
    }
    capsule(b);
  },
};
