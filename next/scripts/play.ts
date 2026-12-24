import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

/**
 * Plays the real game in a real browser and takes pictures.
 *   bun scripts/play.ts <folder> <germ>:<desktop|phone|tall>:<seconds,...>[:<mode>][:film][:stay]
 * An autopilot looks at the signs on the screen, turns towards them and swims, like a person would. Times count from the moment the needle
 * is ready; `film` keeps the opening and takes the times from its start; `stay` rides the needle to its end. GAME_URL picks another server.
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
  await page.evaluate(async ([g, m]) => {
    // A private room of our own, started at once.
    const buttons = [...document.querySelectorAll("button")];
    const own = buttons.find((b) => /private/i.test(b.textContent ?? ""));
    if (!own) throw new Error(`No button for a private room among: ${buttons.map((b) => b.textContent).join(" | ")}`);
    own.click();
    void g;
    void m;
  }, [germ, mode] as const);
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
  battlecell: { controls: { yaw: number; pitch: number }; stage: { chase: { camera: { fov: number; aspect: number } }; hud: unknown }; game(): { opening: boolean; skip(): void } | null };
}

/** Runs inside the page. It only uses what the HUD is told: signs with a kind and a place on the screen. */
function autopilot({ stay, pointer }: { stay: boolean; pointer: string }): void {
  type Sign = { kind: string; x: number; y: number; dist: number; edge: boolean; mine?: boolean; closed?: boolean; closing?: boolean };
  type State = { self: { health: number; level: number; weapon: unknown } | null; place: { in: string; organ?: string }; markers: Sign[]; locked: boolean; kills: number; alive: number; hint: string | null };
  const w = window as never as { battlecell: { controls: { yaw: number; pitch: number }; stage: { chase: { camera: { fov: number; aspect: number } }; hud: { update(s: State, dt: number): void } }; game(): { at: { x: number; y: number; z: number } } | null }; pilot: { report(): string; truth(): unknown } };
  const { controls, stage } = w.battlecell;
  const log: string[] = [];
  let last = "";
  const start = performance.now();
  let frames = 0;
  let level = 0;
  let attackHeld = false;
  const key = (code: string, down: boolean) => window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code, bubbles: true }));
  const held = new Set<string>();
  const hold = (code: string, on: boolean) => {
    if (on === held.has(code)) return;
    on ? held.add(code) : held.delete(code);
    key(code, on);
  };
  const attack = (on: boolean) => {
    if (on === attackHeld) return;
    attackHeld = on;
    // The mouse button needs a locked pointer, which a headless page does not get. The on-screen button does the same.
    const b = document.getElementById("btn-attack") as HTMLElement;
    b.dispatchEvent(new PointerEvent(on ? "pointerdown" : "pointerup", { bubbles: true, pointerId: 77, pointerType: pointer, clientX: 1, clientY: 1 }));
  };
  let lost = 0;
  let spotted = 0;
  /** Where it was, every five seconds. */
  const trail: string[] = [];
  let seen: State | null = null;
  const plain = stage.hud.update.bind(stage.hud);
  stage.hud.update = (s: State, dt: number) => {
    plain(s, dt);
    seen = s;
    frames++;
    const t = ((performance.now() - start) / 1000).toFixed(0);
    const now = `${s.place.in}${s.place.organ ? ` ${s.place.organ}` : ""}`;
    const { at } = w.battlecell.game() ?? {};
    if (at && performance.now() - spotted > 5000) {
      spotted = performance.now();
      trail.push([at.x, at.y, at.z].map(Math.round).join(","));
    }
    if (now !== last) log.push(`${t}s ${now}`);
    last = now;
    if (s.self && s.self.level > level) {
      level = s.self.level;
      log.push(`${t}s level ${level}`);
    }
    if (!s.self) {
      attack(false);
      hold("KeyW", false);
      return;
    }
    if (s.place.in === "needle") {
      hold("Space", performance.now() - start > 4500 && !stay);
      return;
    }
    // Outside the needle this key means "up".
    hold("Space", false);
    const pick = (kind: string) => s.markers.filter((m) => m.kind === kind).sort((a, b) => a.dist - b.dist)[0];
    const foe = pick("foe");
    const target = s.place.in === "trunk" ? s.markers.filter((m) => m.kind === "exit" && !m.closed && !m.closing).sort((a, b) => a.dist - b.dist)[0] : pick("way") ?? (foe && foe.dist < 34 ? foe : undefined) ?? pick("item") ?? pick("cell") ?? foe;
    attack(s.locked);
    lost = Math.max(0, lost - dt);
    if (target) {
      const f = Math.tan((stage.chase.camera.fov * Math.PI) / 360);
      const dx = (target.x / innerWidth - 0.5) * 2 * f * stage.chase.camera.aspect;
      const dy = (0.5 - target.y / innerHeight) * 2 * f;
      const k = Math.min(1, dt * 4);
      controls.yaw -= Math.atan(dx) * k;
      controls.pitch = Math.max(-1.2, Math.min(1.2, controls.pitch + Math.atan(dy) * k));
    } else if (s.place.in === "tissue") controls.yaw += dt * 0.5;
    const push = s.place.in === "blood" && s.hint?.includes("Push");
    if (push) controls.yaw += dt * 0.9;
    hold("KeyW", s.place.in !== "cell" && !(foe && target === foe && foe.dist < 12));
  };
  w.pilot = {
    truth: () => seen && {
      trail, place: seen.place, health: seen.self?.health ?? null, hint: seen.hint, screen: [innerWidth, innerHeight],
      signs: seen.markers.map((m) => ({ ...m, x: Math.round(m.x), y: Math.round(m.y), dist: Math.round(m.dist) })),
    },
    report: () => `${Math.round((frames / (performance.now() - start)) * 1000)} fps; ${log.join(", ")}`,
  };
}
