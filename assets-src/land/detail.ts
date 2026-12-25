import { rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { clamp, makeRng, smoothstep } from "../../shared/math.ts";
import { png } from "./png.ts";

/**
 * What the ground looks like up close: one tile for each kind of tissue, the way a scanning electron microscope shows it. Red and green are its slope,
 * blue its height. All tiles go on seamlessly on every side.
 */
export const N = 512;
type Height = (u: number, v: number) => number;

/** Smooth noise that repeats after `c` steps. */
function value(seed: number, c: number, cz = c): Height {
  const rng = makeRng(seed);
  const g = Float32Array.from({ length: c * cz }, () => rng());
  const at = (i: number, j: number) => g[(((j % cz) + cz) % cz) * c + (((i % c) + c) % c)];
  return (u, v) => {
    const [x, y] = [u * c, v * cz];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const f = (t: number) => t * t * (3 - 2 * t);
    const [a, b] = [f(x - i), f(y - j)];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
}
const soft = (seed: number, c: number, octaves: number): Height => {
  const list = Array.from({ length: octaves }, (_, k) => value(seed + k * 7, c << k));
  return (u, v) => list.reduce((s, f, k) => s + f(u, v) * 0.5 ** k, 0) / (2 - 0.5 ** (octaves - 1));
};
/** Distances to the nearest and second nearest point, in steps of the grid, and a number that belongs to the nearest. */
function spots(seed: number, c: number, cz = c, wild = 0.8): (u: number, v: number) => [number, number, number] {
  const rng = makeRng(seed);
  const p = Array.from({ length: c * cz }, () => [0.5 + (rng() - 0.5) * wild, 0.5 + (rng() - 0.5) * wild, rng()]);
  return (u, v) => {
    const [x, y] = [u * c, v * cz];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    let [a, b, id] = [9, 9, 0];
    for (let m = -1; m <= 1; m++) for (let n = -1; n <= 1; n++) {
      const q = p[((((j + n) % cz) + cz) % cz) * c + ((((i + m) % c) + c) % c)];
      const d = Math.hypot(i + m + q[0] - x, j + n + q[1] - y);
      if (d < a) [b, a, id] = [a, d, q[2]];
      else if (d < b) b = d;
    }
    return [a, b, id];
  };
}
/** Fibres that run along u and wander. */
function fibres(seed: number, count: number, wander: number): Height {
  const [bend, bend2, own] = [soft(seed, 3, 2), soft(seed + 50, 5, 2), value(seed + 9, 4, count)];
  return (u, v) => {
    const y = v + (bend(u, v) - 0.5) * wander + (bend2(u, v) - 0.5) * wander * 0.4;
    const t = (((y * count) % 1) + 1) % 1;
    return Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2)) * (0.55 + 0.45 * own(u, (((y % 1) + 1) % 1)));
  };
}
/**
 * Bundles of fibres that lie over and under each other, as in loose connective tissue: round ropes with gaps between them, each made of finer strands,
 * dipping out of sight and coming up again. `turn`: 0 along u, 1 along v, 2 and 3 along the two diagonals.
 */
function ropes(seed: number, count: number, wander: number, turn: 0 | 1 | 2 | 3): Height {
  const [bend, bend2, lift, own] = [soft(seed, 2, 2), soft(seed + 50, 5, 2), soft(seed + 80, 3, 2), value(seed + 9, 1, count)];
  const wrap = (t: number) => ((t % 1) + 1) % 1;
  return (u, v) => {
    const [a, b] = turn === 0 ? [u, v] : turn === 1 ? [v, u] : turn === 2 ? [wrap(u + v), wrap(v - u)] : [wrap(u - v), wrap(u + v)];
    const y = b + (bend(a, b) - 0.5) * wander + (bend2(a, b) - 0.5) * wander * 0.25;
    const k = Math.floor(wrap(y) * count);
    const wide = 0.62 + 0.36 * own(0, (k + 0.5) / count);
    const t = (2 * (wrap(y * count) - 0.5)) / wide;
    if (Math.abs(t) >= 1) return 0;
    const fine = 0.93 + 0.07 * Math.cos(t * 9 + 5 * bend2(b, a));
    return Math.sqrt(1 - t * t) * fine * (0.45 + 0.55 * smoothstep(0.28, 0.66, lift(wrap(a + k * 0.37), wrap(b))));
  };
}
const turned = (f: Height, how: "v" | "x"): Height => (how === "v" ? (u, v) => f(v, u) : (u, v) => f((((u + v) % 1) + 1) % 1, (((v - u) % 1) + 1) % 1));

