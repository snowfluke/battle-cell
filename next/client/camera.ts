import * as THREE from "three";
import type { Body } from "../shared/body.ts";
import { lookDir } from "../shared/math.ts";
import { TISSUE, TUBE, type Space } from "../shared/world.ts";

/** Units between lens and player. */
const ARM = { trunk: 10, tube: 6.6, tissue: 8.2, cell: 5.4 };

/** Follows the player from behind and never leaves the place they are in. */
export class ChaseCamera {
  readonly camera = new THREE.PerspectiveCamera(68, 1, 0.25, 1200);
  private arm = 6;
  private readonly eye = new THREE.Vector3();
  private shake = 0;

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    // Portrait phones get a wider view, or they would see almost nothing to the sides.
    this.camera.fov = w > h ? 66 : 82;
    this.camera.updateProjectionMatrix();
  }
  jolt(amount: number): void {
    this.shake = Math.min(1, this.shake + amount);
  }

  /** `at` is the drawn position of the player, which can differ a little from the body. */
  update(at: THREE.Vector3, body: Body, yaw: number, pitch: number, space: Space, dt: number, now: number): void {
    const f = lookDir(yaw, pitch);
    const { world } = space;
    let want = body.where >= 0 ? ARM.cell : ARM.tissue;
    if (body.where === TUBE) {
      world.tube(at.x, at.y, at.z);
      want = world.nearTube >= 0 && world.data.tubes[world.nearTube].kind === "trunk" ? ARM.trunk : ARM.tube;
    }
    const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
    // Straight behind, a little above, and off to one side so the player does not cover the target.
    const lift = want * 0.2;
    const side = body.where === TISSUE || want === ARM.trunk ? want * 0.1 : 0;
    const dx = -f.x * want + right.x * side;
    const dy = -f.y * want + lift;
    const dz = -f.z * want + right.z * side;
    const free = (k: number): boolean => {
      const x = at.x + dx * k;
      const y = at.y + dy * k;
      const z = at.z + dz * k;
      // Cells and vessels in the way dissolve. Only the edge of the organ stops the camera there.
      return body.where === TISSUE ? world.room(x, y, z) > 0.5 : space.clearance(body.where, x, y, z) > 0.45;
    };
    let k = 0.25;
    while (k < 1 && free(k + 0.05)) k += 0.05;
    const arm = Math.min(1, k) * want;
    // In quickly, out slowly.
    this.arm += (arm - this.arm) * (1 - Math.exp(-dt * (arm < this.arm ? 18 : 3.5)));
    const s = Math.min(this.arm, arm) / want;
    this.eye.set(at.x + dx * s, at.y + dy * s, at.z + dz * s);
    this.shake = Math.max(0, this.shake - dt * 2.4);
    const j = this.shake * this.shake * 0.5;
    this.camera.position.set(this.eye.x + Math.sin(now * 0.061) * j, this.eye.y + Math.sin(now * 0.073) * j, this.eye.z);
    this.camera.lookAt(this.eye.x + f.x, this.eye.y + f.y, this.eye.z + f.z);
  }
}
