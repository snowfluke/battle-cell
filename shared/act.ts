import { BODY_R, BTN, runKeys, type Body } from "./body.ts";
import { OPEN, type Space, type Where } from "./land.ts";
import { gap, len3, lookDir, type V3 } from "./math.ts";
import { Route, along, type Ways } from "./ways.ts";

/**
 * The one action button. It always says what it does right now, and then the germ does it by itself while the player looks around and shoots.
 * The game and the made-up beginners in scripts/ both use this, so what is measured is what is played.
 */
export type Act =
  /** Into a cell, which infects it. */
  | { do: "enter"; cell: number; at: V3 }
  /** Out of the cell, on the side the player looks to. */
  | { do: "out" }
  /** Into the circle, before the fever comes. */
  | { do: "run"; at: { x: number; z: number } }
  /** To a teammate's spore, and to stay there until it wakes. */
  | { do: "wake"; id: number; at: V3 };

/** What a player holds down, and where they look. */
export interface Keys {
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  buttons: number;
}

/** What the button has to know. */
export interface Scene {
  space: Space;
  p: V3;
  where: Where;
  /** Where the player sees all this from: the lens. */
  eye: V3;
  yaw: number;
  pitch: number;
  /** Cells with an enemy in them. */
  taken: ReadonlySet<number>;
  /** Cells a killer T cell is putting down, with whoever is in them. */
  doomed: ReadonlySet<number>;
  /** The cell the germ one is fighting has gone into, or -1. */
  refuge: number;
  /** Teammates who can be woken. */
  spores: readonly (V3 & { id: number; where: Where })[];
  /** Hunted or nearly dead: a cell is to hide in, so not one with an enemy in it. */
  hiding: boolean;
  /** White cells that are awake, with their size: nobody hides behind one. */
  threats: readonly { x: number; z: number; r: number }[];
  /** Whether a spot lies in the fire. A cell there is no shelter. */
  burns: (x: number, z: number) => boolean;
  /** For somebody outside of the circle who has to go now: the corners of the way into it. */
  way: readonly { x: number; z: number }[] | null;
}

/** How far away a cell may be, from its surface, and how far one to hide in: anybody is faster than a white cell, and "Get away" without a word of where to is no help. */
const SIGHT = 60;
const REFUGE = 95;
/** A way may be this many times as long as the straight line. */
const DETOUR = 2.4;
/** Ticks for which what is known about the way to a cell stays true enough. */
const REMEMBER = 60;
/** Ticks between two looks at what there is to do. */
const LOOK = 3;
/** Looks for which something new has to stay before the button says so. It must not change under a thumb. */
const STEADY = 3;
/** Ticks after the button has changed in which a press still means what it said before. */
const LATE = 8;
/** Ticks of steering somewhere else that end it. */
const AGAINST = 9;
/** Ticks in which a step may be taken back by the server: two thirds of a second. */
const TAKEN_BACK = 20;
/** Ticks without getting nearer after which it gives up. */
const STUCK = 60;
/** Half the height of the picture, and a bit more than half its width, as angles from its middle. */
const ON_SCREEN = 0.62;

/** How near a straight way from a to b passes by something. Infinity where it leads away from it. */
function passes(a: { x: number; z: number }, b: { x: number; z: number }, t: { x: number; z: number }): number {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const k = Math.min(1, ((t.x - a.x) * dx + (t.z - a.z) * dz) / (dx * dx + dz * dz || 1));
  return k <= 0 ? Infinity : Math.hypot(a.x + dx * k - t.x, a.z + dz * k - t.z);
}
const same = (a: Act | null, b: Act | null): boolean => a === b || (a !== null && b !== null && a.do === b.do && (a.do !== "enter" || a.cell === (b as typeof a).cell));

/** Holds what the button offers and what the germ is doing by itself. One per player. */
export class Pilot {
  offer: Act | null = null;
  /** What it offered until it changed, and the tick at which it did. */
  private before: Act | null = null;
  private changed = 0;
  going: Act | null = null;
  private readonly route: Route;
  private ticks = 0;
  private since = 0;
  /** The step it has just finished, and where from. */
  private done: { act: Act; from: Where; at: number } | null = null;
  /** How near it has come to where it is going. */
  private least = Infinity;
  /** Ticks in which the player has steered somewhere else. */
  private against = 0;
  private fresh = 0;
  private wasIn: Where = OPEN;
  /** Cells looked at, whether there is a way to them that is worth it, and when that was found out. */
  private readonly ways_ = new Map<number, { ok: boolean; at: number }>();
  constructor(private readonly ways: Ways) {
    this.route = new Route(ways);
  }

