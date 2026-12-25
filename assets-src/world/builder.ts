import { makeRng, type Rng } from "../../shared/math.ts";
import { ORGANS, World, type CellData, type DoorData, type OrganId, type RoomData, type TubeData, type TubeKind, type WorldData } from "../../shared/world.ts";
import { add, cross, dist, dot, len, mix, norm, sub, xyz, type P, type PR, type Quat } from "./vec.ts";

/** Threads and sheets that are only looked at. Swimmers push them aside. */
/** How far behind the edge of an organ's free space something lies that follows its bumpy wall. Always above zero for a base of 2.2 or more. */
export const behindEdge = (base: number, x: number, y: number, z: number): number =>
  base + 1.4 * Math.sin(x * 0.11 + Math.sin(z * 0.07) * 2) * Math.sin(z * 0.13 + y * 0.09) + 0.8 * Math.sin(y * 0.21 + x * 0.05);

export interface Strand {
  type: string;
  pts: PR[];
}
export interface CellSpec {
  type: string;
  p: P;
  r: P;
  q?: Quat;
  box?: boolean;
  /** Nucleus centre and radius as a share of the cell's half sizes. */
  n?: PR;
  /** Whether a germ can get in. Cells need about 8 units of half size to be a room. The bake shuts those nobody can get to. */
  enter?: boolean;
}

export interface Recipe {
  id: OrganId;
  seed: number;
  /** Where the blood arrives and leaves, relative to the organ's centre. */
  inlet: PR;
  outlet: PR;
  /** Reaches every point of the organ. */
  radius: number;
  /** Seconds of pushing it takes to get through a vessel wall. */
  wall: number;
  build(b: Builder): void;
}

/** Collects one organ around its own centre. */
export class Builder {
  readonly rng: Rng;
  readonly tubes: TubeData[] = [];
  readonly cells: CellSpec[] = [];
  readonly rooms: Omit<RoomData, "organ">[] = [];
  readonly doors: Omit<DoorData, "organ">[] = [];
  readonly strands: Strand[] = [];
  needle: { from: P; to: P } | null = null;
  private probe: World | null = null;

