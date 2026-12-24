import * as THREE from "three";
import { canSee } from "../shared/aim.ts";
import { organStatus } from "../shared/fever.ts";
import { gap, type V3 } from "../shared/math.ts";
import { FLAG, type FeverState, type MateSnap, type SickSnap } from "../shared/protocol.ts";
import { IMMUNE } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE, type Space, type Where } from "../shared/world.ts";
import type { GermState, ImmuneState, ItemState, Marker } from "./state.ts";

/** How far away each kind of sign still shows, in units. */
const SHOW = { foe: 80, /** Germs smell each other this far, even out of view. */ smell: 62, immune: 70, item: 46, cell: 75, sick: 95, exit: 900 } as const;
const MOST_ITEMS = 9;
/** Distance of edge signs from the border of the screen, in CSS pixels. */
const EDGE = { x: 34, top: 84, bottom: 104 };

export interface Seen {
  eye: V3;
  where: Where;
  germs: GermState[];
  immune: ImmuneState[];
  items: ItemState[];
  sick: SickSnap[];
  mates: MateSnap[];
  nameOf(id: number): string;
  meId: number | null;
  /** Id of the marked target, germ or immune cell. */
  locked: { germ: number | null; immune: number | null };
  /** False for a spore and for someone who only watches: nothing here is for them to fetch. */
  alive: boolean;
  /** Whether the player still gets something out of infecting. */
  hungry: boolean;
  /** Where to swim next to get out of a burning organ, or into the last circle. */
  way: V3 | null;
  pings: { by: string; at: V3 }[];
  /** Point out the player's own germ. */
  tag: V3 | null;
  tick: number;
  fever: FeverState;
}

/** Turns what is around the player into signs on the screen. */
export class Signs {
  private readonly v = new THREE.Vector3();
  /** The one cell that carries the sign, kept until it is gone, so the sign does not jump about. */
  private cell = -1;
  /** The place of the sign the crosshair is on, if it is one to swim to. */
  under: V3 | null = null;
  constructor(private readonly space: Space) {}

