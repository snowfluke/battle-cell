import * as THREE from "three";
import { inFrame, smooth, track, type BiteFrame } from "./frame.ts";
import { filmShader } from "./light.ts";

/**
 * The mosquito, posed from the parts in mosquito.glb (millimetres). Everything is a function of the film's time: the flight
 * in, the feet finding the skin, probing, and the sheath buckling back while the needle goes in.
 */

/** Layer of everything that throws a shadow in the film. */
export const CASTS = 1;
const SHEATH = 1.9;

const VERT = /* glsl */ `
in vec4 tint; uniform float uSwell;
out vec3 vW; out vec3 vN; out vec4 vTint; out vec3 vLocal;
void main() {
  vec3 p = position; vec4 c = tint;
  if (uSwell > 0.0) {
    // The belly fills and reddens from below, the plates on top are pushed apart.
    float u = clamp(-p.z / 2.7, 0.0, 1.0);
    float fat = sin(clamp(u * 1.15, 0.0, 1.0) * 3.14159);
    p.xy *= 1.0 + uSwell * 0.85 * fat;
    p.y -= uSwell * 0.12 * fat;
    c.rgb = mix(c.rgb, vec3(0.30, 0.018, 0.012), uSwell * fat * smoothstep(0.35, -0.6, position.y * 3.0) * 0.9);
  }
  vTint = c; vLocal = position;
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz; vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FRAG = /* glsl */ `
uniform float uFade;
in vec3 vW; in vec3 vN; in vec4 vTint; in vec3 vLocal; out vec4 frag;
void main() {
  vec3 v = normalize(cameraPosition - vW);
  vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
  if (!gl_FrontFacing) n = -n;
  float px = length(fwidth(vW));
  vec3 albedo = vTint.rgb;
  float kind = vTint.a;
  bool eye = kind > 0.88 && kind < 0.93;
  bool silver = kind > 0.75 && kind <= 0.88;
  // Overlapping scales and fine down, once the lens is close enough to tell them apart.
  float fine = 1.0 - smoothstep(0.006, 0.03, px);
  if (fine > 0.0 && !eye) {
    float g = vnoise3(vW * vec3(55.0, 55.0, 30.0));
    albedo *= 1.0 + (g - 0.5) * 0.9 * fine;
    n = normalize(n + (vec3(vnoise3(vW * 41.0), vnoise3(vW * 41.0 + 5.0), vnoise3(vW * 41.0 + 11.0)) - 0.5) * 0.55 * fine);
  }
  float shade = shadowAt(vW, n);
  float nl = dot(n, uSun);
  float wrap = clamp((nl + 0.35) / 1.35, 0.0, 1.0);
  vec3 c = albedo * (SUN_COL * wrap * (0.2 + 0.8 * shade) + ambient(n) * 1.15);
  vec3 h = normalize(uSun + v);
  float nh = max(dot(n, h), 0.0);
  float nv = clamp(dot(n, v), 0.0, 1.0);
  if (eye) {
    // Faceted and glassy, with a green sheen at grazing angles.
    vec3 r = reflect(-v, n);
    vec3 sky = mix(vec3(0.07, 0.08, 0.04), vec3(0.45, 0.50, 0.75), smoothstep(-0.3, 0.6, r.y));
    float facet = 1.0 - smoothstep(0.009, 0.03, px);
    vec2 f = cells2(vec2(atan(vLocal.y + 0.02, vLocal.z - 0.87), vLocal.x * 4.0 + atan(vLocal.y, vLocal.x)) * 26.0);
    albedo *= 1.0 + facet * (0.9 - f.x * 1.8);
    c = albedo * (SUN_COL * wrap + ambient(n)) + sky * (0.03 + 0.22 * pow(1.0 - nv, 3.0)) + vec3(0.006, 0.045, 0.035) * pow(1.0 - nv, 1.5);
    c += SUN_COL * (pow(nh, 160.0) * 0.9 + pow(nh, 18.0) * 0.05) * shade;
  } else {
    c += SUN_COL * pow(nh, silver ? 14.0 : 30.0) * (silver ? 0.30 : 0.05) * shade;
    c += vec3(1.0, 0.86, 0.66) * pow(1.0 - nv, 2.5) * 0.085 * (0.4 + 0.6 * shade);
  }
  c += BACK_COL * backRim(n, v) * 0.34;
  frag = vec4(c, uFade);
}`;

const WING_FRAG = /* glsl */ `
uniform float uFade;
in vec3 vW; in vec3 vN; in vec4 vTint; in vec3 vLocal; out vec4 frag;
void main() {
  vec3 v = normalize(cameraPosition - vW);
  // A few fringe scales have no usable normal.
  vec3 n = normalize(vN + vec3(0.0, 1e-4, 0.0));
  if (dot(n, v) < 0.0) n = -n;
  float nv = clamp(dot(n, v), 0.0, 1.0);
  float nh = max(dot(n, normalize(uSun + v)), 0.0);
  float diffuse = abs(dot(n, uSun)) * 0.7 + 0.3;
  if (vTint.a > 0.5) { frag = vec4(vTint.rgb * (SUN_COL * diffuse + ambient(n)) + vec3(0.05, 0.04, 0.03) * pow(nh, 20.0), uFade); return; }
  // Thin film: the colours drift with the angle and along the wing.
  float band = nv * 7.0 + vLocal.z * 1.7 + vnoise(vLocal.xz * 5.0) * 1.5;
  vec3 film = 0.5 + 0.5 * cos(6.28318 * (band * 0.45 + vec3(0.0, 0.33, 0.67)));
  float sheen = pow(nh, 14.0) + pow(1.0 - nv, 3.0) * 0.5;
  // The membrane is stippled with tiny scales.
  float grain = vnoise(vLocal.xz * 90.0);
  vec3 c = vTint.rgb * (SUN_COL * diffuse * 0.6 + ambient(n)) * (0.8 + 0.4 * grain) + film * sheen * 0.55;
  frag = vec4(c, clamp(vTint.a * 0.8 + sheen * 0.35 + (1.0 - nv) * 0.12, 0.0, 0.8) * uFade);
}`;

type Part = THREE.BufferGeometry;
const PAIRS = ["fore", "mid", "hind"] as const;
type Pair = (typeof PAIRS)[number];
const SEGMENTS = ["coxa", "trochanter", "femur", "tibia", "tarsus1", "tarsus2", "tarsus3", "tarsus4", "tarsus5"] as const;
const LENGTHS: Record<Pair, number[]> = {
  fore: [0.35, 0.15, 1.8, 1.9, 1.1, 0.5, 0.35, 0.2, 0.2],
  mid: [0.35, 0.15, 1.9, 2.0, 1.3, 0.6, 0.4, 0.25, 0.2],
  hind: [0.35, 0.15, 2.1, 2.3, 1.8, 0.8, 0.6, 0.4, 0.25],
};
/** Where the legs leave the body and which way they set off, for the left side, in the body's own axes. */
const HIP: Record<Pair, { root: [number, number, number]; coxa: [number, number, number]; next: [number, number, number] }> = {
  fore: { root: [0.16, -0.34, 0.36], coxa: [0.45, -0.75, 0.5], next: [0.7, -0.15, 0.7] },
  mid: { root: [0.2, -0.42, 0.02], coxa: [0.75, -0.66, 0], next: [1, -0.1, 0] },
  hind: { root: [0.18, -0.38, -0.3], coxa: [0.6, -0.6, -0.52], next: [0.55, 0.05, -0.83] },
};
/** In flight the legs trail: ankle and foot, body axes. */
const DANGLE: Record<Pair, [[number, number, number], [number, number, number]]> = {
  fore: [[0.8, -0.9, 1.7], [1.0, -2.1, 2.9]],
  mid: [[1.7, -1.3, 0.3], [2.3, -2.9, -0.5]],
  hind: [[1.2, 0.0, -2.8], [1.6, -0.2, -5.6]],
};
/** Where the feet come down: along the arm, and out from the body's middle line (mm). The hind pair is held up. */
const STANCE: Record<"fore" | "mid", [number, number]> = { fore: [1.25, 2.3], mid: [-2.1, 3.5] };

interface Leg {
  pair: Pair;
  side: 1 | -1;
  /** Foot on the skin, film coordinates; null for a leg that stays in the air. */
  planted: THREE.Vector3 | null;
}

const NECK = new THREE.Vector3(0, 0, 0.62);
/** The root of the proboscis, from the neck. */
const MOUTH = new THREE.Vector3(0, -0.13, 0.48);

export class Mosquito {
  readonly group = new THREE.Group();
  /** From the needle's mark on the skin up towards the head, length 1. */
  readonly needleUp: THREE.Vector3;
  private readonly body = new THREE.Group();
  private readonly head: THREE.Mesh;
  private readonly abdomen: THREE.Mesh;
  private readonly wings: { mesh: THREE.Mesh; side: 1 | -1; ghost: number; material: THREE.ShaderMaterial }[] = [];
  private readonly sheath: { mesh: THREE.Mesh; rest: Float32Array; restN: Float32Array; material: THREE.ShaderMaterial };
  private readonly needle: { mesh: THREE.Mesh; rest: Float32Array; restN: Float32Array };
  private readonly legs: Leg[] = [];
  private readonly legMesh: THREE.Mesh;
  private readonly legSource = new Map<string, Part>();
  private readonly basis = new THREE.Quaternion();
  private readonly flight: ((t: number) => number)[];

  constructor(model: THREE.Object3D, private readonly f: BiteFrame, heightAt: (x: number, z: number) => number) {
    const part = (name: string): Part => {
      const mesh = model.getObjectByName(name);
      if (!(mesh instanceof THREE.Mesh)) throw new Error(`mosquito.glb has no part "${name}"`);
      const g = mesh.geometry as THREE.BufferGeometry;
      g.setAttribute("tint", g.getAttribute("color"));
      return g;
    };
    const material = (swell = 0) => filmShader(VERT, FRAG, { uSwell: { value: swell }, uFade: { value: 1 } }, { side: THREE.DoubleSide });
    const skinned = material();
    const mesh = (g: Part, m: THREE.ShaderMaterial = skinned, into: THREE.Object3D = this.body) => {
      const out = new THREE.Mesh(g, m);
      out.frustumCulled = false;
      out.layers.enable(CASTS);
      into.add(out);
      return out;
    };

    mesh(part("thorax"));
    this.head = mesh(part("head"));
    this.head.position.copy(NECK);
    this.abdomen = mesh(part("abdomen"), material());
    this.abdomen.position.set(0, 0.04, -0.5);

    const left = part("wing");
    const right = left.clone().scale(-1, 1, 1);
    const order = right.getIndex();
    if (!order) throw new Error("The wing has no index");
    for (let i = 0; i < order.count; i += 3) {
      const b = order.getX(i + 1);
      order.setX(i + 1, order.getX(i + 2));
      order.setX(i + 2, b);
    }
    right.setAttribute("tint", right.getAttribute("color"));
    for (const side of [1, -1] as const) {
      for (let ghost = 0; ghost < 3; ghost++) {
        const m = filmShader(VERT, WING_FRAG, { uSwell: { value: 0 }, uFade: { value: 1 } }, { side: THREE.DoubleSide, transparent: true });
        const wing = new THREE.Mesh(side > 0 ? left : right, m);
        wing.frustumCulled = false;
        wing.renderOrder = 4;
        this.body.add(wing);
        this.wings.push({ mesh: wing, side, ghost, material: m });
      }
    }
    this.group.add(this.body);

    // The two halves of the proboscis are bent here, in the film's own space.
    const bendable = (name: string, m: THREE.ShaderMaterial) => {
      const g = part(name).clone();
      const rest = Float32Array.from(g.getAttribute("position").array);
      const normals = g.getAttribute("normal");
      const restN = new Float32Array(normals.count * 3);
      for (let i = 0; i < normals.count; i++) restN.set([normals.getX(i), normals.getY(i), normals.getZ(i)], i * 3);
      g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(rest), 3));
      g.setAttribute("normal", new THREE.BufferAttribute(Float32Array.from(restN), 3));
      g.setAttribute("tint", g.getAttribute("color"));
      return { mesh: mesh(g, m, this.group), rest, restN, material: m };
    };
    this.sheath = bendable("sheath", Object.assign(material(), { transparent: true }));
    this.needle = bendable("needle", skinned);

    // All six legs in one mesh, rewritten each frame.
    let verts = 0;
    let indices = 0;
    for (const pair of PAIRS) {
      for (const s of SEGMENTS) {
        const g = part(`${pair}_${s}`);
        this.legSource.set(`${pair}_${s}`, g);
        verts += g.getAttribute("position").count * 2;
        indices += (g.getIndex()?.count ?? 0) * 2;
      }
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute("position", new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
    merged.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
    const tint = new Float32Array(verts * 4);
    const index = new Uint32Array(indices);
    let v = 0;
    let k = 0;
    for (const side of [1, -1] as const) {
      for (const pair of PAIRS) {
        for (const s of SEGMENTS) {
          const g = this.legSource.get(`${pair}_${s}`)!;
          const c = g.getAttribute("color");
          for (let i = 0; i < c.count; i++) tint.set([c.getX(i), c.getY(i), c.getZ(i), c.getW(i)], (v + i) * 4);
          const ix = g.getIndex()!;
          for (let i = 0; i < ix.count; i++) index[k++] = ix.getX(i) + v;
          v += c.count;
        }
        let planted: THREE.Vector3 | null = null;
        if (pair !== "hind") {
          const [along, out] = STANCE[pair];
          // The mosquito's left is towards the lens, which is -z of the frame.
          const x = along + side * 0.18;
          const z = -side * out;
          planted = inFrame(f, x, heightAt(x, z) + 0.02, z);
        }
        this.legs.push({ pair, side, planted });
      }
    }
    merged.setAttribute("tint", new THREE.BufferAttribute(tint, 4));
    merged.setIndex(new THREE.BufferAttribute(index, 1));
    this.legMesh = mesh(merged, skinned, this.group);

    this.basis.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(f.n, f.x), f.n, f.x));
    this.needleUp = inFrame(f, -0.24, 0.97, 0).normalize();

    // Flight: time, then along the arm, above it, and across it (negative is towards the lens).
    const way: [number, number, number, number][] = [
      [0, -420, 330, -200], [1.8, -190, 190, -150], [3.0, 45, 85, -70], [4.2, -32, 34, -8], [5.0, 8, 15, -7], [5.75, -4.2, 6.4, -1.4], [6.42, 0, 0, 0],
    ];
    this.flight = [1, 2, 3].map((k) => track(way.map((w) => [w[0], w[k]])));
  }

  private rootLocal(headPitch: number, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(MOUTH).applyAxisAngle(X, headPitch).add(NECK);
  }

  /** `span` is how many millimetres fit in the picture: very close, the body is out of frame and the sheath thins away. */
  update(t: number, span: number): void {
    const f = this.f;
    this.group.visible = span > 0.14;
    if (!this.group.visible) return;
    const land = smooth(5.75, 6.45, t);
    const settle = smooth(6.35, 6.9, t);

    // Probing about once a second, then the needle goes in with a fast, small push and pull.
    let dip = 0;
    for (const at of [7.0, 8.0, 9.0]) dip += 0.11 * smooth(at - 0.14, at, t) * (1 - smooth(at + 0.05, at + 0.32, t));
    const depth = 0.62 * smooth(10.2, 11.9, t);
    const saw = smooth(10.25, 10.45, t) * (1 - smooth(11.5, 11.9, t));
    const push = 0.014 * Math.sin(t * Math.PI * 2 * 15) * saw;
    const wag = 0.035 * Math.sin(t * Math.PI * 2 * 7.3) * saw;

    // Where the point of the proboscis rests: two places that fail, then the mark.
    const hop = (a: number, b: number) => smooth(a, b, t);
    const first = 1 - hop(7.45, 7.75);
    const second = hop(7.45, 7.75) * (1 - hop(8.45, 8.75));
    const lift = 0.5 * (1 - smooth(6.6, 6.98, t)) + 0.13 * (Math.sin(Math.PI * hop(7.45, 7.75)) + Math.sin(Math.PI * hop(8.45, 8.75)));
    const skin = inFrame(f, 0.24 * first - 0.1 * second, 0.022 + lift, 0.1 * first - 0.22 * second);

    const headPitch = 0.34 * land + wag * 2;
    const bodyPitch = 0.07 + 0.22 * land + 0.06 * smooth(10.2, 11.9, t);
    const jitter = 1 - smooth(5.2, 6.4, t);
    const wobble = (a: number, b: number) => Math.sin(t * a + b) * 0.6 + Math.sin(t * a * 2.31 + b * 1.7) * 0.4;

    // Flying, the heading follows the path; landed, it faces the wrist.
    const at = (k: number, when: number) => this.flight[k](when);
    const vx = at(0, t + 0.05) - at(0, t - 0.05);
    const vz = at(2, t + 0.05) - at(2, t - 0.05);
    const heading = Math.atan2(-vz, Math.abs(vx) + 1e-6) * (vx < 0 ? -0.6 : 0.6) * (1 - smooth(4.9, 6.1, t));
    this.body.quaternion.copy(this.basis)
      .multiply(tmpQ.setFromAxisAngle(Y, heading + wag * 0.6))
      .multiply(tmpQ.setFromAxisAngle(X, bodyPitch))
      .multiply(tmpQ.setFromAxisAngle(Z, 0.1 * jitter * wobble(5.1, 2)));
    // At rest the mouth is one proboscis length up the needle's line from the mark.
    const mouth = this.rootLocal(0.34, v0).applyQuaternion(tmpQ.copy(this.basis).multiply(tmpQ2.setFromAxisAngle(X, 0.29)));
    const rest = v1.copy(this.needleUp).multiplyScalar(SHEATH - depth - push - dip).sub(mouth);
    inFrame(f, at(0, t), at(1, t), at(2, t), this.body.position).add(rest);
    this.body.position.addScaledVector(f.n, jitter * wobble(7.7, 0) * 1.3).addScaledVector(f.x, jitter * wobble(6.3, 1) * 1.5).addScaledVector(f.z, jitter * wobble(8.9, 3) * 1.2);
    this.body.updateMatrixWorld(true);
    this.head.rotation.x = headPitch;
    this.abdomen.rotation.x = 0.1 - 0.2 * settle + 0.03 * Math.sin(t * 9) * settle;

    const fold = smooth(6.42, 6.95, t);
    for (const w of this.wings) {
      const flying = fold < 1;
      w.mesh.visible = flying ? true : w.ghost === 0;
      // Three faint copies spread over the stroke stand in for the blur of 500 beats a second.
      const beat = Math.sin(t * 47 + w.ghost * 2.1) * 0.35 + (w.ghost - 1) * 0.55;
      const out = -w.side * (Math.PI / 2 - 0.2);
      const rest = w.side * 0.075;
      w.mesh.rotation.set(0.045 * fold, out * (1 - fold) + rest * fold, w.side * beat * (1 - fold), "ZYX");
      w.mesh.position.set(w.side * (0.21 - 0.08 * fold), 0.37 + (w.side > 0 ? 0.035 : 0.015) * fold, -0.02 - 0.16 * fold);
      w.material.uniforms.uFade.value = fold < 1 ? 0.34 + 0.66 * fold * (w.ghost === 0 ? 1 : 0) : 1;
    }

    this.poseLegs(land, jitter * wobble(11, 4));
    this.poseProboscis(t, headPitch, skin, depth + push, span);
  }

  private poseLegs(land: number, swing: number): void {
    const merged = this.legMesh.geometry;
    const position = merged.getAttribute("position") as THREE.BufferAttribute;
    const normal = merged.getAttribute("normal") as THREE.BufferAttribute;
    const P = position.array as Float32Array;
    const N = normal.array as Float32Array;
    const up = this.f.n;
    const world = (p: [number, number, number], side: number, out: THREE.Vector3) => out.set(p[0] * side, p[1], p[2]).applyQuaternion(this.body.quaternion).add(this.body.position);
    let v = 0;
    for (const leg of this.legs) {
      const h = HIP[leg.pair];
      const lengths = LENGTHS[leg.pair];
      const [root, hipA, hipB, knee, ankle] = joints;
      world(h.root, leg.side, root);
      hipA.set(h.coxa[0] * leg.side, h.coxa[1], h.coxa[2]).normalize().multiplyScalar(lengths[0]).applyQuaternion(this.body.quaternion).add(root);
      hipB.set(h.next[0] * leg.side, h.next[1], h.next[2]).normalize().multiplyScalar(lengths[1]).applyQuaternion(this.body.quaternion).add(hipA);

      world(DANGLE[leg.pair][0], leg.side, ankle).addScaledVector(up, swing * 0.25);
      world(DANGLE[leg.pair][1], leg.side, foot).addScaledVector(up, swing * 0.4);
      const reach = lengths.slice(4).reduce((a, b) => a + b, 0);
      if (leg.planted) {
        // The tarsus lies along the skin; the ankle stands off it, back towards the body.
        back.subVectors(hipB, leg.planted);
        back.addScaledVector(up, -back.dot(up)).normalize();
        foot.lerp(leg.planted, land);
        standing.copy(leg.planted).addScaledVector(back, reach * 0.62).addScaledVector(up, reach * 0.3);
        ankle.lerp(standing, land);
      } else {
        // Hind legs curl up and back over the body.
        world([1.5, 0.75, -2.5], leg.side, standing);
        ankle.lerp(standing, land);
        world([2.3, 2.6 + swing * 0.1, -3.9], leg.side, standing);
        foot.lerp(standing, land);
      }

      // Knee: two bones between the hip and the ankle, bent upwards and out.
      const a = lengths[2];
      const b = lengths[3];
      along.subVectors(ankle, hipB);
      const d = Math.min(along.length(), (a + b) * 0.999);
      along.normalize();
      ankle.copy(hipB).addScaledVector(along, d);
      pole.copy(up).addScaledVector(out.subVectors(hipB, this.body.position).normalize(), 0.45);
      pole.addScaledVector(along, -pole.dot(along)).normalize();
      const x = (a * a - b * b + d * d) / (2 * d);
      knee.copy(hipB).addScaledVector(along, x).addScaledVector(pole, Math.sqrt(Math.max(0, a * a - x * x)));

      // The five small joints follow a curve that comes down and runs flat to the claws.
      control.lerpVectors(ankle, foot, 0.42);
      if (leg.planted) control.addScaledVector(up, (leg.planted.dot(up) + 0.04 - control.dot(up)) * land);
      else control.addScaledVector(up, 0.5 * land);
      let done = 0;
      for (let i = 0; i < 5; i++) {
        done += lengths[4 + i];
        const s = done / reach;
        joints[5 + i].set(0, 0, 0).addScaledVector(ankle, (1 - s) * (1 - s)).addScaledVector(control, 2 * s * (1 - s)).addScaledVector(foot, s * s);
      }

      for (let s = 0; s < SEGMENTS.length; s++) {
        const from = joints[s];
        const to = joints[s + 1];
        const g = this.legSource.get(`${leg.pair}_${SEGMENTS[s]}`)!;
        const src = g.getAttribute("position");
        const srcN = g.getAttribute("normal");
        dz.subVectors(to, from);
        const scale = dz.length() / lengths[s];
        dz.normalize();
        dy.copy(up).addScaledVector(dz, -up.dot(dz)).normalize();
        dx.crossVectors(dy, dz);
        for (let i = 0; i < src.count; i++, v++) {
          const px = src.getX(i);
          const py = src.getY(i);
          const pz = src.getZ(i) * scale;
          P[v * 3] = from.x + dx.x * px + dy.x * py + dz.x * pz;
          P[v * 3 + 1] = from.y + dx.y * px + dy.y * py + dz.y * pz;
          P[v * 3 + 2] = from.z + dx.z * px + dy.z * py + dz.z * pz;
          const nx = srcN.getX(i);
          const ny = srcN.getY(i);
          const nz = srcN.getZ(i) / scale;
          N[v * 3] = dx.x * nx + dy.x * ny + dz.x * nz;
          N[v * 3 + 1] = dx.y * nx + dy.y * ny + dz.y * nz;
          N[v * 3 + 2] = dx.z * nx + dy.z * ny + dz.z * nz;
        }
      }
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
  }

  private poseProboscis(t: number, headPitch: number, skin: THREE.Vector3, depth: number, span: number): void {
    const root = this.rootLocal(headPitch, mouthAt).applyQuaternion(this.body.quaternion).add(this.body.position);
    // While it flies, the proboscis just points ahead and down.
    const carried = v0.set(0, -0.55, 0.84).normalize().applyQuaternion(this.body.quaternion).multiplyScalar(SHEATH).add(root);
    const tip = carried.lerp(skin, smooth(5.9, 6.6, t));
    const chord = tip.distanceTo(root);
    const along = chordDir.subVectors(tip, root).normalize();
    // The sheath cannot shorten, so it bows back towards the legs, in a loop that starts near the head.
    const bow = bowDir.copy(this.f.x).negate();
    bow.addScaledVector(along, -bow.dot(along)).normalize();
    const curve = (amount: number): number => {
      for (let i = 0; i <= STEPS; i++) {
        const u = i / STEPS;
        const out = amount * Math.sin(Math.PI * u ** 0.8) ** 1.25;
        points[i].lerpVectors(root, tip, u).addScaledVector(bow, out);
        length[i] = i === 0 ? 0 : length[i - 1] + points[i].distanceTo(points[i - 1]);
      }
      return length[STEPS];
    };
    let amount = 0;
    if (chord < SHEATH - 1e-4) {
      let lo = 0;
      let hi = 1.6;
      for (let i = 0; i < 18; i++) {
        amount = (lo + hi) / 2;
        if (curve(amount) > SHEATH) hi = amount;
        else lo = amount;
      }
    }
    curve(amount);
    const total = length[STEPS];
    const plane = planeDir.crossVectors(along, bow).normalize();

    const bend = (part: { mesh: THREE.Mesh; rest: Float32Array; restN: Float32Array }, frame: (z: number, at: THREE.Vector3, tangent: THREE.Vector3) => void) => {
      const position = part.mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
      const normal = part.mesh.geometry.getAttribute("normal") as THREE.BufferAttribute;
      const P = position.array as Float32Array;
      const N = normal.array as Float32Array;
      for (let i = 0; i < position.count; i++) {
        frame(part.rest[i * 3 + 2], control, dz);
        dx.crossVectors(plane, dz).normalize();
        dy.crossVectors(dz, dx);
        const px = part.rest[i * 3];
        const py = part.rest[i * 3 + 1];
        P[i * 3] = control.x + dx.x * px + dy.x * py;
        P[i * 3 + 1] = control.y + dx.y * px + dy.y * py;
        P[i * 3 + 2] = control.z + dx.z * px + dy.z * py;
        const nx = part.restN[i * 3];
        const ny = part.restN[i * 3 + 1];
        const nz = part.restN[i * 3 + 2];
        N[i * 3] = dx.x * nx + dy.x * ny + dz.x * nz;
        N[i * 3 + 1] = dx.y * nx + dy.y * ny + dz.y * nz;
        N[i * 3 + 2] = dx.z * nx + dy.z * ny + dz.z * nz;
      }
      position.needsUpdate = true;
      normal.needsUpdate = true;
    };
    bend(this.sheath, (z, at, tangent) => {
      const want = (Math.min(SHEATH, Math.max(0, z)) / SHEATH) * total;
      let i = 1;
      while (i < STEPS && length[i] < want) i++;
      const k = (want - length[i - 1]) / (length[i] - length[i - 1] || 1);
      at.lerpVectors(points[i - 1], points[i], k);
      tangent.subVectors(points[i], points[i - 1]).normalize();
    });
    // The needle runs straight from the mouth, through the guiding tip of the sheath, into the skin.
    const end = endAt.copy(tip).addScaledVector(along, depth * smooth(10.2, 10.3, t) + 0.02);
    const run = end.distanceTo(root);
    bend(this.needle, (z, at, tangent) => {
      at.lerpVectors(root, end, Math.max(0, z) / SHEATH);
      tangent.subVectors(end, root).divideScalar(run);
    });
    const fade = smooth(0.3, 0.75, span);
    this.sheath.material.uniforms.uFade.value = fade;
    // Once it is mostly gone it must not hide the needle behind it.
    this.sheath.material.depthWrite = fade > 0.6;
    this.sheath.mesh.visible = fade > 0.02;
    this.needle.mesh.visible = span > 0.6;
    this.body.visible = span > 0.55;
    this.legMesh.visible = span > 0.55;
  }
}

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
/** Scratch space, so posing allocates nothing each frame. */
const STEPS = 48;
const points = Array.from({ length: STEPS + 1 }, () => new THREE.Vector3());
const length = new Float32Array(STEPS + 1);
const joints = Array.from({ length: 10 }, () => new THREE.Vector3());
const mouthAt = new THREE.Vector3();
const chordDir = new THREE.Vector3();
const bowDir = new THREE.Vector3();
const planeDir = new THREE.Vector3();
const endAt = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();
const v0 = new THREE.Vector3();
const v1 = new THREE.Vector3();
const foot = new THREE.Vector3();
const back = new THREE.Vector3();
const standing = new THREE.Vector3();
const along = new THREE.Vector3();
const pole = new THREE.Vector3();
const out = new THREE.Vector3();
const control = new THREE.Vector3();
const dx = new THREE.Vector3();
const dy = new THREE.Vector3();
const dz = new THREE.Vector3();
