import { rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { clamp, lerp, smoothstep } from "../../shared/math.ts";
import { KINDS, type Kind } from "../../shared/land.ts";
import { layers, makeNoise2, makeSpots } from "./noise.ts";
import { COLON, HEART, LUNG, along, grain, organs, type OrganName, type P2 } from "./plan.ts";
import { png } from "./png.ts";
import { DRY, FINE, H, W, X0, Z0, lobule, type Relief } from "./relief.ts";

/**
 * The land as a plate in an atlas of anatomy: what colour the ground has, seen from above, at one unit for each point. The organs are drawn the way one
 * knows them, so that they can be named from the needle. And the light: what keeps the sky and the lamp from the ground, and where it is wet.
 */

/** Colours as one sees them, three to a kind of ground: in the furrows, on the slopes, on the ridges. */
const COLOURS: Record<Kind, readonly [string, string, string]> = {
  outside: ["#140812", "#140812", "#1c0d18"], skin: ["#86533e", "#ab7256", "#c8957a"], fat: ["#98662a", "#c4923e", "#e0bc6c"], tissue: ["#64323c", "#8a4c52", "#a86a68"], muscle: ["#4a0e12", "#7c2022", "#a43c36"],
  bone: ["#a8997a", "#d4c7a8", "#ece3ca"], marrow: ["#450c14", "#781c24", "#a44040"], brain: ["#6c3c54", "#b98e96", "#e4c6bc"], lung: ["#9a5a68", "#c4848a", "#dea8a4"], heart: ["#62101a", "#8e2226", "#b04038"],
  liver: ["#40120c", "#662416", "#84382a"], gall: ["#2c401a", "#4e6a26", "#789444"], stomach: ["#883430", "#b45c50", "#d68a78"], acid: ["#5c4412", "#80601c", "#a2823a"], spleen: ["#2a0c2e", "#501c44", "#763862"],
  kidney: ["#46100e", "#70201a", "#943a2e"], colon: ["#7a443e", "#ac7262", "#d09e88"], gut: ["#84343a", "#bc6a62", "#e29c90"], bladder: ["#8e5e42", "#be8e68", "#dcba94"], urine: ["#8a6614", "#b08c2c", "#cfae54"],
  eye: ["#e9e6e0", "#f3f1ec", "#fbfaf7"], mouth: ["#48101a", "#80262e", "#a84448"], tongue: ["#94383e", "#bc605e", "#d88c84"], pipe: ["#8ca0a8", "#bccaca", "#e0e8e6"], blood: ["#4a040c", "#7e0a10", "#a61c1a"],
};
type Rgb = readonly [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as Rgb;
const PALETTE = KINDS.map((k) => COLOURS[k].map(rgb));

/** How much of the sky each point of the ground sees, 0..1, and how much light of the lamp falls on it. */
function light(r: Relief): { sky: Float32Array; sun: Float32Array } {
  const h = r.height.v.map((v, i) => Math.max(v, r.water.v[i]));
  const sky = new Float32Array(W * H);
  const sun = new Float32Array(W * H).fill(1);
  const rays = 12;
  for (let k = 0; k < rays; k++) {
    const a = (k / rays) * Math.PI * 2 + 0.2;
    const [dx, dz] = [Math.cos(a), Math.sin(a)];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      let up = 0;
      for (const s of [1.5, 3, 5, 8, 13, 21]) {
        const [x, y] = [Math.round(i + dx * s), Math.round(j + dz * s)];
        if (x < 0 || y < 0 || x >= W || y >= H) break;
        up = Math.max(up, (h[y * W + x] - h[j * W + i]) / (s * FINE));
      }
      sky[j * W + i] += 1 - up / Math.sqrt(1 + up * up);
    }
  }
  for (let i = 0; i < sky.length; i++) sky[i] /= rays;
  // The lamp stands in the north-west, forty degrees over the land.
  const [lx, lz, rise] = [-0.72, -0.69, 0.84];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let dark = 0;
    for (let s = 1.5; s < 34; s *= 1.28) {
      const [x, y] = [Math.round(i + lx * s), Math.round(j + lz * s)];
      if (x < 0 || y < 0 || x >= W || y >= H) break;
      dark = Math.max(dark, smoothstep(-1.2, 2.6, h[y * W + x] - h[j * W + i] - s * FINE * rise));
    }
    sun[j * W + i] = 1 - dark;
  }
  return { sky, sun };
}

