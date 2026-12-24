import * as THREE from "three";
import { ORGANS, TISSUE, TUBE, type OrganId, type Space, type Where } from "../../shared/world.ts";
import { BloodView, TorrentView } from "./blood-view.ts";
import { CellRoom } from "./cell-room.ts";
import { CellsView } from "./cells-view.ts";
import { LOOKS } from "./looks/index.ts";
import { BLOOD, LINING, type Air, type OrganLook } from "./looks/look.ts";
import { readMeshFile, type MeshPart } from "./mesh-file.ts";
import { LINING_FRAG, LINING_VERT, SHEET_FRAG, THREAD_FRAG, THREAD_VERT, env, lin, makeLining, makeNoise, shader } from "./shaders.ts";

export interface Quality {
  /** How far scenery is drawn, in units. */
  range: number;
  redCells: number;
  redDetail: [number, number];
}
export const QUALITY: Record<"high" | "low", Quality> = {
  high: { range: 200, redCells: 1300, redDetail: [16, 5] },
  low: { range: 130, redCells: 560, redDetail: [12, 4] },
};
/** What infected tissue glows like. */
export const GLOW = "#a6ff3d";

interface OrganView {
  tissue: THREE.Group;
  parts: { mesh: THREE.Mesh; part: MeshPart; when: "in" | "out" }[];
  cells: CellsView;
  blood: BloodView;
}

/** Draws the body around the camera: blood, the space between cells, or the inside of one cell. */
export class WorldView {
  readonly scene = new THREE.Group();
  private readonly organs = new Map<OrganId, OrganView>();
  private readonly loading = new Map<string, Promise<void>>();
  private trunk: { group: THREE.Group; torrent: TorrentView } | null = null;
  private room: { id: number; view: CellRoom } | null = null;
  private readonly tile = makeLining();
  private readonly frustum = new THREE.Frustum();
  private readonly projection = new THREE.Matrix4();
  private readonly air = { a: lin(BLOOD.small.a), b: lin(BLOOD.small.b), density: BLOOD.small.density };
  private where: Where | null = null;

