import { HALF, penetration, type Arena } from "../shared/arena.ts";
import { getBody } from "../shared/human.ts";
import { clamp, hypot, type Rng } from "../shared/math.ts";

const CELL = 2.6;
const N = Math.round((HALF * 2) / CELL);
const MAX_RISE = CELL * 1.45;
const NEIGHBOURS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414],
] as const;

export interface Point {
  x: number;
  z: number;
}

/** Walkable cells of an arena, for bots and for anything that must land somewhere reachable. */
export class Nav {
  private readonly open = new Uint8Array(N * N);
  private readonly height = new Float32Array(N * N);
  /** Every cell of the largest connected area. */
  readonly cells: Point[] = [];

  constructor(arena: Arena) {
    const raw = new Uint8Array(N * N);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const p = this.centre(j * N + i);
        const y = arena.groundAt(p.x, p.z);
        this.height[j * N + i] = y;
        let free = arena.spec.inside(p.x, p.z) && !arena.spec.isAcid(p.x, p.z);
        arena.eachNear(p.x, p.z, 1, (c) => {
          if (free && c.y1 - y > 0.55 && c.y0 < y + 1.7 && penetration(c, p.x, p.z, 0.75) > 0) free = false;
        });
        for (const pad of arena.pads) if (hypot(pad.x - p.x, pad.z - p.z) < pad.r + 0.8) free = false;
        raw[j * N + i] = free ? 1 : 0;
      }
    }
    this.keepLargest(raw);
  }

  private keepLargest(raw: Uint8Array): void {
    const label = new Int32Array(N * N);
    let bestLabel = 0;
    let bestSize = 0;
    let next = 0;
    for (let s = 0; s < raw.length; s++) {
      if (!raw[s] || label[s]) continue;
      next++;
      let size = 0;
      const stack = [s];
      label[s] = next;
      while (stack.length > 0) {
        const k = stack.pop() as number;
        size++;
        this.eachStep(k, raw, (m) => {
          if (!label[m]) {
            label[m] = next;
            stack.push(m);
          }
        });
      }
      if (size > bestSize) {
        bestSize = size;
        bestLabel = next;
      }
    }
    for (let k = 0; k < raw.length; k++) {
      if (label[k] !== bestLabel) continue;
      this.open[k] = 1;
      this.cells.push(this.centre(k));
    }
  }

  private eachStep(k: number, grid: Uint8Array, fn: (m: number, cost: number) => void): void {
    const i = k % N;
    const j = (k - i) / N;
    for (const [di, dj, cost] of NEIGHBOURS) {
      const a = i + di;
      const b = j + dj;
      if (a < 0 || b < 0 || a >= N || b >= N) continue;
      const m = b * N + a;
      if (!grid[m] || Math.abs(this.height[m] - this.height[k]) > MAX_RISE * cost) continue;
      if (cost > 1 && (!grid[j * N + a] || !grid[b * N + i])) continue;
      fn(m, cost);
    }
  }

  private centre(k: number): Point {
    const i = k % N;
    return { x: (i + 0.5) * CELL - HALF, z: ((k - i) / N + 0.5) * CELL - HALF };
  }
  private index(x: number, z: number): number {
    const i = clamp(Math.floor((x + HALF) / CELL), 0, N - 1);
    const j = clamp(Math.floor((z + HALF) / CELL), 0, N - 1);
    return j * N + i;
  }

  walkable(x: number, z: number): boolean {
    return this.open[this.index(x, z)] === 1;
  }

  /** Closest walkable cell to a point, searching outward. */
  private snap(x: number, z: number): number {
    const k = this.index(x, z);
    if (this.open[k]) return k;
    const i0 = k % N;
    const j0 = (k - i0) / N;
    for (let r = 1; r < 14; r++) {
      let best = -1;
      let bestD = Infinity;
      for (let j = j0 - r; j <= j0 + r; j++) {
        for (let i = i0 - r; i <= i0 + r; i++) {
          if (Math.max(Math.abs(i - i0), Math.abs(j - j0)) !== r || i < 0 || j < 0 || i >= N || j >= N) continue;
          if (!this.open[j * N + i]) continue;
          const d = hypot(i - i0, j - j0);
          if (d < bestD) {
            bestD = d;
            best = j * N + i;
          }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  randomIn(rng: Rng, x: number, z: number, r: number): Point | null {
    for (let tries = 0; tries < 30; tries++) {
      const p = this.cells[Math.floor(rng() * this.cells.length)];
      if (hypot(p.x - x, p.z - z) <= r) return p;
    }
    const k = this.snap(x, z);
    return k < 0 ? null : this.centre(k);
  }

  private straight(a: Point, b: Point): boolean {
    const d = hypot(b.x - a.x, b.z - a.z);
    const steps = Math.ceil(d / (CELL * 0.4));
    let last = this.height[this.index(a.x, a.z)];
    for (let s = 1; s <= steps; s++) {
      const k = this.index(a.x + ((b.x - a.x) * s) / steps, a.z + ((b.z - a.z) * s) / steps);
      if (!this.open[k] || Math.abs(this.height[k] - last) > MAX_RISE) return false;
      last = this.height[k];
    }
    return true;
  }

  /** A* with corners cut. Empty when there is no way. */
  path(from: Point, to: Point): Point[] {
    const start = this.snap(from.x, from.z);
    const goal = this.snap(to.x, to.z);
    if (start < 0 || goal < 0) return [];
    if (start === goal) return [to];
    const cost = new Float32Array(N * N).fill(Infinity);
    const came = new Int32Array(N * N).fill(-1);
    const gi = goal % N;
    const gj = (goal - gi) / N;
    const guess = (k: number) => hypot((k % N) - gi, Math.floor(k / N) - gj);
    const heap: { k: number; f: number }[] = [];
    const push = (k: number, f: number) => {
      let i = heap.length;
      heap.push({ k, f });
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].f <= f) break;
        heap[i] = heap[p];
        i = p;
      }
      heap[i] = { k, f };
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop() as { k: number; f: number };
      if (heap.length > 0) {
        let i = 0;
        for (;;) {
          let c = i * 2 + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1].f < heap[c].f) c++;
          if (heap[c].f >= last.f) break;
          heap[i] = heap[c];
          i = c;
        }
        heap[i] = last;
      }
      return top;
    };
    cost[start] = 0;
    push(start, guess(start));
    while (heap.length > 0) {
      const { k, f } = pop();
      if (k === goal) break;
      if (f > cost[k] + guess(k) + 1e-3) continue;
      this.eachStep(k, this.open, (m, c) => {
        const g = cost[k] + c;
        if (g < cost[m] - 1e-6) {
          cost[m] = g;
          came[m] = k;
          push(m, g + guess(m));
        }
      });
    }
    if (came[goal] < 0) return [];
    const cells: Point[] = [this.walkable(to.x, to.z) ? to : this.centre(goal)];
    for (let k = came[goal]; k !== start && k >= 0; k = came[k]) cells.push(this.centre(k));
    cells.reverse();
    const out: Point[] = [];
    let at = from;
    for (let i = 0; i < cells.length; i++) {
      const next = cells[i + 1];
      if (next && this.straight(at, next)) continue;
      out.push(cells[i]);
      at = cells[i];
    }
    return out;
  }
}

let bodyNav: Nav | null = null;
export function getNav(): Nav {
  bodyNav ??= new Nav(getBody());
  return bodyNav;
}
