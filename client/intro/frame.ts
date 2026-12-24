import * as THREE from "three";

/**
 * The film uses one coordinate system: millimetres, with the origin where the needle enters the skin and the axes of the
 * world (y up, the person faces +z). Six orders of magnitude are fine in 32-bit floats this way, because whatever the lens
 * is close to is also close to the origin. Only the near and far planes follow the zoom.
 */
export interface BiteFrame {
  /** Along the forearm towards the wrist, level with the skin. The mosquito faces this way. */
  x: THREE.Vector3;
  /** Out of the skin. */
  n: THREE.Vector3;
  /** x × n: into the arm's far side, towards the trunk. The lens looks this way up close. */
  z: THREE.Vector3;
}

export function biteFrame(normal: THREE.Vector3): BiteFrame {
  const n = normal.clone().normalize();
  const x = new THREE.Vector3(0.14, 0, 1).addScaledVector(n, -n.z).normalize();
  return { x, n, z: new THREE.Vector3().crossVectors(x, n) };
}

/** A point given along the frame's axes, in millimetres. */
export function inFrame(f: BiteFrame, x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(0, 0, 0).addScaledVector(f.x, x).addScaledVector(f.n, y).addScaledVector(f.z, z);
}

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Monotone cubic through [time, value] pairs: smooth, and it never overshoots a key. */
export function track(keys: [number, number][]): (t: number) => number {
  const n = keys.length;
  const slope = keys.slice(1).map((k, i) => (k[1] - keys[i][1]) / (k[0] - keys[i][0]));
  const m = keys.map((_, i) => {
    if (i === 0) return slope[0] * 0.3;
    if (i === n - 1) return slope[n - 2] * 0.3;
    const a = slope[i - 1];
    const b = slope[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return (t: number) => {
    if (t <= keys[0][0]) return keys[0][1];
    if (t >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0;
    while (t > keys[i + 1][0]) i++;
    const h = keys[i + 1][0] - keys[i][0];
    const u = (t - keys[i][0]) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    return keys[i][1] * (2 * u3 - 3 * u2 + 1) + m[i] * h * (u3 - 2 * u2 + u) + keys[i + 1][1] * (-2 * u3 + 3 * u2) + m[i + 1] * h * (u3 - u2);
  };
}

/** Small seeded random numbers, so the scenery is the same on every screen and at every `t`. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let v = Math.imul(s ^ (s >>> 15), 1 | s);
    v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}
