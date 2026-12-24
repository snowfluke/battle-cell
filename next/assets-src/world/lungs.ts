import { mesh, prune, solveFlow, wind, type Net, type Recipe, type Builder } from "./builder.ts";
import { add, cross, dist, dot, len, mix, norm, quatTo, sub, xyz, type P, type PR } from "./vec.ts";

/**
 * A cluster of air sacs, filled with the thin fluid of a pneumonia. Each sac is a room cut flat against its neighbours, so the
 * walls between them are a foam. One sheet of capillaries lies in every wall and shows on both sides of it, type II cells sit in
 * the corners, pores and ducts lead from sac to sac, and fibrin and mucus hang in the open air spaces.
 */

/**
 * Thickness of the wall between two sacs. Real ones are thinner, but bake.ts draws walls on a 5 unit grid, where thinner ones get
 * holes, and a capillary lying on one face would poke out of the other.
 */
const WALL_T = 13.5;
/** Radius of the capillaries, and how far they stand out of the wall as it is drawn. */
const CAP_R = 4.15;
const RELIEF = 2.5;
/** Where the centre of this organ is in the body (trunk.ts), for the one thing that needs it: the bumps of the wall. */
const CENTRE: P = [0, 0, -395];
/** Flat outer limits, for the parts of a sac that reach past the organ. */
const LIMIT: P = [160, 104, 144];
/** Centre and radius of each sac before its neighbours cut it. The first is on the artery side (+x). */
const SACS: PR[] = [
  [104, 8, 58, 90],
  [106, -14, -66, 88],
  [20, 36, -4, 86],
  [8, -34, 82, 84],
  [2, -36, -84, 86],
  [-88, 24, 62, 88],
  [-104, -16, -44, 90],
  [-26, 54, -96, 66],
  [44, 56, 92, 64],
  [-52, -52, 10, 74],
];
/** Pairs joined by a wide alveolar duct. Every other pair of neighbours gets one or two pores of Kohn. */
const DUCTS = new Set(["0-2", "2-5", "1-4", "4-6", "3-9"]);
interface Plane {
  n: P;
  d: number;
  /** The sac behind it, or -1 for an outer limit. */
  to: number;
}
interface Sac {
  c: P;
  r: number;
  planes: Plane[];
}
/** A stretch of wall: points on it, and the direction that leads into it. */
interface Spot {
  p: P;
  n: P;
}

const sacs = (): Sac[] =>
  SACS.map(([x, y, z, r], i) => {
    const c: P = [x, y, z];
    const planes: Plane[] = [];
    SACS.forEach(([u, v, w, s], j) => {
      const d = dist(c, [u, v, w]);
      if (i === j || d >= r + s - 8) return;
      const n = norm(sub([u, v, w], c));
      // Where the two balls meet, so big sacs get the bigger share.
      planes.push({ n, d: dot(n, c) + (d * d + r * r - s * s) / (2 * d) - WALL_T / 2, to: j });
    });
    for (let axis = 0; axis < 3; axis++) {
      for (const sign of [-1, 1]) {
        if (sign * c[axis] + r <= LIMIT[axis]) continue;
        const n: P = [0, 0, 0];
        n[axis] = sign;
        planes.push({ n, d: LIMIT[axis], to: -1 });
      }
    }
    return { c, r, planes };
  });

/** Distance from a point into one sac: positive in the air. `skip` leaves one neighbour's wall out. */
function inSac(s: Sac, p: P, skip = -2): number {
  let d = s.r - dist(p, s.c);
  for (const q of s.planes) if (q.to !== skip) d = Math.min(d, q.d - dot(q.n, p));
  return d;
}

/** Two directions across a wall. */
const across = (n: P): [P, P] => {
  const u = norm(cross(n, Math.abs(n[1]) > 0.8 ? [1, 0, 0] : [0, 1, 0]));
  return [u, cross(n, u)];
};

/** Points about `gap` apart on a flat stretch of wall. */
function patch(o: P, n: P, reach: number, gap: number, rng: () => number, ok: (p: P) => boolean): P[] {
  const [u, v] = across(n);
  const out: P[] = [];
  const rows = Math.ceil(reach / (gap * 0.87));
  for (let j = -rows; j <= rows; j++) {
    for (let i = -rows; i <= rows; i++) {
      const a = (i + (j & 1) * 0.5 + (rng() - 0.5) * 0.4) * gap;
      const b = (j * 0.87 + (rng() - 0.5) * 0.36) * gap;
      const p = add(add(o, u, a), v, b);
      if (ok(p)) out.push(p);
    }
  }
  return out;
}

