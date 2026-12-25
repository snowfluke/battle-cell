import { clamp, makeRng, type Rng } from "../../shared/math.ts";
import { GRID, KINDS, PLACES, type CellData, type Kind, type PlaceId } from "../../shared/land.ts";
import { FINE, H, W, X0, Z0, lobule, type Relief } from "./relief.ts";
import { PLACE_PLANS, RIBS, RIVERS, organs, outline, trace } from "./plan.ts";

/** What stops whoever runs into a thing of this kind: x, z, radius and height, all for size 1, and the turn of the thing goes with them. */
interface Stop {
  x?: number;
  z?: number;
  r: number;
  h: number;
  dome?: boolean;
  bouncy?: boolean;
}
/**
 * Everything that stands on the land besides the cells one can go into. The models are made by the scripts beside this file, one unit in them is one
 * unit on the land. `foot` is how much room it needs.
 */
export const PROPS: Record<string, { foot: number; stops: Stop[] }> = {
  hair: { foot: 13, stops: [{ r: 11, h: 400 }] },
  // Dandruff: thin plates that lie over and under each other. One walks over them.
  flake: { foot: 3.4, stops: [] },
  tooth: { foot: 8, stops: [{ x: -3, r: 4.6, h: 24 }, { x: 3, r: 4.6, h: 24 }] },
  papilla: { foot: 2.6, stops: [{ r: 1.7, h: 4 }] },
  nerve: { foot: 5, stops: [{ r: 2.3, h: 40 }] },
  myelin: { foot: 7, stops: [{ x: -7.5, r: 2.5, h: 3.6, dome: true }, { x: 0, r: 2.5, h: 3.6, dome: true }, { x: 7.5, r: 2.5, h: 3.6, dome: true }] },
  bronchus: { foot: 5, stops: [{ r: 2.8, h: 46 }] },
  alveoli: { foot: 9, stops: [{ r: 7.6, h: 10.5, dome: true }] },
  rib: { foot: 8, stops: [] },
  villus: { foot: 4.4, stops: [{ r: 2.9, h: 17 }] },
  glomerulus: { foot: 10, stops: [{ r: 9.6, h: 17, dome: true }] },
  tubule: { foot: 6, stops: [{ x: -4, r: 2, h: 14 }, { x: 4, r: 2, h: 14 }] },
  stone: { foot: 6, stops: [{ r: 4.6, h: 5.6, dome: true }] },
  fat: { foot: 9, stops: [{ r: 8, h: 9.6, dome: true, bouncy: true }] },
  arch: { foot: 9, stops: [{ x: -7.4, r: 2.6, h: 15 }, { x: 7.4, r: 2.6, h: 15 }] },
  collagen: { foot: 8, stops: [{ x: -7, r: 1.7, h: 9 }, { x: 7, r: 1.7, h: 9 }] },
  crystal: { foot: 6, stops: [{ r: 4, h: 13 }] },
  // Four posts along the half-moon of the flap, open towards +z.
  valve: { foot: 6, stops: [{ x: -4.7, z: -0.3, r: 1.5, h: 8 }, { x: -2.3, z: -4.1, r: 1.5, h: 7 }, { x: 2.3, z: -4.1, r: 1.5, h: 7 }, { x: 4.7, z: -0.3, r: 1.5, h: 8 }] },
  chorda: { foot: 6, stops: [{ r: 3, h: 10 }] },
  cartilage: { foot: 8, stops: [{ r: 6.7, h: 6, dome: true }] },
  corpuscle: { foot: 6, stops: [{ r: 4.7, h: 7, dome: true }] },
  loop: { foot: 4.4, stops: [{ r: 3, h: 6.5 }] },
  fibre: { foot: 10, stops: [{ x: -6, r: 2.8, h: 5, dome: true }, { x: 0, r: 2.8, h: 5, dome: true }, { x: 6, r: 2.8, h: 5, dome: true }] },
  redcell: { foot: 3.6, stops: [{ r: 3, h: 1.7 }] },
  // These one walks and shoots through.
  reticulum: { foot: 5.5, stops: [] },
  cilia: { foot: 2.8, stops: [] },
  flora: { foot: 1.8, stops: [] },
};

