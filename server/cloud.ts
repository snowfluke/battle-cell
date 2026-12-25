import { DurableObject } from "cloudflare:workers";
import { Land, type LandData } from "../shared/land.ts";
import type { ServerMsg } from "../shared/protocol.ts";
import { DT } from "../shared/rules.ts";
import { Budget, noneLeft, type Spent } from "./budget.ts";
import { Connection, type Allowance, type Line } from "./connection.ts";
import { Ground } from "./ground.ts";
import { Lobby, type Refusal } from "./lobby.ts";
import { EMPTY_SECONDS } from "./room.ts";

interface Env {
  /** The page and all its files: dist/. */
  ASSETS: { fetch(req: Request | string): Promise<Response> };
  ARENA: DurableObjectNamespace;
}

const ALLOWED: Allowance = { aSecond: 45, atOnce: 300 };
/** Matches that run at the same time. */
const MOST = 8;
/** Lines from one address. Whole families and phone networks share one. With IPv6 it is the other way round, and every household has 2^64 of its own. */
const FROM_ONE = 16;
const household = (address: string) => (address.includes(":") ? address.split("::")[0].split(":").slice(0, 4).join(":") : address);
const LINES = 150;
const MAX_BACKLOG_BYTES = 256 * 1024;
/** Seconds after which what has been used up is written down. */
const SAVE_EVERY = 60;
/**
 * Seconds without a word after which a line is cut. A phone that has lost the signal does not say goodbye, and would keep the object awake for as long as
 * nobody notices. The page says something every 30 seconds, but browsers let a page that is out of sight speak only once a minute.
 */
const SILENT = 150;
/** Seconds that somebody may take to say which room they want, or to leave when it has closed. */
const ROOMLESS = 20;
/**
 * Messages that may still come in over a line after its end: a phone that comes out of a dead spot has some hundreds to say. `shut`: when the game has had its
 * share of the day, and nobody plays any more.
 */
const LATE = { open: 3000, shut: 100 } as const;

/** Until when the arena is shut, as far as this copy of the Worker knows. To ask it every time would cost what is to be saved. */
let shutUntil = 0;

/**
 * The game on Cloudflare. The files of the page are served by Cloudflare itself and cost nothing; only the line to the server comes in here, and goes on to
 * the one object that holds all rooms. ponytail: one object for the whole world, near whoever came first. Its time is then within what a day on the free plan
 * has, whatever happens; with players on other continents it would take one for each, and a room code that says which.
 */
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname, host } = new URL(req.url);
    if (pathname !== "/ws") return env.ASSETS.fetch(req);
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    // Another site must not play on the free quota of this one.
    const origin = req.headers.get("origin");
    if (origin !== null && URL.parse(origin)?.host !== host) return new Response("Not from here", { status: 403 });
    const now = Date.now();
    if (now < shutUntil) return refuse(noneLeft(now));
    try {
      const res = await env.ARENA.getByName("all", { locationHint: "apac-se" }).fetch(req);
      if (res.status !== SHUT) return res;
    } catch (err) {
      console.error("The arena does not answer", err);
      // "Exceeded allowed volume of requests in Durable Objects free tier." Something else on the account can have used it up as well.
      if (!/free tier/i.test(String(err))) return refuse({ text: "The server does not answer. Try again in a minute." });
    }
    const why = noneLeft(now);
    shutUntil = why.again;
    return refuse(why);
  },
};
/** What the arena answers when the game has had its share of the day. */
const SHUT = 503;

const errorText = (why: Refusal) => JSON.stringify({ t: "error", ...why } satisfies ServerMsg);
/** Takes the line only to say why there is none: a page cannot read the answer to a WebSocket that was turned down. */
function refuse(why: Refusal): Response {
  const { 0: theirs, 1: ours } = new WebSocketPair();
  ours.accept();
  ours.send(errorText(why));
  ours.close(1013, "Try again later");
  return new Response(null, { status: 101, webSocket: theirs });
}

