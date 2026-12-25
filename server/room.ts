import type { Input } from "../shared/body.ts";
import { encodeSnapshot, type ClientMsg, type GameEvent, type JoinMsg, type RoomMsg, type ServerMsg, type Standing } from "../shared/protocol.ts";
import { MODES, SLOTS, SNAP_EVERY, TICK_HZ, type Germ, type Mode } from "../shared/rules.ts";
import { gap, type V3 } from "../shared/math.ts";
import type { Fighter } from "./fighter.ts";
import { Match } from "./match.ts";
import type { Hosting } from "./lobby.ts";
import { PlayLog } from "./playlog.ts";
import type { Ground } from "./ground.ts";

export interface Socket {
  sendText(text: string): void;
  sendBytes(bytes: ArrayBuffer): void;
}
interface Client {
  id: number;
  key: string;
  name: string;
  germ: Germ;
  tint: number;
  team: number;
  touch: boolean;
  socket: Socket | null;
  fighter: Fighter | null;
  /** Whose eyes this client looks through once its own germ is gone. */
  watch: number | null;
  /** Has seen enough of the opening, or of the results. */
  skip: boolean;
  /** Clock of the last spot it marked for its team. */
  pingAt: number;
  /** Clock at which the line was lost. */
  leftAt: number;
}

/** What somebody comes back with. This also runs in the page, and one without https has no crypto.randomUUID. */
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

const LOBBY_SECONDS = 14;
const RESULT_SECONDS = 12;
/** How long a room waits before it asks again for a place among the running matches. */
const RETRY_SECONDS = 8;
/** A room stays this long after the last one has left: they may only have lost the signal. */
export const EMPTY_SECONDS = 20;
/** Someone who lost the line keeps their place this long, even when the room is full. */
const AWAY_SECONDS = 20;
/** A private room in which nobody starts a match closes after this. */
const IDLE_MINUTES = 20;
/** How long a dead player can keep watching bots before the rest is played out at once. */
const WATCH_SECONDS = 5;
const JOIN_MATCH_SECONDS = 75;
const PING_SECONDS = 0.6;
const QUIET_SECONDS = 30;
/** News of who is in the room goes out at most this often. */
const ROOM_EVERY = 3;

type Phase =
  | { name: "lobby"; endTick: number | null }
  /** `skipping`: only bots are left, and the rest is played at full speed. */
  | { name: "match"; match: Match; nobodySince: number | null; skipping: boolean }
  | { name: "results"; endTick: number; standings: Standing[] }
  | { name: "closed" };

/** One link, one group of people, match after match. */
export class Room {
  phase: Phase = { name: "lobby", endTick: null };
  private readonly clients = new Map<number, Client>();
  private nextId = 1;
  private hostId = 0;
  private clock = 0;
  private emptySince = 0;
  /** Clock at which the lobby opened. */
  private gatheringSince = 0;
  /** Someone came, went or changed, and the others do not know yet. */
  private log: PlayLog | null = null;
  private changed = false;

  constructor(
    readonly code: string,
    /** Only for those who have the link. */
    public isPrivate: boolean,
    private mode: Mode,
    private readonly ground: Ground,
    /** Whether the server can take on one more match. */
    private readonly mayStart: () => boolean,
    private readonly hosting: Hosting,
  ) {}

  get closed(): boolean {
    return this.phase.name === "closed";
  }
  private get people(): Client[] {
    return [...this.clients.values()].filter((c) => c.socket);
  }
  get size(): number {
    return this.people.length;
  }
  get skipping(): boolean {
    return this.phase.name === "match" && this.phase.skipping && this.size > 0;
  }

