import { clamp, len3, type V3 } from "./math.ts";

/**
 * The land the match is played on: a body that lies on its back, seen from above, with its organs as places, its vessels as rivers and its cells as
 * houses. One unit is 1.2 micrometres for whatever stands on it. The data is made by assets-src/land and read by the server and the page, so both
 * collide with the same ground. x grows to the right of the map, z towards the feet, y upwards.
 */

/** Where something is: on the land, or inside the cell with this index. */
export type Where = number;
export const OPEN: Where = -1;

export const PLACES = ["scalp", "brain", "mouth", "lungs", "heart", "liver", "stomach", "spleen", "kidneys", "gut", "bladder", "biceps", "hand", "thigh", "knee", "foot"] as const;
export type PlaceId = (typeof PLACES)[number];

/** What the ground is made of. */
export const KINDS = [
  "outside", "skin", "fat", "tissue", "muscle", "bone", "marrow", "brain", "lung", "heart", "liver", "gall", "stomach", "acid", "spleen", "kidney", "colon", "gut", "bladder", "urine", "eye", "mouth",
  "tongue", "pipe", "blood",
] as const;
export type Kind = (typeof KINDS)[number];

/** The grid of the ground: units from point to point, the first point, and how many there are. */
export const GRID = { step: 4, x0: -600, z0: -1000, nx: 301, nz: 501 } as const;
/** Heights are kept in steps of this many units. */
export const FINEST = 1 / 32;
/** Stands for "no water here" in the file. */
export const DRY = -32768;

export interface CellData {
  /** Index into PLACES, or -1 between them. */
  place: number;
  type: string;
  p: [number, number, number];
  /** Half sizes along its own axes. */
  r: [number, number, number];
  /** Quaternion x, y, z, w. */
  q: [number, number, number, number];
  /** Packed cells with flat sides, like the ones in the liver. */
  box: boolean;
  /** Nucleus: centre and radius as a share of the cell's half sizes. */
  n: [number, number, number, number];
}
/** Something that stands on the land and stops whoever runs into it: a post, or a dome. */
export interface SolidData {
  x: number;
  z: number;
  r: number;
  /** Where it stands, and where it ends. */
  y0: number;
  y1: number;
  dome: boolean;
  /** Whoever comes down on it is thrown up again. */
  bouncy: boolean;
}
export interface PlaceData {
  id: PlaceId;
  /** Where its name stands on the map. */
  at: [number, number];
  /** Circles that make it up. */
  spots: [number, number, number][];
}
export interface RiverData {
  /** x, level, z, half the width, share of fresh blood, repeated. */
  pts: number[];
}
export interface LandData {
  places: PlaceData[];
  cells: CellData[];
  /** x, z, radius, foot, top, 1 for a dome plus 2 for a bouncy one, repeated. */
  solids: number[];
  rivers: RiverData[];
  /** Everything else that stands around, for the page to draw. By kind: x, y, z, turn, size, repeated. */
  props: Record<string, number[]>;
  /** Points where something may lie: x, z, and how good it is there, 1 or 2, repeated. */
  loot: number[];
}

/** Where a ball touches something, and the direction that frees it. */
export interface Contact {
  depth: number;
  nx: number;
  ny: number;
  nz: number;
  what: "cell" | "solid" | "edge";
  /** Index of the cell or the solid. */
  id: number;
}

/**
 * Packed cells are neither balls nor boxes. Like the bubbles of a foam they take the shape of a cube with its corners cut off, a truncated
 * octahedron, here with slightly rounded edges. 1 on its surface. The shaders draw the same shape (`packShape`).
 */
const PACK = 1.7;
export function packNorm(x: number, y: number, z: number): number {
  const s = (Math.abs(x) + Math.abs(y) + Math.abs(z)) / PACK;
  const eighth = (v: number) => {
    const v2 = v * v;
    return v2 * v2 * v2 * v2;
  };
  return Math.sqrt(Math.sqrt(Math.sqrt(eighth(x) + eighth(y) + eighth(z) + eighth(s))));
}

