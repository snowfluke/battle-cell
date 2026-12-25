import { clamp, len3, type V3 } from "./math.ts";

/**
 * The inside of the patient. One unit is 1.2 micrometres everywhere.
 * The data is baked by assets-src/world and read by the server and the client, so both collide with the same body.
 */

/** Where something is: in a tube, between the cells, or inside the cell with this index. */
export type Where = number;
export const TUBE: Where = -2;
export const TISSUE: Where = -1;

export const ORGANS = ["skin", "brain", "liver", "spleen", "lungs"] as const;
export type OrganId = (typeof ORGANS)[number];

/** `trunk` stands for all the large vessels and the heart: one loop past every organ. */
export type TubeKind = "trunk" | "artery" | "capillary" | "vein";
export interface TubeData {
  kind: TubeKind;
  /** Index into ORGANS, or -1 for the trunk. */
  organ: number;
  /** Units per second in the middle of the stream, in the direction of the points. */
  speed: number;
  /** x, y, z, radius, repeated. */
  pts: number[];
  /** The branch that leads from the trunk into an organ. It pushes back once the organ has closed. */
  gate?: boolean;
}
export interface CellData {
  organ: number;
  type: string;
  p: [number, number, number];
  /** Half sizes along its own axes. */
  r: [number, number, number];
  /** Quaternion x, y, z, w. */
  q: [number, number, number, number];
  /** Boxy cells pack side by side, like the ones in liver and skin. */
  box: boolean;
  /** Nucleus: centre and radius as a share of the cell's half sizes. Radius 0 means none. */
  n: [number, number, number, number];
  /** Whether a germ can get in and infect it. */
  enter: boolean;
}
/** Free space between cells: a ball, cut by planes (nx, ny, nz, d with n·p < d inside). */
export interface RoomData {
  organ: number;
  c: [number, number, number];
  r: number;
  planes: number[];
}
/** A passage from one room to the next. */
export interface DoorData {
  organ: number;
  a: [number, number, number];
  b: [number, number, number];
  r: number;
}
export interface OrganData {
  id: OrganId;
  c: [number, number, number];
  /** Reaches every point of the organ. */
  r: number;
  /** Middle of the opening in the trunk that leads here, and of the one that leads back. */
  mouth: [number, number, number];
  back: [number, number, number];
  /** Seconds of pushing it takes to get through a vessel wall here. */
  wall: number;
}
export interface WorldData {
  organs: OrganData[];
  tubes: TubeData[];
  cells: CellData[];
  rooms: RoomData[];
  doors: DoorData[];
  /** The needle: where its tip enters the skin and where it ends up, in a vein. */
  needle: { from: [number, number, number]; to: [number, number, number] };
}

/** Tubes melt into each other where they meet instead of crossing with a hard edge. */
const BLEND = 3.2;
/** How far outside a tube its distance is still known. */
const TUBE_MARGIN = 8;
const CELL_MARGIN = 5;
export const WALL = 0.5;
const GRID = 16;

