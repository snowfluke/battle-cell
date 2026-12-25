import * as THREE from "three";
import { packNorm, type CellData } from "../../shared/land.ts";
import { ball } from "./ball.ts";
import type { CellLook } from "./cells-view.ts";
import { CELL_FRAG, CELL_VERT, INNER_FRAG, INNER_VERT, RAIL_VERT, env, lin, shader } from "./shaders.ts";

// A real cell is packed. This is as much as one can look past.
const MITO = 14;
const VESICLES = 22;
const RAILS = 9;
type Triple = [number, number, number];
interface Blob {
  p: Triple;
  r: Triple;
  q: THREE.Quaternion;
}

/** Round things of one kind inside the cell. */
class Blobs {
  readonly mesh: THREE.InstancedMesh;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly nuc: THREE.InstancedBufferAttribute;
  private readonly material: THREE.ShaderMaterial;
  constructor(max: number, detail: number) {
    const g = ball(detail);
    this.look = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    this.nuc = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    g.setAttribute("look", this.look);
    g.setAttribute("nuc", this.nuc);
    g.setAttribute("tint", new THREE.InstancedBufferAttribute(new Float32Array(max * 3).fill(1), 3));
    this.material = shader(CELL_VERT, CELL_FRAG, {
      uCyto: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() }, uNuc: { value: new THREE.Color() }, uOrg: { value: new THREE.Color() },
      uLobes: { value: 1 }, uRim: { value: 0.5 }, uGrain: { value: 0.62 }, uGloss: { value: 1 }, uFibre: { value: 0 }, uSpots: { value: 1 }, uGlowColor: { value: lin("#000") },
    }, { transparent: true });
    this.mesh = new THREE.InstancedMesh(g, this.material, max);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }
  set(list: readonly Blob[], look: CellLook, nuc: [number, number, number, number], rnd: () => number): void {
    const u = this.material.uniforms;
    u.uCyto.value = lin(look.cyto);
    u.uDeep.value = lin(look.deep);
    u.uNuc.value = lin(look.nuc);
    u.uOrg.value = lin(look.org);
    u.uRim.value = look.rim ?? 0.5;
    u.uGrain.value = look.grain ?? 0.62;
    u.uGloss.value = look.gloss ?? 1;
    u.uFibre.value = look.fibre ?? 0;
    u.uSpots.value = (look.spots ?? 1) * 0.45;
    const m = new THREE.Matrix4();
    list.forEach((b, i) => {
      this.mesh.setMatrixAt(i, m.compose(new THREE.Vector3(...b.p), b.q, new THREE.Vector3(...b.r)));
      this.look.setXYZW(i, rnd() + 0.01, 0, 0, look.wobble ?? 0.2);
      this.nuc.setXYZW(i, ...nuc);
    });
    this.mesh.count = list.length;
    this.mesh.instanceMatrix.needsUpdate = this.look.needsUpdate = this.nuc.needsUpdate = true;
  }
}

/** Inside, all cells look alike: cool sea green, with a violet nucleus. Nobody takes that for a place out on the land. */
const INSIDE = {
  wall: ["#0f3a4c", "#5fb0b4"], a: "#2f6f80", b: "#0b1c30",
  nucleus: { cyto: "#a37ae0", deep: "#4a2a96", nuc: "#2c1470", org: "#d8c0ff", rim: 0.6, wobble: 0.14 } as CellLook,
  mito: { cyto: "#cf8a5c", deep: "#87452c", nuc: "#5e2614", org: "#e3c39c", rim: 0.5, wobble: 0.22, grain: 0.5 } as CellLook,
};

/**
 * The inside of the one cell the player is in. It is built once and furnished anew for each cell: building it at every entry made phones
 * stop for a moment, just when something happens.
 */
export class CellRoom {
  readonly group = new THREE.Group();
  private id = -1;
  private readonly glow = { value: 0 };
  private readonly membrane: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly nucleus = new Blobs(1, 10);
  private readonly mito = new Blobs(MITO, 4);
  private readonly vesicles = new Blobs(VESICLES, 2);
  private readonly rails: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly bends: THREE.InstancedBufferAttribute[];

