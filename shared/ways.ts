import { RUN, WADE } from "./body.ts";
import { clamp, type V3 } from "./math.ts";
import type { Circle } from "./fever.ts";
import { FINEST, GRID, KINDS, OPEN, type Land, type Space } from "./land.ts";

/** Units that whoever goes along a way keeps from walls. A germ is .95, the body of a white cell a little more. */
const WIDE = 1.7;
/** Steeper than this nobody gets up. The same number as in body.ts, with something to spare. */
const STEEP = 1.12;
/** What a unit of the way that is left is thought to cost. Down a river it can be a little less, but looking for that would mean to look everywhere. */
const BEST = 0.85;
const FREE = -1;
const WALL = -2;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
/** For each of them the way back. */
const OPPOSITE = AROUND.map(([i, j]) => AROUND.findIndex(([x, z]) => x === -i && z === -j));
/** Most points looked at before a search gives up. */
const MOST = 40000;
/** Squares of so many points each way. */
const ROUGH = { of: 4, nx: Math.ceil(GRID.nx / 4), nz: Math.ceil(GRID.nz / 4) } as const;
/** Units a second at which a germ swims. */
const SWIM = RUN * WADE;

/** Finds ways over the land, round whatever stands on it: for bots and white cells, and for a germ that goes somewhere by itself. */
export class Ways {
  /** For every point of the ground: free, a wall, or the cell that stands there. Once that has burst, it is free. */
  readonly block: Int16Array;
  /** Points that can be got to from the heart. There may be pockets that cannot. */
  private readonly main: Uint8Array;
  private readonly cost: Float32Array;
  private readonly from: Int32Array;
  private readonly stamp: Uint32Array;
  private readonly done: Uint32Array;
  private round = 0;
  /** Points in a river or a lake. */
  private readonly wet: Uint8Array;
  /** The land in large squares: for each a bit for every side one can step out of it to, in the order of AROUND. 0: nobody walks there. */
  private readonly rough: Uint8Array;

  constructor(private readonly land: Land) {
    const n = GRID.nx * GRID.nz;
    this.block = new Int16Array(n).fill(FREE);
    this.cost = new Float32Array(n);
    this.from = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.done = new Uint32Array(n);
    for (let o = 0; o < n; o++) {
      const [x, z] = this.at(o);
      if (KINDS[land.kinds[o]] === "outside" || land.edge(x, z) < 7) {
        this.block[o] = WALL;
        continue;
      }
      const y = land.floor(x, z) + 1;
      if (land.solidsNear(x, z).some((i) => land.solidDistance(i, x, y, z) < WIDE)) this.block[o] = WALL;
      else for (const i of land.cellsNear(x, z)) if (land.cellDistance(i, x, y, z) < WIDE) this.block[o] = i;
    }
    this.wet = Uint8Array.from(land.water, (w, i) => (w > land.height[i] ? 1 : 0));
    this.main = this.flood();
    this.rough = new Uint8Array(ROUGH.nx * ROUGH.nz);
    const square = (o: number) => [Math.floor((o % GRID.nx) / ROUGH.of), Math.floor(Math.floor(o / GRID.nx) / ROUGH.of)] as const;
    for (const o of this.points()) for (const [i, j] of AROUND) {
      if (this.pace(o, i, j, null) === Infinity) continue;
      const [[ax, az], [bx, bz]] = [square(o), square(o + i + j * GRID.nx)];
      const side = AROUND.findIndex(([x, z]) => x === bx - ax && z === bz - az);
      if (side >= 0) this.rough[ax + az * ROUGH.nx] |= 1 << side;
    }
  }

