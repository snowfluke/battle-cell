import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { NO_MARK } from "../shared/aim.ts";
import { loadLand, type Ground } from "../server/land-file.ts";
import { Lobby } from "../server/lobby.ts";
import { Match } from "../server/match.ts";
import { PlayLog } from "../server/playlog.ts";
import type { Room, Socket } from "../server/room.ts";
import { decodeSnapshot, type JoinMsg, type MatchMsg, type RoomMsg, type ServerMsg, type Snapshot, type Standing } from "../shared/protocol.ts";
import { BTN } from "../shared/body.ts";
import { BITE, DROP, SLOTS, SNAP_EVERY, TICK_HZ } from "../shared/rules.ts";

// All files run at once, and on a busy machine even loading the land can take longer than the usual five seconds.
setDefaultTimeout(40_000);

let ground: Ground;
beforeAll(async () => {
  ground = await loadLand();
});

/** A player whose line is a function call, so a whole evening of matches fits into a second. */
class Guest implements Socket {
  room: RoomMsg | null = null;
  match: MatchMsg | null = null;
  results: Standing[] | null = null;
  snap: Snapshot | null = null;
  matches = 0;
  rooms = 0;
  pings = 0;
  notices: string[] = [];
  id = -1;
  sendText(text: string): void {
    const m = JSON.parse(text) as ServerMsg;
    if (m.t === "room") {
      this.room = m;
      this.rooms++;
    } else if (m.t === "match") {
      this.match = m;
      this.matches++;
    } else if (m.t === "results") this.results = m.standings;
    else if (m.t === "notice") this.notices.push(m.text);
    else if (m.t === "ev") this.pings += m.list.filter((e) => e.e === "ping").length;
  }
  sendBytes(bytes: ArrayBuffer): void {
    this.snap = decodeSnapshot(bytes);
  }
}
const ask = (o: Partial<JoinMsg>): JoinMsg => ({ t: "join", name: "Guest", germ: "virus", tint: 0, code: null, mode: "solo", private: true, key: null, touch: false, ...o });
function enter(lobby: Lobby, o: Partial<JoinMsg>): { guest: Guest; room: Room } {
  const msg = ask(o);
  const room = lobby.find(msg);
  if (typeof room === "string") throw new Error(room);
  const guest = new Guest();
  const id = room.join(msg, guest);
  if (id === null) throw new Error("full");
  guest.id = id;
  return { guest, room };
}
const seconds = (lobby: Lobby, n: number) => {
  for (let i = 0; i < n * TICK_HZ; i++) lobby.tick();
};
/** Seconds after a skipped opening by which the needle is empty and everybody is on the way down or on the land. */
const EMPTY = BITE.flight + 2;
const matchOf = (room: Room): Match => {
  if (room.phase.name !== "match") throw new Error(`No match, but ${room.phase.name}`);
  return room.phase.match;
};

test("a lone host who loses the line is still the host, and the match waits for them", () => {
  const lobby = new Lobby(ground);
  const { guest, room } = enter(lobby, {});
  room.handle(guest.id, { t: "start" });
  seconds(lobby, 2);
  const at = matchOf(room).tickNo;
  room.leave(guest.id, guest);
  seconds(lobby, 10);
  expect(matchOf(room).tickNo).toBe(at);
  const { guest: back } = enter(lobby, { code: room.code, key: guest.room?.key });
  expect(back.id).toBe(guest.id);
  expect(back.room?.host).toBe(back.id);
  expect(back.match?.tookOver).toBe(false);
  seconds(lobby, 1);
  expect(matchOf(room).tickNo).toBeGreaterThan(at);
  // Gone for good this time.
  room.leave(back.id, back);
  seconds(lobby, 21);
  expect(room.closed).toBe(true);
  expect(lobby.rooms.size).toBe(0);
});

