import { mkdirSync, writeFileSync } from "node:fs";
import { DRY as DRY_FILE, FINEST, GRID, Land, type LandData } from "../../shared/land.ts";
import { Ways } from "../../shared/ways.ts";
import { paint } from "./paint.ts";
import { PLACE_PLANS, RIVERS, trace } from "./plan.ts";
import { furnish } from "./place.ts";
import { DRY, FINE, X0, Z0, makeRelief } from "./relief.ts";

/** Writes public/land: the ground as numbers for the server and the page, what stands on it, and its picture from above. Run with "bun run assets:land". */
const out = new URL("../../public/land/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const t0 = performance.now();
const relief = makeRelief();
console.log(`Relief ${Math.round(performance.now() - t0)} ms`);

// What is smaller than a step of the grid would only be chopped up by it: the pictures of the ground show that.
const ground = relief.height.blur(1.05);
for (let o = 0; o < ground.v.length; o++) if (relief.water.v[o] !== DRY) ground.v[o] = Math.min(ground.v[o], relief.water.v[o] - 0.3);
relief.height.v.set(ground.v);
const n = GRID.nx * GRID.nz;
const file = new ArrayBuffer(n * 8);
const height = new Int16Array(file, 0, n);
const water = new Int16Array(file, n * 2, n);
const kinds = new Uint8Array(file, n * 4, n);
const edges = new Uint8Array(file, n * 5, n);
const flowX = new Int8Array(file, n * 6, n);
const flowZ = new Int8Array(file, n * 7, n);
for (let j = 0; j < GRID.nz; j++) for (let i = 0; i < GRID.nx; i++) {
  const o = j * GRID.nx + i;
  const [u, v] = [(GRID.x0 + i * GRID.step - X0) / FINE, (GRID.z0 + j * GRID.step - Z0) / FINE];
  const p = Math.min(relief.height.h - 1, Math.round(v)) * relief.height.w + Math.min(relief.height.w - 1, Math.round(u));
  height[o] = Math.round(relief.height.v[p] / FINEST);
  water[o] = relief.water.v[p] === DRY ? DRY_FILE : Math.round(relief.water.v[p] / FINEST);
  kinds[o] = relief.kind[p];
  edges[o] = Math.max(0, Math.min(255, Math.round(relief.edge.v[p] * 4)));
  flowX[o] = Math.round(relief.flowX.v[p] / 0.4);
  flowZ[o] = Math.round(relief.flowZ.v[p] / 0.4);
}
writeFileSync(`${out}land.bin`, new Uint8Array(file));

/** The level of a river at a point of it: that of the nearest wet point of the picture. Between a wet and a dry one there is nothing to interpolate: the river fell 700 units there. */
const levelAt = (x: number, z: number): number => {
  const { w, h, v } = relief.water;
  const [i, j] = [Math.round((x - X0) / FINE), Math.round((z - Z0) / FINE)];
  for (let r = 0; r < 5; r++) for (let b = Math.max(0, j - r); b <= Math.min(h - 1, j + r); b++) for (let a = Math.max(0, i - r); a <= Math.min(w - 1, i + r); a++) if (v[b * w + a] !== DRY) return v[b * w + a];
  throw new Error(`No water at ${x}, ${z}, where a river should run`);
};
const placed = furnish(relief);
const round = (v: number) => Math.round(v * 100) / 100;
const data: LandData = {
  places: PLACE_PLANS.map((p) => ({ id: p.id as LandData["places"][number]["id"], at: [...p.at], spots: p.spots.map((s) => [...s] as [number, number, number]) })),
  cells: placed.cells, solids: placed.solids, props: placed.props, loot: placed.loot,
  rivers: RIVERS.map((r) => ({
    pts: trace(r, 8).flatMap(([x, z, half, fresh]) => [round(x), round(levelAt(x, z)), round(z), half, round(fresh)]),
  })),
};
// A cell or a thing that one sees and cannot get to is worse than none.
const ways = new Ways(new Land(data, file));
const reached = (x: number, z: number, near: number): boolean => {
  const o = ways.nearest(x, z);
  if (o < 0) return false;
  const [a, b] = ways.at(o);
  return Math.hypot(a - x, b - z) < near;
};
const before = [data.cells.length, data.loot.length / 3];
data.cells = data.cells.filter((c) => reached(c.p[0], c.p[2], Math.max(...c.r) + 7));
data.loot = data.loot.filter((_, i) => reached(data.loot[i - (i % 3)], data.loot[i - (i % 3) + 1], 4));
console.log(`Out of reach and left out: ${before[0] - data.cells.length} cells, ${before[1] - data.loot.length / 3} places for things`);
writeFileSync(`${out}land.json`, JSON.stringify(data));
console.log(`${data.cells.length} cells, ${data.solids.length / 6} solids, ${data.loot.length / 3} places for things, ${Object.entries(data.props).map(([k, v]) => `${k} ${v.length / 5}`).join(", ")}`);
await paint(relief, placed.shades, out);
console.log(`Done in ${Math.round(performance.now() - t0)} ms`);
