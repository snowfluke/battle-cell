/** Puts the game on the internet from this computer, for as long as this runs: bun run share */
import { buildClient } from "./build.ts";

const port = process.env.PORT ?? "3000";
if (!Bun.which("cloudflared")) {
  console.error("This needs cloudflared. Install it with: brew install cloudflared");
  process.exit(1);
}
await buildClient(true);
const server = Bun.spawn(["bun", "server/index.ts"], { env: { ...process.env, PORT: port }, stdout: "ignore", stderr: "inherit" });
const tunnel = Bun.spawn(["cloudflared", "tunnel", "--no-autoupdate", "--url", `http://localhost:${port}`], { stdout: "ignore", stderr: "pipe" });
const stop = () => {
  tunnel.kill();
  server.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
void server.exited.then(stop);

/**
 * A new tunnel's name takes a few seconds to exist. Anyone who opens the link before that gets an
 * error their device then remembers, so the link is only shown once public DNS can answer for it.
 */
async function resolves(host: string): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: "application/dns-json" } }).catch(() => null);
    const answer = res?.ok ? ((await res.json()) as { Answer?: unknown[] }) : null;
    if (answer?.Answer?.length) return true;
    await Bun.sleep(750);
  }
  return false;
}
async function announce(url: string): Promise<void> {
  const ready = await resolves(new URL(url).hostname);
  console.log(`\nSend this link to your friends:\n\n  ${url}\n`);
  if (!ready) console.log("The link is slow to come up. If it does not open, wait a minute and try again.");
  console.log("Keep this window open while you play. Press Ctrl+C to stop.");
}

let shown = false;
let log = "";
const text = new TextDecoder();
for await (const chunk of tunnel.stderr) {
  log = (log + text.decode(chunk, { stream: true })).slice(-4000);
  const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log)?.[0];
  if (url && !shown) {
    shown = true;
    void announce(url);
  }
}
if (!shown) console.error(`The tunnel did not start:\n${log}`);
stop();
await server.exited;
// The wait for the name may still be running.
process.exit(shown ? 0 : 1);
