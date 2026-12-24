import { clamp, dcos, dsin, hypot, makeRng, type Rng } from "./math.ts";

/** Upright cylinder with a flat, walkable top, unless the top is out of reach. */
export interface Cyl {
  kind: "cyl";
  x: number;
  z: number;
  r: number;
  y0: number;
  y1: number;
  /** Highest point a bug can climb to. Equal to y1 when the top can be stood on. */
  climbTo: number;
}
/** Upright box turned by yaw. */
export interface Box {
  kind: "box";
  x: number;
  z: number;
  hx: number;
  hz: number;
  cos: number;
  sin: number;
  y0: number;
  y1: number;
  climbTo: number;
}
export type Collider = Cyl | Box;

export interface Prop {
  model: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  scaleY: number;
}
/** Throws up anyone who lands on it. */
export interface Pad {
  x: number;
  y: number;
  z: number;
  r: number;
  power: number;
}
export interface Poi {
  name: string;
  x: number;
  z: number;
}
export interface RidePoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export const HALF = 156;
export const CELL = 2;
const N = Math.round((HALF * 2) / CELL) + 1;
const BUCKET = 8;
const BUCKETS = Math.ceil((HALF * 2) / BUCKET);

export interface ArenaSpec {
  /** Raw ground shape, sampled once into the height grid. */
  ground: (x: number, z: number) => number;
  /** Velocity of the bloodstream, zero outside it. */
  flow: (x: number, z: number) => { x: number; z: number };
  /** Fluid surface. Ground below it is under blood or acid. */
  fluidY: number;
  isAcid: (x: number, z: number) => boolean;
  /** Where feet may go. Slopes block too; this is the hard outer edge. */
  inside: (x: number, z: number) => boolean;
  ride: (u: number, turn: number) => RidePoint;
  rideSeconds: number;
  pois: Poi[];
  populate: (b: ArenaBuilder) => void;
}

export interface PropShape {
  /** Collider radius for a round prop, or half extents for a boxy one; before scale. */
  r?: number;
  hx?: number;
  hz?: number;
  h: number;
  /** Climbable, but the top is out of reach (tall strands). */
  climbTo?: number;
}

export class ArenaBuilder {
  readonly rng: Rng;
  constructor(
    readonly arena: Arena,
    seed: number,
  ) {
    this.rng = makeRng(seed);
  }

  /** Puts a model on the ground and, when a shape is given, makes it solid. */
  place(model: string, x: number, z: number, scale: number, yaw: number, shape?: PropShape, sink = 0): void {
    const y = this.arena.groundAt(x, z) - sink * scale;
    this.arena.props.push({ model, x, y, z, yaw, scale, scaleY: scale });
    if (!shape) return;
    const y1 = y + shape.h * scale;
    const climbTo = shape.climbTo === undefined ? y1 : y + shape.climbTo;
    if (shape.r !== undefined) {
      this.arena.addCollider({ kind: "cyl", x, z, r: shape.r * scale, y0: y - 6, y1, climbTo });
    } else {
      const hx = (shape.hx ?? 1) * scale;
      const hz = (shape.hz ?? 1) * scale;
      this.arena.addCollider({ kind: "box", x, z, hx, hz, cos: dcos(yaw), sin: dsin(yaw), y0: y - 6, y1, climbTo });
    }
  }

  pad(model: string, x: number, z: number, scale: number, r: number, h: number, power: number): void {
    const y = this.arena.groundAt(x, z);
    this.arena.props.push({ model, x, y, z, yaw: this.rng() * 6, scale, scaleY: scale });
    this.arena.pads.push({ x, y: y + h * scale, z, r: r * scale, power });
  }

  /** A healthy cell to infect. Drawn on its own, because it changes during a match. */
  hostCell(x: number, z: number, scale: number): void {
    const y = this.arena.groundAt(x, z) - 0.3;
    this.arena.hostCells.push({ x, y, z, scale });
    this.arena.addCollider({ kind: "cyl", x, z, r: 1.75 * scale, y0: y - 6, y1: y + 3.3 * scale, climbTo: y + 3.3 * scale });
  }

