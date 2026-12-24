import { DynamicDrawUsage, InstancedMesh, Object3D, type BufferGeometry, type Color, type Material } from "three";

/** A pool of identical things that move every frame, drawn in one call. */
export class Swarm {
  readonly mesh: InstancedMesh;
  private readonly slot = new Object3D();
  private used = 0;
  constructor(g: BufferGeometry, m: Material, readonly max: number) {
    this.mesh = new InstancedMesh(g, m, max);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }
  begin(): void {
    this.used = 0;
  }
  add(set: (o: Object3D) => void, colour?: Color): void {
    if (this.used >= this.max) return;
    this.slot.position.set(0, 0, 0);
    this.slot.rotation.set(0, 0, 0);
    this.slot.scale.setScalar(1);
    set(this.slot);
    this.slot.updateMatrix();
    this.mesh.setMatrixAt(this.used, this.slot.matrix);
    if (colour) this.mesh.setColorAt(this.used, colour);
    this.used++;
  }
  end(): void {
    this.mesh.count = this.used;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
