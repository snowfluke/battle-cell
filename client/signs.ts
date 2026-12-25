import * as THREE from "three";
import type { Act } from "../shared/act.ts";
import { gap, type V3 } from "../shared/math.ts";
import { FLAG, type MateSnap } from "../shared/protocol.ts";
import { IMMUNE } from "../shared/rules.ts";
import { ORGANS, type Where } from "../shared/world.ts";
import type { GermState, ImmuneState, ItemState, Marker } from "./state.ts";
import { unit } from "./ui/markers.ts";

/** Distance of a teammate's sign from the border of the screen, in CSS pixels. With keys the action stands at the lower edge, and what is said at the upper one. */
const EDGE = { x: 38, top: 84, bottom: 0 };
/** Whatever has to be found or got away from is pointed at from a ring round the crosshair, because that is where the player looks. Its radius in units, and as a share of a narrow screen. */
const RING = { units: 21, share: 0.36 };

/** An enemy the player has to do with. */
export interface Foe {
  mark: "none" | "aimed" | "locked";
  reached: boolean;
}
export interface Seen {
  eye: V3;
  where: Where;
  germs: GermState[];
  immune: ImmuneState[];
  items: ItemState[];
  mates: MateSnap[];
  nameOf(id: number): string;
  /** Whoever is marked, and whoever has just hurt the player. */
  foes: ReadonlyMap<number, Foe>;
  /** The white cell that has just hurt the player. */
  biter: number | null;
  /** False for a spore and for someone who only watches: nothing here is for them to fetch. */
  alive: boolean;
  /** What the action button does, or is doing. */
  act: Act | null;
  /** The opening through which the germ gets out of the great vessels. */
  exit: { organ: number; at: V3; far: number } | null;
  pings: { by: string; at: V3 }[];
  /** Point out the player's own germ. */
  tag: V3 | null;
  /** What to say of a white cell, if it is the first of its kind. */
  wordFor(c: ImmuneState): readonly [string, string] | null;
  /** The nearest enemy, if none is on the screen. */
  scent: V3 | null;
  touch: boolean;
}

