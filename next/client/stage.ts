import * as THREE from "three";
import { ORGANS, TUBE, type Space } from "../shared/world.ts";
import type { Germ } from "../shared/rules.ts";
import type { GermsView } from "./render/germs-view.ts";
import { env } from "./render/shaders.ts";
import type { WorldView } from "./render/world-view.ts";
import type { GermState, Side } from "./state.ts";

export interface Guest {
  id: number;
  name: string;
  germ: Germ;
  tint: number;
  side: Side;
}

/** The picture behind the menu and the lobby: your germs in a real vein of the map, holding still while the blood goes by. */
export class MenuScene {
  private guests: Guest[] = [];
  private readonly at = new THREE.Vector3();
  private readonly dir = new THREE.Vector3(0, 0, -1);
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.25, 900);
  private turn = 0;

  constructor(space: Space, private readonly world: WorldView, private readonly germs: GermsView) {
    // The widest straight stretch of vein in the skin.
    const skin = ORGANS.indexOf("skin");
    const veins = space.world.data.tubes.filter((t) => t.organ === skin && t.kind === "vein" && t.speed < 60);
    const t = veins.sort((a, b) => b.pts[3] * Math.min(60, b.pts.length) - a.pts[3] * Math.min(60, a.pts.length))[0];
    const i = Math.floor(t.pts.length / 8) * 4;
    this.at.set(t.pts[i], t.pts[i + 1], t.pts[i + 2]);
    this.dir.set(t.pts[i + 4] - t.pts[i], t.pts[i + 5] - t.pts[i + 1], t.pts[i + 6] - t.pts[i + 2]).normalize();
    this.right.crossVectors(this.dir, this.up).normalize();
    void world.load("skin");
  }

  setGuests(list: Guest[]): void {
    this.guests = list;
  }

  /** `covered` is the part of the screen a panel hides, in CSS pixels. The germs stay in the middle of what is left. */
  update(dt: number, now: number, covered: { left: number; bottom: number }): THREE.PerspectiveCamera {
    this.turn += dt;
    const w = innerWidth;
    const h = innerHeight;
    const cam = this.camera;
    const free = { w: w - covered.left, h: h - covered.bottom };
    cam.aspect = w / h;
    cam.setViewOffset(w, h, -covered.left / 2, covered.bottom / 2, w, h);
    // Close enough to fill the free part, whatever its shape.
    const n = Math.min(this.guests.length, 8);
    const wide = n > 1 ? 3.4 * Math.min(n, 4) : 4.2;
    const tall = n > 4 ? 7.4 : 4.4;
    const t = Math.tan((cam.fov * Math.PI) / 360);
    const dist = Math.max(tall / (2 * t * (free.h / h)), wide / (2 * t * cam.aspect * (free.w / w)));
    const a = Math.sin(this.turn * 0.22) * 0.55 + 0.35;
    // From the front and a little to the side: you look your own germ in the eyes.
    cam.position.copy(this.at).addScaledVector(this.dir, Math.cos(a) * dist).addScaledVector(this.right, Math.sin(a) * dist).addScaledVector(this.up, dist * 0.12);
    cam.lookAt(this.at);
    cam.updateProjectionMatrix();
    env.uTime.value = now % 3600;
    env.uMe.value.copy(this.at);
    this.world.update(cam, TUBE, 0, () => 0, dt);
    const yaw = Math.atan2(-this.dir.x, -this.dir.z);
    const states: GermState[] = this.guests.slice(0, 8).map((g, i) => {
      const row = Math.floor(i / 4);
      const col = (i % 4) - (Math.min(n - row * 4, 4) - 1) / 2;
      const p = this.at.clone().addScaledVector(this.right, col * 3.3).addScaledVector(this.up, (n > 4 ? 1.6 - row * 3.2 : 0) + Math.sin(now * 0.9 + i * 1.7) * 0.18);
      return {
        id: g.id, germ: g.germ, tint: g.tint, name: g.name, side: g.side, life: "alive", where: TUBE, x: p.x, y: p.y, z: p.z, yaw: yaw + Math.sin(now * 0.4 + i) * 0.18, pitch: Math.sin(now * 0.5 + i) * 0.08, speed: 9,
        health: 100, maxHealth: 100, membrane: 0, level: 2, weapon: null, flags: 0, attacks: 0, ray: null,
      };
    });
    this.germs.update(states, dt, now);
    return cam;
  }
}
