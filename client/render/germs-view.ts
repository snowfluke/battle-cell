import * as THREE from "three";
import { FLAG } from "../../shared/protocol.ts";
import { angleDelta, clamp, lookDir, makeRng, smoothstep, TAU } from "../../shared/math.ts";
import type { Germ } from "../../shared/rules.ts";
import { GERMS, IMMUNE, MAX_MEMBRANE } from "../../shared/rules.ts";
import type { GermState, ImmuneState, Side } from "../state.ts";
import { TINTS } from "../tints.ts";
import type { Models } from "./models.ts";
import { ball } from "./ball.ts";
import { BODY_HEX } from "./shots-view.ts";
import { PARTS, env, glass, lin, makeNoise, shader } from "./shaders.ts";

/*
 * Every germ, twin and spore. One instanced mesh per germ and level of detail; all movement of the parts happens in
 * the vertex shader, from a handful of numbers per germ. A body is never repainted: whose it is shows in the rim light
 * and the eyes, and everything that happens to it is added around it or done to its shape.
 */

/** The rim and the eyes. Nothing in the scenery comes near these. */
export const SIDE_COLOR: Record<Side, THREE.Color> = { me: lin("#c4f22a"), mate: lin("#39b6ff"), foe: lin("#ff2e93") };

/** Body and accent of a twin: paler than any germ. */
const PALE: [string, string] = ["#cfd9c8", "#eceee0"];

/** Which germ a shader is for. 0 is the spore capsule, 7 the threads. */
const CODE: Record<Germ, number> = { virus: 1, bacterium: 2, fungus: 3, amoeba: 4, parasite: 5, prion: 6 };

/** Half sizes of the clear shell round each germ. */
const HULL: Record<Germ, [number, number, number]> = {
  virus: [1.55, 1.55, 1.55], bacterium: [1.15, 1.15, 1.75], fungus: [1.5, 1.5, 1.6], amoeba: [1.65, 1.4, 1.85], parasite: [1.3, 1.35, 2.5], prion: [1.7, 1.7, 1.7],
};
/** How long the answer to an attack plays. */
const ATTACK_SECONDS: Record<Germ, number> = { virus: 0.24, bacterium: 0.14, fungus: 0.26, amoeba: 0.4, parasite: 0.26, prion: 0.2 };

const CAPACITY = 32;
/** A germ can wear armour and a safe bubble at once. */
const SHELLS = CAPACITY * 2;
const RAYS = 12;
/** Far germs are drawn larger, up to this, so they never get lost. */
const FAR_GROWTH = 0.7;
/** A hit whitens the rim this long. */
const FLASH_SECONDS = 0.09;
/** Health lost before the rim flashes, and the least time between flashes: fever and rays hurt without pause. */
const FLASH_DAMAGE = 4;
const FLASH_GAP = 0.2;

// ---------- Shaders ----------

