import { canSee, offAxis, pickTarget, type Target } from "./aim.ts";
import { BTN } from "./body.ts";
import type { Keys, Way } from "./act.ts";
import { clamp, gap, pitchOf, yawOf, type V3 } from "./math.ts";
import { TISSUE, type Space, type Where } from "./world.ts";

/**
 * Whom the player's germ goes for. One click is enough: the germ swims there, round whatever is in between, and fights until it is decided.
 * The game and the made-up beginners in scripts/ both use this, so what is measured is what is played.
 */
export interface Candidate extends Target {
  /** What goes to the server: see `cellMark` in aim.ts. */
  mark: number;
  germ: number | null;
  immune: number | null;
  /** It has just left the needle, and nothing can hurt it for a moment. One can go there already. */
  safe?: boolean;
}
export interface Marked extends Candidate {
  /** An attack would hit it from here, now. */
  reached: boolean;
}
/** What the player sees and does at this moment. */
export interface Look {
  space: Space;
  from: V3 & { where: Where };
  /** The lens. */
  eye: V3;
  yaw: number;
  pitch: number;
  /** How far the attack reaches, and how far off the crosshair somebody may be. */
  range: number;
  cone: number;
  list: readonly Candidate[];
  /** The germ that has hurt the player a moment ago. */
  hurtBy: number | null;
  /** The attack button is down. */
  held: boolean;
  /** How far the view was swung just now, in radians. */
  flick: number;
  /** Seconds. */
  now: number;
}

export const FIGHT = {
  /** A swing of the view this wide lets go of somebody, and for so many seconds nobody else is picked. */ flick: 0.35, letGo: 0.45,
  /** Units at which somebody in the open can be marked, in reach or not, and at which one can that only shows through something. */ sight: 48, through: 58,
  /** How far off the crosshair the screen ends, in radians, about. */ screen: 0.7,
  /** Let go of within so many seconds, a press was a click: the germ goes on by itself. Held for longer, it stops when the button comes up. */ click: 0.3,
  /** Seconds it stays on somebody out of sight, and the units at which it gives up. */ lost: 8, away: 74,
  /** Share of the reach at which it keeps its distance, and the nearest and furthest that may be. On top of each other nobody sees anything. */ keep: 0.45, near: 6, far: 15,
} as const;

export class Fight {
  /** Whom the germ is at, or else who is under the crosshair. */
  marked: Marked | null = null;
  private lock: { mark: number; seen: number; /** It had its coat on when it was picked. */ faint: boolean } | null = null;
  /** The player has let go while the button was still down. Nobody else is picked until it has come up. */
  private freed = false;
  /** Whoever the germ is at is in plain sight of it. */
  private plain = false;
  private pressedAt: number | null = null;
  private letGoUntil = 0;
  private range = 0;

  /** The germ is at somebody. */
  get on(): boolean {
    return this.lock !== null;
  }
  stop(): void {
    this.lock = null;
    this.freed = true;
  }