const BIN = 16;
/** What stands near a point: lists of indices, one for each square. */
class Bins {
  private readonly nx: number;
  private readonly lists: Uint16Array[];
  constructor(items: readonly { x: number; z: number; r: number }[]) {
    this.nx = Math.ceil(((GRID.nx - 1) * GRID.step) / BIN) + 1;
    const nz = Math.ceil(((GRID.nz - 1) * GRID.step) / BIN) + 1;
    const lists: number[][] = Array.from({ length: this.nx * nz }, () => []);
    items.forEach((o, i) => {
      for (let a = this.col(o.x - o.r); a <= this.col(o.x + o.r); a++) for (let b = this.row(o.z - o.r); b <= this.row(o.z + o.r); b++) lists[b * this.nx + a]?.push(i);
    });
    this.lists = lists.map((l) => Uint16Array.from(l));
  }
  private col(x: number): number {
    return clamp(Math.floor((x - GRID.x0) / BIN), 0, this.nx - 1);
  }
  private row(z: number): number {
    return Math.max(0, Math.floor((z - GRID.z0) / BIN));
  }
  find(x: number, z: number): Uint16Array {
    return this.lists[this.row(z) * this.nx + this.col(x)] ?? NONE;
  }
}
const NONE = new Uint16Array(0);
/** Units around a cell or a solid within which its distance is known. */
const MARGIN = 6;
const FOOT = 19;

/** A square of the grid whose corners differ by more units than this is a steep one. */
const RIDGE = 6;
/**
 * Whether the two triangles of a square meet along the line from its corner `b` to its corner `c`, and not from `a` to `d`: rows from west to east, a and b,
 * then c and d. On flat ground that changes from square to square, so that slopes show no stripes. On a steep square it follows the ridge, or a wall that
 * runs at a slant would have teeth.
 */
export function cutAcross(a: number, b: number, c: number, d: number, odd: boolean): boolean {
  if (Math.max(a, b, c, d) - Math.min(a, b, c, d) <= RIDGE) return odd;
  return Math.abs(b - c) < Math.abs(a - d);
}

/** The file knows how far it is to the skin only within the body. This adds the way back to it for whoever flies beyond: below 0, the further out the lower. */
function offshore(file: Uint8Array): Int16Array {
  const { nx, nz, step } = GRID;
  const e = Int16Array.from(file, (v) => (v > 0 ? v : -9999));
  // In quarters of a unit, like the file.
  const [side, corner] = [step * 4, Math.round(step * 4 * Math.SQRT2)];
  // Twice over the grid, there and back, is enough for each node to hear of the nearest one that is within.
  for (const way of [1, -1]) for (let n = 0; n < nx * nz; n++) {
    const o = way === 1 ? n : nx * nz - 1 - n;
    if (file[o] > 0) continue;
    const i = o % nx;
    const hear = (di: number, dj: number, far: number) => {
      const q = o + (di + dj * nx) * way;
      // The first ones beyond the skin are at 0.
      if (i + di * way >= 0 && i + di * way < nx && q >= 0 && q < nx * nz) e[o] = Math.max(e[o], file[q] > 0 ? 0 : e[q] - far);
    };
    hear(-1, 0, side);
    hear(0, -1, side);
    hear(-1, -1, corner);
    hear(1, -1, corner);
  }
  return e;
}

/** The ground and what stands on it. It never changes during a match. */
export class Land {
  readonly height: Int16Array;
  readonly water: Int16Array;
  readonly kinds: Uint8Array;
  private readonly edges: Int16Array;
  private readonly flowX: Int8Array;
  private readonly flowZ: Int8Array;
  /** The ground, or the water above it: what one stands on, in units. */
  private readonly floors: Float32Array;
  /** Per square of the grid: 1 where its two triangles meet along the line from its right upper to its left lower corner, 0 for the other one. */
  readonly cut: Uint8Array;
  readonly solids: readonly SolidData[];
  private readonly cellBins: Bins;
  private readonly solidBins: Bins;
  /** Per cell: rotation (9), centre (3), half sizes (3), nucleus (4). */
  private readonly cell: Float32Array;

