import * as THREE from "three";
import type { CellData } from "../../shared/world.ts";
import type { OrganLook } from "./looks/look.ts";
import { CELL_FRAG, CELL_VERT, INNER_FRAG, INNER_VERT, lin, shader } from "./shaders.ts";
import type { CellLook } from "./cells-view.ts";

/** The inside of the one cell the player is in, built when they enter it. */
export class CellRoom {
  readonly group = new THREE.Group();
  private readonly glow = { value: 0 };
  constructor(id: number, readonly data: CellData, look: OrganLook, glowColor: string) {
    let s = (id * 7919 + 13) & 0x7fffffff;
    const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
    const room = new THREE.Group();
    room.position.set(...data.p);
    room.quaternion.set(...data.q);
    this.group.add(room);
    const [rx, ry, rz] = data.r;

    const membrane = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 24), shader(INNER_VERT, INNER_FRAG, {
      uWallA: { value: lin(look.cell.wall[0]) }, uWallB: { value: lin(look.cell.wall[1]) }, uBox: { value: data.box ? 1 : 0 }, uGlowColor: { value: lin(glowColor) }, uGlow: this.glow,
    }, { side: THREE.BackSide }));
    membrane.scale.set(rx, ry, rz);
    membrane.frustumCulled = false;
    room.add(membrane);

    const [nx, ny, nz, nr] = data.n;
    if (nr > 0) room.add(this.blobs([{ p: [nx * rx, ny * ry, nz * rz], r: [rx * nr, ry * nr, rz * nr], q: new THREE.Quaternion() }], look.cell.nucleus, 16, [0, 0, 0, 0.34], rnd));

    const place = (margin: number): THREE.Vector3 => {
      for (let i = 0; ; i++) {
        const v = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1);
        const l = data.box ? (v.x ** 4 + v.y ** 4 + v.z ** 4) ** 0.25 : v.length();
        if (l > 1 - margin || Math.hypot((v.x - nx) / nr, (v.y - ny) / nr, (v.z - nz) / nr) < 1.25) {
          if (i < 60) continue;
        }
        return v.multiply(new THREE.Vector3(rx, ry, rz));
      }
    };
    const volume = rx * ry * rz;
    // Mitochondria are real rooms' furniture: 2 micrometres long, as big as the player.
    const mito = Array.from({ length: Math.min(34, Math.round(volume / 42)) }, () => ({
      p: place(0.1).toArray() as [number, number, number], r: [0.42, 0.42, 0.95 + rnd() * 0.75] as [number, number, number], q: new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 6, rnd() * 6, 0)),
    }));
    room.add(this.blobs(mito, look.cell.mito, 4, [0, 0, 0, 0], rnd));
    const vesicle: CellLook = { cyto: look.cell.wall[1], deep: look.cell.a, nuc: look.cell.b, org: "#eafffa", rim: 0.8, wobble: 0.08 };
    room.add(this.blobs(Array.from({ length: 70 }, () => {
      const r = 0.12 + rnd() * 0.26;
      return { p: place(0.04).toArray() as [number, number, number], r: [r, r, r] as [number, number, number], q: new THREE.Quaternion() };
    }), vesicle, 2, [0, 0, 0, 0], rnd));

    // Microtubules: the rails between nucleus and membrane.
    const rails: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 26; i++) {
      const out = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
      const a = new THREE.Vector3((nx + out.x * nr * 1.05) * rx, (ny + out.y * nr * 1.05) * ry, (nz + out.z * nr * 1.05) * rz);
      const c = out.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.5).multiply(new THREE.Vector3(rx, ry, rz)).multiplyScalar(0.96);
      const m = a.clone().lerp(c, 0.5).add(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(3));
      rails.push(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a, m, c), 14, 0.045, 4));
    }
    const rail = shader(INNER_VERT, INNER_FRAG, { uWallA: { value: lin(look.cell.a) }, uWallB: { value: lin("#cfeee6") }, uBox: { value: 0 }, uGlowColor: { value: lin(glowColor) }, uGlow: { value: 0 } });
    for (const g of rails) room.add(new THREE.Mesh(g, rail));
  }

  private blobs(list: { p: [number, number, number]; r: [number, number, number]; q: THREE.Quaternion }[], look: CellLook, detail: number, nuc: [number, number, number, number], rnd: () => number): THREE.InstancedMesh {
    const g = new THREE.IcosahedronGeometry(1, detail);
    const mesh = new THREE.InstancedMesh(g, shader(CELL_VERT, CELL_FRAG, {
      uCyto: { value: lin(look.cyto) }, uDeep: { value: lin(look.deep) }, uNuc: { value: lin(look.nuc) }, uOrg: { value: lin(look.org) },
      uLobes: { value: 1 }, uRim: { value: look.rim ?? 0.5 }, uGrain: { value: look.grain ?? 0.62 }, uGloss: { value: look.gloss ?? 1 }, uGlowColor: { value: lin("#000") },
    }), list.length);
    const lookA = new Float32Array(list.length * 4);
    const nucA = new Float32Array(list.length * 4);
    const tint = new Float32Array(list.length * 3).fill(1);
    list.forEach((b, i) => {
      mesh.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(...b.p), b.q, new THREE.Vector3(...b.r)));
      lookA.set([rnd() + 0.01, 0, 0, look.wobble ?? 0.2], i * 4);
      nucA.set(nuc, i * 4);
    });
    g.setAttribute("look", new THREE.InstancedBufferAttribute(lookA, 4));
    g.setAttribute("nuc", new THREE.InstancedBufferAttribute(nucA, 4));
    g.setAttribute("tint", new THREE.InstancedBufferAttribute(tint, 3));
    mesh.frustumCulled = false;
    return mesh;
  }

  /** 0..1: how far the infection has come. */
  update(infected: number): void {
    this.glow.value = infected;
  }
  dispose(): void {
    this.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    });
  }
}