  /** The button. Whatever it began goes on when it is pressed again: people press it twice, and more often when they are afraid. */
  press(): void {
    if (this.going) return;
    const act = this.before && this.ticks - this.changed < LATE ? this.before : this.offer;
    if (act) this.begin(act);
  }
  private begin(act: Act): void {
    this.done = null;
    this.going = act;
    this.since = this.against = 0;
    this.least = Infinity;
    this.before = null;
    this.route.clear();
  }
  /** The player has something else in mind. */
  stopIt(): void {
    this.going = this.done = null;
  }
  /** The player goes for somebody. What was only for food ends there; the way out of a cell does not. */
  letGo(): void {
    this.done = null;
    if (this.going?.do !== "out") this.going = null;
  }

  /**
   * One tick of the player's keys and the pilot's, made into one. `led` tells whether the germ goes somewhere by itself. Whoever steers aside or back meanwhile
   * has thought better of it.
   */
  drive(s: Scene, b: Body, keys: Keys): Keys & { led: boolean } {
    if (keys.buttons & (BTN.dash | BTN.jump)) this.done = null;
    const lead = this.step(s, b);
    const own = Math.abs(keys.mx) > 0.5 || keys.mz < -0.35;
    this.against = own && this.going ? this.against + 1 : 0;
    if (this.against > AGAINST) this.stopIt();
    if (!lead || own) return { ...keys, led: false };
    return { ...keys, ...runKeys(lead.x, lead.z, keys.yaw), buttons: keys.buttons | lead.buttons, led: true };
  }

  /** Which way to run and what to press, or null when the player runs alone. */
  private step(s: Scene, b: Body): { x: number; z: number; buttons: number } | null {
    const moved = this.wasIn !== s.where;
    this.ticks++;
    this.since++;
    // What was begun outside is over inside. With a poor line the server may take a step back that the page has already shown: then it goes on.
    const { done } = this;
    if (moved && !this.going && done && s.where === done.from && this.ticks - done.at < TAKEN_BACK && !(done.act.do === "enter" && s.space.burst[done.act.cell])) this.begin(done.act);
    else if (moved && this.going) {
      this.done = { act: this.going, from: this.wasIn, at: this.ticks };
      this.going = null;
    }
    this.wasIn = s.where;
    if (moved || this.ticks % LOOK === 0) this.look(s, moved);
    const act = this.going;
    if (!act) return null;
    const doing = this.carryOut(s, b, act);
    // Along the way that is left, where there is one: the straight line does not get shorter for whoever has to go round something first.
    const far = act.do === "out" ? 0 : act.do === "run" ? along(b, s.way ?? [], 0).length : this.route.length(b) || gap(b, act.at);
    if (far < this.least - 0.5) [this.least, this.since] = [far, 0];
    if (!doing || (act.do !== "wake" && this.since > STUCK)) this.going = null;
    return doing;
  }