  at(o: number): [number, number] {
    return [GRID.x0 + (o % GRID.nx) * GRID.step, GRID.z0 + Math.floor(o / GRID.nx) * GRID.step];
  }
  open(o: number, burst: Uint8Array | null): boolean {
    const b = this.block[o];
    return b === FREE || (b >= 0 && burst !== null && burst[b] === 1);
  }
  /** Whether one gets from a point to the one beside it. */
  private readonly stream: V3 = { x: 0, y: 0, z: 0 };
  /** Units a second that a swimmer gets on in a direction, holding against the stream across it. Below zero where the stream wins. */
  private speed(o: number, i: number, j: number): number {
    const f = this.land.flow(...this.at(o), this.stream);
    const l = i !== 0 && j !== 0 ? 0.7071 : 1;
    const with_ = (f.x * i + f.z * j) * l;
    const off = f.x * f.x + f.z * f.z - with_ * with_;
    return off >= SWIM * SWIM ? -1 : with_ + Math.sqrt(SWIM * SWIM - off);
  }
  /** Which way to run or swim in order to get on in the direction of a spot, whatever the stream does: a direction of length 1. */
  toward(p: V3, x: number, z: number): { x: number; z: number } {
    let [dx, dz] = [x - p.x, z - p.z];
    const d = Math.sqrt(dx * dx + dz * dz) || 1;
    [dx, dz] = [dx / d, dz / d];
    if (!this.land.wet(p.x, p.z)) return { x: dx, z: dz };
    const f = this.land.flow(p.x, p.z, this.stream);
    const along = f.x * dx + f.z * dz;
    // What the stream does across the way has to be made up for.
    const [ox, oz] = [f.x - along * dx, f.z - along * dz];
    const off = Math.sqrt(ox * ox + oz * oz) / SWIM;
    const k = Math.min(off, 0.97);
    const ahead = Math.sqrt(1 - k * k);
    const [ux, uz] = off > 1e-3 ? [ox / off / SWIM, oz / off / SWIM] : [0, 0];
    return { x: dx * ahead - ux * k, z: dz * ahead - uz * k };
  }
  private climbs(o: number, p: number, far: number): boolean {
    const { height, water } = this.land;
    const h = (Math.max(height[p], water[p]) - Math.max(height[o], water[o])) * FINEST;
    return h < STEEP * far;
  }
  /** What the step from a point to the one beside it costs, in units of dry ground. Infinity where nobody gets through. */
  pace(o: number, i: number, j: number, burst: Uint8Array | null): number {
    const p = o + i + j * GRID.nx;
    if (!this.open(p, burst)) return Infinity;
    const slant = i !== 0 && j !== 0;
    // Not between two things that touch.
    if (slant && (!this.open(o + i, burst) || !this.open(o + j * GRID.nx, burst))) return Infinity;
    const far = GRID.step * (slant ? 1.41 : 1);
    if (!this.climbs(o, p, far)) return Infinity;
    if (!this.wet[p]) return far;
    // With the stream it is quicker, against it hardly possible.
    const v = this.speed(p, i, j);
    return v < 2.5 ? Infinity : (far * RUN) / v;
  }
  private flood(): Uint8Array {
    const seen = new Uint8Array(this.block.length);
    const start = this.nearest(0, -250, null, false);
    const list = [start];
    seen[start] = 1;
    for (let o = list.pop(); o !== undefined; o = list.pop()) for (const [i, j] of AROUND) {
      const p = o + i + j * GRID.nx;
      // Both ways, or it would lead into holes that nobody gets out of.
      const far = GRID.step * (i !== 0 && j !== 0 ? 1.41 : 1);
      if (seen[p] || !this.open(p, null) || (i !== 0 && j !== 0 && (!this.open(o + i, null) || !this.open(o + j * GRID.nx, null))) || !this.climbs(o, p, far) || !this.climbs(p, o, far)) continue;
      seen[p] = 1;
      list.push(p);
    }
    return seen;
  }
  /** The free point nearest to a place, or -1. `fits` rules some out. */
  nearest(x: number, z: number, burst: Uint8Array | null = null, main = true, fits: ((o: number) => boolean) | null = null): number {
    const ci = clamp(Math.round((x - GRID.x0) / GRID.step), 1, GRID.nx - 2);
    const cj = clamp(Math.round((z - GRID.z0) / GRID.step), 1, GRID.nz - 2);
    for (let r = 0; r < 14; r++) {
      let best = -1;
      let least = Infinity;
      for (let j = Math.max(1, cj - r); j <= Math.min(GRID.nz - 2, cj + r); j++) for (let i = Math.max(1, ci - r); i <= Math.min(GRID.nx - 2, ci + r); i += Math.abs(j - cj) === r ? 1 : Math.max(1, 2 * r)) {
        const o = j * GRID.nx + i;
        if (!this.open(o, burst) || (main && !this.main[o] && this.block[o] === FREE)) continue;
        const d = Math.hypot(GRID.x0 + i * GRID.step - x, GRID.z0 + j * GRID.step - z);
        if (d < least && (!fits || fits(o))) [best, least] = [o, d];
      }
      if (best >= 0) return best;
    }
    return -1;
  }
  /** Whether the ground between a place and a point lets one walk straight there: no rise on the way that is too steep. */
  slopes(a: { x: number; z: number }, x: number, z: number): boolean {
    const far = Math.hypot(x - a.x, z - a.z);
    const n = Math.ceil(far / 2);
    let before = this.land.floor(a.x, a.z);
    for (let k = 1; k <= n; k++) {
      const h = this.land.floor(a.x + ((x - a.x) * k) / n, a.z + ((z - a.z) * k) / n);
      if (h - before > (STEEP * far) / n) return false;
      before = h;
    }
    return true;
  }
  /** Every point that can be got to on foot. */
  *points(): Generator<number> {
    for (let o = 0; o < this.main.length; o++) if (this.main[o]) yield o;
  }
  /**
   * The longest way that somebody may have from anywhere in one circle into the next without leaving the first, in units. Infinity when somebody is cut off:
   * between two legs there is no land. A rough guess, in squares of sixteen units, but it takes a millisecond.
   */
  longest(from: Circle, into: Circle): number {
    const { nx, nz, of } = ROUGH;
    const side = of * GRID.step;
    const cost = new Float32Array(nx * nz).fill(Infinity);
    const heap = new Heap();
    // The last circle is a point.
    const inside = (c: Circle, i: number, j: number, more = 0) => Math.hypot(GRID.x0 + (i + 0.5) * side - c.x, GRID.z0 + (j + 0.5) * side - c.z) < Math.max(c.r, side) + more;
    let left = 0;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      if (!this.rough[i + j * nx] || !inside(from, i, j)) continue;
      left++;
      if (inside(into, i, j)) heap.push(i + j * nx, (cost[i + j * nx] = 0));
    }
    let longest = 0;
    while (heap.size > 0 && left > 0) {
      const o = heap.pop();
      if (cost[o] < 0) continue;
      const here = cost[o];
      // Below zero: done with.
      cost[o] = -1;
      const [oi, oj] = [o % nx, Math.floor(o / nx)];
      if (inside(from, oi, oj)) {
        longest = here;
        left--;
      }
      for (const [k, [i, j]] of AROUND.entries()) {
        const p = oi + i + (oj + j) * nx;
        // One comes from there to here, so it is the opposite side of that one that counts.
        // At the rim of the first there is always a corner from which one has to step out of it for a moment.
        if (!inside(from, oi + i, oj + j, side * 2) || !((this.rough[p] ?? 0) & (1 << OPPOSITE[k]))) continue;
        const c = here + side * (i !== 0 && j !== 0 ? 1.41 : 1);
        if (c < cost[p]) heap.push(p, (cost[p] = c));
      }
    }
    // One square at the tip of a finger hangs together with nothing.
    return left > 1 ? Infinity : longest;
  }
  /** Whether a point can be got to on foot. */
  reaches(x: number, z: number): boolean {
    const o = this.nearest(x, z, null, false);
    return o >= 0 && this.main[o] === 1;
  }

  /**
   * Corners of a way from a to b, b being the last: x, z, x, z. Null when there is none. It ends beside a cell that stands at b.
   * `dread` makes a place cost more than its length, for whoever wants to keep out of the fire.
   */
  find(space: Space, a: V3, b: V3, dread: ((x: number, z: number) => number) | null = null): number[] | null {
    const { burst } = space;
    // The nearest point may lie beyond a ridge, where somebody in a hollow cannot go straight.
    let start = this.nearest(a.x, a.z, burst, true, (o) => this.slopes(a, ...this.at(o)));
    if (start < 0) start = this.nearest(a.x, a.z, burst);
    let goal = this.nearest(b.x, b.z, burst, true, (o) => {
      const [x, z] = this.at(o);
      return this.slopes({ x, z }, b.x, b.z);
    });
    if (goal < 0) goal = this.nearest(b.x, b.z, burst);
    if (start < 0 || goal < 0) return null;
    if (start === goal) return [b.x, b.z];
    this.round++;
    const { cost, from, stamp, done, round } = this;
    const nx = GRID.nx;
    const [gi, gj] = [goal % nx, Math.floor(goal / nx)];
    const left = (o: number) => {
      const [i, j] = [Math.abs((o % nx) - gi), Math.abs(Math.floor(o / nx) - gj)];
      return GRID.step * (Math.max(i, j) + 0.41 * Math.min(i, j));
    };
    const heap = new Heap();
    stamp[start] = round;
    cost[start] = 0;
    from[start] = -1;
    heap.push(start, 0);
    let looked = 0;
    let found = false;
    while (heap.size > 0 && looked < MOST) {
      const o = heap.pop();
      // Reached before on a shorter way.
      if (done[o] === round) continue;
      done[o] = round;
      looked++;
      if (o === goal) {
        found = true;
        break;
      }
      for (const [i, j] of AROUND) {
        const p = o + i + j * nx;
        let c = cost[o] + this.pace(o, i, j, burst);
        if (c === Infinity) continue;
        if (dread) c += GRID.step * (i !== 0 && j !== 0 ? 1.41 : 1) * dread(GRID.x0 + (p % nx) * GRID.step, GRID.z0 + Math.floor(p / nx) * GRID.step);
        if (stamp[p] === round && cost[p] <= c) continue;
        stamp[p] = round;
        cost[p] = c;
        from[p] = o;
        heap.push(p, c + left(p) * BEST);
      }
    }
    if (!found) return null;
    const nodes: number[] = [];
    for (let o = goal; o >= 0; o = from[o]) nodes.push(o);
    nodes.reverse();
    const out = this.corners(a, nodes, burst);
    out[out.length - 2] = b.x;
    out[out.length - 1] = b.z;
    return out;
  }
  /** Of a way from point to point only the corners: x, z, x, z. From each one straight on to the furthest that can be walked to. `a` is where somebody stands who goes it. */
  corners(a: V3, nodes: readonly number[], burst: Uint8Array | null): number[] {
    const out: number[] = [];
    // Whoever is some way off the first point has to get there before turning the first corner.
    const [sx, sz] = this.at(nodes[0]);
    const [fx, fz] = this.at(nodes[1]);
    if (Math.hypot(sx - a.x, sz - a.z) > GRID.step || !this.slopes(a, fx, fz)) out.push(sx, sz);
    let at = 0;
    while (at < nodes.length - 1) {
      let to = Math.min(nodes.length - 1, at + 14);
      while (to > at + 1 && !this.straight(nodes[at], nodes[to], burst)) to--;
      out.push(...this.at(nodes[to]));
      at = to;
    }
    return out;
  }
  /** Whether one can walk from one point to another in a straight line. Not through a river: its stream makes the way through it. */
  private straight(a: number, b: number, burst: Uint8Array | null): boolean {
    const nx = GRID.nx;
    const [ai, aj, bi, bj] = [a % nx, Math.floor(a / nx), b % nx, Math.floor(b / nx)];
    const n = Math.max(Math.abs(bi - ai), Math.abs(bj - aj)) * 2;
    let before = a;
    for (let k = 1; k <= n; k++) {
      const o = Math.round(aj + ((bj - aj) * k) / n) * nx + Math.round(ai + ((bi - ai) * k) / n);
      if (o === before) continue;
      if (!this.open(o, burst) || this.wet[o] || !this.climbs(before, o, GRID.step)) return false;
      before = o;
    }
    return true;
  }
  /** Whether the straight line between two places is free to walk. */
  walk(space: Space | null, a: V3, b: V3): boolean {
    const burst = space?.burst ?? null;
    const [s, g] = [this.nearest(a.x, a.z, burst), this.nearest(b.x, b.z, burst)];
    return s >= 0 && g >= 0 && this.straight(s, g, burst);
  }
}

