import * as THREE from "three";

/** Everything the world shaders share. One object, so changing the light or the haze changes every material. */
export const env = {
  uTime: { value: 0 },
  /** Haze above and below. Light comes from above in every place, which keeps a sense of up. */
  uFogA: { value: new THREE.Color("#93695f") },
  uFogB: { value: new THREE.Color("#2c1622") },
  uFogDensity: { value: 0.0105 },
  uKey: { value: new THREE.Vector3(0.35, 0.86, 0.37).normalize() },
  uCam: { value: new THREE.Vector3() },
  /** The player's own germ. The scenery parts around it and never hides it. */
  uMe: { value: new THREE.Vector3(1e4, 0, 0) },
  /** How much of that germ dissolves, 0..1, while it stands before the one the player fights. */
  uMyVeil: { value: 0 },
  /** 0..1: white cells hunt the player. The colour goes out of the whole body then, and only what lives keeps its own. */
  uDread: { value: 0 },
  /** 0..1: lights out, in the moment the hunt begins. Germs and white cells keep theirs. */
  uNight: { value: 0 },
  /** 0..1: the start screen and the lobby. The scenery is lit in the middle only, so that what stands round it can be read. */
  uStage: { value: 0 },
  /** Size of the picture in pixels. */
  uScreen: { value: new THREE.Vector2(1, 1) },
  uNoise: { value: null as THREE.Data3DTexture | null },
  /** From the world into the cell the player is in, whose surface is at 1 there. Kind 0: in no cell, 1: a round one, 2: a packed one, -1: in no cell, and the lens is beyond the edge of the organ. */
  uRoom: { value: new THREE.Matrix4() },
  uRoomKind: { value: 0 },
};

export const COMMON = /* glsl */ `
uniform float uTime; uniform vec3 uFogA; uniform vec3 uFogB; uniform float uFogDensity; uniform vec3 uKey; uniform vec3 uCam; uniform vec3 uMe; uniform float uMyVeil; uniform float uDread; uniform float uNight; uniform float uStage; uniform vec2 uScreen;
float lamp() { vec2 q = gl_FragCoord.xy / uScreen - vec2(0.5, 0.58); return (1.0 - 0.95 * uNight) * (1.0 - uStage * 0.84 * smoothstep(0.08, 0.6, length(q * vec2(0.95, 1.1)))); }
uniform highp sampler3D uNoise;
const vec3 COLD = vec3(0.34, 0.39, 0.56);
vec3 haze(vec3 dir) { vec3 c = mix(uFogB, uFogA, 0.5 + 0.5 * dir.y); return mix(c, dot(c, vec3(0.3, 0.55, 0.15)) * COLD * 1.1, uDread * 0.9) * lamp(); }
float hazeAt(float d) { return 1.0 - exp(-pow(d * uFogDensity, 1.35)); }
vec3 foggy(vec3 c, vec3 world) { vec3 v = world - uCam; float d = length(v); return mix(c, haze(v / max(d, 0.001)), hazeAt(d)); }
vec3 tone(vec3 c) { c = max(c, 0.0); c = c * (1.0 + c * 0.18) / (1.0 + c * 0.55) * 1.28; return pow(c, vec3(1.0 / 2.2)); }
// The body is the stage, not the play: less colour and less light than germs, white cells and things to take, which never go through here.
vec3 backdrop(vec3 c) { float l = dot(c, vec3(0.3, 0.55, 0.15)); return mix(mix(vec3(l), c, 0.8) * 0.8, l * COLD * 1.2, uDread * 0.9) * lamp(); }
float dither() { vec2 p = floor(gl_FragCoord.xy); return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// Scenery between the lens and the player dissolves.
void partForPlayer(vec3 world, float wide) {
  vec3 me = uMe - uCam; vec3 v = world - uCam; float near = length(v);
  float along = dot(v, me) / max(dot(me, me), 0.01);
  float keep = 1.0;
  if (along > 0.0 && along < 0.97) keep = smoothstep(wide * 0.45, wide, length(v - me * along));
  keep = min(keep, smoothstep(0.8, 3.4, near));
  if (keep < 1.0 && dither() >= keep) discard;
}
`;

export function shader(vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform> = {}, options: Partial<THREE.ShaderMaterialParameters> = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader: `precision highp float;\n${COMMON}\n${fragmentShader}`, uniforms: { ...env, ...uniforms }, ...options });
}
/** The shaders do their own light and tone curve, so colours are handed over in linear light. */
export const lin = (hex: string) => new THREE.Color(hex);

