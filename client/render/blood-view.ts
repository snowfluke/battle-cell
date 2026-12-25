import * as THREE from "three";
import type { TubeData } from "../../shared/world.ts";
import { RED_FRAG, RED_VERT, env, lin, shader } from "./shaders.ts";

const COLS = 64;

/** Half of a red cell's outline: thick at the rim, thin in the middle. */
export function redCell(around: number, across: number): THREE.LatheGeometry {
  const top: THREE.Vector2[] = [];
  for (let i = 0; i <= across; i++) {
    const x = Math.sin((i / across) * (Math.PI / 2));
    top.push(new THREE.Vector2(x, 0.5 * Math.sqrt(Math.max(0, 1 - x * x)) * (0.21 + 2 * x * x - 1.12 * x ** 4)));
  }
  const outline = [...top.map((p) => new THREE.Vector2(p.x, -p.y)), ...top.slice(0, -1).reverse()];
  return new THREE.LatheGeometry(outline, around);
}

function resample(pts: number[], cols: number, out: Float32Array, at: number): number {
  const along = [0];
  for (let i = 4; i < pts.length; i += 4) along.push(along[along.length - 1] + Math.hypot(pts[i] - pts[i - 4], pts[i + 1] - pts[i - 3], pts[i + 2] - pts[i - 2]));
  const length = along[along.length - 1];
  let i = 1;
  for (let k = 0; k < cols; k++) {
    const s = (k / (cols - 1)) * length;
    while (i < along.length - 1 && along[i] < s) i++;
    const t = (s - along[i - 1]) / Math.max(1e-6, along[i] - along[i - 1]);
    for (let c = 0; c < 4; c++) out[at + k * 4 + c] = pts[(i - 1) * 4 + c] + (pts[i * 4 + c] - pts[(i - 1) * 4 + c]) * t;
  }
  return length;
}

/** Red cells streaming through one organ's vessels. Real blood is almost half cells; `share` thins it so you can see. */
export class BloodView {
  readonly mesh: THREE.Mesh;
  private readonly rows: { centre: THREE.Vector3; radius: number; flow: number[]; spin: number[] }[] = [];
  private readonly flow: THREE.InstancedBufferAttribute;
  private readonly spin: THREE.InstancedBufferAttribute;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly at = new THREE.Vector3(1e9, 0, 0);
  private readonly veiled = { value: 0 };