/** Which shapes are near a point: a dense grid of index lists. */
class Grid {
  private readonly start: Int32Array;
  private readonly list: Int32Array;
  private readonly n: [number, number, number];
  constructor(private readonly lo: V3, hi: V3, boxes: { lo: V3; hi: V3 }[]) {
    this.n = [Math.ceil((hi.x - lo.x) / GRID) + 1, Math.ceil((hi.y - lo.y) / GRID) + 1, Math.ceil((hi.z - lo.z) / GRID) + 1];
    const counts = new Int32Array(this.n[0] * this.n[1] * this.n[2] + 1);
    for (const b of boxes) this.each(b, (k) => counts[k + 1]++);
    for (let i = 1; i < counts.length; i++) counts[i] += counts[i - 1];
    this.start = counts;
    this.list = new Int32Array(counts[counts.length - 1]);
    const at = counts.slice();
    boxes.forEach((b, i) => this.each(b, (k) => (this.list[at[k]++] = i)));
  }
  private each(b: { lo: V3; hi: V3 }, f: (k: number) => void): void {
    const i0 = Math.floor((b.lo.x - this.lo.x) / GRID);
    const i1 = Math.floor((b.hi.x - this.lo.x) / GRID);
    const j0 = Math.floor((b.lo.y - this.lo.y) / GRID);
    const j1 = Math.floor((b.hi.y - this.lo.y) / GRID);
    const k0 = Math.floor((b.lo.z - this.lo.z) / GRID);
    const k1 = Math.floor((b.hi.z - this.lo.z) / GRID);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) f((i * this.n[1] + j) * this.n[2] + k);
  }
  /** Sets from and to; the indices are in `list`. */
  from = 0;
  to = 0;
  find(x: number, y: number, z: number): Int32Array {
    const i = Math.floor((x - this.lo.x) / GRID);
    const j = Math.floor((y - this.lo.y) / GRID);
    const k = Math.floor((z - this.lo.z) / GRID);
    if (i < 0 || j < 0 || k < 0 || i >= this.n[0] || j >= this.n[1] || k >= this.n[2]) this.from = this.to = 0;
    else {
      const at = (i * this.n[1] + j) * this.n[2] + k;
      this.from = this.start[at];
      this.to = this.start[at + 1];
    }
    return this.list;
  }
}

/** Where a sphere touches something, and the direction that frees it. */
export interface Contact {
  /** How deep it sits in the wall. */
  depth: number;
  nx: number;
  ny: number;
  nz: number;
  what: "tube" | "cell" | "nucleus" | "edge";
  /** Tube or cell index. */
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


export class World {
  private readonly seg: Float32Array;
  private readonly segTube: Int32Array;
  /** Distance along the tube at the start of each segment. */
  private readonly segAt: Float32Array;
  readonly tubeLength: Float32Array;
  private readonly tubeGrid: Grid;
  private readonly cellGrid: Grid;
  /** Per cell: rotation (9), centre (3), half sizes (3), nucleus (4). */
  private readonly cell: Float32Array;

  constructor(readonly data: WorldData) {
    let lo = { x: 1e9, y: 1e9, z: 1e9 };
    let hi = { x: -1e9, y: -1e9, z: -1e9 };
    const grow = (x: number, y: number, z: number, r: number) => {
      lo = { x: Math.min(lo.x, x - r), y: Math.min(lo.y, y - r), z: Math.min(lo.z, z - r) };
      hi = { x: Math.max(hi.x, x + r), y: Math.max(hi.y, y + r), z: Math.max(hi.z, z + r) };
    };
    const seg: number[] = [];
    const segTube: number[] = [];
    const segAt: number[] = [];
    this.tubeLength = new Float32Array(data.tubes.length);
    data.tubes.forEach((t, id) => {
      let along = 0;
      for (let i = 0; i + 7 < t.pts.length; i += 4) {
        const s = t.pts.slice(i, i + 8);
        seg.push(...s);
        segTube.push(id);
        segAt.push(along);
        along += len3(s[4] - s[0], s[5] - s[1], s[6] - s[2]);
        grow(s[0], s[1], s[2], s[3] + TUBE_MARGIN);
        grow(s[4], s[5], s[6], s[7] + TUBE_MARGIN);
      }
      this.tubeLength[id] = along;
    });
    for (const c of data.cells) grow(...c.p, Math.max(...c.r) + CELL_MARGIN);
    this.roomsOf = data.organs.map((_, organ) => ({ rooms: data.rooms.filter((r) => r.organ === organ), doors: data.doors.filter((d) => d.organ === organ) }));
    this.seg = new Float32Array(seg);
    this.segTube = new Int32Array(segTube);
    this.segAt = new Float32Array(segAt);
    const boxes = segTube.map((_, i) => {
      const s = this.seg.subarray(i * 8, i * 8 + 8);
      const r = Math.max(s[3], s[7]) + TUBE_MARGIN;
      return {
        lo: { x: Math.min(s[0], s[4]) - r, y: Math.min(s[1], s[5]) - r, z: Math.min(s[2], s[6]) - r },
        hi: { x: Math.max(s[0], s[4]) + r, y: Math.max(s[1], s[5]) + r, z: Math.max(s[2], s[6]) + r },
      };
    });
    this.tubeGrid = new Grid(lo, hi, boxes);
    this.cell = new Float32Array(data.cells.length * 19);
    data.cells.forEach((c, i) => {
      const [x, y, z, w] = c.q;
      this.cell.set([
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
        ...c.p, ...c.r, ...c.n,
      ], i * 19);
    });
    this.cellGrid = new Grid(lo, hi, data.cells.map((c) => {
      // A box can reach further than its longest side.
      const r = (c.box ? 1.25 : 1) * Math.max(...c.r) + CELL_MARGIN;
      return { lo: { x: c.p[0] - r, y: c.p[1] - r, z: c.p[2] - r }, hi: { x: c.p[0] + r, y: c.p[1] + r, z: c.p[2] + r } };
    }));
  }

