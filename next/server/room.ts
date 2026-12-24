import type { Input } from "../shared/body.ts";
import { encodeSnapshot, type ClientMsg, type GameEvent, type JoinMsg, type RoomMsg, type ServerMsg } from "../shared/protocol.ts";
import { MODES, SLOTS, SNAP_EVERY, TICK_HZ, type Germ, type Mode } from "../shared/rules.ts";
import { gap, type V3 } from "../shared/math.ts";
import type { World } from "../shared/world.ts";
import type { Fighter } from "./fighter.ts";
import { Match } from "./match.ts";
import type { Nav } from "./nav.ts";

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
  /** Wants the opening to end. */
  skip: boolean;
}

const LOBBY_SECONDS = 14;
const RESULT_SECONDS = 12;
const EMPTY_SECONDS = 20;
/** How long a dead player can keep watching bots before the rest is played out at once. */
const WATCH_SECONDS = 5;
const JOIN_MATCH_SECONDS = 75;
const SKIP_BUDGET_MS = 6;

type Phase =
  | { name: "lobby"; endTick: number | null }
  | { name: "match"; match: Match; nobodySince: number | null }
  | { name: "results"; endTick: number }
  | { name: "closed" };

/** One link, one group of people, match after match. */
export class Room {
  phase: Phase = { name: "lobby", endTick: null };
  private readonly clients = new Map<number, Client>();
  private nextId = 1;
  private hostId = 0;
  private clock = 0;
  private emptySince = 0;

  constructor(
    readonly code: string,
    readonly isPrivate: boolean,
    private mode: Mode,
    private readonly body: { world: World; nav: Nav },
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

  /** Whether quick play may send someone here. */
  accepts(mode: Mode): boolean {
    if (this.isPrivate || this.mode !== mode || this.size >= SLOTS) return false;
    if (this.phase.name === "lobby") return true;
    return this.phase.name === "match" && this.phase.match.tickNo < this.phase.match.emptyTick + JOIN_MATCH_SECONDS * TICK_HZ && this.freeBots(this.phase.match) > 0;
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
      if (this.phase.name === "match" && back.fighter && back.fighter.life !== "dead") this.phase.match.giveBack(back.fighter);
      this.welcome(back);
      return back.id;
    }
    if (this.size >= SLOTS) return null;
    const c: Client = {
      id: this.nextId++, key: crypto.randomUUID(), name: this.freeName(msg.name), germ: msg.germ, tint: msg.tint, team: 0, touch: msg.touch, socket, fighter: null, watch: null, skip: false,
    };
    c.team = this.freeTeam();
    this.clients.set(c.id, c);
    if (!this.clients.get(this.hostId)?.socket) this.hostId = c.id;
    if (this.phase.name === "lobby" && !this.isPrivate) {
      const soonest = this.clock + (this.phase.endTick === null ? LOBBY_SECONDS : 6) * TICK_HZ;
      this.phase.endTick = Math.max(this.phase.endTick ?? 0, soonest);
    }
    if (this.phase.name === "match") {
      const { match } = this.phase;
      const friend = this.people.find((p) => p !== c && p.fighter?.inPlay);
      if (new Set(match.fighters.filter((f) => f.inPlay).map((f) => f.team)).size > 2) {
        c.fighter = match.takeOver(c, friend?.fighter?.team ?? null, this.kept());
      }
    }
    this.welcome(c);
    return c.id;
  }

  private welcome(c: Client): void {
    this.sendRoom();
    if (this.phase.name === "match") this.sendMatch(c, this.phase.match, c.fighter !== null && this.phase.match.tickNo > 0);
  }