const VERT = /* glsl */ `
uniform float uTime; uniform vec3 uCam;
in vec3 paint; in vec3 data; in float level;
in vec4 iA; // strain level, -, phase, seed
in vec4 iB; // attack, flash, trait, opacity of a ghost or else how strong the rim is
in vec3 iSide; in vec3 iBase; in vec3 iAccent;
out vec3 vWorld; out vec3 vN; out vec3 vObj; out vec3 vCamObj; out vec3 vData; out vec3 vPaint;
flat out vec4 vA; flat out vec4 vB; flat out vec3 vSide; flat out vec3 vBase; flat out vec3 vAccent;

#define EYE 1
#define HAIR 2
#define VIRION 3
#define FLAGELLUM 4
#define TAIL 5
#define SATELLITE 6
#define MEMBRANE_KIND 7

#if GERM == 7
uniform highp sampler2D uHeights; uniform vec4 uLand;
float groundAt(vec2 xz) { return textureLod(uHeights, (xz - uLand.xy) / uLand.zw, 0.0).r; }
#endif

float hash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
vec3 hash3(float n) { return vec3(hash(n), hash(n + 19.19), hash(n + 47.77)); }
mat3 turn(vec3 a, float t) {
  float s = sin(t), c = cos(t); vec3 k = (1.0 - c) * a;
  return mat3(k.x * a + vec3(c, a.z * s, -a.y * s), k.y * a + vec3(-a.z * s, c, a.x * s), k.z * a + vec3(a.y * s, -a.x * s, c));
}

#if GERM == 1
// The bubble drifts and wobbles; spraying virions pushes its front out.
float swell(vec3 d) {
  float s = iA.w * 6.28;
  return 1.0 + 0.075 * sin(d.x * 3.1 + uTime * 2.3 + s) * sin(d.y * 2.7 - uTime * 1.8) + 0.045 * sin(d.z * 4.0 + uTime * 3.1 + s)
    + iB.x * 0.24 * smoothstep(0.1, -0.9, d.z);
}
#endif

#if GERM == 4
const vec3 RAD = vec3(0.98, 0.78, 1.12);
// Broad lobes bulge out in front and are pulled back along the body, one after another.
float lobes(vec3 n) {
  float d = -0.08;
  for (int k = 0; k < 5; k++) {
    float f = float(k);
    float t = iA.z * 0.05 + f * 0.2 + iA.w;
    float c = fract(t);
    float th = mix(0.45, 2.7, c);
    float az = f * 2.51 + floor(t) * 1.9 + iA.w * 6.28;
    vec3 dir = normalize(vec3(sin(th) * cos(az), sin(th) * sin(az) * 0.6, -cos(th)));
    float amp = smoothstep(0.0, 0.3, c) * (1.0 - smoothstep(0.55, 1.0, c));
    d += (0.72 + 0.025 * iA.x) * amp * exp(8.0 * (dot(n, dir) - 1.0));
  }
  d += iB.x * 2.0 * exp(18.0 * (-n.z - 1.0)); // the lash
  d += iB.z * 0.8 * (exp(9.0 * (dot(n, vec3(0.85, 0.0, -0.527)) - 1.0)) + exp(9.0 * (dot(n, vec3(-0.85, 0.0, -0.527)) - 1.0))); // engulfing
  return d;
}
vec3 skin(vec3 n) { return n * RAD * (1.0 + lobes(n)); }
#endif

void main() {
  int kind = int(paint.z + 0.5);
  vec3 p = position; vec3 n = normal;
  float seed = iA.w * 6.28;

#if GERM == 1
  if (kind == VIRION) {
    float h = hash(dot(data, vec3(12.9, 78.2, 37.7)));
    mat3 R = turn(normalize(hash3(h * 31.0) - 0.5), uTime * (0.5 + h) + h * 6.28);
    vec3 c = data + 0.05 * vec3(sin(uTime * 1.3 + h * 20.0), cos(uTime * 1.1 + h * 31.0), sin(uTime * 0.9 + h * 47.0));
    p = c * swell(normalize(data + 1e-4)) + R * (p - data);
    n = R * n;
  } else if (kind == EYE) {
    p += data * (swell(normalize(data)) - 1.0);
  } else {
    p *= swell(normalize(p));
  }
#elif GERM == 2
  if (kind == FLAGELLUM) {
    float t = data.x;
    float amp = 0.27 * smoothstep(0.0, 0.2, t);
    float w = t * 12.5 - iA.z + data.y * 1.9;
    p.z += max(p.z - 1.06, 0.0) * 0.085 * iA.x;
    p.xy += amp * vec2(cos(w), sin(w));
    vec3 T = normalize(vec3(-sin(w), cos(w), 0.0) * amp * 4.0 + vec3(0.0, 0.0, 1.0));
    n = normalize(n - T * dot(n, T));
  } else if (kind != EYE) {
    // The rod rocks a little against its flagella.
    float a = 0.09 * sin(iA.z * 0.5);
    mat2 rock = mat2(cos(a), sin(a), -sin(a), cos(a));
    p.xy = rock * p.xy; n.xy = rock * n.xy;
    if (kind == HAIR) p += 0.05 * sin(uTime * 4.0 + data * 9.0 + seed) * smoothstep(0.0, 0.3, length(p - data));
  }
#elif GERM == 3
  if (kind == TAIL) {
    float t = data.x;
    p.z += max(p.z - 0.75, 0.0) * 0.13 * iA.x;
    p.x += sin(t * 4.5 - iA.z * 0.35 + seed) * 0.2 * t;
    p.y += cos(t * 3.6 - iA.z * 0.28) * 0.14 * t;
  } else {
    if (kind == SATELLITE) p += 0.04 * sin(uTime * 2.2 + data * 5.0 + seed);
    // A puff: it swells to throw its spores.
    if (kind != EYE) p *= 1.0 + iB.x * 0.2;
    else p += data * iB.x * 0.2;
  }
#elif GERM == 4
  if (kind == EYE) {
    // Both eyes move by the same amount, or the pair would drift apart on two different lobes.
    p += data * max(lobes(normalize(data / RAD)), lobes(normalize(data * vec3(-1.0, 1.0, 1.0) / RAD)));
  } else if (kind == SATELLITE) {
    p += turn(vec3(0.0, 1.0, 0.0), uTime * 0.8 + seed) * data - data;
  } else {
    vec3 d = normalize(p / RAD);
    vec3 t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
    vec3 t2 = cross(d, t1);
    p = skin(d);
    n = normalize(cross(skin(normalize(d + t1 * 0.06)) - p, skin(normalize(d + t2 * 0.06)) - p));
  }
#elif GERM == 5
  if (kind == TAIL) {
    vec3 end = vec3(0.0, -0.66, 2.15); // where the body ends: spine(1) in germs.py
    p = end + (p - end) * (0.3 + 0.2 * iA.x);
  }
  if (kind == SATELLITE) p += turn(vec3(0.0, 0.0, 1.0), uTime * 1.4 + seed) * data - data;
  else if (kind != EYE) p.xy += 0.09 * vec2(sin(p.z * 2.3 - iA.z), cos(p.z * 2.3 - iA.z)) * smoothstep(-1.6, -0.6, p.z);
#elif GERM == 6
  if (kind != EYE) {
    float i = data.x;
    float tick = floor(uTime * 12.0 + hash(i + seed) * 7.0);
    float kick = step(0.82, hash(i * 3.7 + tick * 0.37));
    float amp = i > 30.0 ? 0.05 : 0.045 + 0.2 * kick + 0.14 * iB.x;
    p += cross((hash3(i * 13.0 + tick + seed) - 0.5) * amp * 2.0, p);
    p += n * sin(data.y * 34.0 + uTime * 40.0 + i) * 0.014;
  }
#elif GERM == 7
  // data: where the thread takes hold of the ground, and how far along it a point is. It holds where it is while the germ turns.
  float t = data.z;
  vec4 hold = modelMatrix * instanceMatrix * vec4(data.x, 0.0, data.y, 1.0);
  float low = uLand.z > 0.0 ? clamp((groundAt(hold.xz) - hold.y) / length(instanceMatrix[0].xyz), -2.4, -0.6) : ROOT;
  p.y += (low - ROOT) * (1.0 - smoothstep(0.0, 0.7, t));
  // It grows out of the ground, then sways a little and pulls tight again and again.
  p = mix(vec3(data.x, low, data.y), p, iB.x);
  p.xz *= 1.0 - 0.07 * (0.5 + 0.5 * sin(uTime * 5.0 + seed)) * sin(3.14159 * t);
  p.xz += vec2(sin(uTime * 3.1 + data.x * 2.0 + t * 4.0), cos(uTime * 2.6 + data.y * 2.0 + t * 3.0)) * 0.11 * t;
#endif

  // Every vertex of a grown part has the same level, so it vanishes without a trace.
  bool gone = level > iA.x + 0.5;
#ifdef OUTLINE
  gone = gone || kind == EYE || kind == HAIR || kind == VIRION;
#endif
  if (gone) p = vec3(0.0);

  mat4 M = modelMatrix * instanceMatrix;
  vec4 wp = M * vec4(p, 1.0);
  vec3 s2 = vec3(dot(M[0].xyz, M[0].xyz), dot(M[1].xyz, M[1].xyz), dot(M[2].xyz, M[2].xyz));
  vec3 nw = normalize(mat3(M) * (n / s2));
#ifdef OUTLINE
  // The same width on screen at any distance.
  float thin = kind == FLAGELLUM || kind == TAIL ? 0.45 : 1.0;
  if (!gone) wp.xyz += nw * distance(uCam, wp.xyz) * 0.0027 * thin * iB.w * iB.w;
#endif
  vec3 d = uCam - M[3].xyz;
  vCamObj = vec3(dot(d, M[0].xyz), dot(d, M[1].xyz), dot(d, M[2].xyz)) / s2;
  vWorld = wp.xyz; vN = nw; vObj = p; vData = data; vPaint = paint;
  vA = iA; vB = iB; vSide = iSide; vBase = iBase; vAccent = iAccent;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vObj; in vec3 vCamObj; in vec3 vData; in vec3 vPaint;
flat in vec4 vA; flat in vec4 vB; flat in vec3 vSide; flat in vec3 vBase; flat in vec3 vAccent;
out vec4 frag;

void main() {
  // With the lens squeezed against a wall a germ would fill the screen. What is that near is cut away.
  float nearness = distance(uCam, vWorld);
#ifdef OUTLINE
  // The outline is the far side of a larger shell, and would shine through the gaps.
  nearness -= 2.4;
#endif
  cut(nearness - 2.9);
#if !defined(GHOST) && !defined(VEIL)
  // The player's own germ, told by its weaker rim, lets the one they fight show through.
  if (vB.w < 0.99) shown *= 1.0 - uMyVeil;
#endif
#ifdef OUTLINE
  frag = vec4(tone(mix(vSide * 0.92, vec3(1.4), vB.y)), shown);
#else
  int kind = int(vPaint.z + 0.5);
  vec3 toEye = uCam - vWorld;
  float dist = length(toEye);
  vec3 V = toEye / dist;
  vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
  float ndv = max(dot(N, V), 0.0);
  // vB.w is below one for the player's own germ, which is close and central and needs less.
  float late = 0.5 * max(0.0, 1.0 - vB.w);
#if GERM == 5
  late += 0.16;
#endif
  float rim = smoothstep(0.3 + late, 0.8 + late * 0.8, 1.0 - ndv);
  float seed = vA.w;

#ifdef VEIL
  // Behind something: only its shape, glowing in the colour of its side.
  float edge = smoothstep(0.1, 0.85, 1.0 - ndv);
  float a = vB.w * (0.2 + 0.62 * edge);
  frag = vec4(tone(vSide * (0.75 + 0.6 * edge)) * a, a) * shown;
#elif defined(GHOST)
  // The new coat: a shimmer for enemies, a clear ghost for its own side. Here vB.w is opacity, not rim strength.
  float edge = smoothstep(0.3, 0.85, 1.0 - ndv);
  float a = clamp(vB.w * (0.6 + 1.3 * edge), 0.0, 0.85);
  frag = vec4(tone(mix(vBase * 0.9, vSide, edge)) * a, a) * shown;
#elif defined(MEMBRANE)
  float edge = smoothstep(0.3, 0.8, 1.0 - ndv);
  float a = 0.08 + 0.9 * edge;
  vec3 col = mix(vBase * 0.9, vSide * 1.05, smoothstep(0.12, 0.5, 1.0 - ndv));
  col = mix(col, vec3(1.0) + vSide, vB.y * smoothstep(0.1, 0.6, 1.0 - ndv));
  vec3 H = normalize(uKey + V);
  float s = max(dot(N, H), 0.0);
  float shine = pow(s, 90.0) * 0.85 + pow(s, 16.0) * 0.09 + pow(max(dot(N, normalize(vec3(-0.6, -0.2, 0.5) + V)), 0.0), 40.0) * 0.2;
  frag = vec4(tone(col) * a + vec3(shine), a) * shown;
#else
  if (kind == 1) { // an eye
    float core = smoothstep(0.55, 0.95, ndv);
    frag = vec4(tone(mix(vSide * 1.5, vec3(1.5), core * 0.7)), shown);
    return;
  }
  float light = vPaint.x, accent = vPaint.y;
  vec3 base = mix(vBase, vAccent, clamp(accent, 0.0, 1.0)) * light;
  float rough = 0.55;

#if GERM == 0
  base *= 1.0 + 0.3 * sin(uTime * 2.4 + seed * 6.0);
#elif GERM == 1
  rough = 0.0;
#elif GERM == 3
  rough = 0.8;
#elif GERM == 5
  if (kind == 0) {
    // The ridges of the strings that run under its skin, and the dark nucleus behind the middle.
    base = mix(vBase, vAccent, accent * 0.85) * light * (0.8 + 0.34 * smoothstep(-0.3, 0.6, sin(vData.x * 6.2832 * 9.0 + vData.y * 5.0)));
    rough = 0.3;
  }
#elif GERM == 6
  if (kind == 0) {
    // Cross-striped like the sheets such fibrils are stacked from.
    base = vBase * light * (0.5 + 0.34 * step(0.5, fract(vData.y * 30.0 + vData.x * 0.37)));
    rough = 0.0;
  }
#endif

  N = normalize(N + (textureLod(uNoise, vObj * 1.7 + seed, 0.0).gra - 0.5) * rough);
  float wrap = 0.5 + 0.5 * dot(N, uKey);
  float front = max(dot(N, V), 0.0);
  // The player's own germ is the best lit thing on screen.
  vec3 col = base * (0.16 + 0.7 * wrap * wrap + 0.42 * front) * (vB.w < 0.99 ? 1.22 : 1.0);

#if GERM == 4
  if (kind == 0) {
    // One surface that looks into itself: a clear rim, a grainy middle, a dark nucleus and a few bubbles.
    const vec3 RAD = vec3(0.98, 0.78, 1.12);
    vec3 rd = normalize(vObj - vCamObj);
    vec3 q = vObj / RAD, qd = normalize(rd / RAD);
    float middle = smoothstep(1.0, 0.58, length(cross(q, qd)));
    float grain = 0.0;
    for (int i = 0; i < 3; i++) {
      vec3 s = vObj + rd * (0.15 + 0.45 * float(i));
      grain += smoothstep(0.95, 0.6, length(s / RAD)) * (textureLod(uNoise, s * 0.8 + seed + vec3(0.0, 0.0, -vA.z * 0.012), 0.0).b - 0.42);
    }
    vec3 clearer = vBase * 1.05;
    vec3 inner = mix(vBase, vAccent, 0.75) * clamp(1.0 + grain * 1.5, 0.3, 1.9);
    col = mix(clearer, inner, middle) * (0.42 + 0.66 * wrap);
    float ph = vA.z;
    for (int i = 0; i < 4; i++) {
      float f = float(i);
      vec3 c = vec3(sin(f * 2.4 + ph * 0.035 + seed * 6.0) * 0.52, cos(f * 3.9 + ph * 0.03) * 0.28, cos(f * 1.7 + ph * 0.028 + seed) * 0.6);
      float r = 0.12 + 0.035 * f;
      float d = length(cross(c - vObj, rd)) / r;
      col = mix(col, vBase * (1.15 + 0.5 * smoothstep(0.55, 1.0, d)), smoothstep(1.0, 0.88, d) * (0.3 + 0.55 * smoothstep(0.4, 1.0, d)));
    }
    vec3 nc = vec3(0.14 * sin(ph * 0.05), 0.02 + 0.08 * cos(ph * 0.04), 0.28 + 0.1 * sin(ph * 0.03));
    float d = length(cross(nc - vObj, rd));
    vec3 nucleus = mix(vAccent * 0.22, vec3(0.05, 0.02, 0.09), 0.6) * (0.7 + 0.8 * textureLod(uNoise, (vObj + rd * 0.6) * 2.2, 0.0).g);
    col = mix(col, nucleus, smoothstep(0.43, 0.37, d) * 0.93);
    col = mix(col, vAccent * 0.12, smoothstep(0.15, 0.11, length(cross(nc + vec3(0.1, 0.07, -0.05) - vObj, rd))));
  }
#endif

  vec3 H = normalize(uKey + V);
  float s = max(dot(N, H), 0.0);
  col += vec3(1.0, 0.96, 0.9) * (pow(s, 56.0) * 0.45 + pow(s, 12.0) * 0.06);
#if GERM == 6
  if (kind == 0) col += (0.5 + 0.5 * cos(ndv * 7.0 + vData.x * 1.7 + vec3(0.0, 2.1, 4.2))) * 0.1 + pow(s, 22.0) * 0.28;
#endif
  col = mix(col, haze(-V), hazeAt(dist) * 0.3);

  // Whose side. Parts inside a bubble carry less of it, or the whole germ would turn that colour.
  float strength = 0.94;
#if GERM == 1
  if (kind == 3 && length(vData) < 1.0) strength = 0.0;
  else strength = 0.6;
#elif GERM == 2
  if (kind == 2) strength = 0.45;
  if (kind == 4) strength = 0.55;
#elif GERM == 3 || GERM == 5
  if (kind == 5) strength = 0.65;
#elif GERM == 7
  strength = 0.5; // hyphae are not part of the germ: they come in the colour of whoever threw them
#elif GERM == 6
  // Its sharp edges glow.
  if (kind == 0) col = mix(col, vSide * 1.05, smoothstep(0.62, 0.95, accent));
  strength = 0.6;
#endif
  col = mix(col, vSide * (1.0 + 0.25 * wrap), rim * strength);
  col = mix(col, vec3(1.0) + vSide, vB.y * smoothstep(0.08, 0.55, 1.0 - ndv));
  frag = vec4(tone(col), shown);
#endif
#endif
}`;

