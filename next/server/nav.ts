import { BODY_R } from "../shared/body.ts";
import { clamp, gap, len3, makeRng, type Rng, type V3 } from "../shared/math.ts";
import { ORGANS, Space, TISSUE, TUBE, type Where, type World } from "../shared/world.ts";

/** Units a swimmer covers in a second, for turning distances into travel times. */
const SWIM = 13;
const SPACING = 13;
const LINK = 25;
/** A bit slimmer than a germ, so a link stays usable for one that hugs the wall. */
const FIT = BODY_R * 0.9;

export interface Spot extends V3 {
  where: Where;
  organ: number;
}

/**
 * Places to go and the ways between them: open spots in the tissue, points along every vessel, and the inside of every cell
 * that can be entered. Links know which way the blood runs and what it costs to squeeze through a wall.
 */
export class Nav {
  readonly spots: Spot[] = [];
  /** Per spot: the spots it leads to, and the seconds it takes. */
  private readonly to: number[][] = [];
  private readonly cost: number[][] = [];
  /** Spots by organ and kind, for picking somewhere to go. */
  readonly tissue: number[][] = ORGANS.map(() => []);
  readonly vessels: number[][] = ORGANS.map(() => []);
  readonly trunk: number[] = [];
  /** Per organ: the first spot of the branch that leads in, and the last of the one that leads out. */
  private readonly enters: number[] = [];
  private readonly leaves: number[] = [];
  readonly cellSpot = new Map<number, number>();
  private readonly buckets = new Map<number, number[]>();
  // A* scratch, reused between searches.
  private readonly g: Float32Array;
  private readonly came: Int32Array;
  private readonly seen: Uint32Array;
  private run = 0;
  private readonly heap = new Heap();
  /** Spots with the same number can reach each other without going through a cell. */
  readonly zone: Int32Array;

  constructor(readonly world: World) {
    const space = new Space(world);
    const rng = makeRng(99);
    this.addVessels();
    this.addTissue(space, rng);
    this.linkTissue(space);
    this.addCells(space);
    this.linkWalls(space);
    this.g = new Float32Array(this.spots.length);
    this.came = new Int32Array(this.spots.length);
    this.seen = new Uint32Array(this.spots.length);
    this.zone = new Int32Array(this.spots.length).fill(-1);
    this.spots.forEach((s, i) => {
      if (s.where >= 0 || this.zone[i] >= 0) return;
      const queue = [i];
      this.zone[i] = i;
      while (queue.length > 0) for (const b of this.to[queue.pop() as number]) {
        if (this.zone[b] >= 0 || this.spots[b].where >= 0) continue;
        this.zone[b] = i;
        queue.push(b);
      }
    });
  }

  private add(p: V3, where: Where, organ: number): number {
    const id = this.spots.push({ x: p.x, y: p.y, z: p.z, where, organ }) - 1;
    this.to.push([]);
    this.cost.push([]);
    const k = bucket(p.x, p.y, p.z);
    const list = this.buckets.get(k);
    if (list) list.push(id);
    else this.buckets.set(k, [id]);
    return id;
  }
  private link(a: number, b: number, seconds: number): void {
    this.to[a].push(b);
    this.cost[a].push(seconds);
  }
  private near(p: V3, r: number, each: (id: number, d: number) => void): void {
    const n = Math.ceil(r / BUCKET);
    const i0 = Math.floor(p.x / BUCKET);
    const j0 = Math.floor(p.y / BUCKET);
    const k0 = Math.floor(p.z / BUCKET);
    for (let i = i0 - n; i <= i0 + n; i++) for (let j = j0 - n; j <= j0 + n; j++) for (let k = k0 - n; k <= k0 + n; k++) {
      for (const id of this.buckets.get(key(i, j, k)) ?? []) {
        const d = gap(p, this.spots[id]);
        if (d < r) each(id, d);
      }
    }
  }