/** Units from each point of the picture to the nearest water, as far as a few dozen. */
function fromWater(r: Relief): Float32Array {
  const d = Float32Array.from(r.water.v, (v) => (v === DRY ? 1e3 : 0));
  const pass = (from: number, to: number, step: number) => {
    for (let j = from; j !== to; j += step) for (let i = step > 0 ? 0 : W - 1; i >= 0 && i < W; i += step) {
      const o = j * W + i;
      for (const [a, b, c] of [[-1, 0, FINE], [0, -1, FINE], [-1, -1, FINE * 1.414], [1, -1, FINE * 1.414]]) {
        const [x, y] = [i + a * step, j + b * step];
        if (x >= 0 && y >= 0 && x < W && y < H) d[o] = Math.min(d[o], d[y * W + x] + c);
      }
    }
  };
  pass(0, H, 1);
  pass(H - 1, -1, -1);
  return d;
}

// ---------- The brush ----------

/** The colour of the point that is being painted. */
const c = [0, 0, 0];
function cover(colour: Rgb, a: number): void {
  if (a <= 0) return;
  const k = Math.min(1, a);
  c[0] += (colour[0] - c[0]) * k;
  c[1] += (colour[1] - c[1]) * k;
  c[2] += (colour[2] - c[2]) * k;
}
function shade(by: number): void {
  c[0] *= by;
  c[1] *= by;
  c[2] *= by;
}

/** A vessel or a duct: the points it runs through, how wide at its start and at its end, and the box round it. */
interface Stroke {
  pts: readonly P2[];
  from: number;
  to: number;
  colour: Rgb;
  length: number;
  box: [number, number, number, number];
}
function stroke(pts: readonly P2[], from: number, to: number, colour: string): Stroke {
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return { pts, from, to, colour: rgb(colour), length, box: [Math.min(...xs) - from, Math.min(...zs) - from, Math.max(...xs) + from, Math.max(...zs) + from] };
}
/** Paints it as a round thing: light along its upper left side, dark along the other, with a shadow beside it. */
function draw(s: Stroke, x: number, z: number): void {
  if (x < s.box[0] - 3 || z < s.box[1] - 3 || x > s.box[2] + 3 || z > s.box[3] + 3) return;
  const at = along(x, z, s.pts);
  const half = lerp(s.from, s.to, at.s / s.length) / 2;
  if (at.d > half + 3) return;
  shade(1 - 0.3 * smoothstep(half + 3, half, at.d));
  const inside = smoothstep(half + 0.6, half - 0.6, at.d);
  if (inside <= 0) return;
  // To which side of the line the point is.
  const [a, b] = [s.pts[at.i], s.pts[at.i + 1]];
  const side = Math.sign((x - a[0]) * (b[1] - a[1]) - (z - a[1]) * (b[0] - a[0]));
  const lit = side * ((-0.72 * at.uz + 0.69 * at.ux) > 0 ? 1 : -1) * (at.d / Math.max(half, 0.5));
  cover(s.colour, inside);
  shade(1 + inside * (0.26 * lit + 0.16 * (1 - (at.d / Math.max(half, 0.5)) ** 2) - 0.1));
}

// ---------- The heart ----------

const [HC, HS] = [Math.cos(HEART.turn), Math.sin(HEART.turn)];
/** From the heart's own frame, one unit to its side, to the land. */
const onHeart = (u: number, v: number): P2 => [HEART.x + u * HEART.rx * HC - v * HEART.rz * HS, HEART.z + u * HEART.rx * HS + v * HEART.rz * HC];
const vessel = (pts: readonly (readonly [number, number])[], from: number, to: number, colour: string) => stroke(pts.map(([u, v]) => onHeart(u, v)), from, to, colour);
/** The coronary arteries, each with the fat of its groove and its vein beside it. */
const CORONARY: readonly (readonly [readonly (readonly [number, number])[], number, number])[] = [
  [[[0.1, -0.36], [0.27, -0.1], [0.24, 0.2], [0.13, 0.5], [0.02, 0.78], [-0.03, 0.96]], 5.4, 1.8],
  [[[0.26, -0.1], [0.5, 0.05], [0.66, 0.28], [0.74, 0.52]], 3, 1],
  [[[0.23, 0.22], [0.42, 0.42], [0.46, 0.66]], 2.6, 1],
  [[[-0.02, -0.4], [-0.34, -0.34], [-0.66, -0.26], [-0.86, 0.0], [-0.82, 0.3], [-0.56, 0.56]], 5.4, 2],
  [[[-0.72, -0.2], [-0.5, 0.1], [-0.44, 0.44], [-0.3, 0.62]], 2.8, 1],
  [[[0.1, -0.38], [0.48, -0.42], [0.8, -0.28], [0.95, 0.02]], 4.6, 1.8],
];
const HEART_FAT = CORONARY.map(([p, from, to]) => vessel(p, from * 2.9, to * 2.4, "#d6a450"));
const HEART_VEINS = CORONARY.map(([p, from, to]) => vessel(p.map(([u, v]) => [u + 0.07, v + 0.015] as [number, number]), from * 0.7, to * 0.6, "#522a5c"));
const HEART_ARTERIES = CORONARY.map(([p, from, to]) => vessel(p, from * 1.15, to * 0.95, "#e8483a"));
/** The great vessels that leave the top of it. */
const GREAT = [
  vessel([[-0.5, -0.46], [-0.56, -0.72], [-0.52, -1.14]], 13, 12, "#453c7c"),
  vessel([[0.02, -0.44], [-0.1, -0.74], [-0.06, -0.98], [0.2, -1.08], [0.44, -0.98]], 18, 13, "#b23c3c"),
  vessel([[0.24, -0.4], [0.16, -0.66], [0.28, -0.84], [0.6, -0.86], [0.92, -0.76]], 17, 10, "#5c4c8e"),
];

