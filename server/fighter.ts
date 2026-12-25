import type { Way } from "../shared/act.ts";
import { NO_MARK } from "../shared/aim.ts";
import { newBody, type Body, type Input } from "../shared/body.ts";
import type { Carried } from "../shared/items.ts";
import type { V3 } from "../shared/math.ts";
import type { DeathCause, FighterInfo, Life } from "../shared/protocol.ts";
import { GERM, LEVEL, type Germ, type GermDef } from "../shared/rules.ts";
import type { Where } from "../shared/world.ts";
import type { BotMind } from "./bots.ts";

/** Legal life changes. See docs/design.md. Anything else is a bug and throws. */
const NEXT: Record<Life, readonly Life[]> = {
  riding: ["alive"],
  alive: ["spore", "dead"],
  spore: ["alive", "dead"],
  dead: [],
};
const HISTORY = 16;

export class Fighter {
  life: Life = "riding";
  body: Body = newBody(0, 0, 0);
  yaw = 0;
  pitch = 0;
  health: number;
  membrane = 0;
  /** Strain level, 0..5. */
  level = 0;
  weapon: Carried | null = null;
  /** Thumbs get more aim help. */
  touch = false;

  /** Inputs that arrived and have not been played yet. */
  queue: Input[] = [];
  /** Saved-up right to play inputs: one per tick, a few in reserve for network jitter. */
  budget = 0;
  idleTicks = 0;
  ack = 0;
  seenTick = 0;
  /** What is marked on this player's screen, and whether they want to get there. */
  marked = NO_MARK;
  chasing = false;

  cooldown = 0;
  attacks = 0;
  firing = false;
  /** A prion's ray: who it is on, and for how long. */
  rayOn: Fighter | null = null;
  /** People only: where to swim next to get out of a burning organ, into the last circle, or to a cell that is behind something. */
  way: Way | null = null;
  /** People only: the organ they picked on the body map, or -1. */
  goal = -1;
  rayT = 0;
  /** A drill or an injection under way: seconds left and who it is for. */
  lungeT = 0;
  lunge: { target: Fighter | null; dmg: number; cause: "attack" | "trait"; drinks: boolean } | null = null;

  traitPressed = false;
  /** Seconds until the trait is ready, and seconds it still runs. */
  traitCd = 0;
  traitT = 0;
  /** Damage soaked by an amoeba while it is wrapped up. */
  absorbed = 0;

  /** Seconds for which every white cell of the organ is after this germ. */
  hunted = 0;
  /** Seconds since it was last hurt. */
  calmT = 0;
  /** What bots and white cells have just taken from this person. It runs out by itself: see MERCY. */
  pain = 0;
  /** Until when no way is looked for to the one it is after, because there was none. */
  blindUntil = 0;
  /** Until when white cells take no notice of it: they have just lost it. */
  lostUntil = 0;
  /** Seconds since a person last had an enemy in sight. */
  aloneT = 0;
  rootedUntil = 0;
  slowedUntil = 0;
  safeUntil = 0;
  reviveT = 0;
  reviving = false;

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
    this.health = this.def.health;
  }

  get def(): GermDef {
    return GERM[this.germ];
  }
  get maxHealth(): number {
    return this.def.health + this.level * LEVEL.health;
  }
  get power(): number {
    return 1 + this.level * LEVEL.dmg;
  }
  get cloaked(): boolean {
    return this.germ === "parasite" && this.traitT > 0;
  }
  get engulfing(): boolean {
    return this.germ === "amoeba" && this.traitT > 0;
  }
  get where(): Where {
    return this.body.where;
  }

  setLife(next: Life): void {
    if (!NEXT[this.life].includes(next)) throw new Error(`Illegal life change ${this.life} -> ${next}`);
    this.life = next;
  }
  get inPlay(): boolean {
    return this.life === "riding" || this.life === "alive";
  }

  remember(tick: number): void {
    const k = (tick % HISTORY) * 3;
    this.trail[k] = this.body.x;
    this.trail[k + 1] = this.body.y;
    this.trail[k + 2] = this.body.z;
  }
  /** Where this fighter was at an earlier tick, limited to what is remembered: half a second, enough for a slow phone line. */
  at(tick: number, now: number): V3 {
    const t = Math.max(now - (HISTORY - 1), Math.min(now - 1, tick));
    const k = (t % HISTORY) * 3;
    return { x: this.trail[k], y: this.trail[k + 1], z: this.trail[k + 2] };
  }

  info(): FighterInfo {
    return { id: this.id, name: this.name, germ: this.germ, tint: this.tint, team: this.team, bot: this.mind !== null };
  }
}
