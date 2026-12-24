import * as THREE from "three";
import { seeded, type BiteFrame } from "./frame.ts";
import { filmShader } from "./light.ts";

/**
 * The person's skin, from the whole body down to its pores. The model's triangles around the bite are cut out and divided
 * again and again towards the needle, so there is no second mesh to line up and no seam to hide.
 */

/** Pores, furrows and mottling, in millimetres along the forearm. Each level fades out before it could shimmer. */
export const SKIN_RELIEF = /* glsl */ `
uniform vec3 uAxisX; uniform vec3 uAxisZ;
float skinHeight(vec2 q, float px, out float furrow, out float pore) {
  furrow = 0.0; pore = 0.0; float h = 0.0;
  if (px > 0.16) return 0.0;
  vec2 warp = vec2(vnoise(q * 1.9), vnoise(q * 1.9 + 7.3)) - 0.5;
  float f1 = 1.0 - smoothstep(0.035, 0.13, px);
  if (f1 > 0.0) {
    // Turned and stretched a little: the deep lines run across the arm more than along it. Uneven, so no tiles show.
    vec2 c = cells2(mat2(0.87, -0.5, 0.5, 0.87) * q * vec2(2.0, 2.7) + warp * 0.55);
    float uneven = smoothstep(0.18, 0.7, vnoise(q * 3.3 + 4.0));
    float g = (1.0 - smoothstep(0.0, 0.3, c.y - c.x)) * f1 * (0.3 + 0.7 * uneven);
    furrow += g * 0.42; h -= 0.016 * g;
    h += 0.026 * (1.0 - c.x * c.x) * f1;
    vec2 at = q * 1.6 + 3.1;
    float spot = (1.0 - smoothstep(0.03, 0.12, cells2(at).x)) * step(0.45, hash12(floor(at + 0.5)));
    pore = spot * f1; h -= 0.022 * pore;
  }
  float f2 = 1.0 - smoothstep(0.008, 0.035, px);
  if (f2 > 0.0) {
    vec2 c = cells2(mat2(0.6, 0.8, -0.8, 0.6) * q * 8.0 + warp * 1.1);
    float g = (1.0 - smoothstep(0.0, 0.3, c.y - c.x)) * f2 * (0.3 + 0.7 * vnoise(q * 9.0));
    furrow += g * 0.3; h -= 0.0052 * g; h += 0.0075 * (1.0 - c.x * c.x) * f2;
  }
  float f3 = 1.0 - smoothstep(0.0022, 0.009, px);
  if (f3 > 0.0) {
    vec2 c = cells2(q * 31.0 + warp * 2.5);
    float g = (1.0 - smoothstep(0.0, 0.2, c.y - c.x)) * f3;
    furrow += g * 0.14; h -= 0.0016 * g; h += 0.0014 * vnoise(q * 90.0) * f3;
  }
  // The very spot where the needle goes in is level.
  float flat0 = smoothstep(0.015, 0.09, length(q));
  furrow *= mix(0.2, 1.0, flat0); pore *= flat0;
  return h * flat0;
}
`;

const SKIN_VERT = /* glsl */ `
in vec3 tint;
out vec3 vW; out vec3 vN; out vec3 vTint;
void main() {
  vTint = tint;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz; vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const SKIN_FRAG = /* glsl */ `