  constructor(tubes: TubeData[], share: number, private readonly most: number, detail: [number, number], wall: string) {
    const data = new Float32Array((COLS + 1) * tubes.length * 4);
    let seed = 5;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    tubes.forEach((t, row) => {
      const start = row * (COLS + 1) * 4;
      const length = resample(t.pts, COLS, data, start);
      data[start + COLS * 4] = t.speed / length;
      const r = t.pts[3];
      const volume = r > 6 ? length * Math.PI * (r - 1) ** 2 : 0;
      const n = Math.max(1, Math.round(r > 6 ? (volume * share) / 50 : length / 13));
      const flow: number[] = [];
      const spin: number[] = [];
      for (let i = 0; i < n; i++) {
        const a = rnd() * 6.283;
        const q = Math.sqrt(rnd());
        flow.push(row, (i + rnd() * 0.7) / n, Math.cos(a) * q, Math.sin(a) * q);
        spin.push(rnd(), rnd(), rnd(), 0.92 + rnd() * 0.16);
      }
      const box = new THREE.Box3();
      for (let i = 0; i < t.pts.length; i += 4) box.expandByPoint(new THREE.Vector3(t.pts[i], t.pts[i + 1], t.pts[i + 2]));
      const ball = box.getBoundingSphere(new THREE.Sphere());
      this.rows.push({ centre: ball.center, radius: ball.radius + r, flow, spin });
    });
    const curves = new THREE.DataTexture(data, COLS + 1, tubes.length, THREE.RGBAFormat, THREE.FloatType);
    curves.needsUpdate = true;
    const cell = redCell(...detail);
    this.geometry.index = cell.index;
    this.geometry.setAttribute("position", cell.attributes.position);
    this.geometry.setAttribute("normal", cell.attributes.normal);
    this.flow = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4);
    this.spin = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4);
    this.flow.setUsage(THREE.DynamicDrawUsage);
    this.spin.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute("flow", this.flow);
    this.geometry.setAttribute("spin", this.spin);
    const material = shader(RED_VERT, RED_FRAG, { uCurves: { value: curves }, uVeil: { value: lin(wall) }, uVeiled: this.veiled }, { side: THREE.DoubleSide, defines: { COLS } });
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
  }

  /** Keeps only the vessels near the camera in the draw, nearest first. `outside`: seen through the vessel wall. */
  update(range: number, outside: boolean): void {
    this.veiled.value = outside ? 0.62 : 0;
    const cam = env.uCam.value;
    if (this.at.distanceToSquared(cam) < 64) return;
    this.at.copy(cam);
    const near = this.rows.map((r) => ({ r, d: r.centre.distanceTo(cam) - r.radius })).filter((x) => x.d < range).sort((a, b) => a.d - b.d);
    let n = 0;
    for (const { r } of near) {
      const room = Math.min(r.flow.length / 4, this.most - n);
      if (room <= 0) break;
      this.flow.array.set(room * 4 === r.flow.length ? r.flow : r.flow.slice(0, room * 4), n * 4);
      this.spin.array.set(room * 4 === r.spin.length ? r.spin : r.spin.slice(0, room * 4), n * 4);
      n += room;
    }
    this.geometry.instanceCount = n;
    this.flow.needsUpdate = this.spin.needsUpdate = true;
  }
}

const WINDOW = 420;
const LOOP_COLS = 512;
/** The torrent in the large vessels: a stretch of blood that moves with the player. */
export class TorrentView {
  readonly mesh: THREE.Mesh;
  private readonly u = { uAt: { value: 0 }, uLoop: { value: 1 }, uTravel: { value: 0 } };
  constructor(trunk: TubeData, count: number, detail: [number, number]) {
    const data = new Float32Array(LOOP_COLS * 4);
    this.u.uLoop.value = resample(trunk.pts, LOOP_COLS, data, 0);
    const curves = new THREE.DataTexture(data, LOOP_COLS, 1, THREE.RGBAFormat, THREE.FloatType);
    curves.needsUpdate = true;
    let seed = 11;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    const flow = new Float32Array(count * 4);
    const spin = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const a = rnd() * 6.283;
      const q = Math.sqrt(rnd());
      flow.set([0, rnd(), Math.cos(a) * q, Math.sin(a) * q], i * 4);
      spin.set([rnd(), rnd(), rnd(), 0.92 + rnd() * 0.16], i * 4);
    }
    const cell = redCell(...detail);
    const g = new THREE.InstancedBufferGeometry();
    g.index = cell.index;
    g.setAttribute("position", cell.attributes.position);
    g.setAttribute("normal", cell.attributes.normal);
    g.setAttribute("flow", new THREE.InstancedBufferAttribute(flow, 4));
    g.setAttribute("spin", new THREE.InstancedBufferAttribute(spin, 4));
    g.instanceCount = count;
    this.mesh = new THREE.Mesh(g, shader(RED_VERT, RED_FRAG, { uCurves: { value: curves }, uVeil: { value: lin("#000") }, uVeiled: { value: 0 }, ...this.u }, { side: THREE.DoubleSide, defines: { COLS: LOOP_COLS, TRUNK: 1, WINDOW: `${WINDOW}.0` } }));
    this.mesh.frustumCulled = false;
  }
  /** `along` is the player's place on the loop, `travel` how far the middle of the stream has come. */
  update(along: number, travel: number): void {
    this.u.uAt.value = along;
    this.u.uTravel.value = travel;
  }
}
