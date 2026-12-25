import * as THREE from "three";
import { lookDir, type V3 } from "../shared/math.ts";
import { TISSUE, TUBE, type Space, type Where } from "../shared/world.ts";

/** Units between lens and player. */
export const ARM = { trunk: 13, tube: 8.5, tissue: 11, cell: 8 };
/**
 * How far the lens may be outside a vessel or a cell. Their walls are only drawn from inside, so from there one looks into them as into a
 * cutaway. That beats squeezing the camera into the player's back.
 */
const OUTSIDE = { tube: 2.4, cell: 7, /** Units of the arm that count even beyond the edge of the organ. The edge is cut open towards the lens then. */ tissue: 9 };

/** Degrees from top to bottom. */
export const FOV = { wide: 66, tall: 82 };
/** On an upright phone one's own germ took a third of the width and hid what was in front of it. This makes the arm longer there. */
export const UPRIGHT = 1.35;

/** Follows the player from behind and never leaves the place they are in. */
export class ChaseCamera {
  readonly camera = new THREE.PerspectiveCamera(68, 1, 0.25, 1200);
  private arm = 6;
  /** Makes the arm longer. */
  private back = 1;
  private readonly eye = new THREE.Vector3();
  private shake = 0;

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    // Portrait phones get a wider view, or they would see almost nothing to the sides.
    this.camera.fov = w > h ? FOV.wide : FOV.tall;
    this.back = w > h ? 1 : UPRIGHT;
    this.camera.updateProjectionMatrix();
  }
  jolt(amount: number): void {
    this.shake = Math.min(1, this.shake + amount);
  }

  /** Looks at a point from behind. `far` sets the distance by hand, for the ride in the needle. */
  update(at: V3, where: Where, yaw: number, pitch: number, space: Space, dt: number, now: number, far?: number): void {
    const f = lookDir(yaw, pitch);
    const { world } = space;
    let want = far ?? (where >= 0 ? ARM.cell : ARM.tissue);
    let trunk = false;
    if (where === TUBE && far === undefined) {
      world.tube(at.x, at.y, at.z);
      trunk = world.nearTube >= 0 && world.data.tubes[world.nearTube].kind === "trunk";
      want = trunk ? ARM.trunk : ARM.tube;
    }
    if (far === undefined) want *= this.back;
    const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
    // Straight behind, above, and off to one side, so that the player's own germ does not cover the target. Out in the tissue, where most
    // fights are, that takes more: up close an enemy would be right behind one's own back.
    const lift = far === undefined ? want * (where === TISSUE ? 0.27 : 0.2) : 0;
    const side = where === TISSUE ? want * 0.2 : trunk ? want * 0.1 : 0;
    const dx = -f.x * want + right.x * side;
    const dy = -f.y * want + lift;
    const dz = -f.z * want + right.z * side;
    const free = (k: number): boolean => {
      const x = at.x + dx * k;
      const y = at.y + dy * k;
      const z = at.z + dz * k;
      // Cells and vessels in the way dissolve. Only the edge of the organ stops the camera there, but never so near that one's own germ fills the picture.
      if (where === TISSUE) return k * want < OUTSIDE.tissue * this.back || world.room(x, y, z) > 0.5;
      if (where === TUBE) return world.tube(x, y, z) < OUTSIDE.tube;
      return world.cellDistance(where, x, y, z) < OUTSIDE.cell;
    };
    let k = far === undefined ? 0 : 1;
    while (k < 1 && free(k + 0.05)) k += 0.05;
    const arm = Math.min(1, k) * want;
    // In quickly, out slowly. A distance set by hand counts at once.
    this.arm += (arm - this.arm) * (far !== undefined ? 1 : 1 - Math.exp(-dt * (arm < this.arm ? 18 : 3.5)));
    const s = Math.min(this.arm, arm) / want;
    this.eye.set(at.x + dx * s, at.y + dy * s, at.z + dz * s);
    this.shake = Math.max(0, this.shake - dt * 2.4);
    const j = this.shake * this.shake * 0.5;
    this.camera.position.set(this.eye.x + Math.sin(now * 0.061) * j, this.eye.y + Math.sin(now * 0.073) * j, this.eye.z);
    this.camera.lookAt(this.eye.x + f.x, this.eye.y + f.y, this.eye.z + f.z);
  }

  /** The lens is so near that the player's own germ would fill the picture. */
  get inside(): boolean {
    return this.arm < 2.6;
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
