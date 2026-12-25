import * as THREE from "three";
import type { Land } from "../../shared/land.ts";
import { env, shader } from "./shaders.ts";

/** Something that throws a shadow: where it is, and how wide it is. */
export interface Caster {
  x: number;
  y: number;
  z: number;
  r: number;
}
const MOST = 96;
const VERT = /* glsl */ `out vec2 vQ; out vec3 vWorld; flat out float vDark; in float dark; void main(){ vQ = position.xz; vDark = dark; vec4 w = instanceMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FRAG = /* glsl */ `in vec2 vQ; in vec3 vWorld; flat in float vDark; out vec4 frag;
void main(){ aroundRoom(vWorld); float d = length(vQ); float a = vDark * smoothstep(1.0, 0.25, d) * (1.0 - hazeAt(distance(uCam, vWorld))) * (1.0 - smoothstep(0.4, 1.0, heatAt(vWorld)) * 0.6); if (a < 0.01) discard; frag = vec4(vec3(0.05, 0.01, 0.03) * a, a); }`;

/** A soft dark spot on the ground under everything that moves. It says where a thing is, and how high over the ground. */
export class Shadows {
  readonly mesh: THREE.InstancedMesh;
  private readonly dark = new THREE.InstancedBufferAttribute(new Float32Array(MOST), 1);
  private readonly m = new THREE.Matrix4();
  private readonly up = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  constructor(private readonly land: Land) {
    // Fine enough to bend with the ground a little.
    const g = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);
    g.setAttribute("dark", this.dark);
    this.mesh = new THREE.InstancedMesh(g, shader(VERT, FRAG, {}, { transparent: true, depthWrite: false, premultipliedAlpha: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), MOST);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }
  update(list: readonly Caster[]): void {
    const cam = env.uCam.value;
    let n = 0;
    for (const c of list) {
      if (n >= MOST) break;
      const floor = this.land.floor(c.x, c.z);
      const high = c.y - floor;
      if (high > 60 || Math.hypot(c.x - cam.x, c.y - cam.y, c.z - cam.z) > 170) continue;
      this.up.set(-this.land.gx, 1, -this.land.gz).normalize();
      this.q.setFromUnitVectors(UP, this.up);
      const wide = c.r * (1.15 + Math.max(0, high) * 0.03);
      this.mesh.setMatrixAt(n, this.m.compose(at.set(c.x, floor + 0.12, c.z), this.q, size.set(wide, 1, wide)));
      this.dark.setX(n, 0.62 * Math.max(0.25, 1 - Math.max(0, high - c.r) / 40));
      n++;
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (n > 0) this.mesh.instanceMatrix.needsUpdate = this.dark.needsUpdate = true;
  }
}
const UP = new THREE.Vector3(0, 1, 0);
const at = new THREE.Vector3();
const size = new THREE.Vector3();