  constructor(readonly recipe: Recipe) {
    this.rng = makeRng(recipe.seed);
  }
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.rng();
  }
  unit(): P {
    for (;;) {
      const p: P = [this.rng() * 2 - 1, this.rng() * 2 - 1, this.rng() * 2 - 1];
      const l = len(p);
      if (l > 0.05 && l < 1) return [p[0] / l, p[1] / l, p[2] / l];
    }
  }

  tube(kind: TubeKind, pts: PR[], speed: number): void {
    this.tubes.push({ kind, organ: -1, speed, pts: pts.flat() });
    this.probe = null;
  }
  /** Adds a solved vessel network. */
  net(net: Net): void {
    for (const e of net.edges) this.tube(e.kind, e.pts, e.speed);
  }
  /** Distance to the nearest vessel built so far, up to about 8. Negative inside. */
  vessel(p: P): number {
    this.probe ??= new World({ organs: [], tubes: this.tubes, cells: [], rooms: [], doors: [], needle: { from: [0, 0, 0], to: [0, 0, 0] } });
    return this.probe.tube(...p);
  }
  boxRoom(c: P, half: P): void {
    this.rooms.push({
      c, r: 1e4,
      planes: [1, 0, 0, c[0] + half[0], -1, 0, 0, half[0] - c[0], 0, 1, 0, c[1] + half[1], 0, -1, 0, half[1] - c[1], 0, 0, 1, c[2] + half[2], 0, 0, -1, half[2] - c[2]],
    });
  }

  /** True when a cell keeps its distance from vessels and other cells. Uses the largest half size, so long cells need `clear`. */
  free(p: P, r: number, gap: number, vesselGap = gap): boolean {
    // vessel() stops counting at 8, so test points on the ball instead of only its centre.
    if (this.vessel(p) < Math.min(7.9, r + vesselGap)) return false;
    for (const d of BALL) if (this.vessel(add(p, d, r + vesselGap)) < 0 || this.vessel(add(p, d, r * 0.6)) < 0) return false;
    return this.cells.every((o) => dist(o.p, p) > Math.max(...o.r) + r + gap);
  }
  cell(spec: CellSpec): void {
    this.cells.push(spec);
  }
  /** Fills a volume with cells, large ones first. */
  scatter(o: { type: string; tries: number; r: [number, number]; gap: number; at: () => P; shape?: (r: number) => Partial<CellSpec>; most?: number; vesselGap?: number }): number {
    let n = 0;
    for (let i = 0; i < o.tries && n < (o.most ?? 1e9); i++) {
      const r = o.r[1] - (o.r[1] - o.r[0]) * (i / o.tries) ** 0.7;
      const p = o.at();
      if (!this.free(p, r, o.gap, o.vesselGap)) continue;
      this.cell({ type: o.type, p, r: [r, r * this.range(0.84, 1), r * this.range(0.84, 1)], ...o.shape?.(r) });
      n++;
    }
    return n;
  }

  /** The finished organ, moved to its place in the body. */
  placed(centre: P): { tubes: TubeData[]; cells: CellData[]; rooms: RoomData[]; doors: DoorData[]; strands: Strand[] } {
    const organ = ORGANS.indexOf(this.recipe.id);
    const at = (p: readonly number[]): P => [p[0] + centre[0], p[1] + centre[1], p[2] + centre[2]];
    return {
      tubes: this.tubes.map((t) => ({ ...t, organ, pts: t.pts.map((v, i) => (i % 4 === 3 ? v : v + centre[i % 4])) })),
      cells: this.cells.map((c) => {
        const enter = c.enter ?? Math.min(...c.r) >= 7.6;
        return { organ, type: c.type, p: at(c.p), r: c.r, q: c.q ?? [0, 0, 0, 1], box: c.box ?? false, n: c.n ?? nucleus(this.rng), enter };
      }),
      rooms: this.rooms.map((r) => ({
        organ, c: at(r.c), r: r.r, planes: r.planes.map((v, i) => (i % 4 === 3 ? v + r.planes[i - 3] * centre[0] + r.planes[i - 2] * centre[1] + r.planes[i - 1] * centre[2] : v)),
      })),
      doors: this.doors.map((d) => ({ organ, a: at(d.a), b: at(d.b), r: d.r })),
      strands: this.strands.map((s) => ({ type: s.type, pts: s.pts.map((p) => [...at(p), p[3]] as PR) })),
    };
  }
}
const BALL: P[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0.577, 0.577, 0.577], [-0.577, 0.577, 0.577], [0.577, -0.577, 0.577], [0.577, 0.577, -0.577], [-0.577, -0.577, 0.577], [0.577, -0.577, -0.577], [-0.577, 0.577, -0.577], [-0.577, -0.577, -0.577]];
/** A nucleus a little off centre. */
const nucleus = (rng: Rng): PR => [(rng() - 0.5) * 0.4, (rng() - 0.5) * 0.34, (rng() - 0.5) * 0.4, 0.36 + rng() * 0.06];

// ---------- Vessel networks ----------

export interface Edge {
  a: number;
  b: number;
  r0: number;
  r1: number;
  kind: TubeKind;
  pts: PR[];
  speed: number;
}
export interface Net {
  nodes: P[];
  edges: Edge[];
}

/** Points at least `gap` apart. */
export function spread(tries: number, gap: number, at: () => P, ok: (p: P) => boolean = () => true): P[] {
  const out: P[] = [];
  for (let i = 0; i < tries; i++) {
    const p = at();
    if (ok(p) && out.every((q) => dist(p, q) > gap)) out.push(p);
  }
  return out;
}

/** Joins neighbours the way capillaries mesh: loops, with about three ways at each branching. */
export function mesh(nodes: P[], reach: number, radius: () => number, strict = 0.94): Edge[] {
  const edges: Edge[] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const d = dist(nodes[i], nodes[j]);
      if (d > reach) continue;
      const lune = nodes.every((k, n) => n === i || n === j || Math.max(dist(nodes[i], k), dist(nodes[j], k)) >= d * strict);
      if (lune) edges.push({ a: i, b: j, r0: radius(), r1: radius(), kind: "capillary", pts: [], speed: 0 });
    }
  }
  return edges;
}

