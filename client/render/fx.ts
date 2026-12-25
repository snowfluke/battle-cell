import * as THREE from "three";
import { TRAIT } from "../../shared/rules.ts";
import { WEAPONS } from "../../shared/items.ts";
import { makeRng, type V3 } from "../../shared/math.ts";
import type { Burst, Doer, Side } from "../state.ts";
import { ball } from "./ball.ts";
import { lin, shader } from "./shaders.ts";
import { BODY_HEX, SIDE_HEX } from "./shots-view.ts";

/**
 * Every short-lived effect. All motion is worked out on the graphics card from a birth time, so the CPU only writes
 * when something happens. Five pools, one draw each: sprites, membrane flaps, pressure shells, strands, lightning.
 * Water this small is thick as syrup: everything stops quickly and drifts, nothing falls.
 * What a germ throws or leaves is in its side's colour, whatever it is made of; only the body's own doing is white.
 * Nothing may hide the fight: whatever is right before the lens thins out, and what is over goes quickly.
 */

const SHAPE = { drop: 0, spark: 1, ring: 2, puff: 3, spore: 4, mote: 5, cross: 6, flash: 7, glint: 8, shard: 9 } as const;
const STRAND = { lash: 0, sprout: 1, fibrin: 2 } as const;

const acidCloud = WEAPONS.acid.kind === "blob" ? WEAPONS.acid.cloud.seconds : 3;

// ---------- Pools ----------

/** Instances in a ring: the newest takes the place of the oldest. */
class Pool {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly attributes: THREE.InstancedBufferAttribute[];
  private next = 0;
  private used = 0;
  private until = 0;
  private dirty = false;

  constructor(base: THREE.BufferGeometry, names: string[], readonly most: number, material: THREE.ShaderMaterial, order: number) {
    this.geometry.index = base.index;
    this.geometry.setAttribute("position", base.attributes.position);
    this.attributes = names.map((name) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(name, a);
      return a;
    });
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.visible = false;
  }

  /** One vec4 for each name given to the constructor, in that order. */
  add(end: number, ...values: [number, number, number, number][]): void {
    const i = this.next;
    this.next = (this.next + 1) % this.most;
    this.used = Math.max(this.used, i + 1);
    this.until = Math.max(this.until, end);
    values.forEach((v, k) => this.attributes[k].setXYZW(i, ...v));
    this.dirty = true;
  }

  update(now: number): void {
    if (now > this.until) {
      // Everything has died: start over, so nothing is drawn for nothing.
      this.used = this.next = 0;
    }
    this.geometry.instanceCount = this.used;
    this.mesh.visible = this.used > 0;
    if (!this.dirty) return;
    this.dirty = false;
    for (const a of this.attributes) a.needsUpdate = true;
  }
}

// ---------- Sprites ----------