  constructor(private readonly space: Space, private readonly quality: Quality) {
    env.uNoise.value ??= makeNoise();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 24, 12), shader(
      "out vec3 vWorld; void main(){ vWorld = position; gl_Position = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0); }",
      "in vec3 vWorld; out vec4 frag; void main(){ frag = vec4(tone(haze(normalize(vWorld))), 1.0); }", {}, { side: THREE.BackSide, depthWrite: false },
    ));
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    this.scene.add(sky);
  }

  private look(id: OrganId): OrganLook {
    return LOOKS[id];
  }

  /** Fetches the meshes of an organ, or of the large vessels. Safe to call again. */
  load(id: OrganId | "trunk"): Promise<void> {
    let p = this.loading.get(id);
    if (!p) {
      p = fetch(`/world/${id}.bin`).then(async (r) => {
        if (!r.ok) throw new Error(`Could not load ${id}: ${r.status}`);
        this.add(id, readMeshFile(await r.arrayBuffer()));
      });
      // A failed download may be tried again.
      p.catch(() => this.loading.delete(id));
      this.loading.set(id, p);
    }
    return p;
  }

  private lining(walls: [string, string], scale: number, outside: boolean): THREE.ShaderMaterial {
    const u = { uTile: { value: this.tile }, uWallA: { value: lin(walls[0]) }, uWallB: { value: lin(walls[1]) }, uScale: { value: scale } };
    return shader(LINING_VERT, LINING_FRAG, u, outside ? { defines: { OUTSIDE: 1 }, transparent: true, depthWrite: false } : { side: THREE.BackSide });
  }

  private add(id: OrganId | "trunk", meshes: Map<string, MeshPart[]>): void {
    const { data } = this.space.world;
    if (id === "trunk") {
      const group = new THREE.Group();
      const material = this.lining(["#5d120f", "#a83a2a"], 0.018, false);
      for (const part of meshes.get("vessels") ?? []) group.add(new THREE.Mesh(part.geometry, material));
      const trunk = data.tubes.find((t) => t.kind === "trunk");
      if (!trunk) throw new Error("The body has no large vessels");
      const torrent = new TorrentView(trunk, Math.round(this.quality.redCells * 1.5), this.quality.redDetail);
      group.add(torrent.mesh);
      this.trunk = { group, torrent };
      this.scene.add(group);
      return;
    }
    const look = this.look(id);
    const organ = ORGANS.indexOf(id);
    const tissue = new THREE.Group();
    const parts: OrganView["parts"] = [];
    const use = (name: string, material: THREE.Material, when: "in" | "out", order = 0) => {
      for (const part of meshes.get(name) ?? []) {
        const mesh = new THREE.Mesh(part.geometry, material);
        mesh.renderOrder = order;
        mesh.frustumCulled = false;
        parts.push({ mesh, part, when });
        this.scene.add(mesh);
      }
    };
    use("vessels", this.lining(look.lining ?? LINING, 0.052, false), "in");
    use("vessels", this.lining(look.vessel, 0.052, true), "out", 5);
    use("walls", shader(LINING_VERT, SHEET_FRAG, { uWallA: { value: lin(look.wall[0]) }, uWallB: { value: lin(look.wall[1]) }, uTile: { value: this.tile }, uPaved: { value: look.paved ? 1 : 0 } }, { side: THREE.DoubleSide }), "out");
    for (const [name, t] of Object.entries(look.threads)) use(name, shader(THREAD_VERT, THREAD_FRAG, { uColor: { value: lin(t.color) }, uBand: { value: t.band } }), "out");
    const cells = new CellsView(data.cells.flatMap((c, i) => (c.organ === organ ? [{ id: i, data: c }] : [])), look.cells, GLOW);
    tissue.add(cells.group);
    const blood = new BloodView(data.tubes.filter((t) => t.organ === organ), 0.1, this.quality.redCells, this.quality.redDetail, look.vessel[1]);
    this.scene.add(tissue, blood.mesh);
    this.organs.set(id, { tissue, parts, cells, blood });
  }

  /** The place whose light the camera is in. */
  private airAt(where: Where, organ: OrganId | null, trunk: boolean): Air {
    if (where === TUBE) return trunk ? BLOOD.trunk : BLOOD.small;
    const look = this.look(organ ?? "skin");
    return where === TISSUE ? look.tissue : look.cell;
  }

  /**
   * Call once per frame after the camera has moved. `where` is where the player is, `travel` how far the blood in the
   * large vessels has come, and `glow` how infected a cell looks, 0..1.
   */
  update(camera: THREE.PerspectiveCamera, where: Where, travel: number, glow: (cell: number) => number, dt: number): void {
    const { world } = this.space;
    const cam = env.uCam.value.copy(camera.position);
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const me = env.uMe.value;
    let trunk = false;
    let along = 0;
    if (where === TUBE) {
      world.tube(me.x, me.y, me.z);
      trunk = world.nearTube >= 0 && world.data.tubes[world.nearTube].kind === "trunk";
      along = world.nearAlong;
    }
    const at = where >= 0 ? world.data.cells[where].organ : world.organAt(me.x, me.y, me.z);
    const organ = at < 0 ? null : ORGANS[at];

    const air = this.airAt(where, organ, trunk);
    // Crossing into another kind of place changes the light at once; drifting between two of the same kind blends.
    const k = this.where === null || (this.where >= 0) !== (where >= 0) || (this.where === TUBE) !== (where === TUBE) ? 1 : 1 - Math.exp(-dt * 2.2);
    this.where = where;
    this.air.a.lerp(tmp.set(air.a), k);
    this.air.b.lerp(tmp.set(air.b), k);
    this.air.density += (air.density - this.air.density) * k;
    env.uFogA.value.copy(this.air.a);
    env.uFogB.value.copy(this.air.b);
    env.uFogDensity.value = this.air.density;

    if (this.room && this.room.id !== where) {
      this.scene.remove(this.room.view.group);
      this.room.view.dispose();
      this.room = null;
    }
    if (where >= 0) {
      if (!this.room) {
        const data = world.data.cells[where];
        this.room = { id: where, view: new CellRoom(where, data, this.look(ORGANS[data.organ]), GLOW) };
        this.scene.add(this.room.view.group);
      }
      this.room.view.update(glow(where));
    }

    const { range } = this.quality;
    if (this.trunk) {
      this.trunk.group.visible = where === TUBE;
      this.trunk.torrent.mesh.visible = where === TUBE;
      if (where === TUBE) {
        // Outside the trunk the nearest point of the loop is not known; the torrent then stays where it was.
        if (trunk) this.trunk.torrent.update(along, travel);
        else this.trunk.torrent.mesh.visible = false;
      }
    }
    for (const [id, v] of this.organs) {
      const o = world.data.organs[ORGANS.indexOf(id)];
      const near = where < 0 && Math.hypot(cam.x - o.c[0], cam.y - o.c[1], cam.z - o.c[2]) < o.r + range;
      v.blood.mesh.visible = near;
      v.tissue.visible = near && where === TISSUE;
      for (const p of v.parts) {
        p.mesh.visible = near && (p.when === "in") === (where === TUBE) && p.part.centre.distanceTo(cam) - p.part.radius < range && this.frustum.intersectsSphere(p.part.geometry.boundingSphere as THREE.Sphere);
      }
      if (near) v.blood.update(range, where === TISSUE);
      if (v.tissue.visible) v.cells.update(this.frustum, range, this.space.burst, glow);
    }
  }
}
const tmp = new THREE.Color();