/** A soft ring of the side's colour round each germ, so the eye finds it on any background. */
const HALO_VERT = /* glsl */ `
in vec3 iSide; in vec4 iB; out vec2 vAt; flat out vec3 vSide; flat out float vAlpha;
void main() {
  mat4 M = modelMatrix * instanceMatrix;
  vec4 mv = viewMatrix * vec4(M[3].xyz, 1.0);
  mv.xy += position.xy * length(M[0].xyz);
  vAt = position.xy; vSide = iSide; vAlpha = iB.w;
  gl_Position = projectionMatrix * mv;
}`;
const HALO_FRAG = /* glsl */ `
in vec2 vAt; flat in vec3 vSide; flat in float vAlpha; out vec4 frag;
void main() {
  float r = length(vAt);
  float a = vAlpha * pow(max(1.0 - r, 0.0), 1.4);
  if (a < 0.004) discard;
  frag = vec4(tone(vSide) * a, a);
}`;

/** Membrane armour and the safe bubble. */
const SHELL_VERT = /* glsl */ `
uniform float uTime; in vec4 iB; in vec3 iSide; out vec3 vWorld; out vec3 vN; out vec3 vObj; flat out vec4 vB; flat out vec3 vSide;
void main() {
  vec3 p = position;
  if (iB.x > 0.5) p *= 1.0 + 0.05 * sin(p.x * 3.0 + uTime * 2.6) * sin(p.y * 3.0 + uTime * 2.0);
  mat4 M = modelMatrix * instanceMatrix;
  vec4 w = M * vec4(p, 1.0);
  vec3 s2 = vec3(dot(M[0].xyz, M[0].xyz), dot(M[1].xyz, M[1].xyz), dot(M[2].xyz, M[2].xyz));
  vWorld = w.xyz; vN = normalize(mat3(M) * (p / s2)); vObj = position; vB = iB; vSide = iSide;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const SHELL_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vObj; flat in vec4 vB; flat in vec3 vSide; out vec4 frag;
void main() {
  vec3 V = normalize(uCam - vWorld); vec3 N = normalize(vN);
  float ndv = max(dot(N, V), 0.0);
  float shine = pow(max(dot(N, normalize(uKey + V)), 0.0), 70.0);
  vec3 col; float a;
  if (vB.x < 0.5) {
    // Armour: a thin clear shell, studded like a lipid sheet. It thins as it wears out.
    float stud = smoothstep(0.62, 0.86, textureLod(uNoise, vObj * 0.9, 0.0).b);
    col = mix(vec3(0.95, 0.83, 0.55), vec3(1.2, 1.15, 0.95), stud);
    a = (pow(1.0 - ndv, 2.6) * 0.75 + stud * 0.2 + 0.03) * (0.45 + 0.55 * vB.y);
  } else {
    // Safe: a soft bubble with the colours of soap on it.
    float film = ndv * 7.0 + textureLod(uNoise, vObj * 0.3 + uTime * 0.03, 0.0).g * 4.0;
    col = 0.75 + 0.35 * cos(film + vec3(0.0, 2.1, 4.2));
    a = (pow(1.0 - ndv, 1.7) * 0.55 + 0.07) * (0.8 + 0.2 * sin(uTime * 3.0));
  }
  frag = vec4(tone(col) * a + vec3(shine * 0.55), a);
}`;