  constructor(readonly data: LandData, grids: ArrayBuffer) {
    const n = GRID.nx * GRID.nz;
    if (grids.byteLength !== n * 8) throw new Error(`The land has ${grids.byteLength} bytes and not ${n * 8}`);
    this.height = new Int16Array(grids, 0, n);
    this.water = new Int16Array(grids, n * 2, n);
    this.kinds = new Uint8Array(grids, n * 4, n);
    this.edges = offshore(new Uint8Array(grids, n * 5, n));
    this.flowX = new Int8Array(grids, n * 6, n);
    this.flowZ = new Int8Array(grids, n * 7, n);
    this.floors = Float32Array.from(this.height, (h, i) => Math.max(h, this.water[i]) * FINEST);
    this.cut = Uint8Array.from(this.height, (a, o) => {
      const [b, c, d] = [this.height[o + 1] ?? a, this.height[o + GRID.nx] ?? a, this.height[o + GRID.nx + 1] ?? a];
      return cutAcross(a * FINEST, b * FINEST, c * FINEST, d * FINEST, (((o % GRID.nx) + Math.floor(o / GRID.nx)) & 1) === 1) ? 1 : 0;
    });
    const s = data.solids;
    this.solids = Array.from({ length: s.length / 6 }, (_, i) => ({ x: s[i * 6], z: s[i * 6 + 1], r: s[i * 6 + 2], y0: s[i * 6 + 3], y1: s[i * 6 + 4], dome: (s[i * 6 + 5] & 1) !== 0, bouncy: (s[i * 6 + 5] & 2) !== 0 }));
    this.solidBins = new Bins(this.solids.map((o) => ({ x: o.x, z: o.z, r: o.r + MARGIN })));
    this.cellBins = new Bins(data.cells.map((c) => ({ x: c.p[0], z: c.p[2], r: (c.box ? 1.25 : 1) * Math.max(...c.r) + MARGIN })));
    this.cell = new Float32Array(data.cells.length * FOOT);
    data.cells.forEach((c, i) => {
      const [x, y, z, w] = c.q;
      this.cell.set([
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
        ...c.p, ...c.r, ...c.n,
      ], i * FOOT);
    });
  }

  // ---------- The ground ----------

  /** Slope at the last point given to `floor`: how much it climbs for each unit in x and in z. */
  gx = 0;
  gz = 0;
  /** What one stands on: the ground, or the water where there is some. */
  floor(x: number, z: number): number {
    const u = clamp((x - GRID.x0) / GRID.step, 0, GRID.nx - 1.001);
    const v = clamp((z - GRID.z0) / GRID.step, 0, GRID.nz - 1.001);
    const i = Math.floor(u);
    const j = Math.floor(v);
    const [s, t] = [u - i, v - j];
    const o = j * GRID.nx + i;
    const f = this.floors;
    const [a, b, c, d] = [f[o], f[o + 1], f[o + GRID.nx], f[o + GRID.nx + 1]];
    // The very triangles that are drawn, or a germ on a steep slope would stand in the ground up to its middle.
    const upper = this.cut[o] === 1 ? s + t <= 1 : s >= t;
    const dx = this.cut[o] === 1 ? (upper ? b - a : d - c) : upper ? b - a : d - c;
    const dz = this.cut[o] === 1 ? (upper ? c - a : d - b) : upper ? d - b : c - a;
    this.gx = dx / GRID.step;
    this.gz = dz / GRID.step;
    return this.cut[o] === 1 && !upper ? d - dx * (1 - s) - dz * (1 - t) : a + dx * s + dz * t;
  }
  private node(x: number, z: number): number {
    const i = clamp(Math.round((x - GRID.x0) / GRID.step), 0, GRID.nx - 1);
    return clamp(Math.round((z - GRID.z0) / GRID.step), 0, GRID.nz - 1) * GRID.nx + i;
  }
  kind(x: number, z: number): Kind {
    return KINDS[this.kinds[this.node(x, z)]];
  }
  /** In a river or a lake. */
  wet(x: number, z: number): boolean {
    const o = this.node(x, z);
    return this.water[o] > this.height[o];
  }
  /** Units to the skin, 0 at it and below 0 beyond. More than 60 is told as 60 or so. */
  edge(x: number, z: number): number {
    const u = clamp((x - GRID.x0) / GRID.step, 0, GRID.nx - 1.001);
    const v = clamp((z - GRID.z0) / GRID.step, 0, GRID.nz - 1.001);
    const i = Math.floor(u);
    const j = Math.floor(v);
    const [s, t] = [u - i, v - j];
    const o = j * GRID.nx + i;
    const f = this.edges;
    const [a, b, c, d] = [f[o], f[o + 1], f[o + GRID.nx], f[o + GRID.nx + 1]];
    this.ex = ((b - a) * (1 - t) + (d - c) * t) / 4;
    this.ez = ((c - a) * (1 - s) + (d - b) * s) / 4;
    return ((a * (1 - s) + b * s) * (1 - t) + (c * (1 - s) + d * s) * t) / 4;
  }
  /** Points away from the skin, after `edge`. */
  ex = 0;
  ez = 0;
  /** Units a second that a river carries whatever is in it. */
  flow(x: number, z: number, out: V3): V3 {
    const o = this.node(x, z);
    out.x = this.flowX[o] * 0.4;
    out.y = 0;
    out.z = this.flowZ[o] * 0.4;
    return out;
  }
  /** The place a point belongs to, or -1 out in the open. */
  place(x: number, z: number): number {
    let best = -1;
    let share = 1;
    const { places } = this.data;
    for (let i = 0; i < places.length; i++) for (const [cx, cz, r] of places[i].spots) {
      const d = Math.sqrt((x - cx) * (x - cx) + (z - cz) * (z - cz)) / r;
      if (d < share) {
        share = d;
        best = i;
      }
    }
    return best;
  }