/** The smallest first. */
class Heap {
  private readonly items: number[] = [];
  private readonly keys: number[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: number, key: number): void {
    const { items, keys } = this;
    let i = items.length;
    items.push(item);
    keys.push(key);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (keys[up] <= key) break;
      items[i] = items[up];
      keys[i] = keys[up];
      i = up;
    }
    items[i] = item;
    keys[i] = key;
  }
  pop(): number {
    const { items, keys } = this;
    const top = items[0];
    const item = items.pop() as number;
    const key = keys.pop() as number;
    if (items.length > 0) {
      let i = 0;
      for (;;) {
        let k = i * 2 + 1;
        if (k >= items.length) break;
        if (k + 1 < items.length && keys[k + 1] < keys[k]) k++;
        if (keys[k] >= key) break;
        items[i] = items[k];
        keys[i] = keys[k];
        i = k;
      }
      items[i] = item;
      keys[i] = key;
    }
    return top;
  }
}
export { OPEN };

/** How far into a circle a way leads, as a part of its radius: with the last steps as a race somebody always loses it. */
const INSIDE = 0.85;
/** Points looked at in one go. All of them at once, some sixty thousand, would be a hitch in the picture. */
const AT_ONCE = 700;
/**
 * The way on foot into a circle, from wherever somebody is who walks by themselves and so never keeps to it. For every circle the land is gone through once,
 * from the circle outwards, until it has got to them. The straight line will not do: it may cross the gap between two legs. Cells that have burst are gone
 * round like the others: what they leave free would else be an island in land that has been gone through before.
 */
