import * as THREE from "three";
import { env, lin, shader } from "./shaders.ts";

/** Units it stands high. */
const HIGH = 340;
const VERT = /* glsl */ `out vec3 vWorld; out vec3 vN; out float vUp;
void main(){ vUp = position.y; vN = normal; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FRAG = /* glsl */ `in vec3 vWorld; in vec3 vN; in float vUp; out vec4 frag; uniform vec3 uGold; uniform float uShow;
void main(){
  vec2 to = normalize(uCam.xz - vWorld.xz);
  float core = pow(abs(dot(normalize(vN.xz), to)), 2.0);
  // From inside it would only be a yellow picture.
  float near = smoothstep(5.0, 18.0, distance(uCam.xz, vWorld.xz));
  float a = uShow * core * near * pow(1.0 - vUp, 1.5) * (0.62 + 0.1 * sin(uTime * 3.0 - vUp * 24.0) * (1.0 - uStill));
  frag = vec4(tone(uGold) * a, a * 0.4);
}`;

/** A thin golden light over an airdrop, to be seen from anywhere on the land. Gold, like everything one can take. */
export class Beacon {
  readonly mesh: THREE.Mesh;
  private readonly show = { value: 0 };
  constructor() {
    const g = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true).translate(0, 0.5, 0);
    this.mesh = new THREE.Mesh(g, shader(VERT, FRAG, { uGold: { value: lin("#ffc21a") }, uShow: this.show }, { transparent: true, premultipliedAlpha: true, depthWrite: false }));
    this.mesh.frustumCulled = this.mesh.visible = false;
    this.mesh.renderOrder = 5;
  }
  /** `strength` 0..1. */
  update(at: { x: number; y: number; z: number } | null, strength: number): void {
    this.mesh.visible = at !== null && strength > 0.01;
    if (!at) return;
    this.show.value = strength;
    // Never thinner than a few pixels.
    const wide = Math.max(1.5, Math.hypot(at.x - env.uCam.value.x, at.z - env.uCam.value.z) * 0.007);
    this.mesh.position.set(at.x, at.y - 1, at.z);
    this.mesh.scale.set(wide, HIGH, wide);
  }
}