  // ---------- Tubes ----------

  /** The tube nearest to the last point given to `tube`, and how far along it that point is. */
  nearTube = -1;
  nearAlong = 0;
  /** Distance to the wall of the nearest tube: negative inside. Never more than 8. */
  tube(x: number, y: number, z: number): number {
    const list = this.tubeGrid.find(x, y, z);
    const { from, to } = this.tubeGrid;
    const s = this.seg;
    let d = TUBE_MARGIN;
    let best = 1e9;
    this.nearTube = -1;
    for (let n = from; n < to; n++) {
      const o = list[n] * 8;
      const bx = s[o + 4] - s[o];
      const by = s[o + 5] - s[o + 1];
      const bz = s[o + 6] - s[o + 2];
      const ax = x - s[o];
      const ay = y - s[o + 1];
      const az = z - s[o + 2];
      const bb = bx * bx + by * by + bz * bz;
      const t = clamp((ax * bx + ay * by + az * bz) / bb, 0, 1);
      const v = len3(ax - bx * t, ay - by * t, az - bz * t) - (s[o + 3] + (s[o + 7] - s[o + 3]) * t);
      if (v < best) {
        best = v;
        this.nearTube = this.segTube[list[n]];
        this.nearAlong = this.segAt[list[n]] + t * Math.sqrt(bb);
      }
      const h = Math.max(BLEND - Math.abs(d - v), 0) / BLEND;
      d = Math.min(d, v) - h * h * BLEND * 0.25;
    }
    return d;
  }

  /** Points out of the tube. */
  tubeNormal(x: number, y: number, z: number, out: V3): V3 {
    const e = 0.2;
    const a = this.tube(x + e, y - e, z - e);
    const b = this.tube(x - e, y - e, z + e);
    const c = this.tube(x - e, y + e, z - e);
    const d = this.tube(x + e, y + e, z + e);
    const nx = a - b - c + d;
    const ny = -a - b + c + d;
    const nz = -a + b - c + d;
    const l = len3(nx, ny, nz);
    if (l < 1e-9) {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return out;
    }
    out.x = nx / l;
    out.y = ny / l;
    out.z = nz / l;
    return out;
  }

