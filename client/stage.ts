import * as THREE from "three";
import { clamp, lookDir, yawOf } from "../shared/math.ts";
import { FLAG } from "../shared/protocol.ts";
import type { Germ } from "../shared/rules.ts";
import { ORGANS, TUBE, type Space } from "../shared/world.ts";
import { redCell } from "./render/blood-view.ts";
import type { GermsView } from "./render/germs-view.ts";
import { RED_FRAG, env, lin, shader } from "./render/shaders.ts";
import type { WorldView } from "./render/world-view.ts";
import type { GermState, Side } from "./state.ts";

/** A germ on the stage. Where it stands is a place in the page, so the style sheet alone decides what goes where, and nothing ever covers anything else. */
export interface Actor {
  id: number;
  germ: Germ;
  tint: number;
  side: Side;
  /** Middle and radius on the screen, in CSS pixels. */
  x: number;
  y: number;
  r: number;
  /** 0..1, how strong its rim is. */
  rim: number;
  /** Shows what it can do every few seconds. */
  performs?: boolean;
  /** Swims in from beside the picture. Without it, it grows where it is. */
  swims?: boolean;
  /** Has a red blood cell to stand on. */
  stands?: boolean;
}
interface Pose {
  x: number;
  y: number;
  r: number;
  germ: Germ;
  age: number;
  frame: number;
}

/** Middle of each body along its length, and how far it reaches from there. Tails and arms may stick out. */
const BODY: Record<Germ, { z: number; r: number }> = {
  virus: { z: 0, r: 1.6 }, bacterium: { z: 0.35, r: 1.75 }, fungus: { z: 0.5, r: 1.8 }, amoeba: { z: 0, r: 1.8 }, parasite: { z: 0.1, r: 2 }, prion: { z: 0, r: 1.65 },
};
/** Units between the lens and the germs. The first one is in the middle of the stream, which parts round it. The others are close to the lens, where no blood gets between. */
const DEPTH = { first: 10, others: 4.4 };
const CELL_VERT = /* glsl */ `out vec3 vWorld; out vec3 vN; out float vR; out float vShade;
void main() { vR = length(position.xz); vShade = 1.0; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`;