/** All walls as points: those between two sacs (mid-wall) and the outer ones (at the face, pushed a little in). */
function walls(all: Sac[], gap: number, outerGap: number, rng: () => number): { shared: Spot[][]; outer: Spot[][]; pairs: [number, number][] } {
  const shared: Spot[][] = [];
  const pairs: [number, number][] = [];
  all.forEach((s, i) => {
    for (const q of s.planes) {
      const j = q.to;
      if (j <= i) continue;
      const mid = q.d + WALL_T / 2;
      const o = add(s.c, q.n, mid - dot(q.n, s.c));
      const reach = Math.sqrt(Math.max(0, s.r ** 2 - dist(o, s.c) ** 2));
      const pts = patch(o, q.n, reach, gap, rng, (p) => inSac(s, p, j) > 1 && inSac(all[j], p, i) > 1);
      if (pts.length === 0) continue;
      pairs.push([i, j]);
      shared.push(pts.map((p) => ({ p, n: q.n })));
    }
  });
  const outer: Spot[][] = all.map((s, i) => {
    const free = (p: P) => all.every((o, k) => k === i || inSac(o, p) < -3);
    const out: Spot[] = [];
    // The curved part.
    const count = Math.round((4 * Math.PI * s.r ** 2) / (outerGap ** 2 * 0.87));
    for (let k = 0; k < count; k++) {
      const u = 1 - (2 * (k + 0.5)) / count;
      const a = k * 2.399963 + rng() * 0.3;
      const n: P = [Math.sqrt(1 - u * u) * Math.cos(a), u, Math.sqrt(1 - u * u) * Math.sin(a)];
      const p = add(s.c, n, s.r + 1);
      if (s.planes.every((q) => dot(q.n, p) < q.d - 1) && free(p)) out.push({ p, n });
    }
    // The flat limits.
    for (const q of s.planes) {
      if (q.to >= 0) continue;
      const o = add(s.c, q.n, q.d + 1 - dot(q.n, s.c));
      const reach = Math.sqrt(Math.max(0, s.r ** 2 - dist(o, s.c) ** 2));
      for (const p of patch(o, q.n, reach, outerGap, rng, (p) => dist(p, s.c) < s.r - 4 && s.planes.every((w) => w === q || dot(w.n, p) < w.d - 1) && free(p))) out.push({ p, n: q.n });
    }
    return out;
  });
  return { shared, outer, pairs };
}

interface Door {
  p: P;
  n: P;
  r: number;
  duct: boolean;
}

/** Pores and ducts through the shared walls, placed well inside each stretch of wall. Every shared wall gets at least one. */
function openings(all: Sac[], b: Builder): Door[] {
  const doors: Door[] = [];
  all.forEach((s, i) => {
    for (const q of s.planes) {
      const j = q.to;
      if (j <= i) continue;
      const o = add(s.c, q.n, q.d + WALL_T / 2 - dot(q.n, s.c));
      const depth = (p: P) => Math.min(inSac(s, p, j), inSac(all[j], p, i));
      // Its own fine search: the capillary points are far too coarse to find a small wall.
      const spots = patch(o, q.n, s.r, 9, b.rng, (p) => depth(p) > 6).map((p) => ({ p, room: depth(p) })).sort((x, y) => y.room - x.room);
      const duct = DUCTS.has(`${i}-${j}`);
      const want = duct ? 1 : spots.length > 110 ? 3 : spots.length > 40 ? 2 : 1;
      let made = 0;
      for (const spot of spots) {
        if (made >= want) break;
        const r = Math.min(duct ? b.range(16, 19) : b.range(5.2, 7.6), spot.room - 1.5);
        if (r < 4.5 || doors.some((d) => dist(d.p, spot.p) < 44)) continue;
        // Spread them over the wall rather than bunching them at its deepest point.
        if (made === 0 && !duct && spots.length > 20 && b.rng() < 0.85) continue;
        doors.push({ p: spot.p, n: q.n, r, duct });
        made++;
      }
    }
  });
  return doors;
}

/**
 * How far behind the collision wall bake.ts draws the wall (its `bump`). The capillaries follow it, so they stand out of
 * the wall by the same amount everywhere instead of sinking into it and coming up again.
 */
