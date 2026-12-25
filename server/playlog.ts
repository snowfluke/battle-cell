import { appendFile } from "node:fs/promises";
import { NO_MARK } from "../shared/aim.ts";
import { gap } from "../shared/math.ts";
import type { DeathCause, GameEvent } from "../shared/protocol.ts";
import { IMMUNE, SNAP_EVERY, TICK_HZ, type Germ, type Mode } from "../shared/rules.ts";
import { OPEN } from "../shared/land.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";

/** What became of one person in a match. Times in seconds since the match began, or since they came. No name and no address. */
export interface Play {
  germ: Germ;
  mode: Mode;
  touch: boolean;
  lived: number;
  place: number;
  kills: number;
  cells: number;
  /** Seconds on the way down, on foot, in the rivers and in cells. */
  air: number;
  foot: number;
  river: number;
  cell: number;
  /** Where the player came down, by the name on the map, and how far they have run. */
  landed: string;
  ran: number;
  /** Seconds with an enemy near, and with one marked. */
  near: number;
  marked: number;
  attacks: number;
  hits: number;
  dealt: number;
  firstHit: number | null;
  firstKill: number | null;
  /** Health lost to other germs, to white cells and to the fever. */
  byGerms: number;
  byBody: number;
  byFever: number;
  end: DeathCause | "won" | "left";
}

/** Units within which an enemy shows on the screen, through anything. */
const NEAR = 62;

/**
 * A flight recorder. What people say about a match is what they felt, and guessing from there what had happened went wrong three times. So a server that
 * is told to (PLAYLOG=<file>, as "bun run start" does) writes one line about every person in every match. The file stays on that computer.
 */
export class PlayLog {
  private readonly plays: { f: Fighter; play: Play; /** What a bot had done in this germ before the person came. */ before: { tick: number; kills: number; cells: number; attacks: number }; gone: boolean; at?: { x: number; z: number } }[] = [];

  /** With every snapshot, and with what has happened since the last one. */
  see(match: Match, events: readonly GameEvent[]): void {
    const step = SNAP_EVERY / TICK_HZ;
    // Somebody may take over a bot in the middle of a match, and leave it to somebody else.
    for (const p of this.plays) p.gone ||= p.f.mind !== null;
    for (const f of match.fighters) {
      if (f.mind || this.plays.some((p) => p.f === f && !p.gone)) continue;
      this.plays.push({ f, play: { germ: f.germ, mode: match.mode, touch: f.touch, lived: 0, place: 0, kills: 0, cells: 0, air: 0, foot: 0, river: 0, cell: 0, landed: "", ran: 0, near: 0, marked: 0, attacks: 0, hits: 0, dealt: 0, firstHit: null, firstKill: null, byGerms: 0, byBody: 0, byFever: 0, end: "left" }, gone: false, before: { tick: Math.max(match.tickNo, match.downTick), kills: f.kills, cells: f.infected, attacks: f.attacks } });
    }
    for (const one of this.plays) {
      const { f, play: p, before, gone } = one;
      if (gone) continue;
      const now = (match.tickNo - before.tick) / TICK_HZ;
      for (const e of events) {
        if (e.e === "hit" && e.by === f.id && e.to !== f.id) {
          p.hits++;
          p.dealt += e.dmg;
          p.firstHit ??= now;
        } else if (e.e === "hit" && e.to === f.id) p[e.by !== null ? "byGerms" : e.w in IMMUNE ? "byBody" : "byFever"] += e.dmg;
        if (e.e === "kill" && e.by === f.id && e.to !== f.id) p.firstKill ??= now;
        // A spore may still be woken.
        if (e.e === "kill" && e.to === f.id) p.end = e.w;
        if (e.e === "revive" && e.id === f.id) p.end = "left";
      }
      if (f.life !== "alive") continue;
      p.lived = now;
      p[f.body.glide ? "air" : f.where !== OPEN ? "cell" : match.space.drifts(f.body) ? "river" : "foot"] += step;
      const place = match.space.land.place(f.body.x, f.body.z);
      if (!f.body.glide && p.landed === "") p.landed = place < 0 ? "between places" : match.space.land.data.places[place].id;
      if (one.at && !f.body.glide) p.ran += Math.min(6, Math.hypot(f.body.x - one.at.x, f.body.z - one.at.z));
      one.at = { x: f.body.x, z: f.body.z };
      if (match.fighters.some((o) => o.team !== f.team && o.life === "alive" && gap(o.body, f.body) < NEAR)) p.near += step;
      if (f.marked !== NO_MARK) p.marked += step;
      p.kills = f.kills - before.kills;
      p.cells = f.infected - before.cells;
      // It is a byte that starts over.
      p.attacks += (f.attacks - ((before.attacks + p.attacks) & 255) + 256) & 255;
    }
  }
  summary(): Play[] {
    return this.plays.map(({ f, play, gone }) => (gone ? play : { ...play, place: f.place, end: f.place === 1 && f.life !== "dead" ? "won" : play.end }));
  }
  write(file: string): void {
    if (this.plays.length === 0) return;
    const at = new Date().toISOString();
    const round = (_: string, v: unknown) => (typeof v === "number" ? Math.round(v * 10) / 10 : v);
    const lines = this.summary().map((p) => `${JSON.stringify({ at, ...p }, round)}\n`);
    appendFile(file, lines.join("")).catch((err: unknown) => console.warn(`The match could not be written to ${file}`, err));
  }
}
