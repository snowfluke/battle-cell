import { networkInterfaces } from "node:os";
import { decodeInput, type ServerMsg } from "../shared/protocol.ts";
import { DT } from "../shared/rules.ts";
import { Assets } from "./assets.ts";
import { loadBody } from "./body-file.ts";
import { Lobby } from "./lobby.ts";
import { parseClientMsg } from "./parse.ts";
import type { Room, Socket } from "./room.ts";

const dev = process.argv.includes("--dev");
const port = Number(process.env.PORT ?? 3000);
/** A phone sends 30 inputs a second. Several times that is not a phone. */
const MAX_MESSAGES_PER_SECOND = 150;
const MAX_BACKLOG_BYTES = 256 * 1024;

interface Session {
  room: Room | null;
  socket: Socket | null;
  clientId: number;
  windowStart: number;
  count: number;
}

const lobby = new Lobby(await loadBody());
const assets = await Assets.load(dev);

const server = Bun.serve<Session>({
  port,
  idleTimeout: 60,
  async fetch(req, srv) {
    const { pathname } = new URL(req.url);
    if (pathname === "/ws") {
      const ok = srv.upgrade(req, { data: { room: null, socket: null, clientId: 0, windowStart: 0, count: 0 } });
      return ok ? undefined : new Response("Expected a WebSocket", { status: 426 });
    }
    if (pathname === "/healthz") return Response.json({ ok: true, rooms: lobby.rooms.size });
    return assets.respond(pathname, req);
  },
  websocket: {
    maxPayloadLength: 2048,
    idleTimeout: 30,
    message(ws, raw) {
      const s = ws.data;
      const now = performance.now();
      if (now - s.windowStart > 1000) {
        s.windowStart = now;
        s.count = 0;
      }
      if (++s.count > MAX_MESSAGES_PER_SECOND) {
        ws.close(1008, "Too many messages");
        return;
      }
      if (typeof raw !== "string") {
        const input = decodeInput(raw);
        if (input && s.room) s.room.input(s.clientId, input);
        return;
      }
      const msg = parseClientMsg(raw);
      if (!msg) return;
      if (msg.t !== "join") {
        s.room?.handle(s.clientId, msg);
        return;
      }
      if (s.room) return;
      const fail = (text: string) => ws.send(JSON.stringify({ t: "error", text } satisfies ServerMsg));
      const room = lobby.find(msg);
      if (typeof room === "string") {
        fail(room);
        return;
      }
      const socket: Socket = {
        sendText: (text) => void ws.send(text),
        // A stalled phone gets fresh state when it recovers, not a pile of old snapshots.
        sendBytes: (bytes) => {
          if (ws.getBufferedAmount() < MAX_BACKLOG_BYTES) ws.send(bytes);
        },
      };
      const id = room.join(msg, socket);
      if (id === null) {
        fail(`Room ${room.code} is full.`);
        return;
      }
      s.room = room;
      s.socket = socket;
      s.clientId = id;
    },
    close(ws) {
      const { room, socket, clientId } = ws.data;
      if (room && socket) room.leave(clientId, socket);
    },
  },
});

let due = performance.now();
const loop = setInterval(() => {
  const now = performance.now();
  // After a long stall, resume from now instead of replaying the gap.
  if (now - due > 500) due = now;
  while (due <= now) {
    lobby.tick();
    due += DT * 1000;
  }
}, 5);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    clearInterval(loop);
    void server.stop(true);
    process.exit(0);
  });
}
const lan = Object.values(networkInterfaces()).flatMap((n) => n ?? []).find((n) => n.family === "IPv4" && !n.internal)?.address;
console.log(`Battle Cell:         http://localhost:${server.port}${dev ? "  (dev: client rebuilt on every page load)" : ""}`);
if (lan) console.log(`On the same Wi-Fi:   http://${lan}:${server.port}`);
