import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { NO_MARK } from "../shared/aim.ts";
import { join } from "node:path";
import { BTN, stepBody, type Body, type Input } from "../shared/body.ts";
import { ROOM_CODE, decodeInput, decodeSnapshot, encodeInput, type JoinMsg, type MatchMsg, type RoomMsg, type ServerMsg, type Snapshot } from "../shared/protocol.ts";
import { GERM } from "../shared/rules.ts";
import { Space, World, type WorldData } from "../shared/world.ts";

// All files run at once, and on a busy machine even loading the body can take longer than the usual five seconds.
setDefaultTimeout(40_000);

const PORT = 3977;
let server: Bun.Subprocess;

beforeAll(async () => {
  if (!(await Bun.file(join(import.meta.dir, "../dist/index.html")).exists())) throw new Error('Run "bun run build" before the online tests');
  server = Bun.spawn(["bun", join(import.meta.dir, "../server/index.ts")], { env: { ...process.env, PORT: String(PORT) }, stdout: "ignore", stderr: "inherit" });
  for (let i = 0; i < 500; i++) {
    const up = await fetch(`http://localhost:${PORT}/healthz`).then((r) => r.ok, () => false);
    if (up) return;
    await Bun.sleep(60);
  }
  throw new Error("The server did not start");
});
afterAll(() => server.kill());

/** A player without a screen. */
class Peer {
  room: RoomMsg | null = null;
  match: MatchMsg | null = null;
  error: string | null = null;
  snaps: Snapshot[] = [];
  events: string[] = [];
  readonly ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  constructor(join: Partial<JoinMsg>) {
    this.ws.binaryType = "arraybuffer";
    const msg: JoinMsg = { t: "join", name: "Peer", germ: "bacterium", tint: 0, code: null, mode: "duo", private: true, key: null, touch: false, ...join };
    this.ws.onopen = () => this.ws.send(JSON.stringify(msg));
    this.ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      if (typeof e.data !== "string") {
        this.snaps.push(decodeSnapshot(e.data));
        return;
      }
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.t === "room") this.room = m;
      else if (m.t === "match") this.match = m;
      else if (m.t === "error") this.error = m.text;
      else if (m.t === "ev") this.events.push(...m.list.map((x) => x.e));
    };
  }
  async until(what: string, ok: () => boolean, ms = 4000): Promise<void> {
    const end = performance.now() + ms;
    while (!ok()) {
      if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
      await Bun.sleep(8);
    }
  }
}

test("friends join by code, land on one team, play, and a late friend takes over a bot", async () => {
  const a = new Peer({ name: "Ana" });
  await a.until("room", () => a.room !== null);
  const code = a.room?.code ?? "";
  expect(code).toMatch(ROOM_CODE);
  const b = new Peer({ name: "Ben", code });
  await b.until("room", () => b.room?.players.length === 2);
  expect(b.room?.players.map((p) => p.team)).toEqual([0, 0]);

  // Only the host can start.
  b.ws.send(JSON.stringify({ t: "start" }));
  await Bun.sleep(120);
  expect(a.match).toBeNull();
  a.ws.send(JSON.stringify({ t: "start" }));
  await a.until("match", () => a.match !== null && b.match !== null && a.snaps.length > 2);
  // Only one of them has seen enough, so the film goes on.
  a.ws.send(JSON.stringify({ t: "skip" }));
  await Bun.sleep(150);
  expect(a.snaps[a.snaps.length - 1].tick).toBeLessThan(60);
  expect(a.match?.fighters).toHaveLength(24);
  expect(a.match?.fighters.filter((f) => f.bot)).toHaveLength(22);

  const late = new Peer({ name: "Cleo", code });
  await late.until("match", () => late.match !== null && late.snaps.some((s) => s.self !== null));
  expect(late.match?.tookOver).toBe(true);
  expect(late.match?.fighters.find((f) => f.id === late.match?.you)?.name).toBe("Cleo");

  // Ben's phone drops and comes back with its key: same germ as before.
  const mine = b.match?.you;
  const key = b.room?.key ?? null;
  b.ws.close();
  await Bun.sleep(150);
  const back = new Peer({ name: "Ben", code, key });
  await back.until("own germ back", () => back.match !== null && back.snaps.some((s) => s.self !== null));
  expect(back.match?.you).toBe(mine ?? -1);

  // The same again, but the server still believes the old line is open.
  const again = new Peer({ name: "Ben", code, key });
  await again.until("own germ again", () => again.match !== null && again.snaps.some((s) => s.self !== null));
  expect(again.match?.you).toBe(mine ?? -1);
  back.ws.close();
  await Bun.sleep(150);
  const seen = again.snaps.length;
  await again.until("still playing after the old line closed", () => again.snaps.slice(seen).some((s) => s.self !== null));
  expect(again.room?.players.filter((p) => p.name.startsWith("Ben"))).toHaveLength(1);
  for (const p of [a, late, again]) p.ws.close();
}, 15_000);