/** Folds that repeat: the same rule as for the large ones. */
function folded(seed: number, wide: number, rounds: number): Height {
  const rng = makeRng(seed);
  const S = 256;
  let f = Float32Array.from({ length: S * S }, () => rng() * 2 - 1);
  const blur = (a: Float32Array, sigma: number) => {
    const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
    for (let pass = 0; pass < 3; pass++) for (const [sx, sy] of [[1, 0], [0, 1]]) {
      const b = new Float32Array(S * S);
      for (let k = 0; k < S; k++) {
        const at = (t: number) => (sx ? k * S + ((t + S) % S) : ((t + S) % S) * S + k);
        let sum = 0;
        for (let t = -r; t <= r; t++) sum += a[at(t)];
        for (let t = 0; t < S; t++) {
          b[at(t)] = sum / (2 * r + 1);
          sum += a[at(t + r + 1)] - a[at(t - r)];
        }
      }
      a = b;
      void sy;
    }
    return a;
  };
  for (let n = 0; n < rounds; n++) {
    const near = blur(f, wide * 0.155);
    const far = blur(f, wide * 0.3);
    let most = 1e-6;
    for (let i = 0; i < near.length; i++) most = Math.max(most, Math.abs((near[i] -= far[i])));
    f = near.map((v) => Math.tanh((v / most) * 3.2));
  }
  return (u, v) => {
    const [x, y] = [((u % 1) + 1) % 1 * S, ((v % 1) + 1) % 1 * S];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const at = (a: number, b: number) => f[((j + b) % S) * S + ((i + a) % S)];
    return ((at(0, 0) * (1 - x + i) + at(1, 0) * (x - i)) * (1 - y + j) + (at(0, 1) * (1 - x + i) + at(1, 1) * (x - i)) * (y - j)) * 0.5 + 0.5;
  };
}

const dome = (d: number, r: number) => Math.sqrt(Math.max(0, 1 - (d / r) ** 2));

