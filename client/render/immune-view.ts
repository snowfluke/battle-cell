import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { clamp, lookDir, smoothstep, type V3 } from "../../shared/math.ts";
import { IMMUNE, type ImmuneKind } from "../../shared/rules.ts";
import { OPEN, type Space, type Where } from "../../shared/land.ts";
import type { Doer, ImmuneState } from "../state.ts";
import { ball } from "./ball.ts";
import { PARTS, env, glass, lin, shader } from "./shaders.ts";
import { SIDE_HEX } from "./shots-view.ts";

/**
 * The body's own white cells. The game moves only a small core through gaps, so the drawn cell, several times wider,
 * has to give way to whatever is near. Each vertex lies on a ray from the core. The ground, every cell and every post
 * near by count as a flat wall where they come closest, so that how far a ray gets changes smoothly from one ray to
 * the next; what is lost there is pushed out where there is room. Where that is not exact the cell sinks a little into
 * what is there, which nobody sees. Stopped by the true shapes it tore: one ray hit an edge and the next one missed.
 *
 * What it is up to has to be seen at a glance, by shape and light alone. Calm, it is scenery: solid, matt and dull, its
 * arms and hairs drawn in. Looking or coming, it is icy white with a cold edge and a glow, and reaches ahead. Winding up, it
 * swells, flares white, opens a mouth full of teeth, and a ring on the ground shows how far the blow goes. One that fights for a germ has its edge, glow and ring in that side's colour.
 *
 * It is solid. Only where it would hide the player's germ, or the lens is in it, it turns into a soft veil, one layer deep:
 * with all of its folds seen through each other it looked like broken glass.
 */

export type Looked = Exclude<ImmuneKind, "twin">;

/** The ground, and the nearest cells and posts. */
const PLANES = 8;
/** Closer to the core than this share of its radius nothing presses the body in, or it would be pulled out to a blade beside what it touches. */
const DENT = 0.55;
const LOBES = 8;
const BUBBLES = 5;
const ARMS = 7;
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
  neutrophil: { extent: 2.05, gape: 0.62, detail: { high: 20, low: 14 }, body: "#e4eaee", shade: "#66707f", grain: "#b4c0cc", grainScale: 0.19, grainAmount: 0.75 },
  macrophage: { extent: 2.4, gape: 0.46, detail: { high: 22, low: 15 }, body: "#dbe2e6", shade: "#5b6573", grain: "#a3aebb", grainScale: 0.09, grainAmount: 0.45 },
  tcell: { extent: 1.9, gape: 0.66, detail: { high: 12, low: 10 }, body: "#eef4f7", shade: "#707b8c", grain: "#c6d2de", grainScale: 0.2, grainAmount: 0.3 },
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
  if (kind === "macrophage") for (let i = 0; i < ARMS; i++) addArm(m, i, high ? 14 : 10, high ? 12 : 9);
  if (kind === "tcell") addVilli(m, high ? 130 : 56, high ? 5 : 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(m.position, 3));
  g.setAttribute("part", new THREE.Float32BufferAttribute(m.part, 4));
  g.setIndex(m.index);
  return g;
}

// ---------- Shaders ----------

/** Round the player's germ, as it stands on the screen, all light of a white cell is held down: the germ stays the brightest thing. */
const COLLAR = /* glsl */ `float collar(vec3 world) {
  vec3 me = uMe - uCam, v = world - uCam; float along = dot(v, me) / max(dot(me, me), 0.01);
  return along <= 0.0 ? 1.0 : mix(0.34, 1.0, smoothstep(1.6, 4.6, length(v - me * along) / max(along, 1.0)));
}`;