  private look(s: Scene, moved: boolean): void {
    const next = this.find(s);
    const gone = this.offer === null || (this.offer.do === "enter" && (s.space.burst[this.offer.cell] === 1 || s.doomed.has(this.offer.cell)));
    if (moved || gone || same(this.offer, next) || ++this.fresh >= STEADY) {
      this.fresh = 0;
      if (moved || gone) this.before = null;
      else if (this.offer?.do !== next?.do) {
        this.before = this.offer;
        this.changed = this.ticks;
      }
      this.offer = next;
    }
  }
  /** What there is to do here. What the button did a moment ago stays unless something else is clearly better. */
  private find(s: Scene): Act | null {
    if (s.where !== OPEN) return { do: "out" };
    const spore = this.spore(s);
    if (spore) return spore;
    const cell = this.cell(s, this.going ?? this.offer);
    // Somebody was led into one more cell with the fever twenty seconds away, and burned. Whoever has to hide first has to hide first.
    return s.way && s.way.length > 0 && !(s.hiding && cell) ? { do: "run", at: s.way[s.way.length - 1] } : cell;
  }
  private spore(s: Scene): Act | null {
    const near = s.spores.filter((o) => o.where === s.where && gap(o, s.p) < 60).sort((a, b) => gap(a, s.p) - gap(b, s.p))[0];
    return near ? { do: "wake", id: near.id, at: { x: near.x, y: near.y, z: near.z } } : null;
  }
  /**
   * The cell to infect: the one under the crosshair, or else the one nearest to it that is on the screen, or else the nearest one there is. Nearness used to count
   * for more than where the player looks, and at 30 units the button meant another cell than the one looked at two times out of three.
   */
  private cell(s: Scene, before: Act | null): Act | null {
    const { space, p, eye } = s;
    const { cells } = space.land.data;
    const look = lookDir(s.yaw, s.pitch);
    const list: { i: number; score: number }[] = [];
    const sight = s.hiding ? REFUGE : SIGHT;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      const [cx, cy, cz] = c.p;
      if (Math.abs(cx - p.x) > sight + 14 || Math.abs(cz - p.z) > sight + 14 || space.burst[i] || s.doomed.has(i) || (s.hiding && s.taken.has(i)) || s.burns(cx, cz)) continue;
      const r = (c.r[0] + c.r[1] + c.r[2]) / 3;
      const far = Math.max(0, len3(cx - p.x, cy - p.y, cz - p.z) - r);
      if (far > sight) continue;
      const [dx, dy, dz] = [cx - eye.x, cy - eye.y, cz - eye.z];
      const l = len3(dx, dy, dz) || 1;
      // How far its edge is from the crosshair on the screen. 0: the crosshair is on it.
      const off = Math.max(0, Math.acos(Math.max(-1, Math.min(1, (dx * look.x + dy * look.y + dz * look.z) / l))) - Math.asin(Math.min(1, r / l)));
      const still = before?.do === "enter" && before.cell === i;
      if (s.hiding) {
        // Whoever flees does not choose with the crosshair: the nearest one, and none that a white cell stands before or beside. Somebody was sent right into one.
        const blocked = s.threats.some((t) => passes(p, { x: cx, z: cz }, t) < t.r + 3);
        list.push({ i, score: far / 12 + (off < ON_SCREEN ? 0 : 0.7) + (blocked ? 6 : 0) - (still ? 0.8 : 0) });
        continue;
      }
      const score = off === 0 ? far / SIGHT - (still ? 0.1 : 0) : (off < ON_SCREEN ? 2 : 5) + off * 3 + far / 25 - (still ? 0.5 : 0);
      // One with an enemy in it is for those who look straight at it, or who have driven it in there.
      list.push({ i, score: score + (i === s.refuge ? -9 : s.taken.has(i) && off > 0 ? 6 : 0) });
    }
    list.sort((a, b) => a.score - b.score);
    for (const { i } of list.slice(0, 8)) if (this.reaches(s, i)) return { do: "enter", cell: i, at: { x: cells[i].p[0], y: cells[i].p[1], z: cells[i].p[2] } };
    return null;
  }
  /** Whether there is a way to a cell that is not much longer than the straight line. */
  private reaches(s: Scene, cell: number): boolean {
    const known = this.ways_.get(cell);
    if (known && this.ticks - known.at < REMEMBER) return known.ok;
    const [x, y, z] = s.space.land.data.cells[cell].p;
    let ok = this.ways.walk(s.space, s.p, { x, y, z });
    if (!ok) {
      const way = this.ways.find(s.space, s.p, { x, y, z });
      let [a, b, sum] = [s.p.x, s.p.z, 0];
      for (let i = 0; way && i < way.length; i += 2) {
        sum += Math.hypot(way[i] - a, way[i + 1] - b);
        [a, b] = [way[i], way[i + 1]];
      }
      ok = way !== null && sum < 20 + DETOUR * Math.hypot(x - s.p.x, z - s.p.z);
    }
    this.ways_.set(cell, { ok, at: this.ticks });
    return ok;
  }

  private carryOut(s: Scene, b: Body, act: Act): { x: number; z: number; buttons: number } | null {
    const { space } = s;
    const dash = (far: boolean) => (far && b.ground && b.dashCd === 0 && !b.dashHeld ? BTN.dash : 0);
    switch (act.do) {
      case "enter": {
        if (space.burst[act.cell] || s.doomed.has(act.cell) || (s.hiding && s.taken.has(act.cell))) return null;
        const d = space.land.cellDistance(act.cell, b.x, b.y, b.z);
        // Through this membrane and no other: on the way there it may brush against its neighbour.
        if (d < 5) {
          const l = Math.hypot(act.at.x - b.x, act.at.z - b.z) || 1;
          return { x: (act.at.x - b.x) / l, z: (act.at.z - b.z) / l, buttons: d < BODY_R + 1 ? BTN.act : 0 };
        }
        const way = this.route.lead(space, b, act.at);
        return way && { ...way, buttons: dash(d > 14) };
      }
      case "run": {
        const to = s.way?.find((q) => Math.hypot(q.x - b.x, q.z - b.z) > 3);
        return to ? { ...this.ways.toward(b, to.x, to.z), buttons: dash(true) } : null;
      }
      case "out": {
        const f = lookDir(s.yaw, 0);
        return { x: f.x, z: f.z, buttons: BTN.act | dash(true) };
      }
      case "wake": {
        const o = s.spores.find((x) => x.id === act.id && x.where === s.where);
        if (!o) return null;
        if (gap(o, b) < 2.4) return { x: 0, z: 0, buttons: 0 };
        const way = this.route.lead(space, b, o);
        return way && { ...way, buttons: dash(gap(o, b) > 14) };
      }
    }
  }
}
