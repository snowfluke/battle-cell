import * as THREE from "three";
import type { Where } from "../../shared/land.ts";
import { OPEN, type Space } from "../../shared/land.ts";
import type { Circle } from "../../shared/fever.ts";
import { clamp, lerp } from "../../shared/math.ts";
import { CellRoom } from "./cell-room.ts";
import { CellsView } from "./cells-view.ts";
import { AIR } from "./land/air.ts";
import type { LandFiles } from "./land/files.ts";
import { GroundView } from "./land/ground.ts";
import { PropsView } from "./land/props.ts";
import { WaterView } from "./land/water.ts";
import { CELL_LOOKS } from "./looks.ts";
import { DOME_VERT, SKY_FRAG, SPARK_FRAG, SPARK_VERT, WALL_FRAG, env, lin, makeNoise, shader } from "./shaders.ts";

export interface Quality {
  /** How far things that stand on the land are drawn, in units. */
  range: number;
  /** Larger numbers draw the ground finer. */
  fine: number;
  /** Points along the side of a tile of tissue. */
  tile: number;
  redCells: number;
  redDetail: [number, number];
  /** Sparks of the fever around the lens. */
  sparks: number;
}
export const QUALITY: Record<"high" | "low", Quality> = {
  high: { range: 330, fine: 1, tile: 512, redCells: 0.34, redDetail: [18, 6], sparks: 640 },
  low: { range: 210, fine: 0.6, tile: 256, redCells: 0.16, redDetail: [12, 4], sparks: 260 },
};
/** Lime, the player's colour: the cell the button means, and cells infected by the player's side. */
export const GLOW = "#c4f22a";
/** For colours already multiplied by their alpha, so that one shader can add light or cover what is behind. */
const PREMULTIPLIED = { transparent: true, depthWrite: false, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor } as const;
/** The light and the haze of the body as the needle sees it: a quiet dark all round, so that the body stands out of it. */
const ABOVE = { a: lin("#04030a"), b: lin("#140b18") };
/** The wall of fire stands this deep in the ground, and this high over it. */
const WALL = { foot: -20, top: 125 };

/** Draws the land around the camera, and the inside of one cell. */
export class LandView {
  readonly scene = new THREE.Group();
  private readonly ground: GroundView;
  private readonly water: WaterView;
  private readonly props: PropsView;
  private readonly cells: CellsView;
  private readonly room = new CellRoom(GLOW);
  private readonly wall: THREE.Mesh;
  private readonly sparks: THREE.Points;
  private readonly frustum = new THREE.Frustum();
  private readonly projection = new THREE.Matrix4();
  private readonly air = { a: lin(AIR.open.a), b: lin(AIR.open.b), density: AIR.open.density, tint: new THREE.Color(...AIR.open.tint) };
  private readonly sky: THREE.ShaderMaterial;
  private where: Where | null = null;
  /** The camera is outside the cell the player is in. */
  lensOut = false;