  /** The stream at a point in a tube. Fast in the middle, slow at the wall, as in a real vessel. `shut` marks closed organs. */
  flow(x: number, y: number, z: number, out: V3, shut?: Uint8Array): V3 {
    const list = this.tubeGrid.find(x, y, z);
    const { from, to } = this.tubeGrid;
    const s = this.seg;
    let sum = 0;
    out.x = out.y = out.z = 0;
    for (let n = from; n < to; n++) {
      const o = list[n] * 8;
      const bx = s[o + 4] - s[o];
      const by = s[o + 5] - s[o + 1];
      const bz = s[o + 6] - s[o + 2];
      const ax = x - s[o];
      const ay = y - s[o + 1];
      const az = z - s[o + 2];
      const bb = bx * bx + by * by + bz * bz;
      const t = clamp((ax * bx + ay * by + az * bz) / bb, 0, 1);
      const r = s[o + 3] + (s[o + 7] - s[o + 3]) * t;
      const rho = len3(ax - bx * t, ay - by * t, az - bz * t) / r;
      // Where vessels meet, the space between them is part of neither, but there is a stream there too. Without it things would hang still.
      if (rho >= 1.35) continue;
      const tube = this.data.tubes[this.segTube[list[n]]];
      // A side branch wins over the trunk it leaves, so steering into its mouth is enough to be taken along.
      // Where a vessel ends, its stream has arrived and the one that leads on takes over. Two streams that meet head-on would hold each other up.
      const w = (1.36 - rho) ** 4 * (tube.kind === "trunk" ? 0.12 : 1) * (t === 1 ? 0.04 : 1);
      const back = tube.gate && shut?.[tube.organ] ? -1 : 1;
      const v = (back * w * tube.speed * Math.max(0.3, 1 - 0.7 * rho * rho)) / Math.sqrt(bb);
      out.x += bx * v;
      out.y += by * v;
      out.z += bz * v;
      sum += w;
    }
    if (sum > 0) {
      out.x /= sum;
      out.y /= sum;
      out.z /= sum;
    }
    return out;
  }

  // ---------- Cells ----------

  /** Normal of the last cell given to `cellDistance`, pointing out of it. */
  readonly cellN: V3 = { x: 0, y: 1, z: 0 };
  /** Distance to a cell's membrane, negative inside. `share` shrinks it around a centre given as a share of its size. */
  private shape(i: number, x: number, y: number, z: number, cx: number, cy: number, cz: number, share: number, box: boolean): number {
    const c = this.cell;
    const o = i * 19;
    const dx = x - c[o + 9];
    const dy = y - c[o + 10];
    const dz = z - c[o + 11];
    const rx = c[o + 12];
    const ry = c[o + 13];
    const rz = c[o + 14];
    const qx = (dx * c[o] + dy * c[o + 1] + dz * c[o + 2] - cx * rx) / (rx * share);
    const qy = (dx * c[o + 3] + dy * c[o + 4] + dz * c[o + 5] - cy * ry) / (ry * share);
    const qz = (dx * c[o + 6] + dy * c[o + 7] + dz * c[o + 8] - cz * rz) / (rz * share);
    // Ellipsoid: |q| = 1. Packed cell: `packNorm(q)` = 1.
    let f: number;
    let gx: number;
    let gy: number;
    let gz: number;
    if (box) {
      f = packNorm(qx, qy, qz);
      const k = f > 1e-6 ? 1 / f ** 7 : 0;
      const corner = ((Math.abs(qx) + Math.abs(qy) + Math.abs(qz)) / PACK) ** 7 / PACK;
      gx = ((qx ** 7 + Math.sign(qx) * corner) * k) / (rx * share);
      gy = ((qy ** 7 + Math.sign(qy) * corner) * k) / (ry * share);
      gz = ((qz ** 7 + Math.sign(qz) * corner) * k) / (rz * share);
    } else {
      f = len3(qx, qy, qz);
      const k = f > 1e-6 ? 1 / f : 0;
      gx = (qx * k) / (rx * share);
      gy = (qy * k) / (ry * share);
      gz = (qz * k) / (rz * share);
    }
    const g = len3(gx, gy, gz);
    const n = this.cellN;
    if (g < 1e-9) {
      n.x = 0;
      n.y = 1;
      n.z = 0;
      return -Math.min(rx, ry, rz) * share;
    }
    gx /= g;
    gy /= g;
    gz /= g;
    n.x = gx * c[o] + gy * c[o + 3] + gz * c[o + 6];
    n.y = gx * c[o + 1] + gy * c[o + 4] + gz * c[o + 7];
    n.z = gx * c[o + 2] + gy * c[o + 5] + gz * c[o + 8];
    // First-order distance. Clamped, because it grows too fast deep inside a long cell.
    return Math.max((f - 1) / g, -Math.min(rx, ry, rz) * share);
  }
  cellDistance(i: number, x: number, y: number, z: number): number {
    return this.shape(i, x, y, z, 0, 0, 0, 1, this.data.cells[i].box);
  }
  nucleusDistance(i: number, x: number, y: number, z: number): number {
    const o = i * 19 + 15;
    const share = this.cell[o + 3];
    return share > 0 ? this.shape(i, x, y, z, this.cell[o], this.cell[o + 1], this.cell[o + 2], share, false) : 1e9;
  }
  eachCell(x: number, y: number, z: number, f: (i: number) => void): void {
    const list = this.cellGrid.find(x, y, z);
    const { from, to } = this.cellGrid;
    for (let n = from; n < to; n++) f(list[n]);
  }