// ponytail: a copy of roomWalls' bump in bake.ts; if that changes, export it from there and import it here.
function bump(p: P): number {
  const [x, y, z] = add(p, CENTRE);
  return 1.6 + 1.4 * Math.sin(x * 0.11 + Math.sin(z * 0.07) * 2) * Math.sin(z * 0.13 + y * 0.09) + 0.8 * Math.sin(y * 0.21 + x * 0.05);
}

/** Lays a point onto the wall of one sac, `deep` units behind the collision wall. */
function press(s: Sac, p: P, deep: number): P {
  let q = p;
  for (let i = 0; i < 4; i++) {
    const into = norm([inSac(s, add(q, [-1, 0, 0])) - inSac(s, add(q, [1, 0, 0])), inSac(s, add(q, [0, -1, 0])) - inSac(s, add(q, [0, 1, 0])), inSac(s, add(q, [0, 0, -1])) - inSac(s, add(q, [0, 0, 1]))]);
    q = add(q, into, inSac(s, q) + deep);
  }
  return q;
}

/** Distance from a point to the line through a door. */
const fromDoor = (d: Door, p: P): number => {
  const v = sub(p, d.p);
  const t = Math.max(-14, Math.min(14, dot(v, d.n)));
  return len(add(v, d.n, -t));
};

/** The largest part of a net that hangs together. */
function largest(net: Net): void {
  const head = net.nodes.map((_, i) => i);
  const find = (i: number): number => (head[i] === i ? i : (head[i] = find(head[i])));
  for (const e of net.edges) head[find(e.a)] = find(e.b);
  const size = new Map<number, number>();
  for (const e of net.edges) size.set(find(e.a), (size.get(find(e.a)) ?? 0) + 1);
  const best = [...size].sort((x, y) => y[1] - x[1])[0][0];
  net.edges = net.edges.filter((e) => find(e.a) === best);
}

