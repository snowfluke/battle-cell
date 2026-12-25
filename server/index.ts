import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DIST } from "../scripts/build.ts";
import { decodeInput, type ServerMsg } from "../shared/protocol.ts";
import { DT } from "../shared/rules.ts";
import { Assets } from "./assets.ts";
import { loadLand } from "./land-file.ts";
import { Lobby } from "./lobby.ts";
import { parseClientMsg } from "./parse.ts";
import type { Room, Socket } from "./room.ts";

const dev = process.argv.includes("--dev");
const port = Number(process.env.PORT ?? 3000);
/** A phone sends 30 inputs a second. After a dead spot it sends all it saved up at once, and that is no attack either. */
const MESSAGES_PER_SECOND = 150;
const MESSAGES_AT_ONCE = 1200;
/** Wrong room codes before the line is cut, so nobody can try them all. */
const MAX_WRONG_CODES = 5;
const MAX_BACKLOG_BYTES = 256 * 1024;

interface Session {
  room: Room | null;
  socket: Socket | null;
  clientId: number;
  /** Messages it may still send at once, and when that was last worked out. */
  credit: number;
  creditAt: number;
  wrongCodes: number;
}

// In this order: loading the assets builds the client first in dev mode, and the land is read from that build.
const assets = await Assets.load(dev);
const lobby = new Lobby(await loadLand(join(DIST, "land")));

const server = Bun.serve<Session>({
  port,
  idleTimeout: 60,
  async fetch(req, srv) {
    const { pathname } = new URL(req.url);
    if (pathname === "/ws") {
      const ok = srv.upgrade(req, { data: { room: null, socket: null, clientId: 0, credit: MESSAGES_AT_ONCE, creditAt: performance.now(), wrongCodes: 0 } });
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
      s.credit = Math.min(MESSAGES_AT_ONCE, s.credit + ((now - s.creditAt) / 1000) * MESSAGES_PER_SECOND) - 1;
      s.creditAt = now;
      if (s.credit < 0) {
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
        if (msg.code && ++s.wrongCodes >= MAX_WRONG_CODES) ws.close(1008, "Too many wrong codes");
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
// The address that a phone on the same Wi-Fi can reach. Tunnels have a net of one (Tailscale came first on Windows), virtual machines one of their own, and 169.254 is a socket with nothing in it.
const lan = Object.entries(networkInterfaces())
  .filter(([name]) => !/^(vEthernet|VirtualBox|VMware|vmnet|docker|bridge|br-|veth)/i.test(name))
  .flatMap(([, list]) => list ?? [])
  .find((n) => n.family === "IPv4" && !n.internal && n.netmask !== "255.255.255.255" && !n.address.startsWith("169.254."))?.address;
console.log(`Battle Cell:         http://localhost:${server.port}${dev ? "  (dev: client rebuilt on every page load)" : ""}`);
if (lan) console.log(`On the same Wi-Fi:   http://${lan}:${server.port}`);