/** Four kinds of tiling noise in one small volume: r cells, g clouds, b grains, a fine clouds. */
export function makeNoise(n = 40): THREE.Data3DTexture {
  const data = new Uint8Array(n * n * n * 4);
  let s = 9;
  const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
  const list = (k: number) => Float32Array.from({ length: k }, rnd);
  const P5 = list(375);
  const P9 = list(2187);
  const G4 = list(64);
  const G8 = list(512);
  const G10 = list(1000);
  const worley = (P: Float32Array, c: number, x: number, y: number, z: number) => {
    const X = x * c;
    const Y = y * c;
    const Z = z * c;
    const i = Math.floor(X);
    const j = Math.floor(Y);
    const k = Math.floor(Z);
    let d = 9;
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let e = -1; e < 2; e++) {
      const o = (((i + a + c) % c) * c * c + ((j + b + c) % c) * c + ((k + e + c) % c)) * 3;
      const dx = i + a + P[o] - X;
      const dy = j + b + P[o + 1] - Y;
      const dz = k + e + P[o + 2] - Z;
      d = Math.min(d, dx * dx + dy * dy + dz * dz);
    }
    return Math.sqrt(d);
  };
  const value = (G: Float32Array, c: number, x: number, y: number, z: number) => {
    const X = x * c;
    const Y = y * c;
    const Z = z * c;
    const i = Math.floor(X);
    const j = Math.floor(Y);
    const k = Math.floor(Z);
    const f = (t: number) => t * t * (3 - 2 * t);
    const u = f(X - i);
    const v = f(Y - j);
    const w = f(Z - k);
    const g = (a: number, b: number, e: number) => G[((i + a) % c) * c * c + ((j + b) % c) * c + ((k + e) % c)];
    const m = (a: number, b: number, t: number) => a + (b - a) * t;
    return m(m(m(g(0, 0, 0), g(1, 0, 0), u), m(g(0, 1, 0), g(1, 1, 0), u), v), m(m(g(0, 0, 1), g(1, 0, 1), u), m(g(0, 1, 1), g(1, 1, 1), u), v), w);
  };
  let o = 0;
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const a = x / n;
    const b = y / n;
    const c = z / n;
    data[o++] = 255 * Math.min(1, worley(P5, 5, a, b, c));
    data[o++] = 255 * (value(G4, 4, a, b, c) * 0.65 + value(G8, 8, a, b, c) * 0.35);
    data[o++] = 255 * Math.max(0, 1 - worley(P9, 9, a, b, c));
    data[o++] = 255 * value(G10, 10, a, b, c);
  }
  const t = new THREE.Data3DTexture(data, n, n, n);
  t.format = THREE.RGBAFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

/** The lining of a vessel: flat cells side by side, each with the bulge of its nucleus. r, g slope; b distance to the seam; a nucleus. */
export function makeLining(c = 7, size = 256): THREE.DataTexture {
  let s = 77;
  const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
  const pts = Array.from({ length: c * c }, (_, n) => [((n % c) + 0.15 + rnd() * 0.7) / c, (Math.floor(n / c) + 0.15 + rnd() * 0.7) / c]);
  const h = new Float32Array(size * size);
  const seam = new Float32Array(size * size);
  const bulge = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size;
    const v = y / size;
    const ci = Math.floor(u * c);
    const cj = Math.floor(v * c);
    let d1 = 9;
    let d2 = 9;
    for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) {
      const p = pts[((cj + b + c) % c) * c + ((ci + a + c) % c)];
      const d = Math.hypot(p[0] + Math.floor((ci + a) / c) - u, p[1] + Math.floor((cj + b) / c) - v) * c;
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) d2 = d;
    }
    const k = y * size + x;
    seam[k] = Math.min(1, (d2 - d1) * 2.4);
    bulge[k] = Math.exp(-((d1 * 3) ** 2));
    // A low dome that drops off at its border, with the nucleus as a soft swelling. Straight slopes would look like pitched roofs.
    const e = Math.min(1, (d2 - d1) * 1.25);
    h[k] = (1 - (1 - e) ** 3) * 0.6 + bulge[k] * 0.42;
  }
  // Rounds off the ridges where the slopes of a dome meet.
  const at = (n: number) => (n + size) % size;
  for (let pass = 0; pass < 3; pass++) for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const from = h.slice();
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let o = -2; o <= 2; o++) sum += from[at(y + dy * o) * size + at(x + dx * o)];
      h[y * size + x] = sum / 5;
    }
  }
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const k = y * size + x;
    d[k * 4] = Math.max(0, Math.min(255, 128 + 420 * (h[y * size + at(x + 1)] - h[y * size + at(x - 1)])));
    d[k * 4 + 1] = Math.max(0, Math.min(255, 128 + 420 * (h[at(y + 1) * size + x] - h[at(y - 1) * size + x])));
    d[k * 4 + 2] = seam[k] * 255;
    d[k * 4 + 3] = bulge[k] * 255;
  }
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** The shape of packed cells, as `packNorm` in shared/world.ts has it. xyz: which way its surface faces, w: 1 on the surface. */
export const PACK_SHAPE = /* glsl */ `vec4 packShape(vec3 q) { vec3 a = q * q; a *= a; float s = dot(abs(q), vec3(1.0)) / 1.7; float s2 = s * s, s4 = s2 * s2; return vec4(a * q * q * q + sign(q) * s4 * s2 * s / 1.7, sqrt(sqrt(sqrt(dot(a, a) + s4 * s4)))); }`;

