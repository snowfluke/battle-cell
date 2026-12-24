/** Small vector kit for the world generator. Points are plain triples here because they end up in files. */
export type P = [number, number, number];
export type PR = [number, number, number, number];

export const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: P, b: P, k = 1): P => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const mul = (a: P, k: number): P => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = (a: P) => Math.hypot(a[0], a[1], a[2]);
export const dist = (a: P, b: P) => len(sub(a, b));
export const norm = (a: P): P => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const mix = (a: P, b: P, t: number): P => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const xyz = (p: readonly number[]): P => [p[0], p[1], p[2]];

export type Quat = [number, number, number, number];
/** Turns +z onto a direction, then rolls around it. */
export function quatTo(dir: P, roll = 0): Quat {
  const d = norm(dir);
  const c = 1 + d[2];
  const q: Quat = c < 1e-5 ? [1, 0, 0, 0] : [-d[1], d[0], 0, c];
  const l = Math.hypot(...q);
  const a: Quat = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  const b: Quat = [0, 0, Math.sin(roll / 2), Math.cos(roll / 2)];
  return quatMul(a, b);
}
export const quatMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** Smooth curve through points, resampled at about `step`. Radii are blended along. */
export function spline(points: PR[], step: number): PR[] {
  const out: PR[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const p0 = points[i - 1] ?? (p1.map((v, k) => 2 * v - p2[k]) as PR);
    const p3 = points[i + 2] ?? (p2.map((v, k) => 2 * v - p1[k]) as PR);
    const n = Math.max(1, Math.round(dist(xyz(p1), xyz(p2)) / step));
    for (let s = 0; s < n; s++) {
      const t = s / n;
      out.push(p1.map((_, k) => {
        if (k === 3) return p1[3] + (p2[3] - p1[3]) * t * t * (3 - 2 * t);
        return 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t * t * t);
      }) as PR);
    }
  }
  out.push([...points[points.length - 1]] as PR);
  return out;
}

/** Splits a thick fibre into strands twisted around it, the way collagen is really built. `turn` is the length of one twist. */
export function rope(line: PR[], strands: number, turn: number): PR[][] {
  const out: PR[][] = Array.from({ length: strands }, () => []);
  let u: P = [0, 1, 0];
  let along = 0;
  line.forEach((p, i) => {
    if (i > 0) along += dist(xyz(p), xyz(line[i - 1]));
    const dir = norm(sub(xyz(line[Math.min(line.length - 1, i + 1)]), xyz(line[Math.max(0, i - 1)])));
    const side = norm(cross(dir, Math.abs(dot(dir, u)) > 0.95 ? [1, 0, 0] : u));
    u = norm(cross(side, dir));
    out.forEach((s, k) => {
      const a = (k / strands) * Math.PI * 2 + (along / turn) * Math.PI * 2;
      s.push([...add(add(xyz(p), side, Math.cos(a) * p[3] * 0.62), u, Math.sin(a) * p[3] * 0.62), p[3] * 0.58]);
    });
  });
  return out;
}
