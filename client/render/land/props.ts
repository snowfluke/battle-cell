import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Land, LandData } from "../../../shared/land.ts";
import { clamp } from "../../../shared/math.ts";
import { PARTS, PROP_FRAG, PROP_VERT, env, shader } from "../shaders.ts";
import { TILES, type LandFiles } from "./files.ts";

const ITEM = 5; // x, y, z, turn, size
/** For each tile on things that stand on the land: units across, how deep, how wet, and how much of its light and dark shows. */
const USE: Record<(typeof TILES)[number], readonly [number, number, number, number]> = {
  tissue: [34, 0.8, 0.6, 1], fat: [40, 0.7, 0.9, 1], muscle: [22, 0.8, 0.7, 0.8], bone: [34, 0.6, 0.35, 0.8], marrow: [30, 0.9, 0.7, 1], brain: [22, 0.5, 0.8, 0.45], lung: [26, 0.6, 0.9, 0.55], heart: [24, 0.9, 1, 1], liver: [30, 0.8, 0.9, 1], stomach: [30, 0.9, 1, 1],
  gut: [18, 0.8, 0.9, 0.9], kidney: [26, 0.7, 1, 0.7], spleen: [26, 0.9, 0.8, 1], skin: [44, 0.6, 0.25, 0.7], smooth: [40, 0.2, 1.1, 0.14], tongue: [18, 0.9, 0.9, 1],
};
/** How much farther or less far than the rest each kind is drawn: landmarks from farther off, what is small and grows in carpets only near. */
const REACH: Record<string, number> = { hair: 2.4, nerve: 2.4, bronchus: 2.4, chorda: 2, flora: 0.36, cilia: 0.45, papilla: 0.55, redcell: 0.6, flake: 0.7, reticulum: 0.7 };
/** Which variant stands somewhere, where it is not left to chance. Front teeth cut, the ones at the corners tear, the back ones grind. */
const WHICH: Record<string, (x: number, z: number) => number> = { tooth: (x) => (Math.abs(x) < 15 ? 0 : Math.abs(x) < 26 ? 1 : 2) };
/**
 * Stones form in kidneys and gall bladder. The land also has some lying in muscle and loose tissue, where there is no such thing: they were taken for
 * unfinished rocks. There a lymph node is drawn in their place, which fills the same dome.
 */
function seenAs(land: Land): Record<string, number[]> {
  const { stone = [], ...rest } = land.data.props;
  const out: Record<string, number[]> = { ...rest, stone: [], node: [] };
  for (let i = 0; i < stone.length; i += ITEM) {
    const kind = land.kind(stone[i], stone[i + 2]);
    out[kind === "kidney" || kind === "gall" ? "stone" : "node"].push(...stone.slice(i, i + ITEM));
  }
  return out;
}
/** The span a rib is modelled with: see assets-src/land/models/bone.py. */
const RIB_SPAN = 200;

/** The models of assets-src/land/models, by the names they have there: kind_variant_level. */
type Shapes = ReadonlyMap<string, THREE.BufferGeometry>;
let loading: Promise<Shapes> | null = null;

/** Fetches the models once. Positions come in 16 bits and are unpacked here; the normals are computed here and not sent. */
export function loadPropModels(): Promise<Shapes> {
  loading ??= new GLTFLoader().loadAsync("/models/land.glb").then((gltf) => {
    const shapes = new Map<string, THREE.BufferGeometry>();
    const v = new THREE.Vector3();
    gltf.scene.updateMatrixWorld();
    gltf.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const packed = object.geometry as THREE.BufferGeometry;
      const [raw, tint, part] = ["position", "_tint", "_part"].map((name) => packed.getAttribute(name));
      if (!raw || !tint || !part) throw new Error(`Model ${object.name} lacks an attribute`);
      const at = new Float32Array(raw.count * 3);
      for (let i = 0; i < raw.count; i++) v.fromBufferAttribute(raw, i).applyMatrix4(object.matrixWorld).toArray(at, i * 3);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(at, 3));
      geometry.setAttribute("tint", tint);
      geometry.setAttribute("part", part);
      geometry.setIndex(packed.index);
      geometry.computeVertexNormals();
      shapes.set(object.name, geometry);
    });
    return shapes;
  });
  return loading;
}

