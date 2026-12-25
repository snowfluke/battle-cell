import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { ShotKind } from "../../shared/protocol.ts";
import { SHOT_KINDS } from "../../shared/protocol.ts";
import { smoothstep } from "../../shared/math.ts";
import type { ShotState, Side } from "../state.ts";
import { env, lin, shader } from "./shaders.ts";

/**
 * Everything that flies. Each kind has its own shape, and all of it is in its owner's colour: body, glow and trail.
 * The shape says what it is, the colour whose it is, and the side wins. One draw per kind in the air plus one for all trails.
 */

export const SIDE_HEX: Record<Side, string> = { me: "#c4f22a", mate: "#39b6ff", foe: "#ff2e93" };
/** The immune system and all it does. No germ's doing is ever this colour. */
export const BODY_HEX = "#f4fbff";
const SIDE_COLOR: Record<Side, THREE.Color> = { me: lin(SIDE_HEX.me), mate: lin(SIDE_HEX.mate), foe: lin(SIDE_HEX.foe) };

/** Most of one kind in the air that are drawn. */
const MOST = 64;
/** Points kept behind a shot, to draw the curve it flew. */
const TAIL = 5;

const TRAIL: Record<ShotKind, { width: number; step: number; halo: number; alpha: number }> = {
  virion: { width: 0.34, step: 1.0, halo: 1.5, alpha: 0.85 },
  toxin: { width: 0.42, step: 1.5, halo: 1.25, alpha: 1 },
  sickle: { width: 0.5, step: 1.1, halo: 1.7, alpha: 0.55 },
  acid: { width: 0.62, step: 0.7, halo: 1.7, alpha: 0.6 },
  phage: { width: 0.24, step: 0.8, halo: 1.5, alpha: 0.75 },
  clot: { width: 0.2, step: 0.8, halo: 1.6, alpha: 0.45 },
};

// ---------- Bodies ----------

/** Adds to a primitive its own shade (only black or white, so the hue stays the owner's), how much of the owner's colour it takes, and how much it wobbles. */
function paint(g: THREE.BufferGeometry, hex: string, accent: number, wobble = 0): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  const n = out.attributes.position.count;
  const c = lin(hex);
  const colour = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) colour.set([c.r, c.g, c.b, accent], i * 4);
  out.setAttribute("paint", new THREE.BufferAttribute(colour, 4));
  out.setAttribute("wobble", new THREE.BufferAttribute(new Float32Array(n).fill(wobble), 1));
  out.deleteAttribute("uv");
  return out;
}

const Y = new THREE.Vector3(0, 1, 0);
/** A rod (cylinder) from a to b. */
function rod(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, sides: number): THREE.BufferGeometry {
  const d = b.clone().sub(a);
  const g = new THREE.CylinderGeometry(rb, ra, d.length(), sides, 1);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, d.normalize()));
  return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function virion(fine: boolean): THREE.BufferGeometry {
  const parts = [paint(new THREE.IcosahedronGeometry(0.5, fine ? 3 : 1), "#000000", 0.55)];
  const n = fine ? 26 : 16;
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const d = v(Math.cos(i * 2.39996) * r, y, Math.sin(i * 2.39996) * r);
    parts.push(paint(rod(d.clone().multiplyScalar(0.45), d.clone().multiplyScalar(0.78), 0.05, 0.05, 4), "#000000", 0.85));
    parts.push(paint(new THREE.IcosahedronGeometry(0.125, 0).translate(d.x * 0.82, d.y * 0.82, d.z * 0.82), "#ffffff", 0.86));
  }
  return mergeGeometries(parts) as THREE.BufferGeometry;
}

function toxin(fine: boolean): THREE.BufferGeometry {
  // A drop: round in front, drawn out behind.
  const g = new THREE.SphereGeometry(0.48, fine ? 16 : 10, fine ? 14 : 8).rotateX(Math.PI / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i);
    if (z >= 0) continue;
    const k = -z / 0.48;
    p.setXYZ(i, p.getX(i) * (1 - 0.55 * k * k), p.getY(i) * (1 - 0.55 * k * k), z * (1 + 2.6 * k * k));
  }
  g.computeVertexNormals();
  return paint(g, "#ffffff", 0.88, 0.05);
}