  clear(x: number, z: number, r: number): boolean {
    if (!this.arena.spec.inside(x, z)) return false;
    for (const p of this.arena.pads) if (hypot(p.x - x, p.z - z) < p.r + r) return false;
    let free = true;
    this.arena.eachNear(x, z, r, (c) => {
      const reach = c.kind === "cyl" ? c.r : Math.max(c.hx, c.hz);
      if (hypot(c.x - x, c.z - z) < reach + r) free = false;
    });
    return free;
  }

  /** Tries random spots until `count` land. Misses outside `where` are cheap, so a small organ gets many. */
  scatter(count: number, gap: number, where: (x: number, z: number) => boolean, put: (x: number, z: number) => void): void {
    let left = count;
    let crowded = count * 14;
    for (let tries = count * 500; tries > 0 && left > 0 && crowded > 0; tries--) {
      const x = (this.rng() * 2 - 1) * HALF;
      const z = (this.rng() * 2 - 1) * HALF;
      if (!this.arena.spec.inside(x, z) || !where(x, z)) continue;
      if (!this.clear(x, z, gap)) {
        crowded--;
        continue;
      }
      put(x, z);
      left--;
    }
  }
}

export class Arena {
  readonly heights = new Float32Array(N * N);
  private readonly flowX = new Float32Array(N * N);
  private readonly flowZ = new Float32Array(N * N);
  readonly n = N;
  readonly colliders: Collider[] = [];
  readonly props: Prop[] = [];
  readonly pads: Pad[] = [];
  /** Healthy body cells that can be infected for loot. They stay solid afterwards, as husks. */
  readonly hostCells: { x: number; y: number; z: number; scale: number }[] = [];
  private readonly buckets: Collider[][] = Array.from({ length: BUCKETS * BUCKETS }, () => []);

  constructor(readonly spec: ArenaSpec) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const x = i * CELL - HALF;
        const z = j * CELL - HALF;
        this.heights[j * N + i] = spec.ground(x, z);
        const f = spec.flow(x, z);
        this.flowX[j * N + i] = f.x;
        this.flowZ[j * N + i] = f.z;
      }
    }
    spec.populate(new ArenaBuilder(this, 1914));
  }

  private sample(grid: Float32Array, x: number, z: number): number {
    const gx = clamp((x + HALF) / CELL, 0, N - 1.001);
    const gz = clamp((z + HALF) / CELL, 0, N - 1.001);
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const k = j * N + i;
    // Same diagonal split as the terrain mesh, so feet touch exactly what is drawn.
    if (fx + fz <= 1) return grid[k] + (grid[k + 1] - grid[k]) * fx + (grid[k + N] - grid[k]) * fz;
    const d = grid[k + N + 1];
    return d + (grid[k + N] - d) * (1 - fx) + (grid[k + 1] - d) * (1 - fz);
  }

  groundAt(x: number, z: number): number {
    return this.sample(this.heights, x, z);
  }
  isFluid(x: number, z: number): boolean {
    return this.groundAt(x, z) < this.spec.fluidY - 0.25;
  }
  flowAt(x: number, z: number): { x: number; z: number } {
    return { x: this.sample(this.flowX, x, z), z: this.sample(this.flowZ, x, z) };
  }

  addCollider(c: Collider): void {
    this.colliders.push(c);
    const reach = c.kind === "cyl" ? c.r : hypot(c.hx, c.hz);
    this.eachBucket(c.x, c.z, reach, (b) => b.push(c));
  }

  private eachBucket(x: number, z: number, r: number, fn: (b: Collider[]) => void): void {
    const i0 = clamp(Math.floor((x - r + HALF) / BUCKET), 0, BUCKETS - 1);
    const i1 = clamp(Math.floor((x + r + HALF) / BUCKET), 0, BUCKETS - 1);
    const j0 = clamp(Math.floor((z - r + HALF) / BUCKET), 0, BUCKETS - 1);
    const j1 = clamp(Math.floor((z + r + HALF) / BUCKET), 0, BUCKETS - 1);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(this.buckets[j * BUCKETS + i]);
  }

  /** Visits colliders near a point. A collider that spans buckets may be visited more than once. */
  eachNear(x: number, z: number, r: number, fn: (c: Collider) => void): void {
    this.eachBucket(x, z, r, (b) => {
      for (const c of b) fn(c);
    });
  }

  /** Highest thing to stand on at a point, ignoring tops above `y + step`. */
  floorAt(x: number, z: number, y: number, step: number): number {
    let best = this.groundAt(x, z);
    this.eachNear(x, z, 0.1, (c) => {
      if (c.climbTo >= c.y1 && c.y1 > best && c.y1 <= y + step && penetration(c, x, z, 0) > 0) best = c.y1;
    });
    return best;
  }

  /** True when nothing solid stands between two points. */
  lineClear(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const len = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2);
    const steps = Math.max(1, Math.ceil(len / 0.8));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if (this.solidAt(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, 0)) return false;
    }
    return true;
  }

  solidAt(x: number, y: number, z: number, r: number): boolean {
    if (y < this.groundAt(x, z)) return true;
    let hit = false;
    this.eachNear(x, z, r, (c) => {
      if (!hit && y < c.y1 && y > c.y0 && penetration(c, x, z, r) > 0) hit = true;
    });
    return hit;
  }
}

