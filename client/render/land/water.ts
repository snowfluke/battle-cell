import * as THREE from "three";
import { DRY, FINEST, GRID, KINDS, type Land, type RiverData } from "../../../shared/land.ts";
import { redCell } from "../red-cell.ts";
import { PARTS, RED_FRAG, STEAM_FRAG, STEAM_VERT, WATER_FRAG, WATER_VERT, env, lin, shader } from "../shaders.ts";

const POINT = 5;
/** Units a second in the middle of a river, as in assets-src/land/relief.ts. */
const CURRENT = 13;
/** Points along a river that the graphics card knows it by. */
const COLS = 1024;
/** Units of a river whose red cells are drawn or not as a whole. */
const SPAN = 128;
/** Units from the lens within which red cells are drawn round, and within which they are drawn at all. */
const ROUND = 85;
const SEEN = 230;
/** Red cells that swim in a river. Half of blood is cells; as many as that and one would not see the river. */
const RED_VERT = /* glsl */ `
precision highp float;
uniform highp sampler2D uCurve; uniform float uTime; uniform vec3 uCam; uniform vec3 uMe; uniform float uLength; uniform float uFrom;
in vec4 swim; in vec4 spin; // place in its stretch, across the river, depth, speed | seeds
out vec3 vWorld; out vec3 vN; out float vR; out float vShade;
vec4 at(float s, int row) { float x = s * float(COLS - 1); int i = int(floor(min(x, float(COLS - 2)))); return mix(texelFetch(uCurve, ivec2(i, row), 0), texelFetch(uCurve, ivec2(i + 1, row), 0), x - float(i)); }
void main() {
  // Every stretch holds the same cells at the same places, so one that leaves the end of a stretch comes in at the start of the next.
  float along = uFrom + mod(swim.x * SPAN + uTime * swim.w, SPAN);
  float s = clamp(along / uLength, 0.0, 1.0);
  vec4 c = at(s, 0), c1 = at(max(0.0, s - 0.002), 0), c2 = at(min(1.0, s + 0.002), 0);
  vec3 T = normalize(c2.xyz - c1.xyz + 1e-4); vec3 U = normalize(vec3(-T.z, 0.0, T.x));
  float t = uTime * 1.1 + spin.x * 20.0;
  vec3 centre = c.xyz + U * swim.y * (c.w - 3.2) + vec3(0.0, swim.z + 0.28 * sin(t), 0.0);
  // They make way for the player.
  vec2 off = centre.xz - uMe.xz; float od = length(off); centre.xz += off / max(od, 0.01) * max(0.0, 4.2 - od);
  float a = spin.y * 6.28 + uTime * 0.25 * (spin.z - 0.5), tip = (spin.x - 0.5) * 0.9 + 0.25 * sin(t * 0.7);
  vec3 ax = normalize(vec3(sin(a) * sin(tip), cos(tip), cos(a) * sin(tip)));
  vec3 e1 = normalize(cross(ax, vec3(0.31, 0.2, 0.93))), e2 = cross(ax, e1);
  // Right before the lens one would hide half the picture.
  float size = 3.1 * (0.9 + 0.2 * spin.w) * smoothstep(3.0, 11.0, along) * smoothstep(3.0, 11.0, uLength - along) * smoothstep(7.0, 15.0, distance(centre, uCam));
  vec3 q = position;
  vWorld = centre + (e1 * q.x + ax * q.y + e2 * q.z) * size;
  vN = normalize(e1 * normal.x + ax * normal.y + e2 * normal.z); vR = length(q.xz);
  // Fresh blood is bright, spent blood dark.
  vShade = mix(0.5, 1.0, at(s, 1).x);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;

interface Sheet {
  mesh: THREE.Mesh;
  ball: THREE.Sphere;
}
interface Swarm {
  meshes: [round: THREE.Mesh, plain: THREE.Mesh];
  ball: THREE.Sphere;
}

/** The two rivers of blood with their red cells, and the lakes with their steam. */
export class WaterView {
  readonly group = new THREE.Group();
  private readonly sheets: Sheet[] = [];
  private readonly swarms: Swarm[] = [];
  constructor(land: Land, detail: [number, number], /** Red cells for each unit of a river. */ crowd: number) {
    const shapes = this.cellShapes(detail, Math.round(SPAN * crowd));
    for (const r of land.data.rivers) this.river(r, shapes);
    this.lake(land, "acid", ["#86600f", "#3f2608", "#bea064"], "#c8b890", 28, 1);
    this.lake(land, "urine", ["#a87c1c", "#6a480e", "#d8c088"], "#cdbb8c", 6, 0.12);
  }

  /** The cells of one stretch, round for near by and plain for further off. They are the same cells in the same places. */
  private cellShapes(detail: [number, number], count: number): [THREE.InstancedBufferGeometry, THREE.InstancedBufferGeometry] {
    let seed = 11;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    const swim = new Float32Array(count * 4);
    const spin = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const across = (rnd() * 2 - 1) * 0.94;
      swim.set([(i + rnd()) / count, across, 0.05 - rnd() * 0.6, CURRENT * (1 - 0.6 * across * across)], i * 4);
      spin.set([rnd(), rnd(), rnd(), rnd()], i * 4);
    }
    const [a, b] = [new THREE.InstancedBufferAttribute(swim, 4), new THREE.InstancedBufferAttribute(spin, 4)];
    const make = (around: number, across: number) => {
      const cell = redCell(around, across);
      const g = new THREE.InstancedBufferGeometry();
      g.index = cell.index;
      g.setAttribute("position", cell.attributes.position);
      g.setAttribute("normal", cell.attributes.normal);
      g.setAttribute("swim", a);
      g.setAttribute("spin", b);
      g.instanceCount = count;
      return g;
    };
    return [make(detail[0], detail[1]), make(Math.ceil(detail[0] / 2), Math.ceil(detail[1] / 2))];
  }

  private river(r: RiverData, shapes: [THREE.InstancedBufferGeometry, THREE.InstancedBufferGeometry]): void {
    const n = r.pts.length / POINT;
    const p = (i: number) => r.pts.slice(Math.max(0, Math.min(n - 1, i)) * POINT, Math.max(0, Math.min(n - 1, i)) * POINT + POINT);
    /** Beyond its two ends the bed in the ground runs on in a round, and the water has to fill that too. */
    const beyond = (end: number, next: number) => {
      const [x, y, z, half, fresh] = p(end);
      const [nx, , nz] = p(next);
      const l = Math.hypot(x - nx, z - nz) || 1;
      const out = half + 2;
      return { point: [x + ((x - nx) / l) * out, y, z + ((z - nz) / l) * out, half, fresh], out };
    };
    const far = [0];
    for (let i = 1; i < n; i++) far.push(far[i - 1] + Math.hypot(p(i)[0] - p(i - 1)[0], p(i)[2] - p(i - 1)[2]));
    const length = far[n - 1];
    // Two rows: where the river is and how wide, and how fresh its blood is.
    const curve = new Float32Array(COLS * 8);
    for (let k = 0, i = 1; k < COLS; k++) {
      const s = (k / (COLS - 1)) * length;
      while (i < n - 1 && far[i] < s) i++;
      const [a, b, t] = [p(i - 1), p(i), (s - far[i - 1]) / Math.max(1e-6, far[i] - far[i - 1])];
      for (let c = 0; c < 4; c++) curve[k * 4 + c] = a[c] + (b[c] - a[c]) * t;
      curve[(COLS + k) * 4] = a[4] + (b[4] - a[4]) * t;
    }
    const texture = new THREE.DataTexture(curve, COLS, 2, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;

    const blood = this.surface(["#8c0f10", "#35051c", "#c96e66"], length, false);
    const PART = 24; // points of a stretch of water that is drawn or not as a whole
    for (let from = 0; from < n - 1; from += PART) {
      const to = Math.min(n - 1, from + PART);
      const rows: { i: number; point: number[]; far: number }[] = [];
      if (from === 0) rows.push({ i: 0, point: beyond(0, 1).point, far: -beyond(0, 1).out });
      for (let i = from; i <= to; i++) rows.push({ i, point: p(i), far: far[i] });
      if (to === n - 1) rows.push({ i: n - 1, point: beyond(n - 1, n - 2).point, far: length + beyond(n - 1, n - 2).out });
      const at: number[] = [];
      const along: number[] = [];
      const index: number[] = [];
      const box = new THREE.Box3();
      for (const [row, { i, point, far: s }] of rows.entries()) {
        const [x, y, z, half, fresh] = point;
        const [a, b] = [p(i - 1), p(i + 1)];
        const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
        const [ux, uz] = [(b[0] - a[0]) / l, (b[2] - a[2]) / l];
        for (const e of [-1, -0.5, 0, 0.5, 1]) {
          at.push(x - uz * e * (half + 2.2), y - 0.08, z + ux * e * (half + 2.2));
          along.push(s, e, fresh, half);
        }
        box.expandByPoint(new THREE.Vector3(x, y, z));
        if (row === 0) continue;
        const o = (row - 1) * 5;
        for (let k = 0; k < 4; k++) index.push(o + k, o + k + 1, o + k + 5, o + k + 1, o + k + 6, o + k + 5);
      }
      const ball = box.getBoundingSphere(new THREE.Sphere());
      ball.radius += 18;
      this.sheet(at, along, index, blood, ball);
    }

    for (let from = 0; from < length; from += SPAN) {
      const material = shader(RED_VERT, RED_FRAG, { uCurve: { value: texture }, uLength: { value: length }, uFrom: { value: from }, uVeil: { value: lin("#4a0712") }, uVeiled: { value: 0.45 } }, { ...PARTS, side: THREE.DoubleSide, defines: { COLS, SPAN: `${SPAN}.0` } });
      const box = new THREE.Box3();
      for (let s = from; s <= Math.min(length, from + SPAN); s += SPAN / 8) {
        const k = Math.round((s / length) * (COLS - 1)) * 4;
        box.expandByPoint(new THREE.Vector3(curve[k], curve[k + 1], curve[k + 2]));
      }
      const ball = box.getBoundingSphere(new THREE.Sphere());
      ball.radius += 22;
      const drawn = (g: THREE.BufferGeometry): THREE.Mesh => {
        const mesh = new THREE.Mesh(g, material);
        mesh.frustumCulled = mesh.matrixAutoUpdate = mesh.visible = false;
        this.group.add(mesh);
        return mesh;
      };
      const meshes: Swarm["meshes"] = [drawn(shapes[0]), drawn(shapes[1])];
      this.swarms.push({ meshes, ball });
    }
  }

  /** What the surface of a river of this length, or of a lake that boils this much, 0..1, looks like. */
  private surface(colours: [string, string, string], length: number, lake: boolean, boil = 0): THREE.ShaderMaterial {
    return shader(WATER_VERT, WATER_FRAG, { uDeepA: { value: lin(colours[0]) }, uDeepB: { value: lin(colours[1]) }, uFoam: { value: lin(colours[2]) }, uLake: { value: lake ? 1 : 0 }, uLength: { value: length }, uBoil: { value: boil } }, { transparent: true, depthWrite: false, side: THREE.DoubleSide });
  }

  private sheet(at: number[], along: number[], index: number[], material: THREE.Material, ball?: THREE.Sphere): void {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
    g.setAttribute("along", new THREE.Float32BufferAttribute(along, 4));
    g.setIndex(index);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.frustumCulled = mesh.matrixAutoUpdate = false;
    // Before everything else that is seen through, so that sparks and the wall lie on top of it.
    mesh.renderOrder = -1;
    this.sheets.push({ mesh, ball: ball ?? (g.boundingSphere as THREE.Sphere) });
    this.group.add(mesh);
  }

  private lake(land: Land, kind: "acid" | "urine", colours: [string, string, string], steam: string, puffs: number, boil: number): void {
    const own = KINDS.indexOf(kind);
    const points: number[] = [];
    let level = 0;
    for (let o = 0; o < land.water.length; o++) if (land.kinds[o] === own && land.water[o] !== DRY) {
      level = land.water[o] * FINEST;
      points.push(o);
    }
    if (points.length === 0) return;
    // One square more all round than is wet: where the shore runs is decided pixel by pixel.
    const squares = new Set<number>();
    for (const o of points) for (let j = -2; j <= 1; j++) for (let i = -2; i <= 1; i++) squares.add(o + j * GRID.nx + i);
    const at: number[] = [];
    const along: number[] = [];
    const index: number[] = [];
    for (const o of squares) {
      const [i, j] = [o % GRID.nx, Math.floor(o / GRID.nx)];
      const n = at.length / 3;
      for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        at.push(GRID.x0 + (i + a) * GRID.step, level - 0.08, GRID.z0 + (j + b) * GRID.step);
        along.push(0, 0, 1, 0);
      }
      index.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    }
    this.sheet(at, along, index, this.surface(colours, 1, true, boil));

    let seed = 29;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    const puff = new Float32Array(puffs * 4);
    for (let k = 0; k < puffs; k++) {
      const o = points[Math.floor(rnd() * points.length)];
      puff.set([GRID.x0 + (o % GRID.nx) * GRID.step, level, GRID.z0 + Math.floor(o / GRID.nx) * GRID.step, rnd()], k * 4);
    }
    const quad = new THREE.PlaneGeometry(2, 2);
    const g = new THREE.InstancedBufferGeometry();
    g.index = quad.index;
    g.setAttribute("position", quad.attributes.position);
    g.setAttribute("puff", new THREE.InstancedBufferAttribute(puff, 4));
    g.instanceCount = puffs;
    const mesh = new THREE.Mesh(g, shader(STEAM_VERT, STEAM_FRAG, { uColor: { value: lin(steam) } }, { transparent: true, depthWrite: false }));
    mesh.frustumCulled = mesh.matrixAutoUpdate = false;
    const box = new THREE.Box3();
    for (let k = 0; k < puffs; k++) box.expandByPoint(new THREE.Vector3(puff[k * 4], level, puff[k * 4 + 2]));
    const ball = box.getBoundingSphere(new THREE.Sphere());
    ball.radius += 20;
    this.sheets.push({ mesh, ball });
    this.group.add(mesh);
  }

  update(view: THREE.Frustum): void {
    for (const s of this.sheets) s.mesh.visible = view.intersectsSphere(s.ball);
    const cam = env.uCam.value;
    for (const s of this.swarms) {
      const d = s.ball.center.distanceTo(cam) - s.ball.radius;
      const which = d > SEEN || !view.intersectsSphere(s.ball) ? -1 : d < ROUND - s.ball.radius * 0.5 ? 0 : 1;
      s.meshes.forEach((m, i) => (m.visible = i === which));
    }
  }
}
