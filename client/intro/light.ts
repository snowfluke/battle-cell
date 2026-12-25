import * as THREE from "three";

/**
 * One evening light for everything in the film. The film writes linear light into its own picture; the last pass
 * (post.ts) applies the same tone curve as the game, so the two meet in the same haze.
 */
export const film = {
  uTime: { value: 0 },
  /** Low warm sun from in front and from the wrist side, so it rakes the forearm and brings out the skin. */
  uSun: { value: new THREE.Vector3(0.34, 0.56, 0.76).normalize() },
  uShadowMap: { value: null as THREE.Texture | null },
  uShadowMat: { value: new THREE.Matrix4() },
  uShadowOn: { value: 0 },
  uShadowTexel: { value: 1 / 1024 },
  /** Cross-section: what lies beyond dot(p, xyz) > w is cut away. */
  uCut: { value: new THREE.Vector4(0, 0, 1, 1e9) },
};

const LIGHT = /* glsl */ `
uniform float uTime; uniform vec3 uSun; uniform sampler2D uShadowMap; uniform mat4 uShadowMat; uniform float uShadowOn; uniform float uShadowTexel; uniform vec4 uCut;
const vec3 SUN_COL = vec3(2.3, 1.68, 1.16);
const vec3 SKY_COL = vec3(0.36, 0.45, 0.70);
const vec3 BOUNCE = vec3(0.22, 0.17, 0.11);
const vec3 BACK_DIR = vec3(-0.64, 0.40, -0.66);
const vec3 BACK_COL = vec3(0.70, 0.62, 0.82);
vec3 ambient(vec3 n) { return mix(BOUNCE, SKY_COL, 0.5 + 0.5 * n.y); }
float backRim(vec3 n, vec3 v) { return pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0) * clamp(dot(n, BACK_DIR) * 0.8 + 0.45, 0.0, 1.0); }
float shadowAt(vec3 w, vec3 n) {
  if (uShadowOn < 0.5) return 1.0;
  vec4 p = uShadowMat * vec4(w, 1.0);
  vec3 q = p.xyz * 0.5 + 0.5;
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0 || q.z > 1.0) return 1.0;
  float bias = 0.0016 + 0.004 * (1.0 - clamp(dot(n, uSun), 0.0, 1.0));
  float lit = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++)
    lit += step(q.z - bias, textureLod(uShadowMap, q.xy + vec2(float(i) + 0.35 * float(j), float(j) - 0.35 * float(i)) * uShadowTexel * 3.2, 0.0).r);
  return lit / 9.0;
}
float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 hash22(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise3(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
/** Nearest and second nearest of one random point per square: the net of furrows, and pores. */
vec2 cells2(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); float a = 8.0; float b = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y); vec2 d = g + hash22(i + g) * 0.86 + 0.07 - f; float v = dot(d, d);
    if (v < a) { b = a; a = v; } else b = min(b, v);
  }
  return sqrt(vec2(a, b));
}
`;

// `discard` may not even be written in a vertex shader.
const FRAGMENT_ONLY = /* glsl */ `
void cutAway(vec3 w) { if (dot(w, uCut.xyz) > uCut.w) discard; }
`;

export function filmShader(vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform> = {}, options: Partial<THREE.ShaderMaterialParameters> = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: `${LIGHT}\n${vertexShader}`,
    fragmentShader: `precision highp float;\n${LIGHT}\n${FRAGMENT_ONLY}\n${fragmentShader}`,
    uniforms: { ...film, ...uniforms },
    ...options,
  });
}