test("a drop, a late friend and a return never put two solo players on one team or fill a room past its places", () => {
  const lobby = new Lobby(ground);
  const first = enter(lobby, { name: "A" });
  const { room } = first;
  const b = enter(lobby, { name: "B", code: room.code }).guest;
  room.handle(first.guest.id, { t: "start" });
  seconds(lobby, 1);
  room.leave(first.guest.id, first.guest);
  enter(lobby, { name: "C", code: room.code });
  enter(lobby, { name: "A", code: room.code, key: first.guest.room?.key });
  seconds(lobby, 1);
  expect(new Set(b.room?.players.map((p) => p.team)).size).toBe(3);

  const full = enter(lobby, { name: "0" });
  const others = Array.from({ length: SLOTS - 1 }, (_, i) => enter(lobby, { name: String(i + 1), code: full.room.code }).guest);
  full.room.handle(full.guest.id, { t: "start" });
  seconds(lobby, 1);
  full.room.leave(others[4].id, others[4]);
  expect(() => enter(lobby, { name: "one too many", code: full.room.code })).toThrow("full");
  expect(enter(lobby, { code: full.room.code, key: others[4].room?.key }).guest.id).toBe(others[4].id);
  // Someone who stays away gives up the place.
  full.room.leave(others[7].id, others[7]);
  seconds(lobby, 21);
  expect(enter(lobby, { name: "next in line", code: full.room.code }).guest.match?.you).not.toBeNull();
  expect(full.room.size).toBe(SLOTS);
});

test("the opening ends when the only one who still watched it leaves", () => {
  const lobby = new Lobby(ground);
  const { guest: a, room } = enter(lobby, { name: "A" });
  const { guest: b } = enter(lobby, { name: "B", code: room.code });
  room.handle(a.id, { t: "start" });
  room.handle(a.id, { t: "skip" });
  seconds(lobby, 0.5);
  expect(matchOf(room).tickNo).toBeLessThan(40);
  room.leave(b.id, b);
  seconds(lobby, 0.1);
  expect(matchOf(room).tickNo).toBeGreaterThan(matchOf(room).downTick - 2 * TICK_HZ);
});

test("the results end early once everybody who is there has seen enough", () => {
  const lobby = new Lobby(ground);
  const { guest: a, room } = enter(lobby, {});
  const { guest: b } = enter(lobby, { code: room.code });
  const { guest: c } = enter(lobby, { code: room.code });
  room.handle(a.id, { t: "start" });
  // Skipped the opening: that must not count for the results.
  for (const g of [a, b, c]) room.handle(g.id, { t: "skip" });
  const match = matchOf(room);
  for (const f of match.fighters.slice(1)) {
    if (f.life === "riding") f.setLife("alive");
    f.setLife("dead");
  }
  seconds(lobby, 1);
  expect(room.phase.name).toBe("results");
  room.handle(a.id, { t: "skip" });
  room.handle(b.id, { t: "skip" });
  expect(room.phase.name).toBe("results");
  // The last one who was still looking goes away.
  room.leave(c.id, c);
  expect(room.phase.name).toBe("lobby");
  expect(room.size).toBe(2);
});

test("the dead can step through everyone who is left, and both sides mean the same one", () => {
  const lobby = new Lobby(ground);
  const { guest, room } = enter(lobby, {});
  room.handle(guest.id, { t: "start" });
  const match = matchOf(room);
  match.skipIntro();
  seconds(lobby, EMPTY);
  const mine = match.fighters[guest.match?.you ?? -1];
  match.strike(mine, 9999, null, "fever", null, 0);
  seconds(lobby, 0.2);
  const seen = new Set<number>();
  for (let i = 0; i < 6; i++) {
    room.handle(guest.id, { t: "watch" });
    seconds(lobby, 0.1);
    const { snap } = guest;
    if (!snap) throw new Error("no picture");
    expect(snap.self).toBeNull();
    // Whoever is watched is in the picture.
    expect(snap.fighters.some((f) => f.id === snap.eye)).toBe(true);
    seen.add(snap.eye);
  }
  expect(seen.size).toBe(6);
  expect(seen.has(mine.id)).toBe(false);
});

