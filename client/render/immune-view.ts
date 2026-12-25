import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { clamp, lookDir, smoothstep, type V3 } from "../../shared/math.ts";
import { IMMUNE, type ImmuneKind } from "../../shared/rules.ts";
import { TISSUE, TUBE, WALL, type Space, type Where } from "../../shared/world.ts";
import type { ImmuneState } from "../state.ts";
import { PACK_SHAPE, env, lin, shader } from "./shaders.ts";

/**
 * The body's own white cells. The game moves only a small core through gaps, so the drawn cell, several times wider,
 * has to flow around whatever is in its way. Each vertex lies on a ray from the core and is stopped by the first
 * obstacle on that ray; what is lost there is pushed out where there is room.
 */

export type Looked = Exclude<ImmuneKind, "twin">;

const ELLS = 10;
const CAPS = 8;
const PLANES = 2;
const LOBES = 8;
const BUBBLES = 5;
const ARMS = 7;
const GRID = 24;
/** Cells further from the lens than this are lost in the haze anyway. */
const SEEN = 170;
const FAR = 90;

interface Shape {
  /** Furthest the drawn body gets from its core, as a share of its radius. Obstacles inside that are looked up. */
  extent: number;
  detail: { high: number; low: number };
  body: string;
  /** How wide the mouth opens: a big cell needs less to be seen. */
  gape: number;
  shade: string;
  grain: string;
  grainScale: number;
  grainAmount: number;
}
const SHAPES: Record<Looked, Shape> = {
  neutrophil: { extent: 1.85, gape: 0.85, detail: { high: 20, low: 10 }, body: "#e6e2f2", shade: "#857aac", grain: "#b98ad6", grainScale: 0.19, grainAmount: 0.75 },
  macrophage: { extent: 2.2, gape: 0.62, detail: { high: 22, low: 8 }, body: "#ded9ea", shade: "#776c9c", grain: "#a794c4", grainScale: 0.09, grainAmount: 0.45 },
  tcell: { extent: 1.9, gape: 0.9, detail: { high: 12, low: 8 }, body: "#eceaf8", shade: "#8a82b8", grain: "#c3b4e8", grainScale: 0.2, grainAmount: 0.3 },
};

// ---------- Geometry ----------

interface Mesh3 {
  position: number[];
  /** kind (0 body, 1 arm, 2 villus), arm index or angle, share of the way along, seed. */
  part: number[];
  index: number[];
}

function addBody(m: Mesh3, detail: number): void {
  const source = new THREE.IcosahedronGeometry(1, detail);
  source.deleteAttribute("normal");
  source.deleteAttribute("uv");
  const g = mergeVertices(source);
  const base = m.position.length / 3;
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    m.position.push(p.getX(i), p.getY(i), p.getZ(i));
    m.part.push(0, 0, 0, 0);
  }
  for (const i of (g.index as THREE.BufferAttribute).array) m.index.push(base + i);
  source.dispose();
  g.dispose();
}

function addArm(m: Mesh3, arm: number, rings: number, sides: number): void {
  const base = m.position.length / 3;
  for (let r = 0; r <= rings; r++) {
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      m.position.push(Math.cos(a), Math.sin(a), 0);
      m.part.push(1, arm, r / rings, 0);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < sides; s++) {
      const a = base + r * sides + s;
      const b = base + r * sides + ((s + 1) % sides);
      m.index.push(a, b, a + sides, b, b + sides, a + sides);
    }
  }
}

/** Short fingers of membrane all over a killer T cell. */
function addVilli(m: Mesh3, count: number, sides: number): void {
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.39996;
    const d = [Math.cos(a) * r, y, Math.sin(a) * r];
    const seed = (i * 0.618034) % 1;
    const base = m.position.length / 3;
    for (const [t, ring] of [[0, 0], [1, 1]]) {
      for (let s = 0; s < sides; s++) {
        m.position.push(d[0], d[1], d[2]);
        m.part.push(2, (s / sides) * Math.PI * 2 + ring * 0.3, t, seed);
      }
    }
    m.position.push(d[0], d[1], d[2]);
    m.part.push(2, -100, 1.18, seed);
    for (let s = 0; s < sides; s++) {
      const a0 = base + s;
      const b0 = base + ((s + 1) % sides);
      m.index.push(a0, b0, a0 + sides, b0, b0 + sides, a0 + sides, a0 + sides, b0 + sides, base + sides * 2);
    }
  }
}

function geometryFor(kind: Looked, quality: "high" | "low"): THREE.BufferGeometry {
  const m: Mesh3 = { position: [], part: [], index: [] };
  const high = quality === "high";
  addBody(m, SHAPES[kind].detail[quality]);
  if (kind === "macrophage") for (let i = 0; i < ARMS; i++) addArm(m, i, high ? 12 : 6, high ? 7 : 4);
  if (kind === "tcell") addVilli(m, high ? 130 : 56, high ? 5 : 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(m.position, 3));
  g.setAttribute("part", new THREE.Float32BufferAttribute(m.part, 4));
  g.setIndex(m.index);
  return g;
}

// ---------- Shaders ----------