  project(camera: THREE.PerspectiveCamera, p: V3, lift = 0): { x: number; y: number; behind: boolean } {
    const v = this.v.set(p.x, p.y + lift, p.z).applyMatrix4(camera.matrixWorldInverse);
    const behind = v.z > -0.1;
    if (behind) v.z = -0.1;
    v.applyMatrix4(camera.projectionMatrix);
    return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (0.5 - v.y * 0.5) * innerHeight, behind };
  }
  /** On screen, or pushed to its edge in the right direction. */
  private spot(camera: THREE.PerspectiveCamera, p: V3, lift: number, dist: number, stick: boolean): { x: number; y: number; dist: number; edge: boolean } | null {
    const s = this.project(camera, p, lift);
    const w = innerWidth;
    const h = innerHeight;
    const inside = !s.behind && s.x > 0 && s.x < w && s.y > 0 && s.y < h;
    if (inside && (!stick || (s.x > EDGE.x && s.x < w - EDGE.x && s.y > EDGE.top * 0.8 && s.y < h - EDGE.bottom))) return { x: s.x, y: s.y, dist, edge: false };
    if (!stick) return null;
    let dx = s.x - w / 2;
    let dy = s.y - h / 2;
    if (s.behind) {
      // Behind the camera left stays left, but there is no height to go by: send it to the lower edge.
      dy = Math.max(Math.abs(dy), h * 0.3);
    }
    const kx = (w / 2 - EDGE.x) / Math.max(1, Math.abs(dx));
    const ky = (dy < 0 ? h / 2 - EDGE.top : h / 2 - EDGE.bottom) / Math.max(1, Math.abs(dy));
    const k = Math.min(kx, ky);
    dx *= k;
    dy *= k;
    return { x: w / 2 + dx, y: h / 2 + dy, dist, edge: true };
  }

  build(camera: THREE.PerspectiveCamera, s: Seen): Marker[] {
    const out: Marker[] = [];
    const { world } = this.space;
    this.under = null;
    // About seven degrees round the crosshair.
    let reach = innerHeight * 0.11;
    const swimTo = (p: { x: number; y: number; edge: boolean }, at: V3) => {
      const d = Math.hypot(p.x - innerWidth / 2, p.y - innerHeight / 2);
      if (p.edge || d > reach) return;
      reach = d;
      this.under = at;
    };
    const trunk = s.where === TUBE && world.organAt(s.eye.x, s.eye.y, s.eye.z) < 0;
    const here = world.organAt(s.eye.x, s.eye.y, s.eye.z);

    // The nearest few point the way even when they are out of view.
    const smelled = new Set(s.germs.filter((g) => g.side === "foe" && g.life === "alive" && gap(g, s.eye) < SHOW.smell).sort((a, b) => gap(a, s.eye) - gap(b, s.eye)).slice(0, 3).map((g) => g.id));
    for (const g of s.germs) {
      // In the needle everybody sits together. Names there would only hide them.
      if (g.side === "me" || g.life === "riding") continue;
      const d = gap(g, s.eye);
      if (g.life === "spore") {
        // Only someone who is alive can wake a teammate.
        if (g.side !== "mate" || !s.alive) continue;
        const p = this.spot(camera, g, 1.8, d, true);
        if (p) {
          out.push({ ...p, kind: "spore", name: g.name });
          swimTo(p, g);
        }
        continue;
      }
      if (g.side === "mate" || d > SHOW.foe) continue;
      // A name over a germ that nobody can see would give away the coat.
      if (g.flags & FLAG.trait && g.germ === "parasite") continue;
      const near = smelled.has(g.id);
      const p = this.spot(camera, g, 2.1, d, near);
      if (!p) continue;
      const locked = g.id === s.locked.germ;
      const walled = !locked && (g.where !== s.where || (d > 9 && !canSee({ ...s.eye, where: s.where }, { x: g.x, y: g.y, z: g.z, where: g.where, r: 1 }, this.space)));
      out.push({ ...p, kind: "foe", name: g.name, health: g.health / g.maxHealth, level: g.level, locked, walled });
    }
    for (const m of s.mates) {
      if (m.life === "dead") continue;
      if (m.life === "spore") {
        // In a cell, in a vessel or far off it is not among the germs around, and it is still the one place to get to.
        if (!s.alive || s.germs.some((g) => g.id === m.id)) continue;
        const p = this.spot(camera, m, 1.8, gap(m, s.eye), true);
        if (p) out.push({ ...p, kind: "spore", name: s.nameOf(m.id) });
        continue;
      }
      const near = s.germs.find((g) => g.id === m.id);
      const at = near ?? m;
      const d = gap(at, s.eye);
      const p = this.spot(camera, at, 2.1, d, true);
      if (p) out.push({ ...p, kind: "mate", name: s.nameOf(m.id), health: Math.min(1, m.health / 100), life: m.life, far: d > 150 });
    }
    for (const c of s.immune) {
      const d = gap(c, s.eye);
      if (c.kind === "twin") {
        // A twin is a germ's, not the body's, so it gets a germ's sign.
        if (c.side !== "foe" || c.where !== s.where || d > SHOW.immune) continue;
        const p = this.spot(camera, c, 1.6, d, false);
        if (p) out.push({ ...p, kind: "foe", name: "Twin", health: c.health, level: 0, locked: c.id === s.locked.immune, walled: false });
        continue;
      }
      const after = c.onMe && c.mood !== "calm";
      if ((c.where !== s.where && !after) || d > SHOW.immune) continue;
      const p = this.spot(camera, c, IMMUNE[c.kind].r * 1.05 + 0.8, d, after);
      if (p) out.push({ ...p, kind: "immune", name: IMMUNE[c.kind].name, mood: c.mood, onMe: c.onMe, health: c.health, friendly: c.side !== "foe" });
    }
    if (s.alive) s.items
      .filter((i) => i.where === s.where && i.useful)
      .map((i) => ({ i, d: gap(i, s.eye) }))
      .filter((x) => x.d < SHOW.item)
      .sort((a, b) => a.d - b.d)
      .slice(0, MOST_ITEMS)
      .forEach(({ i, d }) => {
        const p = this.spot(camera, i, 0, d, false);
        if (!p) return;
        out.push({ ...p, kind: "item", item: i.kind });
        swimTo(p, i);
      });
    for (const c of s.sick) {
      const [x, y, z] = world.data.cells[c.cell].p;
      const at = { x, y, z };
      if (s.where === c.cell) continue;
      const d = gap(at, s.eye);
      if (d > SHOW.sick || s.where !== TISSUE) continue;
      const p = this.spot(camera, at, 0, d, false);
      if (p) out.push({ ...p, kind: "sick", progress: c.progress, mine: c.by === s.meId });
    }
    if (s.where === TISSUE && s.hungry) {
      const cell = this.nearestCell(s, here);
      if (cell >= 0) {
        const [x, y, z] = world.data.cells[cell].p;
        const d = Math.max(0, world.cellDistance(cell, s.eye.x, s.eye.y, s.eye.z));
        const p = this.spot(camera, { x, y, z }, 0, d, true);
        if (p) {
          out.push({ ...p, kind: "cell" });
          swimTo(p, { x, y, z });
        }
      }
    } else this.cell = -1;
    if (trunk) {
      const f = world.flow(s.eye.x, s.eye.y, s.eye.z, { x: 0, y: 0, z: 0 });
      world.data.organs
        .map((o, i) => ({ i, at: { x: o.mouth[0], y: o.mouth[1], z: o.mouth[2] } }))
        .map((o) => ({ ...o, d: gap(o.at, s.eye), ahead: (o.at.x - s.eye.x) * f.x + (o.at.y - s.eye.y) * f.y + (o.at.z - s.eye.z) * f.z }))
        .map((o) => ({ ...o, open: !["closing", "closed"].includes(organStatus(s.fever, o.i, s.tick)) }))
        .filter((o) => o.ahead > 0 && o.d < (o.open ? SHOW.exit : 240))
        // Somewhere worth going comes before somewhere that burns.
        .sort((a, b) => Number(b.open) - Number(a.open) || a.d - b.d)
        .slice(0, 2)
        .forEach(({ i, at, d }) => {
          const p = this.spot(camera, at, 0, d, true);
          const st = organStatus(s.fever, i, s.tick);
          if (!p) return;
          out.push({ ...p, kind: "exit", organ: ORGANS[i], closing: st === "closing", closed: st === "closed" });
          swimTo(p, at);
        });
    }
    if (s.way) {
      const p = this.spot(camera, s.way, 0, gap(s.way, s.eye), true);
      if (p) {
        out.push({ ...p, kind: "way", into: organStatus(s.fever, here, s.tick) === "last" });
        swimTo(p, s.way);
      }
    }
    if (s.tag) {
      const p = this.spot(camera, s.tag, 2.3, 0, false);
      if (p) out.push({ ...p, kind: "you" });
    }
    for (const g of s.pings) {
      const p = this.spot(camera, g.at, 0, gap(g.at, s.eye), true);
      if (p) {
        out.push({ ...p, kind: "ping", name: g.by });
        swimTo(p, g.at);
      }
    }
    return out;
  }

  /** The nearest cell worth entering, by a mix of distance and being in sight. Sticks with the last one unless another is clearly better. */
  private nearestCell(s: Seen, organ: number): number {
    const { world, burst } = this.space;
    const busy = new Set(s.sick.filter((c) => c.by !== s.meId).map((c) => c.cell));
    const score = (i: number): number => {
      const c = world.data.cells[i];
      if (c.organ !== organ || !c.enter || burst[i] || busy.has(i)) return Infinity;
      return Math.max(0, gap({ x: c.p[0], y: c.p[1], z: c.p[2] }, s.eye) - (c.r[0] + c.r[1] + c.r[2]) / 3);
    };
    let best = this.cell >= 0 ? this.cell : -1;
    let bestD = best >= 0 ? score(best) * 0.7 : SHOW.cell;
    if (bestD === Infinity || bestD > SHOW.cell) {
      best = -1;
      bestD = SHOW.cell;
    }
    // Looking at every cell once in a while is plenty.
    if (best < 0 || s.tick % 10 === 0) {
      for (let i = 0; i < world.data.cells.length; i++) {
        const d = score(i);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    this.cell = best;
    return best;
  }
}