function get(shapes: Shapes, name: string): THREE.BufferGeometry {
  const g = shapes.get(name);
  if (!g) throw new Error(`Nothing to draw: no model called ${name}`);
  return g;
}

/**
 * What stands between the lens and the player, or right before the lens, goes as a whole. With a hole in it one saw its inner wall and edges as sharp as
 * knives, see-through it was a smear over half the picture, and players took both for something broken.
 * `near`: how close to the line of sight it may come beside the player. `lens`: how much closer than that before the lens. `back`: how much further
 * off it must be to come back.
 */
const WAY = { near: 2.4, lens: 5, back: 1.4, step: 2.5, seconds: 0.12 } as const;
const [EYE, LINE] = [new THREE.Vector3(), new THREE.Vector3()];

/** Points on the surface of a shape, about a step apart. */
function pointsOn(shape: THREE.BufferGeometry): Float32Array {
  const [at, index] = [shape.getAttribute("position"), shape.index];
  const taken = new Set<string>();
  const out: number[] = [];
  const corner = [0, 1, 2].map(() => new THREE.Vector3());
  const p = new THREE.Vector3();
  const count = index?.count ?? at.count;
  for (let t = 0; t < count; t += 3) {
    corner.forEach((c, k) => c.fromBufferAttribute(at, index?.getX(t + k) ?? t + k));
    const [a, b, c] = corner;
    const n = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / WAY.step));
    for (let i = 0; i <= n; i++)
      for (let j = 0; i + j <= n; j++) {
        p.set(0, 0, 0).addScaledVector(a, i / n).addScaledVector(b, j / n).addScaledVector(c, 1 - (i + j) / n);
        const spot = `${Math.round(p.x / WAY.step)} ${Math.round(p.y / WAY.step)} ${Math.round(p.z / WAY.step)}`;
        if (taken.has(spot)) continue;
        taken.add(spot);
        out.push(p.x, p.y, p.z);
      }
  }
  return new Float32Array(out);
}

/** Something that gives way. */
class Standing {
  /** 0: there. 1: gone. */
  gone = 0;
  private away = false;
  private readonly home: THREE.Matrix4;
  private readonly size: number;
  constructor(matrix: THREE.Matrix4, readonly ball: THREE.Sphere, private readonly points: () => Float32Array) {
    this.home = matrix.clone().invert();
    this.size = matrix.getMaxScaleOnAxis();
  }
  /** `off`: units from the lens to the ball round it. */
  look(off: number, dt: number): void {
    if (off < WAY.near + WAY.lens + WAY.back + env.uCam.value.distanceTo(env.uMe.value)) this.away = this.blocks(this.away ? WAY.back : 0);
    else this.away = false;
    this.gone = clamp(this.gone + (this.away ? dt : -dt) / WAY.seconds, 0, 1);
  }
  private blocks(more: number): boolean {
    const eye = EYE.copy(env.uCam.value).applyMatrix4(this.home);
    const line = LINE.copy(env.uMe.value).applyMatrix4(this.home).sub(eye);
    const long = Math.max(line.lengthSq(), 1e-4);
    const points = this.points();
    for (let i = 0; i < points.length; i += 3) {
      const [x, y, z] = [points[i] - eye.x, points[i + 1] - eye.y, points[i + 2] - eye.z];
      const along = (x * line.x + y * line.y + z * line.z) / long;
      // Beside the player and beyond: that is what they stand at.
      if (along > 0.97) continue;
      const k = Math.max(along, 0);
      const far = (WAY.near + more + WAY.lens * (1 - k) * (1 - k)) / this.size;
      if ((x - line.x * k) ** 2 + (y - line.y * k) ** 2 + (z - line.z * k) ** 2 < far * far) return true;
    }
    return false;
  }
}

