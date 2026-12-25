import { appendFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DIST } from "../scripts/build.ts";
import { Assets } from "./assets.ts";
import { Connection, MAX_MESSAGE_BYTES, type Allowance } from "./connection.ts";
import { loadLand } from "./land-file.ts";
import { Lobby, OWN } from "./lobby.ts";

const dev = process.argv.includes("--dev");
const port = Number(process.env.PORT ?? 3000);
const ALLOWED: Allowance = { aSecond: 150, atOnce: 1200 };
const MAX_BACKLOG_BYTES = 256 * 1024;
/** The flight recorder writes here, if anywhere: see playlog.ts. */
const file = process.env.PLAYLOG;
const record = file ? (lines: string) => void appendFile(file, lines).catch((err: unknown) => console.warn(`The match could not be written to ${file}`, err)) : null;
// In this order: loading the assets builds the client first in dev mode, and the land is read from that build.
const assets = await Assets.load(dev);
const lobby = new Lobby(await loadLand(join(DIST, "land")), { ...OWN, most: Number(process.env.MAX_MATCHES ?? OWN.most), record });

const server = Bun.serve<{ connection: Connection | null }>({
  port,
  idleTimeout: 60,
  async fetch(req, srv) {
    const { pathname } = new URL(req.url);
    if (pathname === "/ws") return srv.upgrade(req, { data: { connection: null } }) ? undefined : new Response("Expected a WebSocket", { status: 426 });
    if (pathname === "/healthz") return Response.json({ ok: true, rooms: lobby.rooms.size });
    return assets.respond(pathname, req);
  },
  websocket: {
    maxPayloadLength: MAX_MESSAGE_BYTES,
    idleTimeout: 30,
    open(ws) {
      ws.data.connection = new Connection(lobby, {
        sendText: (text) => void ws.send(text),
        // A stalled phone gets fresh state when it recovers, not a pile of old snapshots.
        sendBytes: (bytes) => {
          if (ws.getBufferedAmount() < MAX_BACKLOG_BYTES) ws.send(bytes);
        },
        close: (code, reason) => ws.close(code, reason),
      }, ALLOWED);
    },
    message(ws, raw) {
      ws.data.connection?.message(raw);
    },
    close(ws) {
      ws.data.connection?.closed();
    },
  },
});

const loop = setInterval(() => lobby.advance(performance.now()), 5);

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