const SPRITE_VERT = /* glsl */ `
uniform float uNow; uniform vec3 uCam; uniform vec3 uMe;
in vec4 aPos; // xyz, birth
in vec4 aVel; // xyz, life
in vec4 aSize; // start, end, drag, shape
in vec4 aColor; // rgb, opacity
out vec2 vUv; out vec3 vColor; out vec3 vWorld; out float vK; out float vAlpha; out float vSeed; flat out int vShape;
void main() {
  float age = uNow - aPos.w;
  float k = age / aVel.w;
  if (age < 0.0 || k >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  int shape = int(aSize.w);
  float seed = fract(dot(aPos.xyz + aVel.xyz, vec3(0.1731, 0.3117, 0.2243)));
  float drag = aSize.z;
  vec3 p = aPos.xyz + aVel.xyz * (1.0 - exp(-drag * age)) / drag;
  float grow = 1.0 - (1.0 - k) * (1.0 - k) * (1.0 - k);
  float size = mix(aSize.x, aSize.y, grow);
  if (shape != 2 && shape != 7 && shape != 9) p += vec3(sin(age * 2.3 + seed * 40.0), sin(age * 1.9 + seed * 71.0), sin(age * 2.7 + seed * 23.0)) * 0.28 * min(age, 1.0);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  if (shape == 1) {
    // A spark is drawn out along its flight, and shortens as the water stops it.
    vec3 v = aVel.xyz * exp(-drag * age);
    vec3 toEye = normalize(uCam - p);
    vec3 along = v - toEye * dot(v, toEye);
    float len = length(along);
    along = len > 1e-4 ? along / len : right;
    vec3 side = cross(along, toEye);
    p += along * position.x * (size + len * 0.07) + side * position.y * size * 0.42;
  } else if (shape == 9) {
    // A shard points the way it flew, and keeps its length when the water has stopped it.
    vec3 toEye = normalize(uCam - p);
    vec3 along = aVel.xyz - toEye * dot(aVel.xyz, toEye);
    along = length(along) > 1e-4 ? normalize(along) : right;
    p += along * position.x * size + cross(along, toEye) * position.y * size * 0.3;
  } else {
    p += (right * position.x + up * position.y) * size;
  }
  vUv = position.xy; vK = k; vShape = shape; vSeed = seed; vColor = aColor.rgb; vWorld = p;
  vAlpha = aColor.a * smoothstep(0.0, 0.06, k) * (1.0 - smoothstep(shape == 3 ? 0.45 : 0.65, 1.0, k)) * smoothstep(2.5, 9.0, distance(uCam, p));
  if (shape == 2 || shape == 7) vAlpha = aColor.a * (1.0 - k) * (1.0 - k * 0.3);
  // Big soft things between the lens and the player thin out: a burst must never blind.
  if (shape == 3 || shape == 7) {
    vec3 me = uMe - uCam, v = p - uCam;
    float along = dot(v, me) / max(dot(me, me), 0.01);
    float inWay = step(0.0, along) * step(along, 1.0) * (1.0 - smoothstep(size * 0.6, size * 1.15 + 1.5, length(v - me * along)));
    vAlpha *= smoothstep(size * 0.6, size * 2.2, length(v)) * (1.0 - 0.88 * inWay);
  }
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
// Premultiplied: alpha covers what is behind, anything above it is added as light.
const SPRITE_FRAG = /* glsl */ `
in vec2 vUv; in vec3 vColor; in vec3 vWorld; in float vK; in float vAlpha; in float vSeed; flat in int vShape; out vec4 frag;
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float a = 0.0, add = 0.0; vec3 col = vColor;
  if (vShape == 0) {
    // A droplet: lit from above with a darker rim and a glint.
    a = 1.0 - smoothstep(0.82, 1.0, r);
    col *= 0.75 + 0.45 * vUv.y + 0.4 * smoothstep(0.55, 0.9, r);
    add = smoothstep(0.26, 0.0, length(vUv - vec2(-0.3, 0.36))) * 0.55;
  } else if (vShape == 1) {
    a = (1.0 - r * r) * 0.5; add = pow(1.0 - r, 1.5) * 0.9; col *= 1.3;
  } else if (vShape == 2) {
    float wide = 0.1 + 0.22 * (1.0 - vK);
    a = smoothstep(wide, 0.0, abs(r - (1.0 - wide))) * 0.9;
    add = a * 0.25; col *= 1.2;
  } else if (vShape == 3) {
    // A soft lumpy cloud.
    vec3 q = vec3(vUv * 0.55, vSeed * 7.0 + vK * 0.25);
    // Two sizes of cloud, both far coarser than the noise itself, or its grid would show.
    float n = textureLod(uNoise, q, 0.0).g * 0.7 + textureLod(uNoise, q.zxy * 1.7 + 0.3, 0.0).g * 0.3;
    a = smoothstep(1.0, 0.15, r + (0.5 - n) * 1.1);
    col *= 0.65 + 0.7 * n + 0.22 * vUv.y;
  } else if (vShape == 4) {
    a = 1.0 - smoothstep(0.75, 1.0, r);
    col = vColor * mix(0.4, 1.3, smoothstep(0.35, 0.6, r));
  } else if (vShape == 5) {
    a = pow(1.0 - r, 1.7); add = pow(1.0 - r, 3.0) * 0.8; col *= 1.2;
  } else if (vShape == 8) {
    float glint = max(0.0, 1.0 - pow(abs(vUv.x), 0.45) - pow(abs(vUv.y), 0.45));
    a = smoothstep(0.0, 0.25, glint); add = glint * 1.6 + pow(1.0 - r, 3.0) * 0.4;
  } else if (vShape == 9) {
    // A sliver of ice: sharp, longer at the outer end, one face bright and one cold, so that it shows against light and dark alike.
    float edge = (vUv.x > -0.35 ? (1.0 - vUv.x) / 1.35 : (vUv.x + 1.0) / 0.65) - abs(vUv.y);
    a = smoothstep(0.0, fwidth(edge) + 0.02, edge);
    col *= vUv.y > 0.0 ? vec3(1.15) : vec3(0.42, 0.55, 0.72);
    add = vUv.y > 0.0 ? a * 0.25 : 0.0;
  } else if (vShape == 6) {
    float arm = max(smoothstep(0.2, 0.08, abs(vUv.x)) * step(abs(vUv.y), 0.85), smoothstep(0.2, 0.08, abs(vUv.y)) * step(abs(vUv.x), 0.85));
    a = arm; add = arm * 0.3 + pow(1.0 - r, 2.0) * 0.35; col *= 1.25;
  } else {
    a = pow(1.0 - r, 2.0) * 0.55; add = pow(1.0 - r, 2.5) * 0.65;
  }
  a *= vAlpha; add *= vAlpha;
  float fade = 1.0 - 0.6 * hazeAt(distance(uCam, vWorld));
  vec3 c = tone(col);
  frag = vec4((c * a + mix(c, vec3(1.0), 0.2) * add) * fade, a * fade);
}`;

// ---------- Membrane flaps ----------

const FLAP_VERT = /* glsl */ `
uniform float uNow; uniform vec3 uCam;
in vec4 aCentre; // xyz, radius of what burst
in vec4 aDir; // xyz, size of this piece
in vec4 aTime; // birth, life, speed, seed
in vec4 aColor;
out vec3 vWorld; out vec3 vN; out vec3 vColor; out vec2 vUv; out float vK; out float vSeed;
void main() {
  float age = uNow - aTime.x;
  float k = age / aTime.y;
  if (age < 0.0 || k >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float seed = aTime.w;
  vec3 d = aDir.xyz;
  vec3 e1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), e2 = cross(d, e1);
  float travel = (1.0 - exp(-3.2 * age)) / 3.2;
  // The piece turns over as it goes, about an axis lying in it.
  float turn = (seed - 0.5) * 16.0 * travel;
  float ca = cos(turn), sa = sin(turn);
  vec3 axis = normalize(e1 * cos(seed * 40.0) + e2 * sin(seed * 40.0));
  // It starts as part of the ball, then its edges roll back on themselves.
  vec2 uv = position.xy;
  float curl = mix(aDir.w / aCentre.w, 3.7, smoothstep(0.0, 0.65, k));
  float bend = uv.x * curl;
  float c2 = max(curl, 0.05);
  vec3 local = e1 * (sin(bend) / c2) + e2 * uv.y * (0.78 - 0.22 * smoothstep(0.2, 1.0, k)) - d * ((1.0 - cos(bend)) / c2);
  local.xyz -= d * uv.y * uv.y * curl * 0.28;
  vec3 n = d * cos(bend) + e1 * sin(bend);
  local *= aDir.w * (1.0 - smoothstep(0.7, 1.0, k) * 0.5);
  local = local * ca + cross(axis, local) * sa + axis * dot(axis, local) * (1.0 - ca);
  n = n * ca + cross(axis, n) * sa + axis * dot(axis, n) * (1.0 - ca);
  vec3 middle = aCentre.xyz + d * (aCentre.w * 0.9 + aTime.z * travel);
  // What flies at the lens shrinks away before it can cover the picture.
  vec3 p = middle + local * smoothstep(5.0, 20.0, distance(middle, uCam));
  vWorld = p; vN = n; vColor = aColor.rgb; vUv = uv; vK = k; vSeed = seed;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const FLAP_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vColor; in vec2 vUv; in float vK; in float vSeed; out vec4 frag;
void main() {
  // Torn edges, and holes that open until nothing is left.
  float n = textureLod(uNoise, vec3(vUv * 0.42, vSeed * 3.0), 0.0).g;
  float m = textureLod(uNoise, vec3(vUv * 0.8 + 0.4, vSeed), 0.0).a;
  float edge = length(vUv * vec2(0.92, 1.0)) + (n - 0.5) * 1.5 + (m - 0.5) * 0.3;
  if (edge > 0.95 - smoothstep(0.55, 1.0, vK) * 0.95) discard;
  if (dither() < smoothstep(0.75, 1.0, vK)) discard;
  // A burst is worth seeing, but never at the price of seeing nothing else.
  partForPlayer(vWorld, 5.0);
  vec3 V = normalize(uCam - vWorld); vec3 N = normalize(vN);
  bool inner = dot(N, V) < 0.0; if (inner) N = -N;
  float ndv = max(dot(N, V), 0.0); float key = 0.5 + 0.5 * dot(N, uKey);
  vec3 base = inner ? vColor * vec3(0.5, 0.42, 0.56) : vColor;
  float grain = textureLod(uNoise, vec3(vUv * 1.1, vSeed * 5.0), 0.0).b;
  vec3 col = base * (0.22 + 1.05 * key * key) * (1.0 - 0.3 * smoothstep(0.5, 0.8, grain));
  col += vColor * smoothstep(0.66, 0.93, edge) * 0.5;
  col += vec3(1.0) * pow(max(dot(N, normalize(uKey + V)), 0.0), 40.0) * 0.4 + base * pow(1.0 - ndv, 2.0) * 0.6;
  frag = vec4(tone(mix(col, foggy(col, vWorld), 0.7)), 1.0);
}`;

// ---------- Pressure shells ----------

const SHELL_VERT = /* glsl */ `
uniform float uNow;
in vec4 aCentre; // xyz, start radius
in vec4 aTime; // birth, life, end radius, strength
in vec4 aColor;
out vec3 vWorld; out vec3 vN; out vec3 vColor; out float vK; out float vStrength;
void main() {
  float age = uNow - aTime.x;
  float k = age / aTime.y;
  if (age < 0.0 || k >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float r = mix(aCentre.w, aTime.z, 1.0 - (1.0 - k) * (1.0 - k) * (1.0 - k));
  vWorld = aCentre.xyz + position * r; vN = position; vColor = aColor.rgb; vK = k; vStrength = aTime.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;
const SHELL_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vColor; in float vK; in float vStrength; out vec4 frag;
void main() {
  vec3 V = normalize(uCam - vWorld);
  float ndv = abs(dot(normalize(vN), V));
  // Only the silhouette shows: a front of pressure bending the light.
  float a = (pow(1.0 - ndv, 3.0) * 0.8 + pow(1.0 - ndv, 9.0) * 0.7) * (1.0 - vK) * (1.0 - vK) * vStrength * smoothstep(3.0, 12.0, distance(uCam, vWorld));
  frag = vec4(tone(vColor) * a, a * 0.55);
}`;

// ---------- Strands and lightning ----------

const STRAND_VERT = /* glsl */ `
uniform float uNow; uniform vec3 uCam;
in vec4 aA; // start, radius
in vec4 aB; // end, radius
in vec4 aMid; // bend point, mode
in vec4 aTime; // birth, life, share of the whole strand: from, to
in vec4 aColor; // rgb, seed
in vec4 aHub; // where a net closes to
out vec3 vWorld; out vec3 vN; out vec3 vColor; out float vAlong; out float vK; flat out int vMode;
vec3 bezier(float t) { float s = 1.0 - t; return aA.xyz * s * s + aMid.xyz * 2.0 * s * t + aB.xyz * t * t; }
// An arm: swells run along it, it ends in a soft knob, and both ends are round and closed.
float arm(float whole, float reach, float age, float phase) {
  float r = 1.0 + 0.8 * exp(-pow((whole - reach + 0.13) / 0.09, 2.0)) + 0.2 * sin(whole * 19.0 - age * 30.0 + phase) * (1.0 - whole * 0.5);
  float tip = clamp((whole - reach + 0.15) / 0.15, 0.0, 1.0);
  float root = 1.0 - clamp(whole / 0.08, 0.0, 1.0);
  return r * sqrt(max(1.0 - tip * tip, 0.0)) * sqrt(max(1.0 - root * root, 0.0));
}
void main() {
  float age = uNow - aTime.x;
  float k = age / aTime.y;
  if (age < 0.0 || k >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  int mode = int(aMid.w);
  // How far along the whole strand it has got.
  float out_ = 1.0, thick = 1.0;
  if (mode == 0) out_ = k < 0.3 ? 1.0 - pow(1.0 - k / 0.3, 3.0) : 1.0 - smoothstep(0.55, 1.0, k);
  else if (mode == 1) { out_ = 1.0 - pow(1.0 - min(age / 0.22, 1.0), 3.0); thick = 1.0 - smoothstep(0.8, 1.0, k); }
  else thick = 1.0 - smoothstep(0.85, 1.0, k);
  float span = aTime.w - aTime.z;
  float have = clamp((out_ - aTime.z) / span, 0.0, 1.0);
  if (have <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float t = position.z * have;
  vec3 c = bezier(t);
  vec3 along = bezier(min(t + 0.05, 1.0)) - bezier(max(t - 0.05, 0.0));
  // Nothing alive is straight. The ends stay where they belong.
  float whole0 = mix(aTime.z, aTime.w, t);
  float phase = aColor.w * 40.0;
  // An arm sways in long waves; threads and fibrin kink.
  float wave = mode == 0 ? 0.55 : 1.0;
  vec3 kink = vec3(sin(whole0 * 11.0 * wave + phase - age * 9.0), sin(whole0 * 13.0 * wave + phase * 1.7 - age * 7.0), sin(whole0 * 9.0 * wave + phase * 2.3 - age * 8.0));
  float slack = mode == 0 ? 0.6 : mode == 1 ? 0.6 : 0.22;
  c += kink * slack * sin(min(t, 0.999) * 3.14159);
  if (mode == 2) {
    // A net thrown wide that snaps shut about the middle of the burst, overshooting once.
    float snap = 1.0 + 0.7 * (1.0 - smoothstep(0.0, 0.17, age)) - 0.14 * smoothstep(0.12, 0.2, age) * (1.0 - smoothstep(0.22, 0.42, age));
    c = aHub.xyz + (c - aHub.xyz) * snap;
  }
  float whole = mix(aTime.z, aTime.w, t);
  float r = mix(aA.w, aB.w, t) * thick;
  // How much wider it gets per unit of length, for normals that follow the swells.
  float slope = 0.0;
  if (mode == 0) {
    float e = 0.012, length_ = max(distance(aA.xyz, aB.xyz) / span, 0.1);
    slope = r * (arm(whole + e, out_, age, phase) - arm(whole - e, out_, age, phase)) / (2.0 * e * length_);
    r *= arm(whole, out_, age, phase);
  }
  if (mode == 1) r *= smoothstep(out_, out_ - 0.14, whole) * 0.75 + 0.25;
  // Thinner towards the lens, but never a hair: a hair breaks up into dashes. What is right at it goes.
  float near = distance(uCam, c);
  r *= mix(0.4, 1.0, smoothstep(6.0, 16.0, near)) * smoothstep(2.0, 5.0, near);
  along = normalize(along + 1e-5);
  vec3 s1 = normalize(cross(along, vec3(0.31, 0.9, 0.29))), s2 = cross(along, s1);
  vec3 ring = s1 * position.x + s2 * position.y;
  vWorld = c + ring * r; vN = ring - along * slope; vColor = aColor.rgb; vAlong = whole; vK = k; vMode = mode;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;
const STRAND_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vColor; in float vAlong; in float vK; flat in int vMode; out vec4 frag;
void main() {
  // Between the lens and the player it gives way, or a net round one's own germ would be all one sees.
  partForPlayer(vWorld, 3.2);
  vec3 V = normalize(uCam - vWorld); vec3 N = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0); float ndv = max(dot(N, V), 0.0); float key = 0.5 + 0.5 * dot(N, uKey);
  vec3 col = vColor * (0.42 + 0.8 * key);
  if (vMode == 0) {
    // Cytoplasm: grainy, and brighter in its owner's colour along the edge.
    float grain = textureLod(uNoise, vWorld * 0.55, 0.0).b;
    col = mix(vColor, vec3(0.7), 0.12) * (0.3 + 0.75 * key) * (1.0 - 0.45 * smoothstep(0.5, 0.8, grain));
    col = mix(col, vColor * 1.25, smoothstep(0.45, 0.85, 1.0 - ndv));
  }
  col += vec3(1.0) * pow(max(dot(N, normalize(uKey + V)), 0.0), 30.0) * 0.25 + vColor * pow(1.0 - ndv, 2.0) * 0.5;
  frag = vec4(tone(mix(col, foggy(col, vWorld), 0.6)), 1.0);
}`;

const ARC_VERT = /* glsl */ `
uniform float uNow; uniform vec3 uCam;
in vec4 aA; // start, width
in vec4 aB; // end, seed
in vec4 aTime; // birth, life, unused, unused
in vec4 aColor;
out vec2 vUv; out vec3 vColor; out float vK; out vec3 vWorld;
float hash(float n) { return fract(sin(n) * 43758.5453) - 0.5; }
void main() {
  float age = uNow - aTime.x;
  float k = age / aTime.y;
  if (age < 0.0 || k >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float t = position.y + 0.5;
  vec3 d = aB.xyz - aA.xyz;
  float len = length(d);
  vec3 p = aA.xyz + d * t;
  // It jumps to a new shape every few hundredths of a second.
  float tick = floor(age * 28.0) + aB.w * 91.0;
  float node = floor(t * 8.0 + 0.5);
  float pin = step(0.5, node) * step(node, 7.5);
  p += vec3(hash(tick + node * 7.1), hash(tick * 1.7 + node * 3.3), hash(tick * 2.3 + node * 5.9)) * min(len * 0.22, 1.9) * pin;
  vec3 side = normalize(cross(d, uCam - p) + 1e-5);
  p += side * position.x * aA.w * (1.0 - k * 0.6) * smoothstep(2.0, 10.0, distance(uCam, p));
  vUv = vec2(position.x, t); vColor = aColor.rgb; vK = k; vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const ARC_FRAG = /* glsl */ `
in vec2 vUv; in vec3 vColor; in float vK; in vec3 vWorld; out vec4 frag;
void main() {
  float x = abs(vUv.x);
  float core = smoothstep(0.24, 0.08, x);
  float glow = pow(max(1.0 - x, 0.0), 2.0);
  float fade = (1.0 - vK * vK) * (1.0 - 0.5 * hazeAt(distance(uCam, vWorld)));
  vec3 c = tone(vColor * 1.05);
  // The hot core takes the glow's place, not on top of it: added, lime turned yellow and pink white.
  frag = vec4(mix(c * glow, mix(c, vec3(1.0), 0.25), core) * fade, max(glow * 0.85, core) * fade);
}`;

// ---------- The effects ----------

const rgb = (hex: string): [number, number, number] => {
  const c = lin(hex);
  return [c.r, c.g, c.b];
};
type Colour = [number, number, number];
const SIDE: Record<Side, Colour> = { me: rgb(SIDE_HEX.me), mate: rgb(SIDE_HEX.mate), foe: rgb(SIDE_HEX.foe) };
const TINT = {
  white: rgb("#ffffff"), black: rgb("#000000"), gold: rgb("#ffc21a"),
  // A way the player can take. Darker than their lime: a ring adds white on top, which would turn it yellow.
  way: rgb("#8cc800"),
  membrane: rgb("#d9a6b4"), pale: rgb("#efe6f4"),
  /** The immune system's own. */
  body: rgb(BODY_HEX),
};
const colourOf = (by: Doer): Colour => (by === "body" ? TINT.body : SIDE[by]);
const mix = (a: Colour, b: Colour, k: number): Colour => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

interface Sprite {
  at: V3;
  colour: Colour;
  shape: number;
  size: number;
  to?: number;
  life: number;
  vel?: [number, number, number];
  drag?: number;
  delay?: number;
  opacity?: number;
}

export class Fx {
  readonly group = new THREE.Group();
  private readonly time = { value: 0 };
  private readonly rnd = makeRng(20261);
  private readonly sprites: Pool;
  private readonly flaps: Pool;
  private readonly shells: Pool;
  private readonly strands: Pool;
  private readonly arcs: Pool;
  /** Share of the small stuff a phone draws. */
  private readonly share: number;
  /** The nets and threads that still hold, so that whoever is caught in one wears its colour. */
  private holds: { at: V3; reach: number; side: Side; until: number }[] = [];

  constructor(quality: "high" | "low") {
    const high = quality === "high";
    this.share = high ? 1 : 0.55;
    const u = { uNow: this.time };
    const over = { transparent: true, depthWrite: false, side: THREE.DoubleSide, premultipliedAlpha: true };
    this.sprites = new Pool(new THREE.PlaneGeometry(2, 2), ["aPos", "aVel", "aSize", "aColor"], high ? 1400 : 700, shader(SPRITE_VERT, SPRITE_FRAG, u, over), 10);
    this.flaps = new Pool(new THREE.PlaneGeometry(2, 2, high ? 8 : 5, high ? 8 : 5), ["aCentre", "aDir", "aTime", "aColor"], high ? 72 : 36, shader(FLAP_VERT, FLAP_FRAG, u, { side: THREE.DoubleSide }), 0);
    this.shells = new Pool(ball(high ? 8 : 5), ["aCentre", "aTime", "aColor"], 10, shader(SHELL_VERT, SHELL_FRAG, u, over), 9);
    // A tube along z from 0 to 1, one unit in radius.
    const tube = new THREE.CylinderGeometry(1, 1, 1, high ? 10 : 7, high ? 18 : 10, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    this.strands = new Pool(tube, ["aA", "aB", "aMid", "aTime", "aColor", "aHub"], high ? 220 : 130, shader(STRAND_VERT, STRAND_FRAG, u, { side: THREE.DoubleSide }), 0);
    this.arcs = new Pool(new THREE.PlaneGeometry(2, 1, 1, 8), ["aA", "aB", "aTime", "aColor"], high ? 48 : 32, shader(ARC_VERT, ARC_FRAG, u, over), 11);
    for (const p of [this.flaps, this.strands, this.shells, this.sprites, this.arcs]) this.group.add(p.mesh);
  }

  update(dt: number, _now: number): void {
    this.time.value += dt;
    for (const p of [this.sprites, this.flaps, this.shells, this.strands, this.arcs]) p.update(this.time.value);
  }

  /** Whose net or threads hold a germ of side `of` at this spot. When none does it is a white cell that has it. */
  heldBy(at: V3, of: Side): Doer {
    const now = this.time.value;
    // One's own never hold one's own side.
    const h = this.holds.findLast((x) => now < x.until && (of === "foe" || x.side === "foe") && Math.hypot(x.at.x - at.x, x.at.y - at.y, x.at.z - at.z) < x.reach);
    return h?.side ?? "body";
  }
  private hold(at: V3, radius: number, seconds: number, side: Side): void {
    const now = this.time.value;
    // A moment longer than the rule: what was caught may be seen to be caught a little later.
    this.holds = [...this.holds.filter((h) => now < h.until), { at: { x: at.x, y: at.y, z: at.z }, reach: radius + 4, side, until: now + seconds + 0.4 }];
  }

  // ---------- Pieces ----------

  private between(a: number, b: number): number {
    return a + this.rnd() * (b - a);
  }
  private count(n: number): number {
    return Math.max(1, Math.round(n * this.share));
  }
  /** A direction, evenly over the ball. */
  private way(): [number, number, number] {
    const y = this.rnd() * 2 - 1;
    const a = this.rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - y * y);
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  }

  private sprite(s: Sprite): void {
    const birth = this.time.value + (s.delay ?? 0);
    const v = s.vel ?? [0, 0, 0];
    this.sprites.add(birth + s.life, [s.at.x, s.at.y, s.at.z, birth], [v[0], v[1], v[2], s.life], [s.size, s.to ?? s.size, s.drag ?? 6, s.shape], [...s.colour, s.opacity ?? 1]);
  }

  /** Pieces thrown every way. `reach` is how far they get before the water stops them. */
  private spray(at: V3, n: number, shape: number, colour: Colour, size: [number, number], reach: [number, number], life: [number, number], drag = 7, spread = 0, end = 0.6, opacity = 1): void {
    for (let i = 0; i < this.count(n); i++) {
      const d = this.way();
      const v = this.between(...reach) * drag;
      const s = this.between(...size);
      const o = this.rnd() * spread;
      this.sprite({ at: { x: at.x + d[0] * o, y: at.y + d[1] * o, z: at.z + d[2] * o }, colour, shape, size: s, to: s * end, life: this.between(...life), vel: [d[0] * v, d[1] * v, d[2] * v], drag, opacity });
    }
  }

  private ring(at: V3, colour: Colour, from: number, to: number, life: number, delay = 0, opacity = 1): void {
    this.sprite({ at, colour, shape: SHAPE.ring, size: from, to, life, delay, opacity });
  }
  private flash(at: V3, colour: Colour, size: number, life: number, delay = 0, opacity = 1): void {
    this.sprite({ at, colour, shape: SHAPE.flash, size: size * 0.5, to: size, life, delay, opacity });
  }
  private shell(at: V3, colour: Colour, from: number, to: number, life: number, strength: number, delay = 0): void {
    const birth = this.time.value + delay;
    this.shells.add(birth + life, [at.x, at.y, at.z, from], [birth, life, to, strength], [...colour, 1]);
  }
  private flapsOf(at: V3, radius: number, n: number, size: number, colour: Colour, speed: number, life: number): void {
    const count = this.count(n);
    for (let i = 0; i < count; i++) {
      // Spread over the ball, so the whole skin is seen to tear.
      const y = 1 - (2 * (i + 0.5)) / count;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.39996 + this.rnd() * 0.5;
      const birth = this.time.value + this.rnd() * 0.06;
      const last = life * this.between(0.85, 1.1);
      this.flaps.add(birth + last, [at.x, at.y, at.z, radius], [Math.cos(a) * r, y, Math.sin(a) * r, size * this.between(0.7, 1.25)], [birth, last, speed * this.between(0.6, 1.35), this.rnd()], [...colour, 1]);
    }
  }
  private strand(a: V3, mid: V3, b: V3, ra: number, rb: number, mode: number, life: number, colour: Colour, from = 0, to = 1, delay = 0, hub: V3 = a): void {
    const birth = this.time.value + delay;
    this.strands.add(birth + life, [a.x, a.y, a.z, ra], [b.x, b.y, b.z, rb], [mid.x, mid.y, mid.z, mode], [birth, life, from, to], [...colour, this.rnd()], [hub.x, hub.y, hub.z, 0]);
  }
  /** The middle of a to b, pushed a little aside. */
  private bent(a: V3, b: V3, by: number): V3 {
    const d = this.way();
    const l = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * by;
    return { x: (a.x + b.x) / 2 + d[0] * l, y: (a.y + b.y) / 2 + d[1] * l, z: (a.z + b.z) / 2 + d[2] * l };
  }

  /** The body's blow: splinters of ice and a hard white star, nothing round and nothing in a germ's colour. */
  private splinters(at: V3): void {
    const n = this.count(11);
    for (let i = 0; i < n; i++) {
      // Spread evenly, so that every one is seen as its own, and starting outside the germ, which they must not hide.
      const y = 1 - (2 * (i + 0.5)) / n;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.39996 + this.rnd() * 0.6;
      const d = [Math.cos(a) * r, y, Math.sin(a) * r];
      const drag = 9;
      const v = this.between(2.2, 3.8) * drag;
      this.sprite({ at: { x: at.x + d[0] * 1.3, y: at.y + d[1] * 1.3, z: at.z + d[2] * 1.3 }, colour: TINT.body, shape: SHAPE.shard, size: this.between(1, 1.6), to: 0.7, life: this.between(0.34, 0.48), vel: [d[0] * v, d[1] * v, d[2] * v], drag });
    }
    this.sprite({ at, colour: TINT.body, shape: SHAPE.glint, size: 4.2, to: 1.2, life: 0.2 });
  }

  // ---------- Effects ----------

  spawn(b: Burst): void {
    switch (b.kind) {
      case "door":
        // Larger when there is no time to lose.
        this.ring(b.at, TINT.way, b.urgent ? 4.6 : 3.4, 1.1, 1, 0, 0.6);
        break;
      case "hit": {
        if (b.side === "body") {
          this.splinters(b.at);
          break;
        }
        const c = SIDE[b.side];
        this.ring(b.at, c, 0.5, 2.3, 0.26);
        this.spray(b.at, 9, SHAPE.spark, c, [0.22, 0.34], [1.2, 2.8], [0.2, 0.34], 10);
        this.flash(b.at, c, 1.6, 0.14);
        break;
      }
      case "crit": {
        const c = SIDE[b.side];
        this.ring(b.at, TINT.white, 0.4, 2.6, 0.22);
        this.ring(b.at, c, 0.8, 4.2, 0.38, 0.05);
        this.spray(b.at, 18, SHAPE.spark, c, [0.3, 0.5], [2, 4.6], [0.26, 0.45], 9);
        this.sprite({ at: b.at, colour: mix(c, TINT.white, 0.5), shape: SHAPE.glint, size: 3.6, to: 0.8, life: 0.24 });
        this.flash(b.at, c, 3, 0.18);
        break;
      }
      case "heal": {
        const c = SIDE[b.side];
        for (let i = 0; i < this.count(9); i++) {
          const d = this.way();
          this.sprite({ at: { x: b.at.x + d[0] * 1.4, y: b.at.y + d[1] * 0.8 - 0.6, z: b.at.z + d[2] * 1.4 }, colour: c, shape: SHAPE.cross, size: this.between(0.4, 0.7), to: 0.2, life: this.between(0.6, 0.95), vel: [0, this.between(5, 9), 0], drag: 3, delay: this.rnd() * 0.25 });
        }
        this.flash(b.at, c, 2.6, 0.4, 0, 0.6);
        break;
      }
      case "take": {
        // Gold is an item's colour; the ring says who took it.
        this.ring(b.at, SIDE[b.side], 0.6, 2.6, 0.3);
        this.spray(b.at, 12, SHAPE.mote, TINT.gold, [0.22, 0.42], [0.9, 2.4], [0.35, 0.6], 6);
        this.flash(b.at, TINT.gold, 2.6, 0.25);
        break;
      }
      case "death": {
        const c = SIDE[b.side];
        this.flash(b.at, c, 4.5, 0.22);
        this.ring(b.at, c, 0.8, 5, 0.45);
        this.shell(b.at, c, 0.8, 4.5, 0.4, 0.7);
        this.flapsOf(b.at, 0.9, 10, 0.75, mix(c, TINT.white, 0.15), 8, 0.9);
        this.spray(b.at, 22, SHAPE.drop, c, [0.14, 0.34], [1.5, 4], [0.5, 1], 6);
        this.spray(b.at, 7, SHAPE.puff, mix(c, TINT.membrane, 0.25), [0.7, 1.2], [0.8, 1.8], [0.6, 0.9], 5, 0, 2.2, 0.55);
        break;
      }
      case "revive": {
        const c = SIDE[b.side];
        this.ring(b.at, c, 5, 0.8, 0.35);
        this.ring(b.at, c, 0.5, 4.5, 0.45, 0.3);
        this.shell(b.at, c, 0.5, 3.6, 0.5, 0.9, 0.3);
        for (let i = 0; i < this.count(16); i++) {
          const d = this.way();
          this.sprite({ at: { x: b.at.x + d[0] * 3, y: b.at.y + d[1] * 3, z: b.at.z + d[2] * 3 }, colour: c, shape: SHAPE.mote, size: 0.4, to: 0.2, life: 0.55, vel: [-d[0] * 14, -d[1] * 14, -d[2] * 14], drag: 4.6, delay: this.rnd() * 0.15 });
        }
        this.flash(b.at, c, 3.4, 0.5, 0.3);
        break;
      }
      case "cross": {
        // Rings spreading in the wall that was squeezed through.
        const c = mix(SIDE[b.side], TINT.pale, 0.2);
        for (let i = 0; i < 3; i++) this.ring(b.at, c, 0.5 + i * 0.2, 4.6 - i * 0.8, 0.55, i * 0.09, 0.85 - i * 0.2);
        this.shell(b.at, c, 0.6, 3.2, 0.4, 0.6);
        this.spray(b.at, 9, SHAPE.drop, c, [0.1, 0.22], [1, 2.4], [0.4, 0.7], 7);
        break;
      }
      case "squish": {
        const c = colourOf(b.side);
        this.spray(b.at, 9, SHAPE.drop, c, [0.16, 0.36], [0.8, 2], [0.3, 0.55], 8);
        this.ring(b.at, c, 0.4, 1.8, 0.22, 0, 0.7);
        break;
      }
      case "lysis": {
        // It happens every few seconds somewhere, so it is one clear splash in the colour of whoever did it, and gone within a second.
        // A killer T cell's doing is white through and through.
        const s = b.size;
        const c = colourOf(b.side);
        const skin = b.side === "body" ? c : mix(TINT.membrane, c, 0.8);
        this.flash(b.at, c, s * 1.3, 0.18, 0, 0.7);
        this.shell(b.at, c, s * 0.7, s * 1.9, 0.45, 0.8);
        this.flapsOf(b.at, s * 0.62, 12, s * 0.28, skin, s * 1.8, 0.75);
        this.spray(b.at, 7, SHAPE.puff, skin, [s * 0.12, s * 0.2], [s * 0.3, s * 0.8], [0.4, 0.65], 5, s * 0.3, 1.8, 0.25);
        this.spray(b.at, 20, SHAPE.drop, c, [s * 0.025, s * 0.06], [s * 0.5, s * 1.4], [0.5, 0.9], 6, s * 0.4, 0.5);
        break;
      }
      case "acid": {
        const r = b.radius;
        const c = SIDE[b.side];
        const deep = mix(c, TINT.black, 0.45);
        this.flash(b.at, c, r * 0.55, 0.14, 0, 0.6);
        this.ring(b.at, c, 0.8, r, 0.3, 0, 0.8);
        this.spray(b.at, 22, SHAPE.drop, c, [0.18, 0.46], [r * 0.4, r * 1.05], [0.35, 0.65], 7);
        this.spray(b.at, 10, SHAPE.spark, c, [0.3, 0.45], [r * 0.6, r], [0.18, 0.32], 10);
        // The caustic cloud stays as long as it hurts: thin enough to see a germ through, fizzing.
        for (let i = 0; i < this.count(11); i++) {
          const d = this.way();
          const o = Math.cbrt(this.rnd()) * r * 0.72;
          const at = { x: b.at.x + d[0] * o, y: b.at.y + d[1] * o, z: b.at.z + d[2] * o };
          this.sprite({ at, colour: i % 3 ? c : deep, shape: SHAPE.puff, size: r * 0.16, to: r * 0.3, life: acidCloud * this.between(0.85, 1), vel: [d[0] * 2, d[1] * 2, d[2] * 2], drag: 1.2, delay: this.rnd() * 0.2, opacity: 0.3 });
        }
        for (let i = 0; i < this.count(18); i++) {
          const d = this.way();
          const o = Math.cbrt(this.rnd()) * r * 0.85;
          this.sprite({ at: { x: b.at.x + d[0] * o, y: b.at.y + d[1] * o, z: b.at.z + d[2] * o }, colour: c, shape: SHAPE.spore, size: 0.08, to: this.between(0.2, 0.4), life: this.between(0.35, 0.7), vel: [0, 2, 0], drag: 2, delay: this.between(0.2, acidCloud - 0.6) });
        }
        break;
      }
      case "clot": {
        const r = b.radius;
        const c = SIDE[b.side];
        const hold = WEAPONS.clot.kind === "net" ? WEAPONS.clot.hold : 1.5;
        this.hold(b.at, r, hold, b.side);
        // Knots scattered over a ball, each tied to its neighbours and one or two across. Open enough to see who is in it.
        const n = this.count(17);
        const knots: V3[] = Array.from({ length: n }, (_, i) => {
          const y = 1 - (2 * (i + 0.5)) / n;
          const q = Math.sqrt(1 - y * y);
          const a = i * 2.39996;
          const l = r * this.between(0.62, 0.98);
          return { x: b.at.x + Math.cos(a) * q * l, y: b.at.y + y * l, z: b.at.z + Math.sin(a) * q * l };
        });
        const apart = (p: V3, q: V3) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
        const tie = (p: V3, q: V3, thick: number) => this.strand(p, this.bent(p, q, 0.16), q, thick, thick * 0.8, STRAND.fibrin, hold, c, 0, 1, this.rnd() * 0.05, b.at);
        knots.forEach((p, i) => {
          const near = knots.map((q, j) => ({ q, j, d: apart(p, q) })).filter((x) => x.j !== i).sort((x, y) => x.d - y.d);
          for (const { q, j } of near.slice(0, 3)) if (j > i) tie(p, q, this.between(0.08, 0.12));
          if (i % 4 === 0) tie(p, knots[Math.floor(this.rnd() * knots.length)], 0.07);
        });
        this.spray(b.at, 9, SHAPE.drop, c, [0.25, 0.5], [r * 0.4, r * 0.8], [0.45, 0.75], 8, 0, 0.5);
        this.ring(b.at, c, r * 1.4, r * 0.7, 0.22);
        this.flash(b.at, c, r * 0.5, 0.14, 0.12, 0.6);
        break;
      }
      case "sprout": {
        const r = b.radius;
        const c = SIDE[b.side];
        const n = this.count(17);
        const life = TRAIT.sprout.hold + 0.15;
        this.hold(b.at, r, TRAIT.sprout.hold, b.side);
        for (let i = 0; i < n; i++) {
          const y = 1 - (2 * (i + 0.5)) / n;
          const q = Math.sqrt(1 - y * y);
          const a = i * 2.39996;
          const d = [Math.cos(a) * q, y, Math.sin(a) * q];
          const l = r * this.between(0.75, 1.05);
          const tip = { x: b.at.x + d[0] * l, y: b.at.y + d[1] * l, z: b.at.z + d[2] * l };
          const mid = this.bent(b.at, tip, 0.2);
          this.strand(b.at, mid, tip, 0.17, 0.07, STRAND.sprout, life, c);
          // A side branch from half way.
          const fork = { x: (b.at.x + 2 * mid.x + tip.x) / 4, y: (b.at.y + 2 * mid.y + tip.y) / 4, z: (b.at.z + 2 * mid.z + tip.z) / 4 };
          const w = this.way();
          const end = { x: fork.x + (d[0] + w[0]) * l * 0.22, y: fork.y + (d[1] + w[1]) * l * 0.22, z: fork.z + (d[2] + w[2]) * l * 0.22 };
          this.strand(fork, this.bent(fork, end, 0.15), end, 0.09, 0.06, STRAND.sprout, life - 0.1, c, 0, 1, 0.1);
          this.sprite({ at: tip, colour: c, shape: SHAPE.spore, size: 0.1, to: 0.42, life: life - 0.2, delay: 0.18 });
        }
        this.ring(b.at, c, 1, r, 0.3, 0, 0.8);
        break;
      }
      case "engulf": {
        const r = b.radius;
        const c = SIDE[b.side];
        // The gulp: everything is drawn in.
        this.ring(b.at, c, r, 0.6, 0.22, 0, 0.6);
        this.shell(b.at, c, r, 0.8, 0.22, 0.4);
        for (let i = 0; i < this.count(18); i++) {
          const d = this.way();
          this.sprite({ at: { x: b.at.x + d[0] * r, y: b.at.y + d[1] * r, z: b.at.z + d[2] * r }, colour: c, shape: SHAPE.spark, size: 0.34, to: 0.2, life: 0.22, vel: [-d[0] * r * 6, -d[1] * r * 6, -d[2] * r * 6], drag: 1.5 });
        }
        // The shove.
        this.flash(b.at, c, r * 0.6, 0.16, 0.2, 0.6);
        this.shell(b.at, c, 1, r * 1.15, 0.3, 0.45, 0.2);
        this.ring(b.at, c, 1, r * 1.2, 0.3, 0.2, 0.55);
        for (let i = 0; i < this.count(18); i++) {
          const d = this.way();
          this.sprite({ at: b.at, colour: c, shape: SHAPE.drop, size: this.between(0.16, 0.38), to: 0.1, life: this.between(0.3, 0.45), vel: [d[0] * r * 7, d[1] * r * 7, d[2] * r * 7], drag: 6, delay: 0.2 });
        }
        break;
      }
      case "cloud": {
        const c = SIDE[b.side];
        const f = new THREE.Vector3(b.dir.x, b.dir.y, b.dir.z).normalize();
        const s1 = new THREE.Vector3().crossVectors(f, Math.abs(f.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
        const s2 = new THREE.Vector3().crossVectors(f, s1);
        const cone = (arc: number): [number, number, number] => {
          const off = arc * Math.sqrt(this.rnd());
          const a = this.rnd() * Math.PI * 2;
          const w = Math.sin(off);
          return [0, 1, 2].map((k) => f.getComponent(k) * Math.cos(off) + (s1.getComponent(k) * Math.cos(a) + s2.getComponent(k) * Math.sin(a)) * w) as [number, number, number];
        };
        const drag = 7;
        // Few and short: the next one comes in no time, and a hundred of them at once hid whom they were meant for.
        for (let i = 0; i < this.count(18); i++) {
          const d = cone(b.arc);
          const v = b.range * Math.cbrt(this.between(0.08, 1)) * drag;
          this.sprite({ at: b.at, colour: c, shape: SHAPE.spore, size: 0.12, to: this.between(0.2, 0.36), life: this.between(0.4, 0.7), vel: [d[0] * v, d[1] * v, d[2] * v], drag });
        }
        for (let i = 0; i < this.count(10); i++) {
          const d = cone(b.arc * 0.7);
          const v = b.range * this.between(0.25, 0.85) * drag;
          this.sprite({ at: b.at, colour: mix(c, TINT.black, 0.2), shape: SHAPE.puff, size: 0.5, to: b.range * 0.17, life: this.between(0.55, 0.85), vel: [d[0] * v, d[1] * v, d[2] * v], drag, opacity: 0.4 });
        }
        break;
      }
      case "lash": {
        const c = SIDE[b.side];
        const lengths = b.pts.slice(1).map((p, i) => Math.hypot(p.x - b.pts[i].x, p.y - b.pts[i].y, p.z - b.pts[i].z));
        const total = lengths.reduce((a, x) => a + x, 0) || 1;
        let done = 0;
        lengths.forEach((len, i) => {
          const from = done / total;
          done += len;
          const to = done / total;
          this.strand(b.pts[i], this.bent(b.pts[i], b.pts[i + 1], 0.22), b.pts[i + 1], 0.66 - from * 0.26, 0.66 - to * 0.26, STRAND.lash, 0.42, c, from, to);
          // Small fingers close round what it caught.
          for (let f = 0; f < 3; f++) {
            const w = this.way();
            const hold = b.pts[i + 1];
            const tip = { x: hold.x + w[0] * 1.9, y: hold.y + w[1] * 1.9, z: hold.z + w[2] * 1.9 };
            this.strand(hold, this.bent(hold, tip, 0.45), tip, 0.34, 0.1, STRAND.lash, 0.3, c, 0, 1, 0.08);
          }
          // It grabs as it arrives.
          this.spray(b.pts[i + 1], 7, SHAPE.drop, c, [0.14, 0.3], [0.8, 1.8], [0.25, 0.45], 8);
          this.ring(b.pts[i + 1], SIDE[b.side], 0.5, 2.2, 0.25, 0.1);
        });
        break;
      }
      case "arc": {
        const c = SIDE[b.side];
        for (let i = 0; i + 1 < b.pts.length; i++) {
          const a = b.pts[i];
          const z = b.pts[i + 1];
          const delay = i * 0.06;
          const birth = this.time.value + delay;
          // A thick bolt and two thin strays beside it.
          for (const [width, stray] of [[0.75, 0], [0.34, 0.14], [0.34, 0.2]]) {
            const m = this.bent(a, z, stray);
            for (const [p, q] of stray ? [[a, m], [m, z]] : [[a, z]]) this.arcs.add(birth + 0.36, [p.x, p.y, p.z, width], [q.x, q.y, q.z, this.rnd()], [birth, 0.36, 0, 0], [...c, 1]);
          }
          this.flash(z, c, 3.4, 0.26, delay);
          this.sprite({ at: z, colour: mix(c, TINT.white, 0.3), shape: SHAPE.glint, size: 3, to: 0.5, life: 0.22, delay });
          this.spray(z, 6, SHAPE.spark, c, [0.22, 0.34], [1, 2.6], [0.2, 0.35], 10);
        }
        break;
      }
      default:
        b satisfies never;
    }
  }
}
