import { join } from "node:path";
import { chromium, type Page } from "playwright-core";

/**
 * The maps without a server and without a match.
 *   bun scripts/map-shots.ts                                     open http://localhost:3121/?state=team&play in a browser
 *   bun scripts/map-shots.ts out.png "state=calm" ...            pictures of those in one sheet, two per row. See client/dev/map.ts
 * In a view, &size=phone or &size=upright takes a phone's screen, &corner only the upper left of it, and &dense=3 more pixels to the point.
 * BACKDROP=picture.png lies behind the maps, as the match does. LAND_DIR=/some/folder shows the picture of a land baked there.
 *   bun scripts/map-shots.ts check                               taps, drags and pinches the large map on all three screens, and looks that no name lies on another
 */
const ROOT = join(import.meta.dir, "..");
const [out, ...views] = process.argv.slice(2);
const port = Number(process.env.PORT ?? 3121);
/** Of the signs on the picture the map needs the colours and the font only, and so the page does without the rest of them and of the match. */
const coloursOnly: Bun.BunPlugin = {
  name: "colours",
  setup(build) {
    build.onLoad({ filter: /ui[/]markers[.]ts$/ }, async ({ path }) => {
      const part = /export const COLOR[\s\S]*?export const FONT[^\n]*\n/.exec(await Bun.file(path).text());
      if (!part) throw new Error("No colours in client/ui/markers.ts");
      return { contents: part[0], loader: "ts" };
    });
  },
};
const built = await Bun.build({ entrypoints: [join(ROOT, "client/dev/map.ts")], target: "browser", plugins: [coloursOnly] });
if (!built.success) throw new AggregateError(built.logs, "The map page did not build");
const js = await built.outputs[0].text();
const FILES: Record<string, string> = { "/": "client/dev/map.html", "/style.css": "client/style.css", "/index.html": "client/index.html" };
const server = Bun.serve({
  port,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/map.js") return new Response(js, { headers: { "content-type": "text/javascript" } });
    const file =
      pathname === "/backdrop.png" && process.env.BACKDROP ? Bun.file(process.env.BACKDROP)
      : pathname.startsWith("/land/") && process.env.LAND_DIR ? Bun.file(join(process.env.LAND_DIR, pathname.slice(6).replaceAll("..", "")))
      : Bun.file(join(ROOT, FILES[pathname] ?? join("public", pathname.replaceAll("..", ""))));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
});
const SIZES = {
  desktop: { width: 1280, height: 720, dense: 2 },
  phone: { width: 844, height: 390, dense: 3 },
  upright: { width: 390, height: 844, dense: 3 },
} as const;
/** What the checks look into. */
interface Inside {
  view: {
    open: boolean;
    wide: number;
    zoom: number;
    pan: { x: number; z: number };
    shown: { k: number; x: number; z: number; ox: number; oy: number };
    names: { text: string; at: { x: number; z: number }; w: number; h: number; dx: number; dy: number }[];
    large: HTMLCanvasElement;
  };
  state: { pin: { x: number; z: number } | null; flight: unknown };
}

