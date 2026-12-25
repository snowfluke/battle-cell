import * as THREE from "three";
import type { Act, Stop } from "../shared/act.ts";
import { organStatus } from "../shared/fever.ts";
import { gap, type V3 } from "../shared/math.ts";
import { FLAG, type FeverState, type MateSnap } from "../shared/protocol.ts";
import { IMMUNE, type Wanted } from "../shared/rules.ts";
import { ORGANS, type Where } from "../shared/world.ts";
import type { GermState, ImmuneState, ItemState, Marker } from "./state.ts";
import { unit } from "./ui/markers.ts";

/** Distance of edge signs from the border of the screen, in CSS pixels. With keys the action stands at the lower edge. */
const EDGE = { x: 34, top: 84, bottom: 0 };

export interface Seen {
  eye: V3;
  where: Where;
  germs: GermState[];
  immune: ImmuneState[];
  items: ItemState[];
  mates: MateSnap[];
  nameOf(id: number): string;
  /** The enemy the player fights: marked now, or hit a moment ago. */
  fighting: number | null;
  /** False for a spore and for someone who only watches: nothing here is for them to fetch. */
  alive: boolean;
  wanted: Wanted;
  /** What the action button does, or is doing. */
  act: Act | null;
  /** The organ where the germ gets off next. */
  stop: Stop | null;
  pings: { by: string; at: V3 }[];
  /** Point out the player's own germ. */
  tag: V3 | null;
  /** What to say of a white cell, if it is the first of its kind. */
  wordFor(c: ImmuneState): readonly [string, string] | null;
  /** The nearest enemy, if the player needs to be shown the way to one. */
  scent: V3 | null;
  touch: boolean;
  tick: number;
  fever: FeverState;
}

/**
 * Turns what is around the player into signs on the screen: as few as possible. A thing that can be seen needs none. Germs have their rims, things to
 * take their glow, and the cell or door that the button means lights up by itself.
 */
export class Signs {
  private readonly v = new THREE.Vector3();
  private touch = false;
  /** Where the crosshair points, if that is something to swim to. */
  under: V3 | null = null;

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
    if (inside && (!stick || (s.x > EDGE.x && s.x < w - EDGE.x && s.y > EDGE.top * 0.6 && s.y < h - EDGE.bottom * 0.6))) return { x: s.x, y: s.y, dist, edge: false };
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
    let x = w / 2 + dx * k;
    let y = h / 2 + dy * k;
    const u = unit();
    // Not behind the thumbs, and not where the germ itself and the word of the action button are.
    const upright = w < h;
    const thumbs = upright ? { x: w - 40 * u, y: h - 38 * u } : { x: w - 61 * u, y: h - 53 * u };
    if (this.touch && x > thumbs.x && y > thumbs.y) {
      // Sideways only where there is room beside them: on an upright phone that would be the wrong side of the screen.
      if (upright || x > w - EDGE.x - 1) y = thumbs.y;
      else x = thumbs.x;
    }
    if (y > h - EDGE.bottom - 1 && Math.abs(x - w / 2) < 15 * u) x = w / 2 + (x < w / 2 ? -15 : 15) * u;
    return { x, y, dist, edge: true };
  }

  build(camera: THREE.PerspectiveCamera, s: Seen): Marker[] {
    const out: Marker[] = [];
    this.touch = s.touch;
    EDGE.bottom = s.touch ? 30 : unit() * 15;
    EDGE.top = s.touch ? 40 : unit() * 12;
    this.under = null;
    // About seven degrees round the crosshair.
    let reach = innerHeight * 0.11;
    const swimTo = (at: V3) => {
      const p = this.project(camera, at);
      const d = Math.hypot(p.x - innerWidth / 2, p.y - innerHeight / 2);
      if (p.behind || d > reach) return;
      reach = d;
      this.under = at;
    };

    const foe = s.germs.find((g) => g.id === s.fighting && g.life === "alive");
    // A name over a germ that nobody can see would give away the coat.
    if (foe && !(foe.flags & FLAG.trait && foe.germ === "parasite")) {
      const p = this.spot(camera, foe, 2.1, gap(foe, s.eye), false);
      if (p) out.push({ ...p, kind: "foe", id: foe.id, name: foe.name, health: foe.health / foe.maxHealth, level: foe.level });
    }
    for (const m of s.mates) {
      if (m.life === "dead") continue;
      const germ = s.germs.find((g) => g.id === m.id);
      const at = germ ?? m;
      const p = this.spot(camera, at, m.life === "spore" ? 1.8 : 2.1, gap(at, s.eye), true);
      if (!p) continue;
      if (m.life !== "spore") out.push({ ...p, kind: "mate", id: m.id, name: s.nameOf(m.id), health: Math.min(1, m.health / 100), level: germ?.level ?? null });
      // Only someone who is alive can wake a teammate.
      else if (s.alive) {
        out.push({ ...p, kind: "spore", name: s.nameOf(m.id) });
        swimTo(at);
      }
    }
    // White cells that mean this player. One that has lost them has no target any more, only a trace. Of those out of view only the nearest gets an arrow.
    let pointed = false;
    for (const c of s.alive ? s.immune.filter((c) => c.kind !== "twin" && c.side === "foe").sort((a, b) => gap(a, s.eye) - gap(b, s.eye)) : []) {
      const far = gap(c, s.eye);
      const means = c.mood === "searching" ? s.wanted > 0 && far < 45 : c.onMe && c.mood !== "calm";
      const p = this.spot(camera, c, IMMUNE[c.kind].r * 1.05 + 0.8, far, means && !pointed);
      if (!p) continue;
      const seen = !p.edge && far < 55 && c.where === s.where && Math.abs(p.x / innerWidth - 0.5) < 0.38 && p.y > innerHeight * 0.2 && p.y < innerHeight * 0.72;
      const word = seen ? s.wordFor(c) : null;
      if (!means && !word) continue;
      pointed ||= p.edge;
      out.push({ ...p, kind: "white", id: c.id, mood: means ? c.mood : "calm", word });
    }
    if (s.scent) {
      const p = this.spot(camera, s.scent, 2.4, gap(s.scent, s.eye), true);
      if (p) out.push({ ...p, kind: "scent" });
    }
    const { act, stop } = s;
    if (s.alive) for (const i of s.items) if (i.where === s.where && i.useful && gap(i, s.eye) < 46) swimTo(i);
    if (act && act.do !== "ride" && act.do !== "wake") swimTo(act.at);
    if (stop) {
      const p = this.spot(camera, stop.mouth, 0, stop.far, false);
      if (p) out.push({ ...p, kind: "exit", organ: ORGANS[stop.organ], closing: organStatus(s.fever, stop.organ, s.tick) === "closing" });
    }
    if (s.tag) {
      const p = this.spot(camera, s.tag, 2.3, 0, false);
      if (p) out.push({ ...p, kind: "you" });
    }
    for (const g of s.pings) {
      const p = this.spot(camera, g.at, 0, gap(g.at, s.eye), true);
      if (!p) continue;
      out.push({ ...p, kind: "ping", name: g.by });
      swimTo(g.at);
    }
    return out;
  }
}