/** A branching vessel from `entry` to some of the nodes. Radii follow Murray's law: r³ of the parent is the sum of its children's r³. */
export function tree(net: Net, entry: PR, targets: number[], kind: "artery" | "vein", tip: number): number {
  const root = net.nodes.push(xyz(entry)) - 1;
  const grow = (from: number, set: number[]): number => {
    if (set.length === 1) {
      net.edges.push({ a: from, b: set[0], r0: tip, r1: tip * 0.86, kind, pts: [], speed: 0 });
      return tip;
    }
    const mid = set.reduce<P>((s, i) => add(s, net.nodes[i], 1 / set.length), [0, 0, 0]);
    const at = net.nodes.push(mix(net.nodes[from], mid, set.length > 3 ? 0.55 : 0.5)) - 1;
    const far = [...set].sort((p, q) => dist(net.nodes[q], mid) - dist(net.nodes[p], mid))[0];
    const dir = sub(net.nodes[far], mid);
    const one = set.filter((i) => dot(sub(net.nodes[i], mid), dir) > 0);
    const two = set.filter((i) => !one.includes(i));
    const r = Math.cbrt([one, two].filter((s) => s.length > 0).reduce((s, part) => s + grow(at, part) ** 3, 0));
    net.edges.push({ a: from, b: at, r0: from === root ? entry[3] : r * 1.05, r1: r, kind, pts: [], speed: 0 });
    return r;
  };
  grow(root, targets);
  return root;
}

/** Pressure 1 at the inlet and 0 at the outlet; the flow in each vessel follows Poiseuille's law. Sets direction and speed. */
export function solveFlow(net: Net, inlet: number, outlet: number, slow = 5, fast = 26): void {
  const { nodes, edges } = net;
  const pressure = new Float64Array(nodes.length).fill(0.5);
  const ease = edges.map((e) => ((e.r0 + e.r1) / 2) ** 4 / dist(nodes[e.a], nodes[e.b]));
  const at: number[][] = nodes.map(() => []);
  edges.forEach((e, i) => {
    at[e.a].push(i);
    at[e.b].push(i);
  });
  pressure[inlet] = 1;
  pressure[outlet] = 0;
  for (let round = 0; round < 6000; round++) {
    for (let i = 0; i < nodes.length; i++) {
      if (i === inlet || i === outlet || at[i].length === 0) continue;
      let sum = 0;
      let weight = 0;
      for (const k of at[i]) {
        sum += ease[k] * pressure[edges[k].a === i ? edges[k].b : edges[k].a];
        weight += ease[k];
      }
      pressure[i] += (sum / weight - pressure[i]) * 1.6;
    }
  }
  const v = edges.map((e, i) => (ease[i] * (pressure[e.a] - pressure[e.b])) / (Math.PI * ((e.r0 + e.r1) / 2) ** 2));
  const top = Math.max(...v.map(Math.abs));
  edges.forEach((e, i) => {
    if (v[i] < 0) {
      [e.a, e.b] = [e.b, e.a];
      [e.r0, e.r1] = [e.r1, e.r0];
    }
    e.speed = slow + (fast - slow) * Math.sqrt(Math.abs(v[i]) / top);
  });
}
/** Drops dead ends, where blood would stand still. */
export function prune(net: Net, keep: number[]): void {
  for (;;) {
    const ways = net.nodes.map(() => 0);
    for (const e of net.edges) {
      ways[e.a]++;
      ways[e.b]++;
    }
    const before = net.edges.length;
    net.edges = net.edges.filter((e) => [e.a, e.b].every((i) => ways[i] > 1 || keep.includes(i)));
    if (net.edges.length === before) return;
  }
}
/** Gives every vessel its winding course. */
export function wind(net: Net, rng: Rng, amount = 1, step = 5): void {
  for (const e of net.edges) {
    const A = net.nodes[e.a];
    const B = net.nodes[e.b];
    const l = dist(A, B);
    const d = norm(sub(B, A));
    const s1 = norm(cross(d, [rng() - 0.5, rng() - 0.5, rng() - 0.5]));
    const s2 = cross(d, s1);
    const w1 = (rng() - 0.5) * l * 0.34 * amount;
    const w2 = (rng() - 0.5) * l * 0.2 * amount;
    const phase = rng() * 6;
    const n = Math.max(3, Math.ceil(l / step));
    e.pts = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const bow = Math.sin(Math.PI * t);
      const p = add(add(mix(A, B, t), s1, w1 * bow), s2, w2 * bow * Math.sin(t * 7 + phase));
      e.pts.push([...p, (e.r0 + (e.r1 - e.r0) * t) * (1 + 0.05 * Math.sin(t * 9 + phase))]);
    }
  }
}

export const emptyWorld = (): WorldData => ({ organs: [], tubes: [], cells: [], rooms: [], doors: [], needle: { from: [0, 0, 0], to: [0, 0, 0] } });
