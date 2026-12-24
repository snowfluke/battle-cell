import { HALF } from "../shared/arena.ts";
import { clamp, hypot, pick, type Rng } from "../shared/math.ts";
import { feverAt, type FeverState, type GameEvent, type NeedleEvent } from "../shared/protocol.ts";
import { DT, FEVER_PHASES, FEVER_START_R, HEAT_MAX, HEAT_N, NEEDLE, PATIENT_LINES, TICK_HZ } from "../shared/rules.ts";
import type { Nav } from "./nav.ts";

const CELL = (HALF * 2) / HEAT_N;
const REST_SECONDS = 12;
/** The doctor also treats a patient who only feels a little unwell, just less often. */
const CHECKUP_SECONDS = 40;

/** The patient's reaction: inflammation where germs are busy, the needle, and the fever closing in. */
export class Fever {
  readonly heat = new Float32Array(HEAT_N * HEAT_N);
  needle: NeedleEvent | null = null;
  state: FeverState;
  private readonly pricked = new Set<number>();
  private restUntil: number;
  private checkupAt: number;

  constructor(
    private readonly nav: Nav,
    private readonly rng: Rng,
    startTick: number,
    private readonly emit: (e: GameEvent) => void,
  ) {
    this.restUntil = startTick + 18 * TICK_HZ;
    this.checkupAt = startTick + 36 * TICK_HZ;
    this.state = this.next(-1, { x: 0, z: 0, r: FEVER_START_R }, startTick);
  }

  private index(x: number, z: number): number {
    return clamp(Math.floor((z + HALF) / CELL), 0, HEAT_N - 1) * HEAT_N + clamp(Math.floor((x + HALF) / CELL), 0, HEAT_N - 1);
  }
  add(x: number, z: number, amount: number): void {
    const k = this.index(x, z);
    this.heat[k] = Math.min(HEAT_MAX * 1.2, this.heat[k] + amount);
  }
  /** The most inflamed spot, for the doctor and for immune cells looking for work. */
  hottest(): { x: number; z: number; heat: number } {
    let hot = 0;
    for (let k = 1; k < this.heat.length; k++) if (this.heat[k] > this.heat[hot]) hot = k;
    return { x: ((hot % HEAT_N) + 0.5) * CELL - HALF, z: (Math.floor(hot / HEAT_N) + 0.5) * CELL - HALF, heat: this.heat[hot] };
  }

  update(tick: number): void {
    for (let k = 0; k < this.heat.length; k++) this.heat[k] = Math.max(0, this.heat[k] - (0.6 + this.heat[k] * 0.022) * DT);
    if (tick % TICK_HZ === 0) this.emit({ e: "heat", cells: Array.from(this.heat, (v) => Math.round(v)) });
    if (this.needle && tick > this.needle.hitTick + NEEDLE.drugSeconds * TICK_HZ) this.needle = null;
    if (!this.needle && tick >= this.restUntil) {
      const hot = this.hottest();
      if (hot.heat >= HEAT_MAX || (tick >= this.checkupAt && hot.heat > 4)) this.prick(tick, hot);
    }
    if (tick >= this.state.endTick && this.state.phase < FEVER_PHASES.length - 1) {
      this.state = this.next(this.state.phase, feverAt(this.state, tick), tick);
      this.emit({ e: "fever", fever: this.state });
    }
  }

  private prick(tick: number, hot: { x: number; z: number }): void {
    const spot = this.nav.randomIn(this.rng, hot.x + (this.rng() - 0.5) * 6, hot.z + (this.rng() - 0.5) * 6, 5) ?? hot;
    this.pricked.clear();
    this.needle = { e: "needle", hitTick: tick + Math.round(NEEDLE.warn * TICK_HZ), x: spot.x, z: spot.z };
    this.emit(this.needle);
    this.emit({ e: "say", text: pick(this.rng, PATIENT_LINES) });
    for (let k = 0; k < this.heat.length; k++) {
      const x = ((k % HEAT_N) + 0.5) * CELL - HALF;
      const z = (Math.floor(k / HEAT_N) + 0.5) * CELL - HALF;
      if (hypot(x - spot.x, z - spot.z) < NEEDLE.radius * 2) this.heat[k] *= 0.15;
    }
    this.restUntil = this.needle.hitTick + REST_SECONDS * TICK_HZ;
    this.checkupAt = this.needle.hitTick + CHECKUP_SECONDS * TICK_HZ;
  }

  /** "prick" once when the needle lands on someone, then "drug" for as long as they stand in the medicine. */
  needleOn(tick: number, id: number, x: number, z: number): "prick" | "drug" | null {
    const n = this.needle;
    if (!n || tick < n.hitTick || hypot(x - n.x, z - n.z) > NEEDLE.radius) return null;
    if (tick < n.hitTick + 6 && !this.pricked.has(id)) {
      this.pricked.add(id);
      return "prick";
    }
    return tick >= n.hitTick + 6 ? "drug" : null;
  }
  /** True while standing here is a bad idea. */
  needleNear(x: number, z: number, margin: number): boolean {
    return this.needle !== null && hypot(x - this.needle.x, z - this.needle.z) < NEEDLE.radius + margin;
  }

  private next(phase: number, from: { x: number; z: number; r: number }, tick: number): FeverState {
    const n = phase + 1;
    const rule = FEVER_PHASES[n];
    const spot = this.nav.randomIn(this.rng, from.x, from.z, Math.min(95, Math.max(0, from.r - rule.r))) ?? from;
    const startTick = tick + rule.wait * TICK_HZ;
    return { phase: n, startTick, endTick: startTick + rule.shrink * TICK_HZ, x0: from.x, z0: from.z, r0: from.r, x1: spot.x, z1: spot.z, r1: rule.r };
  }
}