  // ---------- Cells and solids ----------

  /** Normal of the last shape that was asked about, pointing out of it. */
  readonly n: V3 = { x: 0, y: 1, z: 0 };
  /** Distance to a cell's membrane, negative inside. */
  cellDistance(i: number, x: number, y: number, z: number): number {
    const c = this.cell;
    const o = i * FOOT;
    const [dx, dy, dz] = [x - c[o + 9], y - c[o + 10], z - c[o + 11]];
    const [rx, ry, rz] = [c[o + 12], c[o + 13], c[o + 14]];
    const qx = (dx * c[o] + dy * c[o + 1] + dz * c[o + 2]) / rx;
    const qy = (dx * c[o + 3] + dy * c[o + 4] + dz * c[o + 5]) / ry;
    const qz = (dx * c[o + 6] + dy * c[o + 7] + dz * c[o + 8]) / rz;
    // Ellipsoid: |q| = 1. Packed cell: `packNorm(q)` = 1.
    let f: number;
    let gx: number;
    let gy: number;
    let gz: number;
    if (this.data.cells[i].box) {
      f = packNorm(qx, qy, qz);
      const seventh = (v: number) => {
        const v2 = v * v;
        return v2 * v2 * v2 * v;
      };
      const k = f > 1e-6 ? 1 / seventh(f) : 0;
      const corner = seventh((Math.abs(qx) + Math.abs(qy) + Math.abs(qz)) / PACK) / PACK;
      gx = ((seventh(qx) + Math.sign(qx) * corner) * k) / rx;
      gy = ((seventh(qy) + Math.sign(qy) * corner) * k) / ry;
      gz = ((seventh(qz) + Math.sign(qz) * corner) * k) / rz;
    } else {
      f = len3(qx, qy, qz);
      const k = f > 1e-6 ? 1 / f : 0;
      [gx, gy, gz] = [(qx * k) / rx, (qy * k) / ry, (qz * k) / rz];
    }
    const g = len3(gx, gy, gz);
    const { n } = this;
    if (g < 1e-9) {
      n.x = n.z = 0;
      n.y = 1;
      return -Math.min(rx, ry, rz);
    }
    [gx, gy, gz] = [gx / g, gy / g, gz / g];
    n.x = gx * c[o] + gy * c[o + 3] + gz * c[o + 6];
    n.y = gx * c[o + 1] + gy * c[o + 4] + gz * c[o + 7];
    n.z = gx * c[o + 2] + gy * c[o + 5] + gz * c[o + 8];
    // First-order distance. Clamped, because it grows too fast deep inside a long cell.
    return Math.max((f - 1) / g, -Math.min(rx, ry, rz));
  }
  solidDistance(i: number, x: number, y: number, z: number): number {
    const s = this.solids[i];
    const { n } = this;
    const [dx, dz] = [x - s.x, z - s.z];
    if (s.dome) {
      // Half of a ball that is as high as it is meant to be. It goes on below the ground.
      const h = s.y1 - s.y0;
      const [qx, qy, qz] = [dx / s.r, (y - s.y0) / h, dz / s.r];
      const f = len3(qx, qy, qz);
      const [gx, gy, gz] = f > 1e-6 ? [qx / f / s.r, qy / f / h, qz / f / s.r] : [0, 1, 0];
      const g = len3(gx, gy, gz) || 1;
      n.x = gx / g;
      n.y = gy / g;
      n.z = gz / g;
      return Math.max((f - 1) / g, -Math.min(s.r, h));
    }
    const flat = Math.sqrt(dx * dx + dz * dz);
    const side = flat - s.r;
    const above = y - s.y1;
    if (above > side) {
      n.x = n.z = 0;
      n.y = 1;
      return side > 0 ? Math.sqrt(side * side + above * above) : above;
    }
    n.y = 0;
    n.x = flat > 1e-6 ? dx / flat : 1;
    n.z = flat > 1e-6 ? dz / flat : 0;
    return above > 0 ? Math.sqrt(side * side + above * above) : side;
  }
  cellsNear(x: number, z: number): Uint16Array {
    return this.cellBins.find(x, z);
  }
  solidsNear(x: number, z: number): Uint16Array {
    return this.solidBins.find(x, z);
  }
}