async function check(page: Page, size: string, expect: (what: string, ok: boolean, detail?: unknown) => void): Promise<void> {
  const inside = <T>(read: (w: Inside) => T): Promise<T> => page.evaluate(`(${read.toString()})(window)`) as Promise<T>;
  const settle = () => page.waitForTimeout(150);
  /** Where a spot of the land is on the screen. */
  const spot = (x: number, z: number) =>
    page.evaluate(([x, z]) => {
      const { view } = window as unknown as Inside;
      const b = view.large.getBoundingClientRect();
      return { x: b.left + view.shown.ox + (x - view.shown.x) * view.shown.k, y: b.top + view.shown.oy + (z - view.shown.z) * view.shown.k };
    }, [x, z]);
  const tap = async (p: { x: number; y: number }) => {
    await page.mouse.click(p.x, p.y);
    await settle();
  };

  await page.click("#body");
  await settle();
  expect(`${size}: the corner map opens the large one`, await inside((w) => w.view.open));

  const overlaps = await inside((w) => {
    const bad: string[] = [];
    const { names, shown, large } = w.view;
    for (const z of [1, 1.1, 1.25, 1.4, 1.6, 1.8, 2, 2.3, 2.6, 3, 3.4, 4, 4.5, 5, 5.5, 6]) {
      for (const [i, a] of names.entries()) {
        for (const b of names.slice(i + 1)) {
          if (Math.abs((a.at.x - b.at.x) * shown.k * z + a.dx - b.dx) < (a.w + b.w) / 2 - 0.5 && Math.abs((a.at.z - b.at.z) * shown.k * z + a.dy - b.dy) < (a.h + b.h) / 2 - 0.5) bad.push(`${a.text}/${b.text} at ${z}`);
        }
      }
    }
    for (const n of names) {
      const x = shown.ox + (n.at.x - shown.x) * shown.k + n.dx;
      const y = shown.oy + (n.at.z - shown.z) * shown.k + n.dy;
      if (x - n.w / 2 < 0 || x + n.w / 2 > large.clientWidth || y - n.h / 2 < 0 || y + n.h / 2 > large.clientHeight) bad.push(`${n.text} off the screen`);
    }
    return bad;
  });
  expect(`${size}: ${await inside((w) => w.view.names.length)} names, none on another at any zoom, all on the screen`, overlaps.length === 0, overlaps);

  await tap(await spot(130, 300));
  const pin = await inside((w) => w.state.pin);
  expect(`${size}: a tap marks that spot`, pin !== null && Math.hypot(pin.x - 130, pin.z - 300) < 8, pin);
  expect(`${size}: and the map stays open`, await inside((w) => w.view.open));
  const head = await spot(130, 300);
  await tap({ x: head.x, y: head.y - 12 });
  expect(`${size}: a tap on the mark takes it away`, (await inside((w) => w.state.pin)) === null);
  await tap({ x: 8, y: page.viewportSize()!.height / 2 });
  expect(`${size}: a tap beside the body marks nothing`, (await inside((w) => w.state.pin)) === null);

  const middle = await spot(0, 0);
  await page.mouse.move(middle.x, middle.y);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -200);
  await settle();
  const zoomed = await inside((w) => w.view.zoom);
  expect(`${size}: the wheel zooms in`, zoomed > 2, zoomed);
  const under = await spot(0, 0);
  expect(`${size}: about the pointer`, Math.hypot(under.x - middle.x, under.y - middle.y) < 40, [middle, under]);
  const before = await spot(0, 0);
  await page.mouse.down();
  await page.mouse.move(middle.x + 40, middle.y - 60, { steps: 6 });
  await page.mouse.up();
  await settle();
  const after = await spot(0, 0);
  expect(`${size}: a drag moves the map`, Math.abs(after.y - before.y + 60) < 12, [before, after]);
  expect(`${size}: and marks nothing`, (await inside((w) => w.state.pin)) === null);
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 200);
  await settle();
  expect(`${size}: the wheel zooms out to the whole body`, (await inside((w) => w.view.zoom)) === 1);

  if (size !== "desktop") {
    const touch = await page.context().newCDPSession(page);
    const fingers = (type: "touchStart" | "touchMove" | "touchEnd", apart: number) =>
      touch.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [-1, 1].map((side, id) => ({ x: middle.x + side * apart, y: middle.y, id })) });
    await fingers("touchStart", 30);
    for (let apart = 36; apart <= 96; apart += 6) await fingers("touchMove", apart);
    await fingers("touchEnd", 0);
    await settle();
    const pinched = await inside((w) => w.view.zoom);
    expect(`${size}: two fingers zoom in`, pinched > 2, pinched);
    expect(`${size}: and mark nothing`, (await inside((w) => w.state.pin)) === null);
    const place = await spot(0, 0);
    await page.touchscreen.tap(place.x, place.y);
    await settle();
    expect(`${size}: one finger still marks, zoomed`, (await inside((w) => w.state.pin)) !== null);
  }

  await page.click("#btn-map-close");
  await settle();
  expect(`${size}: the cross closes it`, !(await inside((w) => w.view.open)));
  await page.keyboard.press("m");
  await settle();
  expect(`${size}: M opens it again, on the whole body`, await inside((w) => w.view.open && w.view.zoom === 1));
  await page.keyboard.press("m");

  // Out of the needle: the corner map closes in on the player.
  await page.evaluate(() => ((window as unknown as Inside).state.flight = null));
  await page.waitForTimeout(1200);
  expect(`${size}: the corner map closes in after the jump`, (await inside((w) => w.view.wide)) === 0);
}