  private addVessels(): void {
    const ends: { id: number; r: number }[] = [];
    this.world.data.tubes.forEach((t) => {
      const line: number[] = [];
      let since = 1e9;
      for (let i = 0; i < t.pts.length; i += 4) {
        const p = { x: t.pts[i], y: t.pts[i + 1], z: t.pts[i + 2] };
        const step = i > 0 ? len3(p.x - t.pts[i - 4], p.y - t.pts[i - 3], p.z - t.pts[i - 2]) : 0;
        since += step;
        if (since < SPACING && i + 4 < t.pts.length) continue;
        since = 0;
        const id = this.add(p, TUBE, t.organ);
        line.push(id);
        if (t.organ >= 0) this.vessels[t.organ].push(id);
        else this.trunk.push(id);
      }
      for (let i = 1; i < line.length; i++) {
        const d = gap(this.spots[line[i - 1]], this.spots[line[i]]);
        this.link(line[i - 1], line[i], d / (t.speed * 0.8 + SWIM * 0.6));
        // Near the wall the stream is slow enough to swim against in small vessels, never in the great ones.
        const against = SWIM - t.speed * 0.35;
        if (against > 2) this.link(line[i], line[i - 1], d / against);
      }
      if (t.gate) this.enters[t.organ] = line[0];
      const back = t.organ >= 0 ? this.world.data.organs[t.organ].back : null;
      const tail = this.spots[line[line.length - 1]];
      // The branch back into the loop is the one that ends at its opening.
      if (back && t.kind === "vein" && len3(tail.x - back[0], tail.y - back[1], tail.z - back[2]) < 60 && t.speed >= 60) this.leaves[t.organ] = line[line.length - 1];
      ends.push({ id: line[0], r: t.pts[3] }, { id: line[line.length - 1], r: t.pts[t.pts.length - 1] });
    });
    // Vessels that meet share a point, or open into the side of a larger one.
    for (const e of ends) {
      const p = this.spots[e.id];
      this.near(p, Math.max(18, e.r * 2.2 + 26), (id, d) => {
        const o = this.spots[id];
        if (id === e.id || o.where !== TUBE || this.to[e.id].includes(id)) return;
        const wide = this.world.tube(o.x, o.y, o.z);
        if (d > e.r + 4 && d > -wide + 6) return;
        this.link(e.id, id, d / SWIM);
        this.link(id, e.id, d / SWIM);
      });
    }
  }