function paintHeart(x: number, z: number, n: (x: number, z: number) => number): void {
  const d = -organs.heart(x, z);
  if (d < -26) return;
  if (d > -4) {
    const [dx, dz] = [x - HEART.x, z - HEART.z];
    const u = (dx * HC + dz * HS) / HEART.rx;
    const v = (-dx * HS + dz * HC) / HEART.rz;
    const inside = smoothstep(-2, 2, d);
    // Fibres that wind round the chambers.
    const wind = Math.sin((u * 1.1 + v * 0.9) * 19 + 2.6 * n(x / 22, z / 22));
    shade(1 + inside * 0.09 * wind * n(x / 9, z / 9));
    // The two lower chambers bulge, and between them lies a furrow. The right one is in front and darker.
    cover(rgb("#76161e"), inside * 0.45 * smoothstep(0.25, 0.05, u));
    shade(1 + inside * 0.22 * Math.exp(-(((u + 0.36) / 0.3) ** 2) - ((v - 0.12) / 0.4) ** 2));
    shade(1 + inside * 0.26 * Math.exp(-(((u - 0.56) / 0.24) ** 2) - ((v - 0.2) / 0.45) ** 2));
    // Above them the two forechambers: thinner walls, more blue in them, and creased.
    const above = smoothstep(0.03, -0.05, v - (-0.38 + 0.14 * u * u));
    const crease = Math.abs(n(x / 5, z / 5));
    cover(rgb("#5a1c3a"), inside * above * 0.85);
    shade(1 - inside * above * 0.3 * smoothstep(0.22, 0.02, crease));
    for (const [au, av, ar] of [[-0.56, -0.5, 0.27], [0.62, -0.52, 0.23]]) {
      const q = Math.hypot(u - au, (v - av) * 1.3) / ar + 0.22 * n(x / 4.5, z / 4.5);
      const ear = smoothstep(1.08, 0.9, q) * inside;
      cover(rgb("#86303e"), ear * 0.9);
      shade(1 + ear * (0.22 - 0.4 * q * q * 0.6));
      shade(1 - 0.35 * inside * Math.exp(-(((q - 1.1) / 0.16) ** 2)));
    }
  }
  // Yellow fat fills the grooves, lumpy, and in it run the vessels.
  const lump = 0.55 + 0.75 * Math.max(0, n(x / 6.5, z / 6.5) + 0.35);
  for (const s of HEART_FAT) {
    if (x < s.box[0] - 6 || z < s.box[1] - 6 || x > s.box[2] + 6 || z > s.box[3] + 6) continue;
    const at = along(x, z, s.pts);
    const half = (lerp(s.from, s.to, at.s / s.length) / 2) * lump;
    shade(1 - 0.22 * Math.exp(-(((at.d - half - 1.5) / 2) ** 2)));
    cover(s.colour, smoothstep(half + 1.4, half - 1.2, at.d) * 0.96);
    cover(rgb("#f2d488"), smoothstep(0.3, 0.65, n(x / 3, z / 3)) * smoothstep(half, half - 2, at.d) * 0.65);
  }
  if (d > -6) {
    for (const s of HEART_VEINS) draw(s, x, z);
    for (const s of HEART_ARTERIES) draw(s, x, z);
  }
  for (const s of GREAT) draw(s, x, z);
}

// ---------- The other organs ----------