const VERT = /* glsl */ `
uniform highp sampler3D uNoise;
uniform float uTime, uR, uCore, uPol, uPhase, uCup, uSnap, uRagged, uBulge, uStretch, uSeed, uMost, uGape, uTight;
uniform vec3 uCentre, uAxis; uniform mat3 uFrame;
uniform vec4 uEll[${ELLS * 3}]; uniform int uNEll, uBoxFrom;
uniform vec4 uCapA[${CAPS}], uCapB[${CAPS}]; uniform int uNCap, uInside;
uniform vec4 uPlane[${PLANES}]; uniform int uNPlane;
uniform vec3 uArmA[${ARMS}], uArmB[${ARMS}], uArmC[${ARMS}];
uniform float uArmR;
in vec4 part;
out vec3 vWorld; out vec3 vN; out vec3 vDir; out float vCup; out float vContact; out float vThin; out float vPart;

float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
${PACK_SHAPE}

/**
 * The limit for a ray that just misses, m obstacle radii away at distance tc. It starts at the point of touching and
 * opens up gradually, both sideways and toward rays that lead away, so flesh wraps round an edge instead of tearing.
 */
float letGo(float tc, float m) {
  float wide = smoothstep(1.0, 2.3, m);
  return tc + (wide * 0.55 + wide * wide * 0.45) * uR * 3.2 + (1.0 - smoothstep(0.0, uR, tc)) * smoothstep(1.0, 1.3, m) * uR * 3.2;
}

/** How far the body may reach from its core along rd before it meets something. */
float limitAlong(vec3 rd) {
  float lim = ${FAR}.0;
  float k = uR * 0.34;
  vec3 ro = uCentre;
  for (int i = 0; i < ${ELLS}; i++) {
    if (i >= uNEll) break;
    vec4 a = uEll[i * 3], b = uEll[i * 3 + 1], c = uEll[i * 3 + 2];
    vec3 o = vec3(dot(a.xyz, ro) + a.w, dot(b.xyz, ro) + b.w, dot(c.xyz, ro) + c.w);
    vec3 d = vec3(dot(a.xyz, rd), dot(b.xyz, rd), dot(c.xyz, rd));
    float dd = dot(d, d);
    float tc = -dot(o, d) / dd;
    if (tc <= 0.0) continue;
    vec3 near = o + d * tc;
    float m = length(near);
    float rad = 1.0;
    if (i >= uBoxFrom) {
      // A boxy cell: find how far its rounded corner sticks out where this ray passes, twice.
      float h = tc - sqrt(max(1.3 - m * m, 0.0) / dd);
      for (int j = 0; j < 2; j++) {
        vec3 u = o + d * h;
        rad = length(u) / max(packShape(u).w, 1e-4);
        h = tc - sqrt(max(rad * rad - m * m, 0.0) / dd);
      }
    }
    float hit = m < rad ? tc - sqrt((rad * rad - m * m) / dd) : letGo(tc, m / rad);
    if (m < rad * 2.3) lim = smin(lim, max(hit, 0.0), k);
  }
  if (uInside == 0) {
    for (int i = 0; i < ${CAPS}; i++) {
      if (i >= uNCap) break;
      vec3 a = uCapA[i].xyz, ax = uCapB[i].xyz - a;
      float len = length(ax); ax /= len;
      vec3 w = ro - a;
      float rdax = dot(rd, ax), wax = dot(w, ax);
      vec3 dp = rd - ax * rdax, wp = w - ax * wax;
      float dd = max(dot(dp, dp), 1e-4);
      float tc = -dot(wp, dp) / dd;
      if (tc <= 0.0) continue;
      float m = length(wp + dp * tc);
      float along = clamp((wax + rdax * tc) / len, 0.0, 1.0);
      float r = mix(uCapA[i].w, uCapB[i].w, along);
      float hit = m < r ? tc - sqrt((r * r - m * m) / dd) : letGo(tc, m / r);
      float s = (wax + rdax * max(hit, 0.0)) / len;
      float over = max(max(-s, s - 1.0), 0.0) * len;
      hit += smoothstep(0.0, r, over) * uR * 3.4;
      if (m < r * 2.3) lim = smin(lim, max(hit, 0.0), k);
    }
  } else if (uNCap > 0) {
    float t = 0.0;
    for (int step = 0; step < 6; step++) {
      vec3 p = ro + rd * t;
      float best = 1e3;
      for (int i = 0; i < ${CAPS}; i++) {
        if (i >= uNCap) break;
        vec3 a = uCapA[i].xyz, ab = uCapB[i].xyz - a, ap = p - a;
        float h = clamp(dot(ap, ab) / dot(ab, ab), 0.0, 1.0);
        best = min(best, length(ap - ab * h) - mix(uCapA[i].w, uCapB[i].w, h));
      }
      t += max(-best, 0.0);
    }
    lim = smin(lim, t, k);
  }
  for (int i = 0; i < ${PLANES}; i++) {
    if (i >= uNPlane) break;
    float fall = dot(uPlane[i].xyz, rd);
    if (fall < -0.02) lim = smin(lim, max((dot(uPlane[i].xyz, ro) - uPlane[i].w) / -fall, 0.0), k);
  }
  return lim;
}

/** The free shape, in its own frame, in radii. z is the front. cup is how much a point lines the open mouth. */
vec3 form(vec3 d, float calmed, out float cup, out float thin) {
  float t = uPhase;
  float wave = textureLod(uNoise, d * 0.33 + uSeed + vec3(t * 0.021, -t * 0.017, t * 0.013), 0.0).g - 0.5;
  vec3 p = d;
  thin = 0.0;
#ifdef NEUTROPHIL
  float z = d.z, pol = uPol;
  float front = smoothstep(-0.3, 0.9, z), back = smoothstep(0.1, 0.92, -z);
  p *= 0.95 + wave * 0.42;
  // A broad flat leading sheet, a full round middle, a long thin tail ending in a knob.
  p.x *= 1.0 + pol * (0.36 * front - 0.66 * back);
  p.y *= 1.0 - pol * (0.56 * smoothstep(0.2, 0.85, z) + 0.64 * back);
  p *= 1.0 + 0.12 * pol * exp(-pow((z + 0.05) / 0.36, 2.0));
  p.z *= 1.0 + pol * (0.06 - 0.18 * smoothstep(0.6, 1.0, z));
  p.z -= pol * 0.95 * smoothstep(0.45, 1.0, -z);
  p.xy *= 1.0 + 1.1 * pol * smoothstep(0.945, 1.0, -z);
  // The ruffled edge: soft folds that keep travelling back over the front.
  float n = textureLod(uNoise, d * 0.8 + vec3(uSeed, t * 0.05, -t * 0.09), 0.0).a;
  float edge = smoothstep(0.0, 0.7, z) * (1.0 - smoothstep(0.6, 0.98, abs(d.y)));
  float fold = 1.0 - smoothstep(0.0, 0.22, abs(n - 0.5));
  p *= 1.0 + edge * (fold * fold * 0.19 - 0.05) * (0.5 + 0.5 * pol) * calmed;
  p.y += edge * sin(d.x * 6.0 + t * 1.6) * 0.09;
  p.xy *= 1.0 + 0.1 * pol * sin(z * 5.5 + t * 3.1) * (1.0 - front);
  thin = front * pol;
#endif
#ifdef MACROPHAGE
  p *= 0.93 + wave * 0.6;
  float r1 = textureLod(uNoise, d * 0.62 + vec3(uSeed, t * 0.022, 0.0), 0.0).g;
  float r2 = textureLod(uNoise, d * 0.8 + vec3(-t * 0.028, uSeed, 0.3), 0.0).a;
  // Standing folds of membrane, like crumpled cloth, where the noise crosses its middle.
  float ridge = 1.0 - smoothstep(0.0, 0.2, abs(r1 - 0.5));
  float fold = 1.0 - smoothstep(0.0, 0.2, abs(r2 - 0.5));
  p *= 1.0 + (ridge * ridge * 0.2 + fold * fold * 0.09 - 0.08) * calmed;
  p.y *= 0.84 - 0.1 * max(-d.y, 0.0);
  p.z *= 1.0 + 0.16 * uPol;
  p.x *= 1.0 + 0.14 * uPol * smoothstep(-0.2, 0.8, d.z);
  thin = ridge * ridge;
#endif
#ifdef TCELL
  float back = smoothstep(0.1, 1.0, -d.z);
  p *= 0.9 + wave * 0.14;
  // Hand mirror: a round head in front and a handle behind.
  p.xy *= 1.0 - uPol * 0.62 * back;
  p.z -= uPol * 0.85 * back * back * back;
  p.xy *= 1.0 + uPol * 0.75 * smoothstep(0.9, 1.0, -d.z);
#endif
  float th = acos(clamp(d.z, -1.0, 1.0));
  float rim = exp(-pow((th - 0.82) / 0.27, 2.0));
  float pit = 1.0 - smoothstep(0.1, 0.8, th);
  float lobed = 1.0 + 0.16 * sin(atan(d.y, d.x) * 7.0);
  float gape = uCup * uGape;
  p *= 1.0 + gape * (0.56 * rim * lobed - 0.52 * pit);
  p.z += gape * 0.5 * rim * lobed;
  p.xy *= 1.0 + gape * 0.34 * rim;
  // How deep in the mouth a point is: 0 outside the lips, 1 at the throat.
  cup = clamp(1.0 - th / 1.02, 0.0, 1.0);
  // The snap: the lips close and the whole front jumps forward.
  p.z += uSnap * 0.7 * smoothstep(-0.3, 1.0, d.z);
  p.xy *= 1.0 - uSnap * 0.22 * smoothstep(0.0, 0.9, d.z);
  if (uRagged > 0.0) {
    float pits = textureLod(uNoise, d * 1.15 + uSeed * 3.0, 0.0).r;
    float shred = textureLod(uNoise, d * 1.25 - uSeed, 0.0).a - 0.5;
    p *= 1.0 - uRagged * (0.34 * (1.0 - smoothstep(0.15, 0.55, pits)) - 0.3 * shred);
  }
  return p;
}

/** The finished surface in the world in the direction d, squeezed by what is around. */
vec3 surfaceAt(vec3 d, out float cup, out float thin, out float contact) {
  // Squeezed all round, a cell has no slack for ruffles.
  vec3 v = uFrame * form(d, 1.0 - uTight, cup, thin) * uR;
  float len = length(v);
  vec3 dir = v / max(len, 1e-4);
  float along = dot(dir, uAxis);
  float want = len * uBulge * (1.0 + uStretch * along * along);
  float lim = limitAlong(dir);
  // Pressed against something, the folds are ironed flat.
  if (lim < want * 1.15) {
    float press = clamp((want * 1.15 - lim) / (uR * 0.5), 0.0, 1.0);
    float smoothLen = length(form(d, (1.0 - press) * (1.0 - uTight), cup, thin)) * uR;
    want *= smoothLen / max(len, 1e-4);
  }
  float got = smin(want, lim - 0.12, uR * 0.3);
  // Squeezed, it reaches into a gap with a round bulge, not a blade.
  got = smin(got, uMost * (1.0 + uStretch * along * along), uR * 0.5);
  // It never pinches thinner than this. Among the cells a little of it may sit inside one, where nobody can see;
  // a vessel wall is thin and seen from both sides, so there only the core holds.
  got = max(got, min(want, uInside == 0 ? max(uCore * 0.8, uR * 0.38) : uCore * 0.8));
  contact = clamp((want - got) / (uR * 0.35), 0.0, 1.0);
  return uCentre + dir * got;
}

void main() {
  float cup, thin, contact;
  vec3 p, n;
  vPart = part.x;
  if (part.x < 0.5 || part.x > 1.5) {
    vec3 d = normalize(position);
    vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), t2 = cross(d, t1);
    float c2, th2, k2;
    p = surfaceAt(d, cup, thin, contact);
    vec3 p1 = surfaceAt(normalize(d + t1 * 0.07), c2, th2, k2);
    vec3 p2 = surfaceAt(normalize(d + t2 * 0.07), c2, th2, k2);
    n = normalize(cross(p1 - p, p2 - p) + (p - uCentre) * 1e-5);
    // Where the squeeze folds it sharply the slope says little, so lean on the way out from the core.
    n = normalize(n + normalize(p - uCentre) * (uTight * 0.9 + contact * 0.4));
    vDir = d;
    if (part.x > 1.5) {
      float grow = 0.75 + 0.45 * sin(uPhase * 1.6 + part.w * 40.0);
      float len = uR * 0.165 * (0.6 + part.w * 0.7) * grow * (1.0 - contact * 0.8) * (1.0 - smoothstep(0.0, 0.3, uCup) * smoothstep(0.0, 0.2, cup));
      vec3 s1 = normalize(cross(n, vec3(0.31, 0.89, 0.33))), s2 = cross(n, s1);
      vec3 lean = vec3(sin(part.w * 71.0 + uPhase), cos(part.w * 53.0 + uPhase * 0.8), sin(part.w * 29.0)) * 0.35;
      vec3 axis = normalize(n + lean - uFrame[2] * uPol * 0.45);
      p += axis * len * part.z - n * 0.05;
      if (part.y > -50.0) {
        vec3 side = s1 * cos(part.y) + s2 * sin(part.y);
        p += side * uR * 0.078 * (1.0 - part.z * 0.62);
        n = normalize(side + axis * 0.35 * part.z);
      } else n = axis;
      thin = part.z;
    }
  } else {
    int i = int(part.y);
    float t = part.z, s = 1.0 - t;
    vec3 a = uArmA[i], b = uArmB[i], c = uArmC[i];
    vec3 at = a * s * s + b * 2.0 * s * t + c * t * t;
    vec3 along = normalize((b - a) * s + (c - b) * t + 1e-4);
    // Held against what it crawls over, never through it.
    vec3 v = at - uCentre;
    float len = length(v);
    float lim = limitAlong(v / len) - 0.3;
    contact = clamp((len - lim) / 3.0, 0.0, 1.0);
    if (len > lim) at = uCentre + v / len * lim;
    vec3 s1 = normalize(cross(along, vec3(0.21, 0.93, 0.3))), s2 = cross(along, s1);
    vec3 ring = s1 * position.x + s2 * position.y;
    float knob = 1.0 + 0.22 * sin(t * 17.0 - uPhase * 2.0 + float(i)) * smoothstep(0.1, 0.4, t);
    // Thick where it leaves the body, a thin sheet of a finger, a soft pad at the end.
    float tip = max(0.0, (t - 0.82) / 0.18);
    // An arm with no room to reach is drawn back into the body.
    float stretched = smoothstep(0.1, 0.9, length(c - a) / uR);
    float r = uArmR * stretched * (mix(1.0, 0.3, smoothstep(0.0, 0.7, t)) + 0.13 * smoothstep(0.68, 0.84, t)) * knob * sqrt(max(0.0, 1.0 - tip * tip * 0.995));
    p = at + ring * r;
    n = ring;
    cup = 0.0;
    thin = t;
    vDir = normalize(v);
  }
  vWorld = p; vN = n; vCup = cup * step(part.x, 0.5); vContact = contact; vThin = thin;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const FRAG = /* glsl */ `
