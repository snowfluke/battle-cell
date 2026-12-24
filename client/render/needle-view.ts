import * as THREE from "three";
import type { V3 } from "../../shared/math.ts";
import { lin, shader } from "./shaders.ts";

/**
 * The mosquito's needle (fascicle), at true width. The film draws the same shape, so the needle that pierces the skin on
 * screen is the one the players ride.
 */

/** Outside radius in game units: 28 units = 34 micrometres. */
export const NEEDLE_RADIUS = 14;
/** Shape of the tip, in outside radii. */
const TAPER = 40 / NEEDLE_RADIUS;
const BEVEL = 1.9;
const TIP = 0.26;
const INNER = 0.64;

/** What a vertex of the needle belongs to. */
export const NEEDLE_PART = { outer: 0, inner: 1, rim: 2, tooth: 3 } as const;

/** Outside radius at height y above the tip, both in outside radii. */
export function needleRadius(y: number): number {
  return y >= TAPER ? 1 : TIP + (1 - TIP) * Math.sin((Math.max(0, y) / TAPER) * Math.PI * 0.5) ** 0.85;
}

/**
 * A needle of outside radius 1 with its point at the origin, running up +y. The slanted mouth faces +x.
 * Attributes: position, normal, `part` (NEEDLE_PART) and `seam` (1 along the joints between the six blades).
 */