/** Vessels and ducts that lie in the tissue between the organs: to the kidneys, and from them down to the bladder. */
const DUCTS = [-1, 1].flatMap((s) => [
  stroke([[22 * s, -34], [90 * s, -24], [140 * s, -12], [180 * s, -18]], 9, 7, "#453c7c"),
  stroke([[24 * s, -50], [96 * s, -44], [146 * s, -30], [180 * s, -28]], 8, 6, "#b8302a"),
  stroke([[180 * s, -16], [158 * s, 30], [120 * s, 100], [72 * s, 152], [26 * s, 182]], 8, 6, "#d8bc94"),
]);
/** The arcades of vessels to the liver, the spleen and the gut. */
const SUPPLY = [
  stroke([[18, -150], [-20, -140], [-70, -128], [-110, -130], [-148, -148]], 9, 3, "#582e54"),
  stroke([[26, -132], [70, -130], [130, -110], [180, -130], [214, -156]], 8, 4, "#b0322c"),
  stroke([[-110, -130], [-140, -112], [-178, -110]], 5, 1.5, "#4c3a78"),
  stroke([[-90, -133], [-106, -160], [-146, -178]], 5, 1.5, "#4c3a78"),
];
const JOINTS: readonly P2[] = [-1, 1].flatMap((s): P2[] => [[388 * s, -176], [140 * s, 486], [496 * s, 62], [160 * s, 780]]);

const spots = makeSpots(63);
const fine = makeSpots(64);

