import { PROTOCOL, decodeInputs, type ServerMsg } from "../shared/protocol.ts";
import type { Lobby, Refusal } from "./lobby.ts";
import { parseClientMsg } from "./parse.ts";
import { Room, type Socket } from "./room.ts";

/** Nothing a player sends is longer. */
export const MAX_MESSAGE_BYTES = 2048;

/** How many messages one line may send: so many a second, and so many at once. After a dead spot a phone sends all it saved up, and that is no attack. */
export interface Allowance {
  aSecond: number;
  atOnce: number;
}
/** A line to one person, whatever the server runs on. */
export interface Line extends Socket {
  close(code: number, reason: string): void;
}

/** What may come in over a line, and what becomes of it. The server for Bun (index.ts) and the one for Cloudflare (cloud.ts) both use it. */
export class Connection {
  private room: Room | null = null;
  private clientId = 0;
  /** Messages it may still send at once, and when that was last worked out. */
  private credit: number;
  private creditAt = performance.now();
  constructor(private readonly lobby: Lobby, private readonly line: Line, private readonly allowed: Allowance) {
    this.credit = allowed.atOnce;
  }

  /** Whether somebody plays or waits here. A line without a room is of no use to anybody. */
  get inRoom(): boolean {
    return this.room !== null && !this.room.closed;
  }
  message(raw: string | ArrayBuffer | ArrayBufferView): void {
    const now = performance.now();
    this.credit = Math.min(this.allowed.atOnce, this.credit + ((now - this.creditAt) / 1000) * this.allowed.aSecond) - 1;
    this.creditAt = now;
    if (this.credit < 0) {
      this.line.close(1008, "Too many messages");
      return;
    }
    // Looked at before anything reads it: a list of 30 megabytes stops every match for as long as it takes to understand it.
    if ((typeof raw === "string" ? raw.length : raw.byteLength) > MAX_MESSAGE_BYTES) {
      this.line.close(1009, "Message too long");
      return;
    }
    if (typeof raw !== "string") {
      if (this.room) for (const input of decodeInputs(raw)) this.room.input(this.clientId, input);
      return;
    }
    const msg = parseClientMsg(raw);
    if (!msg) {
      // The page never says such a thing.
      this.line.close(1008, "Not understood");
      return;
    }
    if (msg.t !== "join") {
      this.room?.handle(this.clientId, msg);
      return;
    }
    if (this.room) return;
    if (msg.v !== PROTOCOL) {
      // For a few minutes after a release the server may be the older one of the two.
      this.say(msg.v < PROTOCOL ? { t: "stale" } : { t: "error", text: "The game is being updated. Try again in a few minutes." });
      return;
    }
    const room = this.lobby.find(msg);
    if (room === "alone") {
      this.say({ t: "alone" });
      return;
    }
    if (!(room instanceof Room)) {
      this.fail(room);
      return;
    }
    const id = room.join(msg, this.line);
    if (id === null) {
      this.fail({ text: `Room ${room.code} is full.` });
      return;
    }
    this.room = room;
    this.clientId = id;
    // Either the friend is on the way, or a letter is wrong.
    if (msg.code !== null && msg.key === null && room.size === 1) this.say({ t: "notice", text: `Nobody else is in room ${room.code} yet.` });
  }
  closed(): void {
    this.room?.leave(this.clientId, this.line);
  }
  private fail(why: Refusal): void {
    this.say({ t: "error", ...why });
  }
  private say(m: ServerMsg): void {
    this.line.sendText(JSON.stringify(m));
  }
}
