import { CODE_LENGTH, type JoinMsg } from "../shared/protocol.ts";
import type { World } from "../shared/world.ts";
import type { Nav } from "./nav.ts";
import { Room } from "./room.ts";

/**
 * Matches one server runs at the same time. A match takes 0.3 to 0.5 ms of every 33 ms on a fast laptop; a small cloud machine is two or three
 * times slower. Past that every match would stutter, so the next player gets an honest "full" instead.
 */
const MAX_MATCHES = Number(process.env.MAX_MATCHES ?? 30);
/** Rooms where people still gather cost next to nothing, but not nothing. */
const MAX_ROOMS = 400;
/** What the matches of one tick may take together before those that only bots still play get less. */
const TICK_BUDGET_MS = 22;
/** No vowels, so a code never spells a word. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/** Finds or opens the room a player asked for. */
export class Lobby {
  readonly rooms = new Map<string, Room>();
  private turn = 0;
  constructor(private readonly body: { world: World; nav: Nav }) {}

  /** A room, or the reason there is none, worded for the player. */
  find(msg: JoinMsg): Room | string {
    if (msg.code) return this.rooms.get(msg.code) ?? `Room ${msg.code} has closed. Start a new one and share its link.`;
    if (!msg.private) {
      const open = [...this.rooms.values()].filter((r) => r.accepts(msg.mode)).sort((a, b) => b.size - a.size)[0];
      if (open) return open;
    }
    if (!this.hasRoom || this.rooms.size >= MAX_ROOMS) return "The server is full. Try again in a few minutes.";
    const room = new Room(this.newCode(), msg.private, msg.mode, this.body, () => this.hasRoom);
    this.rooms.set(room.code, room);
    return room;
  }

  /** Whether one more match can run. */
  private get hasRoom(): boolean {
    return [...this.rooms.values()].filter((r) => r.phase.name === "match").length < MAX_MATCHES;
  }
  private newCode(): string {
    for (;;) {
      const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
      const code = Array.from(bytes, (b) => LETTERS[b % LETTERS.length]).join("");
      if (!this.rooms.has(code)) return code;
    }
  }

  tick(): void {
    const start = performance.now();
    for (const [code, room] of this.rooms) {
      room.tick();
      if (room.closed) this.rooms.delete(code);
    }
    // Matches that only bots still play run to their end at full speed, one room a tick, so the others stay smooth.
    const waiting = [...this.rooms.values()].filter((r) => r.skipping);
    if (waiting.length > 0) waiting[this.turn++ % waiting.length].fastForward(Math.max(2, Math.min(16, TICK_BUDGET_MS - (performance.now() - start))));
  }
}
