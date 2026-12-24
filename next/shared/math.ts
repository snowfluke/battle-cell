export const TAU = Math.PI * 2;

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const smoothstep = (a: number, b: number, v: number) => smooth(clamp((v - a) / (b - a), 0, 1));
export const len3 = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
export const gap = (a: V3, b: V3) => len3(a.x - b.x, a.y - b.y, a.z - b.z);

/** Shortest signed angle from a to b, in (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d <= -Math.PI) d += TAU;
  return d;
}

/** The direction a swimmer looks. Yaw 0, pitch 0 is -z, like a three.js camera. Positive pitch is up. */
export function lookDir(yaw: number, pitch: number): V3 {
  const c = Math.cos(pitch);
  return { x: -Math.sin(yaw) * c, y: Math.sin(pitch), z: -Math.cos(yaw) * c };
}
export const yawOf = (x: number, z: number) => Math.atan2(-x, -z);
export const pitchOf = (x: number, y: number, z: number) => Math.atan2(y, Math.sqrt(x * x + z * z));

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