/** A prion's ray: three jagged strands, redrawn some twenty times a second. */
const RAY_VERT = /* glsl */ `
uniform float uTime; uniform vec3 uCam; in vec3 iFrom; in vec3 iTo; in vec3 iSide; out vec2 vAt; flat out vec3 vSide; flat out float vStrand;
vec2 jag(float n) { return fract(sin(vec2(n * 12.9898, n * 78.233)) * 43758.5453) - 0.5; }
void main() {
  float t = position.x, k = position.z;
  vec3 d = iTo - iFrom; vec3 f = normalize(d + 1e-4);
  vec3 u = normalize(cross(f, vec3(0.13, 1.0, 0.07))), w = cross(f, u);
  float amp = (k < 0.5 ? 0.35 : 1.15) * sqrt(max(sin(3.14159 * t), 0.0));
  vec2 j = jag(floor(t * 28.0 + 0.5) + floor(uTime * 22.0) * 7.0 + k * 31.0) * amp;
  vec3 p = iFrom + d * t + u * j.x + w * j.y;
  vec3 side = normalize(cross(f, uCam - p) + 1e-4);
  p += side * position.y * (k < 0.5 ? 0.2 : 0.07) * (1.0 - 0.4 * t);
  vAt = position.xy; vSide = iSide; vStrand = k;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const RAY_FRAG = /* glsl */ `
