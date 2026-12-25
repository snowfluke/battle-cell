import { GLIDE, glidePitch } from "./body.ts";
import { clamp, lerp, yawOf, type Rng, type V3 } from "./math.ts";

/**
 * The needle of the mosquito is the plane of this battle royale. Once it is through the skin it feels its way about in search of blood, as real ones
 * do for up to a minute, and drips spit all the time. Everybody rides over the body in one drop of it, under the point, and lets go where they like.
 */
export interface Flight {
  from: V3;
  to: V3;
}
/** Units over the land. */
const HIGH = 300;
/** The way it takes: from one side of the body to the other, and through its middle or not far off. */
export function planFlight(rng: Rng): Flight {
  const a = rng() * Math.PI * 2;
  const [mx, mz] = [(rng() - 0.5) * 130, -210 + (rng() - 0.5) * 300];
  const [ux, uz] = [Math.cos(a), Math.sin(a)];
  // The body is long and narrow, and so is the way over it.
  const far = 330 + 300 * Math.abs(uz);
  return { from: { x: mx - ux * far, y: HIGH, z: mz - uz * far }, to: { x: mx + ux * far, y: HIGH, z: mz + uz * far } };
}
/** Where the tip is, `k` from 0 to 1. */
export function needleAt(f: Flight, k: number): V3 {
  const t = clamp(k, 0, 1);
  return { x: lerp(f.from.x, f.to.x, t), y: lerp(f.from.y, f.to.y, t), z: lerp(f.from.z, f.to.z, t) };
}
/** Units over the ground that somebody who lets go of the needle can count on. */
export const GLIDE_REACH = 0.9 * GLIDE.run * (HIGH / GLIDE.fall);
/** The keys that bring somebody on the way down to a spot: straight there, and as fast down as they can be and still arrive well over it, because a gap has to be crossed high up. */
export function glideTo(b: V3, to: V3): { yaw: number; mz: number; pitch: number } {
  const [dx, dz] = [to.x - b.x, to.z - b.z];
  const far = Math.hypot(dx, dz);
  const spare = far < 25 ? 0 : 45;
  return { yaw: yawOf(dx, dz), mz: Math.min(1, far / 5), pitch: glidePitch(((b.y - to.y - spare) * GLIDE.run) / Math.max(far, 1)) };
}
/** Riders float below the tip in a loose spiral, so everyone can be seen. The drop of `client/render/needle-view.ts` goes round them all. */
export function riderAt(f: Flight, k: number, seat: number): V3 {
  const tip = needleAt(f, k);
  const a = seat * 2.399;
  const r = 1.4 + Math.sqrt(seat) * 1.25;
  return { x: tip.x + Math.cos(a) * r, y: tip.y - 3 - (seat % 5) * 1.5, z: tip.z + Math.sin(a) * r };
}