  constructor(glowColor: string) {
    const walls = () => ({ uWallA: { value: new THREE.Color() }, uWallB: { value: new THREE.Color() }, uBox: { value: 0 }, uGlowColor: { value: lin(glowColor) } });
    this.membrane = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 40), shader(INNER_VERT, INNER_FRAG, { ...walls(), uGlow: this.glow }, { side: THREE.BackSide }));
    this.membrane.frustumCulled = false;
    // The nucleus is drawn after the small things and leaves no depth, so the clear shell of a germ behind it is still drawn.
    (this.nucleus.mesh.material as THREE.ShaderMaterial).depthWrite = false;
    this.nucleus.mesh.renderOrder = 1;

    // Microtubules: the rails between nucleus and membrane. One straight tube, bent by the graphics card.
    const g = new THREE.InstancedBufferGeometry();
    const [steps, sides] = [14, 4];
    const at: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= steps; i++) for (let k = 0; k < sides; k++) at.push(i / steps, Math.cos((k / sides) * Math.PI * 2), Math.sin((k / sides) * Math.PI * 2));
    for (let i = 0; i < steps; i++) for (let k = 0; k < sides; k++) {
      const [a, b] = [i * sides + k, i * sides + ((k + 1) % sides)];
      index.push(a, b, a + sides, b, b + sides, a + sides);
    }
    g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
    g.setIndex(index);
    this.bends = ["aA", "aM", "aC"].map((name) => {
      const attribute = new THREE.InstancedBufferAttribute(new Float32Array(RAILS * 3), 3);
      g.setAttribute(name, attribute);
      return attribute;
    });
    g.instanceCount = RAILS;
    this.rails = new THREE.Mesh(g, shader(RAIL_VERT, INNER_FRAG, { ...walls(), uGlow: { value: 0 } }, { side: THREE.DoubleSide }));
    this.rails.frustumCulled = false;
    this.group.add(this.membrane, this.nucleus.mesh, this.mito.mesh, this.vesicles.mesh, this.rails);
    this.group.visible = false;
  }

  /** Furnishes the room as this cell. The same cell always looks the same. */
  enter(id: number, data: CellData): void {
    if (id === this.id) return;
    this.id = id;
    let s = (id * 7919 + 13) & 0x7fffffff;
    const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    this.group.position.set(...data.p);
    this.group.quaternion.set(...data.q);
    const [rx, ry, rz] = data.r;

    this.membrane.scale.set(rx, ry, rz);
    this.group.updateMatrixWorld(true);
    env.uRoom.value.copy(this.membrane.matrixWorld).invert();
    const wall = this.membrane.material.uniforms;
    wall.uWallA.value = lin(INSIDE.wall[0]);
    wall.uWallB.value = lin(INSIDE.wall[1]);
    wall.uBox.value = data.box ? 1 : 0;

    const [nx, ny, nz, nr] = data.n;
    const still = new THREE.Quaternion();
    this.nucleus.set(nr > 0 ? [{ p: [nx * rx, ny * ry, nz * rz], r: [rx * nr, ry * nr, rz * nr], q: still }] : [], INSIDE.nucleus, [0, 0, 0, 0.34], rnd);

    const place = (margin: number): Triple => {
      for (let i = 0; ; i++) {
        const [x, y, z] = [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
        const l = data.box ? packNorm(x, y, z) : Math.hypot(x, y, z);
        if (i < 60 && (l > 1 - margin || Math.hypot((x - nx) / nr, (y - ny) / nr, (z - nz) / nr) < 1.25)) continue;
        return [x * rx, y * ry, z * rz];
      }
    };
    // Mitochondria are 2 micrometres long, as big as the player.
    this.mito.set(Array.from({ length: Math.min(MITO, Math.round((rx * ry * rz) / 90)) }, () => ({
      p: place(0.1), r: [0.42, 0.42, 0.95 + rnd() * 0.75], q: new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 6, rnd() * 6, 0)),
    })), INSIDE.mito, [0, 0, 0, 0], rnd);
    this.vesicles.set(Array.from({ length: VESICLES }, () => {
      const r = 0.12 + rnd() * 0.26;
      return { p: place(0.04), r: [r, r, r], q: still };
    }), { cyto: INSIDE.wall[1], deep: INSIDE.a, nuc: INSIDE.b, org: "#eafffa", rim: 0.8, wobble: 0.08 }, [0, 0, 0, 0], rnd);

    const rail = this.rails.material.uniforms;
    rail.uWallA.value = lin(INSIDE.a);
    rail.uWallB.value = lin("#7fb9b8");
    const up = new THREE.Vector3(0, 1, 0);
    const size = new THREE.Vector3(rx, ry, rz);
    for (let i = 0; i < RAILS; i++) {
      const out = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
      const a = new THREE.Vector3((nx + out.x * nr * 1.05) * rx, (ny + out.y * nr * 1.05) * ry, (nz + out.z * nr * 1.05) * rz);
      const c = out.clone().applyAxisAngle(up, 0.5).multiply(size).multiplyScalar(0.96);
      const m = a.clone().lerp(c, 0.5).add(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(3));
      [a, m, c].forEach((v, k) => this.bends[k].setXYZ(i, v.x, v.y, v.z));
    }
    for (const b of this.bends) b.needsUpdate = true;
  }

  /** The cell's state, as `WorldView.update` gets it. */
  update(state: number): void {
    this.glow.value = state;
  }
}
