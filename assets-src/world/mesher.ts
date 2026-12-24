import type { P, PR } from "./vec.ts";
import { cross, norm, sub, xyz } from "./vec.ts";

export interface Surface {
  name: string;
  pos: number[];
  /** One extra number per vertex, 0..1: whatever the shader wants to know. */
  extra: number[];
  idx: number[];
}

/**
 * Surface nets: one smooth skin where `f` is zero, facing the side where it is positive.
 * `blocks` lists the 4-cell blocks worth looking at.
 */
export function skinOf(name: string, f: (x: number, y: number, z: number) => number, blocks: Iterable<P>, h: number, extra: (x: number, y: number, z: number) => number): Surface {
  const B = 4;
  const key = (i: number, j: number, k: number) => ((i + 8192) * 16384 + (j + 8192)) * 16384 + (k + 8192);
  const values = new Map<number, number>();
  const at = (i: number, j: number, k: number): number => {
    const id = key(i, j, k);
    let v = values.get(id);
    if (v === undefined) {
      v = f(i * h, j * h, k * h);
      values.set(id, v);
    }
    return v;
  };
  const vertex = new Map<number, number>();
  const out: Surface = { name, pos: [], extra: [], idx: [] };
  const corner = new Float64Array(8);
  const vertexAt = (i: number, j: number, k: number): number => {
    const id = key(i, j, k);
    const old = vertex.get(id);
    if (old !== undefined) return old;
    for (let n = 0; n < 8; n++) corner[n] = at(i + (n & 1), j + ((n >> 1) & 1), k + ((n >> 2) & 1));
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let n = 0;
    for (let a = 0; a < 8; a++) {
      for (const bit of [1, 2, 4]) {
        if (a & bit) continue;
        const b = a | bit;
        if (corner[a] < 0 === corner[b] < 0) continue;
        const t = corner[a] / (corner[a] - corner[b]);
        sx += (a & 1) + (bit === 1 ? t : 0);
        sy += ((a >> 1) & 1) + (bit === 2 ? t : 0);
        sz += ((a >> 2) & 1) + (bit === 4 ? t : 0);
        n++;
      }
    }
    const x = (i + sx / n) * h;
    const y = (j + sy / n) * h;
    const z = (k + sz / n) * h;
    out.pos.push(x, y, z);
    out.extra.push(extra(x, y, z));
    vertex.set(id, out.extra.length - 1);
    return out.extra.length - 1;
  };
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (flip) out.idx.push(a, c, b, a, d, c);
    else out.idx.push(a, b, c, a, c, d);
  };
  for (const [bi, bj, bk] of blocks) {
    for (let i = bi * B; i < bi * B + B; i++) {
      for (let j = bj * B; j < bj * B + B; j++) {
        for (let k = bk * B; k < bk * B + B; k++) {
          const v = at(i, j, k) < 0;
          if (v !== at(i + 1, j, k) < 0) quad(vertexAt(i, j - 1, k - 1), vertexAt(i, j, k - 1), vertexAt(i, j, k), vertexAt(i, j - 1, k), !v);
          if (v !== at(i, j + 1, k) < 0) quad(vertexAt(i - 1, j, k - 1), vertexAt(i - 1, j, k), vertexAt(i, j, k), vertexAt(i, j, k - 1), !v);
          if (v !== at(i, j, k + 1) < 0) quad(vertexAt(i - 1, j - 1, k), vertexAt(i, j - 1, k), vertexAt(i, j, k), vertexAt(i - 1, j, k), !v);
        }
      }
    }
  }
  return out;
}

/** Blocks around a set of balls. */
export function* blocksAround(balls: Iterable<PR>, h: number, margin: number): Generator<P> {
  const size = 4 * h;
  const seen = new Set<string>();
  for (const [x, y, z, r] of balls) {
    const R = r + margin;
    for (let i = Math.floor((x - R) / size); i <= Math.floor((x + R) / size); i++) {
      for (let j = Math.floor((y - R) / size); j <= Math.floor((y + R) / size); j++) {
        for (let k = Math.floor((z - R) / size); k <= Math.floor((z + R) / size); k++) {
          const id = `${i},${j},${k}`;
          if (seen.has(id)) continue;
          seen.add(id);
          yield [i, j, k];
        }
      }
    }
  }
}

/** Living fibres bend, they do not fold: every sharp corner becomes a short curve. */
function rounded(pts: PR[]): PR[] {
  const out: PR[] = [];
  pts.forEach((p, i) => {
    const a = pts[i - 1];
    const b = pts[i + 1];
    if (!a || !b) {
      out.push(p);
      return;
    }
    const u = sub(xyz(p), xyz(a));
    const v = sub(xyz(b), xyz(p));
    const lu = Math.hypot(...u) || 1;
    const lv = Math.hypot(...v) || 1;
    const turn = Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (lu * lv))));
    if (turn < 0.3) {
      out.push(p);
      return;
    }
    const cut = Math.min(lu, lv, 9) * 0.42;
    const from = p.map((c, k) => (k < 3 ? c - (u[k] / lu) * cut : c)) as PR;
    const to = p.map((c, k) => (k < 3 ? c + (v[k] / lv) * cut : c)) as PR;
    // Hair-thin ones get by with a cut corner.
    const steps = p[3] < 0.55 ? 1 : turn > 0.8 ? 3 : 2;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      out.push([0, 1, 2, 3].map((k) => (1 - t) ** 2 * from[k] + 2 * t * (1 - t) * p[k] + t * t * to[k]) as PR);
    }
  });
  return out;
}

