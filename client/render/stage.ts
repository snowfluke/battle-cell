import type { PerspectiveCamera, Scene } from "three";
import { getBody } from "../../shared/human.ts";
import { hypot } from "../../shared/math.ts";
import { FLAG } from "../../shared/protocol.ts";
import type { Germ } from "../../shared/rules.ts";
import { BodyView } from "./body-view.ts";
import { GermView, type Relation } from "./germ-view.ts";
import { shared } from "./materials.ts";
import type { Models } from "./models.ts";
import { Things } from "./things.ts";

export interface Guest {
  id: number;
  name: string;
  germ: Germ;
  tint: number;
  relation: Relation;
}
/** An open patch with a clear view of it and scenery behind. */
const SPOT = { x: 0, z: 0 };

const NONE: ReadonlySet<number> = new Set();

/** The tissue behind the menu and lobby, with everyone in the room standing on it. */
export class Stage {
  private readonly view: BodyView;
  private readonly things: Things;
  private readonly germs = new Map<number, { view: GermView; key: string }>();
  private guests: Guest[] = [];

  constructor(
    private readonly scene: Scene,
    private readonly models: Models,
    detail: "low" | "high",
  ) {
    const arena = getBody();
    this.view = new BodyView(scene, arena, models, detail);
    this.things = new Things(scene, arena, models);
  }
  dispose(): void {
    this.setGuests([]);
    this.view.dispose();
    this.things.dispose();
  }

  setGuests(guests: Guest[]): void {
    this.guests = guests.slice(0, 12);
    const keep = new Set(this.guests.map((g) => g.id));
    for (const [id, b] of this.germs) {
      if (keep.has(id)) continue;
      this.scene.remove(b.view.root);
      b.view.dispose();
      this.germs.delete(id);
    }
    for (const g of this.guests) {
      const key = `${g.germ}${g.tint}${g.name}${g.relation}`;
      const old = this.germs.get(g.id);
      if (old?.key === key) continue;
      if (old) {
        this.scene.remove(old.view.root);
        old.view.dispose();
      }
      const view = new GermView(this.models, { id: g.id, name: g.name, germ: g.germ, tint: g.tint, team: 0, bot: false }, g.relation);
      this.scene.add(view.root);
      this.germs.set(g.id, { view, key });
    }
  }
  wave(): void {
    for (const b of this.germs.values()) b.view.startSwing("bare");
  }

  /** `covered` is how many pixels of the left and the bottom are under panels; the scene centres in the rest. */
  update(camera: PerspectiveCamera, dt: number, t: number, covered: { left: number; bottom: number }): void {
    const { arena } = this.view;
    const portrait = innerHeight > innerWidth;
    const y0 = arena.groundAt(SPOT.x, SPOT.z);
    const crowd = this.guests.length > 1;
    const sway = Math.sin(t * 0.17) * 0.22;
    const dist = crowd ? 9.5 : portrait ? 6.6 : 5;
    const a = 0.35 + sway;
    camera.position.set(SPOT.x + Math.sin(a) * dist, y0 + (crowd ? 3.1 : 1.75), SPOT.z + Math.cos(a) * dist);
    camera.position.y = Math.max(camera.position.y, arena.groundAt(camera.position.x, camera.position.z) + 0.7);
    camera.setViewOffset(innerWidth, innerHeight, -covered.left / 2, covered.bottom / 2, innerWidth, innerHeight);
    const right = { x: Math.cos(a), z: -Math.sin(a) };
    const shift = portrait || crowd ? 0 : 0.9;
    camera.lookAt(SPOT.x - right.x * shift, y0 + (portrait ? 1.15 : crowd ? 0.7 : 0.85), SPOT.z - right.z * shift);

    camera.updateMatrixWorld();
    shared.uSubject.value.set(SPOT.x, y0 + 1, SPOT.z).applyMatrix4(camera.matrixWorldInverse);

    const feet: { x: number; y: number; z: number }[] = [];
    this.guests.forEach((g, i) => {
      const b = this.germs.get(g.id);
      if (!b) return;
      const row = Math.floor((i + 1) / 2);
      const x = SPOT.x + right.x * row * 2.1 * (i % 2 ? 1 : -1) - Math.sin(a) * row * 0.7;
      const z = SPOT.z + right.z * row * 2.1 * (i % 2 ? 1 : -1) - Math.cos(a) * row * 0.7;
      const y = arena.groundAt(x, z);
      const pose = {
        x, y, z, yaw: Math.atan2(-(camera.position.x - x), -(camera.position.z - z)) + 0.35 * Math.sin(t * 0.4 + g.id), pitch: 0.12, health: 78 + Math.sin(t) * 6,
        most: 100, membrane: 0, weapon: "bare" as const, flags: FLAG.grounded, attacks: 0, life: "alive" as const,
      };
      b.view.update(pose, dt, t, hypot(camera.position.x - x, camera.position.z - z));
      feet.push(pose);
    });
    this.view.update(dt, { x: 0, z: 0, r: 400 }, { x: 0, z: 0, r: 400 });
    this.things.update({ loot: [], shots: [], spores: [], cells: [], infected: NONE, drills: [], feet, t, tick: 0, camX: camera.position.x, camZ: camera.position.z });
  }
}