  /** Whether quick play may send someone here. */
  accepts(mode: Mode): boolean {
    if (this.isPrivate || this.mode !== mode || !this.hasPlace) return false;
    if (this.phase.name === "lobby") return true;
    return this.phase.name === "match" && this.phase.match.tickNo < this.phase.match.emptyTick + JOIN_MATCH_SECONDS * TICK_HZ && this.freeBots(this.phase.match) > 0;
  }
  /** Places are held for those who lost the line, but not for long once others want them. */
  private get hasPlace(): boolean {
    return this.clients.size < SLOTS || this.longGone !== undefined;
  }
  private get longGone(): Client | undefined {
    return [...this.clients.values()].filter((c) => !c.socket && this.clock - c.leftAt > AWAY_SECONDS * TICK_HZ).sort((a, b) => a.leftAt - b.leftAt)[0];
  }
  private freeBots(match: Match): number {
    const kept = this.kept();
    return match.fighters.filter((f) => f.mind && f.inPlay && !kept.has(f)).length;
  }
  private kept(): Set<Fighter> {
    return new Set([...this.clients.values()].flatMap((c) => (c.fighter ? [c.fighter] : [])));
  }

  // ---------- People ----------

  /** Returns the client id, or null when the room is full. */
  join(msg: JoinMsg, socket: Socket): number | null {
    // The old line may still look open: a phone that lost signal is back before the server notices.
    const back = msg.key ? [...this.clients.values()].find((c) => c.key === msg.key) : undefined;
    if (back) {
      back.socket = socket;
      this.keepHost(back);
      if (this.phase.name === "match" && back.fighter && back.fighter.life !== "dead") {
        this.phase.match.giveBack(back.fighter);
        this.resume(back);
      }
      this.welcome(back, false);
      return back.id;
    }
    if (!this.hasPlace) return null;
    if (this.clients.size >= SLOTS && this.longGone) this.clients.delete(this.longGone.id);
    const c: Client = {
      id: this.nextId++, key: newKey(), name: this.freeName(msg.name), germ: msg.germ, tint: msg.tint, team: 0, touch: msg.touch, socket, fighter: null, watch: null, skip: false, pingAt: -1e9, leftAt: 0,
    };
    c.team = this.freeTeam();
    this.clients.set(c.id, c);
    this.keepHost(c);
    if (this.phase.name === "lobby" && !this.isPrivate) {
      const soonest = this.clock + (this.phase.endTick === null ? LOBBY_SECONDS : 6) * TICK_HZ;
      this.phase.endTick = Math.max(this.phase.endTick ?? 0, soonest);
    }
    if (this.phase.name === "match") {
      const { match } = this.phase;
      const friend = this.people.find((p) => p !== c && p.fighter?.inPlay);
      if (new Set(match.fighters.filter((f) => f.inPlay).map((f) => f.team)).size > 2) {
        c.fighter = match.takeOver(c, friend?.fighter?.team ?? null, this.kept());
        if (c.fighter) this.resume(c);
      }
    }
    this.welcome(c, c.fighter !== null);
    return c.id;
  }

  /** A room always has a host, or nobody could start the next match. */
  private keepHost(c: Client): void {
    if (!this.clients.get(this.hostId)?.socket) this.hostId = c.id;
  }
  /** Someone plays again, so the match goes on at its normal speed. The others missed what happened while it ran fast. */
  private resume(by: Client): void {
    if (this.phase.name !== "match" || !this.phase.skipping) return;
    this.phase.skipping = false;
    this.phase.nobodySince = null;
    for (const p of this.people) if (p !== by) this.sendMatch(p, this.phase.match, false);
  }
  private welcome(c: Client, tookOver: boolean): void {
    this.tellRoom(c);
    this.changed = true;
    if (this.phase.name === "match") this.sendMatch(c, this.phase.match, tookOver);
    if (this.skipping) this.send(c, { t: "skipping" });
    if (this.phase.name === "results") this.send(c, { t: "results", standings: this.phase.standings });
  }