/** The place behind the start screen, the lobby and the results: a real vein of the map, with the blood going by. */
export class MenuScene {
  /** Goes into the same scene as the world. */
  readonly group = new THREE.Group();
  private readonly at = new THREE.Vector3();
  private readonly dir = new THREE.Vector3(0, 0, -1);
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.25, 900);
  private readonly poses = new Map<number, Pose>();
  private readonly stands: THREE.Mesh[] = [];
  private frame = 0;

  constructor(space: Space, private readonly world: WorldView, private readonly germs: GermsView) {
    // The widest straight stretch of vein in the skin.
    const skin = ORGANS.indexOf("skin");
    const veins = space.world.data.tubes.filter((t) => t.organ === skin && t.kind === "vein" && t.speed < 60);
    const t = veins.sort((a, b) => b.pts[3] * Math.min(60, b.pts.length) - a.pts[3] * Math.min(60, a.pts.length))[0];
    const i = Math.floor(t.pts.length / 8) * 4;
    this.at.set(t.pts[i], t.pts[i + 1], t.pts[i + 2]);
    this.dir.set(t.pts[i + 4] - t.pts[i], t.pts[i + 5] - t.pts[i + 1], t.pts[i + 6] - t.pts[i + 2]).normalize();
    this.right.crossVectors(this.dir, this.up).normalize();
    const cell = redCell(40, 12);
    const material = shader(CELL_VERT, RED_FRAG, { uVeil: { value: lin("#000") }, uVeiled: { value: 0 } }, { side: THREE.DoubleSide, defines: { STAND: 1 } });
    for (let k = 0; k < 3; k++) this.stands.push(new THREE.Mesh(cell, material));
    this.group.add(...this.stands);
    this.group.visible = false;
  }

  /** Somebody leaves the stage for a match: next time everyone comes in again. */
  rest(): void {
    env.uStage.value = 0;
    this.poses.clear();
    this.group.visible = false;
  }

  update(dt: number, now: number, cast: readonly Actor[]): THREE.PerspectiveCamera {
    this.frame++;
    const w = innerWidth;
    const h = innerHeight;
    const cam = this.camera;
    cam.aspect = w / h;
    // The picture hardly moves. What moves in it is the blood, and the germs.
    const a = 0.42 + Math.sin(now * 0.11) * 0.05;
    cam.position.copy(this.at).addScaledVector(this.dir, Math.cos(a) * DEPTH.first).addScaledVector(this.right, Math.sin(a) * DEPTH.first).addScaledVector(this.up, 1.2);
    cam.lookAt(this.at);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const ahead = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate();
    /** Units per pixel, one unit from the lens. */
    const unit = (2 * Math.tan((cam.fov * Math.PI) / 360)) / h;
    const spot = (x: number, y: number, depth: number) => cam.position.clone().addScaledVector(ahead, depth).addScaledVector(right, (x - w / 2) * unit * depth).addScaledVector(up, (h / 2 - y) * unit * depth);

    env.uTime.value = now % 3600;
    env.uStage.value = 1;
    env.uMe.value.copy(this.at);
    let stands = 0;
    const states = cast.map((c, i): GermState => {
      let p = this.poses.get(c.id);
      if (!p) this.poses.set(c.id, (p = { x: c.swims ? (c.x < w / 2 ? -c.r * 2 : w + c.r * 2) : c.x, y: c.y, r: c.swims ? c.r : 0, germ: c.germ, age: 0, frame: 0 }));
      // A new shape springs up out of the old one.
      if (p.germ !== c.germ) Object.assign(p, { germ: c.germ, r: c.r * 0.45 });
      p.frame = this.frame;
      p.age += dt;
      const ease = 1 - Math.exp(-dt * 7);
      p.x += (c.x - p.x) * ease;
      p.y += (c.y - p.y) * ease;
      p.r += (c.r - p.r) * ease;
      const depth = i === 0 ? DEPTH.first : DEPTH.others;
      const frame = BODY[c.germ];
      const size = (p.r * unit * depth) / frame.r;
      const at = spot(p.x, p.y + Math.sin(now * 0.9 + c.id * 1.7) * p.r * 0.035, depth);
      if (i === 0) env.uMe.value.copy(at);
      // From the front and a little to the side: one looks one's own germ in the eyes, and everybody else looks towards the middle.
      const side = c.id === 0 || Math.abs(c.x - w / 2) < w * 0.04 ? 1 : c.x < w / 2 ? 1 : -1;
      const yaw = yawOf(cam.position.x - at.x, cam.position.z - at.z) + side * (0.85 + Math.sin(now * 0.4 + c.id) * 0.12);
      const pitch = Math.sin(now * 0.5 + c.id) * 0.06;
      const f = lookDir(yaw, pitch);
      if (c.stands && stands < this.stands.length) {
        const m = this.stands[stands++];
        m.position.copy(spot(p.x, p.y + p.r * 1.12, depth));
        m.scale.setScalar(p.r * unit * depth * 1.12);
        m.quaternion.setFromEuler(new THREE.Euler(0.1, now * 0.12 + c.id, 0.04 * Math.sin(now * 0.6 + c.id)));
      }
      // Its attack every few seconds, and its trait now and then in between.
      const beat = c.performs ? p.age % 6.4 : 0;
      return {
        id: c.id, germ: c.germ, tint: c.tint, name: "", side: c.side, life: "alive", where: TUBE, x: at.x + f.x * frame.z * size, y: at.y + f.y * frame.z * size, z: at.z + f.z * frame.z * size, yaw, pitch, speed: 9,
        health: 100, maxHealth: 100, membrane: 0, level: 0, weapon: null, flags: beat > 4.2 && beat < 5.3 ? FLAG.trait : 0, attacks: c.performs ? Math.floor(p.age / 1.6) & 255 : 0, ray: null, size, rim: c.rim,
      };
    });
    for (const [id, p] of this.poses) if (p.frame !== this.frame) this.poses.delete(id);
    this.stands.forEach((m, i) => (m.visible = i < stands));
    this.group.visible = stands > 0;
    this.world.update(cam, TUBE, 0, () => 0, dt);
    this.germs.update(states, clamp(dt, 0, 0.1), now);
    return cam;
  }
}
