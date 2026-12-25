import * as THREE from "three";

/** Everything the world shaders share. One object, so changing the light or the haze changes every material. */
export const env = {
  uTime: { value: 0 },
  /** The sky overhead, and the haze at the horizon and below it. */
  uFogA: { value: new THREE.Color("#8a5a58") },
  uFogB: { value: new THREE.Color("#c39a8e") },
  uFogDensity: { value: 0.0027 },
  /** The colour that the place gives to ground, things and blood: see land/air.ts. */
  uTint: { value: new THREE.Color(1, 1, 1) },
  /** The lamp: light that falls in through the skin, from the north-west and forty degrees high. The baked shade of the land agrees with it. */
  uKey: { value: new THREE.Vector3(-0.56, 0.64, -0.53).normalize() },
  uCam: { value: new THREE.Vector3() },
  /** The player's own germ. The scenery parts around it and never hides it. */
  uMe: { value: new THREE.Vector3(1e4, 0, 0) },
  /** How see-through that germ is, 0..1, while it stands before the one the player fights. */
  uMyVeil: { value: 0 },
  /** 1 where the picture is antialiased. */
  uSmooth: { value: 0 },
  /** 0..1: white cells hunt the player. The colour drains out of the whole body then, and only what lives keeps its own. */
  uDread: { value: 0 },
  /** 0..1: the fever where the player is. Up to half, the organ will burn soon and light comes up from below; at 1 it burns. */
  uHeat: { value: 0 },
  /** The circle of the fever: x and z of its middle, and its radius. The body burns beyond it and nowhere inside. Last number 0: there is none. */
  uSafe: { value: new THREE.Vector4(0, 0, 1e4, 0) },
  /** 1: less motion was asked for. Flames stand still then. */
  uStill: { value: typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0 },
  /** 0..1: lights out, in the moment the hunt begins. Germs and white cells keep theirs. */
  uNight: { value: 0 },
  /** 0..1: the start screen and the lobby. The scenery is lit in the middle only, so that what stands round it can be read. */
  uStage: { value: 0 },
  /** Size of the picture in pixels. */
  uScreen: { value: new THREE.Vector2(1, 1) },
  uNoise: { value: null as THREE.Data3DTexture | null },
  /** The height of the land, so that water knows how deep it is and whatever stands knows where its foot is. `uLand`: corner and size of what the picture covers; size 0: there is no land. */
  uHeights: { value: null as THREE.DataTexture | null },
  uLand: { value: new THREE.Vector4(0, 0, 0, 0) },
  /** From the world into the cell the player is in, whose surface is at 1 there. Kind 0: in no cell, 1: a round one, 2: a packed one. */
  uRoom: { value: new THREE.Matrix4() },
  uRoomKind: { value: 0 },
};

/** The shape of packed cells, as `packNorm` in shared/world.ts has it. xyz: which way its surface faces, w: 1 on the surface. */
export const PACK_SHAPE = /* glsl */ `vec4 packShape(vec3 q) { vec3 a = q * q; a *= a; float s = dot(abs(q), vec3(1.0)) / 1.7; float s2 = s * s, s4 = s2 * s2; return vec4(a * q * q * q + sign(q) * s4 * s2 * s / 1.7, sqrt(sqrt(sqrt(dot(a, a) + s4 * s4)))); }`;

export const COMMON = /* glsl */ `${PACK_SHAPE}
uniform float uTime; uniform vec3 uFogA; uniform vec3 uFogB; uniform float uFogDensity; uniform vec3 uKey; uniform vec3 uCam; uniform vec3 uMe; uniform float uMyVeil; uniform float uDread; uniform float uNight; uniform float uStage; uniform vec2 uScreen;
uniform float uHeat; uniform vec4 uSafe; uniform float uStill; uniform float uSmooth; uniform vec3 uTint;
float lamp() { vec2 q = gl_FragCoord.xy / uScreen - vec2(0.5, 0.58); return (1.0 - 0.95 * uNight) * (1.0 - uStage * 0.84 * smoothstep(0.08, 0.6, length(q * vec2(0.95, 1.1)))); }
uniform highp sampler3D uNoise;
uniform highp sampler2D uHeights; uniform vec4 uLand;
float groundAt(vec2 xz) { return textureLod(uHeights, (xz - uLand.xy) / uLand.zw, 0.0).r; }
const vec3 LUMA = vec3(0.3, 0.55, 0.15);
// The two states of the whole picture, which nobody may take for each other. Fire is the fever and nothing else: red-orange to
// orange, always moving, light from below. Drained is the immune system at the player's heels: every colour gone to a flat grey, and still.
// Not a cold one: bluish, it was taken for frost, and the hunt for freezing to death.
const vec3 EMBER = vec3(0.62, 0.042, 0.002);
const vec3 FIRE = vec3(1.0, 0.19, 0.006);
/** The clock of whatever flickers. */
float flick() { return uTime * (1.0 - uStill); }
// Tongues of flame at a place, 0..1. They climb, and quiver sideways as things do in hot air.
float flames(vec3 p) {
  float t = flick();
  p.x += sin(p.y * 0.8 - t * 8.0) * 0.7;
  vec4 n = textureLod(uNoise, p * vec3(0.036, 0.013, 0.036) - vec3(0.0, t * 0.2, 0.0), 0.0);
  return smoothstep(0.47, 0.64, n.g * 0.68 + n.a * 0.32);
}
float heatAt(vec3 world) { return uSafe.w > 0.0 ? smoothstep(uSafe.z - 1.0, uSafe.z + 5.0, distance(world.xz, uSafe.xy)) : uHeat; }
vec3 drained(vec3 c) { return vec3(1.03, 1.0, 0.96) * mix(0.06, 0.33, clamp(dot(c, LUMA) * 2.0, 0.0, 1.0)); }
vec3 hazed(vec3 dir, float heat) {
  vec3 c = mix(uFogB, uFogA, smoothstep(-0.08, 0.75, dir.y));
  // Round the lamp the skin lets more light through.
  float sun = max(dot(dir, uKey), 0.0);
  c *= 1.0 + 0.32 * pow(sun, 5.0) + 0.5 * pow(sun, 40.0);
  if (heat > 0.0) {
    float under = 0.5 - 0.5 * dir.y;
    c = mix(c, EMBER * (0.08 + 0.9 * under * under), min(1.0, heat * 1.5));
    float fire = smoothstep(0.5, 1.0, heat);
    if (fire > 0.0) {
      float f = flames(uCam + dir * 45.0);
      c = mix(c, mix(EMBER * (0.05 + 0.4 * under), FIRE * (0.3 + 0.5 * under), f), fire);
    }
  }
  if (uDread > 0.0) c = mix(c, drained(c), uDread);
  return c * lamp();
}
vec3 haze(vec3 dir) { return hazed(dir, uHeat); }
// On the land the air near by is clear and the haze begins a little way off. In a cell, where it is thick, it begins at once.
float hazeAt(float d) { return 1.0 - exp(-pow(max(d - 16.0 * step(uFogDensity, 0.008), 0.0) * uFogDensity, 1.35)); }
// The haze lies low. What towers over the land, like the ribs and the heart, shows through it from far off.
float depthOfAir(vec3 world, float d) { return d * (1.0 - 0.45 * smoothstep(16.0, 90.0, world.y) * step(uFogDensity, 0.008)); }
vec3 foggy(vec3 c, vec3 world) { vec3 v = world - uCam; float d = length(v); return mix(c, hazed(v / max(d, 0.001), heatAt(world)), hazeAt(depthOfAir(world, d))); }
vec3 tone(vec3 c) { c = max(c, 0.0); c = c * (1.0 + c * 0.18) / (1.0 + c * 0.55) * 1.28; return pow(c, vec3(1.0 / 2.2)); }
// The body is the stage, not the play: less colour and less light than germs, white cells and things to take, which never go through here.
vec3 backdrop(vec3 c, vec3 world) {
  c = mix(vec3(dot(c, LUMA)), c, 0.9) * 0.92;
  float heat = heatAt(world);
  if (heat > 0.0) {
    // How far below the eye: that is where the light of a fever comes from.
    float under = clamp(0.5 - (world.y - uCam.y) / max(distance(world, uCam), 1.0), 0.0, 1.0);
    float l = dot(c, LUMA);
    float warm = min(1.0, heat * 1.6);
    c = c * mix(vec3(1.0), vec3(1.65, 0.62, 0.3), warm) + FIRE * under * under * warm * 0.36;
    float fire = smoothstep(0.5, 1.0, heat);
    // The light and shade of the body stay under the glow, or nobody would find the way out.
    // Burnt dark, with flames on it in tongues: from the needle the organs are still to be told apart.
    if (fire > 0.0) c = mix(c, mix(EMBER * (0.012 + l * 1.7), FIRE * (0.16 + l * 2.2), flames(world) * (0.55 + 0.45 * under)), fire * 0.9);
  }
  if (uDread > 0.0) c = mix(c, drained(c), uDread);
  return c * lamp();
}
// The share of this pixel that is drawn of what gives way. It goes into the alpha of the fragment: see PARTS.
float shown = 1.0;
// Cuts away whatever has 'past' below zero. The edge goes from nothing to all over 'soft', or is a clean line where nothing smooths it.
void cut(float past, float soft) {
  float keep = uSmooth > 0.5 ? clamp(past / max(soft, 1e-4) + 0.5, 0.0, 1.0) : step(0.0, past);
  if (keep <= 0.0) discard;
  shown *= keep;
}
// An edge a few pixels wide.
void cut(float past) { cut(past, min(fwidth(past) * 3.0, 1.0)); }
// x: units from the line of sight between the lens and the player, a great many beyond the player. y: how far along it, 0 at the lens.
vec2 sight(vec3 world) {
  vec3 me = uMe - uCam; vec3 v = world - uCam;
  float along = dot(v, me) / max(dot(me, me), 0.01);
  float k = clamp(along, 0.0, 1.0);
  return vec2(along < 0.97 ? length(v - me * k) : 99.0, k);
}
// In a cell there is no ground. With the lens outside of it the land is drawn round it, and nothing of that may be inside, or lie between the lens and it:
// ground cut off half way was taken for a slab that floats in the cell. So the cell is seen whole, with whoever is in it.
uniform mat4 uRoom; uniform int uRoomKind;
void aroundRoom(vec3 world) {
  if (uRoomKind <= 0) return;
  // In the cell's own measure its surface is at 1. Does the line of sight, from this point on, meet the cell?
  vec3 o = (uRoom * vec4(uCam, 1.0)).xyz, d = (uRoom * vec4(world, 1.0)).xyz - o;
  float a = max(dot(d, d), 1e-6), b = dot(o, d);
  if (uRoomKind == 1) { if (length(o + d * max(1.0, -b / a)) < 1.004) discard; return; }
  // A packed cell lies within a ball of 1.2. In there the point of the line that is deepest in the cell is closed in on from both sides.
  float h = b * b - a * (dot(o, o) - 1.44);
  if (h <= 0.0) return;
  float from = max(1.0, (-b - sqrt(h)) / a), to = (-b + sqrt(h)) / a;
  if (to <= from) return;
  for (int i = 0; i < 9; i++) {
    float m = 0.5 * (from + to);
    if (packShape(o + d * (m + 0.002)).w > packShape(o + d * (m - 0.002)).w) to = m;
    else from = m;
  }
  if (packShape(o + d * from).w < 1.004) discard;
}
// Scenery between the lens and the player opens for them. The hole widens towards the lens, or a rib or a cell right beside it would cover half the picture.
void partForPlayer(vec3 world, float wide) {
  vec2 s = sight(world);
  cut(s.x - wide * 0.75 - 5.0 * (1.0 - s.y) * (1.0 - s.y));
}
`;