/** Paints one point. `k`: what the ground is there, `p`: the pattern of the place, `e`: units from the skin. */
function paintAt(x: number, z: number, k: Kind, p: number, e: number, fresh: number, n: (x: number, z: number) => number): void {
  const colours = PALETTE[KINDS.indexOf(k)];
  // Where the folds in the ground are fine and many, their colour differs little, or the organ turns into stripes.
  const much = k === "heart" || k === "liver" ? 0.18 : k === "acid" || k === "urine" ? 0.1 : 0.5;
  const t = clamp(p * much + 0.5 + 0.18 * n(x / 9, z / 9), 0, 1);
  const [a, b, s] = t < 0.5 ? [colours[0], colours[1], t * 2] : [colours[1], colours[2], t * 2 - 1];
  for (let q = 0; q < 3; q++) c[q] = lerp(a[q], b[q], s);
  // Large, soft differences, as in everything that has grown.
  shade(1 + 0.13 * layers(n, x / 60, z / 60, 3));

  if (k === "blood") {
    const old = [0.26, 0.03, 0.14];
    const red = [0.62, 0.045, 0.045];
    const mid = 1 - 0.35 * p * p;
    for (let q = 0; q < 3; q++) c[q] = lerp(old[q], red[q], fresh) * mid;
    return;
  }
  if (k === "eye") {
    if (p < 4.6) cover(rgb("#08060c"), 1);
    else if (p < 11.8) {
      const fibre = Math.sin(Math.atan2(z + 664, Math.abs(x) - 54) * 31 + 2 * n(x / 3, z / 3));
      cover(rgb("#3a6470"), 1);
      shade(1 + 0.3 * fibre + 0.4 * smoothstep(8, 5, p));
      shade(1 - 0.5 * smoothstep(10, 11.8, p));
    } else cover(rgb("#c67a72"), smoothstep(17, 23, p) * 0.5 + smoothstep(0.42, 0.5, n(x / 2.4, z / 2.4)) * 0.6);
    return;
  }
  const soft = k === "tissue" || k === "fat" || k === "muscle";
  if (soft) {
    // The midriff: a dome of muscle between chest and belly, with a pale sheet of sinew in its middle.
    const off = Math.abs(z - (-240 + 0.0011 * x * x + 3 * n(x / 30, 0)));
    const midriff = smoothstep(15, 9, off) * smoothstep(216, 190, Math.abs(x));
    if (midriff > 0) {
      const ray = Math.sin(Math.atan2(z + 150, x) * 130 + 2 * n(x / 9, z / 9));
      cover(rgb("#86282c"), midriff);
      shade(1 + midriff * 0.2 * ray);
      cover(rgb("#b47c74"), midriff * smoothstep(96, 40, Math.abs(x)) * (0.45 + 0.15 * ray));
    }
    shade(1 - 0.28 * smoothstep(15, 12, off) * smoothstep(9, 12, off) * smoothstep(216, 190, Math.abs(x)));
  }
  if (k === "muscle") {
    // Sheaths between the bundles, and sinews where a muscle ends at a joint.
    const [ux, uz] = grain(x, z);
    const across = x * uz - z * ux + 9 * n(x / 70, z / 70);
    cover(rgb("#c89890"), smoothstep(0.2, 0.02, Math.abs(Math.sin((across / 40) * Math.PI + 0.5 * n((x * ux + z * uz) / 90, across / 60)))) * 0.5);
    shade(1 + 0.16 * Math.sin((across / 4.7) * Math.PI + 3 * n(x / 40, z / 40)) * n(x / 25, z / 25));
    let near = 1e9;
    for (const [jx, jz] of JOINTS) near = Math.min(near, Math.hypot(x - jx, z - jz));
    const sinew = smoothstep(92, 34, near + 22 * n(across / 9, 3));
    cover(rgb("#d2bfb4"), sinew * (0.62 + 0.3 * Math.sin(across * 1.3 + 2 * n(x / 9, z / 9))));
  }
  if (k === "fat") {
    const lumps = spots(x / 8, z / 8);
    shade(0.82 + 0.34 * Math.sqrt(Math.max(0, 1 - (lumps.a / 0.8) ** 2)));
  }
  if (k === "skin") {
    // Seen from above the crest of the wall is the outline of the body: warm skin, with a pale line along its top.
    cover(rgb("#bc8268"), smoothstep(3, 14, e) * 0.6);
    cover(rgb("#d8a888"), Math.exp(-(((e + 8) / 4.5) ** 2)) * 0.85);
    cover(rgb("#62342c"), smoothstep(-13, -26, e) * 0.7);
    shade(1 - 0.22 * smoothstep(0.36, 0.14, fine(x / 6, z / 6).a) * smoothstep(-6, 4, e));
    shade(1 - 0.26 * Math.exp(-(((e - 16) / 2.6) ** 2)));
  }
  if (k === "lung") {
    // Small lobes with a seam between each, and the dark dust that every lung has gathered.
    const lobes = spots(x / 24 + 0.2 * n(x / 30, z / 30), z / 24);
    const seam = smoothstep(0.1, 0.02, lobes.b - lobes.a);
    shade(0.88 + 0.24 * ((lobes.id * 0.618) % 1));
    cover(rgb("#74505e"), seam * 0.62);
    const dust = fine(x / 5.5, z / 5.5);
    cover(rgb("#463642"), smoothstep(0.34, 0.2, dust.a) * smoothstep(0.1, 0.45, n(x / 45, z / 45) + 0.2 * ((dust.id * 0.618) % 1)) * 0.75);
    // Deep clefts between the lobes: two in the right lung, one in the left.
    const l = LUNG[x < 0 ? 0 : 1];
    const first = Math.abs(z - l.z + 26 - 0.35 * Math.abs(x) + 40);
    const second = x < 0 ? Math.abs(z - l.z - 34 + 0.12 * Math.abs(x)) : 99;
    const cleft = Math.min(first, second) + 1.5 * n(x / 8, z / 8);
    cover(rgb("#4a1c2c"), smoothstep(6, 2, cleft) * 0.92);
    cover(rgb("#ecc4bc"), Math.exp(-(((cleft - 8.5) / 3) ** 2)) * 0.45);
  }
  if (k === "liver") {
    const hex = lobule(x, z);
    cover(rgb("#8c4636"), smoothstep(3.2, 1, hex.edge) * 0.22);
    cover(rgb("#2a0806"), smoothstep(5, 2.5, hex.mid) * 0.4);
    shade(1 + 0.05 * Math.sin(hex.angle * 16) * smoothstep(5, 13, hex.mid) + 0.08 * n(x / 6, z / 6));
    // The pale ligament that parts its great right lobe from the small left one, with the shade of the cleft.
    const off = x - (-106 - 0.16 * (z + 130) + 3 * n(z / 14, 2));
    cover(rgb("#d4ac94"), smoothstep(4, 1.5, Math.abs(off)) * 0.95);
    shade(1 - 0.35 * Math.exp(-(((off - 6) / 4) ** 2)));
    // A broad sheen on the dome of it.
    shade(1 + 0.3 * Math.exp(-(((x + 168) / 44) ** 2) - ((z + 156) / 30) ** 2));
  }
  if (k === "gall") shade(1 + 0.55 * Math.exp(-(((x + 96) / 7) ** 2) - ((z + 94) / 12) ** 2));
  if (k === "brain") {
    // Pale folds, dark furrows between them, and fine vessels that lie in the furrows.
    cover(rgb("#63304a"), smoothstep(0.05, -0.75, p) * 0.75);
    cover(rgb("#ead2c6"), smoothstep(0.35, 0.95, p) * 0.55);
    const web = Math.abs(layers(n, x / 24 + 3, z / 24, 3));
    cover(rgb(n(x / 40, z / 40) > 0 ? "#a41c22" : "#46306c"), smoothstep(0.045, 0.008, web) * (0.5 + 0.4 * smoothstep(0.2, -0.6, p)));
    cover(rgb("#3a1026"), smoothstep(6, 2, Math.abs(x + 3 * n(0, z / 24))) * 0.9);
  }
  if (k === "gut") {
    // Loops of pale gut; between them the fan it hangs by, with its fat and its arcades of vessels.
    const between = smoothstep(-0.2, -0.85, p);
    cover(rgb("#561420"), between * 0.85);
    cover(rgb("#d09a4c"), between * smoothstep(0.34, 0.16, fine(x / 5, z / 5).a) * 0.8);
    cover(rgb("#f6c2b2"), smoothstep(0.5, 1, p) * 0.6);
    // The rings in the wall of the gut, across each loop.
    shade(1 - 0.12 * smoothstep(0.5, 0.9, Math.sin((x + z) * 0.9 + 6 * n(x / 22, z / 22))) * (1 - between));
    cover(rgb("#9c2a2a"), smoothstep(0.05, 0.012, Math.abs(layers(n, x / 17, z / 17 + 7, 2))) * (0.3 + 0.5 * between));
    shade(1 + 0.09 * Math.sin((x * 0.6 - z * 0.8) * 1.4 + 5 * n(x / 16, z / 16)));
  }
  if (k === "colon") {
    const at = along(x, z, COLON);
    // Pouch after pouch, pinched in between, and a pale band of muscle along its back.
    shade(1 - 0.38 * smoothstep(-0.55, -0.98, p));
    shade(1 + 0.14 * smoothstep(0.2, 0.9, p));
    cover(rgb("#e0c4a8"), smoothstep(5, 2.4, at.d) * 0.8);
  }
  if (k === "stomach") {
    cover(rgb("#eaaa94"), smoothstep(0.35, 0.95, p) * 0.4);
    cover(rgb("#8c2024"), smoothstep(0.045, 0.01, Math.abs(layers(n, x / 24, z / 24 + 11, 3))) * 0.55);
  }
  if (k === "spleen") {
    const dots = fine(x / 8, z / 8);
    cover(rgb("#8a4c76"), smoothstep(0.42, 0.25, dots.a) * 0.6);
    shade(1 + 0.24 * Math.exp(-(((x - 210) / 14) ** 2) - ((z + 172) / 26) ** 2));
  }
  if (k === "kidney") {
    // Dark rind, fanned marrow of the kidney, and at its hollow side the pale basin that the ureter leaves.
    const ax = Math.abs(x);
    const d = -organs.kidneys(x, z);
    const fan = Math.atan2(z + 24, ax - 170);
    const pyramid = Math.pow(Math.abs(Math.sin(fan * 6.5)), 0.6);
    const medulla = smoothstep(9, 13, d) * smoothstep(13, 17, Math.hypot(ax - 184, z + 24));
    cover(rgb("#3e0c10"), medulla * pyramid * 0.7);
    shade(1 + medulla * 0.16 * Math.sin(fan * 70));
    cover(rgb("#c06c54"), smoothstep(11, 8, d) * smoothstep(3, 6, d) * 0.45);
    const basin = smoothstep(20, 13, Math.hypot(ax - 184, (z + 22) * 0.8) + 3 * n(x / 6, z / 6));
    cover(rgb("#d8b47c"), basin);
  }
  if (k === "bladder" || k === "urine") shade(1 + 0.14 * Math.sin(Math.atan2(z - 184, x) * 14 + 3 * n(x / 12, z / 12)));
  if (k === "bone") {
    shade(1 - 0.14 * smoothstep(0.34, 0.16, fine(x / 4, z / 4).a));
    cover(rgb("#f2ead4"), smoothstep(0.5, 0.9, n(x / 14, z / 14)) * 0.35);
  }
  if (k === "marrow") {
    cover(rgb("#d8b060"), smoothstep(0.3, 0.12, fine(x / 6, z / 6).a) * 0.7);
    cover(rgb("#2c0610"), smoothstep(0.3, 0.6, n(x / 7, z / 7)) * 0.5);
  }
  if (k === "tissue") {
    // Sheets of connective tissue, pale strands crossing darker ground.
    const strand = Math.abs(layers(n, x / 27 + 5, z / 27 + 2, 2));
    cover(rgb("#c09490"), smoothstep(0.09, 0.02, strand) * 0.4);
    cover(rgb("#3e1c34"), smoothstep(0.2, 0.5, n(x / 44 + 8, z / 44)) * 0.3);
    for (const d of DUCTS) draw(d, x, z);
    for (const d of SUPPLY) draw(d, x, z);
  }
  // The windpipe is ringed with gristle.
  if (k === "pipe") shade(1 + 0.16 * p);

  // Fine vessels in everything soft.
  if (soft || k === "colon" || k === "bladder" || k === "mouth" || k === "stomach") {
    const web = Math.abs(layers(n, x / 46 + 3, z / 46, 3));
    const hair = Math.abs(layers(n, x / 19 + 9, z / 19 + 4, 2));
    const vein = Math.max(smoothstep(0.035, 0.008, web), 0.6 * smoothstep(0.04, 0.01, hair)) * 0.55;
    cover(n(x / 90, z / 90) > 0 ? [0.56, 0.07, 0.07] : [0.27, 0.11, 0.34], vein);
  }
}