/** How deep a circle of radius r sits inside a collider's outline. Positive means overlapping. */
export function penetration(c: Collider, x: number, z: number, r: number): number {
  const dx = x - c.x;
  const dz = z - c.z;
  if (c.kind === "cyl") return c.r + r - hypot(dx, dz);
  const lx = Math.abs(dx * c.cos - dz * c.sin) - c.hx;
  const lz = Math.abs(dx * c.sin + dz * c.cos) - c.hz;
  if (lx <= 0 && lz <= 0) return r - Math.max(lx, lz);
  return r - hypot(Math.max(lx, 0), Math.max(lz, 0));
}

/** Pushes a circle out of a collider. Returns the outward normal, or null when they do not touch. */
export function pushOut(c: Collider, p: { x: number; z: number }, r: number): { nx: number; nz: number } | null {
  const dx = p.x - c.x;
  const dz = p.z - c.z;
  if (c.kind === "cyl") {
    const d = hypot(dx, dz);
    const depth = c.r + r - d;
    if (depth <= 0) return null;
    const nx = d > 1e-5 ? dx / d : 1;
    const nz = d > 1e-5 ? dz / d : 0;
    p.x += nx * depth;
    p.z += nz * depth;
    return { nx, nz };
  }
  const lx = dx * c.cos - dz * c.sin;
  const lz = dx * c.sin + dz * c.cos;
  const ox = Math.abs(lx) - c.hx;
  const oz = Math.abs(lz) - c.hz;
  if (ox >= r || oz >= r) return null;
  let nlx = 0;
  let nlz = 0;
  let depth: number;
  if (ox > 0 && oz > 0) {
    const d = hypot(ox, oz);
    if (d >= r) return null;
    nlx = (Math.sign(lx) * ox) / d;
    nlz = (Math.sign(lz) * oz) / d;
    depth = r - d;
  } else if (ox > oz) {
    nlx = Math.sign(lx) || 1;
    depth = r - ox;
  } else {
    nlz = Math.sign(lz) || 1;
    depth = r - oz;
  }
  const nx = nlx * c.cos + nlz * c.sin;
  const nz = -nlx * c.sin + nlz * c.cos;
  p.x += nx * depth;
  p.z += nz * depth;
  return { nx, nz };
}