export function makeNeedleGeometry(length: number, sides = 40, rows = 34): THREE.BufferGeometry {
  const position: number[] = [];
  const part: number[] = [];
  const seam: number[] = [];
  const index: number[] = [];
  const vert = (x: number, y: number, z: number, p: number, s: number) => {
    position.push(x, y, z);
    part.push(p);
    seam.push(s);
    return position.length / 3 - 1;
  };
  /** Where the wall starts at angle a: high on the side the mouth faces, at the very point on the other. */
  const lip = (a: number) => BEVEL * ((1 + Math.cos(a)) / 2) ** 1.5;
  const ring = (a: number, y: number, wall: number) => {
    // Six blades lie side by side: a shallow groove at each joint.
    const groove = Math.max(0, Math.cos(a * 6)) ** 8;
    const r = needleRadius(y) * wall * (1 - 0.045 * groove);
    return { x: Math.cos(a) * r, z: Math.sin(a) * r, groove };
  };
  const wall = (share: number, p: number, flip: boolean) => {
    const base = position.length / 3;
    for (let j = 0; j <= rows; j++) {
      const v = (j / rows) ** 2.4;
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        const y = lip(a) + (length - lip(a)) * v;
        const q = ring(a, y, share);
        vert(q.x, y, q.z, p, q.groove);
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < sides; i++) {
        const a = base + j * (sides + 1) + i;
        const b = a + sides + 1;
        if (flip) index.push(a, a + 1, b, a + 1, b + 1, b);
        else index.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  };
  wall(1, NEEDLE_PART.outer, false);
  wall(INNER, NEEDLE_PART.inner, true);
  // The rim of the mouth joins the two walls.
  const rim = position.length / 3;
  for (let i = 0; i <= sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    for (const share of [1, INNER]) {
      const q = ring(a, lip(a), share);
      vert(q.x, lip(a), q.z, NEEDLE_PART.rim, q.groove);
    }
  }
  for (let i = 0; i < sides; i++) {
    const a = rim + i * 2;
    index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  // Fine backward-pointing teeth on the two outer blades (maxillae), either side of the point.
  for (const side of [-1, 1]) {
    for (let k = 0; k < 24; k++) {
      const y = 0.14 + k * 0.118;
      const a = Math.PI + side * 1.12;
      const h = 0.075 * (1 - k / 32);
      const at = (da: number, dy: number, out: number) => {
        const r = needleRadius(y + dy) + out;
        return [Math.cos(a + da) * r, y + dy, Math.sin(a + da) * r] as const;
      };
      const corners = [at(-0.11, 0, -0.02), at(0.11, 0, -0.02), at(0, 0.09, -0.02), at(0, 0.12, h)];
      const ids = corners.map((c) => vert(c[0], c[1], c[2], NEEDLE_PART.tooth, 0));
      index.push(ids[0], ids[1], ids[3], ids[1], ids[2], ids[3], ids[2], ids[0], ids[3]);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("part", new THREE.Float32BufferAttribute(part, 1));
  geometry.setAttribute("seam", new THREE.Float32BufferAttribute(seam, 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

// ---------- The needle in the game ----------

const VERT = /* glsl */ `
uniform vec3 uCam; uniform vec3 uMe;
in float part; in float seam;
out vec3 vWorld; out vec3 vN; out vec3 vLocal; out float vPart; out float vSeam; flat out float vGhost;
// 1 for a point within the walls: from in there the needle would fill the whole picture.
float within(vec3 p) {
  vec3 axis = normalize(modelMatrix[1].xyz), d = p - modelMatrix[3].xyz;
  float h = dot(d, axis);
  return (1.0 - smoothstep(${NEEDLE_RADIUS.toFixed(1)}, ${(NEEDLE_RADIUS + 5).toFixed(1)}, length(d - axis * h))) * smoothstep(2.0, 10.0, h);
}
void main() {
  vLocal = position; vPart = part; vSeam = seam; vGhost = max(within(uCam), within(uMe));
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz; vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// Amber chitin: you can see through the middle of the wall, the edges are dense, and it shines where it is wet.
const FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vLocal; in float vPart; in float vSeam; flat in float vGhost;
out vec4 frag;
uniform vec3 uThin; uniform vec3 uThick;
void main() {
  partForPlayer(vWorld, 8.0);
  vec3 view = normalize(uCam - vWorld);
  vec3 n = normalize(vN);
  vec3 q = vWorld * 0.19;
  float grain = texture(uNoise, q * 0.11).a;
  n = normalize(n + (vec3(texture(uNoise, q * 0.13).g, texture(uNoise, q * 0.13 + 0.37).g, texture(uNoise, q * 0.13 + 0.71).g) - 0.5) * 0.22);
  if (!gl_FrontFacing) n = -n;
  float facing = abs(dot(n, view));
  float edge = pow(1.0 - min(facing, 1.0), 2.0);
  float lit = max(dot(n, uKey), 0.0) * 0.85 + 0.42 + 0.2 * max(n.y, 0.0);
  // Rings of the cuticle, finer towards the point.
  float y = vLocal.y / ${NEEDLE_RADIUS.toFixed(1)};
  float ringed = 0.93 + 0.07 * sin(y * 17.0 + grain * 3.0);
  vec3 c = mix(uThin, uThick, clamp(edge * 1.1 + vSeam * 0.75, 0.0, 1.0)) * lit * ringed * (0.86 + 0.28 * grain);
  if (vPart > 0.5 && vPart < 1.5) c *= 0.62;
  if (vPart > 1.5) c = mix(c, uThick * lit, 0.6);
  vec3 h = normalize(uKey + view);
  float spec = pow(max(dot(n, h), 0.0), 60.0);
  float rim = pow(1.0 - min(facing, 1.0), 3.5);
  c += vec3(1.0, 0.86, 0.66) * (spec * 0.8 + rim * 0.22 * (0.4 + 0.6 * max(n.y, 0.0)));
  float alpha = clamp(0.5 + edge * 0.5 + vSeam * 0.3 + spec, 0.0, 0.97);
  if (vPart > 2.5) alpha = 0.95;
  if (!gl_FrontFacing) alpha *= 0.8;
  alpha *= 1.0 - 0.88 * vGhost;
  frag = vec4(tone(foggy(c, vWorld)), alpha);
}`;

const SALIVA_VERT = /* glsl */ `
uniform float uTime;
in float along; in float strand; in float across;
out vec3 vWorld; out float vAlong; out float vAcross;
void main() {
  vAlong = along; vAcross = across;
  vec3 p = position;
  // Each strand sways, more the further it has drifted.
  p.x += sin(uTime * 1.3 + strand * 2.4 + along * 5.0) * along * 2.6;
  p.z += cos(uTime * 1.1 + strand * 4.1 + along * 4.0) * along * 2.6;
  vec4 w = modelMatrix * vec4(p, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const SALIVA_FRAG = /* glsl */ `
in vec3 vWorld; in float vAlong; in float vAcross;
out vec4 frag; uniform vec3 uColor;
void main() {
  partForPlayer(vWorld, 6.0);
  float flow = texture(uNoise, vWorld * 0.045 + vec3(0.0, uTime * 0.12, 0.0)).g;
  float a = (1.0 - vAcross * vAcross) * (1.0 - vAlong) * smoothstep(0.0, 0.12, vAlong) * smoothstep(0.28, 0.66, flow) * 0.75;
  frag = vec4(tone(foggy(uColor, vWorld)), a);
}`;

/** Thin ropes of saliva leaving the mouth. Ribbons, so nothing here looks like a thing to pick up. */
function salivaGeometry(): THREE.BufferGeometry {
  const position: number[] = [];
  const along: number[] = [];
  const strand: number[] = [];
  const across: number[] = [];
  const index: number[] = [];
  const steps = 14;
  for (let s = 0; s < 7; s++) {
    const a = (s / 7) * Math.PI * 2;
    const reach = 13 + (s % 3) * 5;
    const base = position.length / 3;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = 2.5 + Math.cos(a) * 2 + t * t * (4 + Math.cos(a) * 7);
      const y = 7 - t * reach;
      const z = Math.sin(a) * (2 + t * 8);
      const half = 0.25 + 1.5 * t;
      for (const e of [-1, 1]) {
        position.push(x + e * half * -Math.sin(a), y, z + e * half * Math.cos(a));
        along.push(t);
        strand.push(s);
        across.push(e);
      }
    }
    for (let i = 0; i < steps; i++) {
      const o = base + i * 2;
      index.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("along", new THREE.Float32BufferAttribute(along, 1));
  geometry.setAttribute("strand", new THREE.Float32BufferAttribute(strand, 1));
  geometry.setAttribute("across", new THREE.Float32BufferAttribute(across, 1));
  geometry.setIndex(index);
  return geometry;
}

/** Seconds the empty needle stays, then the time it takes to come out. */
const STAY = 3;
const PULL = 2.6;

export class NeedleView {
  readonly group = new THREE.Group();
  private readonly from: THREE.Vector3;
  private readonly to: THREE.Vector3;
  /** From the vein back up to the skin, length 1. */
  private readonly back: THREE.Vector3;
  private arrived: number | null = null;

  constructor(from: V3, to: V3) {
    this.from = new THREE.Vector3(from.x, from.y, from.z);
    this.to = new THREE.Vector3(to.x, to.y, to.z);
    this.back = this.from.clone().sub(this.to).normalize();

    // Long enough to leave the organ above the skin, where it is lost in the haze.
    const length = this.from.distanceTo(this.to) + 330;
    const geometry = makeNeedleGeometry(length / NEEDLE_RADIUS).scale(NEEDLE_RADIUS, NEEDLE_RADIUS, NEEDLE_RADIUS);
    const uniforms = { uThin: { value: lin("#b07436") }, uThick: { value: lin("#47220e") } };
    // Far wall first, then the near wall over it.
    const far = new THREE.Mesh(geometry, shader(VERT, FRAG, uniforms, { side: THREE.BackSide, transparent: true, depthWrite: false }));
    const near = new THREE.Mesh(geometry, shader(VERT, FRAG, uniforms, { side: THREE.FrontSide, transparent: true }));
    const saliva = new THREE.Mesh(salivaGeometry(), shader(SALIVA_VERT, SALIVA_FRAG, { uColor: { value: lin("#cfc3bb") } }, { side: THREE.DoubleSide, transparent: true, depthWrite: false }));
    far.renderOrder = 6;
    near.renderOrder = 7;
    saliva.renderOrder = 8;
    for (const m of [far, near, saliva]) m.frustumCulled = false;
    this.group.add(far, near, saliva);

    // Local +y runs back up the needle; the mouth (+x) looks as far up as the slant allows.
    const up = new THREE.Vector3(0, 1, 0);
    const side = up.sub(this.back.clone().multiplyScalar(this.back.y));
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    this.group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, this.back, new THREE.Vector3().crossVectors(side, this.back)));
    this.group.position.copy(this.from);
  }

  /** `depth` 0..1 is how far the point has come from the skin to the vein. `now` is in seconds, as for the other views. */
  update(depth: number, now: number): void {
    const d = Math.min(1, Math.max(0, depth));
    this.group.position.lerpVectors(this.from, this.to, d);
    if (d < 1) {
      this.arrived = null;
      this.group.visible = true;
      return;
    }
    this.arrived ??= now;
    const t = Math.min(1, Math.max(0, (now - this.arrived - STAY) / PULL));
    const out = this.from.distanceTo(this.to) + 90;
    this.group.position.addScaledVector(this.back, out * t * t * (3 - 2 * t));
    this.group.visible = t < 1;
  }

  /**
   * Where rider `i` of `count` sits: in a loose ball just beyond the point, where the needle is never in the way of
   * seeing them. Follows the needle, so call it after `update`.
   */
  seat(i: number, count: number, out: V3): V3 {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.399963;
    const ball = 3.2 + 2.6 * ((i % 3) / 2);
    seatPoint.set(2 + Math.cos(a) * r * ball, -6 + y * ball, Math.sin(a) * r * ball).applyQuaternion(this.group.quaternion).add(this.group.position);
    out.x = seatPoint.x;
    out.y = seatPoint.y;
    out.z = seatPoint.z;
    return out;
  }
}
const seatPoint = new THREE.Vector3();
