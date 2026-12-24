import { prune, solveFlow, type Builder, type Edge, type Net, type Recipe } from "./builder.ts";
import { add, cross, dist, mix, norm, rope, spline, sub, type P, type PR, type Quat } from "./vec.ts";

/**
 * A pie slice of one liver lobule. The point of the slice is the central vein; the wide end is the portal side, where
 * blood arrives at three portal triads (vein, artery, bile duct). Plates of hepatocytes one cell thick radiate from
 * the central vein, and leaky sinusoids wind between them from the portal side inward.
 *
 * Places are given as (r, deg, y): distance from the central vein, angle away from the slice's middle, height.
 */
const AXIS_X = 112;
/** Half the opening of the slice. */
const SLICE = 31.5;
const R_OUTER = 246;
/** Floor and ceiling of the slice. The outermost cells run into them, so the edge reads as more liver. */
const DEEP = 46;
const HALL_R = 54;

/** Half sizes of a hepatocyte: along its plate, up, and across the plate. About 23 x 24 x 20 micrometres. */
const CELL: P = [9.5, 9.9, 8.4];
/** Heights of the cell rows. */
const ROWS = [-40, -20, 0, 20, 40];
const COLUMN = 19.4;
/** Room between a sinusoid and the cell surface: the space of Disse, widened until a germ can crawl in it. */
const DISSE = 3.5;

const rad = (deg: number) => (deg * Math.PI) / 180;
const polar = (r: number, deg: number, y: number): P => [AXIS_X - r * Math.cos(rad(deg)), y, r * Math.sin(rad(deg))];
/** Turns a cell so its long side runs along the radius at this angle. */
const radial = (deg: number, tilt = 0): Quat => {
  const a = (rad(deg) + Math.PI) / 2;
  return [Math.sin(tilt / 2) * Math.cos(a), Math.sin(a) * Math.cos(tilt / 2), -Math.sin(tilt / 2) * Math.sin(a), Math.cos(a) * Math.cos(tilt / 2)];
};