/** In this order in the file. */
export const TILES: Record<string, { /** How steep it is drawn. */ bump: number; h: Height }> = {
  // Loose connective tissue: thick ropes of collagen across each other, and round things caught between them.
  tissue: (() => {
    const list = [ropes(3, 9, 0.34, 0), ropes(8, 7, 0.4, 1), ropes(13, 6, 0.3, 2), ropes(17, 11, 0.36, 3)];
    const [grain, ground] = [spots(31, 26), soft(5, 9, 3)];
    return { bump: 2.6, h: (u: number, v: number) => {
      const top = Math.max(list[0](u, v), list[1](u, v) * 0.9, list[2](u, v) * 0.8, list[3](u, v) * 0.66);
      const [d, , id] = grain(u, v);
      return Math.max(top, id > 0.62 ? 0.16 + 0.34 * dome(d, 0.46) : 0.2 * ground(u, v)) * 0.92 + 0.08 * ground(v, u);
    } };
  })(),
  fat: (() => {
    const [a, b, n, f, g] = [spots(4, 6), spots(9, 15), soft(2, 12, 3), ropes(14, 13, 0.5, 2), ropes(16, 17, 0.5, 3)];
    return { bump: 4, h: (u: number, v: number) => Math.max(0.93 * dome(a(u, v)[0], 0.74), 0.5 * dome(b(u, v)[0], 0.66)) * 0.88 + 0.07 * Math.max(f(u, v), g(u, v)) + 0.05 * n(u, v) };
  })(),
  // Along u. Real muscle is striped across.
  muscle: (() => {
    const [f, g, n] = [fibres(21, 8, 0.09), fibres(22, 32, 0.09), soft(23, 6, 3)];
    return { bump: 3.4, h: (u: number, v: number) => 0.6 * f(u, v) + 0.19 * g(u, v) + 0.13 * (0.5 + 0.5 * Math.sin((u * 26 + 0.9 * n(u, v)) * Math.PI * 2)) * f(u, v) + 0.08 * n(u, v) };
  })(),
  // Spongy bone: plates with shallow hollows, and the small caves in which the cells that made it sit.
  bone: (() => {
    const [a, n, m, fine] = [spots(6, 5), soft(12, 5, 4), spots(17, 11, 22), soft(18, 32, 2)];
    return { bump: 1.8, h: (u: number, v: number) => {
      const [d, e] = a(u, v);
      const cave = smoothstep(0.12, 0.26, m(u, v)[0]);
      return 0.34 * n(u, v) + 0.2 * smoothstep(0, 0.5, e - d) + 0.34 * cave + 0.12 * fine(u, v);
    } };
  })(),
  marrow: (() => {
    const [a, b, n] = [spots(41, 5), spots(42, 17), soft(43, 8, 3)];
    return { bump: 5, h: (u: number, v: number) => {
      const [d, e] = a(u, v);
      const bar = smoothstep(0.34, 0.06, e - d);
      return Math.max(bar, 0.6 * dome(b(u, v)[0], 0.62)) * 0.9 + 0.1 * n(u, v);
    } };
  })(),
  // Nerve tissue: a felt of thin processes with the small bodies of its helpers in it.
  brain: (() => {
    const [a, f, g, n] = [spots(51, 13), ropes(52, 15, 0.6, 0), ropes(53, 13, 0.6, 1), soft(54, 6, 4)];
    return { bump: 2.2, h: (u: number, v: number) => Math.max(0.55 * f(u, v), 0.5 * g(u, v), 0.95 * dome(a(u, v)[0], 0.42)) * 0.8 + 0.2 * n(u, v) };
  })(),
  lung: (() => {
    const [a, b, n] = [spots(61, 9), spots(62, 34), soft(63, 8, 3)];
    return { bump: 4.4, h: (u: number, v: number) => {
      const [d, e, id] = a(u, v);
      const wall = smoothstep(0.26, 0.02, e - d);
      const [p, q] = b(u, v);
      return Math.max(wall, 0.3 + 0.24 * id * smoothstep(0, 0.4, p) + 0.18 * smoothstep(0.24, 0.02, q - p)) * 0.92 + 0.08 * n(u, v);
    } };
  })(),
  // Heart muscle: thick fibres that branch into each other, cut across now and then where one cell is joined to the next.
  heart: (() => {
    const [f, g, n, w, cut] = [fibres(71, 7, 0.26), fibres(72, 26, 0.26), soft(73, 5, 3), soft(74, 3, 2), spots(75, 6, 14, 0.9)];
    return { bump: 3.6, h: (u: number, v: number) => {
      const [d, e] = cut(u, v);
      return (0.72 * f(u, v) * (0.6 + 0.5 * w(u, v)) + 0.14 * g(u, v)) * (0.72 + 0.28 * smoothstep(0, 0.09, e - d)) + 0.14 * n(u, v);
    } };
  })(),
  liver: (() => {
    const [a, n, b] = [spots(81, 11, 11, 0.6), soft(82, 16, 3), spots(83, 40)];
    return { bump: 3.6, h: (u: number, v: number) => {
      const [d, e] = a(u, v);
      return smoothstep(0, 0.3, e - d) * (0.62 + 0.2 * dome(d, 0.8)) + 0.12 * n(u, v) + 0.12 * smoothstep(0.2, 0.42, b(u, v)[0]);
    } };
  })(),
  stomach: (() => {
    const [a, b, n] = [spots(91, 11, 11, 0.55), spots(92, 48), soft(93, 7, 3)];
    return { bump: 4.6, h: (u: number, v: number) => {
      const [d] = a(u, v);
      const pit = smoothstep(0.1, 0.3, d);
      const lip = Math.exp(-(((d - 0.36) / 0.1) ** 2));
      return pit * 0.55 + lip * 0.22 + 0.13 * dome(b(u, v)[0], 0.6) + 0.1 * n(u, v);
    } };
  })(),
  gut: (() => {
    const [a, b, n] = [spots(101, 30, 30, 0.6), spots(102, 9), soft(103, 5, 3)];
    return { bump: 3.6, h: (u: number, v: number) => 0.55 * dome(a(u, v)[0], 0.62) + 0.3 * smoothstep(0, 0.25, b(u, v)[1] - b(u, v)[0]) + 0.15 * n(u, v) };
  })(),
  kidney: (() => {
    const [f, g, n] = [folded(111, 26, 30), folded(112, 9, 16), soft(113, 10, 3)];
    return { bump: 5, h: (u: number, v: number) => 0.76 * Math.sqrt(f(u, v)) + 0.14 * g(u, v) * f(u, v) + 0.1 * n(u, v) };
  })(),
  spleen: (() => {
    const [a, b, n] = [spots(121, 15), spots(122, 30), soft(123, 4, 3)];
    return { bump: 4.6, h: (u: number, v: number) => Math.max(0.85 * dome(a(u, v)[0], 0.6), 0.52 * dome(b(u, v)[0], 0.62)) + 0.12 * n(u, v) };
  })(),
  // Flat dead cells, one over the edge of the other.
  skin: (() => {
    const [a, b, n] = [spots(131, 6), spots(132, 10), soft(133, 9, 4)];
    return { bump: 3.2, h: (u: number, v: number) => {
      const [d, e, id] = a(u, v);
      const [p, q, id2] = b(u, v);
      return Math.max(0.35 + 0.42 * id - 0.16 * d, 0.2 + 0.5 * id2 - 0.18 * p) * smoothstep(0, 0.045, Math.min(e - d, q - p + 0.02)) * 0.86 + 0.14 * n(u, v);
    } };
  })(),
  smooth: (() => {
    const [n, a] = [soft(141, 5, 4), spots(142, 13)];
    return { bump: 1, h: (u: number, v: number) => 0.75 * n(u, v) + 0.25 * smoothstep(0.12, 0.3, a(u, v)[0]) };
  })(),
  tongue: (() => {
    const [a, n] = [spots(151, 13, 13, 0.6), soft(152, 9, 3)];
    return { bump: 4, h: (u: number, v: number) => 0.8 * dome(a(u, v)[0], 0.56) ** 0.7 + 0.2 * n(u, v) };
  })(),
};
export const TILE_NAMES = Object.keys(TILES);

