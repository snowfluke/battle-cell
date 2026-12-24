import * as THREE from "three";
import { makeNeedleGeometry, needleRadius } from "../render/needle-view.ts";
import { seeded, smooth, type BiteFrame } from "./frame.ts";
import { filmShader } from "./light.ts";
import { SKIN_RELIEF } from "./skin.ts";

/**
 * Below the pores: the dead flakes on top, a cut face through the living layers, the needle and the germs in its mouth.
 * Still millimetres. Inside this file positions are in the bite frame: x along the arm, y out of the skin, z away from
 * the lens. All sizes are true: the needle 35 µm wide, cells 7 to 30 µm, germs 3 µm.
 */

/** Outside radius of the needle, mm. */
export const NEEDLE_MM = 0.0175;

/** How deep the point is, in millimetres below the skin, at film time t. */
export function tipDepth(t: number): number {
  return 0.125 * smooth(11.75, 14.9, t) ** 0.85;
}

const SECTION_FRAG = /* glsl */ `
${SKIN_RELIEF}
uniform vec3 uTip; uniform vec3 uUp; uniform vec3 uFace; uniform vec3 uRight; uniform vec3 uOut;
in vec3 vL; in vec3 vW; out vec4 frag;

/** One layer of packed cells: distance to the wall between the two nearest, a random number for the cell, the way to its middle. */
void pack(vec2 p, out float wall, out float id, out vec2 to) {
  vec2 i = floor(p); vec2 f = fract(p); float a = 9.0; float b = 9.0; vec2 ra = vec2(0.0); vec2 rb = vec2(0.0); id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y); vec2 r = g + hash22(i + g) * 0.72 + 0.14 - f; float v = dot(r, r);
    if (v < a) { b = a; rb = ra; a = v; ra = r; id = hash12(i + g + 17.0); } else if (v < b) { b = v; rb = r; }
  }
  wall = dot(0.5 * (ra + rb), normalize(rb - ra + 1e-5));
  to = ra;
}

void main() {
  float px = length(fwidth(vL)) * 1000.0;
  float unused; float unused2;
  float surface = skinHeight(vec2(vL.x, vL.z), 0.004, unused, unused2);
  float X = vL.x * 1000.0;
  float D = (surface * 0.35 - vL.y) * 1000.0;
  if (D < 0.0) discard;
  vec2 q = vec2(X, D);
  vec2 warp = vec2(vnoise(q * 0.09), vnoise(q * 0.09 + 5.0)) - 0.5;
  // The border between living skin and the layer below runs in ridges.
  float floorD = 86.0 + 17.0 * sin(X * 0.052 + 1.3) * sin(X * 0.019 + 0.4) + 7.0 * (vnoise(vec2(X * 0.05, 3.0)) - 0.5);
  float d = D + warp.y * 4.5;
  vec3 albedo; vec2 bulge = vec2(0.0); float shine = 0.0;
  float wall; float id; vec2 to;
  if (d < 15.0) {
    // Dead, flat, empty scales, stacked like old paper.
    float s = d / 2.3 + vnoise(vec2(X * 0.055, d * 0.14)) * 2.1 + warp.x;
    float sheet = floor(s); float f = fract(s);
    float broken = smoothstep(0.42, 0.62, vnoise(vec2(X * 0.09 + sheet * 7.3, sheet * 3.1)));
    float gap = (1.0 - smoothstep(0.0, 0.22 + px * 0.12, min(f, 1.0 - f))) * (0.45 + 0.55 * broken);
    albedo = mix(vec3(0.56, 0.34, 0.23), vec3(0.74, 0.52, 0.34), hash12(vec2(sheet, floor(X / 34.0 + sheet * 0.37))));
    albedo = mix(albedo, vec3(0.16, 0.055, 0.045), gap * 0.85);
    bulge = vec2(0.0, (f - 0.5) * 0.9);
  } else if (d < 26.0) {
    pack(vec2((X + warp.x * 9.0) / 25.0, (d - 15.0) / 5.6), wall, id, to);
    float membrane = 1.0 - smoothstep(0.03, 0.12, wall);
    float grains = smoothstep(0.56, 0.72, vnoise(q * 0.85)) ;
    albedo = mix(vec3(0.42, 0.16, 0.15), vec3(0.55, 0.24, 0.2), id);
    albedo = mix(albedo, vec3(0.13, 0.025, 0.09), grains * 0.8);
    float nuc = 1.0 - smoothstep(0.2, 0.27, length(to * vec2(1.1, 0.9)));
    albedo = mix(albedo, vec3(0.16, 0.04, 0.16), nuc * step(0.45, id));
    albedo = mix(albedo, vec3(0.72, 0.4, 0.33), membrane);
    bulge = -to * vec2(0.5, 0.9);
  } else if (d < floorD - 14.0) {
    float shrink = 1.0 + 0.25 * (d - 26.0) / 45.0;
    pack(vec2((X + warp.x * 7.0) / (17.0 / shrink), (d - 26.0) / (13.0 / shrink) + warp.y * 0.3), wall, id, to);
    // Neighbours hold each other by many little bridges: the walls look prickly.
    float prickle = 0.035 * sin(atan(to.y, to.x) * 30.0 + id * 6.0) * (1.0 - smoothstep(0.5, 1.4, px));
    float gapw = 1.0 - smoothstep(0.035, 0.1, wall + prickle);
    float edge = 1.0 - smoothstep(0.1, 0.22, wall);
    albedo = mix(vec3(0.44, 0.15, 0.17), vec3(0.6, 0.25, 0.23), id);
    albedo *= 0.86 + 0.28 * vnoise(q * 0.55);
    albedo = mix(albedo, vec3(0.70, 0.36, 0.30), edge * 0.6);
    albedo = mix(albedo, vec3(0.2, 0.05, 0.07), gapw * 0.85);
    vec2 n0 = to + (vec2(vnoise(q * 0.3), vnoise(q * 0.3 + 3.0)) - 0.5) * 0.08 + vec2(id - 0.5, fract(id * 7.0) - 0.5) * 0.18;
    float nr = length(n0 * vec2(1.0, 1.12));
    float nuc = 1.0 - smoothstep(0.215, 0.255, nr);
    albedo = mix(albedo, vec3(0.34, 0.09, 0.24), (1.0 - smoothstep(0.26, 0.36, nr)) * 0.6);
    albedo = mix(albedo, mix(vec3(0.12, 0.03, 0.17), vec3(0.2, 0.06, 0.24), vnoise(q * 1.4)), nuc);
    albedo = mix(albedo, vec3(0.05, 0.008, 0.08), 1.0 - smoothstep(0.045, 0.085, length(n0 - vec2(0.06, -0.04))));
    bulge = -to * 1.25 - n0 * 1.4 * nuc;
    shine = 0.04;
  } else if (d < floorD) {
    // The dividing layer: tall narrow cells standing on the border.
    float h = d - (floorD - 14.5);
    pack(vec2((X + warp.x * 2.5 + h * 0.08) / 7.4, h / 30.0 + 0.27), wall, id, to);
    float column = fract((X + warp.x * 2.5 + h * 0.08) / 7.4 + (vnoise(vec2(X * 0.11, 0.0)) - 0.5) * 0.3);
    float side = min(column, 1.0 - column);
    albedo = mix(vec3(0.34, 0.09, 0.16), vec3(0.44, 0.15, 0.2), hash12(vec2(floor((X + h * 0.08) / 7.4), 1.0)));
    float nr = length(vec2((column - 0.5) * 7.4 / 2.5, (h - 6.5 - 2.0 * hash12(vec2(floor(X / 7.4), 2.0))) / 4.6));
    albedo = mix(albedo, vec3(0.11, 0.022, 0.17), 1.0 - smoothstep(0.85, 1.05, nr));
    albedo = mix(albedo, vec3(0.66, 0.33, 0.29), 1.0 - smoothstep(0.02, 0.09, side));
    bulge = vec2((column - 0.5) * 1.6, 0.0);
  } else {
    // Dermis: wavy bundles of collagen, a few spindle cells, one capillary with its red cells.
    float wave = d + 6.0 * sin(X * 0.07 + vnoise(q * 0.035) * 6.0);
    float fibre = vnoise(vec2(X * 0.045, wave * 0.3));
    float fine = vnoise(vec2(X * 0.16, wave * 1.05));
    albedo = mix(vec3(0.27, 0.085, 0.1), vec3(0.66, 0.34, 0.3), smoothstep(0.3, 0.72, fibre * 0.72 + fine * 0.28));
    float sp = smoothstep(0.76, 0.84, vnoise(vec2(X * 0.055 + 9.0, wave * 0.19)));
    albedo = mix(albedo, vec3(0.13, 0.03, 0.17), sp);
    vec2 cap = q - vec2(62.0, floorD + 34.0);
    float r = length(cap * vec2(1.0, 1.15));
    if (r < 13.0) {
      float cell = min(length((cap - vec2(-3.5, 0.5)) * vec2(1.0, 1.6)), length((cap - vec2(4.0, -2.0)) * vec2(1.3, 1.0)));
      albedo = mix(vec3(0.42, 0.1, 0.08), vec3(0.45, 0.018, 0.012), 1.0 - smoothstep(3.6, 4.4, cell));
      albedo = mix(albedo, vec3(0.62, 0.3, 0.3), smoothstep(10.0, 11.0, r));
    }
    bulge = vec2(0.0, (fibre - 0.5) * 2.2);
  }
  // Granules in the cytoplasm and mottle in the nuclei.
  float grain = vnoise(q * 1.9) * 0.6 + vnoise(q * 5.3) * 0.4;
  albedo *= 1.0 + (grain - 0.5) * 0.55 * (1.0 - smoothstep(0.25, 0.9, px));
  // The border itself: a thin pale sheet.
  albedo = mix(albedo, vec3(0.75, 0.46, 0.42), (1.0 - smoothstep(0.4, 1.6, abs(d - floorD))) * 0.85);
  // Lines where one layer meets the next.
  albedo *= 1.0 - 0.45 * (1.0 - smoothstep(0.2, 1.3, abs(d - 26.0))) - 0.4 * (1.0 - smoothstep(0.2, 1.2, abs(d - 15.0)));

  // Depth of focus of a real section: shading as if each cell were a little cushion on the cut face.
  vec3 n = normalize(uFace + (uRight * bulge.x - uOut * bulge.y) * 0.55);
  float nl = clamp(dot(n, uSun) * 0.6 + 0.4, 0.0, 1.0);
  // Light comes down through the skin and dies away.
  float sink = mix(1.0, 0.48, clamp(D / 170.0, 0.0, 1.0));
  vec3 c = albedo * (SUN_COL * nl * 0.52 + vec3(0.3, 0.2, 0.22)) * sink;
  c += vec3(1.0, 0.7, 0.55) * pow(max(dot(n, normalize(uSun + normalize(cameraPosition - vW))), 0.0), 24.0) * (0.05 + shine) * sink;
  c += vec3(0.5, 0.2, 0.1) * exp(-D / 9.0) * 0.25;

  // The wound the needle made: pressed, bruised walls along it and its shadow on the cut face.
  vec2 up = normalize(uUp.xy);
  vec2 rel = vec2(vL.x, vL.y) - uTip.xy;
  float along = dot(rel, up);
  float off = abs(dot(rel, vec2(-up.y, up.x)) - 0.004) * 1000.0;
  float track = (1.0 - smoothstep(15.0, 30.0, length(vec2(off, max(0.0, -along * 1000.0 + 4.0))))) * step(-0.02, along);
  c = mix(c, c * vec3(0.45, 0.25, 0.3), track * 0.8);
  frag = vec4(c, 1.0);
}`;

