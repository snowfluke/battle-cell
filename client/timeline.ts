import { angleDelta, lerp, type V3 } from "../shared/math.ts";
import type { FighterSnap, ImmuneSnap, ShotSnap, Snapshot } from "../shared/protocol.ts";
import { TICK_HZ } from "../shared/rules.ts";
import { OPEN, type Space, type Where } from "../shared/land.ts";

/** Others are drawn this many ticks in the past, so there is always a snapshot on either side to blend between. */
const BEHIND = 4;
const KEEP = 14;
/** Further than anything can move between two snapshots: it was somewhere else, so do not slide it across the screen. */
const JUMP = 26;

const flow: V3 = { x: 0, y: 0, z: 0 };

/** The last few snapshots and the server's clock as this client sees it. */
export class Timeline {
  private readonly snaps: Snapshot[] = [];
  /** The server's tick right now, estimated. */
  clock = 0;
  private started = false;

  constructor(private readonly space: Space) {}

  get latest(): Snapshot | null {
    return this.snaps[this.snaps.length - 1] ?? null;
  }
  /** The tick on screen. Sent along with attacks, so a hit counts where it was seen. */
  get shown(): number {
    return Math.max(0, Math.round(this.clock - BEHIND));
  }

  push(s: Snapshot): void {
    const last = this.latest;
    if (last && s.tick <= last.tick) return;
    const ahead = s.tick - this.clock;
    if (!this.started || Math.abs(ahead) > 20) {
      this.clock = s.tick;
      this.snaps.length = 0;
      this.started = true;
    } else {
      // Snapshots can only be late, never early, so the early ones tell the time.
      this.clock += ahead * (ahead > 0 ? 0.3 : 0.03);
    }
    this.snaps.push(s);
    if (this.snaps.length > KEEP) this.snaps.shift();
  }
  advance(dt: number): void {
    if (this.started) this.clock += dt * TICK_HZ;
  }

  /** The two snapshots around the shown moment, and how far between them it lies. */
  private pair(): { a: Snapshot; b: Snapshot; k: number } | null {
    const t = this.clock - BEHIND;
    const n = this.snaps.length;
    if (n === 0) return null;
    for (let i = n - 1; i > 0; i--) {
      const a = this.snaps[i - 1];
      const b = this.snaps[i];
      if (a.tick <= t) return { a, b, k: Math.min(1.5, (t - a.tick) / (b.tick - a.tick)) };
    }
    return { a: this.snaps[0], b: this.snaps[0], k: 0 };
  }

  /** Blood keeps running while the picture is a moment old: carry things along, or a whole river would seem to lag behind the player. */
  private carry(p: V3, where: Where): V3 {
    // High over it, on the way down, a river carries nobody.
    if (where !== OPEN || !this.space.drifts(p) || p.y > this.space.land.floor(p.x, p.z) + 3) return p;
    const steps = 3;
    const h = BEHIND / TICK_HZ / steps;
    for (let i = 0; i < steps; i++) {
      this.space.flow(p, flow);
      p.x += flow.x * h;
      p.z += flow.z * h;
    }
    return p;
  }

  private blend<T extends V3 & { id: number; where: Where }>(pick: (s: Snapshot) => T[], mix: (a: T, b: T, k: number, p: V3) => T): T[] {
    const at = this.pair();
    if (!at) return [];
    const before = new Map(pick(at.a).map((x) => [x.id, x]));
    return pick(at.b).map((b) => {
      const a = before.get(b.id) ?? b;
      const far = Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) > JUMP;
      const k = far ? 1 : at.k;
      return mix(a, b, k, this.carry({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k) }, k > 0.5 ? b.where : a.where));
    });
  }
  fighters(): FighterSnap[] {
    return this.blend((s) => s.fighters, (a, b, k, p) => ({ ...(k > 0.5 ? b : a), ...p, yaw: a.yaw + angleDelta(a.yaw, b.yaw) * k, pitch: lerp(a.pitch, b.pitch, k), attacks: b.attacks, health: b.health }));
  }
  immune(): ImmuneSnap[] {
    return this.blend((s) => s.immune, (a, b, k, p) => ({ ...(k > 0.5 ? b : a), ...p, yaw: a.yaw + angleDelta(a.yaw, b.yaw) * k }));
  }
  shots(): (ShotSnap & { dir: V3 })[] {
    return this.blend<ShotSnap & { dir: V3 }>((s) => s.shots as (ShotSnap & { dir: V3 })[], (a, b, _k, p) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      return { ...b, ...p, dir: l > 0.01 ? { x: dx / l, y: dy / l, z: dz / l } : { x: 0, y: 0, z: -1 } };
    });
  }
}