  /** `socket` is the line that closed. A player who already came back on a new one stays. */
  leave(id: number, socket: Socket): void {
    const c = this.clients.get(id);
    if (!c || c.socket !== socket) return;
    c.socket = null;
    c.leftAt = this.clock;
    if (this.phase.name === "match" && c.fighter && c.fighter.life !== "dead" && !c.fighter.mind) this.phase.match.leaveToBot(c.fighter);
    if (this.phase.name !== "match") this.clients.delete(id);
    if (this.hostId === id) this.hostId = this.people[0]?.id ?? 0;
    if (this.size === 0) this.emptySince = this.clock;
    this.countSkips();
    this.changed = true;
  }
  /** The opening ends early once everyone who is there has seen enough, and so do the results. */
  private countSkips(): void {
    if (this.size === 0) return;
    if (this.phase.name === "match" && this.people.every((p) => p.skip || !p.fighter)) this.phase.match.skipIntro();
    if (this.phase.name === "results" && this.people.every((p) => p.skip)) this.openLobby();
  }

  private freeName(name: string): string {
    const used = new Set([...this.clients.values()].map((c) => c.name));
    if (!used.has(name)) return name;
    for (let i = 2; ; i++) {
      const next = `${name.slice(0, 13)} ${i}`;
      if (!used.has(next)) return next;
    }
  }
  /** Fills teams that already have people, so friends on one link land together. */
  private freeTeam(): number {
    const size = MODES[this.mode];
    const counts = new Array<number>(SLOTS / size).fill(0);
    for (const c of this.clients.values()) counts[c.team]++;
    const started = counts.findIndex((n) => n > 0 && n < size);
    const team = started >= 0 ? started : counts.indexOf(0);
    if (team < 0) throw new Error("No free team in a room that is not full");
    return team;
  }

  handle(id: number, msg: Exclude<ClientMsg, JoinMsg>): void {
    const c = this.clients.get(id);
    if (!c) return;
    switch (msg.t) {
      case "sync":
        this.send(c, { t: "sync", at: msg.at });
        return;
      case "team": {
        const size = MODES[this.mode];
        if (this.phase.name !== "lobby" || msg.team >= SLOTS / size) return;
        if (c.team === msg.team || this.people.filter((p) => p.team === msg.team).length >= size) return;
        c.team = msg.team;
        this.changed = true;
        return;
      }
      case "start":
        if (this.phase.name === "lobby" && id === this.hostId) this.startMatch();
        return;
      case "invite":
        // Whoever asks friends to come waits for them. If somebody else is there already, the match begins as it would, and friends come into it.
        if (this.phase.name !== "lobby" || this.isPrivate || this.size > 1) return;
        this.isPrivate = true;
        this.phase.endTick = null;
        this.gatheringSince = this.clock;
        this.changed = true;
        return;
      case "skip":
        c.skip = true;
        this.countSkips();
        return;
      case "setup":
        if (this.phase.name !== "lobby" || id !== this.hostId || !this.isPrivate || msg.mode === this.mode) return;
        this.mode = msg.mode;
        this.people.forEach((p, i) => {
          p.team = Math.floor(i / MODES[this.mode]);
        });
        this.changed = true;
        return;
      case "germ":
        if (this.phase.name !== "lobby" || (c.germ === msg.germ && c.tint === msg.tint)) return;
        c.germ = msg.germ;
        c.tint = msg.tint;
        this.changed = true;
        return;
      case "watch": {
        if (this.phase.name !== "match") return;
        const all = this.watchable(c, this.phase.match);
        if (all.length > 0) c.watch = all[(all.findIndex((f) => f.id === c.watch) + 1) % all.length].id;
        return;
      }
      case "ping":
        if (this.phase.name !== "match" || !c.fighter || this.clock - c.pingAt < PING_SECONDS * TICK_HZ) return;
        c.pingAt = this.clock;
        for (const p of this.people) {
          if (p.fighter?.team === c.fighter.team) this.send(p, { t: "ev", list: [{ e: "ping", by: c.fighter.id, x: msg.x, y: msg.y, z: msg.z }] });
        }
        return;
    }
  }

  input(id: number, input: Input): void {
    const f = this.clients.get(id)?.fighter;
    if (this.phase.name === "match" && f) this.phase.match.receive(f, input);
  }

  // ---------- Clock ----------