  /** Every frame. True when somebody has just been picked. */
  look(s: Look): boolean {
    const { from, eye, yaw, pitch, range, list, now, space } = s;
    this.range = range;
    const pick = (among: readonly Candidate[], reach: number) => pickTarget(from, eye, yaw, pitch, reach, s.cone, among, space);
    const germs = list.filter((x) => x.germ !== null);
    const whites = list.filter((x) => x.germ === null);
    // Whoever can be hit from here comes first, then whoever can be swum to in a straight line, then one that only shows through something. Germs before white cells.
    const under = now < this.letGoUntil ? null : (pick(germs, range) ?? pick(germs, FIGHT.sight) ?? pick(whites, range) ?? this.through(s) ?? pick(whites, FIGHT.sight));
    const before = this.lock;
    if (s.held && this.pressedAt === null) {
      this.pressedAt = now;
      // Nobody under the crosshair: then whoever has just hurt the player, or else somebody near. A click never does nothing while there is an enemy.
      const t = under ?? list.find((x) => x.germ !== null && x.germ === s.hurtBy && gap(x, from) < FIGHT.through) ?? this.somebody(s);
      this.lock = t ? { mark: t.mark, seen: now, faint: t.faint === true } : null;
    } else if (!s.held && this.pressedAt !== null) {
      if (now - this.pressedAt > FIGHT.click) this.lock = null;
      this.pressedAt = null;
    } else if (!this.lock && s.held && !this.freed && under && !under.faint && now - (this.pressedAt ?? now) > FIGHT.click) this.lock = { mark: under.mark, seen: now, faint: false }; // still held: on to the next one
    if (!s.held) this.freed = false;

    let t = this.lock ? list.find((x) => x.mark === this.lock?.mark) : undefined;
    this.plain = t !== undefined && canSee(from, t, space);
    if (this.lock) {
      if (this.plain) this.lock.seen = now;
      if (this.lock === before && s.flick > FIGHT.flick) {
        this.lock = null;
        this.letGoUntil = now + FIGHT.letGo;
      } else if (!t || (t.faint && !this.lock.faint) || gap(t, from) > FIGHT.away || now - this.lock.seen > FIGHT.lost) this.lock = null; // dead, or gone, or in its coat by now
      if (!this.lock) t = undefined;
    }
    const m = t ?? under;
    this.marked = m && { ...m, reached: !m.safe && gap(m, from) - m.r <= range && (t ? this.plain : canSee(from, m, space)) };
    return this.lock !== null && this.lock !== before;
  }
  /** Whoever is nearest to the crosshair on the screen, or else nearest to the player. */
  private somebody(s: Look): Candidate | null {
    const cost = (t: Candidate) => {
      const off = offAxis(s.eye, s.yaw, s.pitch, t);
      return off < FIGHT.screen ? off : 10 + gap(t, s.from);
    };
    return s.list.filter((t) => t.germ !== null && !t.faint && gap(t, s.from) < FIGHT.through).sort((a, b) => cost(a) - cost(b))[0] ?? null;
  }
  /** Somebody who only shows through whatever is in between. */
  private through(s: Look): Candidate | null {
    let best: Candidate | null = null;
    let least = s.cone * 0.55;
    for (const t of s.list) {
      if (t.germ === null || t.faint || gap(t, s.from) > FIGHT.through) continue;
      const off = offAxis(s.eye, s.yaw, s.pitch, t);
      if (off < least) [best, least] = [t, off];
    }
    return best;
  }

  /**
   * The player's keys while the germ is at somebody. It swims to them by itself until they are well within reach, and no nearer. "Ahead" means the same.
   * Whoever swims aside or back circles them, or gets away. `way`: what the server has found round whatever is in between.
   */
  steer(keys: Keys, b: V3 & { where: Where }, way: Way | null, space: Space): Keys {
    const t = this.marked;
    if (!this.lock || !t || Math.abs(keys.mx) > 0.4 || keys.mz < -0.2 || (keys.buttons & (BTN.up | BTN.down)) !== 0) return keys;
    if (this.plain && gap(t, b) - t.r < clamp(this.range * FIGHT.keep, FIGHT.near, FIGHT.far)) return { ...keys, mz: 0 };
    const round = !this.plain && way?.to === "foe" ? way : null;
    const to = round ?? t;
    // The way may lead through a cell or a vessel.
    const door = round && (b.where !== TISSUE || (gap(b, round) < 5 && space.world.tube(round.x, round.y, round.z) < 0)) ? BTN.act : 0;
    return { mx: 0, mz: 1, yaw: yawOf(to.x - b.x, to.z - b.z), pitch: pitchOf(to.x - b.x, to.y - b.y, to.z - b.z), buttons: keys.buttons | door | (this.plain ? 0 : BTN.chase) };
  }
}