const FLAKE_VERT = /* glsl */ `
in float rim;
out vec3 vW; out vec3 vN; out float vRim; out float vSeed;
void main() {
  vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vW = w.xyz; vN = mat3(modelMatrix) * mat3(instanceMatrix) * normal; vRim = rim;
  vSeed = fract(instanceMatrix[3].x * 917.0 + instanceMatrix[3].z * 531.0);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FLAKE_FRAG = /* glsl */ `
uniform vec3 uBase; uniform float uShow;
in vec3 vW; in vec3 vN; in float vRim; in float vSeed; out vec4 frag;
void main() {
  cutAway(vW);
  vec3 v = normalize(cameraPosition - vW);
  vec3 n = normalize(vN);
  if (dot(n, v) < 0.0) n = -n;
  // Lying nearly flat on the skin, they are lit like it.
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.5));
  float px = length(fwidth(vW));
  float fine = 1.0 - smoothstep(0.0004, 0.002, px);
  n = normalize(n + (vec3(vnoise3(vW * 520.0), vnoise3(vW * 520.0 + 7.0), vnoise3(vW * 520.0 + 13.0)) - 0.5) * 0.35 * fine);
  vec3 albedo = uBase * (0.84 + 0.3 * vSeed) * mix(vec3(1.0), vec3(1.06, 0.98, 0.9), fract(vSeed * 7.0));
  albedo *= 0.88 + 0.24 * vnoise3(vW * 180.0);
  float shade = shadowAt(vW, n);
  float nl = dot(n, uSun);
  float wrap = clamp((nl + 0.32) / 1.32, 0.0, 1.0);
  vec3 c = albedo * (SUN_COL * wrap * wrap * 1.05 * (0.3 + 0.7 * shade) + ambient(n));
  // Thin and dry: the free edges catch the light.
  c += (albedo + 0.05) * smoothstep(0.78, 1.0, vRim) * 0.16;
  c += SUN_COL * pow(max(dot(n, normalize(uSun + v)), 0.0), 34.0) * 0.08 * shade;
  frag = vec4(c, uShow * (1.0 - smoothstep(0.93, 1.0, vRim) * 0.5));
}`;

function flakeGeometry(): THREE.BufferGeometry {
  const rnd = seeded(5);
  const position = [0, 0.02, 0];
  const rim = [0];
  const index: number[] = [];
  const sides = 8;
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2 + (rnd() - 0.5) * 0.35;
    const r = 0.82 + rnd() * 0.36;
    position.push(Math.cos(a) * r, (rnd() - 0.35) * 0.14, Math.sin(a) * r);
    rim.push(1);
    index.push(0, 1 + ((i + 1) % sides), 1 + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("rim", new THREE.Float32BufferAttribute(rim, 1));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const NEEDLE_VERT = /* glsl */ `