in vec2 vAt; flat in vec3 vSide; flat in float vStrand; out vec4 frag;
void main() {
  float core = 1.0 - abs(vAt.y);
  // Only a thin hot core, or the whole ray reads as white, which is the body's colour.
  vec3 col = mix(vSide * 1.1, vec3(1.6), vStrand < 0.5 ? smoothstep(0.72, 1.0, core) * 0.7 : 0.1);
  float a = smoothstep(0.0, 0.45, core);
  frag = vec4(tone(col) * a, a);
}`;

/** Colour is already multiplied by opacity, so clear things need no sorting to look right. */
const CLEAR: Partial<THREE.ShaderMaterialParameters> = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
};

// ---------- Hyphae ----------

/** Height of the ground under a germ, from its middle. */
const ROOT = -1.4;

/**
 * What holds a germ: hyphae that come out of the ground close by, thick there and thin at the tip, and wind up round it. The same for whatever
 * holds, net or grip; the colour says whose it is.
 */
function hyphae(): THREE.BufferGeometry {
  const rnd = makeRng(31);
  const position: number[] = [];
  const normal: number[] = [];
  const paint: number[] = [];
  const data: number[] = [];
  const index: number[] = [];
  const sides = 6;
  const point = new THREE.Vector3();
  const tube = (curve: THREE.Curve<THREE.Vector3>, steps: number, thick: (t: number) => number, root: THREE.Vector3, from: number, to: number) => {
    const frames = curve.computeFrenetFrames(steps, false);
    const base = position.length / 3;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      curve.getPointAt(t, point);
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * TAU;
        const out = frames.normals[i].clone().multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
        position.push(point.x + out.x * thick(t), point.y + out.y * thick(t), point.z + out.z * thick(t));
        normal.push(out.x, out.y, out.z);
        // Old and dark where it holds, young and bright at the tip.
        paint.push(0.55 + 0.65 * from + 0.65 * (to - from) * t, 0, 0);
        data.push(root.x, root.z, from + (to - from) * t);
      }
    }
    for (let i = 0; i < steps; i++) {
      for (let k = 0; k < sides; k++) {
        const a = base + i * sides + k;
        const b = base + i * sides + ((k + 1) % sides);
        index.push(a, b, a + sides, b, b + sides, a + sides);
      }
    }
  };
  const count = 6;
  for (let i = 0; i < count; i++) {
    const az = (i / count) * TAU + rnd() * 0.5;
    const way = i % 2 ? 1 : -1;
    const turn = 2.4 + rnd() * 1.6;
    // Every third one closes over the top.
    const top = i % 3 === 0 ? 1.6 : 0.1 + rnd();
    const far = 2.5 + rnd() * 0.7;
    const points = Array.from({ length: 9 }, (_, n) => {
      const t = n / 8;
      const a = az + way * turn * smoothstep(0.15, 1, t) + Math.sin(t * 9 + i) * 0.12;
      const r = far + ((i % 3 === 0 ? 0.55 : 1.3) - far) * smoothstep(0, 0.6, t);
      // It starts under the ground, so that no cut end shows.
      return new THREE.Vector3(Math.cos(a) * r, ROOT - (n ? 0 : 0.6) + (top - ROOT) * smoothstep(0.02, 0.8, t), Math.sin(a) * r);
    });
    const curve = new THREE.CatmullRomCurve3(points);
    const root = points[0];
    // Drawn to a point at both ends.
    tube(curve, 22, (t) => (0.03 + 0.16 * (1 - t) ** 1.8 + 0.15 * Math.exp(-t * 10)) * Math.min(1, (1 - t) * 9), root, 0, 1);
    // A short one off its side that takes hold of the ground as well.
    const fork = curve.getPointAt(0.22);
    const end = new THREE.Vector3(Math.cos(az - way * 0.55) * far * 0.92, ROOT - 0.5, Math.sin(az - way * 0.55) * far * 0.92);
    const knee = fork.clone().lerp(end, 0.5).setY(fork.y + 0.15);
    tube(new THREE.QuadraticBezierCurve3(end, knee, fork), 8, (t) => 0.11 - 0.03 * t, end, 0, 0.22);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute("paint", new THREE.Float32BufferAttribute(paint, 3));
  g.setAttribute("data", new THREE.Float32BufferAttribute(data, 3));
  g.setAttribute("level", new THREE.Float32BufferAttribute(new Float32Array(position.length / 3), 1));
  g.setIndex(index);
  return g;
}

// ---------- Instances ----------

/** The numbers one drawn germ hands to its shader. */
interface Instance {
  matrix: THREE.Matrix4;
  level: number;
  phase: number;
  seed: number;
  attack: number;
  flash: number;
  trait: number;
  /** Opacity of a ghost or a halo. */
  opacity: number;
  side: THREE.Color;
  base: THREE.Color;
  accent: THREE.Color;
}

interface Part {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  order?: number;
}

/** Instanced meshes that share one list of germs: a body, its outline, its membrane. */
class Layer {
  private n = 0;
  private readonly matrix: THREE.InstancedBufferAttribute;
  private readonly attributes: Record<"iA" | "iB" | "iSide" | "iBase" | "iAccent", THREE.InstancedBufferAttribute>;
  private readonly meshes: THREE.InstancedMesh[];

  constructor(group: THREE.Group, parts: Part[], private readonly capacity = CAPACITY) {
    const attribute = (size: number) => new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
    this.matrix = attribute(16);
    this.attributes = { iA: attribute(4), iB: attribute(4), iSide: attribute(3), iBase: attribute(3), iAccent: attribute(3) };
    this.meshes = parts.map(({ geometry, material, order }) => {
      // The vertices are shared with the model; only the per-germ numbers belong to this layer.
      const own = new THREE.BufferGeometry();
      own.setIndex(geometry.index);
      for (const [name, value] of Object.entries(geometry.attributes)) own.setAttribute(name, value);
      for (const [name, value] of Object.entries(this.attributes)) own.setAttribute(name, value);
      const mesh = new THREE.InstancedMesh(own, material, capacity);
      mesh.instanceMatrix = this.matrix;
      mesh.frustumCulled = false;
      mesh.renderOrder = order ?? 0;
      mesh.visible = false;
      mesh.count = 0;
      group.add(mesh);
      return mesh;
    });
  }

  begin(): void {
    this.n = 0;
  }
  add(o: Instance): void {
    if (this.n >= this.capacity) return;
    const i = this.n++;
    const { iA, iB, iSide, iBase, iAccent } = this.attributes;
    o.matrix.toArray(this.matrix.array, i * 16);
    iA.setXYZW(i, o.level, 0, o.phase, o.seed);
    iB.setXYZW(i, o.attack, o.flash, o.trait, o.opacity);
    iSide.setXYZ(i, o.side.r, o.side.g, o.side.b);
    iBase.setXYZ(i, o.base.r, o.base.g, o.base.b);
    iAccent.setXYZ(i, o.accent.r, o.accent.g, o.accent.b);
  }
  end(): void {
    for (const mesh of this.meshes) {
      mesh.count = this.n;
      mesh.visible = this.n > 0;
    }
    if (this.n === 0) return;
    for (const a of [this.matrix, ...Object.values(this.attributes)]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * a.itemSize);
      a.needsUpdate = true;
    }
  }
}

/** What has to be remembered about a germ from one frame to the next. */
interface Memo {
  phase: number;
  spin: number;
  attacks: number;
  /** Seconds since the last attack. */
  since: number;
  /** Health and armour together when the rim last flashed, or since healed to. */
  hp: number;
  /** Counts down from a hit; negative is the time since. */
  flash: number;
  trait: number;
  squeeze: number;
  yaw: number;
  roll: number;
  frame: number;
  /** Seconds it has been held. */
  held: number;
}

/** 1 while the rim should flash. Losses add up, so health that is smoothed over several frames counts too. */
function flashOf(m: Memo, hp: number, dt: number): number {
  m.flash -= dt;
  if (hp > m.hp) m.hp = hp;
  else if (hp <= m.hp - FLASH_DAMAGE && m.flash < -FLASH_GAP) {
    m.hp = hp;
    m.flash = FLASH_SECONDS;
  }
  return m.flash > 0 ? 1 : 0;
}

const euler = new THREE.Euler(0, 0, 0, "YXZ");
const turnBy = new THREE.Quaternion();
const at = new THREE.Vector3();
const size = new THREE.Vector3();
const matrix = new THREE.Matrix4();
const IVORY = lin("#d9d2bc");
const BODY = lin(BODY_HEX);

export class GermsView {
  readonly group = new THREE.Group();
  private readonly colours: Record<Germ, { base: THREE.Color; accent: THREE.Color }[]>;
  private readonly bodies = new Map<Germ, { near: Layer; far: Layer }>();
  /** Body and outline of each kind of germ. */
  private readonly skins = new Map<Germ, THREE.Material[]>();
  private readonly twins: { near: Layer; far: Layer };
  private readonly ghosts: Layer;
  private readonly spores: Layer;
  private readonly threads: Layer;
  private readonly halos: Layer;
  /** The shapes and the halos of those behind something. They are drawn over everything. */
  private readonly veils: Map<Germ, Layer>;
  private readonly veilHalos: Layer;
  private readonly shells: Layer;
  private readonly rays: { mesh: THREE.Mesh; geometry: THREE.InstancedBufferGeometry; from: THREE.InstancedBufferAttribute; to: THREE.InstancedBufferAttribute; side: THREE.InstancedBufferAttribute };
  private readonly memos = new Map<number, Memo>();
  private readonly twinMemos = new Map<number, Memo>();
  /** How strong the rim is on the player's own germ, which is central anyway. The menu turns it down further. */
  mineRim = 0.84;
  /** Within this distance a germ is drawn with all its triangles. */
  private readonly detail: number;
  private dt = 0;
  private frame = 0;
  private twinFrame = 0;

  constructor(models: Models, quality: "high" | "low") {
    env.uNoise.value ??= makeNoise();
    this.detail = quality === "high" ? 34 : 19;
    const pair = ([base, accent]: readonly [string, string]) => ({ base: lin(base), accent: lin(accent) });
    this.colours = Object.fromEntries(GERMS.map((g) => [g, [...TINTS[g], PALE].map(pair)])) as GermsView["colours"];

    const material = (germ: number, defines: Record<string, number> = {}, options: Partial<THREE.ShaderMaterialParameters> = {}) =>
      shader(VERT, FRAG, {}, { defines: { GERM: germ, ...defines }, ...options });

    const bacteria: { near: Part[]; far: Part[] } = { near: [], far: [] };
    for (const germ of GERMS) {
      const body = material(CODE[germ], {}, { ...PARTS, side: germ === "prion" ? THREE.DoubleSide : THREE.FrontSide });
      const outline = material(CODE[germ], { OUTLINE: 1 }, { ...PARTS, side: THREE.BackSide });
      this.skins.set(germ, [body, outline]);
      const membrane = germ === "virus" ? material(CODE[germ], { MEMBRANE: 1 }, CLEAR) : null;
      const parts = (suffix: string): Part[] => {
        const list: Part[] = [{ geometry: models.geometry(germ + suffix), material: body }];
        if (membrane) {
          const bubble = models.geometry(`virus_skin${suffix}`);
          list.push({ geometry: bubble, material: membrane, order: 4 });
          // An outline's hull would show straight through the clear bubble, and only thicken the prion's ribbons.
        } else if (germ !== "prion") list.push({ geometry: models.geometry(germ + suffix), material: outline });
        return list;
      };
      const near = parts("");
      const far = parts("_far");
      if (germ === "bacterium") Object.assign(bacteria, { near, far });
      this.bodies.set(germ, { near: new Layer(this.group, near), far: new Layer(this.group, far) });
    }
    this.twins = { near: new Layer(this.group, bacteria.near), far: new Layer(this.group, bacteria.far) };
    this.ghosts = new Layer(this.group, [{ geometry: models.geometry("parasite"), material: material(CODE.parasite, { GHOST: 1 }, CLEAR), order: 4 }]);
    this.spores = new Layer(this.group, [
      { geometry: models.geometry("spore"), material: material(0, {}, PARTS) },
      { geometry: models.geometry("spore"), material: material(0, { OUTLINE: 1 }, { ...PARTS, side: THREE.BackSide }) },
    ]);
    this.threads = new Layer(this.group, [{ geometry: hyphae(), material: material(7, { ROOT }, PARTS) }]);
    this.halos = new Layer(this.group, [{ geometry: new THREE.PlaneGeometry(2, 2), material: shader(HALO_VERT, HALO_FRAG, {}, CLEAR), order: 3 }]);
    const through = { ...CLEAR, depthTest: false };
    this.veils = new Map(GERMS.map((g) => [g, new Layer(this.group, [{ geometry: models.geometry(g === "virus" ? "virus_skin_far" : `${g}_far`), material: material(CODE[g], { VEIL: 1 }, through), order: 6 }])]));
    this.veilHalos = new Layer(this.group, [{ geometry: new THREE.PlaneGeometry(2, 2), material: shader(HALO_VERT, HALO_FRAG, {}, through), order: 5 }]);
    this.shells = new Layer(this.group, [{ geometry: ball(5), material: shader(SHELL_VERT, SHELL_FRAG, {}, CLEAR), order: 4 }], SHELLS);
    this.rays = this.makeRays();
  }

  private makeRays(): GermsView["rays"] {
    const steps = 28;
    const position: number[] = [];
    const index: number[] = [];
    for (let strand = 0; strand < 3; strand++) {
      const base = position.length / 3;
      for (let i = 0; i <= steps; i++) position.push(i / steps, -1, strand, i / steps, 1, strand);
      for (let i = 0; i < steps; i++) {
        const k = base + i * 2;
        index.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
    }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(index);
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    const attribute = () => new THREE.InstancedBufferAttribute(new Float32Array(RAYS * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const from = attribute();
    const to = attribute();
    const side = attribute();
    geometry.setAttribute("iFrom", from);
    geometry.setAttribute("iTo", to);
    geometry.setAttribute("iSide", side);
    geometry.instanceCount = 0;
    const mesh = new THREE.Mesh(geometry, shader(RAY_VERT, RAY_FRAG, {}, { ...CLEAR, side: THREE.DoubleSide }));
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    mesh.visible = false;
    this.group.add(mesh);
    return { mesh, geometry, from, to, side };
  }

  private memo(map: Map<number, Memo>, id: number, yaw: number, hp: number, attacks: number): Memo {
    let m = map.get(id);
    if (!m) {
      m = { phase: (id * 7.31) % TAU, spin: (id * 2.17) % TAU, attacks, since: 9, hp, flash: -1, trait: 0, squeeze: 0, yaw, roll: 0, frame: 0, held: 0 };
      map.set(id, m);
    }
    return m;
  }

  /** `list` is every germ there is to see. `dt` is in seconds. */
  update(list: GermState[], dt: number, _now: number): void {
    this.dt = dt;
    this.frame++;
    for (const layer of this.layers()) layer.begin();
    let rays = 0;
    for (const s of list) {
      if (s.life === "dead") continue;
      const distance = Math.hypot(s.x - env.uCam.value.x, s.y - env.uCam.value.y, s.z - env.uCam.value.z);
      const far = 1 + FAR_GROWTH * smoothstep(22, 75, distance);
      const colours = this.colours[s.germ][s.tint] ?? this.colours[s.germ][0];
      // On the stage, one that is only on offer belongs to nobody yet.
      const side = s.rim !== undefined && s.rim < 0.1 ? IVORY : SIDE_COLOR[s.side];
      const seed = (s.id * 0.6180339) % 1;
      const m = this.memo(this.memos, s.id, s.yaw, s.health + s.membrane, s.attacks);
      m.frame = this.frame;

      if (s.life === "spore") {
        const pulse = far * (1 + 0.09 * Math.sin(env.uTime.value * 2.4 + seed * 6));
        euler.set(0.5, env.uTime.value * 0.4 + seed * 6, 0.6);
        matrix.compose(at.set(s.x, s.y, s.z), turnBy.setFromEuler(euler), size.setScalar(pulse));
        const o: Instance = { matrix, level: 0, phase: 0, seed, attack: 0, flash: 0, trait: 0, opacity: 1, side, base: colours.base, accent: colours.accent };
        this.spores.add(o);
        matrix.makeScale(1.8 * far, 1.8 * far, 1.8 * far).setPosition(s.x, s.y, s.z);
        this.halos.add({ ...o, opacity: 0.3 });
        continue;
      }

      // What happened since the last frame.
      m.since += dt;
      if (s.attacks !== m.attacks) {
        m.attacks = s.attacks;
        m.since = 0;
      }
      const flash = flashOf(m, s.health + s.membrane, dt);
      const ease = (rate: number) => 1 - Math.exp(-dt * rate);
      m.trait += ((s.flags & FLAG.trait ? 1 : 0) - m.trait) * ease(11);
      m.squeeze += ((s.flags & FLAG.crossing ? 1 : 0) - m.squeeze) * ease(16);
      const turning = dt > 0 ? angleDelta(m.yaw, s.yaw) / dt : 0;
      m.roll += (clamp(turning * 0.2, -0.55, 0.55) - m.roll) * ease(6);
      m.yaw = s.yaw;

      const cycle = m.since / ATTACK_SECONDS[s.germ];
      const attack = s.germ === "prion" && s.ray ? 1 : cycle < 1 ? Math.sin(Math.PI * cycle) : 0;
      const speed = Math.min(s.speed, 30);
      m.phase += dt * (s.germ === "bacterium" ? 9 + speed * 1.1 + attack * 12 : s.germ === "amoeba" ? 3 + speed * 0.5 : s.germ === "parasite" ? 3 + speed * 0.7 : 1 + speed * 0.5);
      m.spin += dt * (0.9 + speed * 0.12);

      // Shape: grown by strain and distance, squeezed through walls, stretched by a lunge, swollen around a meal.
      const drawn = s.size ?? 1;
      const grown = far * (1 + 0.035 * s.level) * drawn;
      const lunge = s.germ === "virus" ? m.trait : s.germ === "parasite" ? attack : 0;
      const engulf = s.germ === "amoeba" ? m.trait : 0;
      const across = grown * (1 + 0.35 * engulf) * (1 - 0.2 * lunge) * (1 - 0.5 * m.squeeze);
      const along = grown * (1 + 0.35 * engulf) * (1 + 0.5 * lunge) * (1 + 0.55 * m.squeeze);
      const forward = lookDir(s.yaw, s.pitch);
      const push = drawn * (s.germ === "parasite" ? 0.6 * attack : s.germ === "amoeba" || s.germ === "prion" ? 0 : -0.28 * attack);
      euler.set(s.pitch, s.yaw, m.roll + (s.germ === "parasite" ? m.spin : 0));
      turnBy.setFromEuler(euler);
      matrix.compose(at.set(s.x + forward.x * push, s.y + forward.y * push, s.z + forward.z * push), turnBy, size.set(across, across, along));

      const cloaked = s.germ === "parasite" && (s.flags & FLAG.trait) !== 0;
      if (s.veil && !cloaked) {
        const o: Instance = { matrix, level: s.level, phase: m.phase, seed, attack, flash, trait: m.trait, opacity: s.veil, side, base: colours.base, accent: colours.accent };
        this.veils.get(s.germ)?.add(o);
        const wide = new THREE.Matrix4().makeScale(3.4 * grown, 3.4 * grown, 3.4 * grown).setPosition(s.x, s.y, s.z);
        this.veilHalos.add({ ...o, matrix: wide, opacity: s.veil * 0.5 });
      }
      if (s.hidden) continue;
      const o: Instance = {
        matrix, level: s.level, phase: m.phase, seed, attack, flash, trait: m.trait,
        opacity: cloaked ? (s.side === "foe" ? 0.1 : 0.45) : s.rim ?? (s.side === "me" ? this.mineRim : 1), side, base: colours.base, accent: colours.accent,
      };
      if (cloaked) this.ghosts.add(o);
      else {
        const layer = this.bodies.get(s.germ) as { near: Layer; far: Layer };
        // A phone draws the small ones on the stage with fewer triangles too.
        (distance < this.detail && (drawn > 0.3 || this.detail > 20) ? layer.near : layer.far).add(o);
      }

      if (!cloaked) {
        const wide = (s.germ === "parasite" || s.germ === "bacterium" ? 2.9 : 2.5) * grown * (1 + 0.35 * engulf);
        matrix.makeScale(wide, wide, wide).setPosition(s.x, s.y, s.z);
        this.halos.add({ ...o, opacity: (s.side === "me" ? 0.3 : 0.45) * (s.rim ?? 1) });
      }
      m.held = s.flags & FLAG.rooted ? m.held + dt : 0;
      if (s.flags & FLAG.rooted) {
        matrix.makeScale(grown, grown, grown).setPosition(s.x, s.y, s.z);
        const by = !s.held ? IVORY : s.held === "body" ? BODY : SIDE_COLOR[s.held];
        this.threads.add({ ...o, level: 0, attack: smoothstep(0, 0.22, m.held), flash: 0, opacity: 1, side: by, base: by, accent: by });
      }
      const hull = HULL[s.germ];
      const around = (kind: number, strength: number, margin: number) => {
        matrix.compose(at.set(s.x, s.y, s.z), turnBy.setFromEuler(euler.set(s.pitch, s.yaw, 0)), size.set(hull[0], hull[1], hull[2]).multiplyScalar(grown * margin * (1 + 0.35 * engulf)));
        this.shells.add({ ...o, attack: kind, flash: strength });
      };
      if (!cloaked && s.membrane > 0) around(0, Math.min(1, s.membrane / MAX_MEMBRANE), 1);
      if (!cloaked && s.flags & FLAG.safe) around(1, 1, 1.14);

      if (s.ray && rays < RAYS) {
        const nose = 1.15 * grown;
        this.rays.from.setXYZ(rays, s.x + forward.x * nose, s.y + forward.y * nose, s.z + forward.z * nose);
        this.rays.to.setXYZ(rays, s.ray.x, s.ray.y, s.ray.z);
        this.rays.side.setXYZ(rays, side.r, side.g, side.b);
        rays++;
      }
    }
    for (const layer of this.layers()) layer.end();
    // A germ that is see-through has to be drawn after what is behind it.
    const veiled = env.uMyVeil.value > 0.01 ? list.find((s) => s.side === "me")?.germ : undefined;
    for (const [germ, skin] of this.skins) for (const m of skin) glass(m, germ === veiled);
    this.rays.geometry.instanceCount = rays;
    this.rays.mesh.visible = rays > 0;
    if (rays > 0) this.rays.from.needsUpdate = this.rays.to.needsUpdate = this.rays.side.needsUpdate = true;
    for (const [id, m] of this.memos) if (m.frame !== this.frame) this.memos.delete(id);
  }

  private layers(): Layer[] {
    return [...[...this.bodies.values()].flatMap((l) => [l.near, l.far]), this.ghosts, this.spores, this.threads, this.halos, this.shells, ...this.veils.values(), this.veilHalos];
  }

  /** The bacterium's twins arrive with the immune cells: smaller, paler rods in their side's rim. */
  updateTwins(list: ImmuneState[]): void {
    this.twinFrame++;
    this.twins.near.begin();
    this.twins.far.begin();
    const pale = this.colours.bacterium[6];
    for (const s of list) {
      if (s.kind !== "twin") continue;
      const distance = Math.hypot(s.x - env.uCam.value.x, s.y - env.uCam.value.y, s.z - env.uCam.value.z);
      const hp = s.health * IMMUNE.twin.health;
      const m = this.memo(this.twinMemos, s.id, s.yaw, hp, 0);
      m.frame = this.twinFrame;
      const flash = flashOf(m, hp, this.dt);
      m.phase += this.dt * (9 + Math.min(s.speed, 30) * 1.1);
      const scale = 0.62 * (1 + FAR_GROWTH * smoothstep(22, 75, distance));
      matrix.compose(at.set(s.x, s.y, s.z), turnBy.setFromEuler(euler.set(0, s.yaw, 0)), size.setScalar(scale));
      (distance < this.detail ? this.twins.near : this.twins.far).add({
        matrix, level: 0, phase: m.phase, seed: (s.id * 0.6180339) % 1, attack: 0, flash, trait: 0, opacity: 1, side: SIDE_COLOR[s.side === "body" ? "foe" : s.side], base: pale.base, accent: pale.accent,
      });
    }
    this.twins.near.end();
    this.twins.far.end();
    for (const [id, m] of this.twinMemos) if (m.frame !== this.twinFrame) this.twinMemos.delete(id);
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    });
  }
}

// ---------- The menu ----------

/** How far along z the middle of each germ's look is, and how far it reaches from there. */
const FRAMING: Record<Germ, { z: number; r: number }> = {
  virus: { z: 0, r: 1.6 }, bacterium: { z: 1.35, r: 2.8 }, fungus: { z: 0.75, r: 2.15 }, amoeba: { z: 0, r: 1.9 }, parasite: { z: 0.2, r: 2.4 }, prion: { z: 0, r: 1.75 },
};

export interface GermPortrait {
  /** Draw these two with the game's renderer. */
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  set(germ: Germ, tint: number): void;
  resize(width: number, height: number): void;
  /** Turns it on, and points the shared shader light at this camera: call right before rendering. */
  update(dt: number): void;
  dispose(): void;
}

/** One germ alone on screen, slowly turning, drawn by the same code as in the game. */
export function germPortrait(models: Models, germ: Germ, tint: number): GermPortrait {
  const view = new GermsView(models, "high");
  // Up close the organism is the point; the rim only says it is yours.
  view.mineRim = 0.55;
  const scene = new THREE.Scene();
  scene.add(view.group);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  const state: GermState = {
    id: 1, germ, tint, name: "", side: "me", life: "alive", where: -1, x: 0, y: 0, z: 0, yaw: 2.6, pitch: 0, speed: 4,
    health: 1, maxHealth: 1, membrane: 0, level: 0, weapon: null, flags: 0, attacks: 0, ray: null,
  };
  let turned = 2.5;
  return {
    scene,
    camera,
    set(nextGerm, nextTint) {
      state.germ = nextGerm;
      state.tint = nextTint;
    },
    resize(width, height) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    },
    update(dt) {
      turned += dt * 0.55;
      const frame = FRAMING[state.germ];
      const away = (frame.r * 3.9) / Math.min(1, camera.aspect);
      camera.position.set(0, away * 0.3, away);
      camera.lookAt(0, 0, 0);
      env.uCam.value.copy(camera.position);
      env.uTime.value += dt;
      state.yaw = turned;
      state.x = -Math.sin(turned) * frame.z;
      state.z = -Math.cos(turned) * frame.z;
      // The menu is closer than any germ in a match ever is, so it always gets the full model.
      view.update([state], dt, 0);
    },
    dispose: () => view.dispose(),
  };
}