/** The face, as far as the land has one. */
function paintFace(x: number, z: number, k: Kind): void {
  if (z > -560 || z < -700 || Math.abs(x) > 100) return;
  const a = Math.abs(x);
  if (k !== "eye") {
    // Lids round the eyes.
    const lid = Math.hypot(a - 54, z + 664) - 23;
    cover(rgb("#b87864"), smoothstep(12, 6, lid) * smoothstep(-1, 2, lid) * 0.85);
    shade(1 - 0.45 * Math.exp(-(((lid - 2) / 2) ** 2)) - 0.25 * Math.exp(-(((lid - 13) / 3) ** 2)));
  }
  // The nose, with the shade on its right and its two openings.
  const ridge = Math.hypot(x, Math.max(0, Math.abs(z + 650) - 16));
  cover(rgb("#c08870"), smoothstep(14, 7, ridge));
  shade(1 + 0.22 * Math.exp(-(((x + 3) / 5) ** 2)) * smoothstep(16, 8, ridge) - 0.3 * Math.exp(-(((x - 11) / 5) ** 2)) * smoothstep(24, 14, Math.abs(z + 650)));
  shade(1 - 0.6 * smoothstep(5.5, 3.5, Math.hypot((a - 8) * 1.2, z + 630)));
  // The lips.
  const lip = organs.mouth(x, z);
  cover(rgb("#aa3c48"), smoothstep(11, 6, lip) * smoothstep(-4, -1, lip) * 0.9);
  shade(1 - 0.35 * Math.exp(-(((lip - 11) / 2.4) ** 2)));
}