in float part; in float seam;
out vec3 vW; out vec3 vN; out vec3 vL; out float vPart; out float vSeam;
void main() {
  vL = position; vPart = part; vSeam = seam;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz; vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const NEEDLE_FRAG = /* glsl */ `
in vec3 vW; in vec3 vN; in vec3 vL; in float vPart; in float vSeam; out vec4 frag;
void main() {
  vec3 v = normalize(cameraPosition - vW);
  vec3 n = normalize(vN);
  float px = length(fwidth(vL));
  float fine = 1.0 - smoothstep(0.03, 0.25, px);
  vec3 p = vL * vec3(1.0, 0.55, 1.0);
  n = normalize(n + (vec3(vnoise3(p * 5.0), vnoise3(p * 5.0 + 4.0), vnoise3(p * 5.0 + 9.0)) - 0.5) * 0.3 * fine);
  if (!gl_FrontFacing) n = -n;
  float nv = clamp(abs(dot(n, v)), 0.0, 1.0);
  float edge = pow(1.0 - nv, 2.0);
  float lit = max(dot(n, uSun), 0.0) * 0.75 + 0.3 + 0.2 * max(n.y, 0.0);
  float rings = 0.93 + 0.07 * sin(vL.y * 17.0 + vnoise3(vL * 2.0) * 3.0) * fine;
  vec3 c = mix(vec3(0.40, 0.17, 0.035), vec3(0.07, 0.022, 0.008), clamp(edge * 1.1 + vSeam * 0.75, 0.0, 1.0)) * lit * rings * 1.25;
  if (vPart > 0.5 && vPart < 1.5) c *= 0.6;
  float spec = pow(max(dot(n, normalize(uSun + v)), 0.0), 70.0);
  c += vec3(1.0, 0.82, 0.56) * (spec * 1.3 + pow(1.0 - nv, 3.5) * 0.3 * (0.4 + 0.6 * max(n.y, 0.0)));
  float alpha = clamp(0.45 + edge * 0.55 + vSeam * 0.3 + spec, 0.0, 0.97);
  if (vPart > 2.5) alpha = 0.95;
  if (vPart > 1.5 && vPart < 2.5) { c = mix(c, vec3(0.75, 0.42, 0.12), 0.45); alpha = 0.92; }
  if (!gl_FrontFacing) alpha *= 0.82;
  frag = vec4(c, alpha);
}`;

const GERM_VERT = /* glsl */ `
out vec3 vW; out vec3 vN; out vec3 vL;
void main() {
  vL = position;
  vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vW = w.xyz; vN = mat3(modelMatrix) * mat3(instanceMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const GERM_FRAG = /* glsl */ `
uniform vec3 uColour; in vec3 vW; in vec3 vN; in vec3 vL; out vec4 frag;
void main() {
  vec3 v = normalize(cameraPosition - vW);
  vec3 n = normalize(vN);
  float nv = clamp(dot(n, v), 0.0, 1.0);
  float grain = vnoise3(vL * 3.5);
  vec3 c = uColour * (0.6 + 0.7 * grain) * (max(dot(n, uSun), 0.0) * 1.5 + 0.6);
  c += uColour * pow(1.0 - nv, 2.0) * 1.4 + vec3(1.0) * pow(max(dot(n, normalize(uSun + v)), 0.0), 40.0) * 0.6;
  frag = vec4(c, 1.0);
}`;

const DROP_FRAG = /* glsl */ `
in vec3 vW; in vec3 vN; in vec3 vL; out vec4 frag; uniform float uFade;
void main() {
  vec3 v = normalize(cameraPosition - vW);
  vec3 n = normalize(vN);
  float nv = clamp(abs(dot(n, v)), 0.0, 1.0);
  float spec = pow(max(dot(n, normalize(uSun + v)), 0.0), 60.0);
  float streak = vnoise3(vL * vec3(2.2, 0.9, 2.2) + uTime * vec3(0.0, 0.8, 0.0));
  vec3 c = vec3(0.6, 0.46, 0.42) + spec * 0.6;
  frag = vec4(c, (0.008 + 0.13 * pow(1.0 - nv, 2.0) + spec * 0.14) * (0.35 + 1.1 * streak) * uFade);
}`;

/** One shape per disease, radius about 1. */
function germShapes(): { colour: number[]; geometry: THREE.BufferGeometry }[] {
  const lumpy = (detail: number, f: (p: THREE.Vector3) => number) => {
    const g = new THREE.IcosahedronGeometry(1, detail);
    const p = g.getAttribute("position");
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      v.multiplyScalar(f(v));
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    return g;
  };
  const sporozoite = new THREE.TorusGeometry(1.15, 0.34, 8, 20, Math.PI * 1.15);
  const tube = sporozoite.getAttribute("position");
  for (let i = 0; i < tube.count; i++) {
    const a = Math.atan2(tube.getY(i), tube.getX(i));
    const cx = Math.cos(a) * 1.15;
    const cy = Math.sin(a) * 1.15;
    const thin = 0.25 + 0.75 * Math.sin(Math.min(Math.PI, Math.max(0, a)) * 0.87 + 0.15);
    tube.setXYZ(i, cx + (tube.getX(i) - cx) * thin, cy + (tube.getY(i) - cy) * thin, tube.getZ(i) * thin);
  }
  sporozoite.translate(0, -0.55, 0);
  return [
    // virus: a stolen bubble bristling with spikes
    { colour: [0.55, 0.22, 0.75], geometry: lumpy(2, (p) => ((Math.round(p.x * 3.1) + Math.round(p.y * 3.1) + Math.round(p.z * 3.1)) % 2 === 0 ? 1.1 : 0.82)) },
    { colour: [0.16, 0.58, 0.3], geometry: new THREE.CapsuleGeometry(0.55, 1.25, 4, 10) },
    { colour: [0.85, 0.68, 0.36], geometry: lumpy(2, (p) => 0.85 + 0.75 * Math.max(0, p.x * 0.6 + p.y * 0.8 - 0.55) * 1.6) },
    { colour: [0.3, 0.6, 0.85], geometry: lumpy(2, (p) => 0.95 + 0.34 * Math.sin(p.x * 3.1 + 1) * Math.sin(p.y * 2.7) + 0.22 * Math.sin(p.z * 4.2 + 2)) },
    { colour: [0.9, 0.3, 0.2], geometry: sporozoite },
    { colour: [0.86, 0.52, 0.08], geometry: new THREE.TorusKnotGeometry(0.62, 0.22, 48, 6, 2, 3) },
  ];
}

/** Scratch space for placing the germs. */
const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const p = new THREE.Vector3();
const one = new THREE.Vector3(1, 1, 1);

export class Micro {
  readonly group = new THREE.Group();
  private readonly section: THREE.Mesh;
  private readonly flakes: THREE.InstancedMesh;
  private readonly needle = new THREE.Group();
  private readonly germs: { mesh: THREE.InstancedMesh; at: THREE.Vector3[]; spin: THREE.Euler[] }[];
  private readonly drops: { mesh: THREE.Mesh; fade: { value: number } }[] = [];
  private readonly up: THREE.Vector3;
  private readonly tip = new THREE.Vector3();

  constructor(f: BiteFrame, needleUp: THREE.Vector3, skin: THREE.Color, low: boolean) {
    this.group.matrixAutoUpdate = false;
    this.group.matrix.makeBasis(f.x, f.n, f.z);
    this.up = new THREE.Vector3(needleUp.dot(f.x), needleUp.dot(f.n), needleUp.dot(f.z));

    // The quad is modelled at z = 0 and slid to the cut in the shader, so the layers stay put in space.
    const section = filmShader(
      "uniform float uCutZ; out vec3 vL; out vec3 vW; void main(){ vec3 p = vec3(position.xy, uCutZ); vL = p; vec4 w = modelMatrix * vec4(p, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
      SECTION_FRAG,
      { uTip: { value: this.tip }, uUp: { value: this.up }, uFace: { value: f.z.clone().negate() }, uRight: { value: f.x }, uOut: { value: f.n }, uAxisX: { value: f.x }, uAxisZ: { value: f.z }, uCutZ: { value: 0 } },
      { side: THREE.DoubleSide },
    );
    this.section = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.62).translate(0, -0.29, 0), section);
    this.section.frustumCulled = false;
    this.group.add(this.section);

    const count = low ? 520 : 1100;
    this.flakes = new THREE.InstancedMesh(flakeGeometry(), filmShader(FLAKE_VERT, FLAKE_FRAG, { uBase: { value: skin }, uShow: { value: 0 } }, { side: THREE.DoubleSide, transparent: true }), count);
    this.flakes.frustumCulled = false;
    const rnd = seeded(31);
    for (let i = 0; i < count; i++) {
      let x = 0;
      let z = 0;
      do {
        const r = 0.02 + rnd() ** 0.75 * 0.46;
        const a = rnd() * Math.PI * 2;
        x = Math.cos(a) * r;
        z = Math.sin(a) * r;
      } while (Math.hypot(x, z) < 0.034);
      const loose = rnd() > 0.88;
      e.set((rnd() - 0.5) * (loose ? 0.55 : 0.14), rnd() * Math.PI * 2, (rnd() - 0.5) * (loose ? 0.55 : 0.14));
      const size = 0.013 + rnd() * 0.008;
      const y = 0.0006 + rnd() * rnd() * 0.0045 + (loose ? 0.004 : 0);
      this.flakes.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q.setFromEuler(e), new THREE.Vector3(size, size * 0.55, size * (0.8 + rnd() * 0.3))));
    }
    this.group.add(this.flakes);

    const shell = makeNeedleGeometry(1.9 / NEEDLE_MM, 48, 40).scale(NEEDLE_MM, NEEDLE_MM, NEEDLE_MM);
    // The shaders' rings and grain are written for a needle of radius 1.
    const unit = shell.getAttribute("position").clone();
    for (let i = 0; i < unit.count; i++) unit.setXYZ(i, unit.getX(i) / NEEDLE_MM, unit.getY(i) / NEEDLE_MM, unit.getZ(i) / NEEDLE_MM);
    shell.setAttribute("unit", unit);
    const needleVert = NEEDLE_VERT.replace("vL = position;", "vL = unit;").replace("in float part;", "in vec3 unit; in float part;");
    const far = new THREE.Mesh(shell, filmShader(needleVert, NEEDLE_FRAG, {}, { side: THREE.BackSide, transparent: true, depthWrite: false }));
    const near = new THREE.Mesh(shell, filmShader(needleVert, NEEDLE_FRAG, {}, { side: THREE.FrontSide, transparent: true }));
    far.renderOrder = 6;
    near.renderOrder = 7;
    far.frustumCulled = near.frustumCulled = false;
    this.needle.add(far, near);
    // Local +y up the needle, local +x (the mouth) towards the lens.
    const face = new THREE.Vector3(0.18, 0.05, -1);
    face.addScaledVector(this.up, -face.dot(this.up)).normalize();
    this.needle.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(face, this.up, new THREE.Vector3().crossVectors(face, this.up)));
    this.group.add(this.needle);

    // Twenty-four germs, four of each of the six, packed into the slanted mouth.
    const pick = seeded(77);
    const germSize = 0.0015;
    const spots: THREE.Vector3[] = [];
    for (let i = 0; i < 24; i++) {
      let best = new THREE.Vector3();
      let room = -1;
      for (let tries = 0; tries < 60; tries++) {
        const y = 0.5 + pick() * 2.7;
        const inner = needleRadius(y) * 0.64;
        const z = (pick() * 2 - 1) * inner * 0.82;
        const x = (-0.35 + pick() * 1.2) * Math.sqrt(Math.max(0, inner * inner - z * z));
        const p = new THREE.Vector3(x, y, z).multiplyScalar(NEEDLE_MM);
        const d = Math.min(1, ...spots.map((s) => s.distanceTo(p)));
        if (d > room) {
          room = d;
          best = p;
        }
      }
      spots.push(best);
    }
    this.germs = germShapes().map((shape, k) => {
      const material = filmShader(GERM_VERT, GERM_FRAG, { uColour: { value: new THREE.Color().setRGB(shape.colour[0], shape.colour[1], shape.colour[2]) } });
      const mesh = new THREE.InstancedMesh(shape.geometry.scale(germSize, germSize, germSize), material, 4);
      mesh.frustumCulled = false;
      this.needle.add(mesh);
      return {
        mesh,
        at: [0, 1, 2, 3].map((j) => spots[(j * 6 + k + j) % 24]),
        spin: [0, 1, 2, 3].map(() => new THREE.Euler(pick() * 6, pick() * 6, pick() * 6)),
      };
    });

    // Saliva welling out of the mouth, carrying them along.
    const ball = new THREE.SphereGeometry(1, 24, 16);
    for (let i = 0; i < 5; i++) {
      const fade = { value: 1 };
      const material = filmShader("out vec3 vW; out vec3 vN; out vec3 vL; void main(){ vL = position; vec3 p = position * (1.0 + 0.1 * sin(position.y * 5.0 + uTime * 2.0) * sin(position.x * 4.0 + position.z * 3.0 - uTime)); vec4 w = modelMatrix * vec4(p,1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * (normal)); gl_Position = projectionMatrix * viewMatrix * w; }", DROP_FRAG, { uFade: fade }, { transparent: true, depthWrite: false });
      const mesh = new THREE.Mesh(ball, material);
      mesh.renderOrder = 8;
      mesh.frustumCulled = false;
      this.needle.add(mesh);
      this.drops.push({ mesh, fade });
    }
  }

  /** The point of the needle at time t, in film coordinates. */
  tipAt(t: number, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.up).multiplyScalar(-tipDepth(t)).applyMatrix4(this.group.matrix);
  }

  /** `cut` is how far along the frame's z everything nearer to the lens has been taken away, or null before the cut. */
  update(t: number, span: number, cut: number | null): void {
    this.group.visible = span < 1.7;
    if (!this.group.visible) return;
    this.section.visible = cut !== null;
    if (cut !== null) (this.section.material as THREE.ShaderMaterial).uniforms.uCutZ.value = cut;
    this.flakes.visible = span < 1.3;
    (this.flakes.material as THREE.ShaderMaterial).uniforms.uShow.value = 1 - smooth(0.25, 1.3, span);
    this.needle.visible = span <= 0.6;
    this.tip.copy(this.up).multiplyScalar(-tipDepth(t));
    this.needle.position.copy(this.tip);
    const out = smooth(13.4, 15, t);
    this.germs.forEach((g, k) => {
      g.at.forEach((at, j) => {
        const phase = k * 1.7 + j * 2.9;
        p.copy(at);
        p.x += Math.sin(t * 3.1 + phase) * 0.0006;
        p.y += Math.cos(t * 2.3 + phase * 1.3) * 0.0009;
        p.z += Math.sin(t * 2.7 + phase * 0.7) * 0.0006;
        // Some of those nearest the opening start to drift out.
        if ((j + k) % 5 === 0) {
          p.x += out * 0.016 * (0.5 + 0.5 * Math.sin(phase));
          p.y -= out * 0.012;
        }
        e.set(g.spin[j].x + t * 0.5, g.spin[j].y + t * 0.35, g.spin[j].z);
        g.mesh.setMatrixAt(j, m.compose(p, q.setFromEuler(e), one));
      });
      g.mesh.instanceMatrix.needsUpdate = true;
    });
    this.drops.forEach((d, i) => {
      const grow = smooth(12.6, 13.6, t);
      if (i === 0) {
        d.mesh.position.set(0.012, 0.015, 0);
        d.mesh.scale.set(0.008, 0.018, 0.009).multiplyScalar(0.5 + 0.5 * grow);
      } else {
        const s = (t * 0.22 + i * 0.23) % 1;
        d.mesh.position.set(0.016 + s * 0.022, 0.016 - s * 0.03 + Math.sin(i * 2) * 0.004, Math.sin(i * 4.1) * 0.01);
        d.mesh.scale.set(1, 1.8, 1).multiplyScalar((0.0013 + 0.0007 * (i % 3)) * grow);
        d.fade.value = Math.sin(Math.PI * s);
      }
    });
  }
}