export const CELL_VERT = /* glsl */ `${PACK_SHAPE}
uniform vec3 uCam; uniform float uTime; uniform highp sampler3D uNoise;
in vec4 look; // seed, boxy, glow (4 more for the picked one), wobble
in vec3 tint; in vec4 nuc;
out vec3 vObj; out vec3 vCamObj; out vec3 vWorld; out vec3 vN; flat out vec4 vLook; flat out vec3 vTint; flat out vec4 vNuc;
void main() {
  vec3 q = position; vec3 g = position;
  if (look.y > 0.5) { vec4 s = packShape(q); q /= s.w; g = s.xyz; }
  // A lumpy, slowly breathing outline. Boxy cells only sink in, so neighbours stay apart.
  float w = textureLod(uNoise, q * 0.21 + look.x * 7.3 + uTime * 0.006, 0.0).g - 0.5;
  q *= 1.0 + (look.y > 0.5 ? min(w, 0.0) : w) * look.w;
  mat4 M = modelMatrix * instanceMatrix;
  vec4 wp = M * vec4(q, 1.0);
  vec3 d = uCam - M[3].xyz;
  vec3 s2 = vec3(dot(M[0].xyz, M[0].xyz), dot(M[1].xyz, M[1].xyz), dot(M[2].xyz, M[2].xyz));
  vCamObj = vec3(dot(d, M[0].xyz), dot(d, M[1].xyz), dot(d, M[2].xyz)) / s2;
  vObj = q; vWorld = wp.xyz; vLook = look; vTint = tint; vNuc = nuc;
  vN = normalize(M[0].xyz * g.x / s2.x + M[1].xyz * g.y / s2.y + M[2].xyz * g.z / s2.z);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
// One opaque surface, but every pixel looks into the cell: it follows a short ray through the cytoplasm,
// finds the nucleus, and picks up organelles from the noise volume on the way.
export const CELL_FRAG = /* glsl */ `
in vec3 vObj; in vec3 vCamObj; in vec3 vWorld; in vec3 vN; flat in vec4 vLook; flat in vec3 vTint; flat in vec4 vNuc;
uniform vec3 uCyto; uniform vec3 uDeep; uniform vec3 uNuc; uniform vec3 uOrg; uniform float uLobes; uniform float uRim; uniform float uGrain; uniform float uGloss; uniform float uNucleolus; uniform float uFibre; uniform float uSpots; uniform vec3 uGlowColor;
const vec3 FOE_GLOW = vec3(0.85, 0.06, 0.34);
out vec4 frag;
float ball(vec3 ro, vec3 rd, vec3 c, float r) { vec3 o = ro - c; float b = dot(o, rd); float h = b * b - dot(o, o) + r * r; return h < 0.0 ? -1.0 : -b - sqrt(h); }
void main() {
  partForPlayer(vWorld, 2.6);
  float seed = vLook.x;
  vec3 V = normalize(uCam - vWorld);
  vec3 bump = textureLod(uNoise, vObj * 0.9 + seed, 0.0).gra - 0.5;
  vec3 N = normalize(vN + bump * 0.26);
  float ndv = max(dot(N, V), 0.0);
  vec3 rd = normalize(vObj - vCamObj);
  rd = normalize(mix(rd, -normalize(vObj), 0.22)); // bends inward, like light entering water
  vec3 ro = vObj;
  float L = max(0.05, -2.0 * dot(ro, rd));
  float hit = 9.0; vec3 hc = vNuc.xyz; float r0 = vNuc.w;
  if (r0 > 0.0) {
    int n = int(uLobes);
    if (n > 1) r0 = 0.27;
    for (int i = 0; i < 4; i++) {
      if (i >= n) break;
      float a = float(i) * 2.3 + seed * 6.0;
      vec3 c = n > 1 ? vec3(cos(a) * 0.33, sin(a * 1.7) * 0.2, sin(a) * 0.33) : vNuc.xyz;
      float t = ball(ro, rd, c, r0);
      if (t > 0.0 && t < hit) { hit = t; hc = c; }
    }
  }
  float path = min(hit, L);
  float org = 0.0, seen = 1.0;
  float close = 1.0 - smoothstep(6.0, 30.0, distance(uCam, vWorld));
  for (int i = 0; i < 3; i++) {
    vec3 p = ro + rd * path * (0.08 + float(i) * 0.3);
    float nz = textureLod(uNoise, p * uGrain + seed * 3.0, 0.0).b;
    if (close > 0.0) nz = mix(nz, max(nz * 0.82, textureLod(uNoise, p * uGrain * 2.7 + seed * 5.0, 0.0).b), close);
    if (uFibre > 0.0) {
      // Filaments: they run from the nucleus out to the membrane and lean over on the way.
      vec3 out_ = p - vNuc.xyz; float far = length(out_);
      out_ /= max(far, 0.05);
      nz = mix(nz, 0.16 + textureLod(uNoise, out_ * 1.9 + vec3(far * 0.16, seed * 3.0, far * 0.1), 0.0).b, uFibre);
    }
    float o = smoothstep(0.60, mix(0.80, 0.70, close), nz);
    org += o * seen * uSpots; seen *= (1.0 - 0.38 * o) * 0.76;
  }
  vec3 thin = uCyto * vTint;
  float lit = 0.5 + 0.5 * dot(N, uKey);
  vec3 col = mix(thin * 1.05, uDeep * vTint, 1.0 - exp(-path * 1.15));
  // What is inside is only hinted at. As sharp flecks it was the loudest thing in the picture.
  col = mix(col, uOrg, clamp(org * 0.16, 0.0, 0.3));
  if (hit < L) {
    vec3 np = ro + rd * hit; vec3 nn = normalize(np - hc);
    float chrom = textureLod(uNoise, np * 1.5 + 9.0 * seed, 0.0).r;
    vec3 nc = uNuc * (0.45 + 0.75 * (0.5 + 0.5 * dot(nn, vec3(0.3, 0.9, 0.25)))) * (0.72 + 0.6 * chrom);
    if (uNucleolus > 0.5 && uLobes < 1.5 && ball(ro, rd, hc + vec3(0.1, 0.06, -0.05) * r0 * 2.0, r0 * 0.36) > 0.0) nc *= 0.6;
    col = mix(nc, col, 1.0 - exp(-hit * 1.1));
  }
  col *= 0.5 + 0.72 * lit;
  col += thin * pow(1.0 - ndv, 2.6) * uRim;
  vec3 H = normalize(uKey + V);
  float s = max(dot(N, H), 0.0);
  // A broad soft sheen. White is the colour of the immune system.
  col += uCyto * pow(s, 9.0) * 0.16 * uGloss;
  col = backdrop(col);
  float pick = step(2.0, vLook.z), sick = vLook.z - 4.0 * pick;
  // Below zero someone else is infecting it.
  col = mix(col, (sick < 0.0 ? FOE_GLOW : uGlowColor) * (0.45 + 0.9 * pow(1.0 - ndv, 1.4) + 0.5 * org), abs(sick));
  // The one the action button means.
  col += pick * vec3(0.95, 1.0, 0.9) * (0.03 + pow(1.0 - ndv, 2.6) * (0.75 + 0.3 * sin(uTime * 5.0)));
  frag = vec4(tone(foggy(col, vWorld)), 1.0);
}`;

/** The edge of the last circle: a ball of heat around what is still safe. */
export const DOME_VERT = /* glsl */ `out vec3 vWorld; out vec3 vN; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; vN = position; gl_Position = projectionMatrix * viewMatrix * w; }`;
export const DOME_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; out vec4 frag;
void main() {
  float d = distance(uCam, vWorld);
  float rim = 1.0 - abs(dot(normalize(vN), normalize(uCam - vWorld)));
  // Heat that rises: slow tongues, brighter along their edges.
  float n = textureLod(uNoise, vWorld * vec3(0.016, 0.010, 0.016) - vec3(0.0, uTime * 0.035, 0.0), 0.0).g;
  float tongue = smoothstep(0.46, 0.56, n) - 0.6 * smoothstep(0.58, 0.74, n);
  float a = (0.10 + 0.42 * tongue + 0.4 * rim * rim) * (1.0 - 0.7 * hazeAt(d * 0.7)) * smoothstep(1.0, 7.0, d);
  frag = vec4(mix(vec3(1.0, 0.30, 0.08), vec3(1.0, 0.72, 0.34), tongue) * a, a * 0.55);
}`;