  // ---------- Rooms ----------

  readonly roomN: V3 = { x: 0, y: 1, z: 0 };
  private readonly roomsOf: { rooms: RoomData[]; doors: DoorData[] }[];
  /** How far a point is from the outer edge of the space between cells. Negative outside. Sets roomN, which points inward. */
  room(x: number, y: number, z: number): number {
    let best = -1e9;
    const n = this.roomN;
    // Organs are far apart, so at most one of them matters.
    let near = 0;
    let nearD = Infinity;
    this.data.organs.forEach((o, i) => {
      const d = len3(x - o.c[0], y - o.c[1], z - o.c[2]) - o.r;
      if (d < nearD) {
        nearD = d;
        near = i;
      }
    });
    const own = this.roomsOf[near];
    if (!own) return best;
    for (const r of own.rooms) {
      const dx = x - r.c[0];
      const dy = y - r.c[1];
      const dz = z - r.c[2];
      const l = len3(dx, dy, dz);
      let d = r.r - l;
      if (d <= best || d < -40) continue;
      let nx = -dx / (l || 1);
      let ny = -dy / (l || 1);
      let nz = -dz / (l || 1);
      const p = r.planes;
      for (let k = 0; k < p.length; k += 4) {
        const v = p[k + 3] - (x * p[k] + y * p[k + 1] + z * p[k + 2]);
        if (v < d) {
          d = v;
          nx = -p[k];
          ny = -p[k + 1];
          nz = -p[k + 2];
        }
      }
      if (d > best) {
        best = d;
        n.x = nx;
        n.y = ny;
        n.z = nz;
      }
    }
    for (const r of own.doors) {
      const bx = r.b[0] - r.a[0];
      const by = r.b[1] - r.a[1];
      const bz = r.b[2] - r.a[2];
      const ax = x - r.a[0];
      const ay = y - r.a[1];
      const az = z - r.a[2];
      const t = clamp((ax * bx + ay * by + az * bz) / (bx * bx + by * by + bz * bz), 0, 1);
      const ox = ax - bx * t;
      const oy = ay - by * t;
      const oz = az - bz * t;
      const l = len3(ox, oy, oz);
      if (r.r - l > best) {
        best = r.r - l;
        n.x = -ox / (l || 1);
        n.y = -oy / (l || 1);
        n.z = -oz / (l || 1);
      }
    }
    return best;
  }

  /** The organ around a point, or -1 in the trunk. */
  organAt(x: number, y: number, z: number): number {
    let best = -1;
    let share = 1;
    this.data.organs.forEach((o, i) => {
      const d = len3(x - o.c[0], y - o.c[1], z - o.c[2]) / o.r;
      if (d < share) {
        share = d;
        best = i;
      }
    });
    return best;
  }
}

/** How much faster blood runs through an organ that burns or soon will. Fever widens vessels, and whoever leaves in time has to get out in time. */
const RUSH = 2.2;
/** From how far away an opening of the great vessels draws in whoever wants to get off there. The next one is 300 units on. */
const PULL = 150;

/** One match's copy of the body: the shared world, minus the cells that have burst and the organs that have closed. */
export class Space {
  readonly burst: Uint8Array;
  /** 1 for every organ the fever has closed. Vessels into it clamp shut, so nobody is swept into the fire. */
  readonly shut = new Uint8Array(ORGANS.length);
  /** 1 for every organ that burns or soon will. Its vessel walls let germs in, but not back out. */
  readonly leaving = new Uint8Array(ORGANS.length);
  constructor(readonly world: World) {
    this.burst = new Uint8Array(world.data.cells.length);
  }