export const lungs: Recipe = {
  id: "lungs",
  seed: 85,
  inlet: [205, 0, 26, 13],
  outlet: [-205, 0, -26, 16],
  radius: 232,
  wall: 0.15,
  build(b) {
    const all = sacs();
    for (const s of all) b.rooms.push({ c: s.c, r: s.r, planes: s.planes.flatMap((q) => [...q.n, q.d]) });
    const { shared, outer, pairs } = walls(all, 76, 100, b.rng);
    const doors = openings(all, b);
    for (const d of doors) b.doors.push({ a: add(d.p, d.n, -(WALL_T / 2 + 4)), b: add(d.p, d.n, WALL_T / 2 + 4), r: d.r });
    const air = (p: P) => Math.max(...all.map((s) => inSac(s, p)));
    const clear = (p: P, by: number) => doors.every((d) => dist(d.p, p) > 60 || fromDoor(d, p) > d.r + by);

    // ---- Capillaries: a net lying on the walls, standing out of them into the air. ----
    // A sheet inside a wall cannot show on both sides here, so each shared wall gives its net to one of its two sacs.
    const spots: (Spot & { sac: number })[] = [
      ...shared.flatMap((list, k) => list.map((s) => ({ ...s, sac: pairs[k][(pairs[k][0] + pairs[k][1]) % 2] }))),
      ...outer.flatMap((list, i) => list.map((s) => ({ ...s, sac: i }))),
    ].filter((s) => clear(s.p, 6.5));
    const net: Net = { nodes: spots.map((s) => press(all[s.sac], s.p, bump(s.p) + CAP_R - RELIEF)), edges: [] };
    net.edges = mesh(net.nodes, 112, () => CAP_R * b.range(0.99, 1.03), 0.97).filter((e) => {
      const A = net.nodes[e.a];
      const C = net.nodes[e.b];
      const from = all[spots[e.a].sac];
      const to = all[spots[e.b].sac];
      const l = dist(A, C);
      const sideways = norm(cross(sub(C, A), spots[e.a].n));
      const wide = b.range(-0.14, 0.14) * l;
      // Most lie on the wall. A few loop out into the air: red arches to hide behind and to dive into.
      const arch = from === to && b.rng() < 0.08;
      const n = Math.max(3, Math.ceil(l / 6));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const bow = Math.sin(Math.PI * t);
        const flat = add(mix(A, C, t), sideways, wide * bow);
        const deep = bump(flat) + CAP_R - RELIEF - (arch ? 17 * bow : 0);
        // An edge from one sac's wall to another's passes through the wall between.
        const p = from === to ? press(from, flat, deep) : mix(press(from, flat, deep), press(to, flat, deep), t * t * (3 - 2 * t));
        // No shortcuts through the air or across a pore.
        if (!clear(p, 4.4) || (!arch && air(p) > 4)) return false;
        e.pts.push([...p, e.r0 + (e.r1 - e.r0) * t]);
      }
      return true;
    });
    largest(net);
    const used = new Set(net.edges.flatMap((e) => [e.a, e.b]));
    /** Short, thick ways in and out: from the root of the vessel straight to a few places of the net. */
    const feed = (root: PR, s: number, many: number, kind: "artery" | "vein", r: number): number => {
      const order = [...used].filter((i) => net.nodes[i][0] * s > 70).sort((i, k) => dist(net.nodes[i], xyz(root)) - dist(net.nodes[k], xyz(root)));
      const to: number[] = [];
      for (const i of order) if (to.length < many && to.every((k) => dist(net.nodes[k], net.nodes[i]) > 62)) to.push(i);
      const at = net.nodes.push(xyz(root)) - 1;
      // One stem for most of the way, then a fork: less vessel to draw than three separate ones.
      const mid = to.reduce<P>((m, i) => add(m, net.nodes[i], 1 / to.length), [0, 0, 0]);
      const hub = net.nodes.push(mix(xyz(root), mid, 0.62)) - 1;
      net.edges.push({ a: at, b: hub, r0: root[3], r1: r * 1.3, kind, pts: [], speed: 0 });
      for (const i of to) net.edges.push({ a: hub, b: i, r0: r * 1.2, r1: r, kind, pts: [], speed: 0 });
      return at;
    };
    const inlet = feed(this.inlet, 1, 3, "artery", 5.8);
    const outlet = feed(this.outlet, -1, 3, "vein", 6.6);
    prune(net, [inlet, outlet]);
    // wind() would lay new courses, so only the big ones get it. solveFlow may turn an edge round, so its points turn with it.
    wind({ nodes: net.nodes, edges: net.edges.filter((e) => e.kind !== "capillary") }, b.rng, 0.5);
    const starts = new Map(net.edges.map((e) => [e, e.a]));
    solveFlow(net, inlet, outlet, 8, 26);
    for (const e of net.edges) if (e.a !== starts.get(e)) e.pts.reverse();
    b.net(net);

    // ---- Type II cells: cube-shaped, set into the wall in the corners where walls meet. ----
    const clearOfCells = (p: P, r: number, gap: number) => b.cells.every((c) => dist(c.p, p) > Math.max(...c.r) + r + gap);
    /** Points from a place toward the nearest wall. */
    const toWall = (p: P): P =>
      norm([air(add(p, [-1, 0, 0])) - air(add(p, [1, 0, 0])), air(add(p, [0, -1, 0])) - air(add(p, [0, 1, 0])), air(add(p, [0, 0, -1])) - air(add(p, [0, 0, 1]))]);
    for (let i = 0, n = 0; i < 60000 && n < 76; i++) {
      const s = all[Math.floor(b.rng() * all.length)];
      const p = add(s.c, b.unit(), b.range(s.r * 0.45, s.r));
      const d = air(p);
      if (d < -3.5 || d > -1) continue;
      // A corner: two walls close by. Later tries accept a single wall.
      const near = s.planes.filter((q) => q.d - dot(q.n, p) < 19).length + (s.r - dist(p, s.c) < 19 ? 1 : 0);
      if (near < (i < 40000 ? 2 : 1)) continue;
      const r = b.range(9, 10.6);
      if (b.vessel(p) < 3.5 || !clearOfCells(p, r, 6) || !clear(p, r + 3)) continue;
      b.cell({ type: "pneumocyte2", p, r: [r, r * b.range(0.88, 1), 7.8], q: quatTo(toWall(p), b.range(0, 6)), n: [0, 0, 0.1, 0.42] });
      n++;
    }

    // ---- Duct entrances: a cuff of elastic fibres and muscle round each mouth. Landmarks you see across a whole sac. ----
    for (const d of doors) {
      const [u, v] = across(d.n);
      const rings = d.duct ? [[2.6, 2.2], [5.6, 1.1]] : [[1.9, 0.8]];
      for (const [out, thick] of rings) {
        const pts: PR[] = [];
        const many = d.duct ? 20 : 12;
        for (let k = 0; k <= many; k++) {
          const a = (k / many) * Math.PI * 2;
          const q = add(add(d.p, u, Math.cos(a) * (d.r + out)), v, Math.sin(a) * (d.r + out));
          pts.push([...add(q, d.n, Math.sin(a * 3 + d.r) * 0.7), thick * (1 + 0.28 * Math.sin(a * 5))]);
        }
        b.strands.push({ type: "elastin", pts });
      }
    }

    // ---- Cover: fibrin webs and veils of mucus. Everything here is fine and crooked, so it never reads as a beam. ----
    /** The wall of a sac in one direction. */
    const hit = (s: Sac, dir: P): P => {
      let t = 0;
      while (t < s.r && inSac(s, add(s.c, dir, t + 3)) > 0) t += 3;
      return add(s.c, dir, t + 2);
    };
    /** A slack, curling thread from a to c. */
    const sag = (a: P, c: P, drop: number, r: number, type: string) => {
      const l = dist(a, c);
      const lean = b.unit();
      const way: PR[] = [0, 0.33, 0.66, 1].map((t) => {
        const p = add(add(mix(a, c, t), lean, Math.sin(Math.PI * t) * drop), b.unit(), t === 0 || t === 1 ? 0 : Math.min(3.5, l * 0.12));
        return [...p, r];
      });
      b.strands.push({ type, pts: way });
    };
    all.forEach((s, i) => {
      // Fibrin: cobwebs of very fine threads in open water. Each thread sags from one point of the web to another.
      for (let w = 0; w < (i < 7 ? 2 : 1); w++) {
        let hub = add(s.c, b.unit(), b.range(16, s.r * 0.55));
        for (let k = 0; k < 30 && inSac(s, hub) < 24; k++) hub = add(s.c, b.unit(), b.range(8, s.r * 0.5));
        const flat = b.unit();
        // The web lies roughly in one plane, like a torn membrane.
        const knot: P[] = Array.from({ length: 16 }, () => {
          const v = add([0, 0, 0], b.unit(), b.range(4, 17));
          return add(add(hub, v), flat, -dot(v, flat) * 0.72);
        });
        for (let k = 0; k < 17; k++) {
          const a = knot[k % 16];
          const near = knot.filter((q) => q !== a).sort((p, q) => dist(p, a) - dist(q, a));
          sag(a, near[(k >> 4) + Math.floor(b.range(0, 2))], b.range(0.4, 2), b.range(0.11, 0.22), "fibrin");
        }
        for (let k = 0; k < 4; k++) sag(knot[k * 3], hit(s, norm(add(sub(hub, s.c), b.unit(), 70))), b.range(9, 18), 0.11, "fibrin");
      }
      // Mucus: a torn veil hanging from the roof, to lose a pursuer in.
      if (i % 2 === 0) {
        const top = add(hit(s, norm([b.range(-0.6, 0.6), 1, b.range(-0.6, 0.6)])), [0, 1, 0], 2);
        const a = b.range(0, Math.PI);
        const u: P = [Math.cos(a), 0, Math.sin(a)];
        const long = b.range(30, 48);
        const strand = (k: number, t: number): P => {
          const fold = Math.sin(k * 0.5 + t * 2.6) * 5 * t + Math.sin(k * 1.7 + t * 8) * 1.1;
          const wander = k * 2.4 + Math.sin(k * 2.3 + t * 11) * 1.2;
          return [top[0] + u[0] * wander - u[2] * fold, top[1] - long * (1 - (k / 15) ** 2) * (0.7 + 0.3 * Math.sin(k * 4.7)) * t, top[2] + u[2] * wander + u[0] * fold];
        };
        for (let k = -8; k <= 8; k++) {
          const pts: PR[] = [];
          for (let j = 0; j <= 7; j++) pts.push([...strand(k, j / 7), j === 7 ? 0.06 : 0.25]);
          b.strands.push({ type: "mucus", pts });
          // Cross threads make it one sheet.
          if (k < 8) for (let j = 1; j <= 4; j++) if (b.rng() < 0.3) sag(strand(k, j / 6 + b.range(-0.06, 0.06)), strand(k + 1, j / 6 + b.range(-0.06, 0.06)), 1.2, 0.18, "mucus");
        }
      }
    });
  },
};
