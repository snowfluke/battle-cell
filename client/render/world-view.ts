import * as THREE from "three";
import { ORGANS, TISSUE, TUBE, type OrganId, type Space, type Where } from "../../shared/world.ts";
import { ball } from "./ball.ts";
import { BloodView, TorrentView } from "./blood-view.ts";
import { CellRoom } from "./cell-room.ts";
import { CellsView } from "./cells-view.ts";
import { LOOKS } from "./looks/index.ts";
import { BLOOD, LINING, type Air, type OrganLook } from "./looks/look.ts";
import { readMeshFile, type MeshPart } from "./mesh-file.ts";
import { DOME_FRAG, DOME_VERT, LINING_FRAG, LINING_VERT, RING_FRAG, RING_VERT, SHEET_FRAG, SPARK_FRAG, SPARK_VERT, THREAD_FRAG, THREAD_VERT, env, lin, makeLining, makeNoise, shader } from "./shaders.ts";

export interface Quality {
  /** How far scenery is drawn, in units. */
  range: number;
  redCells: number;
  redDetail: [number, number];
  /** Sparks of the fever around the lens. */
  sparks: number;
}
export const QUALITY: Record<"high" | "low", Quality> = {
  high: { range: 200, redCells: 1300, redDetail: [16, 5], sparks: 640 },
  low: { range: 130, redCells: 560, redDetail: [12, 4], sparks: 260 },
};
/** Lime, the player's colour: the cell the button means, and tissue infected by the player's side. */
export const GLOW = "#c4f22a";
/** For colours already multiplied by their alpha, so that one shader can add light or cover what is behind. */
const PREMULTIPLIED = { transparent: true, depthWrite: false, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor } as const;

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
  private readonly room = new CellRoom(GLOW);
  private readonly dome = new THREE.Mesh(ball(10), shader(DOME_VERT, DOME_FRAG, {}, { ...PREMULTIPLIED, side: THREE.DoubleSide }));
  private domeOn = false;
  private readonly sparks: THREE.Points;
  private readonly rings: { group: THREE.Group; fire: { value: number }; flames: THREE.ShaderMaterial }[] = [];
  private readonly tile = makeLining();
  private readonly frustum = new THREE.Frustum();
  private readonly projection = new THREE.Matrix4();
  private readonly air = { a: lin(BLOOD.small.a), b: lin(BLOOD.small.b), density: BLOOD.small.density };
  private where: Where | null = null;
  /** The camera is outside the cell the player is in. */
  lensOut = false;
  /** The organ the player is in, while its shapes are still on their way. */
  missing: OrganId | null = null;
  private askAgainAt = 0;

  constructor(private readonly space: Space, private readonly quality: Quality) {
    env.uNoise.value ??= makeNoise();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 24, 12), shader(
      "out vec3 vWorld; void main(){ vWorld = position; gl_Position = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0); }",
      "in vec3 vWorld; out vec4 frag; void main(){ frag = vec4(tone(haze(normalize(vWorld))), 1.0); }", {}, { side: THREE.BackSide, depthWrite: false },
    ));
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    this.dome.visible = false;
    this.dome.renderOrder = 7;
    const seeds = new THREE.BufferGeometry();
    let seed = 3;
    seeds.setAttribute("position", new THREE.Float32BufferAttribute(Float32Array.from({ length: quality.sparks * 3 }, () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff), 3));
    this.sparks = new THREE.Points(seeds, shader(SPARK_VERT, SPARK_FRAG, {}, PREMULTIPLIED));
    this.sparks.frustumCulled = false;
    this.sparks.visible = false;
    this.sparks.renderOrder = 8;
    this.scene.add(sky, this.room.group, this.dome, this.sparks);
    for (const [organ, o] of space.world.data.organs.entries()) this.rings.push(this.ring(organ, o.mouth));
  }

  /** Light in the opening of the branch to an organ. Its rim shows through blood and wall, or nobody would find it in time. */
  private ring(organ: number, mouth: [number, number, number]): WorldView["rings"][number] {
    const gate = this.space.world.data.tubes.find((t) => t.gate && t.organ === organ);
    if (!gate) throw new Error(`No way into organ ${organ}`);
    const p = gate.pts;
    let near = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.hypot(p[i] - mouth[0], p[i + 1] - mouth[1], p[i + 2] - mouth[2]) < Math.hypot(p[near] - mouth[0], p[near + 1] - mouth[1], p[near + 2] - mouth[2])) near = i;
    const next = Math.min(p.length - 4, near + 4);
    const r = p[near + 3] * 0.86;
    const fire = { value: 0 };
    const color = { value: lin("#c4f22a") };
    const glow = (disc: number) => shader(RING_VERT, RING_FRAG, { uColor: color, uFire: fire, uDisc: { value: disc } }, { ...PREMULTIPLIED, depthTest: disc === 1, side: THREE.DoubleSide });
    const group = new THREE.Group();
    const flames = glow(1);
    group.add(new THREE.Mesh(new THREE.TorusGeometry(r, 0.7, 8, 56), glow(0)), new THREE.Mesh(new THREE.PlaneGeometry(r * 3, r * 3), flames));
    group.position.set(p[near], p[near + 1], p[near + 2]);
    group.lookAt(p[next], p[next + 1], p[next + 2]);
    group.renderOrder = 6;
    this.scene.add(group);
    return { group, fire, flames };
  }
  /** The last circle, once the fever closes in on it. */
  setDome(c: { x: number; y: number; z: number; r: number } | null): void {
    this.domeOn = c !== null;
    if (!c) return;
    this.dome.position.set(c.x, c.y, c.z);
    this.dome.scale.setScalar(c.r);
  }
  /** `state` per organ: open, closing or closed. Lime leads in; fire burns there, or soon will. */
  setRings(state: (organ: number) => "open" | "closing" | "closed"): void {
    this.rings.forEach((r, organ) => {
      const s = state(organ);
      r.fire.value = s === "closed" ? 1 : s === "closing" ? 0.75 : 0;
      // A warning has to be seen through blood and wall, as the rim is. An open way has its light in the opening only.
      r.flames.depthTest = s === "open";
    });
  }

  private look(id: OrganId): OrganLook {
    return LOOKS[id];
  }

  has(id: OrganId): boolean {
    return this.organs.has(id);
  }
  /** Fetches the meshes of an organ, or of the large vessels. Safe to call again. */
  load(id: OrganId | "trunk"): Promise<void> {
    let p = this.loading.get(id);
    if (!p) {
      p = fetch(`/world/${id}.bin`, { signal: AbortSignal.timeout(60_000) }).then(async (r) => {
        if (!r.ok) throw new Error(`Could not load ${id}: ${r.status}`);
        this.add(id, await readMeshFile(await r.arrayBuffer()));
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
        // Scenery never moves. Without this three.js would work out thousands of matrices again in every frame.
        mesh.matrixAutoUpdate = false;
        parts.push({ mesh, part, when });
        this.scene.add(mesh);
      }
    };
    use("vessels", this.lining(look.lining ?? LINING, 0.052, false), "in");
    use("vessels", this.lining(look.vessel, 0.052, true), "out", 5);
    use("walls", shader(LINING_VERT, SHEET_FRAG, { uWallA: { value: lin(look.wall[0]) }, uWallB: { value: lin(look.wall[1]) }, uTile: { value: this.tile }, uPaved: { value: look.paved ? 1 : 0 }, uNet: { value: lin(look.net ?? "#000") } }, { side: THREE.DoubleSide }), "out");
    for (const [name, t] of Object.entries(look.threads)) use(name, shader(THREAD_VERT, THREAD_FRAG, { uColor: { value: lin(t.color) }, uBand: { value: t.band }, uPulse: { value: lin(t.pulse ?? "#000") } }), "out");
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
   * large vessels has come, and `glow` a cell's state: -1..1 how infected it is, below zero by an enemy, plus 4 for the one that is
   * picked, plus 8 for one that a killer T cell is putting down.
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

    this.room.group.visible = where >= 0;
    env.uRoomKind.value = where >= 0 ? (world.data.cells[where].box ? 2 : 1) : where === TISSUE && world.room(cam.x, cam.y, cam.z) < 0.2 ? -1 : 0;
    if (where >= 0) {
      const data = world.data.cells[where];
      this.room.enter(where, data, this.look(ORGANS[data.organ]));
      this.room.update(glow(where));
    }
    this.missing = organ !== null && !this.organs.has(organ) ? organ : null;
    const need = this.missing ?? (trunk && !this.trunk ? "trunk" : null);
    if (need && performance.now() > this.askAgainAt) {
      // Before its turn, or a second time when the line dropped it.
      this.askAgainAt = performance.now() + 2500;
      this.load(need).catch((err: unknown) => console.warn(err));
    }

    this.lensOut = where >= 0 && world.cellDistance(where, cam.x, cam.y, cam.z) > 0;
    const { range } = this.quality;
    this.dome.visible = this.domeOn && (where === TISSUE || this.lensOut);
    const safe = this.dome.position;
    env.uSafe.value.set(safe.x, safe.y, safe.z, this.dome.visible ? this.dome.scale.x : 0);
    this.sparks.visible = this.dome.visible || env.uHeat.value > 0.01;
    for (const r of this.rings) r.group.visible = where === TUBE && r.group.position.distanceTo(cam) < 420;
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
      const near = Math.hypot(cam.x - o.c[0], cam.y - o.c[1], cam.z - o.c[2]) < o.r + range;
      // From a cell one looks out as well, wherever the lens is outside its membrane.
      const outside = where === TISSUE || (where >= 0 && this.lensOut);
      v.blood.mesh.visible = near && (outside || where === TUBE);
      v.tissue.visible = near && outside;
      for (const p of v.parts) {
        p.mesh.visible = near && (p.when === "in" ? where === TUBE : outside) && p.part.centre.distanceTo(cam) - p.part.radius < range && this.frustum.intersectsSphere(p.part.geometry.boundingSphere as THREE.Sphere);
      }
      if (v.blood.mesh.visible) v.blood.update(range, where !== TUBE);
      if (v.tissue.visible) v.cells.update(this.frustum, where >= 0 ? 60 : range, this.space.burst, glow, where);
    }
  }
}
const tmp = new THREE.Color();