  tick(): void {
    this.clock++;
    if (this.phase.name === "closed") return;
    if (this.size === 0) {
      // With nobody there the match stands still. It costs nothing, and whoever only lost the signal missed nothing.
      if (this.clock - this.emptySince > EMPTY_SECONDS * TICK_HZ) {
        // Whoever gives up in the middle is just who the flight recorder is for.
        this.record();
        this.phase = { name: "closed" };
      }
      return;
    }
    // Lines on which nothing is said for a minute and a half are cut on the way, and in a room where people wait nothing may be said for longer.
    if (this.phase.name !== "match" && this.clock % (QUIET_SECONDS * TICK_HZ) === 0) this.changed = true;
    if (this.changed && this.clock % ROOM_EVERY === 0) this.sendRoom();
    switch (this.phase.name) {
      case "lobby":
        if (this.clock - this.gatheringSince > IDLE_MINUTES * 60 * TICK_HZ) {
          this.end("The room closed because nobody started a match. Open the link again when everyone is there.");
          return;
        }
        if (this.phase.endTick !== null && this.clock >= this.phase.endTick) this.startMatch();
        return;
      case "match":
        this.runMatch(this.phase);
        return;
      case "results":
        if (this.clock >= this.phase.endTick) this.openLobby();
        return;
    }
  }

  /** Sends everybody away, with the reason. */
  end(text: string): void {
    this.broadcast({ t: "error", text });
    this.phase = { name: "closed" };
  }
  private startMatch(): void {
    if (this.phase.name !== "lobby" || this.size === 0) return;
    const people = this.people;
    const home = this.hosting.sendsHome && !this.isPrivate;
    const shut = this.hosting.shut();
    if (shut || (home && people.length === 1)) {
      this.broadcast(shut && !home ? { t: "error", ...shut } : { t: "alone" });
      this.phase = { name: "closed" };
      return;
    }
    if (!this.mayStart()) {
      // Many rooms can gather while few play. Whoever comes too late waits here and need not press anything again.
      this.phase.endTick = this.clock + RETRY_SECONDS * TICK_HZ;
      this.broadcast({ t: "notice", text: "The server is full. Your match starts as soon as another one ends." });
      this.changed = true;
      return;
    }
    const match = new Match(this.mode, people, Math.floor(Math.random() * 2 ** 31), this.ground);
    // Match keeps entrants in order, so the first fighters are the people.
    people.forEach((c, i) => {
      c.fighter = match.fighters[i];
      c.watch = null;
      c.skip = false;
    });
    this.phase = { name: "match", match, nobodySince: null, skipping: false };
    this.log = this.hosting.record && new PlayLog();
    this.sendRoom();
    for (const c of people) this.sendMatch(c, match, false);
  }

  private runMatch(phase: Extract<Phase, { name: "match" }>): void {
    const { match } = phase;
    if (phase.skipping) return;
    match.tick();
    if (match.tickNo % SNAP_EVERY === 0 || match.over) this.sendState(match);
    if (match.over) {
      this.finish(match);
      return;
    }
    if (this.people.some((c) => c.fighter && c.fighter.life !== "dead")) phase.nobodySince = null;
    else phase.nobodySince ??= this.clock;
    if (phase.nobodySince === null || this.clock - phase.nobodySince <= WATCH_SECONDS * TICK_HZ) return;
    phase.skipping = true;
    this.broadcast({ t: "skipping" });
  }
  /** Plays on by so many ticks. The lobby hands them out, so that many such rooms do not slow down the others. */
  fastForward(ticks: number): void {
    if (this.phase.name !== "match") return;
    const { match } = this.phase;
    for (let i = 0; i < ticks && !match.over; i++) match.tick();
    match.drain();
    if (!match.over) return;
    this.sendState(match);
    this.finish(match);
  }
  /** Writes down what became of everybody, if that has not been done yet. */
  record(): void {
    const lines = this.log?.lines() ?? "";
    if (lines !== "") this.hosting.record?.(lines);
    this.log = null;
  }
  private finish(match: Match): void {
    this.record();
    const standings = match.standings();
    for (const c of this.clients.values()) c.skip = false;
    this.phase = { name: "results", endTick: this.clock + RESULT_SECONDS * TICK_HZ, standings };
    this.broadcast({ t: "results", standings });
    this.sendRoom();
  }

