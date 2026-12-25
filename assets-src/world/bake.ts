import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Nav } from "../../server/nav.ts";
import { ORGANS, World, type OrganId, type WorldData } from "../../shared/world.ts";
import { Builder, behindEdge, emptyWorld, type Recipe, type Strand } from "./builder.ts";
import { blocksAround, pack, skinOf, threads, type Surface } from "./mesher.ts";
import { brain } from "./brain.ts";
import { liver } from "./liver.ts";
import { lungs } from "./lungs.ts";
import { skin } from "./skin.ts";
import { spleen } from "./spleen.ts";
import { branches, centreOf, trunk, trunkTubes } from "./trunk.ts";
import type { PR } from "./vec.ts";

/**
 * Builds the inside of the body into public/world: world.json (shapes, read by server and client) and one mesh file per organ.
 *   bun assets-src/world/bake.ts            everything
 *   bun assets-src/world/bake.ts skin       only the meshes of one organ; world.json is always complete
 * WORLD_DIR=/some/folder writes there instead, so an organ can be worked on without touching the game's copy.
 */
const RECIPES: Record<OrganId, Recipe> = { skin, brain, liver, spleen, lungs };
const OUT = process.env.WORLD_DIR ?? join(import.meta.dir, "../../public/world");
const only = process.argv.slice(2);
/** All small vessels run this much faster than the recipes say: a germ caught in a closing organ has to be able to ride out in time. */
const PACE = Number(process.env.PACE ?? 1.7);

const t0 = performance.now();
const say = (s: string) => console.log(`${((performance.now() - t0) / 1000).toFixed(1)}s  ${s}`);
const data: WorldData = emptyWorld();
const strands = new Map<string, Strand[]>();
data.tubes.push(...trunkTubes());
for (const id of ORGANS) {
  const recipe = RECIPES[id];
  const b = new Builder(recipe);
  recipe.build(b);
  const c = centreOf(id);
  const part = b.placed(c);
  const way = branches(recipe);
  const organ = ORGANS.indexOf(id);
  data.organs.push({ id, c, r: recipe.radius, mouth: way.mouth, back: way.back, wall: recipe.wall });
  data.tubes.push({ kind: "artery", organ, speed: 60, pts: way.into.flat(), gate: true }, { kind: "vein", organ, speed: 60, pts: way.out.flat() }, ...part.tubes.map((t) => ({ ...t, speed: Math.min(60, t.speed * PACE) })));
  data.cells.push(...part.cells);
  data.rooms.push(...part.rooms);
  data.doors.push(...part.doors);
  strands.set(id, part.strands);
  if (b.needle) data.needle = { from: [b.needle.from[0] + c[0], b.needle.from[1] + c[1], b.needle.from[2] + c[2]], to: [b.needle.to[0] + c[0], b.needle.to[1] + c[1], b.needle.to[2] + c[2]] };
  say(`${id}: ${part.tubes.length} vessels, ${part.cells.length} cells, ${part.strands.length} threads`);
}
const round = (_: string, v: unknown) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v);
// Everything after this uses the rounded numbers, the ones the game will see.
const rounded = () => JSON.parse(JSON.stringify(data, round)) as WorldData;
shutUnreachable(rounded());
await mkdir(OUT, { recursive: true });
await Bun.write(join(OUT, "world.json"), JSON.stringify(data, round));
const world = new World(rounded());
check(world);

const loop = trunk();
const nearTrunk = (x: number, y: number, z: number) => loop.some((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z) < p[3] + 14);
for (const id of ORGANS) {
  if (only.length > 0 && !only.includes(id)) continue;
  const organ = ORGANS.indexOf(id);
  const h = 2.2;
  const balls: PR[] = world.data.tubes.filter((t) => t.organ === organ).flatMap((t) => ballsOf(t.pts, 6)).filter((p) => !nearTrunk(p[0], p[1], p[2]));
  const kinds = { trunk: 0, artery: 0.25, capillary: 0.5, vein: 0.75 };
  const surfaces: Surface[] = [
    skinOf("vessels", (x, y, z) => world.tube(x, y, z), blocksAround(balls, h, 2), h, (x, y, z) => {
      world.tube(x, y, z);
      return world.nearTube < 0 ? 0.5 : kinds[world.data.tubes[world.nearTube].kind];
    }),
    ...roomWalls(world, organ),
  ];
  const mine = strands.get(id) ?? [];
  for (const type of new Set(mine.map((s) => s.type))) surfaces.push(threads(type, mine.filter((s) => s.type === type), 5));
  const file = pack(surfaces);
  await Bun.write(join(OUT, `${id}.bin`), file);
  say(`${id}.bin: ${surfaces.map((s) => `${s.name} ${Math.round(s.idx.length / 3000)}k`).join(", ")}; ${Math.round(file.length / 1024)} KB, ${Math.round(Bun.gzipSync(file).length / 1024)} KB zipped`);
}
if (only.length === 0 || only.includes("trunk")) {
  const h = 9;
  const near = world.data.tubes.flatMap((t) => (t.kind === "trunk" ? ballsOf(t.pts, 20) : t.organ >= 0 ? ballsOf(t.pts, 20).filter((p) => nearTrunk(p[0], p[1], p[2])) : []));
  const file = pack([skinOf("vessels", (x, y, z) => world.tube(x, y, z), blocksAround(near, h, 6), h, () => 0)]);
  await Bun.write(join(OUT, "trunk.bin"), file);
  say(`trunk.bin: ${Math.round(file.length / 1024)} KB, ${Math.round(Bun.gzipSync(file).length / 1024)} KB zipped`);
}

