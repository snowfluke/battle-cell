import * as THREE from "three";
import { ITEM_KINDS, type ItemKind } from "../../shared/items.ts";
import { smoothstep } from "../../shared/math.ts";
import type { ItemState } from "../state.ts";
import type { Models } from "./models.ts";
import { env, lin, shader } from "./shaders.ts";

/** Everything to pick up: the real thing, in the same golden bubble every time. Without the bubble it is of no use to this player right now. */

const BUBBLE = 1.25;
const CAPACITY = 60;
const GOLD = "#ffc21a";

const THING_VERT = /* glsl */ `
in vec3 paint; out vec3 vWorld; out vec3 vN; out vec3 vColor;
void main() {
  mat4 M = modelMatrix * instanceMatrix;
  vec4 w = M * vec4(position, 1.0);
  vWorld = w.xyz; vN = normalize(mat3(M) * normal); vColor = paint;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// Lit mostly from the viewer and never dark, so the colour that tells it apart survives any place.
const THING_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vColor; out vec4 frag;
void main() {
  vec3 toEye = uCam - vWorld; float dist = length(toEye); vec3 V = toEye / dist;
  vec3 N = normalize(vN);
  float ndv = max(dot(N, V), 0.0);
  float key = 0.5 + 0.5 * dot(N, uKey);
  vec3 col = vColor * (0.24 + 0.42 * key + 0.5 * ndv);
  col *= mix(0.55, 1.0, smoothstep(0.0, 0.45, ndv));
  col += vec3(1.0) * pow(max(dot(N, normalize(uKey + V)), 0.0), 44.0) * 0.45;
  col = mix(col, haze(-V), hazeAt(dist) * 0.3);
  frag = vec4(tone(col), 1.0);
}`;

const BUBBLE_VERT = /* glsl */ `
out vec3 vWorld; out vec3 vN; out vec3 vObj;
void main() {
  mat4 M = modelMatrix * instanceMatrix;
  vec4 w = M * vec4(position, 1.0);
  vWorld = w.xyz; vN = normalize(mat3(M) * position); vObj = position;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// The far side is a dim amber bowl that sets the thing off; the near side is the bright golden skin.
const BUBBLE_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vObj; uniform vec3 uGold; out vec4 frag;
void main() {
  vec3 toEye = uCam - vWorld; float dist = length(toEye); vec3 V = toEye / dist;
  vec3 N = normalize(vN);
  float clear = 1.0 - hazeAt(dist) * 0.25;
#ifdef BACK
  float ndv = max(dot(-N, V), 0.0);
  float a = 0.56 * smoothstep(0.0, 0.5, ndv) * clear;
  frag = vec4(tone(uGold * 0.035 + vec3(0.012, 0.004, 0.0)) * a, a);
#else
  float ndv = max(dot(N, V), 0.0);
  float rim = pow(1.0 - ndv, 2.0);
  float line = smoothstep(0.58, 0.8, 1.0 - ndv);
  float a = clamp(rim * 0.7 + line * 0.6 + 0.03, 0.0, 1.0) * clear;
  // Brighter above than below, so it reads as a ball and not as a drawn circle.
  vec3 col = uGold * (0.62 + 0.38 * (0.5 + 0.5 * dot(N, uKey)) + 0.3 * line);
  vec3 H = normalize(uKey + V);
  float shine = pow(max(dot(N, H), 0.0), 60.0) * 0.9 + pow(max(dot(N, normalize(vec3(-0.7, -0.5, 0.3) + V)), 0.0), 30.0) * 0.3;
  frag = vec4(tone(col) * a + vec3(1.0, 0.93, 0.7) * shine * clear, a);
#endif
}`;

const CLEAR: Partial<THREE.ShaderMaterialParameters> = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
};

const matrix = new THREE.Matrix4();
const at = new THREE.Vector3();
const size = new THREE.Vector3();
const facing = new THREE.Quaternion();
const sway = new THREE.Quaternion();
const euler = new THREE.Euler(0, 0, 0, "YXZ");

export class ItemsView {
  readonly group = new THREE.Group();
  private readonly things = new Map<ItemKind, THREE.InstancedMesh>();
  private readonly bubbles: THREE.InstancedMesh[];

  constructor(models: Models) {
    const material = shader(THING_VERT, THING_FRAG);
    const instanced = (geometry: THREE.BufferGeometry, m: THREE.Material, order: number) => {
      const mesh = new THREE.InstancedMesh(geometry, m, CAPACITY);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      mesh.visible = false;
      mesh.count = 0;
      this.group.add(mesh);
      return mesh;
    };
    for (const kind of ITEM_KINDS) this.things.set(kind, instanced(models.geometry(kind), material, 0));
    const ball = new THREE.IcosahedronGeometry(BUBBLE, 4);
    const gold = { uGold: { value: lin(GOLD) } };
    this.bubbles = [
      instanced(ball, shader(BUBBLE_VERT, BUBBLE_FRAG, gold, { ...CLEAR, side: THREE.BackSide, defines: { BACK: 1 } }), 3),
      instanced(ball, shader(BUBBLE_VERT, BUBBLE_FRAG, gold, CLEAR), 4),
    ];
  }

  /** The bob and the turn run on the shared shader clock. */
  update(list: ItemState[], _now: number): void {
    const t = env.uTime.value;
    const cam = env.uCam.value;
    for (const mesh of this.things.values()) mesh.count = 0;
    let n = 0;
    for (const item of list) {
      if (n >= CAPACITY) break;
      const thing = this.things.get(item.kind) as THREE.InstancedMesh;
      const y = item.y + Math.sin(t * 1.7 + item.id * 1.3) * 0.24;
      const dx = cam.x - item.x;
      const dy = cam.y - y;
      const dz = cam.z - item.z;
      const far = Math.hypot(dx, dy, dz);
      // Right before the lens one would fill the picture.
      const scale = (item.useful ? 1 + 0.45 * smoothstep(25, 80, far) : 0.6) * smoothstep(4.5, 11, far);
      at.set(item.x, y, item.z);
      size.setScalar(scale);
      // What is inside keeps its face to the viewer and only rocks, or a flat thing would vanish edge-on.
      facing.setFromEuler(euler.set(-Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(dx, dz), 0));
      sway.setFromEuler(euler.set(0, Math.sin(t * 0.9 + item.id) * 0.5, Math.sin(t * 0.6 + item.id * 2.1) * 0.14));
      thing.setMatrixAt(thing.count++, matrix.compose(at, facing.multiply(sway), size));
      if (!item.useful) continue;
      facing.setFromEuler(euler.set(0.25, t * 0.5 + item.id, 0));
      matrix.compose(at, facing, size);
      for (const bubble of this.bubbles) bubble.setMatrixAt(n, matrix);
      n++;
    }
    for (const bubble of this.bubbles) bubble.count = n;
    for (const mesh of [...this.things.values(), ...this.bubbles]) {
      mesh.visible = mesh.count > 0;
      if (mesh.count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (!(o instanceof THREE.InstancedMesh)) return;
      (o.material as THREE.Material).dispose();
      o.dispose();
    });
    this.bubbles[0].geometry.dispose();
  }
}