  private openLobby(): void {
    for (const c of this.clients.values()) {
      c.fighter = null;
      if (!c.socket) this.clients.delete(c.id);
    }
    this.phase = { name: "lobby", endTick: this.isPrivate ? null : this.clock + LOBBY_SECONDS * TICK_HZ };
    this.gatheringSince = this.clock;
    this.sendRoom();
  }

  // ---------- Sending ----------

  private send(c: Client, msg: ServerMsg): void {
    c.socket?.sendText(JSON.stringify(msg));
  }
  private broadcast(msg: ServerMsg): void {
    const text = JSON.stringify(msg);
    for (const c of this.people) c.socket?.sendText(text);
  }
  private sendRoom(): void {
    this.changed = false;
    for (const c of this.people) this.tellRoom(c);
  }
  private tellRoom(c: Client): void {
    const { phase } = this;
    if (phase.name === "closed") return;
    const endTick = phase.name === "match" ? null : phase.endTick;
    const msg: RoomMsg = {
      t: "room", code: this.code, key: c.key, you: c.id, host: this.hostId, private: this.isPrivate, mode: this.mode, phase: phase.name,
      endsIn: endTick === null ? null : Math.max(0, (endTick - this.clock) / TICK_HZ), players: this.people.map(({ id, name, germ, tint, team }) => ({ id, name, germ, tint, team })),
    };
    this.send(c, msg);
  }
  private sendMatch(c: Client, match: Match, tookOver: boolean): void {
    this.send(c, {
      t: "match", mode: match.mode, private: this.isPrivate, you: c.fighter?.id ?? null, kills: c.fighter?.kills ?? 0, fighters: match.fighters.map((f) => f.info()), items: [...match.items.values()],
      downTick: match.downTick, emptyTick: match.emptyTick, flight: match.flight, fever: match.fever, drop: match.drop, burst: [...match.space.burst.keys()].filter((i) => match.space.burst[i]), tookOver,
    });
  }
  private sendState(match: Match): void {
    const events = match.drain();
    this.log?.see(match, events);
    for (const c of this.people) {
      const eyes = this.eyes(c, match);
      const own = events.filter((e) => concerns(e, c.fighter, eyes.body));
      if (own.length > 0) this.send(c, { t: "ev", list: own });
      c.socket?.sendBytes(encodeSnapshot(match.view(c.fighter, eyes), eyes.body));
    }
  }
  /** Whoever this client looks through: its own germ, the one it picked, whoever got it, or anyone still in play. */
  private eyes(c: Client, match: Match): Fighter {
    if (c.fighter && c.fighter.life !== "dead") return c.fighter;
    const all = this.watchable(c, match);
    const eyes = all.find((f) => f.id === c.watch) ?? all.find((f) => f.id === c.fighter?.lastHit?.by) ?? all.find((f) => !f.mind) ?? all[0] ?? match.fighters[0];
    c.watch = eyes.id;
    return eyes;
  }
  /** While a teammate is left it is only teammates, so that nobody can spy for them. */
  private watchable(c: Client, match: Match): Fighter[] {
    const mates = match.fighters.filter((f) => f.life !== "dead" && f.team === c.fighter?.team);
    return mates.length > 0 ? mates : match.fighters.filter((f) => f.inPlay);
  }
}

/** How far away the sights and sounds of a fight still matter. */
const EARSHOT = 170;
/** News for everyone goes to everyone. What happens at one spot only goes to those near it, or in it. */
function concerns(e: GameEvent, me: Fighter | null, eye: V3): boolean {
  switch (e.e) {
    case "hit":
    case "cellhit":
      return e.by === me?.id || (e.e === "hit" && e.to === me?.id) || gap(e, eye) < EARSHOT;
    case "cellkill":
    case "trait":
    case "boom":
      return gap(e, eye) < EARSHOT;
    case "strike":
      return gap({ x: e.pts[0], y: e.pts[1], z: e.pts[2] }, eye) < EARSHOT;
    default:
      return true;
  }
}