/** A vessel between two places. It never runs straight: it wanders, and swells where a Kupffer cell would sit. */
function course(a: P, b: P, r0: number, r1: number, wander: number, rise: number, phase: number): PR[] {
  const length = dist(a, b);
  const dir = norm(sub(b, a));
  const side = norm(cross(dir, Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const up = cross(side, dir);
  const n = Math.max(3, Math.ceil(length / 5.5));
  return Array.from({ length: n + 1 }, (_, i): PR => {
    const t = i / n;
    const bow = Math.sin(Math.PI * t);
    const p = add(add(mix(a, b, t), side, wander * bow * Math.sin(t * 6.3 + phase)), up, rise * bow * Math.cos(t * 4.4 + phase * 1.7));
    const swell = wander > 0 ? 0.45 * bow * Math.sin(t * 13 + phase * 3) : 0;
    return [...p, r0 + (r1 - r0) * t + swell];
  });
}

interface Vessels {
  /** Every sinusoid's middle line, for the reticulin wrapped around it. */
  sinusoids: PR[][];
}

function vessels(b: Builder, inlet: PR, outlet: PR): Vessels {
  const net: Net = { nodes: [], edges: [] };
  const lines: { edge: Edge; from: number; pts: PR[] }[] = [];
  const node = (p: P): number => net.nodes.push(p) - 1;
  const link = (a: number, z: number, kind: Edge["kind"], r0: number, r1: number, wander = 0, rise = 0): void => {
    const edge: Edge = { a, b: z, r0, r1, kind, pts: [], speed: 0 };
    net.edges.push(edge);
    lines.push({ edge, from: a, pts: course(net.nodes[a], net.nodes[z], r0, r1, wander, rise, b.range(0, 6.3)) });
  };

  const root = node([inlet[0], inlet[1], inlet[2]]);
  const hilum = node([-158, 4, 10]);
  link(root, hilum, "artery", inlet[3], 11);

  // The central vein, standing upright at the point of the slice.
  const drain = [node([AXIS_X, -23, 0]), node([AXIS_X, 0, 0]), node([AXIS_X, 23, 0])];
  link(drain[0], drain[1], "vein", 11.5, 12.5);
  link(drain[2], drain[1], "vein", 11.5, 12.5);
  const way = node([152, -4, -12]);
  const root2 = node([outlet[0], outlet[1], outlet[2]]);
  link(drain[1], way, "vein", 13, 14.5);
  link(way, root2, "vein", 14.5, outlet[3]);

  // Portal venules: one upright in each triad, fed from the hilum.
  const triads = [-22, 0, 22].map((deg) => {
    const r = deg === 0 ? 249 : 243;
    const mid = node(polar(r, deg, 0));
    const ends = [node(polar(r - 2, deg, -20)), node(polar(r - 2, deg, 20))];
    link(hilum, mid, "vein", 9.5, 7.5);
    link(mid, ends[0], "vein", 7, 6);
    link(mid, ends[1], "vein", 7, 6);
    return ends;
  });

  // Sinusoids, two storeys of them. Outer half: two side by side in each gap between plates. Inner half: they merge.
  const floors = [-20, 20].map((y) => {
    const at = (r: number, deg: number) => node(polar(r + b.range(-4, 4), deg + b.range(-0.5, 0.5), y + b.range(-4, 4)));
    return {
      start: [-25, -14, -6.6, 6.6, 14, 25].map((d) => at(232, d)),
      far: [-25, -14, -6.6, 6.6, 14, 25].map((d) => at(196, d)),
      merge: [-10, 10].map((d) => at(154, d)),
      mid: [-10, 10].map((d) => at(116, d)),
      near: [-10, 10].map((d) => at(76, d)),
      end: [-13, 13].map((d) => at(40, d)),
    };
  });
  const sinus = (a: number, z: number, r0: number, r1: number, wander = 2.2, rise = 6) => link(a, z, "capillary", r0, r1, wander, rise);
  floors.forEach((f, level) => {
    const feeder = [0, 0, 1, 1, 2, 2];
    f.start.forEach((n, i) => {
      link(triads[feeder[i]][level], n, "vein", 5.8, 5);
      sinus(n, f.far[i], 4.8, 5.1);
    });
    for (const s of [0, 1]) {
      const [a, z] = s === 0 ? [1, 2] : [3, 4];
      sinus(f.far[a], f.merge[s], 4.9, 5.3);
      sinus(f.far[z], f.merge[s], 4.9, 5.3);
      // The outermost one crosses its plate to join: a gap in the wall, and a shortcut.
      sinus(f.far[s === 0 ? 0 : 5], f.merge[s], 4.6, 5, 1, 3);
      sinus(f.merge[s], f.mid[s], 5.6, 5.8);
      sinus(f.mid[s], f.near[s], 5.6, 5.9);
      sinus(f.near[s], f.end[s], 5.8, 6);
      link(f.end[s], drain[level === 0 ? 0 : 2], "vein", 6, 7.5);
    }
  });
  // Cross links: sideways through the middle plate, and up and down between the storeys.
  sinus(floors[0].merge[0], floors[0].merge[1], 4.6, 4.6, 0, 2);
  sinus(floors[1].mid[0], floors[1].mid[1], 4.6, 4.6, 0, 2);
  sinus(floors[0].far[2], floors[0].far[3], 4.5, 4.5, 0, 2);
  sinus(floors[0].far[1], floors[1].far[1], 4.6, 4.6, 1.5, 1.5);
  sinus(floors[0].far[4], floors[1].far[4], 4.6, 4.6, 1.5, 1.5);
  sinus(floors[0].mid[0], floors[1].mid[0], 4.8, 4.8, 1.5, 1.5);
  sinus(floors[0].near[1], floors[1].near[1], 4.8, 4.8, 1.5, 1.5);

  // The hepatic artery's twig: thin, with a wall that holds, ending in a sinusoid.
  const twig = node(polar(240, 11, -6));
  link(hilum, twig, "artery", 4.6, 4.2);
  link(twig, floors[0].start[3], "artery", 4.2, 4.1, 0.8, 1);

  prune(net, [root, root2]);
  solveFlow(net, root, root2, 6, 21);
  const sinusoids: PR[][] = [];
  for (const l of lines) {
    if (!net.edges.includes(l.edge)) continue;
    l.edge.pts = l.edge.a === l.from ? l.pts : [...l.pts].reverse();
    if (l.edge.kind === "capillary") sinusoids.push(l.pts);
  }
  b.net(net);
  return { sinusoids };
}

/** Points all over a rounded box, to ask how close it comes to anything. */
const SHELL: P[] = (() => {
  const out: P[] = [];
  const steps = [-1, -0.6, -0.2, 0.2, 0.6, 1];
  for (const u of steps) for (const v of steps) for (const w of steps) {
    if (Math.max(Math.abs(u), Math.abs(v), Math.abs(w)) < 1) continue;
    const l = (u ** 4 + v ** 4 + w ** 4) ** 0.25;
    out.push([u / l, v / l, w / l]);
  }
  return out;
})();

/** Whether a box cell keeps the crawl space between itself and every vessel. */
function clearOfVessels(b: Builder, p: P, half: P, deg: number): boolean {
  const c = -Math.cos(rad(deg));
  const s = Math.sin(rad(deg));
  return SHELL.every(([u, v, w]) => {
    const x = u * half[0];
    const z = w * half[2];
    return b.vessel([p[0] + x * c - z * s, p[1] + v * half[1], p[2] + x * s + z * c]) > DISSE;
  });
}

interface Plate {
  deg: number;
  from: number;
  columns: number;
  /** Missing cells: shortcuts through the wall, as [column, row]. */
  windows: [number, number][];
}
const PLATES: Plate[] = [
  { deg: -20, from: 82, columns: 8, windows: [[2, 2], [5, 1], [6, 3]] },
  { deg: 0, from: 82, columns: 8, windows: [[3, 2], [3, 3], [6, 2]] },
  { deg: 20, from: 82, columns: 8, windows: [[1, 1], [4, 3], [6, 1]] },
  // The two plates that make the sides of the slice.
  { deg: -29.6, from: 62, columns: 9, windows: [] },
  { deg: 29.6, from: 62, columns: 9, windows: [] },
];

/** One hepatocyte, if it fits. It is moved or thinned a little before a gap is left in the plate. */
function hepatocyte(b: Builder, p: P, deg: number): { p: P; half: P } | null {
  const across: P = [Math.sin(rad(deg)), 0, Math.cos(rad(deg))];
  for (const [shift, thin] of [[0, 0], [1.4, 0], [-1.4, 0], [0, 0.7], [1.8, 0.7], [-1.8, 0.7]]) {
    const q = add(p, across, shift);
    const half: P = [CELL[0], CELL[1], CELL[2] - thin];
    if (!clearOfVessels(b, q, half, deg)) continue;
    const fat = b.rng() < 0.11;
    b.cell({
      type: fat ? "fattyhep" : "hepatocyte", p: q, r: half, q: radial(deg), box: true, enter: true,
      n: [b.range(-0.18, 0.18), b.range(-0.18, 0.18), b.range(-0.12, 0.12), b.range(0.34, 0.4)],
    });
    return { p: q, half };
  }
  return null;
}

/**
 * Bile canaliculi: the fine channels liver cells make between themselves. Drawn in the grooves between neighbours,
 * so a plate shows the chicken-wire pattern a stained liver section shows.
 */
function canaliculi(b: Builder, plate: Plate, cells: Map<string, { p: P; half: P }>): void {
  const across: P = [Math.sin(rad(plate.deg)), 0, Math.cos(rad(plate.deg))];
  const along: P = [-Math.cos(rad(plate.deg)), 0, Math.sin(rad(plate.deg))];
  const channel = (a: P, z: P): void => {
    const pts: PR[] = Array.from({ length: 6 }, (_, i): PR => {
      const t = i / 5;
      const p = add(add(mix(a, z, t), across, b.range(-0.35, 0.35)), [0, 1, 0], Math.sin(t * Math.PI * 2) * 0.5);
      return [...p, 0.2];
    });
    b.strands.push({ type: "canaliculus", pts });
  };
  for (const [key, cell] of cells) {
    const [k, j] = key.split(",").map(Number);
    for (const side of [-1, 1]) {
      const face = add(cell.p, across, side * cell.half[2] * 0.78);
      const top = add(face, [0, 1, 0], cell.half[1] * 0.96);
      const end = add(face, along, cell.half[0] * 0.96);
      if (cells.has(`${k},${j + 1}`)) channel(add(top, along, -cell.half[0] * 0.95), add(top, along, cell.half[0] * 0.95));
      if (cells.has(`${k + 1},${j}`)) channel(add(end, [0, 1, 0], -cell.half[1] * 0.95), add(end, [0, 1, 0], cell.half[1] * 0.95));
    }
  }
}

function plates(b: Builder): void {
  for (const plate of PLATES) {
    const built = new Map<string, { p: P; half: P }>();
    ROWS.forEach((y, j) => {
      // Rows are laid like brickwork, so the seams do not run straight through.
      const offset = (j % 2) * 4.5;
      for (let k = 0; k < plate.columns; k++) {
        if (plate.windows.some(([c, r]) => c === k && r === j)) continue;
        const r = plate.from + CELL[0] + k * COLUMN + offset;
        if (r + CELL[0] > R_OUTER - 6) continue;
        const cell = hepatocyte(b, polar(r, plate.deg + b.range(-0.25, 0.25), y + b.range(-0.3, 0.3)), plate.deg);
        if (cell) built.set(`${k},${j}`, cell);
      }
    });
    canaliculi(b, plate, built);
  }
  // Behind the central vein the other plates of the lobule begin: short spokes that show they all radiate from it.
  for (const deg of [-68, 68, -112, 112, -150, 150]) {
    for (const y of ROWS) hepatocyte(b, polar(36 + (Math.abs(y) % 40) / 10, deg, y), deg);
  }
  // The next lobule over, past the portal side: cells sunk into that wall too.
  for (let deg = -26; deg <= 26; deg += 4.6) {
    ROWS.forEach((y, j) => {
      const p = polar(R_OUTER + 9 + ((Math.abs(deg) * 7 + j * 5) % 7) * 0.7, deg + (j % 2) * 2, y);
      if (b.vessel(p) > 8 - 0.1) b.cell({ type: "hepatocyte", p, r: CELL, q: radial(deg + (j % 2) * 2), box: true, enter: false });
    });
  }
  // And they go on beyond the hall: cells sunk into its wall, so it is more liver and not a smooth shell.
  for (let deg = 40; deg <= 320; deg += 16.5) {
    ROWS.forEach((y, j) => {
      const p = polar(HALL_R + 4 + ((deg * 7 + j * 5) % 9) * 0.6, deg + (j % 2) * 7, y);
      if (b.vessel(p) > 8 - 0.1) b.cell({ type: "hepatocyte", p, r: CELL, q: radial(deg + (j % 2) * 7), box: true, enter: false });
    });
  }
}

/** A bile duct: a ring of small block-shaped cells around a channel, standing beside its portal vein. */
function bileDuct(b: Builder, centre: P): void {
  for (let level = 0; level < 7; level++) {
    for (let k = 0; k < 8; k++) {
      const a = (k + (level % 2) * 0.5) * (Math.PI / 4);
      const p: P = [centre[0] + Math.cos(a) * 6.4, centre[1] - 18.6 + level * 6.2, centre[2] + Math.sin(a) * 6.4];
      if (b.vessel(p) < 3.4) continue;
      b.cell({ type: "cholangio", p, r: [2.1, 3.05, 2.6], q: [0, Math.sin(-a / 2), 0, Math.cos(-a / 2)], box: true, enter: false, n: [-0.3, 0, 0, 0.55] });
    }
  }
}

/** A wavy bundle of collagen fibres, as a twisted rope. */
function bundle(b: Builder, a: P, z: P, thick: number): void {
  const side = norm(cross(sub(z, a), [0.3, 1, 0.2]));
  const wave = b.range(1.5, 4);
  const phase = b.range(0, 6);
  const pts: PR[] = Array.from({ length: 8 }, (_, i): PR => {
    const t = i / 7;
    return [...add(mix(a, z, t), side, Math.sin(t * 7 + phase) * wave), thick * Math.max(0.05, Math.sin(Math.PI * t) ** 0.4)];
  });
  for (const s of rope(spline(pts, 3.4), 3, 16)) b.strands.push({ type: "collagen", pts: s });
}

/** The connective tissue of a portal triad, and the sleeve around the central vein. */
function fibres(b: Builder, found: Vessels): void {
  for (const deg of [-22, 0, 22]) {
    const r = deg === 0 ? 249 : 243;
    const c = polar(r, deg, 0);
    for (let i = 0; i < 20; i++) {
      const at = (): P => {
        const a = b.range(0, Math.PI * 2);
        const d = b.range(10, 17);
        return [c[0] + Math.cos(a) * d * 0.7, b.range(-42, 42), c[2] + Math.sin(a) * d];
      };
      const a = at();
      const z = add(a, [b.range(-10, 10), b.range(-30, 30), b.range(-20, 20)]);
      if (b.vessel(mix(a, z, 0.5)) > 2.5) bundle(b, a, z, b.range(0.3, 0.6));
    }
  }
  // Thin upright and ring fibres around the central vein.
  for (let ring = -28; ring <= 28; ring += 8) {
    const pts: PR[] = Array.from({ length: 33 }, (_, i): PR => {
      const a = (i / 32) * Math.PI * 2;
      return [AXIS_X + Math.cos(a) * 14.2, ring + Math.sin(a * 3 + ring) * 1.6, Math.sin(a) * 14.2, 0.28];
    });
    b.strands.push({ type: "collagen", pts });
  }
  // Reticulin: the fine net that holds a sinusoid's lining, seen as a loose double spiral.
  for (const course of found.sinusoids) {
    const line = spline(course, 1.8);
    for (const turn of [0, Math.PI]) {
      let along = 0;
      let pts: PR[] = [];
      const flush = () => {
        if (pts.length > 2) b.strands.push({ type: "reticulin", pts });
        pts = [];
      };
      for (let i = 1; i + 1 < line.length; i++) {
        const p: P = [line[i][0], line[i][1], line[i][2]];
        along += dist(p, [line[i - 1][0], line[i - 1][1], line[i - 1][2]]);
        const dir = norm(sub([line[i + 1][0], line[i + 1][1], line[i + 1][2]], [line[i - 1][0], line[i - 1][1], line[i - 1][2]]));
        const side = norm(cross(dir, [0, 1, 0]));
        const up = cross(side, dir);
        const a = (along / 26) * Math.PI * 2 + turn;
        // The drawn wall sits further out than the radius says, because the pieces of a tube melt into each other.
        let q: P | null = null;
        for (let out = 0.6; out < 3.2 && !q; out += 0.35) {
          const at = add(add(p, side, Math.cos(a) * (line[i][3] + out)), up, Math.sin(a) * (line[i][3] + out));
          if (b.vessel(at) > 0.3) q = at;
        }
        // Where two vessels meet there is no outside, so the fibre breaks off.
        if (q) pts.push([...q, 0.17]);
        else flush();
      }
      flush();
    }
  }
}

export const liver: Recipe = {
  id: "liver",
  seed: 63,
  inlet: [-205, 0, 26, 13],
  outlet: [205, 0, -26, 16],
  radius: 215,
  wall: 0.12,
  build(b) {
    const s = Math.sin(rad(SLICE));
    const c = Math.cos(rad(SLICE));
    const w = Math.sin(rad(15));
    const v = Math.cos(rad(15));
    b.rooms.push(
      // The slice: two straight sides that meet at the central vein, and two faces of the hexagon on the portal side.
      {
        c: [AXIS_X - 130, 0, 0], r: 1e4,
        planes: [
          s, 0, c, AXIS_X * s, s, 0, -c, AXIS_X * s,
          -v, 0, w, -AXIS_X * v + R_OUTER, -v, 0, -w, -AXIS_X * v + R_OUTER,
          1, 0, 0, AXIS_X + 6, 0, 1, 0, DEEP, 0, -1, 0, DEEP,
        ],
      },
      // The hall around the central vein, where every sinusoid ends.
      { c: [AXIS_X, 0, 0], r: HALL_R, planes: [0, 1, 0, DEEP, 0, -1, 0, DEEP] },
    );
    const found = vessels(b, this.inlet, this.outlet);
    plates(b);
    bileDuct(b, polar(236, 27, 0));
    bileDuct(b, polar(238, -27, 0));
    bileDuct(b, polar(250, 5.5, 0));
    fibres(b, found);
  },
};