/** Cells to go into: how large, and whether they are packed ones with flat sides. */
const CELLS: Record<string, { r: [number, number, number]; box?: boolean; sink?: number }> = {
  keratinocyte: { r: [9, 7, 9], box: true }, neuron: { r: [9, 11.5, 9] }, astrocyte: { r: [8, 8, 8] }, taste: { r: [7, 9, 7] }, pneumocyte: { r: [9, 8, 9] }, cardiomyocyte: { r: [11, 7.5, 7.5], box: true },
  hepatocyte: { r: [9, 8.4, 9], box: true }, chief: { r: [8.4, 9.4, 8.4] }, lymph: { r: [8, 8, 8] }, tubular: { r: [8.4, 8.2, 8.4], box: true }, enterocyte: { r: [7.6, 10, 7.6] }, goblet: { r: [8, 10.4, 8] },
  umbrella: { r: [11, 7, 11] }, myocyte: { r: [12, 7, 7.4] }, osteoblast: { r: [8, 7.4, 8] }, stem: { r: [8.4, 8.4, 8.4] }, fibroblast: { r: [11, 6.6, 7.6] },
};
interface Wish {
  type: keyof typeof CELLS;
  n: number;
  on: readonly Kind[];
}
/** What grows in each place. */
const GROWS: Record<PlaceId | "open", readonly Wish[]> = {
  scalp: [{ type: "keratinocyte", n: 10, on: ["tissue", "fat"] }],
  brain: [{ type: "neuron", n: 24, on: ["brain"] }, { type: "astrocyte", n: 9, on: ["brain"] }],
  mouth: [{ type: "taste", n: 5, on: ["tissue", "mouth", "tongue"] }],
  lungs: [{ type: "pneumocyte", n: 40, on: ["lung"] }],
  heart: [{ type: "cardiomyocyte", n: 14, on: ["heart", "tissue"] }],
  liver: [],
  stomach: [{ type: "chief", n: 16, on: ["stomach", "tissue"] }],
  spleen: [{ type: "lymph", n: 13, on: ["spleen", "tissue"] }],
  kidneys: [{ type: "tubular", n: 16, on: ["kidney", "tissue"] }],
  gut: [{ type: "enterocyte", n: 38, on: ["gut"] }, { type: "goblet", n: 14, on: ["colon", "tissue"] }],
  bladder: [{ type: "umbrella", n: 7, on: ["bladder", "tissue"] }],
  biceps: [{ type: "myocyte", n: 28, on: ["muscle"] }, { type: "osteoblast", n: 5, on: ["bone"] }],
  hand: [{ type: "keratinocyte", n: 12, on: ["tissue", "fat", "muscle"] }],
  thigh: [{ type: "myocyte", n: 20, on: ["muscle"] }, { type: "stem", n: 12, on: ["marrow"] }, { type: "osteoblast", n: 6, on: ["bone"] }],
  knee: [{ type: "osteoblast", n: 10, on: ["bone", "tissue", "muscle"] }],
  foot: [{ type: "keratinocyte", n: 18, on: ["tissue", "fat", "muscle"] }],
  open: [{ type: "fibroblast", n: 74, on: ["tissue"] }, { type: "myocyte", n: 40, on: ["muscle"] }],
};
/** What else stands there: how many, on which ground, how far apart from their like, and how much their size varies. */
const STANDS: readonly { kind: keyof typeof PROPS; n: number; on: readonly Kind[]; size: [number, number]; within?: PlaceId; high?: boolean }[] = [
  { kind: "flake", n: 90, on: ["tissue", "fat", "skin"], size: [0.6, 1.35], within: "scalp" },
  { kind: "flake", n: 22, on: ["tissue", "fat", "skin"], size: [0.6, 1.1], within: "hand" },
  { kind: "flake", n: 26, on: ["tissue", "fat", "skin"], size: [0.6, 1.2], within: "foot" },
  { kind: "nerve", n: 34, on: ["brain"], size: [0.8, 1.5] },
  { kind: "myelin", n: 26, on: ["brain"], size: [0.85, 1.2] },
  { kind: "bronchus", n: 30, on: ["lung"], size: [0.75, 1.4] },
  { kind: "alveoli", n: 78, on: ["lung"], size: [0.6, 1.35] },
  { kind: "villus", n: 190, on: ["gut"], size: [0.7, 1.35] },
  { kind: "villus", n: 40, on: ["stomach"], size: [0.45, 0.7] },
  { kind: "glomerulus", n: 9, on: ["kidney"], size: [0.62, 0.9] },
  { kind: "tubule", n: 34, on: ["kidney"], size: [0.7, 1.2] },
  { kind: "stone", n: 9, on: ["kidney", "gall"], size: [0.6, 1.1] },
  { kind: "fat", n: 150, on: ["fat"], size: [0.62, 1.35] },
  { kind: "arch", n: 30, on: ["marrow"], size: [0.8, 1.25] },
  { kind: "collagen", n: 110, on: ["tissue"], size: [0.8, 1.6] },
  { kind: "collagen", n: 40, on: ["muscle"], size: [0.8, 1.3] },
  { kind: "crystal", n: 15, on: ["tissue", "bone", "muscle"], size: [0.6, 1.2], within: "knee" },
  { kind: "crystal", n: 9, on: ["tissue", "bone", "fat"], size: [0.5, 1], within: "foot" },
  { kind: "papilla", n: 30, on: ["tongue"], size: [0.6, 1.1] },
  { kind: "stone", n: 60, on: ["tissue", "muscle"], size: [0.45, 1] },
  { kind: "chorda", n: 7, on: ["heart", "tissue"], size: [0.8, 1.2], within: "heart" },
  { kind: "valve", n: 7, on: ["heart", "tissue"], size: [0.9, 1.3], within: "heart" },
  { kind: "valve", n: 6, on: ["muscle", "tissue"], size: [0.8, 1.1], within: "thigh" },
  { kind: "cartilage", n: 14, on: ["bone", "tissue", "muscle"], size: [0.7, 1.3], within: "knee" },
  { kind: "corpuscle", n: 7, on: ["tissue", "fat", "muscle"], size: [0.8, 1.3], within: "hand" },
  { kind: "corpuscle", n: 7, on: ["tissue", "fat", "muscle"], size: [0.8, 1.3], within: "foot" },
  { kind: "loop", n: 26, on: ["tissue", "fat", "muscle", "skin"], size: [0.8, 1.3], within: "hand" },
  { kind: "loop", n: 26, on: ["tissue", "fat", "muscle", "skin"], size: [0.8, 1.3], within: "foot" },
  { kind: "reticulum", n: 22, on: ["spleen"], size: [0.8, 1.3] },
  { kind: "fibre", n: 30, on: ["muscle"], size: [0.8, 1.2] },
  { kind: "redcell", n: 36, on: ["tissue", "muscle"], size: [0.95, 1.05] },
  { kind: "cilia", n: 70, on: ["lung", "pipe"], size: [0.8, 1.25] },
  { kind: "flora", n: 220, on: ["gut", "colon"], size: [0.8, 1.4] },
];