function ballsOf(pts: number[], step: number): PR[] {
  const out: PR[] = [];
  for (let i = 0; i + 7 < pts.length; i += 4) {
    const l = Math.hypot(pts[i + 4] - pts[i], pts[i + 5] - pts[i + 1], pts[i + 6] - pts[i + 2]);
    const n = Math.max(1, Math.ceil(l / step));
    for (let s = 0; s <= n; s++) out.push([0, 1, 2, 3].map((k) => pts[i + k] + (pts[i + 4 + k] - pts[i + k]) * (s / n)) as PR);
  }
  return out;
}

/** The outer edge of an organ's free space, a little bumpy, always outside the part a germ can reach. */
function roomWalls(w: World, organ: number): Surface[] {
  const o = w.data.organs[organ];
  const h = 5;
  const size = 4 * h;
  const f = (x: number, y: number, z: number) => w.room(x, y, z) + behindEdge(2.4, x, y, z);
  /** The search areas of neighbouring organs overlap; each may only draw its own edge. */
  const mine = (x: number, y: number, z: number) => w.data.organs.every((q, i) => i === organ || Math.hypot(x - q.c[0], y - q.c[1], z - q.c[2]) - q.r > Math.hypot(x - o.c[0], y - o.c[1], z - o.c[2]) - o.r);
  function* blocks(): Generator<[number, number, number]> {
    const n = Math.ceil(o.r / size) + 1;
    const c = o.c.map((v) => Math.floor(v / size));
    for (let i = c[0] - n; i <= c[0] + n; i++) for (let j = c[1] - n; j <= c[1] + n; j++) for (let k = c[2] - n; k <= c[2] + n; k++) {
      const [x, y, z] = [(i + 0.5) * size, (j + 0.5) * size, (k + 0.5) * size];
      if (mine(x, y, z) && Math.abs(f(x, y, z)) < size * 0.95) yield [i, j, k];
    }
  }
  return [skinOf("walls", f, blocks(), h, () => 0)];
}

/**
 * A cell stands open only where a germ can get into it from the open, and the picture shows it that way. Cells high in the ceiling of
 * the skin, or sunk deep in the walls of the liver, stay shut: the recipes only say which are large enough to be a room.
 */
function shutUnreachable(built: WorldData): void {
  const open = new Nav(new World(built)).openCells();
  data.cells.forEach((c, i) => (c.enter &&= open.has(i)));
  for (const [organ, id] of ORGANS.entries()) say(`${id}: ${data.cells.filter((c) => c.organ === organ && c.enter).length} cells can be entered`);
}

/** Things that must hold for the game to be playable at all. */
function check(w: World): void {
  const bad: string[] = [];
  const s = { x: 0, y: 0, z: 0 };
  w.data.organs.forEach((o) => {
    // Blood that enters an organ has to come out again.
    let x = o.mouth[0];
    let y = o.mouth[1];
    let z = o.mouth[2];
    let t = 0;
    let been = 0;
    for (; t < 120; t += 1 / 30) {
      w.flow(x, y, z, s);
      x += s.x / 30;
      y += s.y / 30;
      z += s.z / 30;
      w.tube(x, y, z);
      if (w.nearTube >= 0 && w.data.tubes[w.nearTube].kind === "capillary") been = t;
      if (been > 0 && Math.hypot(x - o.back[0], y - o.back[1], z - o.back[2]) < 45) break;
    }
    if (t >= 120) bad.push(`${o.id}: blood that enters gets stuck at ${[x, y, z].map(Math.round)}`);
    else say(`${o.id}: drifting through takes ${t.toFixed(0)} s, capillary at ${been.toFixed(0)} s`);
  });
  if (bad.length > 0) throw new Error(bad.join("\n"));
}