export function shader(vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform> = {}, options: Partial<THREE.ShaderMaterialParameters> = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader: `precision highp float;\n${COMMON}\n${fragmentShader}`, uniforms: { ...env, ...uniforms }, ...options });
}
/**
 * For a material that gives way with `cut`. Where the picture is antialiased the alpha of a pixel is how many of its samples are drawn, so an edge is soft
 * without any pattern. No blending: with it, the chips of phones and Macs shade everything that is hidden behind as well.
 */
export const PARTS = { alphaToCoverage: true } as const;
/** Makes such a material see-through as a whole, and solid again. Its alpha is how much of it there is then. */
export function glass(m: THREE.Material, on: boolean): void {
  m.transparent = on;
  m.alphaToCoverage = !on;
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

/**
 * The one number a cell is told its state with: how far it is infected, -1..1, below zero by an enemy, plus 4 for the cell the action
 * button means, plus 8 for one that a killer T cell is putting down. An enemy shows strongly from the first moment.
 */
const CELL_STATE = /* glsl */ `
const vec3 FOE = vec3(1.0, 0.027, 0.292); // enemy pink, #ff2e93
const vec3 BONE = vec3(0.9, 0.96, 1.0); // the immune system, #f4fbff
/** x: infected, y: picked, z: being put down. */
vec3 cellState(float v) {
  float dying = step(6.0, v); v -= 8.0 * dying;
  float pick = step(2.0, v); v -= 4.0 * pick;
  return vec3(v < -0.0004 ? v * 0.34 - 0.66 : v, pick, dying);
}
float throb() { return 0.5 + 0.5 * sin(uTime * 11.0); }
`;

export const CELL_VERT = /* glsl */ `${PACK_SHAPE}
uniform vec3 uCam; uniform vec3 uMe; uniform float uTime; uniform highp sampler3D uNoise;
in vec4 look; // seed, boxy, state (see CELL_STATE), wobble
in vec3 tint; in vec4 nuc;
out vec3 vObj; out vec3 vCamObj; out vec3 vWorld; out vec3 vN; flat out vec4 vLook; flat out vec3 vTint; flat out vec4 vNuc; flat out float vVeil;
void main() {
  vec3 q = position; vec3 g = position;
  if (look.y > 0.5) { vec4 s = packShape(q); q /= s.w; g = s.xyz; }
  // A lumpy, slowly breathing outline. Boxy cells only sink in, so neighbours stay apart.
  float w = textureLod(uNoise, q * 0.21 + look.x * 7.3 + uTime * 0.006, 0.0).g - 0.5;
  q *= 1.0 + (look.y > 0.5 ? min(w, 0.0) : w) * look.w;
  // One that is being put down swells and shrinks.
  if (look.z > 6.0) q *= 1.0 + 0.045 * sin(uTime * 11.0);
  mat4 M = modelMatrix * instanceMatrix;
  vec4 wp = M * vec4(q, 1.0);
  vec3 d = uCam - M[3].xyz;
  vec3 s2 = vec3(dot(M[0].xyz, M[0].xyz), dot(M[1].xyz, M[1].xyz), dot(M[2].xyz, M[2].xyz));
  vCamObj = vec3(dot(d, M[0].xyz), dot(d, M[1].xyz), dot(d, M[2].xyz)) / s2;
  // How much the cell is in the way of the lens, 0..1: all of it by the time that the hole which opens for the player (partForPlayer) gets to it. In its own
  // measure its surface is at 1. Looked at in four places from the lens to three quarters of the way: one that the player stands before is not in the way.
  vec3 sightline = uMe - uCam;
  sightline = vec3(dot(sightline, M[0].xyz), dot(sightline, M[1].xyz), dot(sightline, M[2].xyz)) / s2;
  float size = pow(s2.x * s2.y * s2.z, 1.0 / 6.0);
  vVeil = 0.0;
  for (float k = 0.0; k < 0.8; k += 0.25) {
    float hole = 2.0 + 5.0 * (1.0 - k) * (1.0 - k);
    vVeil = max(vVeil, 1.0 - smoothstep(hole * 0.75, hole * 1.35, (length(vCamObj + sightline * k) - 1.0) * size));
  }
  vObj = q; vWorld = wp.xyz; vLook = look; vTint = tint; vNuc = nuc;
  vN = normalize(M[0].xyz * g.x / s2.x + M[1].xyz * g.y / s2.y + M[2].xyz * g.z / s2.z);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
// One opaque surface, but every pixel looks into the cell: it follows a short ray through the cytoplasm,
// finds the nucleus, and picks up organelles from the noise volume on the way.
// TISSUE: the cells of an organ, as against the things inside one. Those that one can go into have their nucleus, the rest are told none.
export const CELL_FRAG = /* glsl */ `
in vec3 vObj; in vec3 vCamObj; in vec3 vWorld; in vec3 vN; flat in vec4 vLook; flat in vec3 vTint; flat in vec4 vNuc; flat in float vVeil;
uniform vec3 uCyto; uniform vec3 uDeep; uniform vec3 uNuc; uniform vec3 uOrg; uniform float uLobes; uniform float uRim; uniform float uGrain; uniform float uGloss; uniform float uFibre; uniform float uSpots; uniform vec3 uGlowColor;
${CELL_STATE}
// What says "you can go in here" is the same in every organ: a dark nucleus with a soft light around it, and a calm clear edge. The light is
// a dim sea green, the colour of the inside of a cell. Paler it looked like the immune system. Between the two the organ keeps its colour.
const vec3 LIT = vec3(0.04, 0.4, 0.34);
const vec3 HEART = vec3(0.028, 0.012, 0.055);
out vec4 frag;
float ball(vec3 ro, vec3 rd, vec3 c, float r) { vec3 o = ro - c; float b = dot(o, rd); float h = b * b - dot(o, o) + r * r; return h < 0.0 ? -1.0 : -b - sqrt(h); }
void main() {
  #ifdef TISSUE
  aroundRoom(vWorld);
  // One that stands in the line of sight gives way as a whole: of one with only a hole in it the corners were left standing, as sharp as knives.
  // Where the picture is not antialiased there are no veils, and the hole grows until nothing is left of it.
  partForPlayer(vWorld, 2.6 + 24.0 * vVeil * vVeil * (1.0 - uSmooth));
  if (uSmooth < 0.5 && vVeil > 0.97) discard;
  // In quarters, as a pixel has four samples: any other share is made up of dots.
  shown *= 1.0 - 0.25 * floor(vVeil * 3.99);
  #else
  // Inside a cell a hole would be a bite out of the nucleus. What stands before the germ there turns to glass instead.
  shown = mix(0.25, 1.0, smoothstep(1.5, 4.5, sight(vWorld).x));
  #endif
  float seed = vLook.x;
  vec3 V = normalize(uCam - vWorld);
  vec3 bump = textureLod(uNoise, vObj * 0.9 + seed, 0.0).gra - 0.5;
  // Where it meets the ground it lies in shade, with a little of the flesh's red thrown back at it.
  float foot = uLand.z > 0.0 ? smoothstep(-1.0, 6.5, vWorld.y - groundAt(vWorld.xz)) : 1.0;
  vec3 N = normalize(vN + bump * 0.26);
  float ndv = max(dot(N, V), 0.0);
  float lit = 0.5 + 0.5 * dot(N, uKey);
  #ifdef TISSUE
  if (vNuc.w <= 0.0) {
    // Not a room: dull and dark, with nothing in it. It is part of the background, and costs next to nothing to draw.
    vec3 flesh = mix(uDeep, uCyto, 0.4) * vTint;
    flesh = mix(vec3(dot(flesh, vec3(0.3, 0.55, 0.15))), flesh, 0.55) * (0.17 + 0.31 * lit) * (0.92 + 0.3 * max(bump.x + 0.3, 0.0));
    vec3 line = vWorld - uCam; float far = length(line); vec3 air = hazed(line / max(far, 0.001), heatAt(vWorld));
    // Near, it takes on a shade darker than the haze and never a much darker one, or it would be a black shape in front of it. Far off it is gone into it.
    frag = vec4(tone(mix(max(mix(backdrop(flesh * mix(0.45, 1.0, foot), vWorld), air * 0.4, 0.45), air * 0.32), air, hazeAt(far))), shown);
    return;
  }
  #endif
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
  vec3 col = mix(thin * 1.05, uDeep * vTint, 1.0 - exp(-path * 1.15));
  // What is inside is only hinted at. As sharp flecks it was the loudest thing in the picture.
  col = mix(col, uOrg, clamp(org * 0.16, 0.0, 0.3));
  #ifndef TISSUE
  if (hit < L) {
    vec3 np = ro + rd * hit; vec3 nn = normalize(np - hc);
    float chrom = textureLod(uNoise, np * 1.5 + 9.0 * seed, 0.0).r;
    vec3 nc = uNuc * (0.45 + 0.75 * (0.5 + 0.5 * dot(nn, vec3(0.3, 0.9, 0.25)))) * (0.72 + 0.6 * chrom);
    if (uLobes < 1.5 && ball(ro, rd, hc + vec3(0.1, 0.06, -0.05) * r0 * 2.0, r0 * 0.36) > 0.0) nc *= 0.6;
    col = mix(nc, col, 1.0 - exp(-hit * 1.1));
  }
  #endif
  // Warm on the side of the lamp, cool and dim in its own shade, as the ground is.
  col *= mix(vec3(0.36, 0.29, 0.42), vec3(1.08, 0.99, 0.89), lit);
  col += thin * pow(1.0 - ndv, 2.6) * uRim;
  vec3 H = normalize(uKey + V);
  float s = max(dot(N, H), 0.0);
  // A broad soft sheen. White is the colour of the immune system.
  col += uCyto * pow(s, 9.0) * 0.16 * uGloss;
  float core = 0.0, halo = 0.0, edge = 0.0, ring = 0.0;
  #ifdef TISSUE
  // How near the line of sight passes to the middle of the nucleus, in its radii.
  vec3 toNuc = vNuc.xyz - ro;
  vec3 past = toNuc - rd * dot(toNuc, rd);
  float off = length(past) / r0;
  core = 1.0 - smoothstep(0.82, 1.08, off);
  // Beyond the next fight or so the light and the edge sink back, or a crowd of small far cells would be the busiest thing to be seen.
  float nigh = 1.0 - 0.7 * smoothstep(30.0, 85.0, distance(uCam, vWorld));
  halo = exp(-max(off - 0.9, 0.0) * max(off - 0.9, 0.0) * 3.0) * nigh;
  vec3 light = mix(uCyto, LIT, 0.94) * (0.72 + 0.34 * lit);
  col = mix(col * 1.08, light, halo * 0.48);
  // Grainy, never a flat disc: that would look like the pupil of an eye.
  if (core > 0.0) {
    float grain = textureLod(uNoise, (vNuc.xyz - past) * 1.7 + 9.0 * seed, 0.0).r;
    col = mix(col, mix(HEART, uNuc * 0.5, 0.15) * (0.75 + 0.7 * grain), core * (0.5 + 0.42 * nigh));
  }
  // 1 at the outline, whatever the shape and from wherever one looks: how far out the line of sight passes, against the surface here.
  vec3 sight = normalize(vObj - vCamObj);
  vec3 nearest = vCamObj - sight * dot(vCamObj, sight);
  edge = vLook.y > 0.5 ? packShape(nearest).w / packShape(vObj).w : length(nearest) / length(vObj);
  ring = smoothstep(0.82, 0.99, edge) * nigh;
  col = mix(col, light, ring * 0.72);
  #endif
  col *= mix(vec3(0.34, 0.2, 0.24), vec3(1.0), foot);
  // From the needle they are houses on the plate and not the plate itself.
  col *= 1.0 - 0.3 * smoothstep(170.0, 430.0, distance(uCam, vWorld));
  col = backdrop(col, vWorld);
  vec3 state = cellState(vLook.z);
  #ifdef TISSUE
  // The bright edge of the cell the button means, right before the lens, was a yellow sheet across the picture.
  state.y *= 1.0 - vVeil;
  #endif
  float sick = state.x, pick = state.y, dying = state.z;
  // Filling up: lime for the player's side, pink for an enemy. The nucleus stays to be seen.
  col = mix(col, (sick < 0.0 ? FOE : uGlowColor) * (0.4 + 0.75 * pow(1.0 - ndv, 1.4) + 0.4 * org + 0.25 * ring) * (1.0 - 0.6 * core), abs(sick));
  // The one the action button means: a lime outline that breathes, as wide on the screen near as far. As a share of the cell it was a lime wall
  // right behind the player's lime germ.
  if (pick > 0.0) {
    float breath = 0.5 + 0.5 * sin(uTime * 4.5);
    float from = (1.0 - edge) / max(fwidth(edge), 1e-5) / uScreen.y;
    float wide = 0.006 + 0.004 * breath;
    col = mix(col, uGlowColor * (0.9 + 0.25 * breath), pick * max(1.0 - smoothstep(wide, wide * 1.5, from), (0.3 + 0.12 * breath) * exp(-from / 0.035)));
  }
  // Being put down, with whoever is in it.
  col = mix(col, BONE * (0.45 + 0.5 * lit) * (1.0 - 0.7 * core), dying * (0.55 + 0.45 * throb()));
  // What calls for attention goes less far into the haze than the body around it.
  vec3 sighted = vWorld - uCam; float d = length(sighted);
  float fade = hazeAt(depthOfAir(vWorld, d)) * (1.0 - 0.4 * max(max(ring, halo), max(pick, abs(sick))) - 0.5 * dying);
  frag = vec4(tone(mix(col, hazed(sighted / max(d, 0.001), heatAt(vWorld)), fade)), shown);
}`;

/** The edge of the last circle: a wall of the same fire, around what is still safe. */
export const DOME_VERT = /* glsl */ `out vec3 vWorld; out vec3 vN; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; vN = position; gl_Position = projectionMatrix * viewMatrix * w; }`;
/** Sparks that rise where it is hot or will be: a few at first, a swarm where it burns. The same points all the time, in a box that goes with the lens. */
export const SPARK_VERT = /* glsl */ `
uniform float uTime; uniform float uStill; uniform float uHeat; uniform vec4 uSafe; uniform vec3 uCam; uniform vec2 uScreen;
out float vFade; out float vHot;
const float BOX = 46.0;
void main() {
  vec3 seed = position;
  float t = uTime * (1.0 - 0.8 * uStill);
  vec3 p = seed * BOX + vec3(sin(t * 1.7 + seed.z * 40.0) * 1.1, t * (3.5 + 5.0 * seed.x), cos(t * 1.3 + seed.x * 40.0) * 1.1);
  p = uCam + mod(p - uCam, BOX) - BOX * 0.5;
  float heat = uSafe.w > 0.0 ? max(step(uSafe.z, distance(p.xz, uSafe.xy)), uHeat * 0.6) : uHeat;
  vec4 v = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * v;
  float lit = step(fract(seed.x * 31.7 + seed.z * 17.3), pow(heat, 1.1));
  vFade = smoothstep(3.0, 9.0, -v.z) * smoothstep(0.5, 0.3, distance(p, uCam) / BOX);
  vHot = seed.y;
  gl_PointSize = lit * min((0.5 + 0.75 * seed.y) * projectionMatrix[1][1] * uScreen.y * 0.5 / max(-v.z, 1.0), uScreen.y * 0.055);
}`;
export const SPARK_FRAG = /* glsl */ `
in float vFade; in float vHot; out vec4 frag;
void main() {
  // A short upright streak. Round dots would look like things to take.
  float a = smoothstep(0.5, 0.15, length((gl_PointCoord - 0.5) * vec2(3.4, 1.0))) * vFade;
  frag = vec4(tone(FIRE * (0.9 + 0.9 * vHot)) * a, a);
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
  aroundRoom(vWorld);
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
  col = backdrop(col * uTint, vWorld) * mix(0.62, 1.12, key) * mix(1.0, 0.55, smoothstep(10.0, 75.0, near));
  // From outside, blood is seen through the vessel wall: duller, and never as bright as something that matters.
  col = mix(col, uVeil * (0.35 + dot(col, vec3(0.6, 0.3, 0.1))), uVeiled);
  frag = vec4(tone(foggy(col, vWorld)), shown);
}`;

/** The membrane seen from inside a cell, with the web of fibres under it. */
export const INNER_VERT = /* glsl */ `${PACK_SHAPE}
out vec3 vWorld; out vec3 vN; out vec3 vObj; uniform float uBox;
void main(){ vec3 q = position; vec3 g = q; if (uBox > 0.5) { vec4 s = packShape(q); q /= s.w; g = s.xyz; }
  mat4 M = modelMatrix; vec4 w = M * vec4(q, 1.0); vec3 s2 = vec3(dot(M[0].xyz, M[0].xyz), dot(M[1].xyz, M[1].xyz), dot(M[2].xyz, M[2].xyz));
  vWorld = w.xyz; vObj = q; vN = normalize(M[0].xyz * g.x / s2.x + M[1].xyz * g.y / s2.y + M[2].xyz * g.z / s2.z); gl_Position = projectionMatrix * viewMatrix * w; }`;
export const INNER_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec3 vObj; uniform vec3 uWallA; uniform vec3 uWallB; uniform vec3 uGlowColor; uniform float uGlow; out vec4 frag;
${CELL_STATE}
void main() {
  vec3 V = normalize(uCam - vWorld); vec3 q = vWorld * 0.05;
  vec4 a = textureLod(uNoise, q * 1.3, 0.0), b = textureLod(uNoise, q * 3.1 + 0.4, 0.0);
  vec3 N = normalize(-vN + (a.gra - 0.5) * 0.7);
  float ndv = max(dot(N, V), 0.0);
  float net = smoothstep(0.42, 0.62, 1.0 - a.r) * 0.6 + smoothstep(0.55, 0.8, b.b) * 0.5;
  vec3 col = mix(uWallA, uWallB, 0.25 + 0.5 * (0.5 + 0.5 * dot(N, uKey))) * (0.72 + 0.16 * net);
  col += uWallB * pow(1.0 - ndv, 2.0) * 0.25;
  col = backdrop(col, vWorld);
  // Whose it is, from the first moment: lime grows with the player's side's work, pink is strong at once.
  vec3 state = cellState(uGlow);
  float share = state.x > 0.0004 ? 0.18 + 0.4 * state.x : -0.68 * state.x;
  col = mix(col, (state.x < 0.0 ? FOE : uGlowColor) * (0.35 + net), share * (1.0 + 0.16 * sin(uTime * 3.0 + vWorld.x * 0.4)));
  // Being put down: the whole room beats bone white.
  col = mix(col, BONE * (0.42 + 0.5 * net), state.z * (0.3 + 0.55 * throb()));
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

/** Uneven ground takes its look from pictures: its colour and shade from above, what it is made of, and up close the tile of that tissue. */
export const GROUND_VERT = /* glsl */ `out vec3 vWorld; out vec3 vN; void main(){ vWorld = position; vN = normal; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
export const FLESH = /* glsl */ `
uniform highp sampler2DArray uTiles;
// Height of a tile at a place and, in world directions, its slope. The last number but one: which way its fibres run.
float tileAt(vec2 p, float tile, float size, float turn, out vec2 slope) {
  float c = cos(turn), s = sin(turn);
  vec2 q = vec2(c * p.x + s * p.y, c * p.y - s * p.x) / size;
  vec3 t = texture(uTiles, vec3(q, tile)).rgb;
  vec2 g = (t.rg - 0.5) * 2.0;
  slope = vec2(c * g.x - s * g.y, s * g.x + c * g.y);
  return t.b;
}
// Living tissue under the lamp: light goes a little way into it, and it is wet. The lamp is warm, what the sky sends into the shade is dim and cool,
// so that hills and hollows are told apart at a glance.
vec3 fleshLight(vec3 base, vec3 N, vec3 V, float shade, float wet) {
  float key = dot(N, uKey);
  float soft = max((key + 0.3) / 1.3, 0.0);
  vec3 c = base * (vec3(1.0, 0.93, 0.83) * 1.55 * soft * soft * shade + mix(vec3(0.24, 0.11, 0.13), vec3(0.4, 0.31, 0.37), 0.5 + 0.5 * N.y) * (0.4 + 0.6 * shade));
  c += base * vec3(1.0, 0.3, 0.2) * smoothstep(-0.35, 0.12, key) * smoothstep(0.5, 0.0, key) * 0.4 * shade;
  float ndv = max(dot(N, V), 0.0);
  // Edges seen at a slant shine, as they do under an electron microscope.
  float edge = 1.0 - ndv;
  c += (base * 0.55 + vec3(0.006, 0.002, 0.004)) * edge * edge * edge * (0.35 + 0.65 * shade);
  // Where the surface turns quickly from pixel to pixel a sharp glint would flicker. It is made broad and faint there.
  float busy = clamp(length(fwidth(N)) * 1.6, 0.0, 1.0);
  float h = max(dot(N, normalize(uKey + V)), 0.0);
  c += mix(base, vec3(1.0, 0.86, 0.8), 0.6) * (pow(h, mix(70.0, 12.0, busy)) * mix(0.24, 0.022, busy) + pow(h, 12.0) * 0.012) * wet * shade;
  return c;
}
`;
export const GROUND_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; out vec4 frag;
uniform sampler2D uGround; uniform sampler2D uLight; uniform sampler2D uKinds; uniform vec4 uKindTile[KINDS]; uniform vec4 uFrame;
${FLESH}
// One look into a tile that is laid on a plane: its slope there and its height. cs: cosine and sine of the way it is turned.
vec3 look(vec2 p, vec2 dx, vec2 dy, float tile, float size, vec2 cs) {
  mat2 R = mat2(cs.x, -cs.y, cs.y, cs.x);
  vec3 t = textureGrad(uTiles, vec3(R * p / size, tile), R * dx / size, R * dy / size).rgb;
  return vec3(((t.rg - 0.5) * 2.0) * R, t.b);
}
// The tissue on one plane. Two pieces of the same tile, shifted against each other, take turns in patches, so that nothing is seen to come again;
// whichever stands higher wins at the seam, so the patches interlock. Near by, a finer copy adds the grain.
vec3 surface(vec2 p, vec2 dx, vec2 dy, float tile, float size, float turn, float near) {
  vec2 cs = vec2(cos(turn), sin(turn));
  vec3 a = look(p, dx, dy, tile, size, cs);
  vec3 b = look(p + vec2(17.3, 41.9), dx, dy, tile, size * 1.21, cs);
  float patch_ = textureLod(uNoise, vec3(p * 0.013, 0.23), 0.0).g;
  vec3 t = mix(a, b, clamp((patch_ - 0.5) * 5.0 + (b.z - a.z) * 1.6 + 0.5, 0.0, 1.0));
  if (near > 0.03) {
    vec3 fine = look(p + 31.7, dx, dy, tile, size * 0.27, vec2(cs.x * 0.92 - cs.y * 0.39, cs.y * 0.92 + cs.x * 0.39));
    t.z = mix(t.z, t.z * 0.68 + fine.z * 0.32, near);
    t.xy += fine.xy * 0.55 * near;
  }
  return t;
}
void main() {
  // Only the ground that is drawn round a cell throws pixels away: one that can, costs a phone more all the time.
  #ifdef ROOM
  aroundRoom(vWorld);
  #endif
  vec2 uv = (vWorld.xz - uFrame.xy) / uFrame.zw;
  vec3 N0 = normalize(vN);
  vec3 V = uCam - vWorld; float d = length(V); V /= d;
  vec3 wx = dFdx(vWorld), wy = dFdy(vWorld);
  // Where one tissue ends and the next begins, the border is ragged.
  vec4 rough = textureLod(uNoise, vec3(vWorld.xz * 0.031, 0.37), 0.0), rough2 = textureLod(uNoise, vec3(vWorld.xz * 0.13, 0.71), 0.0);
  vec2 off = ((rough.ga - 0.5) * 6.0 + (rough2.ga - 0.5) * 2.6) * smoothstep(0.35, 0.8, N0.y);
  vec3 what = texelFetch(uKinds, ivec2(clamp((vWorld.xz + off - uFrame.xy) * 0.5, vec2(0.0), uFrame.zw * 0.5 - 1.0)), 0).rgb * 255.0;
  int kind = int(what.r + 0.5);
  // Red: the light. Green: how far from the skin. Blue: how wet from a river or a lake near by.
  vec3 lit = texture(uLight, uv).rgb;
  // Beyond the skin nothing of the body is left: its outer side falls away into the dark.
  float out_ = smoothstep(-15.0, -25.0, (lit.g * 255.0 - 128.0) * 0.5);
  // The very colour of the sky that way, or the pieces of ground would show as squares against it.
  vec3 dusk = hazed(-V, uHeat);
  if (kind == 0 || out_ >= 1.0) {
    frag = vec4(tone(dusk), 1.0);
    return;
  }
  vec4 tile = uKindTile[kind]; // which, units across, how deep, how wet
  float turn = what.g / 255.0 * 3.14159265;
  float wet = lit.b;
  float near = exp(-d * 0.026);
  float far = exp(-d * 0.0065);
  // On a cliff the tile is laid against it, or it would be drawn out into stripes. Between flat and steep the two are blended.
  // Only between the two are both looked up, which costs twice as much.
  float steep = smoothstep(0.84, 0.64, N0.y);
  vec3 bend = vec3(0.0);
  float h = 0.0;
  if (steep < 1.0) {
    vec3 t = surface(vWorld.xz, wx.xz, wy.xz, tile.x, tile.y, turn, near);
    bend = vec3(t.x, 0.0, t.y) * (1.0 - steep);
    h = t.z * (1.0 - steep);
  }
  if (steep > 0.0) {
    bool east = abs(N0.x) > abs(N0.z);
    // Its fibres lie along the wall there, and it is finer, so that a cliff seen from close by has something on it.
    vec3 t = surface(east ? vWorld.zy : vWorld.xy, east ? wx.zy : wx.xy, east ? wy.zy : wy.xy, tile.x, tile.y * 0.7, 0.0, near);
    bend += (east ? vec3(0.0, t.y, t.x) : vec3(t.x, t.y, 0.0)) * steep;
    h += t.z * steep;
  }
  vec3 N = normalize(N0 - bend * tile.z * (0.45 + 0.75 * far) * (1.0 - 0.5 * wet) * (1.0 + 0.5 * steep));
  if (steep > 0.0 && near > 0.03) {
    // Lumps that lie in space and not on a plane, so that no slope can draw them out.
    vec3 lumps = textureLod(uNoise, vWorld * 0.062, 0.0).gar + textureLod(uNoise, vWorld * 0.17 + 0.3, 0.0).agr * 0.6 - vec3(0.8);
    N = normalize(N + (lumps - N * dot(lumps, N)) * 0.85 * steep * (0.35 + 0.65 * near));
    h = mix(h, h * 0.6 + 0.4 * textureLod(uNoise, vWorld * 0.11, 0.0).g, steep * 0.6);
  }
  // The colour was painted as seen from above. On a cliff it would be drawn out too, so only its broad tone is kept there.
  vec3 base = texture(uGround, uv + off * 0.35 / uFrame.zw).rgb;
  if (steep > 0.0) base = mix(base, textureLod(uGround, uv, 3.5).rgb * (0.64 + 0.72 * textureLod(uNoise, vWorld * 0.045, 0.0).g) * (0.74 + 0.52 * textureLod(uNoise, vWorld * 0.17, 0.0).a), steep);
  // Large and small differences, as in everything that has grown: warmer here, cooler there, paler or deeper.
  vec4 broad = textureLod(uNoise, vec3(vWorld.xz * 0.0062, 0.11), 0.0), patches = textureLod(uNoise, vec3(vWorld.xz * 0.047, 0.53), 0.0);
  base *= (0.8 + 0.4 * broad.g) * (0.86 + 0.28 * patches.a);
  base *= mix(vec3(1.09, 0.95, 0.9), vec3(0.92, 0.97, 1.12), smoothstep(0.36, 0.64, broad.a));
  // Deep in the furrows the colour grows dark and full, on the ridges it is pale.
  float hollow = smoothstep(0.66, 0.1, h) * (0.35 + 0.65 * far);
  vec3 col = base * mix(vec3(1.0), vec3(0.5, 0.26, 0.38), hollow);
  col = mix(col, col * 1.2 + vec3(0.028, 0.02, 0.02), smoothstep(0.58, 0.98, h) * far);
  // Beside a river the ground is soaked.
  col = mix(col, col * vec3(0.66, 0.24, 0.25) + vec3(0.016, 0.0, 0.001), wet * (0.75 + 0.25 * rough2.g));
  // From close by, a fine grain, so that nothing is ever a smooth smear however near the lens comes.
  col *= 1.0 + (textureLod(uNoise, vWorld * 0.31, 0.0).b - 0.38) * 0.5 * smoothstep(20.0, 4.0, d);
  float shade = lit.r * lit.r * 1.12;
  shade *= mix(1.0, smoothstep(-0.2, 0.55, h), 0.6 * far);
  col = fleshLight(col, N, V, shade, min(1.1, tile.w * (1.0 + 0.4 * wet)) * (0.3 + 1.2 * smoothstep(0.38, 0.66, rough.a)));
  col = backdrop(col * uTint, vWorld);
  if (uSafe.w > 0.0) {
    // The line of the fire on the ground: seen from the needle too, where the wall itself is thin.
    float from = abs(distance(vWorld.xz, uSafe.xy) - uSafe.z + (rough2.g - 0.5) * 5.0);
    float line = exp(-from / (1.6 + d * 0.006));
    col = mix(col, FIRE * (1.15 + 0.5 * line), min(1.0, line * 1.15));
  }
  frag = vec4(tone(mix(foggy(col, vWorld), dusk, out_)), 1.0);
}`;

/**
 * Whatever stands on the land. The models of assets-src/land/models say what they are made of: `tint` is the square root of the colour and how much
 * light reaches it, `part` is the close-up tile, how far it sways (in 64ths of a unit), the effect times 32 plus its strength, and how far along its
 * thing a point lies.
 */
export const PROP_VERT = /* glsl */ `
uniform float uTime; uniform float uStill; uniform vec3 uCam; uniform float uFar;
in vec4 tint; in vec4 part; in vec2 seed; // seed: a number of its own, and how much of it has given way
out vec3 vWorld; out vec3 vN; out vec4 vTint; flat out float vTile; flat out int vFx; out float vAmt; out float vAlong; flat out float vSeed; out vec3 vLocal; out vec3 vLocalN; flat out float vShown;
void main() {
  mat4 M = modelMatrix * instanceMatrix;
  vec4 w = M * vec4(position, 1.0);
  float t = uTime * (1.0 - uStill);
  // Soft things lean to and fro, all of them a little later than their neighbours.
  w.xz += part.y / 64.0 * vec2(sin(t * 1.1 + w.x * 0.07 + w.z * 0.05), cos(t * 0.9 + w.z * 0.08));
  vWorld = w.xyz; vN = normalize(mat3(M) * normal); vTint = tint; vTile = part.x; vSeed = seed.x; vLocal = position; vLocalN = normal;
  vFx = int(part.z + 0.5) / 32; vAmt = (part.z - float(vFx * 32)) / 31.0; vAlong = part.w;
  // At the end of its range a thing fades in and out, and as a whole where it is in the way.
  vShown = (1.0 - smoothstep(uFar * 0.86, uFar, distance(M[3].xyz, uCam))) * (1.0 - seed.y);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
export const PROP_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; in vec4 vTint; flat in float vTile; flat in int vFx; in float vAmt; in float vAlong; flat in float vSeed; in vec3 vLocal; in vec3 vLocalN; flat in float vShown; out vec4 frag;
uniform vec4 uTileUse[TILES];
${FLESH}
/** Thin lines that wander and meet, as capillaries do. */
float veins(vec3 p) {
  float a = textureLod(uNoise, p * 0.043, 0.0).g, b = textureLod(uNoise, p.zxy * 0.093 + 0.3, 0.0).g;
  return max(1.0 - smoothstep(0.008, 0.034, abs(a - 0.5)), 0.65 * (1.0 - smoothstep(0.006, 0.028, abs(b - 0.5))));
}
void main() {
  aroundRoom(vWorld);
  cut(vShown - 0.5, 1.0);
  // Hairs are taller than the needle flies. Seen from up there they would cross the whole body, so they end low; near the player they stay whole.
  if (vFx == 3) {
    // Whoever rides over the body in the drop is as high as they are tall, and looks for a place to land: then none stays whole.
    float high = smoothstep(130.0, 240.0, uCam.y) * max(smoothstep(35.0, 70.0, distance(vWorld.xz, uMe.xz)), smoothstep(170.0, 250.0, uMe.y));
    cut(0.5 - high * smoothstep(45.0, 110.0, vWorld.y), 1.0);
  }
  vec3 N0 = normalize(vN); if (!gl_FrontFacing) N0 = -N0;
  vec3 V = uCam - vWorld; float d = length(V); V /= d;
  int k = int(vTile + 0.5);
  vec4 use = uTileUse[k];
  float far = exp(-d * 0.011);
  float h = 0.5; vec3 N = N0;
  if (far > 0.1) {
    vec3 w = pow(abs(N0), vec3(5.0)); w /= w.x + w.y + w.z;
    vec2 a, b, c; float size = use.x * 0.6;
    h = tileAt(vWorld.zy, float(k), size, 0.0, a) * w.x + tileAt(vWorld.xz, float(k), size, 0.0, b) * w.y + tileAt(vWorld.xy, float(k), size, 0.0, c) * w.z;
    N = normalize(N0 - (vec3(0.0, a.y, a.x) * w.x + vec3(b.x, 0.0, b.y) * w.y + vec3(c.x, c.y, 0.0) * w.z) * use.y * 0.85 * far);
  }
  vec3 base = vTint.rgb * vTint.rgb * (0.9 + 0.2 * fract(vSeed * 7.3)) * mix(1.0, 0.66 + 0.6 * h, far * use.w);
  float shade = vTint.a * mix(1.0, smoothstep(-0.2, 0.55, h), 0.55 * far * use.w);
  float near = exp(-d * 0.007);
  float gloss = 0.0;
  if (vFx == 2) {
    base *= mix(vec3(1.0), vec3(0.66, 0.36, 0.38), veins(vLocal + vSeed * 37.0) * vAmt * near);
    gloss = 0.25;
  } else if (vFx == 3) {
    // The scales of a hair, each 7 units long with a wavy free edge. The model is shaped to the same wave.
    float a = atan(vLocalN.z, vLocalN.x);
    float v = vLocal.y / 7.0 + 0.28 * sin(a * 3.0 + 1.7) + 0.17 * sin(a * 7.0);
    float f = fract(v), soft = clamp(fwidth(vLocal.y / 7.0) * 1.5, 0.02, 0.5);
    float scale = 0.8 + 0.3 * smoothstep(0.1, 0.85, f) - 0.3 * (1.0 - smoothstep(0.03, 0.06 + soft, f)) + 0.35 * smoothstep(0.93 - soft, 0.96, f);
    base *= mix(1.0, scale, vAmt * (1.0 - smoothstep(0.35, 0.8, soft)));
    gloss = 0.12;
  } else if (vFx == 4) {
    float wide = fwidth(vAlong) * 0.6;
    base *= 1.0 + vAmt * 0.3 * sin(vAlong * 0.6) * (1.0 - smoothstep(0.9, 2.4, wide));
  } else if (vFx == 5) {
    base *= 1.0 - (veins(vLocal * 1.7 + vSeed * 37.0) * 0.26 - (textureLod(uNoise, vLocal * 0.45, 0.0).a - 0.5) * 0.3) * vAmt * near;
  } else if (vFx == 6) {
    // Cells side by side, with darker seams between them.
    float cell = textureLod(uNoise, vLocal * 0.085 + vSeed, 0.0).r;
    base *= 1.0 + (0.1 - 0.42 * smoothstep(0.42, 0.72, cell)) * vAmt * near;
  } else if (vFx == 7) gloss = vAmt;
  vec3 col = fleshLight(base, N, V, shade, use.z);
  if (vFx == 5) col += base * pow(1.0 - max(dot(N, V), 0.0), 2.0) * 0.7 * vAmt * shade;
  if (gloss > 0.0) col += vec3(1.0, 0.94, 0.9) * pow(max(dot(N, normalize(uKey + V)), 0.0), 90.0) * 0.55 * gloss * shade;
  // Signals run along whatever carries them.
  if (vFx == 1) col += vec3(0.62, 0.45, 0.8) * vAmt * pow(max(0.0, sin(vAlong * 0.22 - uTime * 6.0 + vSeed * 40.0)), 24.0) * (1.0 - uStill);
  frag = vec4(tone(foggy(backdrop(col * uTint, vWorld), vWorld)), shown);
}`;

/** The surface of a river or a lake. `along`: units down the stream, across it from -1 to 1, how fresh the blood is, and half the width in units. */
export const WATER_VERT = /* glsl */ `in vec4 along; out vec3 vWorld; out vec4 vAlong; void main(){ vWorld = position; vAlong = along; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;
export const WATER_FRAG = /* glsl */ `
in vec3 vWorld; in vec4 vAlong; out vec4 frag; uniform vec3 uDeepA; uniform vec3 uDeepB; uniform vec3 uFoam; uniform float uLake; uniform float uLength; uniform float uBoil;
// Slopes of ripples at a place on the surface. Two of the noise's kinds that have nothing to do with each other serve as the two slopes,
// which takes one look where a real slope would take three.
vec2 ripples(vec2 q, float slice) { return (textureLod(uNoise, vec3(q, slice), 0.0).ga - 0.5) * 0.2; }
void main() {
  vec3 V = uCam - vWorld; float d = length(V); V /= d;
  aroundRoom(vWorld);
  float t = uTime * (1.0 - 0.7 * uStill);
  // How deep it is here. The shore is where it runs out, and not where a flat sheet cuts through the ground.
  float depth = vWorld.y - groundAt(vWorld.xz);
  vec4 grain = textureLod(uNoise, vec3(vWorld.xz * 0.085, 0.4), 0.0);
  float shore = depth + (grain.g - 0.5) * 0.9 + (grain.a - 0.5) * 0.35;
  float alpha = smoothstep(-0.05, 0.4, shore);
  // Past its two ends a river closes in a round, and its sides run out softly too: at the heart two rivers lie side by side at two heights, and the
  // straight edge of the higher one stood in the other as a flat dark patch.
  float over = max(max(-vAlong.x, vAlong.x - uLength), 0.0);
  if (uLake < 0.5) alpha *= smoothstep(vAlong.w + 2.0, vAlong.w - 2.0, length(vec2(over, vAlong.y * (vAlong.w + 2.2))) + (grain.g - 0.5) * 2.0);
  if (alpha <= 0.0) discard;
  float close = exp(-d * 0.011);
  // Two sheets slide over each other: down the stream in a river, round and round in a lake.
  float across = vAlong.y * (vAlong.w + 2.2);
  vec2 qa = uLake > 0.5 ? vWorld.xz + vec2(sin(t * 0.17), cos(t * 0.13)) * 4.0 : vec2(vAlong.x - t * 23.0, across);
  vec2 qb = uLake > 0.5 ? vWorld.zx * 1.1 + vec2(cos(t * 0.11), sin(t * 0.19)) * 5.0 : vec2(vAlong.x - t * 35.0, across + 13.0);
  // From far off the ripples are smaller than a pixel, and each would flash by itself: from the needle a river looked like asphalt.
  vec2 slope = ripples(qa * vec2(0.031, 0.045), 0.15) * mix(0.25, 1.3, close) + ripples(qb * vec2(0.077, 0.101), 0.62) * close;
  // The slopes are along and across the stream. In the world they turn with it: the screen derivatives say how.
  vec2 gx = vec2(dFdx(vAlong.x), dFdx(across)), gy = vec2(dFdy(vAlong.x), dFdy(across));
  vec2 px = dFdx(vWorld.xz), py = dFdy(vWorld.xz);
  if (uLake < 0.5) {
    float det = px.x * py.y - px.y * py.x;
    if (abs(det) > 1e-9) slope = vec2(slope.x * (gx.x * py.y - gy.x * px.y) + slope.y * (gx.y * py.y - gy.y * px.y), slope.x * (gy.x * px.x - gx.x * py.x) + slope.y * (gy.y * px.x - gx.y * py.x)) / det;
  }
  vec3 N = normalize(vec3(-slope.x * 2.4, 1.0, -slope.y * 2.4));
  float ndv = max(dot(N, V), 0.0);
  vec3 col;
  float deep = smoothstep(0.3, 3.4, depth);
  if (uLake < 0.5) {
    vec3 red = mix(uDeepB, uDeepA, vAlong.z);
    col = red * mix(1.25, 0.55, deep);
    // Half of blood is cells. Those under the surface are seen as dim discs with a hollow middle, deeper ones dimmer and slower.
    float a = textureLod(uNoise, vec3(qa * 0.048, 0.13), 0.0).r, b = textureLod(uNoise, vec3(qb * 0.037 + 0.3, 0.57), 0.0).r;
    float one = smoothstep(0.52, 0.34, a) * (0.45 + 0.55 * smoothstep(0.04, 0.27, a));
    float two = smoothstep(0.5, 0.3, b) * (0.45 + 0.55 * smoothstep(0.04, 0.25, b));
    float seen = 0.35 + 0.65 * close;
    // Crowded here, sparse there: an even spread would look printed.
    seen *= 0.35 + 1.0 * smoothstep(0.3, 0.7, textureLod(uNoise, vec3(qa * 0.012, 0.21), 0.0).a);
    col = mix(col, red * 1.9 + vec3(0.05, 0.006, 0.0), one * 0.45 * seen);
    col = mix(col, red * 1.45 + vec3(0.02, 0.0, 0.002), two * 0.38 * (1.0 - one) * seen);
    // Darker veils that are carried along.
    col *= 0.72 + 0.56 * textureLod(uNoise, vec3(qa * vec2(0.0062, 0.026), 0.8), 0.0).g;
  } else {
    float swirl = textureLod(uNoise, vec3(qa * 0.014 + slope * 0.8, t * 0.015), 0.0).g;
    col = mix(uDeepB, uDeepA, smoothstep(0.35, 0.68, swirl)) * mix(1.3, 0.8, deep);
    // Froth in patches, and bubbles that come up, swell and burst.
    float froth = smoothstep(0.55, 0.72, grain.g);
    float cell = textureLod(uNoise, vec3(vWorld.xz * 0.13, 0.9), 0.0).r;
    col = mix(col, uFoam, froth * smoothstep(0.52, 0.2, cell) * 0.3 * uBoil);
    // Two crops of them, half a beat apart, each on one clock: a clock of their own for every point would tear a bubble to shreds.
    // They come up in patches, where the lake works hardest.
    float works = uBoil > 0.5 && d < 170.0 ? smoothstep(0.42, 0.62, textureLod(uNoise, vec3(vWorld.xz * 0.011, 0.6 + t * 0.008), 0.0).g) : 0.0;
    for (int i = 0; i < 2; i++) {
      float beat = t * 0.42 + float(i) * 0.5;
      float r = textureLod(uNoise, vec3(vWorld.xz * (0.052 + 0.031 * float(i)) + float(i) * 0.37, floor(beat) * 0.233 + 0.1), 0.0).r;
      float age = fract(beat);
      float size = 0.34 * smoothstep(0.0, 0.8, age) * works;
      float dome = (1.0 - smoothstep(size * 0.86, size, r)) * step(age, 0.86) * step(0.03, size);
      float ring = (1.0 - smoothstep(0.0, 0.07, abs(r - size - (age - 0.86) * 1.5))) * step(0.86, age) * (1.0 - age) * 7.0 * step(0.03, size);
      // How high on the dome, and which way it falls off from there, so that the lamp finds one side of it.
      float up = clamp(r / max(size, 0.01), 0.0, 1.0);
      vec2 dr = vec2(dFdx(r), dFdy(r));
      vec2 px = dFdx(vWorld.xz), py = dFdy(vWorld.xz);
      float det = px.x * py.y - px.y * py.x;
      vec2 fall = abs(det) > 1e-9 ? vec2(dr.x * py.y - dr.y * px.y, dr.y * px.x - dr.x * py.x) / det : vec2(0.0);
      fall /= max(length(fall), 1e-5);
      N = normalize(mix(N, vec3(fall.x * up, sqrt(1.0 - up * up * 0.9), fall.y * up), dome));
      col = mix(col, mix(uDeepA * 1.25, uFoam * 0.85, up * up * up * up), dome * 0.75);
      col += uFoam * ring * 0.12;
    }
  }
  col *= 0.62 + 0.55 * max(dot(N, uKey), 0.0);
  // It mirrors the sky at a flat angle, and it is glossy.
  float slant = 1.0 - ndv;
  vec3 mirror = reflect(-V, N); mirror.y = abs(mirror.y);
  col = mix(col, hazed(mirror, uHeat) * (uLake > 0.5 ? vec3(0.8) : vec3(0.85, 0.5, 0.52)), 0.025 + 0.42 * slant * slant * slant * slant);
  float h = max(dot(N, normalize(uKey + V)), 0.0);
  col += vec3(1.0, 0.8, 0.74) * (pow(h, 220.0) * 0.85 * close + pow(h, 30.0) * 0.04) * (uLake > 0.5 ? 0.55 : 1.0);
  // A thin bright lip where it wets the shore.
  col = mix(col, uFoam, smoothstep(0.75, 0.25, shore) * smoothstep(-0.05, 0.25, shore) * 0.45);
  col = backdrop(col * uTint, vWorld);
  // Thin at the edge and in the shallows, so that the bed and what swims half sunk are seen through it.
  frag = vec4(tone(foggy(col, vWorld)), alpha * mix(0.62, 0.93, smoothstep(0.2, 2.8, depth)));
}`;

/** Steam over a lake: soft puffs that rise, spread and are gone. `puff`: where it starts and a number of its own. */
export const STEAM_VERT = /* glsl */ `
uniform float uTime; uniform float uStill; in vec4 puff; out vec3 vWorld; out vec2 vQ; out float vAge; out float vSeed;
void main() {
  float age = fract(uTime * (1.0 - 0.8 * uStill) * (0.07 + 0.04 * puff.w) + puff.w * 7.3);
  vec3 c = puff.xyz + vec3(sin(age * 3.0 + puff.w * 20.0) * 2.5, 1.0 + age * 15.0, cos(age * 2.3 + puff.w * 30.0) * 2.5);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 w = c + (right * position.x + up * position.y) * (2.5 + 7.0 * age);
  vWorld = w; vQ = position.xy; vAge = age; vSeed = puff.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;
export const STEAM_FRAG = /* glsl */ `
in vec3 vWorld; in vec2 vQ; in float vAge; in float vSeed; uniform vec3 uColor; out vec4 frag;
void main() {
  aroundRoom(vWorld);
  vec4 n = textureLod(uNoise, vec3(vQ * 0.7 + vSeed * 9.0, vAge * 0.6), 0.0);
  float r = length(vQ) + (n.g - 0.5) * 0.8;
  float a = smoothstep(1.0, 0.15, r) * smoothstep(0.0, 0.2, vAge) * smoothstep(1.0, 0.45, vAge) * 0.5;
  a *= smoothstep(4.0, 16.0, distance(uCam, vWorld));
  frag = vec4(tone(foggy(backdrop(uColor * (0.85 + 0.3 * smoothstep(-0.8, 0.8, vQ.y - vQ.x)), vWorld), vWorld)), a);
}`;

/** The sky: the skin from inside, with the light behind it. `uHigh` 1: seen from the needle, where nothing is round the body but a quiet dark. */
export const SKY_FRAG = /* glsl */ `
in vec3 vWorld; out vec4 frag; uniform float uHigh;
void main() {
  vec3 dir = normalize(vWorld);
  vec3 c = haze(dir);
  // Below the horizon there is ground everywhere. Where the lens is in a slope or under a cell and looks beneath it, it sees dark flesh. The light in a
  // cell is blue, and blue flesh is a black hole.
  // On the way down it stays as dark round the body as it was from the drop: the haze below the horizon was a flat brown sheet beside the arm.
  c = mix(c, uRoomKind > 0 ? vec3(0.05, 0.014, 0.017) : c * mix(vec3(0.2, 0.09, 0.1), vec3(1.0), uHigh * uHigh * uHigh), smoothstep(-0.02, -0.2, dir.y));
  float open = smoothstep(-0.01, 0.22, dir.y) * (1.0 - uHeat) * (1.0 - uDread) * (1.0 - uHigh);
  if (open > 0.0) {
    // The place on the skin one looks at, as if it hung four hundred units up.
    vec2 q = dir.xz / (dir.y + 0.2) * 0.42;
    vec4 a = textureLod(uNoise, vec3(q * 0.55, 0.2), 0.0), b = textureLod(uNoise, vec3(q * 1.7 + 0.3, 0.6), 0.0);
    // Where the skin is thin, more light comes through it: in large soft patches, and most toward the lamp.
    float thin = smoothstep(0.36, 0.7, a.a);
    float toward = max(dot(dir, uKey), 0.0);
    c += uFogB * vec3(1.15, 0.86, 0.72) * open * (0.34 * thin + 0.55 * toward * toward * toward);
    // Its cells: soft bright bodies with a dimmer seam between them.
    float cells = textureLod(uNoise, vec3(q * 2.1 + (b.ga - 0.5) * 0.12, 0.35), 0.0).r;
    c *= 1.0 + open * (0.2 * (0.45 - cells) - 0.1 * smoothstep(0.5, 0.72, cells));
    // Vessels stand dark before the light: trunks, and the twigs that leave them.
    float w1 = abs(a.g - 0.5 + (b.a - 0.5) * 0.2);
    float trunk = smoothstep(0.05, 0.004, w1);
    float twig = smoothstep(0.04, 0.0, abs(b.g - 0.5 + (a.r - 0.45) * 0.24)) * smoothstep(0.2, 0.04, w1);
    float veins = max(trunk, 0.6 * twig);
    // A thin halo round a trunk: its wall lets light through.
    c += uFogB * vec3(0.3, 0.08, 0.05) * smoothstep(0.11, 0.045, w1) * (1.0 - trunk) * open * 0.5;
    c = mix(c, c * vec3(0.66, 0.4, 0.5), veins * open * 0.6);
  }
  frag = vec4(tone(c), 1.0);
}`;
/**
 * The edge of the circle: a wall of fire. Ragged tongues that climb, a glowing curtain behind them, and a white-hot foot where it eats the ground.
 * From near by that was one flat sheet over half the picture, like a hole in the world: there it is single tongues, and the land goes on behind them.
 */
export const WALL_FRAG = /* glsl */ `
in vec3 vWorld; in vec3 vN; out vec4 frag;
void main() {
  float d = distance(uCam, vWorld);
  float up = vWorld.y - (uLand.z > 0.0 ? max(groundAt(vWorld.xz), 2.0) : 10.0);
  if (up < -3.0) discard;
  aroundRoom(vWorld);
  float t = flick();
  vec3 p = vWorld;
  p.x += sin(p.y * 0.17 - t * 3.6 + p.z * 0.05) * 2.6;
  p.z += sin(p.y * 0.13 - t * 2.9 + p.x * 0.06) * 2.0;
  // Stretched upwards, so that they are tongues and not specks.
  float big = textureLod(uNoise, p * vec3(0.024, 0.0075, 0.024) - vec3(0.0, t * 0.17, 0.0), 0.0).g;
  float mid = textureLod(uNoise, p * vec3(0.058, 0.019, 0.058) - vec3(t * 0.02, t * 0.46, 0.0), 0.0).g;
  float lick = big * 0.62 + mid * 0.38;
  // How high the flames stand here, and from there down they are whole.
  float top = 14.0 + 112.0 * smoothstep(0.3, 0.72, lick);
  float tongue = smoothstep(top, top * 0.45, up);
  float heart = smoothstep(0.4, 0.68, mid + 0.22 * smoothstep(40.0, 0.0, up));
  float foot = smoothstep(9.0, 0.5, up);
  float a = 0.24 * smoothstep(125.0, 0.0, up) + tongue * (0.4 + 0.42 * heart) + foot * 0.6;
  vec3 col = mix(EMBER * 1.3, FIRE * 1.25, clamp(heart * tongue + foot + 0.25 * tongue, 0.0, 1.0));
  col = mix(col, vec3(1.0, 0.46, 0.035) * 1.6, max(foot * foot, smoothstep(0.6, 0.78, lick) * heart * smoothstep(55.0, 0.0, up)));
  // A bright lip on every tongue.
  col += FIRE * 0.7 * tongue * (1.0 - tongue) * 2.0;
  float near = smoothstep(110.0, 35.0, d);
  if (near > 0.0) {
    float n = textureLod(uNoise, p * vec3(0.028, 0.009, 0.028) - vec3(0.0, t * 0.2, 0.0), 0.0).a * 0.7 + textureLod(uNoise, p * vec3(0.066, 0.022, 0.066) - vec3(t * 0.03, t * 0.55, 0.0), 0.0).a * 0.3;
    // Higher up less of the noise is enough to burn, so the tongues come to points and there is nothing above them.
    float over = n - 0.46 - up * 0.006;
    float blade = smoothstep(0.0, 0.06, over);
    float core = smoothstep(0.07, 0.2, over);
    float root = smoothstep(3.0, 0.0, up);
    a = mix(a, blade * (0.55 + 0.15 * core) + root * 0.6, near);
    col = mix(col, mix(mix(EMBER * 1.5, FIRE * 1.35, smoothstep(0.0, 0.1, over)), vec3(1.0, 0.46, 0.035) * 1.6, max(core, root)), near);
  }
  // Right before the lens a tongue would be a sheet over half the picture.
  a = clamp(a, 0.0, 1.0) * smoothstep(3.0, 24.0, d) * (1.0 - 0.25 * hazeAt(d * 0.4));
  frag = vec4(tone(col) * a, a * 0.8);
}`;