  private addTissue(space: Space, rng: Rng): void {
    this.world.data.organs.forEach((o, organ) => {
      const volume = o.r * 2;
      const tries = Math.round((volume / SPACING) ** 3 * 2.2);
      for (let i = 0; i < tries; i++) {
        const p = { x: o.c[0] + (rng() - 0.5) * volume, y: o.c[1] + (rng() - 0.5) * volume, z: o.c[2] + (rng() - 0.5) * volume };
        if (space.clearance(TISSUE, p.x, p.y, p.z) < BODY_R + 0.35) continue;
        let free = true;
        this.near(p, SPACING * 0.72, (id) => {
          if (this.spots[id].where === TISSUE) free = false;
        });
        if (free) this.tissue[organ].push(this.add(p, TISSUE, organ));
      }
    });
  }
  private linkTissue(space: Space): void {
    for (const list of this.tissue) {
      for (const a of list) {
        const near: { id: number; d: number }[] = [];
        this.near(this.spots[a], LINK, (id, d) => {
          if (id > a && this.spots[id].where === TISSUE) near.push({ id, d });
        });
        for (const { id, d } of near.sort((p, q) => p.d - q.d).slice(0, 14)) {
          if (space.reach(TISSUE, this.spots[a], this.spots[id], FIT) < 1) continue;
          this.link(a, id, d / SWIM);
          this.link(id, a, d / SWIM);
        }
      }
    }
  }
  private addCells(space: Space): void {
    const { cells } = this.world.data;
    cells.forEach((c, i) => {
      if (!c.enter) return;
      // Beside the nucleus, not in it.
      const p = { x: c.p[0], y: c.p[1], z: c.p[2] };
      if (c.n[3] > 0) {
        const l = len3(c.n[0], c.n[1], c.n[2]) || 1;
        const side = (0.5 + c.n[3]) * 0.5 + 0.2;
        const local = c.n[3] > 0 ? [-c.n[0] / l, -c.n[1] / l, -c.n[2] / l] : [0, 0, 0];
        p.x += local[0] * side * c.r[0];
        p.y += local[1] * side * c.r[1];
        p.z += local[2] * side * c.r[2];
        space.settle(i, p, BODY_R, 20);
      }
      this.cellSpot.set(i, this.add(p, i, c.organ));
    });
  }
  /** Links through walls: vessel to tissue, into cells, and from cell to cell where they touch. */
  private linkWalls(space: Space): void {
    const { data } = this.world;
    const n: V3 = { x: 0, y: 0, z: 0 };
    for (const list of this.tissue) {
      for (const a of list) {
        const p = this.spots[a];
        const d = this.world.tube(p.x, p.y, p.z);
        const t = this.world.nearTube;
        if (d < 6.5 && t >= 0 && (data.tubes[t].kind === "capillary" || data.tubes[t].kind === "vein")) {
          this.world.tubeNormal(p.x, p.y, p.z, n);
          const hit = space.beyond(TISSUE, { x: p.x - n.x * (d - 1), y: p.y - n.y * (d - 1), z: p.z - n.z * (d - 1) }, n.x, n.y, n.z, BODY_R);
          if (hit?.where === TUBE) {
            let best = -1;
            let bestD = 16;
            this.near(hit.p, 16, (id, e) => {
              if (e < bestD && this.spots[id].where === TUBE) {
                best = id;
                bestD = e;
              }
            });
            if (best >= 0) {
              const wall = data.organs[p.organ].wall + 0.5;
              this.link(a, best, (d + bestD) / SWIM + wall);
              this.link(best, a, (d + bestD) / SWIM + wall);
            }
          }
        }
        this.world.eachCell(p.x, p.y, p.z, (i) => {
          const c = this.cellSpot.get(i);
          const m = this.world.cellDistance(i, p.x, p.y, p.z);
          if (c === undefined || m > 6) return;
          const s = gap(p, this.spots[c]) / SWIM + 0.7;
          this.link(a, c, s);
          this.link(c, a, s);
        });
      }
    }
    const linked = (a: number, b: number) => this.to[a].includes(b);
    for (const [i, a] of this.cellSpot) {
      const p = this.spots[a];
      const r = Math.max(...data.cells[i].r);
      this.near(p, r * 2 + 14, (b, d) => {
        const o = this.spots[b];
        if (b === a || linked(a, b) || o.organ !== p.organ || o.where === TISSUE) return;
        if (o.where === TUBE) {
          // A cell pressed against a vessel is a door into it.
          if (this.world.cellDistance(i, o.x, o.y, o.z) > 7.5) return;
          this.world.tube(o.x, o.y, o.z);
          const kind = data.tubes[this.world.nearTube]?.kind;
          if (kind !== "capillary" && kind !== "vein") return;
        } else {
          const k = { x: (p.x + o.x) / 2, y: (p.y + o.y) / 2, z: (p.z + o.z) / 2 };
          if (Math.abs(this.world.cellDistance(i, k.x, k.y, k.z)) > 3 || Math.abs(this.world.cellDistance(o.where, k.x, k.y, k.z)) > 3) return;
        }
        this.link(a, b, d / SWIM + 0.8);
        this.link(b, a, d / SWIM + 0.8);
      });
    }
  }

  /** The spot nearest to a point that is in the same kind of place, and the same cell. */
  nearest(p: V3, where: Where): number {
    if (where >= 0) return this.cellSpot.get(where) ?? -1;
    for (const r of [14, 30, 70, 200]) {
      let best = -1;
      let bestD = r;
      this.near(p, r, (id, d) => {
        if (d < bestD && this.spots[id].where === where) {
          best = id;
          bestD = d;
        }
      });
      if (best >= 0) return best;
    }
    return -1;
  }