/** Normals that point up more than this are something to stand on, and no wall. */
export const STANDS = 0.68;

/** One match's copy of the land: the same ground for all, minus the cells that have burst. */
export class Space {
  readonly burst: Uint8Array;
  constructor(readonly land: Land) {
    this.burst = new Uint8Array(land.data.cells.length);
  }
  private readonly stream: V3 = { x: 0, y: 0, z: 0 };
  flow(p: V3, out: V3): V3 {
    return this.land.flow(p.x, p.z, out);
  }
  /** Whether a river carries what is there. */
  drifts(p: V3): boolean {
    const f = this.land.flow(p.x, p.z, this.stream);
    return f.x !== 0 || f.z !== 0;
  }

  /** Free distance around a point for something that is `where`. Negative in a wall. */
  clearance(where: Where, x: number, y: number, z: number): number {
    const { land } = this;
    const up = y - land.floor(x, z);
    if (where >= 0) return Math.min(up, -land.cellDistance(where, x, y, z));
    let d = Math.min(up, land.edge(x, z));
    for (const i of land.cellsNear(x, z)) if (!this.burst[i]) d = Math.min(d, land.cellDistance(i, x, y, z));
    for (const i of land.solidsNear(x, z)) d = Math.min(d, land.solidDistance(i, x, y, z));
    return d;
  }

  private readonly contact: Contact = { depth: 0, nx: 0, ny: 0, nz: 0, what: "edge", id: -1 };
  /** Every wall a ball of radius r touches, but for the ground. The contact object is reused between calls. */
  contacts(where: Where, p: V3, r: number, each: (c: Contact) => void): void {
    const { land, contact: c } = this;
    const { n } = land;
    const report = (depth: number, sign: number, what: Contact["what"], id: number) => {
      c.what = what;
      c.id = id;
      c.nx = n.x * sign;
      c.ny = n.y * sign;
      c.nz = n.z * sign;
      c.depth = depth;
      // The side of a dome is a wall. Pushed along its slant, whoever ran against one would climb it.
      const flat = Math.sqrt(c.nx * c.nx + c.nz * c.nz);
      if (c.ny < STANDS && flat > 1e-4) {
        c.nx /= flat;
        c.nz /= flat;
        c.ny = 0;
        c.depth = Math.min(depth / flat, depth + 1.2);
      }
      each(c);
    };
    if (where >= 0) {
      const m = land.cellDistance(where, p.x, p.y, p.z);
      if (m > -r) report(m + r, -1, "cell", where);
      return;
    }
    for (const i of land.cellsNear(p.x, p.z)) {
      if (this.burst[i]) continue;
      const d = land.cellDistance(i, p.x, p.y, p.z);
      if (d < r) report(r - d, 1, "cell", i);
    }
    for (const i of land.solidsNear(p.x, p.z)) {
      const d = land.solidDistance(i, p.x, p.y, p.z);
      if (d < r) report(r - d, 1, "solid", i);
    }
    const e = land.edge(p.x, p.z) - SKIN;
    if (e < r) {
      const l = Math.sqrt(land.ex * land.ex + land.ez * land.ez);
      n.y = 0;
      // Just as far from two sides nothing says which way is in, so towards the middle.
      n.x = l > 1e-3 ? land.ex / l : -Math.sign(p.x);
      n.z = l > 1e-3 ? land.ez / l : -Math.sign(p.z);
      report(r - e, 1, "edge", -1);
    }
  }

