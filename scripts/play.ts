import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

/**
 * Plays the real game in a real browser and takes pictures.
 *   bun scripts/play.ts <folder> <germ>:<desktop|phone|tall>:<seconds,...>[:<mode>][:film][:stay]
 * An autopilot plays like somebody new: it holds "ahead", presses the action button when that lights up, and holds Attack while an enemy is in
 * sight. Times count from the moment the needle is ready; `film` keeps the opening and takes the times from its start; `stay` rides the needle
 * to its end. GAME_URL picks another server.
 * Next to each picture it writes what was really there, for checking what people make of the picture.
 */
const [folder, ...plans] = process.argv.slice(2);
if (!folder || plans.length === 0) throw new Error("Usage: bun scripts/play.ts <folder> virus:desktop:5,20,40");
await mkdir(folder, { recursive: true });
const url = process.env.GAME_URL ?? "http://localhost:3000";
const SIZES = { desktop: { width: 1280, height: 720 }, phone: { width: 844, height: 390 }, tall: { width: 390, height: 844 } } as const;

const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
try {
  await Promise.all(plans.map(run));
} finally {
  await browser.close();
}

async function run(plan: string): Promise<void> {
  const [germ, size, times, ...rest] = plan.split(":");
  const film = rest.includes("film");
  const stay = rest.includes("stay");
  const mode = rest.find((r) => r !== "film" && r !== "stay") ?? "solo";
  const device = size as keyof typeof SIZES;
  const touch = device !== "desktop";
  const context = await browser.newContext({ viewport: SIZES[device], deviceScaleFactor: touch ? 2 : 1, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  const trouble: string[] = [];
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && trouble.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => trouble.push(`ERROR ${e.message} ${e.stack?.split("\n")[1] ?? ""}`));
  await page.addInitScript(([g, m]) => localStorage.setItem("battlecell.settings", JSON.stringify({ name: "Tester", germ: g, mode: m, volume: 0.5 })), [germ, mode] as const);
  // A headless page never gets the mouse. A player who has clicked the picture has it, and no longer sees the request to do so.
  if (!touch) await page.addInitScript(() => Object.defineProperty(document, "pointerLockElement", { get: () => ((window as never as Handle).battlecell?.game()?.opening === false ? document.querySelector("canvas") : null) }));
  await page.goto(url);
  await page.waitForSelector("#menu:not([hidden])", { timeout: 20000 });
  await page.evaluate(() => {
    // A private room of our own, started at once.
    const buttons = [...document.querySelectorAll("button")];
    const own = buttons.find((b) => /private/i.test(b.textContent ?? ""));
    if (!own) throw new Error(`No button for a private room among: ${buttons.map((b) => b.textContent).join(" | ")}`);
    own.click();
  });
  await page.waitForSelector("#lobby:not([hidden])", { timeout: 8000 });
  await page.evaluate(() => {
    const start = [...document.querySelectorAll("#lobby button")].find((b) => /start/i.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
    if (!start) throw new Error("No start button in the lobby");
    start.click();
  });
  await page.waitForFunction(() => (window as never as Handle).battlecell?.game()?.opening === true, null, { timeout: 8000 });
  if (!film) {
    await page.evaluate(() => (window as never as Handle).battlecell.game()?.skip());
    await page.waitForFunction(() => (window as never as Handle).battlecell.game()?.opening === false, null, { timeout: 8000 });
  }
  await page.evaluate(autopilot, { stay, pointer: touch ? "touch" : "mouse" });
  const from = Date.now();
  for (const t of times.split(",").map(Number)) {
    await page.waitForTimeout(Math.max(0, from + t * 1000 - Date.now()));
    const [picture, truth] = await Promise.all([page.screenshot(), page.evaluate(() => (window as never as { pilot: { truth(): unknown } }).pilot.truth())]);
    await Bun.write(join(folder, `${germ}-${device}-${t}.png`), picture);
    await Bun.write(join(folder, `${germ}-${device}-${t}.json`), JSON.stringify(truth, null, 1));
  }
  const report = await page.evaluate(() => (window as never as { pilot: { report(): string } }).pilot.report());
  console.log(`${plan}\n  ${report}\n  ${trouble.length === 0 ? "no console problems" : [...new Set(trouble)].slice(0, 6).join("\n  ")}`);
  await context.close();
}

interface Handle {
  battlecell: { game(): { opening: boolean; skip(): void } | null };
}

/** Runs inside the page. It only uses what the HUD is told: the button, and signs with a kind and a place on the screen. */
function autopilot({ stay, pointer }: { stay: boolean; pointer: string }): void {
  type Sign = { kind: string; x: number; y: number; dist: number; edge: boolean; walled?: boolean };
  type State = {
    self: { health: number; strain: number } | null; place: { in: string; organ?: string }; markers: Sign[]; kills: number; alive: number; hint: string | null;
    act: { label: string; tone: string; busy: boolean } | null;
  };
  const w = window as never as { battlecell: { stage: { hud: { update(s: State, dt: number): void } }; game(): { at: { x: number; y: number; z: number } } | null }; pilot: { report(): string; truth(): unknown } };
  const { hud } = w.battlecell.stage;
  /** How long the button has to be lit before somebody new presses it. */
  const NOTICE_MS = 700;
  const log: string[] = [];
  let last = "";
  const start = performance.now();
  let frames = 0;
  let level = 0;
  let kills = 0;
  const held = new Set<string>();
  const hold = (code: string, on: boolean) => {
    if (on === held.has(code)) return;
    on ? held.add(code) : held.delete(code);
    window.dispatchEvent(new KeyboardEvent(on ? "keydown" : "keyup", { code, bubbles: true }));
  };
  // The mouse button needs a locked pointer, which a headless page does not get. The on-screen buttons do the same.
  const finger = (id: string, pointerId: number, down: boolean) => {
    const o = { bubbles: true, pointerId, pointerType: pointer, clientX: 1, clientY: 1 };
    (document.getElementById(id) as HTMLElement).dispatchEvent(new PointerEvent(down ? "pointerdown" : "pointerup", o));
    if (!down) window.dispatchEvent(new PointerEvent("pointerup", o));
  };
  let attacks = false;
  const attack = (on: boolean) => {
    if (on !== attacks) finger("btn-attack", 77, on);
    attacks = on;
  };
  let lit = "";
  let litAt = 0;
  let spotted = 0;
  /** Where it was, every five seconds. */
  const trail: string[] = [];
  let seen: State | null = null;
  const plain = hud.update.bind(hud);
  hud.update = (s: State, dt: number) => {
    plain(s, dt);
    seen = s;
    frames++;
    const now = performance.now();
    const note = (text: string) => log.push(`${((now - start) / 1000).toFixed(0)}s ${text}`);
    const place = `${s.place.in}${s.place.organ ? ` ${s.place.organ}` : ""}`;
    if (place !== last) note(place);
    last = place;
    const { at } = w.battlecell.game() ?? {};
    if (at && now - spotted > 5000) {
      spotted = now;
      trail.push([at.x, at.y, at.z].map(Math.round).join(","));
    }
    if (s.self && Math.floor(s.self.strain) > level) note(`level ${(level = Math.floor(s.self.strain))}`);
    if (s.kills > kills) note(`kill ${(kills = s.kills)}`);
    hold("KeyW", s.self !== null && s.place.in !== "needle");
    attack(s.self !== null && s.markers.some((m) => m.kind === "foe" && !m.edge && !m.walled && m.dist < 45));
    const button = s.self && s.act && !s.act.busy && s.act.tone !== "quiet" && !(stay && s.place.in === "needle") ? s.act.label : "";
    if (button !== lit) {
      lit = button;
      litAt = now;
    } else if (button && now - litAt > NOTICE_MS) {
      litAt = now;
      finger("btn-act", 78, true);
      finger("btn-act", 78, false);
    }
  };
  w.pilot = {
    truth: () => seen && {
      trail, place: seen.place, health: seen.self?.health ?? null, act: seen.act, hint: seen.hint, screen: [innerWidth, innerHeight],
      signs: seen.markers.map((m) => ({ ...m, x: Math.round(m.x), y: Math.round(m.y), dist: Math.round(m.dist) })),
    },
    report: () => `${Math.round((frames / (performance.now() - start)) * 1000)} fps; ${log.join(", ")}`,
  };
}