export class WayIn {
  /** What it costs from a point into the circle, and the point that comes next on the way. -1: one is there. */
  private readonly cost = new Float32Array(GRID.nx * GRID.nz);
  private readonly next = new Int32Array(GRID.nx * GRID.nz);
  /** Points for which that is known for good. */
  private readonly sure = new Uint8Array(GRID.nx * GRID.nz);
  private heap = new Heap();
  private into: Circle | null = null;
  /**
   * The way as it was found last, from the next corner on, how near one has come to that, and how often it has been asked for since. It is kept until somebody
   * strays from it: looked for at every step, it led round the left side of a thing and then round the right one, and whoever followed it stood still.
   */
  private corners: { x: number; z: number }[] = [];
  private near = Infinity;
  private age = 0;
  constructor(private readonly ways: Ways) {}

  /** To be asked again and again: null as long as it is not known, for a second or two. Straight on for somebody from whom no way leads into it. */
  from(p: V3, c: Circle): readonly { x: number; z: number }[] | null {
    if (!this.into || Math.hypot(this.into.x - c.x, this.into.z - c.z) + Math.abs(this.into.r - c.r) > 1) this.begin(c);
    const { ways, next, sure } = this;
    const far = (q: { x: number; z: number }) => Math.hypot(q.x - p.x, q.z - p.z);
    while (this.corners.length > 1) {
      const [a, b] = this.corners;
      // There, or past it already and with a free way to the one after it.
      if (!(far(a) < 2.8 && ways.slopes(p, b.x, b.z)) && !(far(b) < Math.hypot(b.x - a.x, b.z - a.z) && ways.walk(null, p, { ...b, y: 0 }))) break;
      this.corners.shift();
      this.near = Infinity;
    }
    if (this.corners.length > 0 && far(this.corners[0]) < this.near + 8 && ++this.age < 300) {
      this.near = Math.min(this.near, far(this.corners[0]));
      return this.corners;
    }
    let start = ways.nearest(p.x, p.z, null, true, (o) => ways.slopes(p, ...ways.at(o)));
    if (start < 0) start = ways.nearest(p.x, p.z);
    if (start < 0) return [straightInto(p, c)];
    this.look(start);
    if (!sure[start]) return this.heap.size > 0 ? null : [straightInto(p, c)];
    const nodes: number[] = [];
    for (let o = start; o >= 0; o = next[o]) nodes.push(o);
    const list = nodes.length > 1 ? ways.corners(p, nodes, null) : ways.at(start);
    this.corners = Array.from({ length: list.length / 2 }, (_, i) => ({ x: list[i * 2], z: list[i * 2 + 1] }));
    this.near = far(this.corners[0]);
    this.age = 0;
    return this.corners;
  }
  private begin(c: Circle): void {
    this.into = { x: c.x, z: c.z, r: c.r };
    this.corners = [];
    this.cost.fill(Infinity);
    this.sure.fill(0);
    this.heap = new Heap();
    // Only its rim: nobody asks for the way from the middle.
    const r = c.r * INSIDE;
    for (const o of this.ways.points()) {
      const [x, z] = this.ways.at(o);
      const d = Math.hypot(x - c.x, z - c.z);
      if (d > Math.max(r, GRID.step * 2) || d < r - GRID.step * 1.5) continue;
      this.cost[o] = 0;
      this.next[o] = -1;
      this.heap.push(o, 0);
    }
  }
  private look(start: number): void {
    const { cost, next, sure, heap, ways } = this;
    for (let k = 0; k < AT_ONCE && heap.size > 0 && !sure[start]; k++) {
      const o = heap.pop();
      if (sure[o]) continue;
      sure[o] = 1;
      for (const [i, j] of AROUND) {
        const p = o + i + j * GRID.nx;
        if (sure[p] || !ways.open(p, null)) continue;
        // One comes from there to here.
        const c = cost[o] + ways.pace(p, -i, -j, null);
        if (c >= cost[p]) continue;
        cost[p] = c;
        next[p] = o;
        heap.push(p, c);
      }
    }
  }
}
/** The nearest spot well inside of a circle, for whoever flies. */
export function straightInto(p: { x: number; z: number }, c: Circle): { x: number; z: number } {
  const [dx, dz] = [p.x - c.x, p.z - c.z];
  const k = Math.min(1, (c.r * INSIDE) / (Math.hypot(dx, dz) || 1));
  return { x: c.x + dx * k, z: c.z + dz * k };
}
/** Units along a way, and the spot that lies so many units ahead on it. */
export function along(p: { x: number; z: number }, way: readonly { x: number; z: number }[], ahead: number): { length: number; x: number; z: number } {
  let [x, z, length] = [p.x, p.z, 0];
  let spot: { x: number; z: number } | null = null;
  for (const q of way) {
    const d = Math.hypot(q.x - x, q.z - z);
    if (!spot && length + d >= ahead) spot = { x: x + ((q.x - x) * (ahead - length)) / (d || 1), z: z + ((q.z - z) * (ahead - length)) / (d || 1) };
    [x, z, length] = [q.x, q.z, length + d];
  }
  return { length, ...(spot ?? { x, z }) };
}