const VERT = /* glsl */ `
uniform highp sampler3D uNoise;
uniform float uTime, uR, uCore, uPol, uPhase, uCup, uSnap, uRagged, uBulge, uSeed, uMost, uGape, uTight, uAlert, uReach;
uniform vec3 uCentre; uniform mat3 uFrame;
uniform vec4 uPlane[${PLANES}]; uniform int uNPlane;
uniform vec3 uArmA[${ARMS}], uArmB[${ARMS}], uArmC[${ARMS}];
uniform float uArmR;
in vec4 part;
out vec3 vWorld; out vec3 vN; out float vCup; out float vContact; out float vThin; out float vPart;

float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }

/** How far the body may reach from its core along rd before it meets something. */
float limitAlong(vec3 rd) {
  float lim = ${FAR}.0;
  for (int i = 0; i < ${PLANES}; i++) {
    if (i >= uNPlane) break;
    float into = max(-dot(uPlane[i].xyz, rd), 0.02);
    // The ground is flat. What else presses on it leaves a round dent: cut off flat, the cell showed faces and straight edges like a shard.
    if (i > 0) into *= into;
    lim = smin(lim, max(dot(uPlane[i].xyz, uCentre) - uPlane[i].w, uR * ${DENT}) / into, uR * 0.34);
  }
  return lim;
}

/** The free shape, in its own frame, in radii. z is the front. cup is how much a point lines the open mouth. */
vec3 form(vec3 d, float calmed, out float cup, out float thin) {
  float t = uPhase;
  float wave = textureLod(uNoise, d * 0.33 + uSeed + vec3(t * 0.021, -t * 0.017, t * 0.013), 0.0).g - 0.5;
  vec3 p = d;
  thin = 0.0;
  // Asleep it is smooth and round. The ruffles come out as it wakes.
  calmed *= 0.4 + 0.6 * uAlert;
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
  float fold = 1.0 - smoothstep(0.0, 0.36, abs(n - 0.5));
  p *= 1.0 + edge * (fold * fold * 0.19 - 0.05) * (0.5 + 0.5 * pol) * calmed;
  p.y += edge * sin(d.x * 6.0 + t * 1.6) * 0.09;
  p.xy *= 1.0 + 0.1 * pol * sin(z * 5.5 + t * 3.1) * (1.0 - front);
  thin = front * pol;
#endif
#ifdef MACROPHAGE
  p *= 0.94 + wave * 0.48;
  float r1 = textureLod(uNoise, d * 0.62 + vec3(uSeed, t * 0.022, 0.0), 0.0).g;
  float r2 = textureLod(uNoise, d * 0.8 + vec3(-t * 0.028, uSeed, 0.3), 0.0).a;
  // Standing folds of membrane, like crumpled cloth, where the noise crosses its middle.
  float ridge = 1.0 - smoothstep(0.0, 0.34, abs(r1 - 0.5));
  float fold = 1.0 - smoothstep(0.0, 0.34, abs(r2 - 0.5));
  p *= 1.0 + (ridge * ridge * 0.17 + fold * fold * 0.05 - 0.07) * calmed;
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
#ifndef TCELL
  // It reaches out ahead of itself, toward whoever it has found: three thick fingers that feel forward in turn.
  float stab = pow(max(dot(d, vec3(0.0, 0.1, 0.995)), 0.0), 34.0) + pow(max(dot(d, vec3(0.62, -0.16, 0.768)), 0.0), 46.0) * (0.75 + 0.25 * sin(t * 2.6)) + pow(max(dot(d, vec3(-0.56, 0.34, 0.756)), 0.0), 46.0) * (0.75 + 0.25 * sin(t * 2.6 + 2.4));
  p *= 1.0 + uReach * (1.0 - uCup) * stab * 0.62;
#else
  p.z += uReach * (1.0 - uCup) * 0.45 * pow(max(d.z, 0.0), 10.0);
#endif
  // Winding up it swells.
  p *= 1.0 + 0.2 * uCup;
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
    // Dented and no more. Torn to shreds, its triangles stood out as large flat shards.
    p *= 1.0 - uRagged * (0.2 * (1.0 - smoothstep(0.1, 0.6, pits)) - 0.08 * shred);
  }
  return p;
}

/** The finished surface in the world in the direction d, squeezed by what is around. */
vec3 surfaceAt(vec3 d, out float cup, out float thin, out float contact) {
  // Squeezed all round, a cell has no slack for ruffles.
  vec3 v = uFrame * form(d, 1.0 - uTight, cup, thin) * uR;
  float len = length(v);
  vec3 dir = v / max(len, 1e-4);
  float want = len * uBulge;
  float lim = limitAlong(dir);
  // Pressed against something, the folds are ironed flat.
  if (lim < want * 1.15) {
    float press = clamp((want * 1.15 - lim) / (uR * 0.5), 0.0, 1.0);
    float smoothLen = length(form(d, (1.0 - press) * (1.0 - uTight), cup, thin)) * uR;
    want *= smoothLen / max(len, 1e-4);
  }
  float got = smin(want, lim - 0.12, uR * 0.3);
  // Squeezed, it reaches into a gap with a round bulge, not a blade.
  got = smin(got, uMost, uR * 0.5);
  // It never pinches thinner than this. A little of it may sit inside a cell, where nobody can see.
  got = max(got, min(want, max(uCore * 0.8, uR * 0.38)));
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
    if (part.x > 1.5) {
      float grow = 0.75 + 0.45 * sin(uPhase * 1.6 + part.w * 40.0);
      // Stubs while it sleeps. Awake it bristles, longest toward its prey.
      float len = uR * 0.165 * (0.16 + 0.84 * uAlert + 1.25 * uReach * smoothstep(0.1, 0.95, d.z)) * (0.6 + part.w * 0.7) * grow * (1.0 - contact * 0.8) * (1.0 - smoothstep(0.0, 0.3, uCup) * smoothstep(0.0, 0.2, cup));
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
    float r = uArmR * stretched * (mix(1.0, 0.52, smoothstep(0.0, 0.7, t)) + 0.13 * smoothstep(0.68, 0.84, t)) * knob * sqrt(max(0.0, 1.0 - tip * tip * 0.995));
    p = at + ring * r;
    n = ring;
    cup = 0.0;
    thin = t;
  }
  vWorld = p; vN = n; vCup = cup * step(part.x, 0.5); vContact = contact; vThin = thin;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const FRAG = /* glsl */ `