uniform vec3 uBody, uShade, uNuc, uGrainColor, uDanger, uSide, uCentre; uniform mat3 uFrame;
uniform float uR, uCup, uSnap, uDull, uSideK, uFlash, uRagged, uSeed, uGrainScale, uGrain;
uniform vec4 uLobe[${LOBES}]; uniform int uNLobe;
uniform vec4 uBubble[${BUBBLES}]; uniform int uNBubble; uniform float uVeil, uHides;
in vec3 vWorld; in vec3 vN; in vec3 vDir; in float vCup; in float vContact; in float vThin; in float vPart;
out vec4 frag;

float sphereHit(vec3 ro, vec3 rd, vec4 s) { vec3 o = ro - s.xyz; float b = dot(o, rd); float h = b * b - dot(o, o) + s.w * s.w; return h < 0.0 ? 1e5 : max(-b - sqrt(h), 0.0) + step(-b + sqrt(h), 0.0) * 1e5; }

void main() {
  partForPlayer(vWorld, 2.3);
  // With the lens inside a cell, its hairs would be left floating: they go first.
  // The lens can end up inside a cell this large. Then it is drawn from inside, as a thin veil: one sees that it is there, and past it.
  if (!gl_FrontFacing && uVeil < 0.01) discard;
  if (uVeil > 0.01 && dither() > mix(1.0, 0.3, uVeil)) discard;
  if (dither() > 1.0 - uHides) discard;
  float lens = distance(uCam, vWorld);
  if (vPart > 1.5 && dither() >= smoothstep(6.0, 10.0, lens)) discard;
  // A white cell is larger than the way from the lens to the player. Next to the lens it would be a white sheet over everything.
  if (dither() >= smoothstep(3.0, 9.0, lens)) discard;
  vec3 V = normalize(uCam - vWorld);
  vec3 local = transpose(uFrame) * (vWorld - uCentre);
  vec3 bump = textureLod(uNoise, local * (1.1 / uR) + uSeed, 0.0).gar - 0.5;
  vec3 N = normalize(vN + bump * (0.12 + uRagged * 0.35));
  if (!gl_FrontFacing) N = -N;
  float ndv = max(dot(N, V), 0.0);
  float key = 0.5 + 0.5 * dot(N, uKey);
  vec3 col = mix(uShade, uBody, smoothstep(0.1, 0.95, key));

  // Look into the cell: the ray bends a little toward its middle.
  vec3 rd = normalize(mix(-V, normalize(uCentre - vWorld), 0.16));
  // Fine grains in the cytoplasm.
  float grains = 0.0;
  for (int i = 0; i < 3; i++) {
    vec3 p = transpose(uFrame) * (vWorld + rd * uR * (0.04 + 0.16 * float(i)) - uCentre);
    float g = textureLod(uNoise, p * uGrainScale + uSeed * 2.0 + float(i) * 0.37, 0.0).b;
    grains += smoothstep(0.52, 0.8, g) * (1.0 - 0.25 * float(i));
  }
  col = mix(col, uGrainColor * (0.55 + 0.55 * key), clamp(grains * uGrain * 0.6, 0.0, 0.8));

  // Bubbles: clear inside, bright at the edge.
  for (int i = 0; i < ${BUBBLES}; i++) {
    if (i >= uNBubble) break;
    float t = sphereHit(vWorld, rd, uBubble[i]);
    if (t > uR * 1.6) continue;
    vec3 n = normalize(vWorld + rd * t - uBubble[i].xyz);
    float edge = pow(1.0 - abs(dot(n, rd)), 2.0);
    float seen = exp(-t / uR * 0.7);
    col = mix(col, uShade * (0.5 + 0.55 * max(dot(n, -uKey), 0.0)), 0.75 * seen);
    col += vec3(0.9, 0.92, 1.0) * (edge * 0.85 + pow(max(dot(n, uKey), 0.0), 14.0) * 0.7) * seen;
  }

  float best = 1e5; vec3 nn = N;
  for (int i = 0; i < ${LOBES}; i++) {
    if (i >= uNLobe) break;
    float t = sphereHit(vWorld, rd, uLobe[i]);
    if (t < best) { best = t; nn = normalize(vWorld + rd * t - uLobe[i].xyz); }
  }
  if (best < uR * 2.0) {
    vec3 at = transpose(uFrame) * (vWorld + rd * best - uCentre);
    float chrom = textureLod(uNoise, at * (1.5 / uR) + uSeed * 5.0, 0.0).r;
    float lit = 0.5 + 0.5 * dot(nn, uKey);
    vec3 nc = uNuc * (0.18 + 0.66 * lit) * (0.5 + 0.9 * chrom);
    nc += uNuc * pow(1.0 - abs(dot(nn, rd)), 2.0) * 0.35;
    // The deeper it lies, the more milk is in front of it.
    float veil = 0.04 + 0.5 * smoothstep(0.0, 1.05, best / uR);
    col = mix(nc, col, veil);
  }

  // A soft white edge, as light comes through the thin parts.
  float fres = pow(1.0 - ndv, 2.6);
  col += uBody * fres * (0.34 + 0.25 * vThin);
  col *= 1.0 - 0.32 * vContact;
  if (vPart > 1.5) col = mix(col, uBody * 0.96, vThin * 0.6) * (0.78 + 0.22 * fres + 0.12 * key);
  vec3 H = normalize(uKey + V);
  col += vec3(1.0, 0.98, 0.96) * (pow(max(dot(N, H), 0.0), 60.0) * 0.34 + pow(max(dot(N, H), 0.0), 12.0) * 0.06);
  col *= 1.0 - uRagged * 0.42 * smoothstep(0.5, 0.72, textureLod(uNoise, local * (0.9 / uR) + 0.7, 0.0).r);

  // Calm ones are duller.
  float grey = dot(col, vec3(0.3, 0.55, 0.15));
  col = mix(col, vec3(grey) * vec3(0.54, 0.53, 0.6), uDull * 0.62);

  // The open mouth burns red before it bites: bright lips, a dark throat, rings of light running into it.
  // Red from the first moment of the wind-up: the warning is the colour, the size only follows.
  float hot = smoothstep(0.0, 0.4, max(uCup, uSnap)) * smoothstep(0.02, 0.13, vCup);
  if (hot > 0.0) {
    float rings = smoothstep(0.55, 1.0, sin(vCup * 24.0 - uTime * 20.0));
    float ribs = 0.8 + 0.35 * textureLod(uNoise, vec3(atan(vDir.y, vDir.x) * 1.4, vCup * 0.5, uSeed), 0.0).a;
    vec3 red = mix(uDanger * 1.35, uDanger * 0.2, smoothstep(0.22, 0.85, vCup)) * ribs * (0.75 + 0.4 * key);
    red += vec3(1.0, 0.25, 0.12) * rings * 0.55 * uCup;
    col = mix(col, red, clamp(hot * 1.3, 0.0, 1.0));
  }
  col += uDanger * uCup * pow(1.0 - ndv, 1.6) * 0.9 * (1.0 - hot);

  col = mix(col, uSide * 1.5, smoothstep(0.32, 0.78, 1.0 - ndv) * uSideK);
  col = mix(col, vec3(1.5), smoothstep(0.35, 0.8, 1.0 - ndv) * uFlash);
  frag = vec4(tone(mix(col, foggy(col, vWorld), 0.72)), 1.0);
}`;

// ---------- Obstacles ----------

interface Seg {
  a: V3;
  b: V3;
  ra: number;
  rb: number;
}

/** What is near: cells and vessel pieces bucketed once, so finding them is cheap. */
class Obstacles {
  private readonly cells = new Map<number, number[]>();
  private readonly segs = new Map<number, Seg[]>();
  private readonly seen = new Set<number>();

  constructor(private readonly space: Space) {
    const { data } = space.world;
    data.cells.forEach((c, i) => {
      const r = Math.max(...c.r) * (c.box ? 1.3 : 1.05);
      this.each(c.p[0] - r, c.p[1] - r, c.p[2] - r, c.p[0] + r, c.p[1] + r, c.p[2] + r, (k) => push(this.cells, k, i));
    });
    for (const t of data.tubes) {
      for (let i = 0; i + 7 < t.pts.length; i += 4) {
        const [ax, ay, az, ra, bx, by, bz, rb] = t.pts.slice(i, i + 8);
        const seg = { a: { x: ax, y: ay, z: az }, b: { x: bx, y: by, z: bz }, ra, rb };
        const r = Math.max(ra, rb) + WALL;
        this.each(Math.min(ax, bx) - r, Math.min(ay, by) - r, Math.min(az, bz) - r, Math.max(ax, bx) + r, Math.max(ay, by) + r, Math.max(az, bz) + r, (k) => push(this.segs, k, seg));
      }
    }
  }
  private each(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, f: (key: number) => void): void {
    for (let i = Math.floor(x0 / GRID); i <= Math.floor(x1 / GRID); i++)
      for (let j = Math.floor(y0 / GRID); j <= Math.floor(y1 / GRID); j++)
        for (let k = Math.floor(z0 / GRID); k <= Math.floor(z1 / GRID); k++) f(((i + 512) * 1024 + (j + 512)) * 1024 + (k + 512));
  }

  /** Fills `into` with what lies within `reach` of a point, nearest first. */
  find(into: Around, where: Where, p: V3, reach: number): void {
    const { world } = this.space;
    into.nEll = into.nCap = into.nPlane = 0;
    into.inside = where === TUBE;
    into.boxFrom = 0;
    if (where >= 0) return;
    if (where === TISSUE) {
      this.seen.clear();
      const near: { i: number; d: number; box: boolean }[] = [];
      this.each(p.x - reach, p.y - reach, p.z - reach, p.x + reach, p.y + reach, p.z + reach, (k) => {
        for (const i of this.cells.get(k) ?? []) {
          if (this.seen.has(i) || this.space.burst[i]) continue;
          this.seen.add(i);
          const d = world.cellDistance(i, p.x, p.y, p.z);
          if (d < reach) near.push({ i, d, box: world.data.cells[i].box });
        }
      });
      near.sort((a, b) => a.d - b.d);
      near.length = Math.min(near.length, ELLS);
      // Round ones first: the shader treats everything from boxFrom on as boxy.
      near.sort((a, b) => Number(a.box) - Number(b.box));
      for (const { i, box } of near) into.addCell(world.data.cells[i].p, world.data.cells[i].q, world.data.cells[i].r, box);
    }
    const inside = where === TUBE;
    const found = new Set<Seg>();
    const segs: { s: Seg; d: number }[] = [];
    this.each(p.x - reach, p.y - reach, p.z - reach, p.x + reach, p.y + reach, p.z + reach, (k) => {
      for (const s of this.segs.get(k) ?? []) {
        if (found.has(s)) continue;
        found.add(s);
        const { dist, t } = segDistance(s, p);
        const d = dist - (s.ra + (s.rb - s.ra) * t);
        if (d < reach) segs.push({ s, d });
      }
    });
    segs.sort((a, b) => a.d - b.d);
    for (let n = 0; n < Math.min(segs.length, CAPS); n++) {
      const { s } = segs[n];
      const grow = inside ? -0.1 : WALL;
      into.addCap(s.a, s.ra + grow, s.b, s.rb + grow);
    }
    if (where === TISSUE && world.room(p.x, p.y, p.z) < reach) {
      const d = world.room(p.x, p.y, p.z);
      const n = world.roomN;
      into.addPlane(n.x, n.y, n.z, n.x * (p.x - n.x * d) + n.y * (p.y - n.y * d) + n.z * (p.z - n.z * d));
    }
  }
}
function push<T>(map: Map<number, T[]>, key: number, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
function segDistance(s: Seg, p: V3): { dist: number; t: number } {
  const bx = s.b.x - s.a.x;
  const by = s.b.y - s.a.y;
  const bz = s.b.z - s.a.z;
  const ax = p.x - s.a.x;
  const ay = p.y - s.a.y;
  const az = p.z - s.a.z;
  const t = clamp((ax * bx + ay * by + az * bz) / Math.max(1e-6, bx * bx + by * by + bz * bz), 0, 1);
  return { dist: Math.hypot(ax - bx * t, ay - by * t, az - bz * t), t };
}

const quat = new THREE.Quaternion();
const axis = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

/** The obstacles of one cell, in the layout the shader reads, and the same test for things placed on the CPU. */
class Around {
  readonly ell = Array.from({ length: ELLS * 3 }, () => new THREE.Vector4());
  readonly capA = Array.from({ length: CAPS }, () => new THREE.Vector4());
  readonly capB = Array.from({ length: CAPS }, () => new THREE.Vector4());
  readonly plane = Array.from({ length: PLANES }, () => new THREE.Vector4());
  nEll = 0;
  nCap = 0;
  nPlane = 0;
  boxFrom = 0;
  inside = false;

  addCell(c: [number, number, number], q: [number, number, number, number], r: [number, number, number], box: boolean): void {
    quat.set(...q);
    axis[0].set(1, 0, 0).applyQuaternion(quat);
    axis[1].set(0, 1, 0).applyQuaternion(quat);
    axis[2].set(0, 0, 1).applyQuaternion(quat);
    // Round cells are drawn lumpy, so keep a little off them.
    const grow = box ? 1 : 1.05;
    for (let k = 0; k < 3; k++) {
      const a = axis[k];
      const size = r[k] * grow;
      this.ell[this.nEll * 3 + k].set(a.x / size, a.y / size, a.z / size, -(a.x * c[0] + a.y * c[1] + a.z * c[2]) / size);
    }
    this.nEll++;
    if (!box) this.boxFrom = this.nEll;
  }
  addCap(a: V3, ra: number, b: V3, rb: number): void {
    if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.05) return;
    this.capA[this.nCap].set(a.x, a.y, a.z, ra);
    this.capB[this.nCap].set(b.x, b.y, b.z, rb);
    this.nCap++;
  }
  addPlane(x: number, y: number, z: number, d: number): void {
    if (this.nPlane < PLANES) this.plane[this.nPlane++].set(x, y, z, d);
  }

  /** Free distance from a point along a direction of length 1. The same test as the shader, without its smoothing. */
  limit(o: V3, d: THREE.Vector3): number {
    let lim = FAR;
    for (let i = 0; i < this.nEll; i++) {
      let ox = 0, oy = 0, oz = 0, dx = 0, dy = 0, dz = 0;
      for (let k = 0; k < 3; k++) {
        const e = this.ell[i * 3 + k];
        const vo = e.x * o.x + e.y * o.y + e.z * o.z + e.w;
        const vd = e.x * d.x + e.y * d.y + e.z * d.z;
        if (k === 0) {
          ox = vo;
          dx = vd;
        } else if (k === 1) {
          oy = vo;
          dy = vd;
        } else {
          oz = vo;
          dz = vd;
        }
      }
      const dd = dx * dx + dy * dy + dz * dz;
      const tc = -(ox * dx + oy * dy + oz * dz) / dd;
      if (tc <= 0) continue;
      const rad = i >= this.boxFrom ? 1.07 : 1;
      const m2 = (ox + dx * tc) ** 2 + (oy + dy * tc) ** 2 + (oz + dz * tc) ** 2;
      if (m2 < rad * rad) lim = Math.min(lim, Math.max(0, tc - Math.sqrt((rad * rad - m2) / dd)));
    }
    if (this.inside) {
      if (this.nCap > 0) {
        let t = 0;
        for (let step = 0; step < 6; step++) {
          let best = 1e3;
          for (let i = 0; i < this.nCap; i++) {
            const a = this.capA[i];
            const b = this.capB[i];
            const bx = b.x - a.x, by = b.y - a.y, bz = b.z - a.z;
            const px = o.x + d.x * t - a.x, py = o.y + d.y * t - a.y, pz = o.z + d.z * t - a.z;
            const h = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz), 0, 1);
            const qx = px - bx * h, qy = py - by * h, qz = pz - bz * h;
            best = Math.min(best, Math.sqrt(qx * qx + qy * qy + qz * qz) - (a.w + (b.w - a.w) * h));
          }
          t += Math.max(-best, 0);
        }
        lim = Math.min(lim, t);
      }
    } else {
      for (let i = 0; i < this.nCap; i++) {
        const a = this.capA[i];
        const b = this.capB[i];
        let ax = b.x - a.x, ay = b.y - a.y, az = b.z - a.z;
        const len = Math.hypot(ax, ay, az);
        ax /= len;
        ay /= len;
        az /= len;
        const wx = o.x - a.x, wy = o.y - a.y, wz = o.z - a.z;
        const rdax = d.x * ax + d.y * ay + d.z * az;
        const wax = wx * ax + wy * ay + wz * az;
        const px = d.x - ax * rdax, py = d.y - ay * rdax, pz = d.z - az * rdax;
        const qx = wx - ax * wax, qy = wy - ay * wax, qz = wz - az * wax;
        const dd = Math.max(px * px + py * py + pz * pz, 1e-4);
        const tc = -(qx * px + qy * py + qz * pz) / dd;
        if (tc <= 0) continue;
        const m2 = (qx + px * tc) ** 2 + (qy + py * tc) ** 2 + (qz + pz * tc) ** 2;
        const r = a.w + (b.w - a.w) * clamp((wax + rdax * tc) / len, 0, 1);
        if (m2 >= r * r) continue;
        const hit = Math.max(0, tc - Math.sqrt((r * r - m2) / dd));
        const s = (wax + rdax * hit) / len;
        if (s > -0.15 && s < 1.15) lim = Math.min(lim, hit);
      }
    }
    for (let i = 0; i < this.nPlane; i++) {
      const p = this.plane[i];
      const fall = p.x * d.x + p.y * d.y + p.z * d.z;
      if (fall < -0.02) lim = Math.min(lim, Math.max(0, (p.x * o.x + p.y * o.y + p.z * o.z - p.w) / -fall));
    }
    return lim;
  }
}

// ---------- One cell ----------

/** Even directions over a ball, to measure how much room a cell has. */
const PROBES = Array.from({ length: 36 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 36;
  const r = Math.sqrt(1 - y * y);
  return new THREE.Vector3(Math.cos(i * 2.39996) * r, y, Math.sin(i * 2.39996) * r);
});

/** Where each arm of a macrophage leaves the body and points, in its own frame. */
const ARM_DIRS = [
  [0.75, 0.05, 0.65], [-0.8, -0.1, 0.6], [0.3, 0.65, 0.7], [-0.35, -0.6, 0.72], [0.15, -0.1, 1], [-0.95, 0.35, -0.15], [0.7, -0.35, -0.62],
].map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize());

const SIDE_COLORS = { me: lin("#c4f22a"), mate: lin("#39b6ff"), foe: lin("#000000") };
const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const forward = new THREE.Vector3();
const basis = new THREE.Matrix4();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const turn = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

class Cell {
  readonly mesh: THREE.Mesh;
  private readonly u;
  private readonly around = new Around();
  private readonly last = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly facing = new THREE.Quaternion();
  private readonly found = new THREE.Vector3(1e9, 0, 0);
  private foundFor: Where = 1e9;
  private foundAge = 0;
  /** Free room around it, summed over the probes. */
  private volume = PROBES.length;
  private phase = 0;
  private pol = 0;
  private dull = 1;
  private bulge = 1;
  private most = 99;
  private stretch = 0;
  private reach = 0;
  private flash = 0;
  private health = 1;
  /** Seconds since the wind-up began, -1 when not striking. */
  private strike = -1;
  private bite = 9;
  private bitten = false;
  private cup = 0;
  private hides = 0;
  private fresh = true;

  constructor(readonly kind: Looked, geometry: THREE.BufferGeometry, material: THREE.ShaderMaterial, private seed: number) {
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.u = material.uniforms;
    // The obstacle arrays are the cell's own: it fills them and the shader reads them.
    this.u.uEll.value = this.around.ell;
    this.u.uCapA.value = this.around.capA;
    this.u.uCapB.value = this.around.capB;
    this.u.uPlane.value = this.around.plane;
  }

  /** How much of it lies between the lens and one of these points, 0..1. Then it turns thin: three of them can hide a whole fight. */
  private covers(see: readonly V3[], R: number): number {
    const cam = env.uCam.value;
    let most = 0;
    for (const p of see) {
      const far = tmp.set(p.x, p.y, p.z).sub(cam).length();
      const to = tmp2.copy(this.u.uCentre.value as THREE.Vector3).sub(cam);
      const along = to.dot(tmp.divideScalar(far || 1));
      const aside = Math.sqrt(Math.max(0, to.lengthSq() - along * along));
      // Its near side has to be before the point, not behind it.
      if (along > 0 && along - Math.sqrt(Math.max(0, R * R - aside * aside)) < far - 1.5) most = Math.max(most, 1 - smoothstep(R * 0.75, R * 1.15, aside));
    }
    return most;
  }

  /** Gives the mesh to another cell of the same kind. */
  reset(id: number): void {
    this.seed = (id * 0.6180339) % 1;
    this.fresh = true;
    this.strike = -1;
    this.bite = 9;
    this.cup = 0;
    this.flash = 0;
    this.hides = 0;
    this.velocity.set(0, 0, 0);
    this.foundFor = 1e9;
  }

  /** `see`: what the player must not lose sight of. */
  update(s: ImmuneState, dt: number, obstacles: Obstacles, see: readonly V3[]): void {
    const rule = IMMUNE[this.kind];
    const R = rule.r;
    const u = this.u;
    const at = u.uCentre.value as THREE.Vector3;
    at.set(s.x, s.y, s.z);
    if (this.fresh) {
      this.last.copy(at);
      this.health = s.health;
      this.phase = this.seed * 40;
    }
    const smooth = (rate: number) => (this.fresh ? 1 : 1 - Math.exp(-dt * rate));
    if (dt > 0) {
      tmp.copy(at).sub(this.last).divideScalar(dt);
      // A jump is a respawn or a squeeze through a wall, not speed.
      if (tmp.length() > 60) tmp.set(0, 0, 0);
      this.velocity.lerp(tmp, smooth(5));
    }
    this.last.copy(at);

    const mood = s.mood;
    const striking = mood === "striking";
    const angry = mood === "hunting" || striking;
    const going = clamp(Math.max(s.speed, this.velocity.length()) / rule.speed, 0, 1);
    const pol = mood === "calm" ? 0.15 + 0.35 * going : mood === "searching" ? 0.4 + 0.4 * going : 0.75 + 0.25 * going;
    this.pol += (pol - this.pol) * smooth(2.5);
    this.dull += ((mood === "calm" ? 1 : mood === "searching" ? 0.35 : 0) - this.dull) * smooth(4);
    this.phase += dt * (mood === "calm" ? 0.45 : mood === "searching" ? 1 : 1.9);

    // Which way the front points: at its prey, else where it is going.
    const prey = angry && s.onMe ? tmp.copy(env.uMe.value).sub(at) : null;
    if (prey && prey.lengthSq() > 0.5) forward.copy(prey);
    else if (this.velocity.lengthSq() > 1.5) forward.copy(this.velocity);
    else {
      const f = lookDir(s.yaw, 0);
      forward.set(f.x, f.y, f.z);
    }
    forward.normalize();
    right.crossVectors(Math.abs(forward.y) > 0.93 ? tmp2.set(0, 0, 1) : UP, forward).normalize();
    up.crossVectors(forward, right);
    turn.setFromRotationMatrix(basis.makeBasis(right, up, forward));
    if (this.fresh) this.facing.copy(turn);
    else this.facing.rotateTowards(turn, dt * (angry ? 6 : 2.5));
    const frame = (u.uFrame.value as THREE.Matrix3).setFromMatrix4(basis.makeRotationFromQuaternion(this.facing));

    this.strikeStep(striking, rule.windup, dt);

    if (s.health < this.health - 0.005) this.flash = 1;
    this.health = s.health;
    this.flash = Math.max(0, this.flash - dt * 6);

    // In a vessel the body draws out long, so more of the vessel has to be known.
    const extent = R * SHAPES[this.kind].extent * (s.where === TUBE ? 1.35 : 1);
    this.foundAge += dt;
    const fresh = s.where !== this.foundFor || at.distanceToSquared(this.found) > 1 || this.foundAge > 0.4;
    if (fresh) {
      obstacles.find(this.around, s.where, at, extent);
      this.found.copy(at);
      this.foundFor = s.where;
      this.foundAge = 0;
    }
    const a = this.around;
    u.uNEll.value = a.nEll;
    u.uBoxFrom.value = a.boxFrom;
    u.uNCap.value = a.nCap;
    u.uInside.value = a.inside ? 1 : 0;
    u.uNPlane.value = a.nPlane;

    // Flesh that has no room on one side goes out on the others.
    if (fresh) {
      this.volume = 0;
      for (const d of PROBES) this.volume += (Math.min(R, a.limit(at, d)) / R) ** 3;
    }
    const { volume } = this;
    const lost = PROBES.length / Math.max(volume, PROBES.length * 0.2);
    const tubeAxis = u.uAxis.value as THREE.Vector3;
    if (a.inside && a.nCap > 0) tubeAxis.set(a.capB[0].x - a.capA[0].x, a.capB[0].y - a.capA[0].y, a.capB[0].z - a.capA[0].z).normalize();
    else tubeAxis.copy(forward);
    this.bulge += (clamp(lost ** 0.4, 1, a.inside ? 1.12 : 1.42) - this.bulge) * smooth(7);
    // How far any part may reach: far in the open, less the tighter it is all round.
    const room = R * Math.cbrt(volume / PROBES.length);
    this.most += ((lost < 1.08 ? R * 4 : room * 1.25 + R * 0.34) - this.most) * smooth(7);
    u.uMost.value = this.most;
    u.uTight.value = clamp((this.bulge - 1.04) * 2.6, 0, 0.9);
    this.stretch += ((a.inside ? clamp((lost - 1) * 0.75, 0, 1.15) : 0) - this.stretch) * smooth(5);

    u.uR.value = R * (this.kind === "neutrophil" ? 0.98 : this.kind === "tcell" ? 1.02 : 0.95);
    u.uCore.value = rule.core;
    u.uVeil.value = 1 - smoothstep(R * 1.05, R * 1.6, at.distanceTo(env.uCam.value));
    this.hides += (this.covers(see, R) - this.hides) * smooth(8);
    u.uHides.value = this.hides * 0.88;
    u.uPol.value = this.pol;
    u.uPhase.value = this.phase;
    u.uCup.value = this.cup;
    u.uSnap.value = this.bite < 0.32 ? Math.sin((this.bite / 0.32) * Math.PI) ** 0.6 : 0;
    u.uRagged.value = smoothstep(0.02, 0.85, 1 - s.health);
    u.uBulge.value = this.bulge;
    u.uStretch.value = this.stretch;
    u.uSeed.value = this.seed;
    u.uDull.value = this.dull;
    u.uFlash.value = this.flash;
    (u.uSide.value as THREE.Color).copy(SIDE_COLORS[s.side]);
    u.uSideK.value = s.side === "foe" ? 0 : 1;

    this.nucleus(at, R, frame);
    if (this.kind === "macrophage") this.arms(at, R, frame, angry, dt);
    this.fresh = false;
  }

  /** Wind up, hold the mouth open, snap. */
  private strikeStep(striking: boolean, windup: number, dt: number): void {
    if (striking) {
      if (this.strike < 0) {
        this.strike = 0;
        this.bitten = false;
      }
      this.strike += dt;
      if (this.strike >= windup && !this.bitten) {
        this.bitten = true;
        this.bite = 0;
      }
    } else {
      // The blow lands as the mood ends, which can be a frame before the clock here says so.
      if (this.strike >= windup * 0.6 && !this.bitten) this.bite = 0;
      this.strike = -1;
    }
    this.bite += dt;
    const open = this.strike >= 0 && !this.bitten ? smoothstep(0, windup * 0.8, this.strike) : 0;
    this.cup += (open - this.cup) * (1 - Math.exp(-dt * (open > this.cup ? 30 : 16)));
  }

  private local(out: THREE.Vector3, at: THREE.Vector3, frame: THREE.Matrix3, x: number, y: number, z: number, keep: number): THREE.Vector3 {
    out.set(x, y, z).applyMatrix3(frame);
    const len = out.length();
    if (len < 1e-4) return out.copy(at);
    out.divideScalar(len);
    const lim = this.around.limit(at, out);
    return out.multiplyScalar(Math.max(0, Math.min(len * this.bulge, lim - keep))).add(at);
  }

  private nucleus(at: THREE.Vector3, R: number, frame: THREE.Matrix3): void {
    const lobes = this.u.uLobe.value as THREE.Vector4[];
    const bubbles = this.u.uBubble.value as THREE.Vector4[];
    const t = this.phase;
    let n = 0;
    let b = 0;
    const lobe = (x: number, y: number, z: number, r: number) => {
      const p = this.local(tmp2, at, frame, x * R, y * R, z * R, r * R * 1.1);
      lobes[n++].set(p.x, p.y, p.z, r * R);
    };
    if (this.kind === "neutrophil") {
      // Four lobes strung on a thread, toward the rear of the cell.
      const sway = (i: number) => Math.sin(t * 0.8 + i * 2.1 + this.seed * 9) * 0.05;
      const at4 = [[-0.38, 0.14, 0.1], [-0.08, 0.34, -0.2], [0.33, 0.18, -0.02], [0.2, -0.06, -0.44]];
      const size = [0.235, 0.215, 0.25, 0.2];
      at4.forEach(([x, y, z], i) => lobe(x, y + sway(i), z, size[i]));
      for (let i = 0; i < 3; i++) {
        const [a, b] = [at4[i], at4[i + 1]];
        lobe((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.04, (a[2] + b[2]) / 2, 0.095);
      }
    } else if (this.kind === "macrophage") {
      // A kidney: a bent row of overlapping balls.
      for (let i = 0; i < 5; i++) {
        const k = (i - 2) / 2;
        lobe(k * 0.34, 0.1 + 0.05 * Math.sin(t * 0.4), -0.22 + k * k * 0.26, 0.235 - 0.035 * (1 - k * k));
      }
      for (let i = 0; i < BUBBLES; i++) {
        const a = i * 2.4 + this.seed * 6 + t * 0.12;
        const r = 0.11 + 0.08 * ((i * 0.37 + this.seed) % 1);
        const p = this.local(tmp2, at, frame, Math.cos(a) * 0.55 * R, Math.sin(a * 1.7) * 0.34 * R, (0.22 + 0.3 * Math.sin(a)) * R, r * R * 1.2);
        bubbles[b++].set(p.x, p.y, p.z, r * R);
      }
    } else {
      // Nearly all nucleus.
      lobe(0, 0.02, 0.05, 0.68);
    }
    this.u.uNLobe.value = n;
    this.u.uNBubble.value = b;
  }

  private arms(at: THREE.Vector3, R: number, frame: THREE.Matrix3, angry: boolean, dt: number): void {
    const A = this.u.uArmA.value as THREE.Vector3[];
    const B = this.u.uArmB.value as THREE.Vector3[];
    const C = this.u.uArmC.value as THREE.Vector3[];
    this.reach += ((angry ? 1 : 0) - this.reach) * (this.fresh ? 1 : 1 - Math.exp(-dt * 2.5));
    const t = this.phase;
    const cup = this.cup;
    const bite = this.u.uSnap.value as number;
    for (let i = 0; i < ARMS; i++) {
      const d = ARM_DIRS[i];
      const front = i < 5 ? this.reach : 0;
      // Each arm feels about on its own clock.
      const out = 1.5 + 0.45 * Math.sin(t * 0.7 + i * 2.3 + this.seed * 8);
      const wx = Math.sin(t * 0.9 + i * 1.7) * 0.22;
      const wy = Math.cos(t * 0.75 + i * 2.9) * 0.22;
      // Hunting, the front arms swing round toward the prey; winding up they spread wide of the mouth, then close.
      const spread = 0.55 + cup * 1.7 - bite * 0.5;
      const wide = 1 + cup * 0.75;
      const tx = d.x * out * (1 - front) + (d.x * spread + wx * 0.4) * front;
      const ty = d.y * out * (1 - front) + (d.y * spread + wy * 0.4) * front;
      const tz = d.z * out * (1 - front) + (2.05 - cup * 0.9 + bite * 0.2 + 0.12 * Math.sin(t * 2 + i)) * front;
      // The middle arm would stand in the open mouth, so it ducks under.
      const duck = i === 4 ? cup * 2.6 : 0;
      this.local(A[i], at, frame, d.x * R * 0.55, d.y * R * 0.5, d.z * R * 0.55, 0.5);
      this.local(B[i], at, frame, (d.x * 1.55 * wide + wx) * R, (d.y * 1.35 * wide + wy - duck) * R, (d.z * 1.4 + front * 0.2 - cup * 0.5) * R, 0.6);
      this.local(C[i], at, frame, (tx + wx) * R, (ty + wy - duck) * R, tz * R, 0.7);
    }
    this.u.uArmR.value = R * 0.2;
  }
}

// ---------- The view ----------

export class ImmuneView {
  readonly group = new THREE.Group();
  private readonly obstacles: Obstacles;
  private readonly geometry = new Map<Looked, THREE.BufferGeometry>();
  private readonly live = new Map<number, Cell>();
  private readonly spare: Record<Looked, Cell[]> = { neutrophil: [], macrophage: [], tcell: [] };
  private readonly seen = new Set<number>();

  constructor(space: Space, private readonly quality: "high" | "low") {
    this.obstacles = new Obstacles(space);
  }

  private material(kind: Looked): THREE.ShaderMaterial {
    const shape = SHAPES[kind];
    const vectors = (n: number) => Array.from({ length: n }, () => new THREE.Vector3());
    const fours = (n: number) => Array.from({ length: n }, () => new THREE.Vector4());
    const value = <T>(v: T) => ({ value: v });
    return shader(VERT, FRAG, {
      uR: value(1), uCore: value(1), uPol: value(0), uPhase: value(0), uCup: value(0), uSnap: value(0), uRagged: value(0), uBulge: value(1), uStretch: value(0), uSeed: value(0), uMost: value(99), uGape: value(shape.gape), uTight: value(0), uVeil: value(0), uHides: value(0),
      uCentre: value(new THREE.Vector3()), uAxis: value(new THREE.Vector3(0, 0, 1)), uFrame: value(new THREE.Matrix3()),
      uEll: value([]), uNEll: value(0), uBoxFrom: value(0), uCapA: value([]), uCapB: value([]), uNCap: value(0), uInside: value(0), uPlane: value([]), uNPlane: value(0),
      uArmA: value(vectors(ARMS)), uArmB: value(vectors(ARMS)), uArmC: value(vectors(ARMS)), uArmR: value(1),
      uBody: value(lin(shape.body)), uShade: value(lin(shape.shade)), uNuc: value(lin("#6b3cff")), uGrainColor: value(lin(shape.grain)), uDanger: value(lin("#ff2146")),
      uSide: value(new THREE.Color()), uDull: value(0), uSideK: value(0), uFlash: value(0), uGrainScale: value(shape.grainScale * 2.2), uGrain: value(shape.grainAmount),
      uLobe: value(fours(LOBES)), uNLobe: value(0), uBubble: value(fours(BUBBLES)), uNBubble: value(0),
    }, { defines: { [kind.toUpperCase()]: 1 }, side: THREE.DoubleSide });
  }

  private take(kind: Looked, id: number): Cell {
    const old = this.spare[kind].pop();
    if (old) {
      old.reset(id);
      return old;
    }
    let geometry = this.geometry.get(kind);
    if (!geometry) {
      geometry = geometryFor(kind, this.quality);
      this.geometry.set(kind, geometry);
    }
    const cell = new Cell(kind, geometry, this.material(kind), (id * 0.6180339) % 1);
    this.group.add(cell.mesh);
    return cell;
  }

  update(list: ImmuneState[], dt: number, see: readonly V3[]): void {
    this.seen.clear();
    for (const s of list) {
      if (s.kind === "twin") continue;
      this.seen.add(s.id);
      let cell = this.live.get(s.id);
      if (!cell || cell.kind !== s.kind) {
        if (cell) this.drop(s.id, cell);
        cell = this.take(s.kind, s.id);
        this.live.set(s.id, cell);
      }
      cell.mesh.visible = Math.hypot(s.x - env.uCam.value.x, s.y - env.uCam.value.y, s.z - env.uCam.value.z) < SEEN;
      if (cell.mesh.visible) cell.update(s, dt, this.obstacles, see);
    }
    for (const [id, cell] of this.live) if (!this.seen.has(id)) this.drop(id, cell);
  }

  private drop(id: number, cell: Cell): void {
    cell.mesh.visible = false;
    this.live.delete(id);
    this.spare[cell.kind].push(cell);
  }
}
