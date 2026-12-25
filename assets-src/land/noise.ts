import { makeRng } from "../../shared/math.ts";

/** Smooth noise between -1 and 1, the same on every machine. */
export function makeNoise2(seed: number): (x: number, z: number) => number {
  const rng = makeRng(seed);
  const grid = Float32Array.from({ length: 65536 }, () => rng() * 2 - 1);
  const at = (i: number, j: number) => grid[((i & 255) << 8) | (j & 255)];
  return (x, z) => {
    const [i, j] = [Math.floor(x), Math.floor(z)];
    const [u, v] = [x - i, z - j];
    const [a, b] = [u * u * u * (u * (u * 6 - 15) + 10), v * v * v * (v * (v * 6 - 15) + 10)];
    const top = at(i, j) + (at(i + 1, j) - at(i, j)) * a;
    const low = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * a;
    return top + (low - top) * b;
  };
}
export const layers = (n: (x: number, z: number) => number, x: number, z: number, octaves: number): number => {
  let sum = 0;
  let size = 1;
  let all = 0;
  for (let k = 0; k < octaves; k++) {
    sum += n(x / size + k * 17.3, z / size - k * 9.1) * size;
    all += size;
    size *= 0.5;
  }
  return sum / all;
};
/** Distances to the nearest and the second nearest of points strewn over the plane, one in each square, and which one it is. */
export function makeSpots(seed: number): (x: number, z: number) => { a: number; b: number; id: number; x: number; z: number } {
  const rng = makeRng(seed);
  const px = Float32Array.from({ length: 65536 }, () => 0.1 + rng() * 0.8);
  const pz = Float32Array.from({ length: 65536 }, () => 0.1 + rng() * 0.8);
  return (x, z) => {
    const [i, j] = [Math.floor(x), Math.floor(z)];
    let a = 9;
    let b = 9;
    let id = 0;
    let [cx, cz] = [0, 0];
    for (let m = -1; m <= 1; m++) for (let n = -1; n <= 1; n++) {
      const k = (((i + m) & 255) << 8) | ((j + n) & 255);
      const [qx, qz] = [i + m + px[k], j + n + pz[k]];
      const d = Math.hypot(qx - x, qz - z);
      if (d < a) {
        b = a;
        a = d;
        id = k;
        [cx, cz] = [qx, qz];
      } else if (d < b) b = d;
    }
    return { a, b, id, x: cx, z: cz };
  };
}

/** A picture of numbers. */
export class Field {
  readonly v: Float32Array;
  constructor(readonly w: number, readonly h: number, from?: Float32Array) {
    this.v = from ?? new Float32Array(w * h);
  }
  copy(): Field {
    return new Field(this.w, this.h, this.v.slice());
  }
  /** Three box blurs, as good as a bell curve of this width. */
  blur(sigma: number): Field {
    const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
    let a = this.v;
    const { w, h } = this;
    for (let pass = 0; pass < 3; pass++) {
      const b = new Float32Array(a.length);
      for (let y = 0; y < h; y++) {
        let sum = 0;
        const o = y * w;
        for (let x = -r; x <= r; x++) sum += a[o + Math.min(w - 1, Math.max(0, x))];
        for (let x = 0; x < w; x++) {
          b[o + x] = sum / (2 * r + 1);
          sum += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
        }
      }
      const c = new Float32Array(a.length);
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let y = -r; y <= r; y++) sum += b[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (let y = 0; y < h; y++) {
          c[y * w + x] = sum / (2 * r + 1);
          sum += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
        }
      }
      a = c;
    }
    return new Field(w, h, a);
  }
  /** Between the points. */
  at(x: number, y: number): number {
    const i = Math.min(this.w - 2, Math.max(0, Math.floor(x)));
    const j = Math.min(this.h - 2, Math.max(0, Math.floor(y)));
    const [u, t] = [x - i, y - j];
    const o = j * this.w + i;
    const { v } = this;
    return (v[o] * (1 - u) + v[o + 1] * u) * (1 - t) + (v[o + this.w] * (1 - u) + v[o + this.w + 1] * u) * t;
  }
}

/**
 * Folds, as in a brain or a gut: what grows helps its neighbours and holds back what is further away. The same rule makes the stripes of a zebra.
 * About -1 in the furrows to 1 on the folds. `wide`: from one fold to the next, in points of the field.
 */
export function folds(w: number, h: number, wide: number, seed: number, rounds = 26): Field {
  const rng = makeRng(seed);
  let f = new Field(w, h, Float32Array.from({ length: w * h }, () => rng() * 2 - 1));
  f = f.blur(wide * 0.12);
  for (let n = 0; n < rounds; n++) {
    const near = f.blur(wide * 0.155);
    const far = f.blur(wide * 0.3);
    let most = 1e-6;
    for (let i = 0; i < near.v.length; i++) most = Math.max(most, Math.abs((near.v[i] -= far.v[i])));
    for (let i = 0; i < near.v.length; i++) near.v[i] = Math.tanh((near.v[i] / most) * 3.2);
    f = near;
  }
  return f;
}
