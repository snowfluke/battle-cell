import * as THREE from "three";
import type { CellData } from "../../shared/world.ts";
import { ball } from "./ball.ts";
import { CELL_FRAG, CELL_VERT, env, lin, shader } from "./shaders.ts";

export interface CellLook {
  cyto: string;
  deep: string;
  nuc: string;
  org: string;
  rim?: number;
  /** Size of the grains inside: higher is finer. */
  grain?: number;
  wobble?: number;
  /** 0 shows grains, 1 shows filaments from the nucleus to the membrane. */
  fibre?: number;
  /** How strongly the grains or filaments stand out, 1 by default. */
  spots?: number;
  /** The dark spot in the nucleus. Off for cells where it would look like the pupil of an eye. */
  nucleolus?: boolean;
  /** Strength of the wet highlight, 1 by default. Tightly packed cells look like beads with much of it. */
  gloss?: number;
}

/** Rings of detail: triangles per edge, and up to which distance. */
const LEVELS = [
  { detail: 10, to: 46 },
  { detail: 5, to: 100 },
  { detail: 2, to: 1e9 },
];

interface Entry {
  id: number;
  matrix: THREE.Matrix4;
  centre: THREE.Vector3;
  radius: number;
  seed: number;
  box: number;
  /** Rooms a germ can enter are worth the finest shape; packing in between is not. */
  fine: boolean;
  nuc: [number, number, number, number];
}

/** All tissue cells of one type. They never move, so each frame only decides which to draw and how finely. */
class CellKindView {
  readonly group = new THREE.Group();
  private readonly levels: { mesh: THREE.InstancedMesh; look: THREE.InstancedBufferAttribute; nuc: THREE.InstancedBufferAttribute; tint: THREE.InstancedBufferAttribute }[];
  constructor(private readonly entries: Entry[], look: CellLook, glow: string, private readonly wobble: number) {
    const material = shader(CELL_VERT, CELL_FRAG, {
      uCyto: { value: lin(look.cyto) }, uDeep: { value: lin(look.deep) }, uNuc: { value: lin(look.nuc) }, uOrg: { value: lin(look.org) },
      uLobes: { value: 1 }, uRim: { value: look.rim ?? 0.5 }, uGrain: { value: look.grain ?? 0.62 }, uGloss: { value: look.gloss ?? 1 }, uNucleolus: { value: look.nucleolus === false ? 0 : 1 }, uFibre: { value: look.fibre ?? 0 }, uSpots: { value: look.spots ?? 1 }, uGlowColor: { value: lin(glow) },
    });
    this.levels = LEVELS.map(({ detail }) => {
      const g = ball(detail);
      const n = entries.length;
      const mesh = new THREE.InstancedMesh(g, material, n);
      const attr = (size: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage);
      const lookA = attr(4);
      const nuc = attr(4);
      const tint = attr(3);
      g.setAttribute("look", lookA);
      g.setAttribute("nuc", nuc);
      g.setAttribute("tint", tint);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      return { mesh, look: lookA, nuc, tint };
    });
  }
  update(view: THREE.Frustum, range: number, burst: Uint8Array, glow: (id: number) => number, skip: number): void {
    const cam = env.uCam.value;
    const n = this.levels.map(() => 0);
    for (const e of this.entries) {
      if (burst[e.id] || e.id === skip) continue;
      const d = e.centre.distanceTo(cam) - e.radius;
      if (d > range || !view.intersectsSphere(sphere.set(e.centre, e.radius))) continue;
      // Small cells never fill the screen, so they never need the finest shape.
      const k = d < LEVELS[0].to && e.fine ? 0 : d < LEVELS[1].to * (e.fine ? 1 : 0.6) ? 1 : 2;
      const l = this.levels[k];
      const i = n[k]++;
      l.mesh.setMatrixAt(i, e.matrix);
      l.look.setXYZW(i, e.seed, e.box, glow(e.id), this.wobble);
      l.nuc.setXYZW(i, ...e.nuc);
      const v = 0.82 + ((e.seed * 7.7) % 1) * 0.3;
      l.tint.setXYZ(i, v, v * (0.96 + ((e.seed * 3.1) % 1) * 0.08), v);
    }
    this.levels.forEach((l, k) => {
      l.mesh.count = n[k];
      l.mesh.visible = n[k] > 0;
      if (n[k] === 0) return;
      l.mesh.instanceMatrix.needsUpdate = l.look.needsUpdate = l.nuc.needsUpdate = l.tint.needsUpdate = true;
    });
  }
}
const sphere = new THREE.Sphere();

/** The tissue cells of one organ. */
export class CellsView {
  readonly group = new THREE.Group();
  private readonly kinds: CellKindView[] = [];
  constructor(cells: { id: number; data: CellData }[], looks: Record<string, CellLook>, glow: string) {
    const byType = new Map<string, Entry[]>();
    for (const { id, data } of cells) {
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(...data.p), new THREE.Quaternion(...data.q), new THREE.Vector3(...data.r));
      const entry = { id, matrix, centre: new THREE.Vector3(...data.p), radius: Math.max(...data.r) * (data.box ? 1.25 : 1.08), seed: ((id * 0.6180339) % 1) + 0.01, box: data.box ? 1 : 0, fine: data.enter, nuc: data.n };
      const list = byType.get(data.type);
      if (list) list.push(entry);
      else byType.set(data.type, [entry]);
    }
    for (const [type, list] of byType) {
      const look = looks[type];
      if (!look) throw new Error(`No look for cell type "${type}"`);
      const kind = new CellKindView(list, look, glow, look.wobble ?? (list[0].box ? 0.16 : 0.26));
      this.kinds.push(kind);
      this.group.add(kind.group);
    }
  }
  /** `skip` is the cell the player is in; it is drawn from inside instead. */
  update(view: THREE.Frustum, range: number, burst: Uint8Array, glow: (id: number) => number, skip = -1): void {
    for (const k of this.kinds) k.update(view, range, burst, glow, skip);
  }
}