  /**
   * The quickest way from one spot to another as a list of spots, or null. `cost` can make places dearer or close them with
   * Infinity, such as burst cells or organs on fire.
   */
  path(from: number, goal: number, extra: (id: number) => number = () => 0): number[] | null {
    if (from < 0 || goal < 0) return null;
    this.run++;
    const target = this.spots[goal];
    // A guess that is sometimes too high finds good ways instead of the very best, and looks at a tenth of the spots.
    const pace = this.spots[from].organ !== target.organ ? 90 : 20;
    const guess = (id: number) => gap(this.spots[id], target) / pace;
    const heap = this.heap;
    heap.clear();
    this.g[from] = 0;
    this.came[from] = -1;
    this.seen[from] = this.run;
    heap.push(from, guess(from));
    for (let steps = 0; heap.size > 0 && steps < 30000; steps++) {
      const at = heap.pop();
      if (at === goal) {
        const out = [goal];
        for (let k = this.came[goal]; k >= 0; k = this.came[k]) out.push(k);
        return out.reverse();
      }
      const base = this.g[at];
      const list = this.to[at];
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        const c = base + this.cost[at][i] + extra(b);
        if (!(c < 1e6) || (this.seen[b] === this.run && this.g[b] <= c)) continue;
        this.seen[b] = this.run;
        this.g[b] = c;
        this.came[b] = at;
        heap.push(b, c + guess(b));
      }
    }
    return null;
  }

  /**
   * The way to somewhere in another organ: out through the vein, along the loop, in through the artery. Each part is searched on its
   * own, which is far cheaper than searching the whole body.
   */
  travel(from: number, goal: number, extra: (id: number) => number = () => 0): number[] | null {
    if (from < 0 || goal < 0) return null;
    const here = this.spots[from].organ;
    const there = this.spots[goal].organ;
    if (here === there || there < 0) return this.path(from, goal, extra);
    const within = (organ: number) => (id: number) => (this.spots[id].organ === organ ? extra(id) : Infinity);
    const out = here < 0 ? [from] : this.path(from, this.leaves[here], within(here));
    const into = this.path(this.enters[there], goal, within(there));
    if (!out || !into) return null;
    // The loop's spots are in the order of the stream.
    const n = this.trunk.length;
    const a = this.trunkNear(out[out.length - 1]);
    const b = this.trunkNear(into[0]);
    const ride = Array.from({ length: (b - a + n) % n }, (_, i) => this.trunk[(a + i + 1) % n]);
    return [...out, ...ride, ...into];
  }
  private trunkNear(id: number): number {
    let best = 0;
    this.trunk.forEach((t, i) => {
      if (gap(this.spots[t], this.spots[id]) < gap(this.spots[this.trunk[best]], this.spots[id])) best = i;
    });
    return best;
  }

  random(list: number[], rng: Rng): Spot {
    if (list.length === 0) throw new Error("No spot to choose from");
    return this.spots[list[Math.floor(rng() * list.length)]];
  }
  /** How many spots can be reached from the needle's end. For the checks. */
  reachable(from: number): number {
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length > 0) for (const b of this.to[queue.pop() as number]) if (!seen.has(b)) {
      seen.add(b);
      queue.push(b);
    }
    return seen.size;
  }
  get links(): number {
    return this.to.reduce((s, l) => s + l.length, 0);
  }
}

const BUCKET = 16;
const key = (i: number, j: number, k: number) => ((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512);
const bucket = (x: number, y: number, z: number) => key(Math.floor(x / BUCKET), Math.floor(y / BUCKET), Math.floor(z / BUCKET));

/** A binary heap of ids by priority, in arrays that are kept between searches. */
class Heap {
  private ids = new Int32Array(4096);
  private at = new Float32Array(4096);
  size = 0;
  clear(): void {
    this.size = 0;
  }
  push(id: number, p: number): void {
    if (this.size === this.ids.length) {
      const ids = new Int32Array(this.size * 2);
      const at = new Float32Array(this.size * 2);
      ids.set(this.ids);
      at.set(this.at);
      this.ids = ids;
      this.at = at;
    }
    const { ids, at } = this;
    let i = this.size++;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (at[up] <= p) break;
      ids[i] = ids[up];
      at[i] = at[up];
      i = up;
    }
    ids[i] = id;
    at[i] = p;
  }
  pop(): number {
    const { ids, at } = this;
    const top = ids[0];
    const n = --this.size;
    const id = ids[n];
    const p = at[n];
    let i = 0;
    for (;;) {
      let c = i * 2 + 1;
      if (c >= n) break;
      if (c + 1 < n && at[c + 1] < at[c]) c++;
      if (at[c] >= p) break;
      ids[i] = ids[c];
      at[i] = at[c];
      i = c;
    }
    ids[i] = id;
    at[i] = p;
    return top;
  }
}

/** Turns a direction in the world into the swim keys of someone who looks along yaw and pitch. */
export function swimKeys(dx: number, dy: number, dz: number, yaw: number, pitch: number): { mx: number; mz: number; up: number } {
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  const mx = clamp(dx * Math.cos(yaw) - dz * Math.sin(yaw), -1, 1);
  const flat = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
  // Forward carries the pitch with it. What it cannot reach is left to the up and down keys.
  const mz = Math.abs(c) > 0.25 ? clamp(flat * c + dy * s, -1, 1) : clamp(dy * s, -1, 1);
  return { mx, mz, up: dy - s * mz };
}