test("bots play the rest at once; a late friend stops that, and one who comes in after the end sees the results", () => {
  const lobby = new Lobby(ground);
  const { guest, room } = enter(lobby, {});
  room.handle(guest.id, { t: "start" });
  const match = matchOf(room);
  match.skipIntro();
  seconds(lobby, EMPTY);
  match.strike(match.fighters[guest.match?.you ?? -1], 9999, null, "fever", null, 0);
  for (let i = 0; i < 6 * TICK_HZ && !room.skipping; i++) lobby.tick();
  expect(room.skipping).toBe(true);
  const { guest: friend } = enter(lobby, { name: "Friend", code: room.code });
  expect(friend.match?.tookOver).toBe(true);
  expect(room.skipping).toBe(false);
  // The first one missed what happened while the clock ran fast, so it gets the whole match again.
  expect(guest.matches).toBe(2);
  const before = match.tickNo;
  seconds(lobby, 1);
  expect(match.tickNo - before).toBeLessThanOrEqual(TICK_HZ + 1);

  room.leave(friend.id, friend);
  for (let i = 0; i < 4000 && room.phase.name === "match"; i++) lobby.tick();
  expect(room.phase.name).toBe("results");
  expect(guest.results).toHaveLength(SLOTS);
  const { guest: latest } = enter(lobby, { name: "Late", code: room.code });
  expect(latest.room?.phase).toBe("results");
  expect(latest.results).toHaveLength(SLOTS);
}, 30_000);

test("the flight recorder writes down what became of somebody, and no name", () => {
  const match = new Match("solo", [{ name: "Somebody", germ: "virus", tint: 0, team: 0, touch: false }], 5, ground);
  const log = new PlayLog();
  const [me, foe] = match.fighters;
  for (let t = 0; t < 40 * TICK_HZ; t++) {
    match.receive(me, { seq: t, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: match.tickNo, target: NO_MARK });
    match.tick();
    if (me.life === "alive" && foe.life === "alive" && t === 38 * TICK_HZ) match.strike(foe, 500, me, "attack", null, 0);
    if (t % SNAP_EVERY === 0) log.see(match, match.drain());
  }
  const [p] = log.summary();
  expect(log.summary()).toHaveLength(1);
  expect(p.kills).toBe(1);
  expect(p.firstKill).toBeCloseTo(p.firstHit as number, 5);
  expect(p.air + p.foot + p.river + p.cell).toBeGreaterThan(5);
  expect(JSON.stringify(p)).not.toContain("Somebody");
});

test("rooms that everybody left cost nothing, and many unwatched matches share one small budget", () => {
  const lobby = new Lobby(ground);
  const rooms = Array.from({ length: 8 }, () => enter(lobby, {}));
  for (const { guest, room } of rooms) {
    room.handle(guest.id, { t: "start" });
    matchOf(room).skipIntro();
  }
  seconds(lobby, EMPTY);
  for (const { guest, room } of rooms) matchOf(room).strike(matchOf(room).fighters[guest.match?.you ?? -1], 9999, null, "fever", null, 0);
  seconds(lobby, 5.2);
  expect(rooms.every(({ room }) => room.skipping)).toBe(true);
  const start = performance.now();
  for (let i = 0; i < 20; i++) lobby.tick();
  // 16 ms at the most, plus the one tick that was still running.
  expect((performance.now() - start) / 20).toBeLessThan(25);
  for (const { guest, room } of rooms) room.leave(guest.id, guest);
  const at = rooms.map(({ room }) => matchOf(room).tickNo);
  seconds(lobby, 2);
  expect(rooms.map(({ room }) => matchOf(room).tickNo)).toEqual(at);
}, 30_000);