if (import.meta.main) {
  const out = new URL("../../public/land/", import.meta.url).pathname;
  const px = new Uint8Array(N * N * TILE_NAMES.length * 3);
  TILE_NAMES.forEach((name, k) => {
    const { bump, h } = TILES[name];
    const f = new Float32Array(N * N);
    let [lo, hi] = [9, -9];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const v = (f[y * N + x] = h((x + 0.5) / N, (y + 0.5) / N));
      [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
    }
    for (let i = 0; i < f.length; i++) f[i] = (f[i] - lo) / (hi - lo);
    const at = (x: number, y: number) => f[((y + N) % N) * N + ((x + N) % N)];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const o = ((k * N + y) * N + x) * 3;
      px[o] = clamp(128 + (at(x + 1, y) - at(x - 1, y)) * 127 * bump * 2.4, 0, 255);
      px[o + 1] = clamp(128 + (at(x, y + 1) - at(x, y - 1)) * 127 * bump * 2.4, 0, 255);
      px[o + 2] = at(x, y) * 255;
    }
  });
  writeFileSync(`${out}detail.png`, png(N, N * TILE_NAMES.length, 3, px));
  const done = spawnSync("cwebp", ["-quiet", "-q", "90", "-m", "6", "-sharp_yuv", `${out}detail.png`, "-o", `${out}detail.webp`]);
  if (done.status !== 0) throw new Error(String(done.stderr));
  rmSync(`${out}detail.png`);
  console.log(`${TILE_NAMES.length} tiles: ${TILE_NAMES.join(", ")}`);
}