export interface Placed {
  cells: CellData[];
  props: Record<string, number[]>;
  solids: number[];
  loot: number[];
  /** What keeps the light from the ground: x, z, radius, height, repeated. */
  shades: number[];
}
export function furnish(relief: Relief): Placed {
  const rng: Rng = makeRng(77);
  const { height, water, kind } = relief;
  const floor = (x: number, z: number) => {
    const [u, v] = [(x - X0) / FINE, (z - Z0) / FINE];
    return Math.max(height.at(u, v), water.at(u, v));
  };
  const kindAt = (x: number, z: number): Kind => KINDS[kind[clamp(Math.round((z - Z0) / FINE), 0, H - 1) * W + clamp(Math.round((x - X0) / FINE), 0, W - 1)]];
  const slope = (x: number, z: number) => Math.hypot(floor(x + 5, z) - floor(x - 5, z), floor(x, z + 5) - floor(x, z - 5)) / 10;
  const streams = RIVERS.flatMap((r) => trace(r, 12));
  const dry = (x: number, z: number, r: number) => streams.every(([a, b, w]) => Math.hypot(a - x, b - z) > w + r + 2.5);
  const taken: { x: number; z: number; r: number }[] = [];
  /** Room for something this wide, with a gap to its neighbours that a germ gets through. */
  const free = (x: number, z: number, r: number, gap: number) => taken.every((t) => Math.hypot(t.x - x, t.z - z) > t.r + r + gap);
  const placeOf = (x: number, z: number) => PLACE_PLANS.findIndex((p) => p.spots.some(([a, b, r]) => Math.hypot(a - x, b - z) < r));

  // ---------- Room to get round ----------

  // The ground as `Ways` sees it: points that one can walk on, and slopes that one gets up and down.
  const { nx, nz, step } = GRID;
  const level = new Float32Array(nx * nz);
  const open = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const [x, z] = [GRID.x0 + i * step, GRID.z0 + j * step];
    level[j * nx + i] = floor(x, z);
    open[j * nx + i] = outline(x, z) < -7 ? 1 : 0;
  }
  type Disc = readonly [x: number, z: number, r: number];
  const covered = (discs: readonly Disc[]): Set<number> => {
    const out = new Set<number>();
    for (const [x, z, r] of discs) {
      const far = r + 1.7;
      for (let j = Math.ceil((z - far - GRID.z0) / step); j <= (z + far - GRID.z0) / step; j++) for (let i = Math.ceil((x - far - GRID.x0) / step); i <= (x + far - GRID.x0) / step; i++) {
        if (Math.hypot(GRID.x0 + i * step - x, GRID.z0 + j * step - z) < far && open[j * nx + i]) out.add(j * nx + i);
      }
    }
    return out;
  };
  /** Closes the points under a thing, unless that would part ground which hangs together: whoever comes down there would be locked in by it. */
  const claim = (discs: readonly Disc[]): boolean => {
    const shut = covered(discs);
    if (shut.size === 0) return true;
    const [cx, cz] = [discs.reduce((s, d) => s + d[0], 0) / discs.length, discs.reduce((s, d) => s + d[1], 0) / discs.length];
    const far = Math.max(...discs.map(([x, z, r]) => Math.hypot(x - cx, z - cz) + r)) + 15;
    const [i0, i1] = [Math.max(1, Math.ceil((cx - far - GRID.x0) / step)), Math.min(nx - 2, Math.floor((cx + far - GRID.x0) / step))];
    const [j0, j1] = [Math.max(1, Math.ceil((cz - far - GRID.z0) / step)), Math.min(nz - 2, Math.floor((cz + far - GRID.z0) / step))];
    const parts = (without: Set<number> | null): Map<number, number> => {
      const part = new Map<number, number>();
      const free = (o: number) => open[o] === 1 && !without?.has(o);
      let n = 0;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        if (!free(j * nx + i) || part.has(j * nx + i)) continue;
        const list = [j * nx + i];
        part.set(list[0], ++n);
        for (let o = list.pop(); o !== undefined; o = list.pop()) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
          const [pi, pj] = [(o % nx) + a, Math.floor(o / nx) + b];
          const p = pj * nx + pi;
          if (pi < i0 || pi > i1 || pj < j0 || pj > j1 || !free(p) || part.has(p)) continue;
          const slant = a !== 0 && b !== 0;
          if ((slant && (!free(o + a) || !free(o + b * nx))) || Math.abs(level[p] - level[o]) >= 1.12 * step * (slant ? 1.41 : 1)) continue;
          part.set(p, n);
          list.push(p);
        }
      }
      return part;
    };
    const [before, after] = [parts(null), parts(shut)];
    const became = new Map<number, Map<number, number>>();
    for (const [o, was] of before) {
      const now = after.get(o);
      if (now === undefined) continue;
      const m = became.get(was) ?? new Map<number, number>();
      m.set(now, (m.get(now) ?? 0) + 1);
      became.set(was, m);
    }
    // A single point between two things is no pocket: a germ is smaller than that.
    for (const m of became.values()) if ([...m.values()].filter((n) => n > 1).length > 1) return false;
    for (const o of shut) open[o] = 0;
    return true;
  };

  const cells: CellData[] = [];
  const props: Record<string, number[]> = {};
  const solids: number[] = [];
  const shades: number[] = [];
  const one = (v: number) => Math.round(v * 100) / 100;
  const discsOf = (name: string, x: number, z: number, turn: number, size: number): Disc[] =>
    PROPS[name].stops.map((t) => [x + (t.x ?? 0) * size * Math.cos(turn) + (t.z ?? 0) * size * Math.sin(turn), z - (t.x ?? 0) * size * Math.sin(turn) + (t.z ?? 0) * size * Math.cos(turn), t.r * size]);
  const stand = (name: string, x: number, z: number, turn: number, size: number, y = floor(x, z)) => {
    (props[name] ??= []).push(one(x), one(y), one(z), one(turn), one(size));
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    for (const t of PROPS[name].stops) {
      const [px, pz] = [(t.x ?? 0) * size, (t.z ?? 0) * size];
      solids.push(one(x + px * c + pz * s), one(z - px * s + pz * c), one(t.r * size), one(y - (t.dome ? 0 : 6)), one(y + t.h * size), (t.dome ? 1 : 0) + (t.bouncy ? 2 : 0));
      shades.push(x + px * c + pz * s, z - px * s + pz * c, t.r * size, t.h * size);
    }
    taken.push({ x, z, r: PROPS[name].foot * size });
  };
  const cell = (type: string, x: number, z: number, turn: number, size: number, place: number) => {
    const { r, box, sink } = CELLS[type];
    const [rx, ry, rz] = r.map((v) => one(v * size));
    const y = floor(x, z) + ry * (sink ?? (box ? 0.62 : 0.56));
    cells.push({ place, type, p: [one(x), one(y), one(z)], r: [rx, ry, rz], q: [0, Math.round(Math.sin(turn / 2) * 1e4) / 1e4, 0, Math.round(Math.cos(turn / 2) * 1e4) / 1e4], box: box ?? false, n: [0, 0.05, 0, box ? 0.42 : 0.44] });
    taken.push({ x, z, r: Math.max(rx, rz) * (box ? 1.08 : 1) });
    shades.push(x, z, Math.max(rx, rz) * 0.86, ry * 1.5);
  };

  // ---------- What has its fixed place ----------

  // Ribs: only their feet touch the ground.
  for (const { from, to } of RIBS) {
    const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
    (props.rib ??= []).push(one(from[0]), one(floor(...(from as [number, number]))), one(from[1]), one(Math.atan2(-dz, dx)), one(Math.hypot(dx, dz)));
    for (const [x, z] of [from, to]) {
      const y = floor(x, z);
      solids.push(one(x), one(z), 6.5, one(y - 8), one(y + 40), 0);
      for (const o of covered([[x, z, 6.5]])) open[o] = 0;
      taken.push({ x, z, r: 7.5 });
    }
  }
  // Teeth in two rows. One is missing in each: between the others nobody gets through, and the way round them is long.
  for (let i = -4; i <= 4; i++) for (const row of [-1, 1]) {
    if (i === row) continue;
    const a = (i / 4.6) * 1.12;
    const x = Math.sin(a) * 46;
    for (const o of covered(discsOf("tooth", x, -597 + row * (Math.cos(a) * 17 + 2.5), row < 0 ? 0 : Math.PI, 0.6))) open[o] = 0;
    stand("tooth", x, -597 + row * (Math.cos(a) * 17 + 2.5), row < 0 ? 0 : Math.PI, 0.6 - 0.014 * i * i + (Math.abs(i) > 2 ? 0.05 : 0));
  }
  // Hairs, in the skin round the crown.
  for (let i = 0; i < 17; i++) {
    const a = ((i + 0.5) / 17 - 0.5) * 2.7 + (rng() - 0.5) * 0.08;
    for (let r = 200; r > 60; r--) {
      const [x, z] = [Math.sin(a) * r * 0.92, -756 - Math.cos(a) * r];
      if (outline(x, z) > -(17 + (i % 3) * 9)) continue;
      // The river runs round the crown as well: further in until there is dry ground.
      if (!dry(x, z, 11) || !free(x, z, 11, 4) || !claim([[x, z, 10]])) continue;
      stand("hair", x, z, rng() * 6.28, 0.62 + rng() * 0.3);
      break;
    }
  }
  // Rows of liver cells run from the rim of each lobule to its vein.
  const liver = PLACES.indexOf("liver");
  const lobules = new Map<string, { x: number; z: number }>();
  for (let x = -240; x < 20; x += 6) for (let z = -220; z < -40; z += 6) {
    if (organs.liver(x, z) > -4) continue;
    const l = lobule(x, z);
    lobules.set(`${l.cx},${l.cz}`, { x: l.cx, z: l.cz });
  }
  for (const l of lobules.values()) {
    const shift = rng() * 0.3;
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + shift + 0.5;
      const [x, z] = [l.x + Math.cos(a) * 13.6, l.z + Math.sin(a) * 13.6];
      if (organs.liver(x, z) < -6 && free(x, z, 7.6, 3.4) && dry(x, z, 8) && claim([[x, z, 7.8]])) cell("hepatocyte", x, z, -a, 0.8 + rng() * 0.1, liver);
    }
  }

  // The filters of the kidneys, in their rind.
  for (const side of [-1, 1]) for (const [x, z] of [[214, -66], [226, -40], [228, -10], [220, 18], [196, -72], [204, 28]]) {
    if (free(side * x, z, 9, 2.4) && claim([[side * x, z, 7.2]])) stand("glomerulus", side * x, z, rng() * 6.28, 0.62 + rng() * 0.14);
  }

  // ---------- What grows wild ----------

  /** All points of the picture with each kind of ground. */
  const grounds = new Map<Kind, number[]>();
  for (let o = 0; o < W * H; o++) {
    const k = KINDS[kind[o]];
    const list = grounds.get(k);
    if (list) list.push(o);
    else grounds.set(k, [o]);
  }
  const sow = (blocks: boolean, what: string, n: number, on: readonly Kind[], within: PlaceId | "open" | null, r: () => number, gap: number, steep: number, discs: (x: number, z: number, turn: number) => Disc[], put: (x: number, z: number, turn: number, place: number) => void) => {
    const plan = within && within !== "open" ? PLACE_PLANS.findIndex((p) => p.id === within) : -1;
    const here = on.flatMap((k) => grounds.get(k) ?? []).filter((o) => {
      const at = placeOf(X0 + (o % W) * FINE, Z0 + Math.floor(o / W) * FINE);
      return within === null || (within === "open" ? at < 0 : at === plan);
    });
    let left = n;
    for (let tries = 0; tries < n * 90 && left > 0 && here.length > 0; tries++) {
      const o = here[Math.floor(rng() * here.length)];
      const [x, z] = [X0 + (o % W) * FINE + rng() - 0.5, Z0 + Math.floor(o / W) * FINE + rng() - 0.5];
      const size = r();
      // A lane along the skin stays free, or things would close off a finger.
      if (outline(x, z) > -(size + (blocks ? 13 : 7)) || slope(x, z) > steep || !free(x, z, size, gap) || !dry(x, z, size)) continue;
      const turn = rng() * 6.28;
      if (!claim(discs(x, z, turn))) continue;
      put(x, z, turn, placeOf(x, z));
      left--;
    }
    if (left > n * 0.2) console.warn(`Room for only ${n - left} of ${n} ${what} in ${within ?? "all"}`);
  };
  for (const [place, wishes] of Object.entries(GROWS) as [PlaceId | "open", readonly Wish[]][]) for (const w of wishes) {
    let size = 1;
    const r = CELLS[w.type].r;
    sow(true, w.type, w.n, w.on, place, () => Math.max(r[0], r[2]) * (size = 0.78 + rng() * 0.34), 4.4, 0.85, (x, z) => [[x, z, Math.max(r[0], r[2]) * size]], (x, z, turn, at) => cell(w.type, x, z, turn, size, at));
  }
  for (const s of STANDS) {
    let size = 1;
    const { foot } = PROPS[s.kind];
    sow(PROPS[s.kind].stops.length > 0, s.kind, s.n, s.on, s.within ?? null, () => foot * (size = s.size[0] + (s.size[1] - s.size[0]) * rng() ** 1.5), foot > 5 ? 2.4 : 1.2, 1.5, (x, z, turn) => discsOf(s.kind, x, z, turn, size), (x, z, turn) => stand(s.kind, x, z, turn, size));
  }

  // ---------- Where things may lie ----------

  const loot: number[] = [];
  const best = new Set<number>((["spleen", "heart", "brain", "liver"] as const).map((id) => PLACES.indexOf(id)));
  for (const c of cells) for (let k = 0; k < 2; k++) {
    const a = rng() * 6.28;
    const d = Math.max(c.r[0], c.r[2]) + 2.5 + rng() * 3;
    const [x, z] = [c.p[0] + Math.cos(a) * d, c.p[2] + Math.sin(a) * d];
    if (outline(x, z) > -14 || !dry(x, z, 0) || slope(x, z) > 0.9 || !taken.every((t) => Math.hypot(t.x - x, t.z - z) > t.r + 1.4)) continue;
    loot.push(one(x), one(z), best.has(c.place) ? 2 : 1);
  }
  return { cells, props, solids, loot, shades };
}