if (out === "check") {
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  let failed = 0;
  const expect = (what: string, ok: boolean, detail?: unknown) => {
    if (!ok) failed++;
    console.log(ok ? "ok  " : "FAIL", what, ok || detail === undefined ? "" : JSON.stringify(detail));
  };
  try {
    for (const [name, size] of Object.entries(SIZES)) {
      const touch = name !== "desktop";
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, hasTouch: touch });
      page.on("pageerror", (e) => expect(`${name}: no errors`, false, e.message));
      await page.goto(`http://localhost:${port}/?state=needle${touch ? "&touch&notch" : ""}`);
      await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready, null, { timeout: 15000 });
      await check(page, name, expect);
      await page.close();
    }
  } finally {
    await browser.close();
    void server.stop(true);
  }
  process.exitCode = failed > 0 ? 1 : 0;
} else if (!out) console.log(`http://localhost:${port}/?state=team&play   Ctrl+C stops it`);
else {
  const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  const shots: string[] = [];
  try {
    for (const [i, v] of views.entries()) {
      const q = new URLSearchParams(v);
      const size = SIZES[(q.get("size") ?? "desktop") as keyof typeof SIZES];
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: Number(q.get("dense") ?? size.dense), hasTouch: q.has("touch") });
      page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && console.log(v, m.text().slice(0, 700)));
      page.on("pageerror", (e) => console.log(v, "ERROR", e.message));
      await page.goto(`http://localhost:${port}/?${v}`);
      await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready, null, { timeout: 15000 }).catch(() => console.log(v, "never got ready"));
      console.log(v, await page.evaluate(() => (window as unknown as { report?: string }).report ?? "no report"));
      const path = `${out.replace(/\.png$/, "")}-${i}.png`;
      await page.screenshot({ path, clip: q.has("corner") ? { x: 0, y: 0, width: 230, height: 230 } : undefined });
      shots.push(path);
      await page.close();
    }
  } finally {
    await browser.close();
    void server.stop(true);
  }
  if (shots.length > 1) {
    const first = new URLSearchParams(views[0]);
    const size = SIZES[(first.get("size") ?? "desktop") as keyof typeof SIZES];
    const [w, h] = first.has("corner") ? [460, 460] : size.width > size.height ? [1000, Math.round((1000 * size.height) / size.width)] : [size.width, size.height];
    const per = first.has("corner") || size.width < size.height ? 3 : 2;
    const cells = shots.map((_, i) => `[${i}]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w + 8}:${h + 8}:(ow-iw)/2:(oh-ih)/2:white[v${i}]`).join(";");
    const layout = shots.map((_, i) => `${(i % per) * (w + 8)}_${Math.floor(i / per) * (h + 8)}`).join("|");
    await Bun.$`ffmpeg -y -loglevel error ${shots.flatMap((s) => ["-i", s])} -filter_complex ${`${cells};${shots.map((_, i) => `[v${i}]`).join("")}xstack=inputs=${shots.length}:layout=${layout}:fill=black`} ${out}`;
  } else if (shots.length === 1) await Bun.$`cp ${shots[0]} ${out}`;
}