/** Ticks after which a way is looked for again although its end has not moved. */
const STALE = 45;
/** Leads somebody to a spot, which may move, round whatever is in between. */
export class Route {
  private corners: number[] = [];
  private goal: { x: number; z: number } | null = null;
  private left = 0;
  private wait = 0;
  constructor(private readonly ways: Ways) {}

  clear(): void {
    this.corners = [];
    this.goal = null;
    this.wait = 0;
  }
  /** The last time there was no way. */
  get lost(): boolean {
    return this.goal !== null && this.corners.length === 0 && this.wait > 0;
  }
  /** Units of the way that are left, as far as is known. */
  length(p: V3): number {
    let [x, z, sum] = [p.x, p.z, 0];
    for (let i = 0; i < this.corners.length; i += 2) {
      sum += Math.hypot(this.corners[i] - x, this.corners[i + 1] - z);
      [x, z] = [this.corners[i], this.corners[i + 1]];
    }
    return sum;
  }
  /**
   * Which way to run in this tick, or null when it is there or there is no way. `may`: whether a search is allowed now, for whoever has to keep an eye on
   * the time. `dread`: see `Ways.find`.
   */
  lead(space: Space, p: V3, goal: { x: number; z: number }, may = true, dread: ((x: number, z: number) => number) | null = null): { x: number; z: number } | null {
    this.left--;
    this.wait--;
    const c = this.corners;
    const moved = this.goal === null || Math.hypot(goal.x - this.goal.x, goal.z - this.goal.z) > 4;
    // Swept or thrown off it.
    const off = c.length > 0 && this.near !== null && Math.hypot(c[0] - p.x, c[1] - p.z) > this.near + 9;
    if ((moved || off || this.left <= 0) && may && this.wait <= 0) {
      this.goal = { x: goal.x, z: goal.z };
      this.left = STALE;
      this.corners = this.ways.find(space, p, { x: goal.x, y: 0, z: goal.z }, dread) ?? [];
      // Finding out that there is no way takes longest of all.
      if (this.corners.length === 0) this.wait = 40;
      this.near = null;
    }
    const n = this.corners;
    // A corner is passed once it is near, and the next one can be run at from here: in a hollow one first has to get right onto it.
    for (;;) {
      if (n.length <= 2) break;
      const d = Math.hypot(n[0] - p.x, n[1] - p.z);
      if (d >= 2.8 || (d >= 0.6 && !this.ways.slopes(p, n[2], n[3]))) break;
      n.splice(0, 2);
      this.near = null;
    }
    if (n.length === 0) return null;
    const d = Math.hypot(n[0] - p.x, n[1] - p.z);
    this.near = Math.min(this.near ?? Infinity, d);
    if (n.length === 2 && d < 0.6) return null;
    return this.ways.toward(p, n[0], n[1]);
  }
  /** How near it has come to the next corner. */
  private near: number | null = null;
}