/** A red blood cell bent into a crescent, lying in the x, y plane: dished in the middle, drawn out to two points. */
function sickle(fine: boolean): THREE.BufferGeometry {
  const along = fine ? 24 : 14;
  const around = fine ? 14 : 8;
  const R = 1.15;
  const HALF = 1.75;
  const middle = R * 0.55;
  const position: number[] = [];
  const index: number[] = [];
  const hollow: boolean[] = [];
  for (let i = 0; i <= along; i++) {
    const a = ((i / along) * 2 - 1) * HALF;
    const fat = Math.max(0, Math.cos((a / HALF) * (Math.PI / 2))) ** 0.7;
    for (let k = 0; k < around; k++) {
      const b = (k / around) * Math.PI * 2;
      const r = R + Math.cos(b) * 0.52 * fat;
      position.push(Math.sin(a) * r, Math.cos(a) * r - middle, Math.sin(b) * 0.34 * fat * (0.45 + 0.9 * Math.cos(b) ** 2));
      hollow.push(Math.abs(Math.cos(b)) < 0.5);
    }
  }
  for (let i = 0; i < along; i++) {
    for (let k = 0; k < around; k++) {
      const p = i * around + k;
      const q = i * around + ((k + 1) % around);
      index.push(p, q, p + around, q, q + around, p + around);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  const out = paint(g, "#000000", 0.95);
  const shade = out.attributes.paint as THREE.BufferAttribute;
  // The hollow of the cell is darker, which is what makes it a red cell and not a banana.
  index.forEach((from, n) => hollow[from] && shade.setW(n, 0.55));
  return out;
}

function acid(fine: boolean): THREE.BufferGeometry {
  const parts = [paint(new THREE.IcosahedronGeometry(0.82, fine ? 6 : 3), "#000000", 0.82, 0.24)];
  for (const [x, y, z, r] of [[0.55, 0.45, -0.7, 0.24], [-0.6, -0.2, -0.95, 0.19], [0.15, -0.5, -1.25, 0.13]]) parts.push(paint(new THREE.IcosahedronGeometry(r, fine ? 2 : 1).translate(x, y, z), "#ffffff", 0.72, 0.18));
  for (const g of parts) g.computeVertexNormals();
  return mergeGeometries(parts) as THREE.BufferGeometry;
}

/** A T4: head at the back, sheath, plate and six bent legs in front, so it arrives feet first. */
function phage(fine: boolean): THREE.BufferGeometry {
  const sides = fine ? 6 : 4;
  const head = new THREE.CylinderGeometry(0.42, 0.42, 0.42, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.66);
  const capA = new THREE.ConeGeometry(0.42, 0.34, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.28);
  const capB = new THREE.ConeGeometry(0.42, 0.34, 6, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -1.04);
  const crown = [head, capA, capB].map((g) => {
    const flat = g.toNonIndexed();
    flat.computeVertexNormals();
    return paint(flat, "#ffffff", 0.8);
  });
  const parts = [...crown, paint(rod(v(0, 0, -0.14), v(0, 0, 0.5), 0.15, 0.15, sides + 2), "#000000", 0.5)];
  for (let i = 0; i < (fine ? 4 : 2); i++) parts.push(paint(new THREE.TorusGeometry(0.165, 0.035, 4, 8).translate(0, 0, -0.04 + i * (fine ? 0.14 : 0.3)), "#ffffff", 0.75));
  parts.push(paint(new THREE.CylinderGeometry(0.26, 0.26, 0.1, 6).rotateX(Math.PI / 2).translate(0, 0, 0.55), "#ffffff", 0.8));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const knee = v(c * 0.78, s * 0.78, 0.22);
    parts.push(paint(rod(v(c * 0.22, s * 0.22, 0.52), knee, 0.075, 0.062, sides), "#ffffff", 0.78));
    parts.push(paint(rod(knee, v(c * 0.68, s * 0.68, 1.02), 0.062, 0.04, sides), "#000000", 0.9));
  }
  return mergeGeometries(parts) as THREE.BufferGeometry;
}

/** An activated platelet with a few spines, trailing threads of fibrin. */
function clot(fine: boolean): THREE.BufferGeometry {
  const body = new THREE.IcosahedronGeometry(0.88, fine ? 4 : 2);
  const p = body.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const q = v(p.getX(i), p.getY(i), p.getZ(i));
    const lump = 1 + 0.2 * Math.sin(q.x * 7) * Math.sin(q.y * 6 + 1) * Math.sin(q.z * 8 + 2);
    p.setXYZ(i, q.x * lump, q.y * lump, q.z * lump * 0.75);
  }
  body.computeVertexNormals();
  const parts = [paint(body, "#000000", 0.78)];
  for (let i = 0; i < 6; i++) {
    const a = i * 1.047 + 0.3;
    parts.push(paint(rod(v(Math.cos(a) * 0.6, Math.sin(a) * 0.6, 0), v(Math.cos(a) * 1.15, Math.sin(a) * 1.15, -0.2 - (i % 2) * 0.3), 0.11, 0.015, 4), "#000000", 0.95));
  }
  for (let i = 0; i < (fine ? 4 : 3); i++) {
    const a = i * 1.9;
    let from = v(Math.cos(a) * 0.3, Math.sin(a) * 0.3, -0.2);
    for (let k = 1; k <= 5; k++) {
      const wave = a + Math.sin(k * 2.1 + i) * 0.8;
      const to = v(Math.cos(wave) * (0.3 + k * 0.05), Math.sin(wave) * (0.3 + k * 0.05), -0.2 - k * (0.34 + (i % 2) * 0.07));
      parts.push(paint(rod(from, to, 0.075 - k * 0.01, 0.065 - k * 0.01, 3), "#ffffff", 0.74, k * 0.045));
      from = to;
    }
  }
  return mergeGeometries(parts) as THREE.BufferGeometry;
}