  /** `socket` is the line that closed. A player who already came back on a new one stays. */
  leave(id: number, socket: Socket): void {
    const c = this.clients.get(id);
    if (!c || c.socket !== socket) return;
    c.socket = null;
    if (this.phase.name === "match" && c.fighter && c.fighter.life !== "dead" && !c.fighter.mind) this.phase.match.leaveToBot(c.fighter);
    if (this.phase.name !== "match") this.clients.delete(id);
    if (this.hostId === id) this.hostId = this.people[0]?.id ?? 0;
    if (this.size === 0) this.emptySince = this.clock;
    this.sendRoom();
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
    for (const c of this.people) counts[c.team]++;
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
        if (this.people.filter((p) => p.team === msg.team).length >= size) return;
        c.team = msg.team;
        this.sendRoom();
        return;
      }
      case "start":
        if (this.phase.name === "lobby" && id === this.hostId) this.startMatch();
        return;
      case "skip":
        c.skip = true;
        if (this.phase.name === "match" && this.people.every((p) => p.skip || !p.fighter)) this.phase.match.skipIntro();
        return;
      case "setup":
        if (this.phase.name !== "lobby" || id !== this.hostId || !this.isPrivate) return;
        if (msg.mode !== this.mode) {
          this.mode = msg.mode;
          const everyone = this.people;
          everyone.forEach((p, i) => {
            p.team = Math.floor(i / MODES[this.mode]);
          });
        }
        this.sendRoom();
        return;
      case "germ":
        if (this.phase.name !== "lobby") return;
        c.germ = msg.germ;
        c.tint = msg.tint;
        this.sendRoom();
        return;
      case "watch":
        if (this.phase.name === "match" && msg.id < SLOTS) c.watch = msg.id;
        return;
      case "ping":
        if (this.phase.name !== "match" || !c.fighter) return;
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
      if (this.clock - this.emptySince > EMPTY_SECONDS * TICK_HZ) this.phase = { name: "closed" };
      if (this.phase.name !== "match") return;
    }
    switch (this.phase.name) {
      case "lobby":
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

  private startMatch(): void {
    if (this.phase.name !== "lobby" || this.size === 0) return;
    const people = this.people;
    const match = new Match(this.mode, people, Math.floor(Math.random() * 2 ** 31), this.body.world, this.body.nav);
    // Match keeps entrants in order, so the first fighters are the people.
    people.forEach((c, i) => {
      c.fighter = match.fighters[i];
      c.watch = null;
      c.skip = false;
    });
    this.phase = { name: "match", match, nobodySince: null };
    this.sendRoom();
    for (const c of people) this.sendMatch(c, match, false);
  }

  private runMatch(phase: Extract<Phase, { name: "match" }>): void {
    const { match } = phase;
    match.tick();
    const playing = this.people.some((c) => c.fighter && c.fighter.life !== "dead");
    if (playing) phase.nobodySince = null;
    else phase.nobodySince ??= this.clock;
    if (phase.nobodySince !== null && this.clock - phase.nobodySince > WATCH_SECONDS * TICK_HZ && !match.over) {
      if (this.clock - phase.nobodySince === WATCH_SECONDS * TICK_HZ + 1) this.broadcast({ t: "skipping" });
      const until = performance.now() + SKIP_BUDGET_MS;
      while (!match.over && performance.now() < until) match.tick();
      match.drain();
      if (!match.over) return;
    }
    if (match.tickNo % SNAP_EVERY === 0 || match.over) this.sendState(match);
    if (match.over) {
      this.broadcast({ t: "results", standings: match.standings() });
      this.phase = { name: "results", endTick: this.clock + RESULT_SECONDS * TICK_HZ };
      this.sendRoom();
    }
  }

  private openLobby(): void {
    for (const c of this.clients.values()) {
      c.fighter = null;
      if (!c.socket) this.clients.delete(c.id);
    }
    this.phase = { name: "lobby", endTick: this.isPrivate ? null : this.clock + LOBBY_SECONDS * TICK_HZ };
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
    const { phase } = this;
    if (phase.name === "closed") return;
    const endTick = phase.name === "match" ? null : phase.endTick;
    const players = this.people.map(({ id, name, germ, tint, team }) => ({ id, name, germ, tint, team }));
    for (const c of this.people) {
      const msg: RoomMsg = {
        t: "room", code: this.code, key: c.key, you: c.id, host: this.hostId, private: this.isPrivate, mode: this.mode,
        phase: phase.name, endsIn: endTick === null ? null : Math.max(0, (endTick - this.clock) / TICK_HZ), players,
      };
      this.send(c, msg);
    }
  }
  private sendMatch(c: Client, match: Match, tookOver: boolean): void {
    this.send(c, {
      t: "match", mode: match.mode, you: c.fighter?.id ?? null, fighters: match.fighters.map((f) => f.info()), items: [...match.items.values()],
      downTick: match.downTick, emptyTick: match.emptyTick, fever: match.fever, medicine: match.medicine, burst: [...match.space.burst.keys()].filter((i) => match.space.burst[i]), tookOver,
    });
  }
  private sendState(match: Match): void {
    const events = match.drain();
    for (const c of this.people) {
      const eyes = this.eyes(c, match);
      const own = events.filter((e) => concerns(e, c.fighter, eyes.body));
      if (own.length > 0) this.send(c, { t: "ev", list: own });
      c.socket?.sendBytes(encodeSnapshot(match.view(c.fighter, eyes), eyes.body));
    }
  }
  /** Whoever this client looks through: its own germ, the one it picked, a teammate, or anyone still in play. */
  private eyes(c: Client, match: Match): Fighter {
    if (c.fighter && c.fighter.life !== "dead") return c.fighter;
    const picked = c.watch === null ? undefined : match.fighters[c.watch];
    if (picked && picked.life !== "dead") return picked;
    const next = match.fighters.find((f) => f.life !== "dead" && f.team === c.fighter?.team) ?? match.fighters.find((f) => f.id === c.fighter?.lastHit?.by && f.inPlay) ?? match.fighters.find((f) => f.inPlay && !f.mind) ?? match.fighters.find((f) => f.inPlay);
    if (next) c.watch = next.id;
    return next ?? match.fighters[0];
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
