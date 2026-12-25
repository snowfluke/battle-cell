import { join } from "node:path";
import { Land, type LandData } from "../shared/land.ts";
import type { Rng, V3 } from "../shared/math.ts";
import { Ways } from "../shared/ways.ts";

/** The land with the ways over it, and where on it somebody can stand. */
export class Ground {
  readonly ways: Ways;
  /** Every point that can be got to on foot, and those of each place. */
  private readonly all: number[] = [];
  private readonly of: number[][];
  constructor(readonly land: Land) {
    this.ways = new Ways(land);
    this.of = land.data.places.map(() => []);
    for (const o of this.ways.points()) {
      const [x, z] = this.ways.at(o);
      if (land.wet(x, z)) continue;
      this.all.push(o);
      const p = land.place(x, z);
      if (p >= 0) this.of[p].push(o);
    }
  }
  private spot(o: number): V3 {
    const [x, z] = this.ways.at(o);
    return { x, y: this.land.floor(x, z), z };
  }
  /** Somewhere dry on the land, or in one of its places. */
  random(rng: Rng, place = -1): V3 {
    const list = place >= 0 && this.of[place].length > 0 ? this.of[place] : this.all;
    return this.spot(list[Math.floor(rng() * list.length)]);
  }
  /** Somewhere this far from a spot, or null when there is no such place. */
  near(rng: Rng, p: { x: number; z: number }, from: number, to: number, fits: (q: V3) => boolean = () => true): V3 | null {
    for (let i = 0; i < 24; i++) {
      const [a, d] = [rng() * Math.PI * 2, from + rng() * (to - from)];
      const o = this.ways.nearest(p.x + Math.cos(a) * d, p.z + Math.sin(a) * d);
      if (o < 0) continue;
      const q = this.spot(o);
      const far = Math.hypot(q.x - p.x, q.z - p.z);
      if (far >= from * 0.7 && far <= to * 1.3 && fits(q)) return q;
    }
    return null;
  }
}

/**
 * Loads the baked land and works out the ways over it. Takes about a tenth of a second, once per server. The server passes the folder it serves to players, so
 * both sides always move over the same ground; tools and tests use the freshly baked one.
 */
export async function loadLand(folder = process.env.LAND_DIR ?? join(import.meta.dir, "../public/land")): Promise<Ground> {
  const file = Bun.file(join(folder, "land.json"));
  if (!(await file.exists())) throw new Error(`No land in ${file.name}. Run "bun run assets:land" first.`);
  return new Ground(new Land((await file.json()) as LandData, await Bun.file(join(folder, "land.bin")).arrayBuffer()));
}