/**
 * Turns what is around the player into signs on the screen: as few as possible. A thing that can be seen needs none. Germs have their rims, things to
 * take their glow, and what the button means lights up by itself. Whoever hurts the player is always named, and pointed at when out of view.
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
  /** How large a ball is on the screen, in CSS pixels. */
  private size(camera: THREE.PerspectiveCamera, p: V3, r: number): number {
    const deep = -this.v.set(p.x, p.y, p.z).applyMatrix4(camera.matrixWorldInverse).z;
    return (r * innerHeight) / (2 * Math.tan((camera.fov * Math.PI) / 360) * Math.max(deep, 1));
  }
  /** On screen, or else on the ring round the crosshair or at the border, in the right direction. */
  private spot(camera: THREE.PerspectiveCamera, p: V3, lift: number, dist: number, stick: "ring" | "border" | false): { x: number; y: number; dist: number; edge: boolean } | null {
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
    if (stick === "ring") {
      const k = Math.min(RING.units * unit(), w * RING.share) / Math.max(1, Math.hypot(dx, dy));
      return { x: w / 2 + dx * k, y: h / 2 + dy * k, dist, edge: true };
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
    EDGE.top = s.touch ? 44 : unit() * 14;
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

    for (const [id, f] of s.foes) {
      const foe = s.germs.find((g) => g.id === id && (g.life === "alive" || g.life === "spore"));
      // A name over a germ that nobody can see would give away the coat.
      if (!foe || (foe.flags & FLAG.trait && foe.germ === "parasite")) continue;
      const p = this.spot(camera, foe, 0, gap(foe, s.eye), f.mark !== "aimed" && "ring");
      if (p) out.push({ ...p, kind: "foe", id, name: foe.name, health: foe.health / foe.maxHealth, level: foe.level, ...f, r: this.size(camera, foe, 1.4) });
    }
    for (const m of s.mates) {
      if (m.life === "dead") continue;
      const germ = s.germs.find((g) => g.id === m.id);
      const at = germ ?? m;
      const p = this.spot(camera, at, m.life === "spore" ? 1.8 : 2.1, gap(at, s.eye), "border");
      if (!p) continue;
      if (m.life !== "spore") out.push({ ...p, kind: "mate", id: m.id, name: s.nameOf(m.id), health: Math.min(1, m.health / 100), level: germ?.level ?? null });
      // Only someone who is alive can wake a teammate.
      else if (s.alive) {
        out.push({ ...p, kind: "spore", name: s.nameOf(m.id) });
        swimTo(at);
      }
    }
    // White cells that are after this player. Of those out of view only one gets a pointer: whichever has just bitten, or else the nearest.
    let pointed = false;
    const near = s.alive ? s.immune.filter((c) => c.kind !== "twin" && (c.side === "body" || c.side === "foe")).sort((a, b) => Number(b.id === s.biter) - Number(a.id === s.biter) || gap(a, s.eye) - gap(b, s.eye)) : [];
    for (const c of near) {
      const far = gap(c, s.eye);
      const bites = c.id === s.biter;
      const means = bites || (c.onMe && (c.mood === "hunting" || c.mood === "striking"));
      const p = this.spot(camera, c, IMMUNE[c.kind].r * 1.05 + 0.8, far, means && !pointed && "ring");
      if (!p) continue;
      const seen = !p.edge && far < 55 && c.where === s.where && Math.abs(p.x / innerWidth - 0.5) < 0.38 && p.y > innerHeight * 0.26 && p.y < innerHeight * 0.72;
      const word = seen ? s.wordFor(c) : null;
      // One that comes shows it by its light and its spikes. The "!" over each of them was read as a broken character.
      if (!p.edge && !word && !bites) continue;
      pointed ||= p.edge;
      out.push({ ...p, kind: "white", id: c.id, mood: means ? c.mood : "calm", name: word?.[0] ?? (bites || p.edge ? (c.kind === "tcell" ? "Killer T cell" : "White cell") : null), line: word?.[1] ?? null });
    }
    // Whoever hurts the player is pointed at by name, and one pink arrow is enough.
    if (s.scent && !out.some((m) => m.kind === "foe" && m.edge)) {
      const p = this.spot(camera, s.scent, 0, gap(s.scent, s.eye), "ring");
      if (p) out.push({ ...p, kind: "scent" });
    }
    const { act, exit } = s;
    if (s.alive) for (const i of s.items) if (i.where === s.where && i.useful && gap(i, s.eye) < 46) swimTo(i);
    if (act && act.do !== "off" && act.do !== "wake") swimTo(act.at);
    // In a fight it would only be one more thing beside the enemy.
    if (act?.do === "enter" && ![...s.foes.values()].some((f) => f.mark === "locked")) {
      // Well outside of the picture. Of a cell that is partly in it one sees the lime edge.
      const q = this.project(camera, act.at);
      const away = q.behind || Math.abs(q.x / innerWidth - 0.5) > 0.7 || Math.abs(q.y / innerHeight - 0.5) > 0.8;
      const p = this.spot(camera, act.at, 0, gap(act.at, s.eye), away && "ring");
      // Not right under the crosshair, where one looks for enemies.
      if (p) out.push(p.edge ? { ...p, kind: "cell" } : { ...p, y: Math.hypot(p.x - innerWidth / 2, p.y - innerHeight / 2) < 6 * unit() ? innerHeight / 2 + 6 * unit() : p.y, kind: "cell" });
    }
    if (exit) {
      const p = this.spot(camera, exit.at, 0, exit.far, "ring");
      if (p) out.push({ ...p, kind: "exit", organ: ORGANS[exit.organ] });
    }
    if (s.tag) {
      const p = this.spot(camera, s.tag, 2.3, 0, false);
      if (p) out.push({ ...p, kind: "you" });
    }
    for (const g of s.pings) {
      const p = this.spot(camera, g.at, 0, gap(g.at, s.eye), "border");
      if (!p) continue;
      out.push({ ...p, kind: "ping", name: g.by });
      swimTo(g.at);
    }
    return out;
  }
}
