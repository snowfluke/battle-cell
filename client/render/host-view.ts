import { Mesh, type Scene } from "three";
import type { Arena } from "../../shared/arena.ts";
import { clamp, dcos, dsin, hypot, smooth } from "../../shared/math.ts";
import type { NeedleEvent } from "../../shared/protocol.ts";
import { NEEDLE, TICK_HZ } from "../../shared/rules.ts";
import { propMaterial, type GroundUniforms } from "./materials.ts";
import type { Models } from "./models.ts";

/** Seconds the needle takes to come down, and how long it stays in. */
const FALL = 0.34;
const STAY = 0.75;
const LIFT = 0.8;

/** The giant things: the mosquito everyone rides in on, and the doctor's needle. */
export class HostView {
  private readonly material = propMaterial();
  private readonly needleMesh: Mesh;
  private readonly mosquito: Mesh;
  private needle: NeedleEvent | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly arena: Arena,
    models: Models,
    private readonly ground: GroundUniforms,
    private readonly rideTurn: number,
  ) {
    this.needleMesh = new Mesh(models.geometry("needle"), this.material);
    this.needleMesh.visible = false;
    this.needleMesh.rotation.set(0.09, 0.6, -0.12);
    this.mosquito = new Mesh(models.geometry("mosquito"), this.material);
    scene.add(this.needleMesh, this.mosquito);
  }

  dispose(): void {
    this.scene.remove(this.needleMesh, this.mosquito);
    this.material.dispose();
  }
  start(n: NeedleEvent): void {
    this.needle = n;
  }
  /** Where not to stand, or null. */
  get danger(): NeedleEvent | null {
    return this.needle;
  }

  /** Returns how hard the ground shakes near a point, 0 to 1. */
  update(tick: number, x: number, z: number): number {
    this.updateRide(tick);
    const n = this.needle;
    if (!n) return 0;
    const since = (tick - n.hitTick) / TICK_HZ;
    if (since > NEEDLE.drugSeconds) {
      this.needle = null;
      this.needleMesh.visible = false;
      this.ground.uNeedle.value.w = 0;
      return 0;
    }
    const warn = since < 0 ? clamp(1 + since / NEEDLE.warn, 0.02, 1) : 1.001 + clamp(Math.min(since, NEEDLE.drugSeconds - since), 0, 1);
    this.ground.uNeedle.value.set(n.x, n.z, NEEDLE.radius, warn);
    this.needleMesh.visible = since > -FALL && since < STAY + LIFT;
    const up = since < 0 ? smooth(clamp(-since / FALL, 0, 1)) : smooth(clamp((since - STAY) / LIFT, 0, 1));
    this.needleMesh.position.set(n.x, this.arena.groundAt(n.x, n.z) - 2.4 + up * 130, n.z);
    const near = clamp(1.25 - hypot(n.x - x, n.z - z) / 60, 0, 1);
    return since > -0.05 && since < 0.35 ? near : since < 0 ? near * 0.1 : 0;
  }

  private updateRide(tick: number): void {
    const { spec } = this.arena;
    const u = tick / (spec.rideSeconds * TICK_HZ);
    this.mosquito.visible = u < 1.3;
    if (!this.mosquito.visible) return;
    const p = spec.ride(u, this.rideTurn);
    const over = Math.max(0, u - 1);
    this.mosquito.position.set(p.x, p.y - 0.05 + dsin(tick * 0.08) * 0.12 + over * 120, p.z);
    this.mosquito.rotation.set(dsin(tick * 0.05) * 0.02, p.yaw, dcos(tick * 0.043) * 0.03);
  }
}
