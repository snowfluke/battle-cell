import { newBody, type Body, type Input } from "../shared/body.ts";
import { emptyInventory, type Inventory } from "../shared/items.ts";
import type { DeathCause, FighterInfo, Life } from "../shared/protocol.ts";
import { TRAITS, type Germ, type Traits } from "../shared/rules.ts";
import type { BotMind } from "./bots.ts";

/** Legal life changes. See docs/design.md. Anything else is a bug and throws. */
const NEXT: Record<Life, readonly Life[]> = {
  riding: ["falling"],
  falling: ["alive"],
  alive: ["spore", "dead"],
  spore: ["alive", "dead"],
  dead: [],
};

const HISTORY = 16;

export class Fighter {
  life: Life = "riding";
  body: Body = newBody(0, 60, 0);
  yaw = 0;
  pitch = 0;
  health: number;
  membrane = 0;
  inv: Inventory = emptyInventory();
  invDirty = true;

  /** Inputs that arrived and have not been played yet. */
  queue: Input[] = [];
  /** Saved-up right to play inputs: one per tick, a few in reserve for network jitter. */
  budget = 0;
  idleTicks = 0;
  ack = 0;
  seenTick = 0;

  cooldown = 0;
  windup = 0;
  attacks = 0;
  healT = 0;
  reviveT = 0;
  reviving = false;
  infectT = 0;
  /** Index of the body cell being infected. */
  infecting: number | null = null;
  feeding = false;
  usePressed = false;
  throwPressed = false;
  traitPressed = false;
  boomerangOut = false;
  /** Seconds until the trait is ready, and seconds it still runs. */
  traitCd = 0;
  traitT = 0;
  /** Damage soaked by an amoeba while it is wrapped up. */
  absorbed = 0;
  /** 0..100: how strongly the immune system notices this germ. */
  alert = 0;
  quietT = 0;
  taggedUntil = 0;
  rootedUntil = 0;
  slowedUntil = 0;
  chargeRun = 0;

  sporeTick = 0;
  sporeHealth = 0;
  kills = 0;
  cellsKilled = 0;
  infected = 0;
  place = 0;
  lastHit: { by: number; w: DeathCause; tick: number } | null = null;
  private readonly trail = new Float32Array(HISTORY * 3);

  constructor(
    readonly id: number,
    public name: string,
    public germ: Germ,
    public tint: number,
    readonly team: number,
    public mind: BotMind | null,
  ) {
    this.health = this.traits.health;
  }

  get traits(): Traits {
    return TRAITS[this.germ];
  }
  get cloaked(): boolean {
    return this.germ === "parasite" && this.traitT > 0;
  }

  setLife(next: Life): void {
    if (!NEXT[this.life].includes(next)) throw new Error(`Illegal life change ${this.life} -> ${next}`);
    this.life = next;
  }

  get inPlay(): boolean {
    return this.life === "riding" || this.life === "falling" || this.life === "alive";
  }

  remember(tick: number): void {
    const k = (tick % HISTORY) * 3;
    this.trail[k] = this.body.x;
    this.trail[k + 1] = this.body.y;
    this.trail[k + 2] = this.body.z;
  }
  /** Where this fighter was at an earlier tick, limited to what is remembered. */
  at(tick: number, now: number): { x: number; y: number; z: number } {
    const t = Math.max(now - 10, Math.min(now - 1, tick));
    const k = (t % HISTORY) * 3;
    return { x: this.trail[k], y: this.trail[k + 1], z: this.trail[k + 2] };
  }

  info(): FighterInfo {
    return { id: this.id, name: this.name, germ: this.germ, tint: this.tint, team: this.team, bot: this.mind !== null };
  }
}