uniform vec3 uBody, uShade, uNuc, uGrainColor, uEdge, uCentre; uniform mat3 uFrame;
uniform float uR, uCup, uSnap, uAlert, uTurned, uCharge, uFlash, uRagged, uSeed, uGrainScale, uGrain;
uniform vec4 uLobe[${LOBES}]; uniform int uNLobe;
uniform vec4 uBubble[${BUBBLES}]; uniform int uNBubble; uniform float uVeil, uHides;
in vec3 vWorld; in vec3 vN; in float vCup; in float vContact; in float vThin; in float vPart;
out vec4 frag;

${COLLAR}
float sphereHit(vec3 ro, vec3 rd, vec4 s) { vec3 o = ro - s.xyz; float b = dot(o, rd); float h = b * b - dot(o, o) + s.w * s.w; return h < 0.0 ? 1e5 : max(-b - sqrt(h), 0.0) + step(-b + sqrt(h), 0.0) * 1e5; }

void main() {
  // Where it is in the way it turns into a veil, one layer deep: see Cell.under.
  float veiled = max(uHides, uVeil);
  bool within = distance(uCam, uCentre) < uR * 1.15;
  // Both sides are drawn, as a fold can turn a piece of the surface inside out and would leave a hole with a jagged rim. Where a hole
  // is meant, the inner side is cut wider, or one would look into the cell through it.
  float inner = gl_FrontFacing || veiled > 0.0 ? 0.0 : 1.0;
  // A solid one opens round the line to the germ and next to the lens. A veil has no holes: their ragged rims looked like something broken.
  partForPlayer(vWorld, mix(2.3 + 5.0 * inner, -12.0, smoothstep(0.0, 0.5, veiled)));
  float lens = distance(uCam, vWorld);
  // With the lens inside a cell, its hairs would be left floating: they go first.
  if (vPart > 1.5) cut(lens - 8.0);
  // An arm next to the lens is a bar across the picture, and in a veil it is one more: neither is drawn.
  else if (vPart > 0.5) cut(min(lens - 11.0, (0.5 - veiled) * 20.0));
  // A white cell is larger than the way from the lens to the player. Next to the lens it would be a white sheet over everything.
  cut(lens - (6.0 + 8.0 * inner) * (1.0 - veiled));
  vec3 V = normalize(uCam - vWorld);
  // The edge goes by the outline of the whole, not by each fold and facet of the surface: with a line on every one it looked like crumpled glass.
  vec3 round = normalize(vN);
  if (vPart < 0.5) round = normalize(mix(round, normalize(vWorld - uCentre), 0.55));
  float turnedAway = 1.0 - abs(dot(round, V));
  // As a veil it goes by how far a point is, with the germ at 1. Nearer than the germ there is only a soft outline, and next to the lens nothing,
  // where its triangles would stand large and flat. Beyond the germ it is all but solid: that hides nothing, and it is what makes it one big cell.
  // With the lens inside it is an even milk: any shading of it from there showed flat faces and straight edges.
  float alpha = 1.0;
  if (veiled > 0.0) {
    float far = lens / max(distance(uCam, uMe), 1.0);
    float thin = mix(0.06, 0.55, smoothstep(0.3, 0.9, turnedAway)) * smoothstep(0.35, 0.85, far) * collar(vWorld);
    thin = mix(thin, 0.9, smoothstep(0.98, 1.2, far));
    if (within) thin = 0.1 + 0.14 * uCharge;
    // Nor is it drawn where it lies on the ground: what is pressed flat there made sheets with straight edges under the germ.
    alpha = mix(1.0, thin * smoothstep(0.1, 1.6, vWorld.y - groundAt(vWorld.xz)), veiled);
  }
  // What cannot be seen must not be written to the depth either: see Cell.under.
  if (alpha < 0.02) discard;
#ifdef DEPTH
  frag = vec4(0.0);
  return;
#endif
  // The inner side fills where a fold has turned the surface inside out, and behind the hole next to the lens: lit as round, and nothing else, which costs next to nothing.
  if (inner > 0.0) {
    float lit = 0.5 - 0.5 * dot(normalize(vN), uKey);
    frag = vec4(tone(mix(mix(vec3(0.07, 0.048, 0.062), vec3(0.36, 0.29, 0.3), lit), mix(vec3(0.24, 0.31, 0.44), vec3(0.8, 0.87, 0.93), lit), uAlert)), shown);
    return;
  }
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
  float kernel = 0.0;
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
    kernel = 1.0 - veil;
  }

  // A soft white edge, as light comes through the thin parts.
  float fres = pow(1.0 - ndv, 2.6);
  col += uBody * fres * (0.34 + 0.25 * vThin);
  col *= 1.0 - 0.32 * vContact;
  if (vPart > 1.5) col = mix(col, uBody * 0.96, vThin * 0.6 * uAlert) * (0.78 + 0.22 * fres + 0.12 * key);
  vec3 H = normalize(uKey + V);
  // Matt while it sleeps.
  col += vec3(1.0, 0.98, 0.96) * (pow(max(dot(N, H), 0.0), 60.0) * 0.3 + pow(max(dot(N, H), 0.0), 12.0) * 0.06) * uAlert;
  col *= 1.0 - uRagged * 0.42 * smoothstep(0.5, 0.72, textureLod(uNoise, local * (0.9 / uR) + 0.7, 0.0).r);

  // Everything above is only the cell's own light and dark. What it is up to decides what that looks like.
  float shape = dot(col, vec3(0.3, 0.55, 0.15));
  // Asleep: a solid, dull, matt body, warm like what it lies on. Its nucleus is only just there: dark and clear, the lobes looked like the eyes of a skull.
  vec3 asleep = mix(vec3(0.07, 0.048, 0.062), vec3(0.36, 0.29, 0.3), smoothstep(0.05, 0.85, mix(shape, 0.3 + 0.35 * key, kernel * 0.7)));

  // Awake: icy white, shaded enough to be round, its nucleus and grain showing.
  vec3 awake = mix(vec3(0.24, 0.31, 0.44), vec3(0.8, 0.87, 0.93), smoothstep(0.0, 0.8, shape + 0.2 * ndv - 0.04));
  awake *= 1.0 - 0.3 * clamp(grains * uGrain, 0.0, 1.0);
  awake = mix(awake, uNuc * (0.7 + 0.6 * key), kernel * 0.75);
  awake = mix(awake, uEdge * (0.25 + 0.5 * shape), uTurned * 0.3);

  // Close to the lens it takes up much of the picture: then it is dimmer, or the germ would be lost in it.
  float away = smoothstep(uR * 2.3, uR * 4.8, distance(uCam, uCentre));
  // The open mouth before the blow: a row of teeth round a dark throat, the same as the mark of a bite on the screen. A real one closes over its prey with a
  // ruffled lip. Painted like that, with rings of light running into it, three of three took it for a cave, and one wanted to hide in it.
  float mouth = smoothstep(0.0, 0.4, max(uCup, uSnap)) * smoothstep(0.02, 0.13, vCup);
  if (mouth > 0.0) {
    vec3 lips = mix(vec3(0.6, 0.66, 0.74), vec3(1.1, 1.2, 1.3), away);
    float gap = abs(fract(atan(local.y, local.x) * (19.0 / 6.28318) + uSeed) - 0.5) * 2.0, tip = (vCup - 0.13) / 0.2;
    vec3 gullet = mix(vec3(0.014, 0.022, 0.05), vec3(0.95, 1.02, 1.1) * (0.6 + 0.5 * key), smoothstep(-0.06, 0.06, 1.0 - tip - gap));
    awake = mix(awake, mix(lips, gullet, smoothstep(0.09, 0.13, vCup)), clamp(mouth * 1.3, 0.0, 1.0));
  }
  // The flare: it goes white as the blow comes, all but the throat, and stays round.
  vec3 flare = mix(vec3(0.5, 0.57, 0.68), vec3(0.93, 1.02, 1.12), away) * (0.4 + 0.85 * smoothstep(0.15, 0.85, shape));
  awake = mix(awake, flare, uCharge * 0.75 * (1.0 - smoothstep(0.06, 0.13, vCup)));
  awake *= mix(0.86, 1.0, away);
  // An arm is all outline: only its very rim is lit, or it is a flat white blade.
  float edge = smoothstep((vPart > 0.5 ? 0.68 : 0.42) - 0.08 * max(uTurned, uCharge), 0.92 + 0.08 * step(0.5, vPart), turnedAway);
  awake = mix(awake, uEdge, edge * (0.8 + 0.2 * uTurned));

  col = mix(asleep, awake, uAlert);
  col = mix(col, vec3(1.4), smoothstep(0.35, 0.8, 1.0 - ndv) * uFlash);
  col *= mix(1.0, collar(vWorld), uAlert);
  if (within) col = mix(col, uBody * 0.75, uAlert * veiled);
  // Awake, the haze barely touches it.
  frag = vec4(tone(mix(col, foggy(col, vWorld), mix(0.85, 0.2, uAlert))), alpha * shown);
}`;

/** The glow round one that is awake. Only what stands out past the body is seen of it, as the rest is behind the body. */
const HALO_SIZE = 2.3;
const HALO_VERT = /* glsl */ `
uniform vec3 uCentre; uniform float uR;
out vec3 vWorld; out vec2 vUv;
void main() {
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vUv = position.xy * ${HALO_SIZE};
  vWorld = uCentre + (right * position.x + up * position.y) * uR * ${HALO_SIZE};
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;
const HALO_FRAG = /* glsl */ `
uniform vec3 uEdge; uniform float uGlow, uR;
in vec3 vWorld; in vec2 vUv; out vec4 frag;
${COLLAR}
void main() {
  float r = length(vUv);
  float lens = distance(uCam, vWorld);
  // A far one is small in the picture, so its glow spreads wider.
  float wide = smoothstep(22.0, 55.0, lens);
  float a = exp(-max(r - 0.95, 0.0) * mix(3.0, 1.5, wide)) * (1.0 - smoothstep(1.6, ${HALO_SIZE}, r)) * uGlow * (1.0 + 0.3 * wide) * smoothstep(uR * 0.6, uR * 2.0, lens);
  // Seen through the blood cells it is only a ring, or it would lie over the cell itself.
  a = min(a * collar(vWorld), 0.9);
  if (a < 0.004) discard;
  // It covers more than it adds: light added to the red of the body would come out pink.
  frag = vec4(tone(uEdge) * a, a * 0.8);
}`;

/** How far the blow goes: a ring on the ground, where a ball round the cell meets it. The ball itself was a glass dome that nobody could make sense of. */
const REACH_VERT = /* glsl */ `
uniform vec3 uCentre; uniform float uRad;
out vec3 vWorld; out vec3 vN;
void main() { vN = position; vWorld = uCentre + position * uRad; gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0); }`;
const REACH_FRAG = /* glsl */ `
uniform vec3 uEdge; uniform float uShow, uCharge;
in vec3 vWorld; in vec3 vN; out vec4 frag;
${COLLAR}
void main() {
  vec3 n = normalize(vN);
  // The ring is as wide over the ground where the ball lies flat on it as where it stands steeply on it.
  float ring = smoothstep(1.0, 0.0, abs(vWorld.y - groundAt(vWorld.xz) - 0.4) / (sqrt(1.0 - n.y * n.y) + 0.05));
  if (ring <= 0.0) discard;
  float a = ring * 0.85 * uShow * smoothstep(1.5, 5.0, distance(uCam, vWorld)) * collar(vWorld);
  frag = vec4(tone(uEdge) * a, a * 0.75);
}`;

// ---------- Obstacles ----------

/** What is near: the ground, cells, and whatever else stands on it. */
class Obstacles {
  constructor(private readonly space: Space) {}

  /** Fills `into` with what lies within `reach` of a point: the ground, then the nearest. */
  find(into: Around, where: Where, p: V3, reach: number): void {
    const { land } = this.space;
    into.count = 0;
    if (where !== OPEN) return;
    const floor = land.floor(p.x, p.z);
    const l = Math.hypot(land.gx, 1, land.gz);
    into.add(p, -land.gx / l, 1 / l, -land.gz / l, (p.y - floor) / l);
    const near: { x: number; y: number; z: number; away: number }[] = [];
    // The distance comes with its direction in `land.n`, until the next question.
    const take = (away: number) => {
      if (away < reach) near.push({ x: land.n.x, y: land.n.y, z: land.n.z, away });
    };
    for (const i of land.cellsNear(p.x, p.z)) if (!this.space.burst[i]) take(land.cellDistance(i, p.x, p.y, p.z));
    for (const i of land.solidsNear(p.x, p.z)) take(land.solidDistance(i, p.x, p.y, p.z));
    near.sort((a, b) => a.away - b.away);
    for (const o of near.slice(0, PLANES - 1)) into.add(p, o.x, o.y, o.z, o.away);
  }
}

/** The walls round one cell, in the layout the shader reads, and the same test for things placed on the CPU. */
class Around {
  readonly plane = Array.from({ length: PLANES }, () => new THREE.Vector4());
  count = 0;

  /** A wall `away` from p, whose normal points back at p. */
  add(p: V3, x: number, y: number, z: number, away: number): void {
    this.plane[this.count++].set(x, y, z, x * p.x + y * p.y + z * p.z - away);
  }

  /** Free distance from a point along a direction of length 1. As the shader has it, without its smoothing and with every wall flat, which keeps arms and nucleus further in. */
  limit(o: V3, d: THREE.Vector3): number {
    let lim = FAR;
    for (let i = 0; i < this.count; i++) {
      const p = this.plane[i];
      const into = -(p.x * d.x + p.y * d.y + p.z * d.z);
      if (into > 0.02) lim = Math.min(lim, Math.max(0, p.x * o.x + p.y * o.y + p.z * o.z - p.w) / into);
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

/** The body's cells are ice. A turned one, and its glow, are the colour of whom it fights for. */
const EDGE: Record<Doer, THREE.Color> = { body: lin("#f4fbff").multiplyScalar(1.15), me: lin(SIDE_HEX.me).multiplyScalar(1.25), mate: lin(SIDE_HEX.mate).multiplyScalar(1.4), foe: lin(SIDE_HEX.foe).multiplyScalar(1.4) };
/** Glow and ball of the body's own are a shade cooler than the edge: over the red of the body, pure white turns pink. */
const GLOW: Record<Doer, THREE.Color> = { ...EDGE, body: lin("#bcdcff") };
/** How awake it looks and how far it reaches ahead, by mood. */
const AWAKE: Record<ImmuneState["mood"], number> = { calm: 0, searching: 0.9, hunting: 1, striking: 1 };
const REACH: Record<ImmuneState["mood"], number> = { calm: 0, searching: 0.35, hunting: 1, striking: 1 };
const PACE: Record<ImmuneState["mood"], number> = { calm: 0.3, searching: 1, hunting: 1.9, striking: 1.9 };
/** The germ may be this much beyond a cell's reach and still be hit, as server/immune.ts has it. */
const GRACE = 1.4;
const quad = new THREE.PlaneGeometry(2, 2);
const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const forward = new THREE.Vector3();
const basis = new THREE.Matrix4();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const turn = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

class Cell {
  /** The body, its glow and the ball of its reach: shown and hidden as one. */
  readonly node = new THREE.Group();
  private readonly mesh: THREE.Mesh;
  /** The depth of a veil, drawn before its colour, so that only its nearest side is seen and not every fold through every other. */
  private readonly under: THREE.Mesh;
  private readonly body: THREE.ShaderMaterial;
  private readonly halo: THREE.Mesh;
  private readonly ball: THREE.Mesh;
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
  private alert = 0;
  private bulge = 1;
  private most = 99;
  private reach = 0;
  private flash = 0;
  private time = 0;
  private health = 1;
  /** Seconds since the wind-up began, -1 when not striking. */
  private strike = -1;
  private bite = 9;
  private bitten = false;
  private cup = 0;
  private hides = 0;
  private fresh = true;

  constructor(readonly kind: Looked, geometry: THREE.BufferGeometry, material: THREE.ShaderMaterial, sphere: THREE.BufferGeometry, private seed: number) {
    this.body = material;
    this.mesh = new THREE.Mesh(geometry, material);
    this.u = material.uniforms;
    this.under = new THREE.Mesh(geometry, shader(VERT, FRAG, this.u, { defines: { ...material.defines, DEPTH: 1 }, side: THREE.DoubleSide, transparent: true, colorWrite: false }));
    this.under.renderOrder = 9;
    const { uCentre, uR, uCharge } = this.u;
    const over = { transparent: true, depthWrite: false, premultipliedAlpha: true };
    const light = { value: new THREE.Color() };
    this.halo = new THREE.Mesh(quad, shader(HALO_VERT, HALO_FRAG, { uCentre, uR, uEdge: light, uGlow: { value: 0 } }, over));
    this.ball = new THREE.Mesh(sphere, shader(REACH_VERT, REACH_FRAG, { uCentre, uEdge: light, uCharge, uRad: { value: 1 }, uShow: { value: 0 } }, { ...over, side: THREE.DoubleSide }));
    this.halo.renderOrder = this.ball.renderOrder = 5;
    for (const m of [this.under, this.mesh, this.halo, this.ball]) m.frustumCulled = false;
    this.node.add(this.under, this.mesh, this.halo, this.ball);
    // The obstacle arrays are the cell's own: it fills them and the shader reads them.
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
    // One that fights for a germ never passes for scenery: whose it is has to be seen.
    const turned = s.side !== "body";
    const awake = Math.max(AWAKE[mood], turned ? 0.7 : 0);
    // It wakes at once and goes back to sleep slowly.
    this.alert += (awake - this.alert) * smooth(awake > this.alert ? 12 : 3);
    this.reach += (REACH[mood] - this.reach) * smooth(3.5);
    this.phase += dt * PACE[mood];
    this.time += dt;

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

    const extent = R * SHAPES[this.kind].extent;
    this.foundAge += dt;
    const fresh = s.where !== this.foundFor || at.distanceToSquared(this.found) > 1 || this.foundAge > 0.4;
    if (fresh) {
      obstacles.find(this.around, s.where, at, extent);
      this.found.copy(at);
      this.foundFor = s.where;
      this.foundAge = 0;
    }
    const a = this.around;
    u.uNPlane.value = a.count;

    // Flesh that has no room on one side goes out on the others.
    if (fresh) {
      this.volume = 0;
      for (const d of PROBES) this.volume += (Math.min(R, a.limit(at, d)) / R) ** 3;
    }
    const { volume } = this;
    const lost = PROBES.length / Math.max(volume, PROBES.length * 0.2);
    this.bulge += (clamp(lost ** 0.4, 1, 1.42) - this.bulge) * smooth(7);
    // How far any part may reach: far in the open, less the tighter it is all round.
    const room = R * Math.cbrt(volume / PROBES.length);
    this.most += ((lost < 1.08 ? R * 4 : room * 1.25 + R * 0.34) - this.most) * smooth(7);
    u.uMost.value = this.most;
    u.uTight.value = clamp((this.bulge - 1.04) * 2.6, 0, 0.9);

    u.uR.value = R * (this.kind === "neutrophil" ? 0.98 : this.kind === "tcell" ? 1.02 : 0.95);
    u.uCore.value = rule.core;
    u.uVeil.value = 1 - smoothstep(R * 1.2, R * 1.8, at.distanceTo(env.uCam.value));
    this.hides += (this.covers(see, R) - this.hides) * smooth(8);
    u.uHides.value = this.hides;
    u.uPol.value = this.pol;
    u.uPhase.value = this.phase;
    u.uCup.value = this.cup;
    u.uSnap.value = this.bite < 0.32 ? Math.sin((this.bite / 0.32) * Math.PI) ** 0.6 : 0;
    u.uRagged.value = smoothstep(0.02, 0.85, 1 - s.health);
    u.uBulge.value = this.bulge;
    u.uSeed.value = this.seed;
    u.uAlert.value = this.alert;
    u.uReach.value = this.reach;
    u.uTurned.value = turned ? 1 : 0;
    u.uFlash.value = this.flash;
    (u.uEdge.value as THREE.Color).copy(EDGE[s.side]);
    const halo = this.halo.material as THREE.ShaderMaterial;
    const ball = this.ball.material as THREE.ShaderMaterial;
    (halo.uniforms.uEdge.value as THREE.Color).copy(GLOW[s.side]);
    // White from the first moment of the wind-up and until the blow is over.
    const charge = this.strike >= 0 ? 0.35 + 0.65 * smoothstep(0, rule.windup * 0.85, this.strike) : clamp(1 - this.bite / 0.3, 0, 1);
    u.uCharge.value = charge;
    // Round the lens and before the player it is a veil, which is drawn after everything else.
    const thin = u.uVeil.value > 0.01 || u.uHides.value > 0.01;
    glass(this.body, thin);
    this.under.visible = thin;
    this.mesh.renderOrder = thin ? 10 : 0;

    // Hunting, the glow beats. Looking, it only breathes. It is what catches the corner of the eye.
    const beat = angry ? 0.72 + 0.22 * Math.sin(this.time * 8) : 0.3 + 0.08 * Math.sin(this.time * 2.5);
    const near = smoothstep(R * 1.5, R * 3.2, at.distanceTo(env.uCam.value));
    const glow = this.alert * (beat + 0.35 * charge) * near * (1 - u.uVeil.value) * (1 - 0.88 * u.uHides.value);
    this.halo.visible = glow > 0.02;
    halo.uniforms.uGlow.value = glow;

    // The ball grows out to where the blow ends as the arm goes up, and is gone soon after it falls. A killer at a sick cell takes longer than its windup says, and is then only white.
    const showing = this.strike >= 0 && !this.bitten ? 1 : clamp(1 - this.bite / 0.25, 0, 1);
    this.ball.visible = showing > 0;
    ball.uniforms.uShow.value = showing;
    const full = R + rule.reach + GRACE;
    ball.uniforms.uRad.value = this.strike >= 0 && !this.bitten ? R * 0.8 + (full - R * 0.8) * smoothstep(0, rule.windup * 0.9, this.strike) : full;


    this.nucleus(at, R, frame);
    if (this.kind === "macrophage") this.arms(at, R, frame);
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

  private arms(at: THREE.Vector3, R: number, frame: THREE.Matrix3): void {
    const A = this.u.uArmA.value as THREE.Vector3[];
    const B = this.u.uArmB.value as THREE.Vector3[];
    const C = this.u.uArmC.value as THREE.Vector3[];
    const t = this.phase;
    const cup = this.cup;
    const bite = this.u.uSnap.value as number;
    for (let i = 0; i < ARMS; i++) {
      const d = ARM_DIRS[i];
      const front = i < 5 ? this.reach : 0;
      // Each arm feels about on its own clock.
      const out = 0.55 + 0.55 * this.alert + 0.4 * this.reach + 0.4 * this.alert * Math.sin(t * 0.7 + i * 2.3 + this.seed * 8);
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
      const bow = 0.4 + 0.6 * this.alert;
      this.local(B[i], at, frame, (d.x * 1.55 * wide + wx) * bow * R, (d.y * 1.35 * wide + wy - duck) * bow * R, (d.z * 1.4 + front * 0.2 - cup * 0.5) * bow * R, 0.6);
      this.local(C[i], at, frame, (tx + wx) * R, (ty + wy - duck) * R, tz * R, 0.7);
    }
    this.u.uArmR.value = R * 0.23;
  }
}

// ---------- The view ----------

export class ImmuneView {
  readonly group = new THREE.Group();
  private readonly obstacles: Obstacles;
  private readonly geometry = new Map<Looked, THREE.BufferGeometry>();
  private readonly sphere: THREE.BufferGeometry;
  private readonly live = new Map<number, Cell>();
  private readonly spare: Record<Looked, Cell[]> = { neutrophil: [], macrophage: [], tcell: [] };
  private readonly seen = new Set<number>();

  constructor(space: Space, private readonly quality: "high" | "low") {
    this.obstacles = new Obstacles(space);
    this.sphere = ball(quality === "high" ? 8 : 5);
  }

  private material(kind: Looked): THREE.ShaderMaterial {
    const shape = SHAPES[kind];
    const vectors = (n: number) => Array.from({ length: n }, () => new THREE.Vector3());
    const fours = (n: number) => Array.from({ length: n }, () => new THREE.Vector4());
    const value = <T>(v: T) => ({ value: v });
    return shader(VERT, FRAG, {
      uR: value(1), uCore: value(1), uPol: value(0), uPhase: value(0), uCup: value(0), uSnap: value(0), uRagged: value(0), uBulge: value(1), uSeed: value(0), uMost: value(99), uGape: value(shape.gape), uTight: value(0), uAlert: value(0), uReach: value(0), uTurned: value(0), uCharge: value(0), uVeil: value(0), uHides: value(0),
      uCentre: value(new THREE.Vector3()), uFrame: value(new THREE.Matrix3()),
      uPlane: value([]), uNPlane: value(0),
      uArmA: value(vectors(ARMS)), uArmB: value(vectors(ARMS)), uArmC: value(vectors(ARMS)), uArmR: value(1),
      uBody: value(lin(shape.body)), uShade: value(lin(shape.shade)), uNuc: value(lin("#46567a")), uGrainColor: value(lin(shape.grain)),
      uEdge: value(new THREE.Color()), uFlash: value(0), uGrainScale: value(shape.grainScale * 2.2), uGrain: value(shape.grainAmount),
      uLobe: value(fours(LOBES)), uNLobe: value(0), uBubble: value(fours(BUBBLES)), uNBubble: value(0),
    }, { ...PARTS, defines: { [kind.toUpperCase()]: 1 }, side: THREE.DoubleSide });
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
    const cell = new Cell(kind, geometry, this.material(kind), this.sphere, (id * 0.6180339) % 1);
    this.group.add(cell.node);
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
      cell.node.visible = Math.hypot(s.x - env.uCam.value.x, s.y - env.uCam.value.y, s.z - env.uCam.value.z) < SEEN;
      if (cell.node.visible) cell.update(s, dt, this.obstacles, see);
    }
    for (const [id, cell] of this.live) if (!this.seen.has(id)) this.drop(id, cell);
  }

  private drop(id: number, cell: Cell): void {
    cell.node.visible = false;
    this.live.delete(id);
    this.spare[cell.kind].push(cell);
  }
}
