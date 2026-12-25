import { BODY_R } from "../shared/body.ts";
import { gap, len3, makeRng, type Rng, type V3 } from "../shared/math.ts";
import { ORGANS, Space, TISSUE, TUBE, type Where, type World } from "../shared/world.ts";

/** Units a swimmer covers in a second, for turning distances into travel times. */
const SWIM = 13;
const SPACING = 13;
const LINK = 25;
/** A bit slimmer than a germ, so a link stays usable for one that hugs the wall. */
const FIT = BODY_R * 0.9;
/** How far behind a vessel's wall the sign of a way out stands. */
const DOOR_DEPTH = 2.5;
/** Packs a link into one number: more than there will ever be spots. */
const UPSTREAM = 1 << 20;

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
  /** Links that lead against the stream. Bots hug the wall and manage; someone who swims at a sign is swept away. */
  private readonly upstream = new Set<number>();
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
    this.addDoorsteps(space);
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
    const flow = { x: 0, y: 0, z: 0 };
    this.to.forEach((list, a) => {
      const p = this.spots[a];
      for (const b of list) {
        const q = this.spots[b];
        this.world.flow((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2, flow);
        if (flow.x * (q.x - p.x) + flow.y * (q.y - p.y) + flow.z * (q.z - p.z) < -3 * gap(p, q)) this.upstream.add(a * UPSTREAM + b);
      }
    });
  }

  private addTissue(space: Space, rng: Rng): void {
    this.world.data.organs.forEach((o, organ) => {
      const volume = o.r * 2;
      const tries = Math.round((volume / SPACING) ** 3 * 2.2);
      for (let i = 0; i < tries; i++) {
        const p = { x: o.c[0] + (rng() - 0.5) * volume, y: o.c[1] + (rng() - 0.5) * volume, z: o.c[2] + (rng() - 0.5) * volume };
        // The corners of the search box reach into the neighbours.
        if (this.world.organAt(p.x, p.y, p.z) !== organ || space.clearance(TISSUE, p.x, p.y, p.z) < BODY_R + 0.35) continue;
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
  /** Whether a straight swim through the tissue gets to a spot. A vessel or a cell counts when it ends at its wall: there one pushes through. */
  private touches(space: Space, from: V3, s: Spot): boolean {
    const k = space.reach(TISSUE, from, s, FIT);
    if (k >= 1) return true;
    const end = { x: from.x + (s.x - from.x) * k, y: from.y + (s.y - from.y) * k, z: from.z + (s.z - from.z) * k };
    return s.where === TUBE ? gap(end, s) < DOOR_DEPTH + BODY_R + 1 : s.where >= 0 && this.world.cellDistance(s.where, end.x, end.y, end.z) < BODY_R + 0.6;
  }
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
          const wall = { x: p.x - n.x * (d - 1), y: p.y - n.y * (d - 1), z: p.z - n.z * (d - 1) };
          const hit = space.beyond(TISSUE, wall, n.x, n.y, n.z, BODY_R);
          // Some vessels lie too deep in the edge of the organ to swim up to.
          if (hit?.where === TUBE && space.reach(TISSUE, p, wall, FIT) * gap(p, wall) > gap(p, wall) - 0.5) {
            let best = -1;
            let bestD = 16;
            this.near(hit.p, 16, (id, e) => {
              if (e < bestD && this.spots[id].where === TUBE) {
                best = id;
                bestD = e;
              }
            });
            if (best >= 0) {
              const push = data.organs[p.organ].wall + 0.5;
              this.link(a, best, (d + bestD) / SWIM + push);
              this.link(best, a, (d + bestD) / SWIM + push);
            }
          }
        }
        this.world.eachCell(p.x, p.y, p.z, (i) => {
          const c = this.cellSpot.get(i);
          const m = this.world.cellDistance(i, p.x, p.y, p.z);
          if (c === undefined || m > 6) return;
          // Near is not enough: the edge of the organ may stand between a spot and a cell that is set into it.
          if (!this.touches(space, p, this.spots[c])) return;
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

  /**
   * The spots in the tissue are far apart, and some cells have none before them that one gets to from the open: bots, and whoever
   * follows a sign, could only get there through another cell. Such a cell gets a spot of its own at its membrane, where there is room.
   */
  private addDoorsteps(space: Space): void {
    const out = this.outside();
    const doored = new Set([...out].flatMap((a) => this.to[a]));
    for (const [i, a] of this.cellSpot) {
      if (doored.has(a)) continue;
      const c = this.world.data.cells[i];
      for (let k = 0; k < 120; k++) {
        // Directions spread evenly over a ball.
        const up = 1 - (2 * k + 1) / 120;
        const flat = Math.sqrt(1 - up * up);
        const p = { x: c.p[0], y: c.p[1], z: c.p[2] };
        for (let d = 0; d < 40 && this.world.cellDistance(i, p.x, p.y, p.z) < BODY_R + 0.3; d += 0.5) {
          p.x += flat * Math.cos(k * 2.399) * 0.5;
          p.y += up * 0.5;
          p.z += flat * Math.sin(k * 2.399) * 0.5;
        }
        if (space.clearance(TISSUE, p.x, p.y, p.z) < BODY_R + 0.05 || !this.touches(space, p, this.spots[a])) continue;
        const near: { id: number; d: number }[] = [];
        this.near(p, LINK, (id, d) => {
          if (out.has(id) && this.spots[id].where === TISSUE && space.reach(TISSUE, this.spots[id], p, FIT) >= 1) near.push({ id, d });
        });
        if (near.length === 0) continue;
        // Not one of the organ's places to go to: it is only the way in.
        const step = this.add(p, TISSUE, c.organ);
        for (const { id, d } of near.sort((x, y) => x.d - y.d).slice(0, 4)) {
          this.link(step, id, d / SWIM);
          this.link(id, step, d / SWIM);
        }
        const s = gap(p, this.spots[a]) / SWIM + 0.7;
        this.link(step, a, s);
        this.link(a, step, s);
        break;
      }
    }
  }

  /** The spots one gets to from the needle's end without ever going through a cell. */
  private outside(): Set<number> {
    const [x, y, z] = this.world.data.needle.to;
    const seen = new Set([this.nearest({ x, y, z }, TUBE)]);
    // A set can be walked while it grows.
    for (const a of seen) for (const b of this.to[a]) if (this.spots[b].where < 0) seen.add(b);
    return seen;
  }
  /** The cells one can get into from the open. The bake shuts all others. */
  openCells(): Set<number> {
    return new Set([...this.outside()].flatMap((a) => this.to[a].flatMap((b) => (this.spots[b].where >= 0 ? [this.spots[b].where] : []))));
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
    const target = this.spots[goal];
    // A guess that is sometimes too high finds good ways instead of the very best, and looks at a tenth of the spots.
    const pace = this.spots[from].organ !== target.organ ? 90 : 20;
    return this.search(from, (id) => id === goal, (id) => gap(this.spots[id], target) / pace, extra);
  }
  private search(from: number, found: (id: number) => boolean, guess: (id: number) => number, extra: (id: number) => number, drifting = false): number[] | null {
    this.run++;
    const heap = this.heap;
    heap.clear();
    this.g[from] = 0;
    this.came[from] = -1;
    this.seen[from] = this.run;
    heap.push(from, guess(from));
    for (let steps = 0; heap.size > 0 && steps < 30000; steps++) {
      const at = heap.pop();
      if (found(at)) {
        const out = [at];
        for (let k = this.came[at]; k >= 0; k = this.came[k]) out.push(k);
        return out.reverse();
      }
      const base = this.g[at];
      const list = this.to[at];
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (drifting && this.upstream.has(at * UPSTREAM + b)) continue;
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
   * Where to swim next on the way to the nearest spot that will do: the farthest point of that way that can be reached in a straight line.
   * The sign on the screen goes there, so whoever simply follows it gets there. Null when there is no way. `middle` of the goal, if it has one,
   * makes the search quicker.
   */
  guide(space: Space, from: V3, where: Where, goal: (s: Spot) => boolean, middle?: V3): V3 | null {
    const start = this.startOf(space, from, where);
    if (start < 0) return null;
    // Through a cell is slow and a last resort. One that has burst is no longer there.
    const extra = (id: number) => (this.spots[id].where < 0 ? 0 : space.burst[this.spots[id].where] ? Infinity : 2.5);
    const path = this.search(start, (id) => goal(this.spots[id]), (id) => (middle ? gap(this.spots[id], middle) / 20 : 0), extra, true);
    if (!path) return where >= 0 ? this.outOf(space, from, where) : null;
    if (where >= 0) return this.spots[path.find((id) => this.spots[id].where !== where) ?? path[0]];
    if (where === TUBE) return this.along(space, from, path);
    for (let i = path.length - 1; i > 0; i--) {
      const last = this.spots[path[i - 1]];
      const s = this.spots[path[i]].where === TUBE && last.where === TISSUE ? this.door(last) : this.spots[path[i]];
      if (this.touches(space, from, s)) return s;
    }
    // Nothing further is in plain sight. Whoever has reached the first spot goes on to the second all the same: the links between spots are sound,
    // but only from the spot itself. A little beside it something may be in the way, and the germ would slide off and be sent back, for good.
    return this.spots[path[path.length > 1 && gap(from, this.spots[path[0]]) < 1.2 ? 1 : 0]];
  }
  /** Along the vessel to where the way leaves it, and only there out through the wall. Anywhere else the wall leads to the wrong side, or holds. */
  private along(space: Space, from: V3, path: number[]): V3 {
    const leaves = path.findIndex((id) => this.spots[id].where !== TUBE);
    if (leaves > 0) {
      const out = this.spots[path[leaves]];
      // Near enough: straight through the wall, if it gives way there.
      const k = space.reach(TUBE, from, out, FIT);
      const end = { x: from.x + (out.x - from.x) * k, y: from.y + (out.y - from.y) * k, z: from.z + (out.z - from.z) * k };
      if (gap(end, out) < 11 && this.world.tube(end.x, end.y, end.z) > -BODY_R - 1.5) {
        const kind = this.world.data.tubes[this.world.nearTube]?.kind;
        const n = this.world.tubeNormal(end.x, end.y, end.z, { x: 0, y: 0, z: 0 });
        const hit = kind === "capillary" || kind === "vein" ? space.beyond(TUBE, end, -n.x, -n.y, -n.z, BODY_R) : null;
        if (hit?.where === TISSUE) return hit.p;
      }
    }
    for (let i = (leaves < 0 ? path.length : leaves) - 1; i > 0; i--) if (space.reach(TUBE, from, this.spots[path[i]], FIT) >= 1) return this.spots[path[i]];
    // The next spot is round a bend, and so is the stream.
    const f = space.flow(from, { x: 0, y: 0, z: 0 });
    const v = len3(f.x, f.y, f.z);
    return v > 1 ? { x: from.x + (f.x / v) * 12, y: from.y + (f.y / v) * 12, z: from.z + (f.z / v) * 12 } : this.spots[path[0]];
  }
  /** The nearest place where one gets out of a cell that no known way leads out of. */
  private outOf(space: Space, from: V3, cell: number): V3 | null {
    let best: V3 | null = null;
    for (let i = 0; i < 27; i++) {
      const [dx, dy, dz] = [(i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1];
      const l = len3(dx, dy, dz);
      if (l === 0) continue;
      const far = { x: from.x + (dx / l) * 40, y: from.y + (dy / l) * 40, z: from.z + (dz / l) * 40 };
      const k = space.reach(cell, from, far, FIT);
      const end = { x: from.x + (far.x - from.x) * k, y: from.y + (far.y - from.y) * k, z: from.z + (far.z - from.z) * k };
      // Leaves the outside of the membrane in `cellN`, unless it was the nucleus that was in the way.
      if (this.world.cellDistance(cell, end.x, end.y, end.z) < -BODY_R - 1.5) continue;
      const { x, y, z } = this.world.cellN;
      const hit = space.beyond(cell, end, -x, -y, -z, BODY_R);
      if (hit?.where === TISSUE && (!best || gap(from, hit.p) < gap(from, best))) best = hit.p;
    }
    return best;
  }
  /** Straight through the vessel wall from a spot in the tissue that is linked to it. Pushing at a slant, or somewhere else, may meet a wall that holds. */
  private door(p: Spot): Spot {
    const n: V3 = { x: 0, y: 0, z: 0 };
    const d = this.world.tube(p.x, p.y, p.z) + DOOR_DEPTH;
    this.world.tubeNormal(p.x, p.y, p.z, n);
    return { x: p.x - n.x * d, y: p.y - n.y * d, z: p.z - n.z * d, where: TUBE, organ: p.organ };
  }
  /** The spot to start from: the nearest one that is not behind something. */
  private startOf(space: Space, from: V3, where: Where): number {
    if (where !== TISSUE) return this.nearest(from, where);
    const near: { id: number; d: number }[] = [];
    this.near(from, 24, (id, d) => {
      if (this.spots[id].where === TISSUE) near.push({ id, d });
    });
    near.sort((a, b) => a.d - b.d);
    return near.find(({ id }) => space.reach(TISSUE, from, this.spots[id], FIT) >= 1)?.id ?? this.nearest(from, where);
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