  constructor(private readonly space: Space, files: LandFiles, private readonly quality: Quality) {
    env.uNoise.value ??= makeNoise();
    const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), shader(
      // Behind everything, however far: so it is drawn last and only where nothing else is.
      "out vec3 vWorld; void main(){ vWorld = position; gl_Position = (projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0)).xyww; }", SKY_FRAG, { uHigh: { value: 0 } }, { side: THREE.BackSide, depthWrite: false },
    ));
    this.sky = sky.material;
    sky.renderOrder = 5;
    sky.frustumCulled = false;
    const { land } = space;
    this.ground = new GroundView(land, files, quality.fine);
    this.water = new WaterView(land, quality.redDetail, quality.redCells);
    this.props = new PropsView(land, files, quality.range);
    this.cells = new CellsView(land.data.cells, CELL_LOOKS, GLOW);
    this.wall = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 96, 1, true).translate(0, 0.5, 0), shader(DOME_VERT, WALL_FRAG, {}, { ...PREMULTIPLIED, side: THREE.DoubleSide }));
    this.wall.visible = this.wall.frustumCulled = false;
    this.wall.renderOrder = 7;
    const seeds = new THREE.BufferGeometry();
    let seed = 3;
    seeds.setAttribute("position", new THREE.Float32BufferAttribute(Float32Array.from({ length: quality.sparks * 3 }, () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff), 3));
    this.sparks = new THREE.Points(seeds, shader(SPARK_VERT, SPARK_FRAG, {}, PREMULTIPLIED));
    this.sparks.frustumCulled = this.sparks.visible = false;
    this.sparks.renderOrder = 8;
    this.scene.add(sky, this.ground.group, this.water.group, this.props.group, this.cells.group, this.room.group, this.wall, this.sparks);
  }

  /** The circle of the fever, or null while it holds the whole body. */
  setFever(c: Circle | null): void {
    this.wall.visible = c !== null && c.r > 0.5;
    if (!c) {
      env.uSafe.value.w = 0;
      return;
    }
    env.uSafe.value.set(c.x, c.z, c.r, 1);
    this.wall.position.set(c.x, WALL.foot, c.z);
    this.wall.scale.set(c.r, WALL.top - WALL.foot, c.r);
  }

  /**
   * Call once per frame after the camera has moved. `where` is where the player is, and `glow` a cell's state: -1..1 how infected it is, below zero by an
   * enemy, plus 4 for the one that is picked, plus 8 for one that a killer T cell is putting down.
   */
  update(camera: THREE.PerspectiveCamera, where: Where, glow: (cell: number) => number, dt: number): void {
    const { land } = this.space;
    const cam = env.uCam.value.copy(camera.position);
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const me = env.uMe.value;

    const place = land.place(cam.x, cam.z);
    const air = where >= 0 ? AIR.cell : place >= 0 ? (AIR.places[land.data.places[place].id] ?? AIR.open) : AIR.open;
    // Crossing into a cell changes the light at once; from place to place it blends.
    const k = this.where === null || this.where >= 0 !== where >= 0 ? 1 : 1 - Math.exp(-dt * 0.9);
    this.where = where;
    this.air.a.lerp(tmp.set(air.a), k);
    this.air.b.lerp(tmp.set(air.b), k);
    this.air.density += (air.density - this.air.density) * k;
    this.air.tint.lerp(tmp.setRGB(...air.tint), k);
    // The haze lies on the ground. From high up one sees the whole land, and round it nothing.
    const high = where >= 0 ? 0 : clamp((cam.y - 70) / 190, 0, 1);
    env.uFogA.value.copy(this.air.a).lerp(ABOVE.a, high);
    env.uFogB.value.copy(this.air.b).lerp(ABOVE.b, high);
    // From the needle the organs have their own colours, and no one light over all of them.
    env.uTint.value.copy(this.air.tint).lerp(tmp.setRGB(1, 1, 1), high);
    this.sky.uniforms.uHigh.value = high;
    env.uFogDensity.value = where >= 0 ? this.air.density : lerp(this.air.density, AIR.high, high);

    this.room.group.visible = where >= 0;
    env.uRoomKind.value = where >= 0 ? (land.data.cells[where].box ? 2 : 1) : 0;
    if (where >= 0) {
      this.room.enter(where, land.data.cells[where]);
      this.room.update(glow(where));
    }
    this.lensOut = where >= 0 && land.cellDistance(where, cam.x, cam.y, cam.z) > 0;
    const outside = where === OPEN || this.lensOut;
    this.ground.group.visible = this.water.group.visible = this.props.group.visible = this.cells.group.visible = outside;
    this.sparks.visible = env.uHeat.value > 0.01;
    if (!outside) return;
    this.ground.update(this.frustum, where >= 0);
    this.water.update(this.frustum);
    this.props.update(this.frustum);
    this.cells.update(this.frustum, this.quality.range * (1 + high * 2), this.space.burst, glow, where);
    void me;
  }
}
const tmp = new THREE.Color();