  /** `off`: for a germ that wants to get off at the opening it comes to. At this speed nobody would manage by swimming alone. */
  flow(p: V3, out: V3, off = false): V3 {
    this.world.flow(p.x, p.y, p.z, out, this.shut);
    const organ = this.world.organAt(p.x, p.y, p.z);
    if (organ >= 0) {
      if (!this.leaving[organ]) return out;
      out.x *= RUSH;
      out.y *= RUSH;
      out.z *= RUSH;
      return out;
    }
    // With a single organ left, all blood goes there. Nobody should burn for having missed the last exit.
    let open = 0;
    for (const s of this.shut) if (!s) open++;
    if (open !== 1 && !off) return out;
    const { organs } = this.world.data;
    let near = -1;
    let d: number = PULL;
    for (let i = 0; i < organs.length; i++) {
      const far = len3(organs[i].mouth[0] - p.x, organs[i].mouth[1] - p.y, organs[i].mouth[2] - p.z);
      if (this.shut[i] || far >= d) continue;
      d = far;
      near = i;
    }
    if (near < 0) return out;
    const [x, y, z] = organs[near].mouth;
    // In the branch its own stream leads on in. Pulling towards the opening there would hold things in it.
    this.world.tube(p.x, p.y, p.z);
    if (this.world.nearTube < 0 || this.world.data.tubes[this.world.nearTube].kind !== "trunk") return out;
    const k = clamp((PULL - d) / 90, 0, 1);
    const v = 130 / d;
    out.x += ((x - p.x) * v - out.x) * k;
    out.y += ((y - p.y) * v - out.y) * k;
    out.z += ((z - p.z) * v - out.z) * k;
    return out;
  }

  /** Free distance around a point for something that is `where`. Negative in a wall. */
  clearance(where: Where, x: number, y: number, z: number): number {
    const w = this.world;
    if (where === TUBE) return -w.tube(x, y, z);
    if (where >= 0) return Math.min(-w.cellDistance(where, x, y, z), w.nucleusDistance(where, x, y, z));
    let d = Math.min(w.room(x, y, z), w.tube(x, y, z) - WALL);
    w.eachCell(x, y, z, (i) => {
      if (!this.burst[i]) d = Math.min(d, w.cellDistance(i, x, y, z));
    });
    return d;
  }

  /** Every wall a ball of radius r touches. The contact object is reused between calls. */
  contacts(where: Where, p: V3, r: number, each: (c: Contact) => void): void {
    const w = this.world;
    const c = this.contact;
    const report = (depth: number, n: V3, sign: number, what: Contact["what"], id: number) => {
      c.depth = depth;
      c.nx = n.x * sign;
      c.ny = n.y * sign;
      c.nz = n.z * sign;
      c.what = what;
      c.id = id;
      each(c);
    };
    if (where === TUBE) {
      const d = w.tube(p.x, p.y, p.z);
      const id = w.nearTube;
      if (d > -r) report(d + r, w.tubeNormal(p.x, p.y, p.z, this.n), -1, "tube", id);
      return;
    }
    if (where >= 0) {
      const m = w.cellDistance(where, p.x, p.y, p.z);
      if (m > -r) report(m + r, w.cellN, -1, "cell", where);
      const k = w.nucleusDistance(where, p.x, p.y, p.z);
      if (k < r) report(r - k, w.cellN, 1, "nucleus", where);
      return;
    }
    w.eachCell(p.x, p.y, p.z, (i) => {
      if (this.burst[i]) return;
      const d = w.cellDistance(i, p.x, p.y, p.z);
      if (d < r) report(r - d, w.cellN, 1, "cell", i);
    });
    const d = w.tube(p.x, p.y, p.z) - WALL;
    const id = w.nearTube;
    if (d < r) report(r - d, w.tubeNormal(p.x, p.y, p.z, this.n), 1, "tube", id);
    const e = w.room(p.x, p.y, p.z);
    if (e < r) report(r - e, w.roomN, 1, "edge", -1);
  }
  private readonly contact: Contact = { depth: 0, nx: 0, ny: 0, nz: 0, what: "edge", id: -1 };
  private readonly n: V3 = { x: 0, y: 1, z: 0 };