/** The lit opening of a branch that leads to an organ. */
export const RING_VERT = /* glsl */ `out vec3 vWorld; out vec2 vUv; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
export const RING_FRAG = /* glsl */ `
in vec3 vWorld; in vec2 vUv; uniform vec3 uColor; uniform float uOn; uniform float uDisc; out vec4 frag;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float run = 0.5 + 0.5 * sin(uTime * 3.0 - r * 9.0);
  // Rings of light that run inwards: swim here.
  float a = uDisc > 0.5 ? smoothstep(1.0, 0.75, r) * smoothstep(0.1, 0.9, r) * (0.10 + 0.24 * run) : 0.95;
  a *= uOn * (1.0 - 0.7 * hazeAt(distance(uCam, vWorld) * 0.3));
  frag = vec4(uColor * a, a);
}`;

const FLAT_VERT = /* glsl */ `in float extra; out vec3 vWorld; out vec3 vN; out float vExtra;
void main(){ vWorld = position; vN = normal; vExtra = extra; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;

export const LINING_VERT = FLAT_VERT;
/** Vessel walls. Opaque from inside; from outside they are clear enough to see the blood run. */
export const LINING_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in float vExtra;
uniform sampler2D uTile; uniform vec3 uWallA; uniform vec3 uWallB; uniform float uScale; out vec4 frag;
void main() {
  #ifdef OUTSIDE
  partForPlayer(vWorld, 2.0);
  vec3 n0 = normalize(vN);
  #else
  vec3 n0 = -normalize(vN);
  #endif
  vec3 V = normalize(uCam - vWorld);
  vec3 w = pow(abs(n0), vec3(4.0)); w /= w.x + w.y + w.z;
  vec3 p = vWorld * uScale;
  vec4 a = texture(uTile, p.zy), b = texture(uTile, p.xz), c = texture(uTile, p.xy);
  vec4 t = a * w.x + b * w.y + c * w.z;
  vec3 slope = vec3(0.0, a.g - 0.5, a.r - 0.5) * w.x + vec3(b.r - 0.5, 0.0, b.g - 0.5) * w.y + vec3(c.r - 0.5, c.g - 0.5, 0.0) * w.z;
  vec3 N = normalize(n0 - slope * 1.7);
  float big = textureLod(uNoise, vWorld * 0.011, 0.0).g;
  float ndv = max(dot(N, V), 0.0);
  vec3 base = mix(uWallA, uWallB, big * 0.7 + t.a * 0.45);
  base = mix(base * 0.5, base, smoothstep(0.0, 0.5, t.b));
  float d = distance(uCam, vWorld);
  float head = 1.0 / (1.0 + d * d * 0.0012);
  vec3 col = base * (0.24 + 0.5 * (0.5 + 0.5 * dot(N, uKey)) + 0.85 * head * ndv);
  col += uWallB * vec3(1.0, 0.5, 0.35) * pow(1.0 - ndv, 2.2) * 0.42;
  // Wet, not polished: a broad soft sheen. A sharp one shows every facet of the mesh.
  col += mix(uWallB, vec3(1.0, 0.86, 0.78), 0.4) * (pow(max(dot(N, V), 0.0), 26.0) * 0.12 * head + pow(max(dot(N, normalize(uKey + V)), 0.0), 22.0) * 0.1);
  col = backdrop(col);
  #ifdef OUTSIDE
  // Clear in the middle and dense at the rim, so a vessel reads as a tube and what is behind it still shows.
  float alpha = mix(0.2, 0.82, pow(1.0 - max(dot(n0, V), 0.0), 1.9));
  #else
  float alpha = 1.0;
  #endif
  frag = vec4(tone(foggy(col, vWorld)), alpha);
}`;

/** The edge of an organ: felted fibres, or a pavement of flat cells where that is what lines it, as in the air sacs. */
export const SHEET_FRAG = /* glsl */ `${PACK_SHAPE}
uniform mat4 uRoom; uniform float uRoomKind;
in vec3 vWorld; in vec3 vN; in float vExtra; uniform vec3 uWallA; uniform vec3 uWallB; uniform sampler2D uTile; uniform float uPaved; uniform vec3 uNet; out vec4 frag;
// Fibres running one way: long streaks at two sizes. Returns height and its slope across them.
vec2 fibres(vec2 p, float seed) {
  float a = textureLod(uNoise, vec3(p.x * 0.010, p.y * 0.21, seed), 0.0).a;
  float b = textureLod(uNoise, vec3(p.x * 0.028 + 0.3, p.y * 0.62, seed + 0.4), 0.0).a;
  float a2 = textureLod(uNoise, vec3(p.x * 0.010, (p.y + 0.25) * 0.21, seed), 0.0).a;
  return vec2(a * 0.65 + b * 0.35, (a2 - a) * 4.0);
}
void main() {
  if (uRoomKind > 0.5) {
    // Some cells stand in the wall. Whoever is in one of them must not find it running through the room.
    vec3 q = (uRoom * vec4(vWorld, 1.0)).xyz;
    if ((uRoomKind > 1.5 ? packShape(q).w : length(q)) < 1.04) discard;
    partForPlayer(vWorld, 2.6);
  } else if (uRoomKind < -0.5) {
    // Looking in from outside: open everything on this side of the player.
    vec3 me = uMe - uCam;
    if (dot(vWorld - uCam, me) < dot(me, me) * 0.97) discard;
  }
  vec3 V = normalize(uCam - vWorld); vec3 N0 = normalize(vN); if (dot(N0, V) < 0.0) N0 = -N0;
  vec3 w = pow(abs(N0), vec3(4.0)); w /= w.x + w.y + w.z;
  // The plane the surface mostly lies in.
  vec2 p = w.x > w.y && w.x > w.z ? vWorld.zy : w.y > w.z ? vWorld.xz : vWorld.xy;
  float d = distance(uCam, vWorld);
  float big = textureLod(uNoise, vWorld * 0.012, 0.0).g;
  vec3 col; vec3 N = N0;
  if (uPaved > 0.5) {
    vec3 q = vWorld * 0.021;
    vec4 t = texture(uTile, q.zy) * w.x + texture(uTile, q.xz) * w.y + texture(uTile, q.xy) * w.z;
    N = normalize(N0 + (vec3(t.r, t.g, t.r) - 0.5) * 0.8);
    float grain = textureLod(uNoise, vWorld * 0.22, 0.0).b;
    col = mix(uWallA, uWallB, 0.25 + 0.55 * big + 0.2 * grain);
    col = mix(col * 0.62, col, smoothstep(0.0, 0.42, t.b));
    col = mix(col, uWallA * 0.8, t.a * 0.55);
    if (uNet.r > 0.0) {
      // An air sac: under a skin too thin to see lies a net of capillaries so dense that only small islands are left between them.
      vec3 e = vWorld * 0.0125;
      vec4 k = texture(uTile, e.zy) * w.x + texture(uTile, e.xz) * w.y + texture(uTile, e.xy) * w.z;
      float across = clamp(k.b * 1.25, 0.0, 1.0);
      float tube = sqrt(max(0.0, 1.0 - across * across));
      N = normalize(N0 - (vec3(k.r, k.g, k.r) - 0.5) * 2.6 * smoothstep(0.0, 0.3, tube));
      // Red cells squeeze through one after the other.
      float cells = textureLod(uNoise, vWorld * 0.075 + vec3(uTime * 0.05, 0.0, uTime * 0.035), 0.0).b;
      col = mix(mix(uWallA, uWallB, 0.55) * (0.55 + 0.4 * grain), uNet * (0.62 + 0.55 * smoothstep(0.42, 0.72, cells)), smoothstep(0.05, 0.55, tube) * 0.8);
      // The outlines of the flat cells over it, each as large as a dozen meshes.
      vec3 f = vWorld * 0.0031;
      float seam = texture(uTile, f.zy).b * w.x + texture(uTile, f.xz).b * w.y + texture(uTile, f.xy).b * w.z;
      col *= mix(0.72, 1.0, smoothstep(0.0, 0.09, seam));
    }
  } else {
    // Real fibres wander. Bending the whole field also hides that there are only three directions.
    vec4 bend = textureLod(uNoise, vWorld * 0.0085, 0.0), bend2 = textureLod(uNoise, vWorld * 0.031 + 0.5, 0.0);
    p += (bend.ga - 0.5) * 17.0 + (bend2.ag - 0.5) * 3.0;
    vec2 f1 = fibres(p, 0.1), f2 = fibres(vec2(p.x * 0.5 + p.y * 0.87, p.y * 0.5 - p.x * 0.87), 0.55), f3 = fibres(vec2(p.x * 0.5 - p.y * 0.87, p.y * 0.5 + p.x * 0.87), 0.8);
    float h = max(f1.x, max(f2.x, f3.x));
    float slope = h == f1.x ? f1.y : h == f2.x ? f2.y : f3.y;
    N = normalize(N0 + vec3(slope, slope * 0.6, -slope) * mix(0.35, 0.1, hazeAt(d)));
    col = mix(uWallA * 0.8, uWallB, smoothstep(0.35, 1.0, h) * (0.3 + 0.35 * bend.g) + 0.2 * big);
  }
  float key = 0.5 + 0.5 * dot(N, uKey);
  float head = 1.0 / (1.0 + d * d * 0.0012);
  col *= 0.3 + 0.62 * key + 0.35 * head * max(dot(N, V), 0.0);
  col += uWallB * pow(1.0 - max(dot(N, V), 0.0), 2.5) * 0.18;
  col = backdrop(col);
  frag = vec4(tone(foggy(col, vWorld)), 1.0);
}`;

/** Threads bend away from the player and sway a little. */
export const THREAD_VERT = /* glsl */ `
uniform vec3 uMe; uniform float uTime; in float extra; out vec3 vWorld; out vec3 vN; out float vExtra;
void main() {
  vec3 p = position; float a = extra * 50.0;
  p += vec3(sin(uTime * 0.7 + a + p.y * 0.05), cos(uTime * 0.6 + a + p.x * 0.04), sin(uTime * 0.5 + a * 1.7 + p.z * 0.05)) * 0.22;
  vec3 d = p - uMe; float l = length(d); p += d / max(l, 0.01) * 2.6 * smoothstep(3.6, 0.6, l);
  vWorld = p; vN = normal; vExtra = extra; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
export const THREAD_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in float vExtra; uniform vec3 uColor; uniform float uBand; uniform vec3 uPulse; out vec4 frag;
void main() {
  partForPlayer(vWorld, 2.4);
  // Close to the lens a thread would turn into a beam.
  float near = distance(uCam, vWorld);
  if (near < 9.0 && dither() >= smoothstep(2.0, 9.0, near)) discard;
  vec3 V = normalize(uCam - vWorld); vec3 N = normalize(vN);
  float ndv = max(dot(N, V), 0.0); float key = 0.5 + 0.5 * dot(N, uKey);
  // Each thread is a bundle of finer ones: soft streaks and a dark crease at the edge, no pattern.
  float streak = mix(1.0, 0.72 + 0.56 * textureLod(uNoise, vWorld * vec3(0.045, 0.16, 0.045) + vExtra * 5.0, 0.0).g, uBand);
  vec3 col = uColor * (0.7 + vExtra * 0.4) * streak * (0.28 + 0.72 * key) * mix(0.55, 1.0, smoothstep(0.0, 0.55, ndv));
  col += vec3(1.0) * pow(max(dot(N, normalize(uKey + V)), 0.0), 24.0) * 0.05;
  // Nerve signals run along the threads that carry them.
  col += uPulse * 0.3 * pow(max(0.0, sin(dot(vWorld, vec3(0.21, 0.17, 0.19)) - uTime * 6.0 + vExtra * 37.0)), 24.0);
  frag = vec4(tone(foggy(backdrop(col) * 0.85, vWorld)), 1.0);
}`;

/**
 * Red cells are placed entirely on the graphics card: a point along the middle of a vessel, a place in the stream
 * and a tumble. Nothing is computed per cell in JavaScript.
 */
export const RED_VERT = /* glsl */ `
precision highp float;
uniform highp sampler2D uCurves; uniform float uTime; uniform vec3 uCam; uniform vec3 uMe; uniform float uBeat;
in vec4 flow; in vec4 spin; // row, start, across x, across y | seeds, size
out vec3 vWorld; out vec3 vN; out float vR; out float vShade;
#ifdef TRUNK
uniform float uAt; uniform float uLoop; uniform float uTravel;
#endif
vec4 at(float row, float s) { float x = s * float(COLS - 1); int i = int(floor(min(x, float(COLS - 2)))); return mix(texelFetch(uCurves, ivec2(i, int(row)), 0), texelFetch(uCurves, ivec2(i + 1, int(row)), 0), x - float(i)); }
void main() {
  float rho = length(flow.zw);
  #ifdef TRUNK
  // A window of blood that travels with the player along the loop.
  float ds = mod(flow.y * WINDOW + uTravel * (1.0 - 0.62 * rho * rho) - uAt, WINDOW) - WINDOW * 0.5;
  float s = fract((uAt + ds) / uLoop); float e = 0.002;
  float ends = smoothstep(WINDOW * 0.5, WINDOW * 0.42, abs(ds));
  vec4 c = at(0.0, s), c1 = at(0.0, fract(s - e + 1.0)), c2 = at(0.0, fract(s + e));
  #else
  vec4 info = texelFetch(uCurves, ivec2(COLS, int(flow.x)), 0); // speed divided by length
  float s = fract(flow.y + uTime * info.x * (1.0 - 0.55 * rho * rho));
  float ends = smoothstep(0.0, 0.05, s) * smoothstep(1.0, 0.95, s);
  vec4 c = at(flow.x, s), c1 = at(flow.x, max(0.0, s - 0.02)), c2 = at(flow.x, min(1.0, s + 0.02));
  #endif
  vec3 T = normalize(c2.xyz - c1.xyz + 1e-4); vec3 U = normalize(cross(T, vec3(0.13, 1.0, 0.21))); vec3 W = cross(T, U);
  float loose = clamp((c.w - 4.9) / 6.0, 0.0, 1.0);
  float room = max(c.w - 3.4, 0.3);
  vec3 centre = c.xyz + (U * flow.z + W * flow.w) * room;
  // The stream parts around the player and around the line of sight to them.
  vec3 me = uMe - uCam; float along = clamp(dot(centre - uCam, me) / max(dot(me, me), 0.01), -0.3, 1.2);
  vec3 off = centre - (uCam + me * along); float od = length(off);
  centre += off / max(od, 0.01) * max(0.0, 5.4 - od);
  // Wide vessels let them tumble. In a capillary they line up face-on and bend like parachutes.
  float a = spin.x * 6.28 + uTime * (0.5 + spin.y) * loose, b = spin.z * 6.28 + uTime * 0.6 * loose;
  vec3 ax = normalize(mix(T, vec3(sin(a) * cos(b), sin(b), cos(a) * cos(b)), loose));
  vec3 e1 = normalize(cross(ax, vec3(0.31, 0.2, 0.93))), e2 = cross(ax, e1);
  vec3 q = position; float r2 = dot(q.xz, q.xz);
  q.y -= (1.0 - loose) * r2 * 0.55; q.xz *= 1.0 - (1.0 - loose) * 0.14;
  float size = 3.25 * spin.w * ends;
  vec3 n = normal; n.xz += (1.0 - loose) * 1.1 * q.xz * sign(normal.y);
  vWorld = centre + (e1 * q.x + ax * q.y + e2 * q.z) * size;
  vN = normalize(e1 * n.x + ax * n.y + e2 * n.z); vR = sqrt(r2); vShade = 1.0 - 0.5 * rho * rho * loose;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;
export const RED_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in float vR; in float vShade; uniform vec3 uVeil; uniform float uVeiled; out vec4 frag;
void main() {
  #ifndef STAND
  partForPlayer(vWorld, 2.2);
  #endif
  float near = distance(uCam, vWorld);
  vec3 V = normalize(uCam - vWorld); vec3 N = normalize(vN); if (dot(N, V) < 0.0) N = -N;
  vec3 g = textureLod(uNoise, vWorld * 0.05, 0.0).ggg;
  N = normalize(N + (textureLod(uNoise, vN * 0.7 + vR, 0.0).gar - 0.5) * 0.12);
  float ndv = max(dot(N, V), 0.0);
  // Thin in the middle, so light comes through there.
  float thick = mix(0.35, 1.0, smoothstep(0.1, 0.72, vR)) / max(0.35, ndv);
  // One cell alone is pale orange. It takes layers to make blood red.
  vec3 through = exp(-vec3(0.36, 2.2, 2.9) * thick * 1.15);
  float key = 0.5 + 0.5 * dot(N, uKey);
  float back = pow(max(dot(-V, uKey), 0.0), 2.0);
  float head = 1.0 / (1.0 + near * near * 0.0014);
  vec3 col = through * vec3(0.9, 0.56, 0.46) * (0.10 + 0.9 * key * key + 0.5 * back + 0.3 * head) * vShade * (0.8 + 0.4 * g);
  col += vec3(0.62, 0.09, 0.05) * pow(1.0 - ndv, 3.0) * 0.45;
  vec3 H = normalize(uKey + V);
  col += vec3(0.8, 0.36, 0.26) * pow(max(dot(N, H), 0.0), 16.0) * 0.16;
  col = backdrop(col) * mix(0.62, 1.12, key) * mix(1.0, 0.55, smoothstep(10.0, 75.0, near));
  // From outside, blood is seen through the vessel wall: duller, and never as bright as something that matters.
  col = mix(col, uVeil * (0.35 + dot(col, vec3(0.6, 0.3, 0.1))), uVeiled);
  frag = vec4(tone(foggy(col, vWorld)), 1.0);
}`;

/** The membrane seen from inside a cell, with the web of fibres under it. */
export const INNER_VERT = /* glsl */ `${PACK_SHAPE}
out vec3 vWorld; out vec3 vN; out vec3 vObj; uniform float uBox;
void main(){ vec3 q = position; vec3 g = q; if (uBox > 0.5) { vec4 s = packShape(q); q /= s.w; g = s.xyz; }
  mat4 M = modelMatrix; vec4 w = M * vec4(q, 1.0); vec3 s2 = vec3(dot(M[0].xyz, M[0].xyz), dot(M[1].xyz, M[1].xyz), dot(M[2].xyz, M[2].xyz));
  vWorld = w.xyz; vObj = q; vN = normalize(M[0].xyz * g.x / s2.x + M[1].xyz * g.y / s2.y + M[2].xyz * g.z / s2.z); gl_Position = projectionMatrix * viewMatrix * w; }`;
export const INNER_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vObj; uniform vec3 uWallA; uniform vec3 uWallB; uniform vec3 uGlowColor; uniform float uGlow; out vec4 frag;
const vec3 FOE_GLOW = vec3(0.85, 0.06, 0.34);
void main() {
  vec3 V = normalize(uCam - vWorld); vec3 q = vWorld * 0.05;
  vec4 a = textureLod(uNoise, q * 1.3, 0.0), b = textureLod(uNoise, q * 3.1 + 0.4, 0.0);
  vec3 N = normalize(-vN + (a.gra - 0.5) * 0.7);
  float ndv = max(dot(N, V), 0.0);
  float net = smoothstep(0.42, 0.62, 1.0 - a.r) * 0.6 + smoothstep(0.55, 0.8, b.b) * 0.5;
  vec3 col = mix(uWallA, uWallB, 0.25 + 0.5 * (0.5 + 0.5 * dot(N, uKey))) * (0.72 + 0.16 * net);
  col += uWallB * pow(1.0 - ndv, 2.0) * 0.25;
  col = backdrop(col);
  col = mix(col, (uGlow < 0.0 ? FOE_GLOW : uGlowColor) * (0.35 + net), abs(uGlow) * (0.5 + 0.09 * sin(uTime * 3.0 + vWorld.x * 0.4)));
  frag = vec4(tone(foggy(col, vWorld)), 1.0);
}`;

/** A straight tube bent into a curve between three points, one instance each. `position` is the share of the way along and the place around. */
export const RAIL_VERT = /* glsl */ `uniform vec3 uCam; in vec3 aA; in vec3 aM; in vec3 aC; out vec3 vWorld; out vec3 vN; out vec3 vObj;
void main(){ float t = position.x; vec3 p = mix(mix(aA, aM, t), mix(aM, aC, t), t); vec3 d = normalize(mix(aM - aA, aC - aM, t) + 1e-5);
  vec3 u = normalize(cross(d, vec3(0.31, 0.9, 0.3))), v = cross(d, u); vec3 n = u * position.y + v * position.z;
  float thin = smoothstep(0.7, 4.5, distance(uCam, (modelMatrix * vec4(p, 1.0)).xyz)); // Close to the lens it would turn into a beam.
  vec4 w = modelMatrix * vec4(p + n * 0.045 * thin, 1.0); vWorld = w.xyz; vObj = p; vN = normalize(mat3(modelMatrix) * n); gl_Position = projectionMatrix * viewMatrix * w; }`;

export const BODY_VERT = /* glsl */ `out vec3 vWorld; out vec3 vN; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`;
/** Germs are lit from inside and only half taken by the haze, so they never sink into the scenery. */
export const GERM_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; uniform vec3 uBase; uniform vec3 uLine; out vec4 frag;
void main() {
  vec3 V = normalize(uCam - vWorld); vec3 N = normalize(vN); float ndv = max(dot(N, V), 0.0);
  vec3 col = uBase * (0.7 + 0.8 * (0.5 + 0.5 * dot(N, uKey)));
  col = mix(col, uLine * 1.6, smoothstep(0.45, 0.8, 1.0 - ndv));
  col += vec3(1.0) * pow(max(dot(N, normalize(uKey + V)), 0.0), 50.0) * 0.5;
  frag = vec4(tone(mix(col, foggy(col, vWorld), 0.55)), 1.0);
}`;