test("a wrong code gives a reason, and garbage does not take the server down", async () => {
  const p = new Peer({ code: "ZZZZZ" });
  await p.until("error", () => p.error !== null);
  expect(p.error).toContain("ZZZZZ");
  const raw = new WebSocket(`ws://localhost:${PORT}/ws`);
  await new Promise((r) => (raw.onopen = r));
  raw.send("{");
  raw.send(new Uint8Array(500));
  raw.send(JSON.stringify({ t: "join", mode: "__proto__" }));
  await Bun.sleep(80);
  expect((await fetch(`http://localhost:${PORT}/healthz`)).ok).toBe(true);
  raw.close();
  p.ws.close();
});

test("the opening ends early when everyone has seen enough, and the client's prediction matches the server", async () => {
  const p = new Peer({ mode: "solo", name: "Pat", germ: "bacterium" });
  await p.until("room", () => p.room !== null);
  p.ws.send(JSON.stringify({ t: "start" }));
  await p.until("match", () => p.match !== null && p.snaps.length > 0);
  const match = p.match as MatchMsg;
  const last = () => p.snaps[p.snaps.length - 1];
  expect(last().tick).toBeLessThan(match.downTick - 60);
  p.ws.send(JSON.stringify({ t: "skip" }));
  await p.until("the needle", () => last().tick >= match.downTick - 31, 1500);

  const world = new World((await Bun.file(new URL("../public/world/world.json", import.meta.url)).json()) as WorldData);
  const space = new Space(world);
  let seq = 0;
  const send = (i: Partial<Input>): Input => {
    const wire = encodeInput({ seq: ++seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, seenTick: 0, target: NO_MARK, ...i });
    p.ws.send(wire);
    const input = decodeInput(wire);
    if (!input) throw new Error("bad input");
    return input;
  };
  const me = () => last().fighters.find((f) => f.id === match.you);
  const pacer = setInterval(() => send({ yaw: 1, buttons: BTN.leave }), 33);
  await p.until("leaving the needle", () => me()?.life === "alive", 5000);
  clearInterval(pacer);
  await p.until("all inputs played", () => last().self?.ack === seq);
  // The push out of the needle fades within a second.
  await Bun.sleep(900);
  await p.until("a still start", () => last().self !== null);

  const start = last().self;
  if (!start) throw new Error("no self");
  const body: Body = { ...start.body };
  const at = new Map<number, Body>();
  for (let i = 0; i < 100; i++) {
    const input = send({ mz: 1, mx: Math.sin(i / 9), yaw: 1 + i / 25, pitch: Math.sin(i / 14) * 0.8, buttons: i === 50 ? BTN.dash : 0 });
    stepBody(body, input, space, { speed: GERM.bacterium.speed, rooted: false });
    at.set(input.seq, { ...body });
    await Bun.sleep(33);
  }
  await Bun.sleep(150);
  let compared = 0;
  let worst = 0;
  const places = new Set<number>();
  for (const s of p.snaps) {
    const guess = s.self ? at.get(s.self.ack) : undefined;
    if (!s.self || !guess) continue;
    // A bursting cell nearby or a hit moves the germ; nothing does that in the quiet start.
    compared++;
    places.add(s.self.body.where);
    worst = Math.max(worst, Math.hypot(guess.x - s.self.body.x, guess.y - s.self.body.y, guess.z - s.self.body.z));
  }
  console.log(`compared ${compared} snapshots in ${places.size} kinds of place, worst difference ${worst.toFixed(3)}`);
  expect(compared).toBeGreaterThan(20);
  expect(worst).toBeLessThan(0.05);
  p.ws.close();
}, 25_000);
