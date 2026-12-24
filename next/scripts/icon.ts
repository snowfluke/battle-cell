import { join } from "node:path";
import { chromium } from "playwright-core";

/** Takes the app icon from the real model: a virus, close up, on the colour of blood. A large one for installing, a small one for the tab.  bun scripts/icon.ts */
const ROOT = join(import.meta.dir, "..");
const page = `
import * as THREE from "three";
import { germPortrait } from "${ROOT}/client/render/germs-view.ts";
import { loadModels } from "${ROOT}/client/render/models.ts";
const canvas = document.querySelector("canvas");
const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
r.outputColorSpace = THREE.LinearSRGBColorSpace;
r.setPixelRatio(1); r.setSize(512, 512, false); r.setClearColor("#8f1f18");
const p = germPortrait(await loadModels(), "virus", 0);
p.resize(512, 512);
p.camera.position.multiplyScalar(0.82);
for (let i = 0; i < 20; i++) p.update(0.05);
r.render(p.scene, p.camera);
window.done = true;`;
const src = join(ROOT, "node_modules/.icon.ts");
await Bun.write(src, page);
const out = await Bun.build({ entrypoints: [src], target: "browser" });
await Bun.file(src).delete();
if (!out.success) throw new AggregateError(out.logs, "The icon page did not build");
const js = await out.outputs[0].text();
const server = Bun.serve({
  port: 3123,
  fetch: (req) => {
    const { pathname } = new URL(req.url);
    if (pathname === "/") return new Response('<canvas></canvas><script type="module" src="/i.js"></script>', { headers: { "content-type": "text/html" } });
    return pathname === "/i.js" ? new Response(js, { headers: { "content-type": "text/javascript" } }) : new Response(Bun.file(join(ROOT, "public", pathname.replaceAll("..", ""))));
  },
});
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu"] });
try {
  const p = await browser.newPage();
  p.on("pageerror", (e) => console.error(e.message));
  await p.goto("http://localhost:3123/");
  await p.waitForFunction(() => (window as unknown as { done?: boolean }).done, null, { timeout: 15000 });
  for (const [name, size] of [["icon", 512], ["icon-small", 180]] as const) {
    const url = await p.evaluate((px) => {
      const c = document.createElement("canvas");
      c.width = c.height = px;
      const g = c.getContext("2d");
      if (!g) throw new Error("No 2D canvas");
      g.imageSmoothingQuality = "high";
      g.drawImage(document.querySelector("canvas") as HTMLCanvasElement, 0, 0, px, px);
      return c.toDataURL("image/png");
    }, size);
    await Bun.write(join(ROOT, `public/${name}.png`), Buffer.from(url.split(",")[1], "base64"));
  }
} finally {
  await browser.close();
  void server.stop(true);
}