const BUILD: Record<ShotKind, (fine: boolean) => THREE.BufferGeometry> = { virion, toxin, sickle, acid, phage, clot };

const VERT = /* glsl */ `
uniform float uTime;
in vec4 paint; in float wobble;
in vec4 team; // colour, seed
out vec3 vWorld; out vec3 vN; out vec4 vPaint; out vec3 vTeam;
void main() {
  vec3 q = position;
  float t = uTime * 9.0 + team.w * 37.0;
  q += wobble * vec3(sin(t + q.y * 5.0), sin(t * 1.27 + q.z * 5.0), sin(t * 0.83 + q.x * 5.0));
  mat4 M = modelMatrix * instanceMatrix;
  vec4 w = M * vec4(q, 1.0);
  vWorld = w.xyz; vN = normalize(mat3(M) * normal); vPaint = paint; vTeam = team.rgb;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec4 vPaint; in vec3 vTeam; out vec4 frag;
void main() {
  vec3 V = normalize(uCam - vWorld); vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
  float ndv = max(dot(N, V), 0.0); float key = 0.5 + 0.5 * dot(N, uKey);
  vec3 base = mix(vPaint.rgb, vTeam, vPaint.a);
  vec3 col = base * (0.45 + 0.85 * key);
  col = mix(col, vTeam * 1.6, smoothstep(0.42, 0.86, 1.0 - ndv));
  col += vec3(1.0) * pow(max(dot(N, normalize(uKey + V)), 0.0), 30.0) * 0.55;
  frag = vec4(tone(mix(col, foggy(col, vWorld), 0.4)), 1.0);
}`;

// ---------- Trails ----------

