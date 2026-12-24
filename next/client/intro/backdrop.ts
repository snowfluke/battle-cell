import * as THREE from "three";
import { seeded } from "./frame.ts";
import { filmShader } from "./light.ts";

/**
 * A garden at dusk, out of focus: sky, the dark line of hedges and trees, a few lamps, lawn. Everything here is soft on
 * purpose, as behind a portrait. It is painted by direction, so it turns with the lens and costs almost nothing.
 */
const SKY = /* glsl */ `
vec3 farLawn(float patchy) { return mix(vec3(0.062, 0.075, 0.028), vec3(0.14, 0.13, 0.05), patchy); }
vec3 skyColour(vec3 d) {
  float y = d.y;
  float az = atan(d.x, d.z);
  vec3 c = mix(vec3(1.05, 0.55, 0.3), vec3(0.45, 0.30, 0.40), smoothstep(0.02, 0.17, y));
  c = mix(c, vec3(0.085, 0.14, 0.30), smoothstep(0.16, 0.62, y));
  // Thin high cloud catching the last sun.
  float cloud = vnoise(vec2(az * 3.0, y * 22.0)) * vnoise(vec2(az * 7.0 + 3.0, y * 40.0));
  c += vec3(0.28, 0.13, 0.08) * smoothstep(0.28, 0.75, cloud) * smoothstep(0.04, 0.14, y) * (1.0 - smoothstep(0.2, 0.4, y));
  // Trees and hedge, two depths, with sky showing through their edges.
  for (int i = 0; i < 2; i++) {
    float fi = float(i);
    float top = (i == 0 ? 0.095 : 0.042) + 0.11 * (vnoise(vec2(az * (2.6 + fi * 2.0), fi * 7.0)) - 0.45) + 0.06 * (vnoise(vec2(az * (11.0 + fi * 5.0), 1.0 + fi)) - 0.5);
    float leaves = vnoise(vec2(az * 38.0, y * 38.0 + fi * 9.0));
    float cover = smoothstep(top + 0.025, top - 0.03, y + (leaves - 0.5) * 0.06);
    float mass = vnoise(vec2(az * 9.0 + fi, y * 14.0));
    vec3 leaf = mix(vec3(0.016, 0.028, 0.02), vec3(0.075, 0.085, 0.035), mass * mass + 0.35 * leaves * mass);
    if (i == 0) leaf = mix(leaf, vec3(0.16, 0.12, 0.16), 0.55);
    c = mix(c, leaf, cover);
  }
  // The lawn runs up into the foot of the hedge with no line between them.
  float patchy = vnoise(vec2(az * 6.0, y * 30.0));
  c = mix(c, farLawn(patchy), 1.0 - smoothstep(-0.035, 0.05, y + 0.02 * (patchy - 0.5)));
  return c;
}
/** Lamps and a window far off, as the soft discs a wide-open lens makes of them. */
vec3 bokeh(vec3 d) {
  vec3 sum = vec3(0.0);
  float az = atan(d.x, d.z);
  for (int i = 0; i < 16; i++) {
    float fi = float(i);
    // Gathered in two places: a string of lamps behind the person and another off to the side.
    float base = i < 9 ? -2.45 + fi * 0.13 : -1.35 + (fi - 9.0) * 0.2;
    vec2 at = vec2(base + (hash12(vec2(fi, 2.0)) - 0.5) * 0.09, (i < 9 ? 0.042 + 0.022 * sin(fi * 1.7) : 0.01 + 0.06 * hash12(vec2(fi, 5.0))));
    float a = az - at.x;
    a = mod(a + 3.14159, 6.28318) - 3.14159;
    float r = length(vec2(a * 0.92, d.y - at.y));
    float size = 0.006 + 0.012 * hash12(vec2(fi, 9.0));
    float disc = smoothstep(size, size * 0.72, r) * (0.72 + 0.28 * smoothstep(size * 0.35, size * 0.9, r));
    vec3 colour = mix(vec3(1.0, 0.56, 0.22), vec3(1.0, 0.82, 0.55), hash12(vec2(fi, 3.0)));
    float power = (0.3 + 0.75 * hash12(vec2(fi, 4.0))) * (0.9 + 0.1 * sin(uTime * 2.0 + fi * 3.0));
    sum += colour * (disc * power + 0.07 * power * exp(-r * r / (size * size * 5.0)));
  }
  return sum;
}
`;

export function makeSky(): THREE.Mesh {
  const sky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), filmShader(
    "out vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position.z = gl_Position.w * 0.99999; }",
    `in vec3 vDir; out vec4 frag; ${SKY} void main(){ vec3 d = normalize(vDir); frag = vec4(skyColour(d) + bokeh(d), 1.0); }`,
    {}, { side: THREE.BackSide, depthWrite: false },
  ));
  sky.frustumCulled = false;
  // Drawn after the solid things, so only the pixels they leave empty are shaded.
  sky.renderOrder = 2;
  return sky;
}

