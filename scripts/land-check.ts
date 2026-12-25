import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BODY_R, newBody, runKeys, stepBody } from "../shared/body.ts";
import { GRID, KINDS, Land, Space, type LandData } from "../shared/land.ts";
import { makeRng } from "../shared/math.ts";
import { Ways } from "../shared/ways.ts";

/** Whether the land can be played on: what can be reached on foot, how far it is from place to place, and whether a germ gets there by running. */
const dir = join(import.meta.dir, "../public/land");
const data = JSON.parse(readFileSync(join(dir, "land.json"), "utf8")) as LandData;
const bytes = readFileSync(join(dir, "land.bin"));
const land = new Land(data, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
let t = performance.now();
const ways = new Ways(land);
console.log(`Ways worked out in ${Math.round(performance.now() - t)} ms`);
const space = new Space(land);
const rng = makeRng(3);

const count = { all: 0, free: 0, main: 0 };
const per = new Map<string, { all: number; main: number; cells: number }>();
for (let o = 0; o < ways.block.length; o++) {
  const [x, z] = ways.at(o);
  if (KINDS[land.kinds[o]] === "outside" || land.edge(x, z) < 7) continue;
  count.all++;
  const p = land.place(x, z);
  const name = p < 0 ? "open" : data.places[p].id;
  const s = per.get(name) ?? { all: 0, main: 0, cells: 0 };
  per.set(name, s);
  s.all++;
  if (ways.block[o] === -1) count.free++;
  if (ways.block[o] === -1 && ways.reaches(x, z)) {
    count.main++;
    s.main++;
  }
}
let lost = 0;
for (const c of data.cells) {
  const near = ways.nearest(c.p[0], c.p[2]);
  const [x, z] = near < 0 ? [1e9, 0] : ways.at(near);
  if (Math.hypot(x - c.p[0], z - c.p[2]) > Math.max(...c.r) + 7) lost++;
  const s = per.get(c.place < 0 ? "open" : data.places[c.place].id);
  if (s) s.cells++;
}
console.log(`Ground ${count.all} points, free of things ${Math.round((100 * count.free) / count.all)}%, on foot from the heart ${Math.round((100 * count.main) / count.all)}%; ${data.cells.length} cells, ${lost} of them out of reach`);
console.log([...per].map(([k, v]) => `${k} ${v.cells} cells, ${Math.round((100 * v.main) / v.all)}%`).join(" | "));

const from = { x: 0, y: 0, z: -250 };
const times: string[] = [];
for (const p of data.places) for (const [x, z] of p.spots.slice(0, 2)) {
  t = performance.now();
  const way = ways.find(space, from, { x, y: 0, z });
  const ms = performance.now() - t;
  if (!way) {
    times.push(`${p.id} NO WAY`);
    continue;
  }
  let [a, b, d] = [from.x, from.z, 0];
  for (let i = 0; i < way.length; i += 2) {
    d += Math.hypot(way[i] - a, way[i + 1] - b);
    [a, b] = [way[i], way[i + 1]];
  }
  times.push(`${p.id} ${Math.round(d / 16.5)} s (${ms.toFixed(1)} ms)`);
}
console.log(times.join(", "));

// Real germs run real ways.
let [ran, got, slow] = [0, 0, 0];
const steps: number[] = [];
t = performance.now();
let ticks = 0;
for (let n = 0; n < 60; n++) {
  const spot = () => {
    for (;;) {
      const [x, z] = [GRID.x0 + rng() * 1200, GRID.z0 + rng() * 2000];
      if (land.edge(x, z) > 12 && ways.reaches(x, z)) return { x, y: 0, z };
    }
  };
  const a = spot();
  const [gx, gz] = ways.at(ways.nearest(spot().x, spot().z));
  const b = { x: gx, y: 0, z: gz };
  const way = ways.find(space, a, b);
  if (!way) continue;
  const s = ways.at(ways.nearest(a.x, a.z));
  const body = newBody(s[0], land.floor(...s) + BODY_R, s[1]);
  let i = 0;
  let length = 0;
  for (let k = 0, [x, z] = s; k < way.length; k += 2) {
    length += Math.hypot(way[k] - x, way[k + 1] - z);
    [x, z] = [way[k], way[k + 1]];
  }
  ran++;
  let k = 0;
  for (; k < 30 * 200 && i < way.length; k++) {
    ticks++;
    const [dx, dz] = [way[i] - body.x, way[i + 1] - body.z];
    if (Math.hypot(dx, dz) < 3) {
      i += 2;
      continue;
    }
    const to = ways.toward(body, way[i], way[i + 1]);
    stepBody(body, { seq: 0, ...runKeys(to.x, to.z, 0), yaw: 0, pitch: 0, buttons: 0, seenTick: 0, target: 0 }, space, { speed: 1, rooted: false });
  }
  if (i >= way.length) got++;
  else steps.push(Math.round(body.x), Math.round(body.z), Math.round(way[i]), Math.round(way[i + 1]));
  if (k / 30 > (length / 16.5) * 1.5) slow++;
}
console.log(`${got} of ${ran} germs got where they wanted, ${slow} took half as long again as the way is; ${((performance.now() - t) / ticks).toFixed(4)} ms a step. Stuck (x, z, next x, next z): ${steps.join(" ")}`);
