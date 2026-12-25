import * as THREE from "three";
import { FINEST, GRID, KINDS, cutAcross, type Kind, type Land } from "../../../shared/land.ts";
import { GROUND_FRAG, GROUND_VERT, env, shader } from "../shaders.ts";
import { TILES, type LandFiles, type Tile } from "./files.ts";

/** Which tile each kind of ground wears: units across, how deep it is, and how wet. */
const WEARS: Record<Kind, readonly [Tile, number, number, number]> = {
  outside: ["skin", 80, 0.3, 0], skin: ["skin", 62, 0.7, 0.25], fat: ["fat", 44, 0.75, 0.9], tissue: ["tissue", 46, 0.7, 0.45], muscle: ["muscle", 30, 0.85, 0.8], bone: ["bone", 36, 0.85, 0.3], marrow: ["marrow", 38, 0.9, 0.7],
  brain: ["brain", 34, 0.75, 0.9], lung: ["lung", 40, 0.9, 0.8], heart: ["heart", 30, 0.9, 1], liver: ["liver", 38, 0.8, 0.9], gall: ["gut", 24, 0.7, 1], stomach: ["stomach", 40, 0.9, 1], acid: ["stomach", 40, 0.9, 1],
  spleen: ["spleen", 34, 0.9, 0.8], kidney: ["kidney", 42, 0.9, 0.9], colon: ["stomach", 34, 0.75, 1], gut: ["gut", 26, 0.8, 0.9], bladder: ["liver", 52, 0.6, 0.9], urine: ["liver", 52, 0.6, 1], eye: ["smooth", 60, 0.15, 1.6],
  mouth: ["tissue", 30, 0.6, 1.1], tongue: ["tongue", 26, 0.9, 0.9], pipe: ["smooth", 26, 0.6, 1], blood: ["smooth", 34, 0.6, 0.8],
};
/** Points of the grid along the side of a piece, and from how far away it is drawn with every second, fourth and eighth of them. */
const PIECE = 32;
const COARSER = [150, 330, 640];

