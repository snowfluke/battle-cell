import * as THREE from "three";
import { clamp01, inFrame, smooth, track, type BiteFrame } from "./frame.ts";

/**
 * One move from the person to the needle's mouth. Each key says how much must fit in view (height and, for tall screens,
 * width, in millimetres), what is looked at and from where. The zoom is smooth on a logarithmic scale.
 */
interface Key {
  t: number;
  high: number;
  wide: number;
  /** Millimetres in the bite frame; "body" is the middle of the person, "tip" follows the needle's point. */
  at: [number, number, number] | "body" | "tip";
  /** On a tall screen, look this far along the arm instead, so the whole insect fits in its width. */
  tall?: number;
  /** Degrees towards the wrist (+) and above the skin's level. */
  az: number;
  el: number;
}

const KEYS: Key[] = [
  { t: 0, high: 2350, wide: 1350, at: "body", az: 56, el: 5 },
  { t: 1.4, high: 2050, wide: 1250, at: "body", az: 52, el: 7 },
  // Past his face and down to the arm, without cutting his head off on the way.
  { t: 2.35, high: 1360, wide: 860, at: [-70, 240, 190], az: 44, el: 17 },
  { t: 3.2, high: 620, wide: 430, at: [-20, 10, 0], az: 34, el: 27 },
  { t: 4.6, high: 120, wide: 100, at: [-8, 8, 0], az: 20, el: 27 },
  { t: 5.8, high: 24, wide: 21, at: [-1.6, 2.6, 0], tall: -3, az: 12, el: 21 },
  { t: 6.9, high: 9.6, wide: 9, at: [-1.15, 1.7, 0], tall: -2.1, az: 7, el: 15 },
  { t: 8.8, high: 7.2, wide: 7.8, at: [-0.8, 1.35, 0], tall: -1.9, az: 2, el: 13 },
  { t: 10.2, high: 4.6, wide: 4.6, at: [-0.5, 0.95, 0], tall: -0.9, az: 5, el: 14 },
  { t: 11.2, high: 3.0, wide: 3.1, at: [-0.42, 0.66, 0], az: 7, el: 17 },
  { t: 11.9, high: 0.8, wide: 0.7, at: [-0.03, 0.07, 0], az: 2, el: 22 },
  { t: 12.55, high: 0.25, wide: 0.22, at: [0, -0.012, 0], az: 0, el: 12 },
  { t: 13.4, high: 0.105, wide: 0.09, at: "tip", az: 0, el: 6 },
  { t: 14.2, high: 0.072, wide: 0.062, at: "tip", az: 0, el: 4 },
  { t: 15, high: 0.058, wide: 0.05, at: "tip", az: 0, el: 3 },
];

const logHigh = track(KEYS.map((k) => [k.t, Math.log(k.high)]));
const logWide = track(KEYS.map((k) => [k.t, Math.log(k.wide)]));
const az = track(KEYS.map((k) => [k.t, k.az]));
const el = track(KEYS.map((k) => [k.t, k.el]));

/** Half the vertical field of view. A long lens: the person is not bent out of shape up close. */
export const FOV = 32;
const HALF = Math.tan((FOV * Math.PI) / 360);
const UP = new THREE.Vector3(0, 1, 0);

export interface Shot {
  eye: THREE.Vector3;
  target: THREE.Vector3;
  up: THREE.Vector3;
  /** Lens to target, mm. */
  distance: number;
  /** Height of the key's picture in mm: what decides which level of detail is drawn. */
  span: number;
}
export const shot: Shot = { eye: new THREE.Vector3(), target: new THREE.Vector3(), up: new THREE.Vector3(), distance: 1, span: 1 };

const a = new THREE.Vector3();
const b = new THREE.Vector3();

export function shotAt(t: number, aspect: number, f: BiteFrame, body: THREE.Vector3, tip: (t: number, out: THREE.Vector3) => THREE.Vector3): Shot {
  let i = 0;
  while (i < KEYS.length - 2 && t > KEYS[i + 1].t) i++;
  const k0 = KEYS[i];
  const k1 = KEYS[i + 1];
  const high = Math.exp(logHigh(t));
  const wide = Math.exp(logWide(t));
  const point = (k: Key, out: THREE.Vector3) => {
    if (k.at === "body") return out.copy(body);
    // The point of the needle moves; aim a little up its length, at the mouth.
    if (k.at === "tip") return tip(t, out).addScaledVector(f.n, 0.017);
    const [x, y, z] = k.at;
    return inFrame(f, aspect < 1 ? (k.tall ?? x) : x, y, z, out);
  };
  point(k0, a);
  point(k1, b);
  // While zooming, the look-at point closes in as fast as the frame does, so the subject never slides out of it.
  const time = smooth(k0.t, k1.t, t);
  const zoom = clamp01((k0.high - high) / (k0.high - k1.high || 1));
  const share = clamp01(Math.abs(Math.log(k0.high / k1.high)) / 0.7);
  shot.target.lerpVectors(a, b, time + (zoom - time) * share);
  // A slow drift, so the wide picture is alive from the first frame.
  const azimuth = ((az(t) + 3 * (1 - smooth(0, 3, t))) * Math.PI) / 180;
  const elevation = (el(t) * Math.PI) / 180;
  // Far out, up is the world's; close in, it is the skin's, so the skin lies level across the picture.
  const near = smooth(Math.log(900), Math.log(40), Math.log(high));
  shot.up.copy(UP).lerp(f.n, near).normalize();
  const side = a.copy(f.z).negate();
  const forward = b.copy(f.x).addScaledVector(shot.up, -f.x.dot(shot.up)).normalize();
  side.addScaledVector(shot.up, -side.dot(shot.up)).normalize();
  shot.distance = Math.max(high, wide / aspect) / (2 * HALF);
  shot.span = high;
  shot.eye.copy(side).multiplyScalar(Math.cos(azimuth) * Math.cos(elevation))
    .addScaledVector(forward, Math.sin(azimuth) * Math.cos(elevation))
    .addScaledVector(shot.up, Math.sin(elevation))
    .multiplyScalar(shot.distance).add(shot.target);
  return shot;
}

const UNITS: [number, string][] = [[1000, "1 m"], [100, "10 cm"], [10, "1 cm"], [1, "1 mm"], [0.1, "0.1 mm"], [0.01, "10 µm"]];

/** The scale bar for what is in focus: the largest round length that still fits comfortably. */
export function scaleBarFor(distance: number, aspect: number): { text: string; share: number } {
  const width = 2 * HALF * distance * aspect;
  // A tall screen has little width, so its bar may take more of it.
  const [mm, text] = UNITS.find(([u]) => u / width <= (aspect > 1 ? 0.45 : 0.78)) ?? UNITS[UNITS.length - 1];
  return { text, share: mm / width };
}