export class Arena extends DurableObject<Env> {
  private ground!: Ground;
  private lobby!: Lobby;
  private readonly budget: Budget;
  /** Everybody who is there: the address they come from, when they last said something, when they were last in a room, and how to end it. */
  private readonly lines = new Map<CloudSocket, { from: string; connection: Connection; heardAt: number; inRoomAt: number; end: () => void }>();
  private loop: ReturnType<typeof setInterval> | null = null;
  private stopping = false;
  /** When the last one left, when time was last counted, and when that was last written down. */
  private emptyAt = 0;
  private countedAt = 0;
  private savedAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.budget = new Budget(ctx.storage.kv.get<Spent>("spent") ?? { day: 0, requests: 0, seconds: 0 });
    void ctx.blockConcurrencyWhile(async () => {
      const [data, grid] = await Promise.all(["land.json", "land.bin"].map((name) => env.ASSETS.fetch(`https://assets/land/${name}`)));
      if (!data.ok || !grid.ok) throw new Error("The land is not among the files of this version");
      this.ground = new Ground(new Land((await data.json()) as LandData, await grid.arrayBuffer()));
      this.open();
    });
  }
  private open(): void {
    const shut = () => (this.budget.stage(Date.now()) === "open" ? null : noneLeft(Date.now()));
    this.lobby = new Lobby(this.ground, { most: MOST, record: (lines) => console.log(lines), sendsHome: true, shut });
  }

  async fetch(req: Request): Promise<Response> {
    const now = Date.now();
    this.budget.connection(now);
    if (this.budget.stage(now) === "shut") return new Response(null, { status: SHUT });
    const from = household(req.headers.get("cf-connecting-ip") ?? "");
    if (this.lines.size >= LINES || [...this.lines.values()].filter((l) => l.from === from).length >= FROM_ONE) return refuse({ text: "The server is full. Try again in a few minutes." });
    // What was left behind when everybody went is over by now.
    if (this.lines.size === 0 && now - this.emptyAt > EMPTY_SECONDS * 1000) this.open();
    const { 0: theirs, 1: ours } = new WebSocketPair();
    ours.binaryType = "arraybuffer";
    ours.accept();
    const open = () => ours.readyState === WebSocket.OPEN;
    const line: Line = {
      sendText: (text) => {
        if (open()) ours.send(text);
      },
      // A stalled phone gets fresh state when it recovers, not a pile of old snapshots.
      sendBytes: (bytes) => {
        if (open() && (ours.bufferedAmount ?? 0) < MAX_BACKLOG_BYTES) ours.send(bytes);
      },
      close: (code, reason) => end(code, reason),
    };
    const connection = new Connection(this.lobby, line, ALLOWED);
    const end = (code = 1000, reason = "") => {
      if (!this.lines.delete(ours)) return;
      connection.closed();
      if (open()) ours.close(code, reason);
      if (this.lines.size === 0) this.rest();
    };
    let late = 0;
    const entry = { from, connection, heardAt: now, inRoomAt: now, end };
    this.lines.set(ours, entry);
    ours.addEventListener("message", (e: MessageEvent<string | ArrayBuffer>) => {
      entry.heardAt = Date.now();
      this.budget.message(entry.heardAt);
      if (!this.lines.has(ours)) {
        if (++late > (this.budget.stage(entry.heardAt) === "shut" ? LATE.shut : LATE.open)) void this.stop();
        return;
      }
      connection.message(e.data);
      // The match goes on with what comes in as well, should the timer ever fail.
      this.step();
    });
    ours.addEventListener("close", () => end());
    ours.addEventListener("error", () => end());
    if (this.loop === null) {
      this.countedAt = this.savedAt = now;
      this.loop = setInterval(() => this.step(), DT * 1000);
    }
    return new Response(null, { status: 101, webSocket: theirs });
  }

  /** The clock stands still while code runs here, and only moves on between two events. */
  private step(): void {
    const now = Date.now();
    this.lobby.advance(now);
    if (now - this.countedAt < 1000) return;
    this.count(now);
    if (now - this.savedAt >= SAVE_EVERY * 1000) this.save(now);
    const shut = this.budget.stage(now) === "shut";
    for (const [line, l] of [...this.lines]) {
      if (l.connection.inRoom) l.inRoomAt = now;
      if (shut && line.readyState === WebSocket.OPEN) line.send(errorText(noneLeft(now)));
      if (shut || now - l.heardAt > SILENT * 1000 || now - l.inRoomAt > ROOMLESS * 1000) l.end();
    }
  }
  /**
   * Somebody goes on sending after the end of their line. A browser cannot do that, but Cloudflare delivers it all the same, and every message counts against
   * the day of the whole account. Only the end of the object takes such a line away. Whoever plays is back in the same room a second later.
   */
  private async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    console.error("Ends everything, to get rid of a line that does not end");
    this.rest();
    await this.ctx.storage.sync();
    this.ctx.abort("A line did not end");
  }
  private count(now: number): void {
    this.budget.awake(now, (now - this.countedAt) / 1000);
    this.countedAt = now;
  }
  private save(now: number): void {
    this.ctx.storage.kv.put("spent", this.budget.state);
    this.savedAt = now;
    console.log("Used up today", this.budget.state, "matches", [...this.lobby.rooms.values()].filter((r) => r.phase.name === "match").length, "lines", this.lines.size);
  }
  /**
   * Nobody is there. The clock stops, so that the object can go to sleep and costs nothing. Cloudflare lets timers stand anyway once the last line is closed.
   * So whoever gave up in the middle of a match is written down now: there may be no later.
   */
  private rest(): void {
    if (this.loop !== null) clearInterval(this.loop);
    this.loop = null;
    for (const room of this.lobby.rooms.values()) room.record();
    this.emptyAt = Date.now();
    this.count(this.emptyAt);
    this.save(this.emptyAt);
  }
}