const GROUND_VERT = "out vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }";
const GROUND_FRAG = `${SKY}
uniform vec4 uFeet; in vec3 vW; out vec4 frag;
void main(){
  vec2 p = vW.xz / 1000.0;
  float big = vnoise(p * 2.3); float mid = vnoise(p * 11.0); float fine = vnoise(vec2(p.x * 90.0 + vnoise(p * 30.0) * 3.0, p.y * 90.0));
  vec3 albedo = mix(vec3(0.055, 0.085, 0.022), vec3(0.19, 0.20, 0.065), big * 0.55 + mid * 0.45);
  albedo = mix(albedo, vec3(0.16, 0.12, 0.06), smoothstep(0.62, 0.85, vnoise(p * 4.0 + 9.0)) * 0.6);
  albedo *= 0.55 + 0.9 * fine;
  float near = min(distance(vW.xz, uFeet.xy), distance(vW.xz, uFeet.zw));
  float contact = mix(0.3, 1.0, smoothstep(40.0, 260.0, near));
  float lit = shadowAt(vW, vec3(0.0, 1.0, 0.0));
  vec3 c = albedo * (SUN_COL * uSun.y * lit * contact + ambient(vec3(0.0, 1.0, 0.0)) * contact);
  float d = length(vW - cameraPosition);
  vec3 dir = (vW - cameraPosition) / d;
  c = mix(c, skyColour(normalize(vec3(dir.x, -0.02, dir.z))), smoothstep(2600.0, 12000.0, d));
  frag = vec4(c, 1.0);
}`;

/** The lawn under bare feet. `floor` is its height, `feet` the two soles (x, z, x, z). */
export function makeGround(floor: number, feet: THREE.Vector4, blades: number): { lawn: THREE.Mesh; grass: THREE.InstancedMesh } {
  const lawn = new THREE.Mesh(new THREE.CircleGeometry(16000, 48).rotateX(-Math.PI / 2), filmShader(GROUND_VERT, GROUND_FRAG, { uFeet: { value: feet } }));
  lawn.position.y = floor;
  lawn.frustumCulled = false;

  // One bent blade, 1 wide and 1 tall, scaled per instance.
  const blade = new THREE.BufferGeometry();
  blade.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, -0.32, 0.55, 0.12, 0.32, 0.55, 0.12, 0, 1, 0.42], 3));
  blade.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
  const material = filmShader(
    `out vec3 vW; out float vH; out float vSeed;
    void main(){ vec3 p = position; vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0);
      vSeed = fract(instanceMatrix[3].x * 0.137 + instanceMatrix[3].z * 0.071); vH = position.y;
      w.x += sin(uTime * 1.3 + instanceMatrix[3].x * 0.011) * 5.0 * position.y * position.y;
      vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    `in vec3 vW; in float vH; in float vSeed; out vec4 frag;
    void main(){ vec3 n = vec3(0.0, 0.8, 0.6);
      vec3 albedo = mix(vec3(0.05, 0.09, 0.02), vec3(0.22, 0.26, 0.07), vSeed) * (0.35 + 0.95 * vH);
      vec3 v = normalize(cameraPosition - vW);
      float through = pow(max(dot(-v, uSun), 0.0), 3.0);
      float lit = shadowAt(vW, vec3(0.0, 1.0, 0.0));
      frag = vec4(albedo * (SUN_COL * (0.45 + through) * (0.35 + 0.65 * lit) + ambient(n) * (0.4 + 0.6 * vH)), 1.0); }`,
    {}, { side: THREE.DoubleSide },
  );
  const grass = new THREE.InstancedMesh(blade, material, blades);
  const rnd = seeded(11);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const cx = (feet.x + feet.z) / 2;
  const cz = (feet.y + feet.w) / 2;
  for (let i = 0; i < blades; i++) {
    // Tufts: a few blades share a spot.
    const tuft = seeded(i - (i % 6) + 5);
    const r = 60 + Math.sqrt(tuft()) * 1500;
    const a = tuft() * Math.PI * 2;
    p.set(cx + Math.cos(a) * r + (rnd() - 0.5) * 45, floor - 3, cz + Math.sin(a) * r + (rnd() - 0.5) * 45);
    e.set((rnd() - 0.5) * 0.7, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.7);
    s.set(3.5 + rnd() * 3, 24 + rnd() * rnd() * 70, 26);
    grass.setMatrixAt(i, m.compose(p, q.setFromEuler(e), s));
  }
  grass.frustumCulled = false;
  return { lawn, grass };
}
