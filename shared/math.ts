export const TAU = Math.PI * 2;

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const smoothstep = (a: number, b: number, v: number) => smooth(clamp((v - a) / (b - a), 0, 1));
export const dist2 = (ax: number, az: number, bx: number, bz: number) => (ax - bx) ** 2 + (az - bz) ** 2;
export const hypot = (x: number, z: number) => Math.sqrt(x * x + z * z);

/** Shortest signed angle from a to b, in (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d <= -Math.PI) d += TAU;
  return d;
}

/** Forward on the ground for a yaw. Yaw 0 looks toward -z, like a three.js camera. */
export const forwardX = (yaw: number) => -Math.sin(yaw);
export const forwardZ = (yaw: number) => -Math.cos(yaw);
export const yawTo = (dx: number, dz: number) => Math.atan2(-dx, -dz);

/**
 * Sine built from + - * / only. Math.sin may differ in the last bit between JS engines, and a
 * one-bit difference in a placement test would shift every later prop on one side only.
 */
export function dsin(x: number): number {
  let t = x - TAU * Math.floor(x / TAU);
  if (t > Math.PI) t -= TAU;
  if (t > Math.PI / 2) t = Math.PI - t;
  else if (t < -Math.PI / 2) t = -Math.PI - t;
  const q = t * t;
  return t * (1 - (q / 6) * (1 - (q / 20) * (1 - (q / 42) * (1 - (q / 72) * (1 - q / 110)))));
}
export const dcos = (x: number) => dsin(x + Math.PI / 2);

export type Rng = () => number;

/** mulberry32 */
export function makeRng(seed: number): Rng {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = <T>(rng: Rng, list: readonly T[]): T => list[Math.floor(rng() * list.length)];

function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise in [0, 1). */
export function noise2(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = smooth(x - ix);
  const fz = smooth(z - iz);
  const a = lerp(hash2(ix, iz, seed), hash2(ix + 1, iz, seed), fx);
  const b = lerp(hash2(ix, iz + 1, seed), hash2(ix + 1, iz + 1, seed), fx);
  return lerp(a, b, fz);
}

/** Two octaves of value noise, centred on zero, roughly in [-1, 1]. */
export function fbm(x: number, z: number, seed: number): number {
  return (noise2(x, z, seed) - 0.5) * 1.4 + (noise2(x * 2.1, z * 2.1, seed + 7) - 0.5) * 0.6;
}