${SKIN_RELIEF}
in vec3 vW; in vec3 vN; in vec3 vTint; out vec4 frag;
void main() {
  cutAway(vW);
  vec3 v = normalize(cameraPosition - vW);
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec2 q = vec2(dot(vW, uAxisX), dot(vW, uAxisZ));
  float px = length(fwidth(vW));
  float furrow; float pore;
  float h = skinHeight(q, px, furrow, pore);
#ifdef CHEAP
  // On a phone the slope is read off the neighbouring pixels instead of working the pores out three times.
  vec3 dpx = dFdx(vW); vec3 dpy = dFdy(vW);
  vec3 r1 = cross(dpy, n); vec3 r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  vec3 bent = normalize(abs(det) * n - sign(det) * (dFdx(h) * r1 + dFdy(h) * r2));
#else
  float f2; float p2;
  float e = max(px * 0.7, 0.0018);
  float hx = skinHeight(q + vec2(e, 0.0), px, f2, p2);
  float hz = skinHeight(q + vec2(0.0, e), px, f2, p2);
  vec3 bent = normalize(n - (uAxisX * (hx - h) + uAxisZ * (hz - h)) / e);
#endif

  // Blotches, warmer and paler patches, the odd freckle: skin is never one colour.
  float soft = 1.0 - smoothstep(0.5, 2.5, px);
  float m1 = vnoise(q * 0.45 + 2.0); float m2 = vnoise(q * 1.7); float m3 = vnoise(q * 6.5 + 11.0) * (1.0 - smoothstep(0.02, 0.09, px));
  vec3 albedo = vTint;
  albedo *= mix(vec3(1.0), mix(vec3(1.03, 0.94, 0.92), vec3(0.92, 0.99, 0.96), smoothstep(0.2, 0.8, m1)), soft);
  albedo *= 1.0 + ((m2 - 0.5) * 0.16 + (m3 - 0.25) * 0.09) * soft;
  float freckle = smoothstep(0.82, 0.93, vnoise(q * 0.9 + 31.0)) * smoothstep(0.55, 0.8, m2);
  albedo = mix(albedo, albedo * vec3(0.66, 0.5, 0.42), freckle * 0.7 * soft);
  // Hair follicles and the patchiness that shows from arm's length.
  float seen = 1.0 - smoothstep(0.35, 1.1, px);
  if (seen > 0.0) {
    vec2 at = q * 0.62 + vec2(vnoise(q * 0.9), vnoise(q * 0.9 + 4.0)) * 0.6;
    float d = cells2(at).x;
    float dot0 = 1.0 - smoothstep(0.05, 0.13 + px * 0.5, d);
    albedo *= 1.0 - seen * (dot0 * 0.13 - 0.05 * (1.0 - smoothstep(0.1, 0.34, d)) * (1.0 - dot0));
  }
  float broad = vnoise(q * 0.13 + 7.0) * 0.65 + vnoise(q * 0.41) * 0.35;
  albedo *= mix(vec3(0.9, 0.9, 0.86), vec3(1.07, 1.02, 1.01), broad);
  albedo *= mix(vec3(1.0), vec3(0.86, 0.75, 0.73), furrow * 0.5);
  albedo *= mix(vec3(1.0), vec3(0.74, 0.58, 0.54), pore);
  // Flakes of the dead top layer, seen only very close.
  albedo = mix(vec3(dot(albedo, vec3(0.3, 0.55, 0.15))), albedo, 0.8);
  float grain = 1.0 - smoothstep(0.0012, 0.005, px);
  if (grain > 0.0) { vec2 c = cells2(q * 36.0); albedo *= 1.0 + grain * (0.12 * (hash12(floor(q * 36.0)) - 0.5) - 0.1 * (1.0 - smoothstep(0.0, 0.08, c.y - c.x))); }

  float shade = shadowAt(vW, n);
  float nl = dot(bent, uSun);
  float wrap = clamp((nl + 0.32) / 1.32, 0.0, 1.0);
  // Light goes under the surface and comes out red where it turns away.
  vec3 sun = SUN_COL * (vec3(wrap * wrap * 1.12) + vec3(0.12, 0.028, 0.01) * (1.0 - abs(nl)) ) * mix(vec3(0.3, 0.2, 0.2), vec3(1.0), shade);
  vec3 c = albedo * (sun * 0.93 + ambient(bent) * (1.0 - furrow * 0.3));
  vec3 half0 = normalize(uSun + v);
  float nh = max(dot(bent, half0), 0.0);
  float oil = 0.6 + 0.8 * vnoise(q * 1.3 + 5.0);
  c += SUN_COL * (pow(nh, 46.0) * 0.11 * oil + pow(nh, 9.0) * 0.022) * (1.0 - furrow * 0.7) * shade * clamp(nl * 3.0, 0.0, 1.0);
  vec3 sheen = reflect(-v, bent);
  c += SKY_COL * pow(1.0 - max(dot(bent, v), 0.0), 4.0) * 0.12 * clamp(sheen.y + 0.5, 0.0, 1.0);
  c += BACK_COL * backRim(n, v) * 0.16 * (albedo + 0.15);
  frag = vec4(c, 1.0);
}`;

export function skinMaterial(f: BiteFrame, low: boolean): THREE.ShaderMaterial {
  const axes = { uAxisX: { value: f.x }, uAxisZ: { value: f.z } };
  return filmShader(SKIN_VERT, SKIN_FRAG, axes, { side: THREE.DoubleSide, defines: low ? { CHEAP: 1 } : {} });
}

// ---------- Cutting the patch out and refining it ----------

interface Soup {
  p: number[];
  n: number[];
  c: number[];
  tri: number[];
}

export interface Patch {
  geometry: THREE.BufferGeometry;
  /** The same patch before it was divided, for when the arm is small in the picture. */
  plain: THREE.BufferGeometry;
  /** Triangles of the person's skin that the patch replaces are gone from this one (still in the model's metres). */
  rest: THREE.BufferGeometry;
  /** The skin below a point given in the bite frame: how far out along the normal it is, in millimetres. */
  heightAt(x: number, z: number): number;
  /** The skin's own colour where the needle goes in. */
  colour: THREE.Color;
  /** Where the hairs may grow: the triangles before they were divided. */
  coarse: Soup;
}

/** Distance along a ray to a triangle, or null. */
function hit(o: THREE.Vector3, d: THREE.Vector3, p: ArrayLike<number>, a: number, b: number, c: number, at: THREE.Vector3): number | null {
  const ray = new THREE.Ray(o, d);
  const va = new THREE.Vector3(p[a * 3], p[a * 3 + 1], p[a * 3 + 2]);
  const vb = new THREE.Vector3(p[b * 3], p[b * 3 + 1], p[b * 3 + 2]);
  const vc = new THREE.Vector3(p[c * 3], p[c * 3 + 1], p[c * 3 + 2]);
  return ray.intersectTriangle(va, vb, vc, false, at) ? at.distanceTo(o) : null;
}

/** The surface under `origin`, looking along -`n`: the hit nearest to the origin. */
function cast(origin: THREE.Vector3, n: THREE.Vector3, p: ArrayLike<number>, tri: ArrayLike<number>, list: number[]): THREE.Vector3 | null {
  const down = n.clone().negate();
  const at = new THREE.Vector3();
  let best: THREE.Vector3 | null = null;
  let near = Infinity;
  for (const t of list) {
    const d = hit(origin, down, p, tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2], at);
    if (d !== null && d < near) {
      near = d;
      best = at.clone();
    }
  }
  return best;
}

/** `rest` is awaited between rounds, so a slow phone keeps answering while the skin is divided. */
async function divide(soup: Soup, fine: number, grow: number, rest: () => Promise<void>): Promise<void> {
  const { p, n, c } = soup;
  const count = new Map<number, number>();
  const key = (a: number, b: number) => (a < b ? a * 1000000 + b : b * 1000000 + a);
  for (let i = 0; i < soup.tri.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const e = key(soup.tri[i + k], soup.tri[i + ((k + 1) % 3)]);
      count.set(e, (count.get(e) ?? 0) + 1);
    }
  }
  // Edges on the border of the patch are never divided: the model outside still has them whole.
  const border = new Set<number>();
  for (const [e, times] of count) if (times === 1) border.add(e);

  for (let round = 0; round < 14; round++) {
    const made = new Map<number, number>();
    const mid = (a: number, b: number): number => {
      const e = key(a, b);
      const have = made.get(e);
      if (have !== undefined) return have;
      if (border.has(e)) return -1;
      const dx = p[a * 3] - p[b * 3];
      const dy = p[a * 3 + 1] - p[b * 3 + 1];
      const dz = p[a * 3 + 2] - p[b * 3 + 2];
      const length = Math.hypot(dx, dy, dz);
      const m = [(p[a * 3] + p[b * 3]) / 2, (p[a * 3 + 1] + p[b * 3 + 1]) / 2, (p[a * 3 + 2] + p[b * 3 + 2]) / 2];
      // Measure from the nearest end of the edge or its middle, so long edges passing the needle are divided too.
      const r = Math.min(Math.hypot(m[0], m[1], m[2]), Math.hypot(p[a * 3], p[a * 3 + 1], p[a * 3 + 2]) + length * 0.25, Math.hypot(p[b * 3], p[b * 3 + 1], p[b * 3 + 2]) + length * 0.25);
      if (length <= Math.max(fine, r * grow)) return -1;
      // Phong tessellation: the new point bulges out as the smooth surface would.
      const bulge = [0, 0, 0];
      for (const end of [a, b]) {
        const off = (m[0] - p[end * 3]) * n[end * 3] + (m[1] - p[end * 3 + 1]) * n[end * 3 + 1] + (m[2] - p[end * 3 + 2]) * n[end * 3 + 2];
        for (let k = 0; k < 3; k++) bulge[k] -= off * n[end * 3 + k] * 0.5;
      }
      const id = p.length / 3;
      p.push(m[0] + bulge[0] * 0.7, m[1] + bulge[1] * 0.7, m[2] + bulge[2] * 0.7);
      const nx = n[a * 3] + n[b * 3];
      const ny = n[a * 3 + 1] + n[b * 3 + 1];
      const nz = n[a * 3 + 2] + n[b * 3 + 2];
      const l = Math.hypot(nx, ny, nz) || 1;
      n.push(nx / l, ny / l, nz / l);
      c.push((c[a * 3] + c[b * 3]) / 2, (c[a * 3 + 1] + c[b * 3 + 1]) / 2, (c[a * 3 + 2] + c[b * 3 + 2]) / 2);
      made.set(e, id);
      return id;
    };
    const next: number[] = [];
    for (let i = 0; i < soup.tri.length; i += 3) {
      const v = [soup.tri[i], soup.tri[i + 1], soup.tri[i + 2]];
      const m = [mid(v[0], v[1]), mid(v[1], v[2]), mid(v[2], v[0])];
      const splits = m.filter((x) => x >= 0).length;
      if (splits === 0) next.push(...v);
      else if (splits === 3) next.push(v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]);
      else {
        // Turn the triangle so that the first split edge is (0,1) and, with two, the second is (1,2).
        let r = 0;
        while (!(m[r] >= 0 && (splits === 1 || m[(r + 1) % 3] >= 0))) r++;
        const [a, b, d] = [v[r], v[(r + 1) % 3], v[(r + 2) % 3]];
        const ab = m[r];
        const bd = m[(r + 1) % 3];
        if (splits === 1) next.push(a, ab, d, ab, b, d);
        else next.push(a, ab, d, ab, bd, d, ab, b, bd);
      }
    }
    soup.tri = next;
    if (!made.size) break;
    await rest();
  }
}

/**
 * `skin` is the model's mesh in metres. `bite` and `normal` come from the model's build. Returns the patch in the film's
 * millimetres with the origin on the skin where the needle will go in, and `origin`, that point in model metres.
 */
export async function cutPatch(skin: THREE.BufferGeometry, bite: THREE.Vector3, f: BiteFrame, low: boolean, pause: () => Promise<void>): Promise<{ patch: Patch; origin: THREE.Vector3 }> {
  const position = skin.getAttribute("position").array as Float32Array;
  const normal = skin.getAttribute("normal").array as Float32Array;
  const colour = skin.getAttribute("color") as THREE.BufferAttribute;
  const index = skin.getIndex();
  if (!index) throw new Error("The skin mesh has no index");
  const inside: number[] = [];
  const outside: number[] = [];
  const near: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let k = 0; k < 3; k++) {
      const v = index.getX(i + k);
      x += position[v * 3] / 3;
      y += position[v * 3 + 1] / 3;
      z += position[v * 3 + 2] / 3;
    }
    const d = Math.hypot(x - bite.x, y - bite.y, z - bite.z);
    if (d < 0.034) {
      near.push(i / 3);
      inside.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
    } else outside.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  }
  const list = near.map((_, i) => i);
  const origin = cast(bite.clone().addScaledVector(f.n, 0.01), f.n, position, inside, list);
  if (!origin) throw new Error("The bite point is not on the skin");

  const rest = new THREE.BufferGeometry();
  rest.setAttribute("position", skin.getAttribute("position"));
  rest.setAttribute("normal", skin.getAttribute("normal"));
  rest.setAttribute("tint", colour);
  rest.setIndex(outside);

  const coarse: Soup = { p: [], n: [], c: [], tri: [] };
  const map = new Map<number, number>();
  for (const v of inside) {
    let id = map.get(v);
    if (id === undefined) {
      id = map.size;
      map.set(v, id);
      coarse.p.push((position[v * 3] - origin.x) * 1000, (position[v * 3 + 1] - origin.y) * 1000, (position[v * 3 + 2] - origin.z) * 1000);
      coarse.n.push(normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2]);
      coarse.c.push(colour.getX(v), colour.getY(v), colour.getZ(v));
    }
    coarse.tri.push(id);
  }
  const soup: Soup = { p: coarse.p.slice(), n: coarse.n.slice(), c: coarse.c.slice(), tri: coarse.tri.slice() };
  await divide(soup, low ? 0.08 : 0.035, low ? 0.128 : 0.072, pause);

  // Dividing bulged the surface a little: move the origin onto it.
  const all = Array.from({ length: soup.tri.length / 3 }, (_, i) => i);
  const centreTris = all.filter((t) => Math.hypot(soup.p[soup.tri[t * 3] * 3], soup.p[soup.tri[t * 3] * 3 + 1], soup.p[soup.tri[t * 3] * 3 + 2]) < 6);
  const top = cast(new THREE.Vector3().addScaledVector(f.n, 8), f.n, soup.p, soup.tri, centreTris);
  if (!top) throw new Error("The refined skin lost the bite point");
  for (const s of [soup, coarse]) {
    for (let i = 0; i < s.p.length; i += 3) {
      s.p[i] -= top.x;
      s.p[i + 1] -= top.y;
      s.p[i + 2] -= top.z;
    }
  }
  origin.addScaledVector(top, 0.001);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(soup.p, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(soup.n, 3));
  geometry.setAttribute("tint", new THREE.Float32BufferAttribute(soup.c, 3));
  geometry.setIndex(soup.tri);

  const heightAt = (x: number, z: number): number => {
    const o = new THREE.Vector3().addScaledVector(f.x, x).addScaledVector(f.z, z).addScaledVector(f.n, 12);
    const tris = all.filter((t) => {
      const i = soup.tri[t * 3] * 3;
      return Math.hypot(soup.p[i] - o.x, soup.p[i + 2] - o.z) < 7;
    });
    const p = cast(o, f.n, soup.p, soup.tri, tris);
    return p ? p.dot(f.n) : 0;
  };
  const plain = new THREE.BufferGeometry();
  plain.setAttribute("position", new THREE.Float32BufferAttribute(coarse.p, 3));
  plain.setAttribute("normal", new THREE.Float32BufferAttribute(coarse.n, 3));
  plain.setAttribute("tint", new THREE.Float32BufferAttribute(coarse.c, 3));
  plain.setIndex(coarse.tri);
  let nearest = 0;
  for (let i = 3; i < soup.p.length; i += 3) if (Math.hypot(soup.p[i], soup.p[i + 1], soup.p[i + 2]) < Math.hypot(soup.p[nearest], soup.p[nearest + 1], soup.p[nearest + 2])) nearest = i;
  const skinColour = new THREE.Color().setRGB(soup.c[nearest], soup.c[nearest + 1], soup.c[nearest + 2]);
  return { patch: { geometry, plain, rest, heightAt, colour: skinColour, coarse }, origin };
}

// ---------- Arm hair ----------

/** The long dark hairs of a man's forearm and the pale down between them, none closer to the needle than 2 mm. */
export function makeHairs(coarse: Soup, f: BiteFrame, low: boolean): THREE.Mesh {
  const rnd = seeded(23);
  const { p, n, tri } = coarse;
  const areas: number[] = [];
  let total = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const get = (v: THREE.Vector3, src: number[], i: number) => v.set(src[i * 3], src[i * 3 + 1], src[i * 3 + 2]);
  for (let i = 0; i < tri.length; i += 3) {
    get(a, p, tri[i]);
    get(b, p, tri[i + 1]);
    get(c, p, tri[i + 2]);
    const near = (a.length() + b.length() + c.length()) / 3;
    // Most of them where the lens comes close.
    total += b.sub(a).cross(c.sub(a)).length() * 0.5 / (1 + (near / 11) ** 2);
    areas.push(total);
  }
  const position: number[] = [];
  const tangent: number[] = [];
  const shade: number[] = [];
  const index: number[] = [];
  const count = low ? 270 : 720;
  const steps = 7;
  const sides = 3;
  for (let made = 0; made < count; ) {
    const pick = rnd() * total;
    let lo = 0;
    let hi = areas.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (areas[mid] < pick) lo = mid + 1;
      else hi = mid;
    }
    let u = rnd();
    let v = rnd();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    const at = new THREE.Vector3();
    const normal = new THREE.Vector3();
    [1 - u - v, u, v].forEach((w, k) => {
      at.addScaledVector(get(a, p, tri[lo * 3 + k]), w);
      normal.addScaledVector(get(a, n, tri[lo * 3 + k]), w);
    });
    normal.normalize();
    const down = made % 3 !== 0;
    const length = down ? 0.35 + rnd() * 1.1 : 2.4 + rnd() * rnd() * 5.5;
    const radius = down ? 0.006 + rnd() * 0.004 : 0.022 + rnd() * 0.016;
    const clear = Math.hypot(at.dot(f.x), at.dot(f.z));
    const towardsLens = -at.dot(f.z);
    const inTheWay = towardsLens > -1 && towardsLens < 16 && Math.abs(at.dot(f.x) + 0.6) < 5.5;
    if (clear < 2.0 || (!down && (clear < 4.2 || inTheWay))) continue;
    made++;
    // They lie towards the elbow and curl.
    const along = f.x.clone().negate().addScaledVector(f.z, (rnd() - 0.5) * 1.3).addScaledVector(normal, -f.x.clone().negate().dot(normal)).normalize();
    const lift = 0.35 + rnd() * 0.6;
    const curl = new THREE.Vector3().crossVectors(normal, along).multiplyScalar((rnd() - 0.5) * 0.9);
    const point = (s: number, out: THREE.Vector3) => out.copy(at)
      .addScaledVector(along, s * length * Math.cos(lift))
      .addScaledVector(normal, (s * Math.sin(lift) - s * s * 0.32) * length)
      .addScaledVector(curl, s * s * length * 0.35);
    const base = position.length / 3;
    const tone = down ? 1 : rnd() * 0.45;
    for (let i = 0; i <= steps; i++) {
      const s = i / steps;
      point(s, a);
      point(Math.min(1, s + 0.06), b);
      point(Math.max(0, s - 0.06), c);
      const t = b.sub(c).normalize();
      const x = new THREE.Vector3().crossVectors(t, normal).normalize();
      const y = new THREE.Vector3().crossVectors(t, x);
      const r = radius * (1 - s * 0.85) * (i === 0 ? 1.6 : 1);
      for (let k = 0; k < sides; k++) {
        const ang = (k / sides) * Math.PI * 2;
        position.push(a.x + (x.x * Math.cos(ang) + y.x * Math.sin(ang)) * r, a.y + (x.y * Math.cos(ang) + y.y * Math.sin(ang)) * r, a.z + (x.z * Math.cos(ang) + y.z * Math.sin(ang)) * r);
        tangent.push(t.x, t.y, t.z);
        shade.push(tone, s);
      }
    }
    for (let i = 0; i < steps; i++) {
      for (let k = 0; k < sides; k++) {
        const o = base + i * sides + k;
        const m = base + i * sides + ((k + 1) % sides);
        index.push(o, m, o + sides, m, m + sides, o + sides);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("tangentAlong", new THREE.Float32BufferAttribute(tangent, 3));
  geometry.setAttribute("shade", new THREE.Float32BufferAttribute(shade, 2));
  geometry.setIndex(index);
  const material = filmShader(
    `in vec3 tangentAlong; in vec2 shade; out vec3 vW; out vec3 vT; out vec2 vShade;
    void main(){ vShade = shade; vT = tangentAlong; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    `in vec3 vW; in vec3 vT; in vec2 vShade; out vec4 frag;
    void main(){
      cutAway(vW);
      vec3 v = normalize(cameraPosition - vW); vec3 t = normalize(vT);
      vec3 albedo = mix(vec3(0.075, 0.045, 0.028), vec3(0.46, 0.33, 0.22), vShade.x);
      albedo *= 0.75 + 0.55 * vShade.y;
      float tl = dot(t, uSun); float diffuse = sqrt(max(0.0, 1.0 - tl * tl));
      float th = dot(t, normalize(uSun + v));
      float shade = 0.3 + 0.7 * shadowAt(vW, uSun);
      float through = pow(max(dot(-v, uSun), 0.0), 4.0);
      vec3 c = albedo * (SUN_COL * (diffuse * 0.6 + through * 0.9) * shade + SKY_COL * 0.75) + SUN_COL * pow(max(0.0, 1.0 - th * th), 45.0) * 0.16 * shade;
      c += BACK_COL * pow(1.0 - abs(dot(t, v)), 1.0) * 0.05;
      frag = vec4(c, 1.0);
    }`,
  );
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------- The rest of the person ----------