interface Piece {
  centre: THREE.Vector3;
  ball: THREE.Sphere;
  meshes: THREE.Mesh[];
  /** The wall of skin runs through it. It is the outline of the body, so it is never drawn coarsely. */
  rim: boolean;
}
/** Two triangles for each square, cut as `Land` cuts them: drawn finely, these are the very ones that germs stand on. */
function triangles(at: Float32Array, cx: number, cz: number): Uint16Array {
  const list: number[] = [];
  for (let j = 0; j + 1 < cz; j++) for (let i = 0; i + 1 < cx; i++) {
    const [p, q, r, t] = [j * cx + i, j * cx + i + 1, (j + 1) * cx + i, (j + 1) * cx + i + 1];
    const [hp, hq, hr, ht] = [at[p * 3 + 1], at[q * 3 + 1], at[r * 3 + 1], at[t * 3 + 1]];
    if (cutAcross(hp, hq, hr, ht, ((i + j) & 1) !== 0)) list.push(p, r, q, q, r, t);
    else list.push(p, r, t, p, t, q);
  }
  return Uint16Array.from(list);
}
/** The ground: pieces that are drawn finely near the lens and coarsely far away. */
export class GroundView {
  readonly group = new THREE.Group();
  private readonly pieces: Piece[] = [];
  /** The ground as it is drawn on the land, and round the cell the player is in. */
  private readonly materials: [open: THREE.ShaderMaterial, room: THREE.ShaderMaterial];
  constructor(land: Land, files: LandFiles, /** Larger numbers draw finer. */ private readonly fine: number) {
    const make = (defines: Record<string, number>) => shader(GROUND_VERT, GROUND_FRAG, {
      uGround: { value: files.ground }, uLight: { value: files.light }, uKinds: { value: files.kinds }, uTiles: { value: files.tiles },
      uKindTile: { value: KINDS.map((k) => new THREE.Vector4(TILES.indexOf(WEARS[k][0]), WEARS[k][1], WEARS[k][2], WEARS[k][3])) },
      uFrame: { value: new THREE.Vector4(GRID.x0, GRID.z0, (GRID.nx - 1) * GRID.step, (GRID.nz - 1) * GRID.step) },
    }, { defines: { KINDS: KINDS.length, ...defines } });
    this.materials = [make({}), make({ ROOM: 1 })];
    // The heights as a picture, for the shaders of the water and of whatever stands on the ground.
    const heights = new THREE.DataTexture(Uint16Array.from(land.height, (v) => THREE.DataUtils.toHalfFloat(v * FINEST)), GRID.nx, GRID.nz, THREE.RedFormat, THREE.HalfFloatType);
    heights.minFilter = heights.magFilter = THREE.LinearFilter;
    heights.needsUpdate = true;
    env.uHeights.value = heights;
    env.uLand.value.set(GRID.x0 - GRID.step / 2, GRID.z0 - GRID.step / 2, GRID.nx * GRID.step, GRID.nz * GRID.step);
    const h = (i: number, j: number) => land.height[Math.max(0, Math.min(GRID.nz - 1, j)) * GRID.nx + Math.max(0, Math.min(GRID.nx - 1, i))] * FINEST;
    for (let b = 0; b < GRID.nz - 1; b += PIECE) for (let a = 0; a < GRID.nx - 1; a += PIECE) {
      const [w, d] = [Math.min(PIECE, GRID.nx - 1 - a), Math.min(PIECE, GRID.nz - 1 - b)];
      // A piece with nothing of the body in it is not there at all: the sky's dark shows through.
      let body = false;
      let rim = false;
      for (let j = 0; j <= d; j += 2) for (let i = 0; i <= w; i += 2) {
        if (land.kinds[(b + j) * GRID.nx + a + i] === 0) continue;
        body = true;
        rim ||= h(a + i, b + j) > 30 && land.edge(GRID.x0 + (a + i) * GRID.step, GRID.z0 + (b + j) * GRID.step) < 6;
      }
      if (!body) continue;
      const meshes = [1, 2, 4, 8].map((s) => {
        const [nx, nz] = [Math.ceil(w / s) + 1, Math.ceil(d / s) + 1];
        // A skirt all round hides the gaps between a fine piece and a coarse one.
        const [cx, cz] = [nx + 2, nz + 2];
        const at = new Float32Array(cx * cz * 3);
        const normal = new Int8Array(cx * cz * 4);
        for (let j = 0; j < cz; j++) for (let i = 0; i < cx; i++) {
          const [gi, gj] = [a + Math.min(w, Math.max(0, i - 1) * s), b + Math.min(d, Math.max(0, j - 1) * s)];
          const rim = i === 0 || j === 0 || i === cx - 1 || j === cz - 1;
          const o = (j * cx + i) * 3;
          at[o] = GRID.x0 + Math.min(gi, GRID.nx - 1) * GRID.step;
          at[o + 1] = h(gi, gj) - (rim ? 2.5 * s : 0);
          at[o + 2] = GRID.z0 + Math.min(gj, GRID.nz - 1) * GRID.step;
          const [x, z] = [(h(gi - s, gj) - h(gi + s, gj)) / (2 * s * GRID.step), (h(gi, gj - s) - h(gi, gj + s)) / (2 * s * GRID.step)];
          const l = Math.hypot(x, 1, z);
          normal.set([(x / l) * 127, (1 / l) * 127, (z / l) * 127], (j * cx + i) * 4);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(at, 3));
        g.setAttribute("normal", new THREE.BufferAttribute(normal, 4, true));
        g.setIndex(new THREE.BufferAttribute(triangles(at, cx, cz), 1));
        const mesh = new THREE.Mesh(g, this.materials[0]);
        mesh.matrixAutoUpdate = mesh.frustumCulled = mesh.visible = false;
        // After whatever stands on it, which then saves the work of the ground behind it.
        mesh.renderOrder = 2;
        this.group.add(mesh);
        return mesh;
      });
      const box = new THREE.Box3().setFromBufferAttribute(meshes[0].geometry.getAttribute("position") as THREE.BufferAttribute);
      const ball = box.getBoundingSphere(new THREE.Sphere());
      this.pieces.push({ centre: ball.center, ball, meshes, rim });
    }
    // Never seen: it is there so that the second material is compiled with everything else, and not in the middle of going into a cell.
    const spare = new THREE.Mesh(this.pieces[0].meshes[0].geometry, this.materials[1]);
    spare.visible = false;
    this.group.add(spare);
  }
  /** `room`: the player is in a cell, and the ground round it is drawn. */
  update(view: THREE.Frustum, room: boolean): void {
    const cam = env.uCam.value;
    for (const p of this.pieces) {
      const d = (p.centre.distanceTo(cam) - p.ball.radius * 0.7) / this.fine;
      const coarse = d < COARSER[0] ? 0 : d < COARSER[1] ? 1 : d < COARSER[2] ? 2 : 3;
      // A phone draws the rim with half as many points.
      const level = view.intersectsSphere(p.ball) ? (p.rim ? Math.min(coarse, this.fine < 1 ? 1 : cam.y > 120 ? 0 : 1) : coarse) : -1;
      p.meshes.forEach((m, i) => {
        m.visible = i === level;
        m.material = this.materials[room ? 1 : 0];
      });
    }
  }
}
