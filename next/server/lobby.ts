import type { JoinMsg } from "../shared/protocol.ts";
import type { World } from "../shared/world.ts";
import type { Nav } from "./nav.ts";
import { Room } from "./room.ts";

const MAX_ROOMS = 200;
/** No vowels, so a code never spells a word. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/** Finds or opens the room a player asked for. */
export class Lobby {
  readonly rooms = new Map<string, Room>();
  constructor(private readonly body: { world: World; nav: Nav }) {}

  /** A room, or the reason there is none, worded for the player. */
  find(msg: JoinMsg): Room | string {
    if (msg.code) return this.rooms.get(msg.code) ?? `Room ${msg.code} has closed. Start a new one and share its link.`;
    if (!msg.private) {
      const open = [...this.rooms.values()].filter((r) => r.accepts(msg.mode)).sort((a, b) => b.size - a.size)[0];
      if (open) return open;
    }
    if (this.rooms.size >= MAX_ROOMS) return "The server is full. Try again in a few minutes.";
    const room = new Room(this.newCode(), msg.private, msg.mode, this.body);
    this.rooms.set(room.code, room);
    return room;
  }

  private newCode(): string {
    for (;;) {
      const bytes = crypto.getRandomValues(new Uint8Array(4));
      const code = Array.from(bytes, (b) => LETTERS[b % LETTERS.length]).join("");
      if (!this.rooms.has(code)) return code;
    }
  }

  tick(): void {
    for (const [code, room] of this.rooms) {
      room.tick();
      if (room.closed) this.rooms.delete(code);
    }
  }
}