const TRAIL_VERT = /* glsl */ `
uniform vec3 uCam;
in vec3 from; in vec3 to; in vec4 shape; // width at from, width at to, alpha at from, alpha at to
in vec4 team; // colour, 1 for the halo round the head
out vec2 vUv; out vec4 vShape; out vec3 vTeam; out float vHalo; out vec3 vWorld;
void main() {
  vHalo = team.w; vTeam = team.rgb; vShape = shape; vUv = position.xy;
  vec3 p;
  if (team.w > 0.5) {
    float size = max(shape.x, distance(uCam, from) * 0.014);
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    p = from + (right * position.x + up * position.y) * size;
    // Nudged toward the lens, or the body would cut its own glow in half.
    p += normalize(uCam - p) * 0.6;
  } else {
    float k = position.y * 0.5 + 0.5;
    p = mix(from, to, k);
    vec3 side = normalize(cross(to - from, uCam - p) + 1e-5);
    // Thin where it passes the lens.
    p += side * position.x * mix(shape.x, shape.y, k) * smoothstep(1.5, 8.0, distance(uCam, p));
  }
  vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
// Premultiplied: the colour is laid over what is behind, with a little added on top so it glows.
const TRAIL_FRAG = /* glsl */ `
in vec2 vUv; in vec4 vShape; in vec3 vTeam; in float vHalo; in vec3 vWorld; out vec4 frag;
void main() {
  vec3 col = tone(vTeam * 1.25);
  float fade = 1.0 - 0.7 * hazeAt(distance(uCam, vWorld));
  float a, hot;
  if (vHalo > 0.5) {
    float r = length(vUv);
    if (r > 1.0) discard;
    float ring = smoothstep(0.16, 0.0, abs(r - 0.72));
    a = (pow(1.0 - r, 1.6) * 0.75 + ring * 0.34) * vShape.z;
    hot = pow(1.0 - r, 3.0) * 0.35;
  } else {
    float k = vUv.y * 0.5 + 0.5;
    float across = 1.0 - vUv.x * vUv.x;
    a = across * mix(vShape.z, vShape.w, k);
    hot = across * across * across * mix(vShape.z, vShape.w, k) * 0.35;
  }
  a *= fade;
  frag = vec4(col * a + vec3(hot * fade), a * 0.85);
}`;

// ---------- The view ----------

interface Flight {
  /** Newest first. */
  points: THREE.Vector3[];
  seed: number;
}

const dir = new THREE.Vector3();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const basis = new THREE.Matrix4();
const spin = new THREE.Matrix4();
const at = new THREE.Vector3();
const scale = new THREE.Vector3();

export class ShotsView {
  readonly group = new THREE.Group();
  private readonly kinds: Record<ShotKind, { mesh: THREE.InstancedMesh; team: THREE.InstancedBufferAttribute; count: number }>;
  private readonly flights = new Map<number, Flight>();
  private readonly seen = new Set<number>();
  private readonly trail = new THREE.InstancedBufferGeometry();
  private readonly from: THREE.InstancedBufferAttribute;
  private readonly to: THREE.InstancedBufferAttribute;
  private readonly shape: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly trailMesh: THREE.Mesh;
  private clock = 0;
  private segments = 0;
  private readonly most: number;

  constructor(quality: "high" | "low") {
    const material = shader(VERT, FRAG, {}, { side: THREE.DoubleSide });
    this.kinds = Object.fromEntries(
      SHOT_KINDS.map((kind) => {
        const g = BUILD[kind](quality === "high");
        const team = new THREE.InstancedBufferAttribute(new Float32Array(MOST * 4), 4);
        team.setUsage(THREE.DynamicDrawUsage);
        g.setAttribute("team", team);
        const mesh = new THREE.InstancedMesh(g, material, MOST);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        mesh.visible = false;
        this.group.add(mesh);
        return [kind, { mesh, team, count: 0 }];
      }),
    ) as unknown as ShotsView["kinds"];

    this.most = MOST * 3 * (TAIL + 1);
    const quad = new THREE.PlaneGeometry(2, 2);
    this.trail.index = quad.index;
    this.trail.setAttribute("position", quad.attributes.position);
    const make = (name: string, size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(this.most * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      this.trail.setAttribute(name, a);
      return a;
    };
    this.from = make("from", 3);
    this.to = make("to", 3);
    this.shape = make("shape", 4);
    this.tint = make("team", 4);
    this.trailMesh = new THREE.Mesh(this.trail, shader(TRAIL_VERT, TRAIL_FRAG, {}, { transparent: true, depthWrite: false, side: THREE.DoubleSide, premultipliedAlpha: true }));
    this.trailMesh.frustumCulled = false;
    this.trailMesh.renderOrder = 8;
    this.group.add(this.trailMesh);
  }

  private segment(a: THREE.Vector3, b: THREE.Vector3, wa: number, wb: number, aa: number, ab: number, c: THREE.Color, halo: number): void {
    if (this.segments >= this.most) return;
    const i = this.segments++;
    this.from.setXYZ(i, a.x, a.y, a.z);
    this.to.setXYZ(i, b.x, b.y, b.z);
    this.shape.setXYZW(i, wa, wb, aa, ab);
    this.tint.setXYZW(i, c.r, c.g, c.b, halo);
  }

  update(list: ShotState[], dt: number, _now: number): void {
    this.clock += dt;
    this.seen.clear();
    this.segments = 0;
    for (const k of SHOT_KINDS) this.kinds[k].count = 0;
    const cam = env.uCam.value;

    for (const s of list) {
      const kind = this.kinds[s.kind];
      if (kind.count >= MOST) continue;
      this.seen.add(s.id);
      const style = TRAIL[s.kind];
      at.set(s.x, s.y, s.z);
      let f = this.flights.get(s.id);
      // A new shot, or an id used again far away.
      if (!f || f.points[0].distanceToSquared(at) > 400) {
        f = { points: [at.clone(), at.clone()], seed: (s.id * 0.6180339) % 1 };
        this.flights.set(s.id, f);
      }
      // The head moves every frame; a new point is left behind after each step of flight.
      f.points[0].copy(at);
      if (f.points[1].distanceTo(at) > style.step) {
        f.points.unshift(at.clone());
        if (f.points.length > TAIL + 1) f.points.pop();
      }

      dir.set(s.dir.x, s.dir.y, s.dir.z).normalize();
      const t = this.clock + f.seed * 9;
      if (s.kind === "sickle") {
        // Turned to the lens and spinning, so the crescent can always be read.
        dir.copy(cam).sub(at).normalize();
      }
      right.crossVectors(Math.abs(dir.y) > 0.95 ? up.set(1, 0, 0) : up.set(0, 1, 0), dir).normalize();
      up.crossVectors(dir, right);
      basis.makeBasis(right, up, dir);
      if (s.kind === "sickle") basis.multiply(spin.makeRotationZ(t * 11));
      else if (s.kind === "virion") basis.multiply(spin.makeRotationX(t * 3.1)).multiply(spin.makeRotationY(t * 2.3));
      else if (s.kind === "phage") basis.multiply(spin.makeRotationZ(Math.sin(t * 3) * 0.5));
      else if (s.kind === "clot") basis.multiply(spin.makeRotationZ(t * 1.6));
      // Far shots are drawn a little larger, or they would be lost. One that passes the lens shrinks, or it would hide the fight.
      const away = cam.distanceTo(at);
      const size = Math.min(1.8, Math.max(1, away / 30)) * smoothstep(1.5, 8, away);
      scale.setScalar(size);
      if (s.kind === "toxin") scale.set(size, size, size * 1.15);
      basis.scale(scale).setPosition(at);

      const c = SIDE_COLOR[s.side];
      const i = kind.count++;
      kind.mesh.setMatrixAt(i, basis);
      kind.team.setXYZW(i, c.r, c.g, c.b, f.seed);

      const p = f.points;
      for (let n = 0; n + 1 < p.length; n++) {
        const near = 1 - n / TAIL;
        const far = 1 - (n + 1) / TAIL;
        this.segment(p[n + 1], p[n], style.width * size * (0.15 + 0.85 * far), style.width * size * (0.15 + 0.85 * near), style.alpha * far, style.alpha * near, c, 0);
      }
      this.segment(at, at, style.halo * size, 0, 0.62 + 0.14 * Math.sin(t * 20), 0, c, 1);
    }

    for (const k of SHOT_KINDS) {
      const { mesh, team, count } = this.kinds[k];
      mesh.count = count;
      mesh.visible = count > 0;
      if (count === 0) continue;
      mesh.instanceMatrix.needsUpdate = team.needsUpdate = true;
    }
    this.trail.instanceCount = this.segments;
    this.trailMesh.visible = this.segments > 0;
    if (this.segments > 0) this.from.needsUpdate = this.to.needsUpdate = this.shape.needsUpdate = this.tint.needsUpdate = true;
    for (const id of this.flights.keys()) if (!this.seen.has(id)) this.flights.delete(id);
  }
}