const CLOTH_FRAG = /* glsl */ `
uniform vec3 uColour; uniform float uKind;
in vec3 vW; in vec3 vN; in vec3 vTint; out vec4 frag;
void main() {
  vec3 v = normalize(cameraPosition - vW);
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  float px = length(fwidth(vW));
  vec3 albedo = vTint * uColour;
  float shine = 0.0; float gloss = 20.0;
  if (uKind < 0.5) {
    // Cloth: a knit you only feel, and soft creases.
    float knit = (vnoise3(vW * 0.55) - 0.5) * (1.0 - smoothstep(0.8, 3.0, px));
    float heather = vnoise3(vW * 0.09) - 0.5;
    albedo *= 1.0 + knit * 0.45 + heather * 0.16;
    vec3 bump = vec3(vnoise3(vW * 0.022), vnoise3(vW * 0.022 + 9.0), vnoise3(vW * 0.022 + 17.0)) - 0.5;
    n = normalize(n + bump * 0.3);
  } else if (uKind < 1.5) {
    // Hair: strands running down over the skull.
    float strand = vnoise3(vW * vec3(0.9, 0.16, 0.9)) - 0.5;
    albedo *= 1.0 + strand * 1.1 * (1.0 - smoothstep(1.0, 4.0, px));
    n = normalize(n + vec3(strand, 0.0, strand) * 0.5);
    shine = 0.09; gloss = 24.0;
  } else { shine = 0.35; gloss = 90.0; }
  float nl = dot(n, uSun);
  float shade = shadowAt(vW, n);
  float wrap = clamp((nl + 0.2) / 1.2, 0.0, 1.0);
  vec3 c = albedo * (SUN_COL * wrap * (0.15 + 0.85 * shade) + ambient(n));
  c += SUN_COL * pow(max(dot(n, normalize(uSun + v)), 0.0), gloss) * shine * shade;
  c += BACK_COL * backRim(n, v) * (albedo + 0.04) * 0.9;
  frag = vec4(c, 1.0);
}`;

/** `kind`: 0 cloth, 1 hair, 2 eyes. */
export function dressMaterial(colour: THREE.Color, kind: 0 | 1 | 2): THREE.ShaderMaterial {
  return filmShader(SKIN_VERT, CLOTH_FRAG, { uColour: { value: colour }, uKind: { value: kind } }, { side: THREE.DoubleSide });
}