/** Threads as thin tubes. `extra` carries the thread's own number, so each can sway in its own time. */
export function threads(name: string, strands: { pts: PR[] }[], sides: number): Surface {
  const out: Surface = { name, pos: [], extra: [], idx: [] };
  strands.map((s) => ({ pts: rounded(s.pts) })).forEach((s, n) => {
    const base = out.extra.length;
    let u: P = [0, 1, 0];
    s.pts.forEach((p, i) => {
      const a = s.pts[Math.max(0, i - 1)];
      const b = s.pts[Math.min(s.pts.length - 1, i + 1)];
      const dir = norm(sub(xyz(b), xyz(a)));
      const side = norm(cross(dir, Math.abs(dir[0] * u[0] + dir[1] * u[1] + dir[2] * u[2]) > 0.95 ? [1, 0, 0] : u));
      u = norm(cross(side, dir));
      for (let k = 0; k < sides; k++) {
        const t = (k / sides) * Math.PI * 2;
        const nx: P = [side[0] * Math.cos(t) + u[0] * Math.sin(t), side[1] * Math.cos(t) + u[1] * Math.sin(t), side[2] * Math.cos(t) + u[2] * Math.sin(t)];
        out.pos.push(p[0] + nx[0] * p[3], p[1] + nx[1] * p[3], p[2] + nx[2] * p[3]);
        out.extra.push(((n * 37) % 256) / 255);
        if (i > 0) {
          const c = base + (i - 1) * sides + k;
          const d = base + (i - 1) * sides + ((k + 1) % sides);
          out.idx.push(c, d, d + sides, c, d + sides, c + sides);
        }
      }
    });
  });
  return out;
}

const PART = 70;
/** Values that are close to the one before become small bytes, which is what gzip likes. */
function squeeze(values: ArrayLike<number>, stride: number, bytes: number): Uint8Array {
  const n = values.length;
  const out = new Uint8Array(n * bytes);
  for (let i = 0; i < n; i++) {
    const d = values[i] - (i >= stride ? values[i - stride] : 0);
    const z = d < 0 ? -d * 2 - 1 : d * 2;
    // One plane per component and byte.
    const at = (i % stride) * (n / stride) + Math.floor(i / stride);
    for (let b = 0; b < bytes; b++) out[b * n + at] = (z >>> (8 * b)) & 255;
  }
  return out;
}

/**
 * One file per organ: a JSON header, then the buffers. Positions are 15-bit steps inside the mesh's own box and the
 * triangles are sorted into parts, so the client can skip what is out of view. client/render/mesh-file.ts reads it.
 */
export function pack(surfaces: Surface[]): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const put = (bytes: Uint8Array): number => {
    chunks.push(bytes);
    size += bytes.length;
    return size - bytes.length;
  };
  const meshes = surfaces.filter((s) => s.idx.length > 0).map((s) => {
    const n = s.extra.length;
    const lo = [1e9, 1e9, 1e9];
    const hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < n * 3; i++) {
      lo[i % 3] = Math.min(lo[i % 3], s.pos[i]);
      hi[i % 3] = Math.max(hi[i % 3], s.pos[i]);
    }
    const step = Math.max(...hi.map((v, k) => v - lo[k]), 1e-3) / 32767;
    const parts = new Map<string, number[]>();
    for (let t = 0; t < s.idx.length; t += 3) {
      const a = s.idx[t] * 3;
      const id = [0, 1, 2].map((k) => Math.floor(s.pos[a + k] / PART)).join();
      const list = parts.get(id);
      if (list) list.push(s.idx[t], s.idx[t + 1], s.idx[t + 2]);
      else parts.set(id, [s.idx[t], s.idx[t + 1], s.idx[t + 2]]);
    }
    // Vertices are stored in the order the triangles use them, so an index is mostly "a few back from the newest".
    const order = new Int32Array(n).fill(-1);
    const used: number[] = [];
    const back: number[] = [];
    const ranges: number[][] = [];
    for (const list of parts.values()) {
      const c = [0, 0, 0];
      for (const v of list) for (let k = 0; k < 3; k++) c[k] += s.pos[v * 3 + k] / list.length;
      const r = Math.sqrt(list.reduce((m, v) => Math.max(m, (s.pos[v * 3] - c[0]) ** 2 + (s.pos[v * 3 + 1] - c[1]) ** 2 + (s.pos[v * 3 + 2] - c[2]) ** 2), 0));
      ranges.push([back.length, list.length, ...c.map((v) => Math.round(v * 10) / 10), Math.ceil(r)]);
      for (const v of list) {
        if (order[v] < 0) {
          order[v] = used.length;
          back.push(0);
          used.push(v);
        } else back.push(used.length - order[v]);
      }
    }
    const pos = used.flatMap((v) => [0, 1, 2].map((k) => Math.round((s.pos[v * 3 + k] - lo[k]) / step)));
    const extra = used.map((v) => Math.round(Math.max(0, Math.min(1, s.extra[v])) * 255));
    const idx = new Uint8Array(back.length * 3);
    back.forEach((v, i) => {
      idx[i] = v & 255;
      idx[back.length + i] = (v >>> 8) & 255;
      idx[back.length * 2 + i] = v >>> 16;
    });
    return {
      name: s.name, verts: used.length, count: back.length, lo: lo.map((v) => Math.round(v * 1000) / 1000), step,
      pos: put(squeeze(pos, 3, 2)), extra: put(squeeze(extra, 1, 2)), idx: put(idx), parts: ranges,
    };
  });
  const header = new TextEncoder().encode(JSON.stringify({ meshes }));
  const file = new Uint8Array(4 + header.length + size);
  new DataView(file.buffer).setUint32(0, header.length, true);
  file.set(header, 4);
  let o = 4 + header.length;
  for (const c of chunks) {
    file.set(c, o);
    o += c.length;
  }
  return file;
}