/** Organs that get a dark crease round them, as in a drawing. */
const OUTLINED: readonly (readonly [OrganName, number, number, number, number])[] = [
  ["lungs", -250, -505, 250, -255], ["heart", -60, -415, 90, -245], ["liver", -235, -215, -35, -55], ["gall", -115, -115, -70, -60], ["stomach", 40, -250, 185, -75], ["spleen", 180, -220, 256, -100],
  ["kidneys", -250, -90, 250, 40], ["gut", -125, -40, 125, 155], ["colon", -185, -85, 185, 190], ["bladder", -50, 150, 50, 218], ["brain", -130, -905, 130, -670],
];
function crease(x: number, z: number): void {
  for (const [name, x0, z0, x1, z1] of OUTLINED) {
    if (x < x0 || z < z0 || x > x1 || z > z1) continue;
    const d = -organs[name](x, z);
    if (d < -12 || d > 22) continue;
    shade((1 - 0.52 * Math.exp(-((d / 3.4) ** 2)) - 0.16 * Math.exp(-(((d + 5) / 5) ** 2))) * (1 + 0.14 * Math.exp(-(((d - 9) / 5) ** 2))));
  }
}

/** `shades`: x, z, radius and height of whatever stands there, repeated. It keeps the light from the ground beside it. */
export async function paint(r: Relief, shades: readonly number[], out: string): Promise<void> {
  const n = makeNoise2(51);
  const { sky, sun } = light(r);
  for (let q = 0; q < shades.length; q += 4) {
    const [x, z, wide, high] = [shades[q], shades[q + 1], shades[q + 2], shades[q + 3]];
    const long = Math.min(high * 1.19, 38);
    const reach = Math.ceil((wide + Math.max(9, long) + 4) / FINE);
    const [ci, cj] = [Math.round((x - X0) / FINE), Math.round((z - Z0) / FINE)];
    for (let j = Math.max(0, cj - reach); j <= Math.min(H - 1, cj + reach); j++) for (let i = Math.max(0, ci - reach); i <= Math.min(W - 1, ci + reach); i++) {
      const o = j * W + i;
      const [dx, dz] = [X0 + i * FINE - x, Z0 + j * FINE - z];
      // Dark where it touches the ground.
      sky[o] *= 0.26 + 0.74 * smoothstep(wide * 0.45, wide + Math.min(9, high * 0.75), Math.hypot(dx, dz));
      // Its shadow falls to the south-east, away from the lamp.
      const s = clamp((dx * 0.72 + dz * 0.69) / long, 0, 1);
      const off = Math.hypot(dx - 0.72 * long * s, dz - 0.69 * long * s) - wide * (1 - 0.35 * s);
      sun[o] = Math.min(sun[o], lerp(smoothstep(-2, 3 + 5 * s, off), 1, s * 0.3));
    }
  }
  const lightAt = Float32Array.from(sky, (v, o) => (0.66 * v + 0.34) * (0.5 + 0.5 * sun[o]));
  const wet = fromWater(r);

  const [CW, CH] = [W * 2, H * 2];
  const colour = new Uint8Array(CW * CH * 3);
  /** The map: the same picture, lit, at the size of the land's own points. */
  const lit = new Float32Array(W * H * 3);
  for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
    const [u, v] = [i / 2, j / 2];
    const [x, z] = [X0 + u * FINE, Z0 + v * FINE];
    // Borders between tissues wander a little, as grown things do.
    const ku = clamp(Math.round(u + 0.9 * n(x / 7, z / 7)), 0, W - 1);
    const kv = clamp(Math.round(v + 0.9 * n(x / 7 + 40, z / 7)), 0, H - 1);
    const at = kv * W + ku;
    const near = Math.min(H - 1, Math.round(v)) * W + Math.min(W - 1, Math.round(u));
    const k = KINDS[r.kind[at]];
    const e = r.edge.at(u, v);
    if (e < -34) c[0] = c[1] = c[2] = 0.08;
    else {
      paintAt(x, z, k, k === "eye" || k === "blood" ? r.pattern.v[at] : r.pattern.at(u, v), e, r.fresh.v[near], n);
      if (k !== "blood") {
        if (x > -110 && x < 130 && z > -440 && z < -240) paintHeart(x, z, n);
        crease(x, z);
        paintFace(x, z, k);
      }
    }
    for (let q = 0; q < 3; q++) colour[(j * CW + i) * 3 + q] = clamp(c[q] * 255, 0, 255);
    const o = (j >> 1) * W + (i >> 1);
    const sunlit = (0.3 + 0.7 * sky[o]) * (0.55 + 0.6 * sun[o]);
    for (let q = 0; q < 3; q++) lit[o * 3 + q] += c[q] * sunlit * 0.27;
  }
  /** What the ground is made of, and which way its fibres run: half a turn is 255. */
  const kinds = new Uint8Array(W * H * 3);
  const map = new Uint8Array(W * H * 3);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const o = j * W + i;
    const [x, z] = [X0 + i * FINE, Z0 + j * FINE];
    const k = r.kind[o];
    kinds[o * 3] = k;
    const run = KINDS[k] === "muscle" ? grain(x, z) : KINDS[k] === "heart" ? [0.87, -0.49] : null;
    // The tile's fibres run along its first axis, x on the land when it is not turned.
    if (run) kinds[o * 3 + 1] = Math.round((((Math.atan2(run[1], run[0]) / Math.PI) % 1 + 1) % 1) * 255);
    const inside = smoothstep(-14, -6, r.edge.v[o]);
    for (let q = 0; q < 3; q++) map[o * 3 + q] = clamp(lerp([0.05, 0.028, 0.06][q], lit[o * 3 + q] * 1.06, inside) * 255, 0, 255);
  }
  writeFileSync(`${out}ground.png`, png(CW, CH, 3, colour));
  // Red: the light. Green: how far from the skin, 128 at it and two units a step. Blue: how wet the ground is, from water near by.
  writeFileSync(`${out}light.png`, png(W, H, 3, Uint8Array.from({ length: W * H * 3 }, (_, q) => {
    const i = Math.floor(q / 3);
    return q % 3 === 0 ? clamp(lightAt[i] * 255, 0, 255) : q % 3 === 1 ? clamp(128 + r.edge.v[i] * 2, 0, 255) : clamp(smoothstep(13, 2, wet[i] + 2.5 * n(i % W / 4, Math.floor(i / W) / 4)) * 255, 0, 255);
  })));
  writeFileSync(`${out}kinds.png`, png(W, H, 3, kinds));
  writeFileSync(`${out}map.png`, png(W, H, 3, map));
  for (const [name, q] of [["ground", 86], ["light", 90], ["map", 86]] as const) {
    const done = spawnSync("cwebp", ["-quiet", "-q", String(q), "-m", "5", "-sharp_yuv", `${out}${name}.png`, "-o", `${out}${name}.webp`]);
    if (done.status !== 0) throw new Error(`cwebp failed on ${name}: ${done.stderr}`);
    // Ten times as large, and nobody loads it.
    rmSync(`${out}${name}.png`);
  }
}