  /** Moves a ball out of the walls and onto the ground. False when it does not fit. */
  settle(where: Where, p: V3, r: number, rounds = 6): boolean {
    for (let i = 0; i < rounds; i++) {
      let worst = 0;
      this.contacts(where, p, r, (c) => {
        worst = Math.max(worst, c.depth);
        p.x += c.nx * c.depth;
        p.y += c.ny * c.depth;
        p.z += c.nz * c.depth;
      });
      p.y = Math.max(p.y, this.land.floor(p.x, p.z) + r);
      if (worst < 0.02) return true;
    }
    return this.clearance(where, p.x, p.y, p.z) > r - 0.1;
  }
  /** The nearest place beside a point where a ball has room to stand. */
  room(p: V3, r: number, from = 0, far = 24): V3 | null {
    for (let s = from; s <= far; s += 1.5) for (let k = 0; k < (s === 0 ? 1 : 12); k++) {
      const a = (k / 12) * Math.PI * 2 + s;
      const q = { x: p.x + Math.cos(a) * s, y: 0, z: p.z + Math.sin(a) * s };
      q.y = this.land.floor(q.x, q.z) + r;
      if (this.clearance(OPEN, q.x, q.y + 0.05, q.z) > r - 0.02) return q;
    }
    return null;
  }

  /** How much of the straight line from a to b is free for a ball of radius r: 1 is all of it. `over`: units that both ends are lifted by. */
  reach(where: Where, a: V3, b: V3, r: number, over = 0): number {
    const { land } = this;
    const [dx, dy, dz] = [b.x - a.x, b.y - a.y, b.z - a.z];
    const l = len3(dx, dy, dz);
    if (l < 1e-6 || where >= 0) return 1;
    const y0 = a.y + over;
    // The ground, at every other step of its grid or so.
    let free = 1;
    const steps = Math.ceil(l / 2.2);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (y0 + dy * t - land.floor(a.x + dx * t, a.z + dz * t) > r * 0.5) continue;
      free = t;
      break;
    }
    // What stands on it. Neighbouring squares have most of it in common, so what was looked at last is remembered.
    this.look++;
    const parts = Math.ceil(l / (BIN * 0.7));
    for (let i = 0; i <= parts; i++) {
      const t = i / parts;
      if (t > free + 0.1) break;
      const [x, z] = [a.x + dx * t, a.z + dz * t];
      for (const k of land.cellsNear(x, z)) {
        if (this.burst[k] || this.seenCell[k] === this.look) continue;
        this.seenCell[k] = this.look;
        const c = land.data.cells[k];
        free = Math.min(free, hits(a.x, y0, a.z, dx, dy, dz, c.p[0], c.p[1], c.p[2], (c.r[0] + c.r[2]) / 2 + r, c.r[1] + r));
      }
      for (const k of land.solidsNear(x, z)) {
        if (this.seenSolid[k] === this.look) continue;
        this.seenSolid[k] = this.look;
        const s = land.solids[k];
        if (s.dome) free = Math.min(free, hits(a.x, y0, a.z, dx, dy, dz, s.x, s.y0, s.z, s.r + r, s.y1 - s.y0 + r));
        else {
          const at = hits(a.x, 0, a.z, dx, 0, dz, s.x, 0, s.z, s.r + r, 1);
          if (at < 1 && y0 + dy * at < s.y1 + r) free = Math.min(free, at);
        }
      }
    }
    return free;
  }
  private look = 0;
  private readonly seenCell = new Uint32Array(4096);
  private readonly seenSolid = new Uint32Array(8192);

  /** What a point is in: a cell, or the open. Null when it is in something solid. */
  whereIs(x: number, y: number, z: number, r: number): Where | null {
    for (const i of this.land.cellsNear(x, z)) if (!this.burst[i] && this.land.cellDistance(i, x, y, z) < -r) return i;
    return this.clearance(OPEN, x, y, z) > r ? OPEN : null;
  }
}
/** Units from the skin at which the land ends for whoever runs. */
export const SKIN = 5;

/** Where a line from (x, y, z) along (dx, dy, dz) first meets an upright ellipsoid, as a share of the line. 1 when it does not, or begins in it. */
function hits(x: number, y: number, z: number, dx: number, dy: number, dz: number, cx: number, cy: number, cz: number, flat: number, high: number): number {
  const [ox, oy, oz] = [(x - cx) / flat, (y - cy) / high, (z - cz) / flat];
  const [vx, vy, vz] = [dx / flat, dy / high, dz / flat];
  const a = vx * vx + vy * vy + vz * vz;
  const b = ox * vx + oy * vy + oz * vz;
  const c = ox * ox + oy * oy + oz * oz - 1;
  if (c < 0 || b > 0) return 1;
  const h = b * b - a * c;
  if (h < 0) return 1;
  const t = (-b - Math.sqrt(h)) / a;
  return t > 0 && t < 1 ? t : 1;
}