  /** Moves a ball out of the walls. False when it does not fit. */
  settle(where: Where, p: V3, r: number, rounds = 6): boolean {
    for (let i = 0; i < rounds; i++) {
      let worst = 0;
      this.contacts(where, p, r, (c) => {
        worst = Math.max(worst, c.depth);
        p.x += c.nx * c.depth;
        p.y += c.ny * c.depth;
        p.z += c.nz * c.depth;
      });
      if (worst < 0.02) return true;
    }
    return this.clearance(where, p.x, p.y, p.z) > r - 0.1;
  }

  /** What a point is in. Null when it is in a wall or outside the body. */
  whereIs(x: number, y: number, z: number, r: number): Where | null {
    const w = this.world;
    if (w.tube(x, y, z) < -r) return TUBE;
    let cell = -1;
    w.eachCell(x, y, z, (i) => {
      // Where two cells press into each other, the one that can be entered counts.
      if (!this.burst[i] && w.cellDistance(i, x, y, z) < -r && (cell < 0 || w.data.cells[i].enter)) cell = i;
    });
    if (cell >= 0) return w.data.cells[cell].enter ? cell : null;
    return this.clearance(TISSUE, x, y, z) > r ? TISSUE : null;
  }

  /**
   * Whether something that is `where` can squeeze through a wall, and how long it has to push. Null for walls that hold. Nearly everyone holds
   * "ahead" all the time, so plain swimming only leads where one wants to be: into cells, and out of the blood. Out of the cell one is
   * infecting takes the action button (`act`) or a dash, and into the blood only the button does it: vessels are everywhere, and whoever
   * dashes in a fight does not want to end up in one.
   */
  crossSeconds(c: Contact, at: V3, where: Where, act: boolean, dash: boolean): number | null {
    if (c.what === "edge" || c.what === "nucleus") return null;
    if (c.what === "cell") {
      if (!this.world.data.cells[c.id].enter || (where === c.id && !act && !dash)) return null;
      // Whoever only brushed against a cell in a fight used to be inside before they knew it. The button and a dash mean it.
      return where === c.id || act || dash ? 0.22 : 0.9;
    }
    const t = this.world.data.tubes[c.id];
    if (!t || t.kind === "trunk") return null;
    const organ = this.world.organAt(at.x, at.y, at.z);
    if (organ < 0) return null;
    // Out of an organ that burns, everybody gets into the blood, and stays in it until it has carried them away.
    const burning = this.leaving[organ] === 1;
    if (where === TUBE ? burning : !burning && !act) return null;
    return this.world.data.organs[organ].wall;
  }

  /** The other side of a wall: the first place along -n with room for a ball of radius r. */
  beyond(where: Where, p: V3, nx: number, ny: number, nz: number, r: number): { p: V3; where: Where } | null {
    for (let s = r + 0.6; s < r + 7; s += 0.5) {
      const q = { x: p.x - nx * s, y: p.y - ny * s, z: p.z - nz * s };
      const to = this.whereIs(q.x, q.y, q.z, r * 0.35);
      if (to === null || to === where) continue;
      if (this.settle(to, q, r + 0.05) && len3(q.x - p.x, q.y - p.y, q.z - p.z) < r + 8) return { p: q, where: to };
    }
    return null;
  }

  /** How much of the way from a to b is free for a ball of radius r: 1 is all of it. */
  reach(where: Where, a: V3, b: V3, r: number): number {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const l = len3(dx, dy, dz);
    if (l < 1e-6) return 1;
    let t = 0;
    for (let i = 0; i < 96 && t < l; i++) {
      const k = t / l;
      const free = this.clearance(where, a.x + dx * k, a.y + dy * k, a.z + dz * k) - r;
      if (free < 0.02) return k;
      // Distances are only first-order right, so step a little short.
      t += Math.max(0.15, free * 0.85);
    }
    return Math.min(1, t / l);
  }
}
