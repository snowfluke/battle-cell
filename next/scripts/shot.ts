/**
 * Plays the real game in headless Chrome and takes screenshots. All jobs share one browser.
 *
 *   bun scripts/shot.ts <out-dir> <job> [job ...]
 *   job: menu:<device>   or   <germ>:<device>:<seconds,seconds,...>[:<mode>]
 *   device: desktop, phone or portrait
 *
 * Players drop at 5 s, run forward, and attack, so the shots show play and not a standing bug.
 */
import { mkdir } from "node:fs/promises";
import { chromium, type Browser } from "playwright-core";

const [out, ...jobs] = process.argv.slice(2);
const url = process.env.GAME_URL ?? "http://localhost:3000/";
const sizes = {
  desktop: { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  portrait: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
};

async function run(browser: Browser, job: string): Promise<string> {
  const [what, device = "desktop", at = "3", mode = "solo"] = job.split(":");
  const context = await browser.newContext(sizes[device as keyof typeof sizes]);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const problems: string[] = [];
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && problems.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page: ${e.stack ?? e.message}`));
  await page.addInitScript(
    ([g, m]) => localStorage.setItem("battlecell.settings", JSON.stringify({ name: "Tester", germ: g, tint: 0, mode: m })),
    [what === "menu" ? "virus" : what, mode],
  );
  const save = (name: string) => page.screenshot({ path: `${out}/${name}-${device}.png` });
  let fps = 0;
  try {
    await page.goto(url);
    await page.waitForSelector("#menu:not([hidden])");
    await page.waitForTimeout(900);
    if (what === "menu") await save("menu");
    else {
      await page.getByRole("button", { name: "Play with friends" }).click();
      await page.waitForSelector("#lobby:not([hidden])");
      await page.waitForTimeout(500);
      await save(`lobby-${mode}`);
      await page.getByRole("button", { name: "Start now" }).click();
      await page.waitForSelector("#hud:not([hidden])");
      const t0 = Date.now();
      let dropped = false;
      let turn = 0;
      for (const s of at.split(",").map(Number)) {
        while ((Date.now() - t0) / 1000 < s) {
          const now = Date.now() - t0;
          if (!dropped && now > 5000) {
            dropped = true;
            if (device === "desktop") {
              await page.keyboard.press("Space");
              await page.keyboard.down("KeyW");
            } else await page.locator("#btn-jump").tap();
          }
          if (dropped && now > 11000 && Math.floor(now / 1500) !== turn) {
            turn = Math.floor(now / 1500);
            if (device === "desktop") await page.keyboard.press(["KeyE", "KeyR", "Space"][turn % 3]);
            else if (await page.locator("#btn-attack").isVisible()) await page.locator("#btn-attack").tap();
          }
          await page.waitForTimeout(60);
        }
        await save(`${what}-${s}`);
      }
      fps = await page.evaluate(() => new Promise<number>((done) => {
        let n = 0;
        const from = performance.now();
        const f = () => (performance.now() - from > 1000 ? done(n) : (n++, requestAnimationFrame(f)));
        requestAnimationFrame(f);
      }));
    }
  } catch (err) {
    problems.unshift(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
    await save(`failed-${what}`);
    process.exitCode = 1;
  } finally {
    await context.close();
  }
  return `${job}  ${fps ? `${fps} fps  ` : ""}${problems.length ? [...new Set(problems)].slice(0, 8).join("\n  ") : "no console problems"}`;
}

await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio"] });
try {
  for (const line of await Promise.all(jobs.map((j) => run(browser, j)))) console.log(line);
} finally {
  await browser.close();
}
