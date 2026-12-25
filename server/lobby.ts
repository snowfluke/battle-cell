import { CODE_LENGTH, type JoinMsg, type ServerMsg } from "../shared/protocol.ts";
import { DT } from "../shared/rules.ts";
import type { Ground } from "./ground.ts";
import type { Recorder } from "./playlog.ts";
import { Room } from "./room.ts";

/** Rooms where people still gather cost next to nothing, but not nothing. */
const MAX_ROOMS = 400;
/**
 * Ticks of a match that only bots still play, for one tick of the others. Counted and not timed: on Cloudflare the clock stands still while code runs, and
 * whoever waits for it there plays the whole rest of the match at once, while all other matches stand.
 */
const FAST = 24;
/** No vowels, so a code never spells a word. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/** Why somebody cannot play here, worded for the player. */
export type Refusal = Omit<Extract<ServerMsg, { t: "error" }>, "t">;

/** What differs from one place that runs matches to another. */
export interface Hosting {
  /**
   * Matches that run at the same time. One takes 0.3 to 0.5 ms of every 33 ms on a fast laptop; a small cloud machine is two or three times slower. Past that
   * every match would stutter, so the next player gets an honest "full" instead.
   */
  most: number;
  /** Where the flight recorder writes, if there is one. */
  record: Recorder | null;
  /** Whoever finds nobody else in quick play plays in their own page, and not at the cost of this one. */
  sendsHome: boolean;
  /** Why no new match may begin, if there is a reason besides too many others. */
  shut: () => Refusal | null;
}
/** A computer of one's own: nothing is counted there. */
export const OWN: Hosting = { most: 30, record: null, sendsHome: false, shut: () => null };
/** Milliseconds a stall may last that is made up for. After a longer one it goes on from now. */
const STALL = 400;

/** Finds or opens the room a player asked for. */
export class Lobby {
  readonly rooms = new Map<string, Room>();
  private turn = 0;
  /** When the next step is due. */
  private due = 0;
  constructor(private readonly ground: Ground, private readonly hosting: Hosting = OWN) {}

  /**
   * A room, or the reason there is none. "alone": whoever just wants to play can do that without this server.
   *
   * A code always leads to the same place, and opens it again if need be. Whoever makes a room on a phone goes to another app to send the link, and the phone
   * drops the line meanwhile: 20 seconds later the friend stood before a closed door, and so did the host. After a restart everybody meets again like this too.
   */
  find(msg: JoinMsg): Room | Refusal | "alone" {
    const quick = msg.code === null && !msg.private;
    const none = (why: Refusal) => (quick && this.hosting.sendsHome ? "alone" : why);
    // Whoever comes back after losing the line is in the middle of a match.
    const shut = msg.key === null ? this.hosting.shut() : null;
    if (shut) return none(shut);
    const there = msg.code !== null ? this.rooms.get(msg.code) : quick ? [...this.rooms.values()].filter((r) => r.accepts(msg.mode)).sort((a, b) => b.size - a.size)[0] : undefined;
    if (there) return there;
    if (!this.hasRoom || this.rooms.size >= MAX_ROOMS) return none({ text: "The server is full. Try again in a few minutes." });
    const room = new Room(msg.code ?? this.newCode(), !quick, msg.mode, this.ground, () => this.hasRoom, this.hosting);
    this.rooms.set(room.code, room);
    return room;
  }

  /** Whether one more match can run. One that everybody has left stands still and takes nothing. */
  private get hasRoom(): boolean {
    return [...this.rooms.values()].filter((r) => r.phase.name === "match" && r.size > 0).length < this.hosting.most;
  }
  private newCode(): string {
    for (;;) {
      const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
      const code = Array.from(bytes, (b) => LETTERS[b % LETTERS.length]).join("");
      if (!this.rooms.has(code)) return code;
    }
  }

  /** Plays the steps that are due. `now` in milliseconds, by any clock that goes on between two calls. */
  advance(now: number): void {
    if (now - this.due > STALL) this.due = now;
    while (this.due <= now) {
      this.tick();
      this.due += DT * 1000;
    }
  }
  tick(): void {
    for (const [code, room] of this.rooms) {
      this.contain(room, () => room.tick());
      if (room.closed) this.rooms.delete(code);
    }
    // Matches that only bots still play run to their end at full speed, one room a tick, so the others stay smooth.
    const waiting = [...this.rooms.values()].filter((r) => r.skipping);
    if (waiting.length === 0) return;
    const next = waiting[this.turn++ % waiting.length];
    this.contain(next, () => next.fastForward(FAST));
  }
  /** What breaks in one room ends that room, and not all the others with it. */
  private contain(room: Room, work: () => void): void {
    try {
      work();
    } catch (err) {
      console.error(`Room ${room.code} broke`, err);
      room.end("Something broke in this match. Open the link again.");
    }
  }
}
