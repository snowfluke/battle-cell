import * as THREE from "three";
import { ARM, lensFrom, springArm } from "../shared/aim.ts";
import { OPEN, type Space, type Where } from "../shared/land.ts";
import { lookDir, type V3 } from "../shared/math.ts";

/** Degrees from top to bottom. */
export const FOV = { wide: 66, tall: 82 };
/** On an upright phone one's own germ took a third of the width and hid what was in front of it. This makes the arm longer there. */
export const UPRIGHT = 1.35;
/** Units a second that the arm shortens at most. */
const FASTEST = 40;
/** And units a second that the ground lifts the lens at most. */
const CLIMBS = 30;
/** The share of a jump by which the germ rises in the picture, up to that height. The lens went along with all of it, and nobody saw that they had jumped. */
const HOP = { share: 0.5, most: 4 } as const;
/** Degrees by which a dash widens the picture for a moment. */
const RUSH = 9;

/** Follows the player from behind, over the shoulder. */
export class ChaseCamera {
  readonly camera = new THREE.PerspectiveCamera(68, 1, 0.3, 2600);
  private arm: number = ARM.open;
  /** Makes the arm longer. */
  private back = 1;
  /** 0..1: how much of its way back the ground leaves the lens. */
  private reach = 1;
  /** Units the lens is lifted by over what is in the way. */
  private lift = 0;
  /** Whether it was out on the land in the last picture, and how high the lens was over the germ then without any hills. */
  private open = true;
  private flat = 0;
  private shake = 0;
  private hop = 0;
  /** 1 as a dash begins, down to 0. */
  private rushing = 0;
  private fov: number = FOV.wide;

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    // Portrait phones get a wider view, or they would see almost nothing to the sides.
    this.camera.fov = this.fov = w > h ? FOV.wide : FOV.tall;
    this.back = w > h ? 1 : UPRIGHT;
    this.camera.updateProjectionMatrix();
  }
  jolt(amount: number): void {
    this.shake = Math.min(1, this.shake + amount);
  }
  rush(): void {
    this.rushing = 1;
  }

  /** Looks past a point from behind. `air`: how high over the place it jumped off the germ is. `far` sets the distance by hand, for the ride in the needle and the way down. */
  update(at: V3, where: Where, yaw: number, pitch: number, space: Space, dt: number, now: number, air = 0, far?: number): void {
    const f = lookDir(yaw, pitch);
    const want = (far ?? (where === OPEN ? ARM.open : ARM.cell)) * this.back;
    // In quickly, out slowly. From a cut on it counts at once.
    this.arm += (want - this.arm) * (Math.abs(want - this.arm) > 60 ? 1 : 1 - Math.exp(-dt * (want < this.arm ? 7 : 3.5)));
    const o = lensFrom(this.arm, yaw, pitch);
    // Whatever stands between the lens and the player dissolves. Only the ground does not.
    const open = where === OPEN;
    const spring = open ? springArm(at, o, space) : { reach: 1, y: o.y };
    // In fast, but never in one step, and out slowly.
    const step = (spring.reach - this.reach) * (1 - Math.exp(-dt * (spring.reach < this.reach ? 14 : 3)));
    this.reach += Math.max(step, (-dt * FASTEST) / want);
    const [x, z] = [at.x + o.x * this.reach, at.z + o.z * this.reach];
    // What the view itself asks for on flat ground comes at once, or a flick of the mouse would dip into it. What hills add comes no faster than a hop
    // over a crest can be followed, and goes slowly. While the arm lags behind, the lens may pass over ground that it is on its way out of: over, not under.
    const flat = open ? Math.max(o.y, space.land.floor(at.x, at.z) + 0.5 - at.y) : o.y;
    // Into a cell and out of it there is another floor. The lens gets there bit by bit.
    if (open !== this.open) this.lift += this.flat - flat;
    [this.open, this.flat] = [open, flat];
    const need = spring.y - flat;
    const under = open ? space.land.floor(x, z) + 0.5 - at.y - flat : -Infinity;
    const lift = Math.max(need > this.lift ? need : this.lift + (need - this.lift) * (1 - Math.exp(-dt * 5)), under);
    this.lift = Math.min(lift, this.lift + CLIMBS * dt);
    this.hop += (HOP.share * Math.min(air, HOP.most) - this.hop) * (1 - Math.exp(-dt * 18));
    const y = Math.max(at.y + flat + this.lift - this.hop, at.y + flat + under);
    this.shake = Math.max(0, this.shake - dt * 2.4);
    const j = this.shake * this.shake * 0.5;
    this.rushing = Math.max(0, this.rushing - dt * 2.6);
    const fov = this.fov + RUSH * this.rushing * this.rushing;
    if (fov !== this.camera.fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(x + Math.sin(now * 0.061) * j, y + Math.sin(now * 0.073) * j, z);
    this.camera.lookAt(x + f.x, y + f.y, z + f.z);
  }

  /** Where a ball of this radius is on the screen, in CSS pixels. Null behind the lens. */
  spot(p: V3, r: number): { x: number; y: number; r: number } | null {
    const v = new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z > -0.5) return null;
    const size = (r * innerHeight) / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * -v.z);
    v.applyMatrix4(this.camera.projectionMatrix);
    return { x: (v.x + 1) * 0.5 * innerWidth, y: (1 - v.y) * 0.5 * innerHeight, r: size };
  }
}