test("someone who hammers the lobby or the map does not flood the others", () => {
  const lobby = new Lobby(ground);
  const { guest: a, room } = enter(lobby, { mode: "duo" });
  const { guest: b } = enter(lobby, { code: room.code });
  seconds(lobby, 0.2);
  const before = a.rooms;
  for (let i = 0; i < TICK_HZ; i++) {
    for (let k = 0; k < 5; k++) room.handle(b.id, { t: "germ", germ: k % 2 === 0 ? "virus" : "prion", tint: k });
    lobby.tick();
  }
  expect(a.rooms - before).toBeLessThanOrEqual(10);
  room.handle(a.id, { t: "start" });
  seconds(lobby, 0.2);
  for (let i = 0; i < TICK_HZ; i++) {
    room.handle(b.id, { t: "ping", x: 0, y: 0, z: 0 });
    lobby.tick();
  }
  expect(a.pings).toBeGreaterThan(0);
  expect(a.pings).toBeLessThanOrEqual(2);
});

test("a button tapped while the line stood still is not lost", () => {
  const match = new Match("solo", [{ name: "A", germ: "bacterium", tint: 0, team: 0, touch: false }], 5, ground);
  match.skipIntro();
  const [f] = match.fighters;
  let seq = 0;
  const input = (buttons = 0) => match.receive(f, { seq: ++seq, mx: 0, mz: 1, yaw: 0, pitch: 0, buttons, seenTick: match.tickNo, target: NO_MARK });
  // Out of the needle and down on the land.
  for (let i = 0; i < 60 * TICK_HZ && !(f.life === "alive" && f.body.ground); i++) {
    input();
    match.tick();
  }
  expect(f.body.ground).toBe(true);
  expect(f.body.dashCd).toBe(0);
  for (let i = 0; i < 10; i++) match.tick();
  for (let i = 0; i < 10; i++) input(i === 3 ? BTN.dash : 0);
  match.tick();
  match.tick();
  expect(f.body.dashCd).toBeGreaterThan(0);
});

test("a stalled line does not leave a player late for the rest of the match", () => {
  const match = new Match("solo", [{ name: "A", germ: "virus", tint: 0, team: 0, touch: false }], 5, ground);
  match.skipIntro();
  const [f] = match.fighters;
  let seq = 0;
  const input = () => match.receive(f, { seq: ++seq, mx: 0, mz: 1, yaw: 0, pitch: 0, buttons: 0, seenTick: match.tickNo, target: NO_MARK });
  for (let i = 0; i < 60; i++) {
    input();
    match.tick();
  }
  for (const stall of [4, 8, 30, 90]) {
    for (let i = 0; i < stall; i++) match.tick();
    for (let i = 0; i <= stall; i++) input();
    for (let i = 0; i < 10; i++) {
      match.tick();
      input();
    }
    match.tick();
    expect(seq - f.ack).toBeLessThanOrEqual(3);
  }
});

test("whoever comes back is told of the airdrop that is on its way, and how many they have killed", () => {
  const lobby = new Lobby(ground);
  const { guest, room } = enter(lobby, {});
  room.handle(guest.id, { t: "start" });
  seconds(lobby, 0.5);
  const match = matchOf(room);
  match.fighters[0].kills = 2;
  match.tickNo = match.emptyTick + (DROP.at[0] - 1) * TICK_HZ;
  seconds(lobby, 2);
  room.leave(guest.id, guest);
  const { guest: back } = enter(lobby, { code: room.code, key: guest.room?.key });
  expect(back.match?.drop?.list.length).toBe(DROP.weapons + DROP.membranes + DROP.sugar);
  expect(back.match?.kills).toBe(2);
});

test("a full server lets rooms gather, but starts no more matches than it can run", () => {
  const lobby = new Lobby(ground);
  // Nobody plays yet, so all of them get in.
  const all = Array.from({ length: 31 }, () => enter(lobby, { private: true }));
  for (const { room, guest } of all) room.handle(guest.id, { t: "start" });
  const late = all[30];
  expect(all.filter(({ room }) => room.phase.name === "match").length).toBe(30);
  expect(late.room.phase.name).toBe("lobby");
  expect(late.guest.notices.length).toBe(1);
  expect(typeof lobby.find(ask({ private: true }))).toBe("string");
  // As soon as others are done it starts by itself.
  for (const { room } of all.slice(0, 29)) room.phase = { name: "closed" };
  seconds(lobby, 9);
  expect(late.room.phase.name).toBe("match");
  expect(late.guest.matches).toBe(1);
});