/** One shape in one level of detail, drawn as often as it is wanted this frame. */
class Batch {
  readonly mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly seeds: THREE.InstancedBufferAttribute;
  private n = 0;
  constructor(shape: THREE.BufferGeometry, material: THREE.ShaderMaterial, most: number) {
    // Its own geometry, for its own list of seeds. What makes up the shape is shared.
    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(shape.attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(shape.index);
    this.seeds = new THREE.InstancedBufferAttribute(new Float32Array(most * 2), 2);
    geometry.setAttribute("seed", this.seeds);
    this.mesh = new THREE.InstancedMesh(geometry, material, most);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = this.mesh.matrixAutoUpdate = false;
  }
  clear(): void {
    this.n = 0;
  }
  add(matrix: THREE.Matrix4, seed: number, gone: number): void {
    this.mesh.setMatrixAt(this.n, matrix);
    this.seeds.setXY(this.n++, seed, gone);
  }
  show(): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (this.n > 0) this.mesh.instanceMatrix.needsUpdate = this.seeds.needsUpdate = true;
  }
}

interface Item {
  matrix: THREE.Matrix4;
  at: Standing;
  seed: number;
  variant: number;
}
/** One kind of thing with its variants, each near and in the middle distance, and one shape for all of them far off. */
class Kind {
  private readonly items: Item[] = [];
  private readonly near: Batch[] = [];
  private readonly mid: Batch[] = [];
  private readonly far: Batch;
  constructor(name: string, list: number[], shapes: Shapes, material: THREE.ShaderMaterial, private readonly range: number, private readonly lofty: boolean) {
    const n = list.length / ITEM;
    let variants = 0;
    while (shapes.has(`${name}_${variants}_0`)) variants++;
    if (!variants) throw new Error(`Nothing to draw for "${name}"`);
    const own: { ball: THREE.Sphere; points: () => Float32Array }[] = [];
    for (let v = 0; v < variants; v++) {
      const close = get(shapes, `${name}_${v}_0`);
      close.computeBoundingSphere();
      own.push({ ball: close.boundingSphere as THREE.Sphere, points: once(() => pointsOn(close)) });
      this.near.push(new Batch(close, material, n));
      this.mid.push(new Batch(get(shapes, `${name}_${v}_1`), material, n));
    }
    this.far = new Batch(get(shapes, `${name}_0_${shapes.has(`${name}_0_2`) ? 2 : 1}`), material, n);
    const [q, s, p] = [new THREE.Quaternion(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < n; i++) {
      const [x, y, z, turn, size] = list.slice(i * ITEM, i * ITEM + ITEM);
      const matrix = new THREE.Matrix4().compose(p.set(x, y, z), q.setFromAxisAngle(UP, turn), s.setScalar(size));
      const variant = Math.min(variants - 1, WHICH[name]?.(x, z) ?? Math.floor(((i * 0.7548776) % 1) * variants));
      this.items.push({ matrix, at: new Standing(matrix, own[variant].ball.clone().applyMatrix4(matrix), own[variant].points), seed: ((i * 0.6180339) % 1) + 0.01, variant });
    }
  }
  get meshes(): THREE.InstancedMesh[] {
    return [...this.near, ...this.mid, this.far].map((b) => b.mesh);
  }
  /** `near` and `mid`: how far off the finer shapes are used. */
  update(view: THREE.Frustum, near: number, mid: number, high: number, dt: number): void {
    const cam = env.uCam.value;
    // From high up one sees far, as with the cells. What is small would only be grit from there.
    const range = this.range * (this.lofty ? 1 + high * 2 : 1);
    this.far.mesh.material.uniforms.uFar.value = range;
    for (const b of this.near) b.clear();
    for (const b of this.mid) b.clear();
    this.far.clear();
    for (const { matrix, at, seed, variant } of this.items) {
      const d = at.ball.center.distanceTo(cam) - at.ball.radius;
      if (d > range || !view.intersectsSphere(at.ball)) continue;
      at.look(d, dt);
      if (at.gone < 1) (d < near ? this.near[variant] : d < mid ? this.mid[variant] : this.far).add(matrix, seed, at.gone);
    }
    for (const b of this.near) b.show();
    for (const b of this.mid) b.show();
    this.far.show();
  }
}
const UP = new THREE.Vector3(0, 1, 0);
/** Works something out when it is first asked for. */
function once<T>(make: () => T): () => T {
  let made: { it: T } | null = null;
  return () => (made ??= { it: make() }).it;
}

/** A rib. Each has its own span: its points are moved along it, so that it stays as thick as it was made. */
class Rib {
  readonly mesh: THREE.InstancedMesh;
  private readonly at: Standing;
  private readonly seed = new THREE.InstancedBufferAttribute(new Float32Array([0.5, 0]), 2);
  constructor([x, y, z, turn, span]: number[], shape: THREE.BufferGeometry, material: THREE.Material) {
    const g = shape.clone();
    const [at, part] = [g.getAttribute("position"), g.getAttribute("part")];
    for (let k = 0; k < at.count; k++) at.setX(k, at.getX(k) + ((span - RIB_SPAN) * part.getW(k)) / 255);
    g.computeVertexNormals();
    g.applyMatrix4(new THREE.Matrix4().makeRotationY(turn).setPosition(x, y, z));
    g.computeBoundingSphere();
    g.setAttribute("seed", this.seed);
    this.mesh = new THREE.InstancedMesh(g, material, 1);
    this.mesh.setMatrixAt(0, new THREE.Matrix4());
    this.mesh.frustumCulled = this.mesh.matrixAutoUpdate = false;
    this.at = new Standing(new THREE.Matrix4(), g.boundingSphere as THREE.Sphere, once(() => pointsOn(g)));
  }
  update(view: THREE.Frustum, dt: number): void {
    const { at, mesh } = this;
    at.look(at.ball.center.distanceTo(env.uCam.value) - at.ball.radius, dt);
    mesh.visible = at.gone < 1 && view.intersectsSphere(at.ball);
    if (this.seed.getY(0) === at.gone) return;
    this.seed.setY(0, at.gone);
    this.seed.needsUpdate = true;
  }
}

/** Everything that stands on the land besides the cells. */
export class PropsView {
  readonly group = new THREE.Group();
  private readonly kinds: Kind[] = [];
  private readonly ribs: Rib[] = [];
  private seen = 0;
  /** Settles when the models are there and stand in their places. */
  readonly ready: Promise<void>;
  constructor(land: Land, files: LandFiles, private readonly range: number) {
    this.ready = loadPropModels().then((shapes) => this.stand(seenAs(land), files, shapes));
  }
  private stand(props: LandData["props"], files: LandFiles, shapes: Shapes): void {
    const uTileUse = { value: TILES.map((t) => new THREE.Vector4(...USE[t])) };
    // One material for each distance that things are drawn to; they share their program.
    const materials = new Map<string, THREE.ShaderMaterial>();
    const material = (far: number, lofty = false) => {
      const key = `${far} ${lofty}`;
      let m = materials.get(key);
      if (!m) materials.set(key, (m = shader(PROP_VERT, PROP_FRAG, { uTiles: { value: files.tiles }, uTileUse, uFar: { value: far } }, { ...PARTS, side: THREE.DoubleSide, defines: { TILES: TILES.length } })));
      return m;
    };
    for (const [name, list] of Object.entries(props)) {
      if (name === "rib") {
        const shape = get(shapes, `rib_0_${this.range > 260 ? 0 : 1}`);
        for (let i = 0; i < list.length; i += ITEM) this.ribs.push(new Rib(list.slice(i, i + ITEM), shape, material(1e6)));
        this.group.add(...this.ribs.map((r) => r.mesh));
        continue;
      }
      const share = REACH[name] ?? 1;
      const far = this.range * share;
      const kind = new Kind(name, list, shapes, material(far, share >= 1), far, share >= 1);
      this.kinds.push(kind);
      this.group.add(...kind.meshes);
    }
  }
  update(view: THREE.Frustum): void {
    const high = clamp((env.uCam.value.y - 40) / 220, 0, 1);
    const now = env.uTime.value;
    const dt = clamp(now - this.seen, 0, 0.1);
    this.seen = now;
    for (const k of this.kinds) k.update(view, this.range * 0.13, this.range * 0.36, high, dt);
    for (const r of this.ribs) r.update(view, dt);
  }
}
