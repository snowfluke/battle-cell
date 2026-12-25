import { join } from "node:path";
import { chromium } from "playwright-core";

/**
 * Walk over the land without a server.
 *   bun scripts/fly.ts                                    open http://localhost:3121 in a browser
 * LAND_DIR=/some/folder shows a land baked there.
 *   bun scripts/fly.ts out.png "at=0,-250&yaw=20" ...     pictures of those views in one sheet, two per row ("low" for a phone). See client/dev/fly.ts
 */
const ROOT = join(import.meta.dir, "..");
const [out, ...views] = process.argv.slice(2);
const port = Number(process.env.PORT ?? 3121);
const built = await Bun.build({ entrypoints: [join(ROOT, "client/dev/fly.ts")], target: "browser" });
if (!built.success) throw new AggregateError(built.logs, "The fly page did not build");
const js = await built.outputs[0].text();
const server = Bun.serve({
  port,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/") return new Response(Bun.file(join(ROOT, "client/dev/fly.html")));
    if (pathname === "/fly.js") return new Response(js, { headers: { "content-type": "text/javascript" } });
    const file = pathname.startsWith("/land/") && process.env.LAND_DIR ? Bun.file(join(process.env.LAND_DIR, pathname.slice(6))) : Bun.file(join(ROOT, "public", pathname.replaceAll("..", "")));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
});
if (!out) console.log(`http://localhost:${port}/?at=0,-250   Ctrl+C stops it`);
else {
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  const shots: string[] = [];
  try {
    for (const [i, v] of views.entries()) {
      const low = new URLSearchParams(v).has("low");
      const page = await browser.newPage({ viewport: low ? { width: 844, height: 390 } : { width: 1280, height: 720 }, deviceScaleFactor: low ? 2 : 1 });
      page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && console.log(v, m.text().slice(0, 700)));
      page.on("pageerror", (e) => console.log(v, "ERROR", e.message));
      await page.goto(`http://localhost:${port}/?${v}&shot`);
      await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready, null, { timeout: 25000 }).catch(() => console.log(v, "never got ready"));
      console.log(v, await page.evaluate(() => (window as unknown as { report?: string }).report ?? "no report"));
      const path = `${out.replace(/\.png$/, "")}-${i}.png`;
      await page.screenshot({ path });
      shots.push(path);
      await page.close();
    }
  } finally {
    await browser.close();
    void server.stop(true);
  }
  if (shots.length > 1) {
    const cells = shots.map((_, i) => `[${i}]scale=1000:563:force_original_aspect_ratio=decrease,pad=1000:563:(ow-iw)/2:(oh-ih)/2[v${i}]`).join(";");
    const layout = shots.map((_, i) => `${(i % 2) * 1000}_${Math.floor(i / 2) * 563}`).join("|");
    await Bun.$`ffmpeg -y -loglevel error ${shots.flatMap((s) => ["-i", s])} -filter_complex ${`${cells};${shots.map((_, i) => `[v${i}]`).join("")}xstack=inputs=${shots.length}:layout=${layout}:fill=black`} ${out}`;
  } else if (shots.length === 1) await Bun.$`cp ${shots[0]} ${out}`;
}
