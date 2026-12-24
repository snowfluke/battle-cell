import { NoToneMapping, OrthographicCamera, PerspectiveCamera, Scene, SRGBColorSpace, WebGLRenderer, HemisphereLight, DirectionalLight, Mesh, Box3, Vector3 } from "three";
import type { LootKind } from "../shared/items.ts";
import type { RoomMsg, ServerMsg } from "../shared/protocol.ts";
import { Sounds } from "./audio.ts";
import { Game } from "./game.ts";
import { Controls } from "./input.ts";
import { Net } from "./net.ts";
import { propMaterial, shared } from "./render/materials.ts";
import { loadModels, type Models } from "./render/models.ts";
import { Stage } from "./render/stage.ts";
import { LOOT_MODEL } from "./render/things.ts";
import { loadSettings, saveSettings } from "./settings.ts";
import { byId, setText, show } from "./ui/dom.ts";
import { Hud, type Thumbs } from "./ui/hud.ts";
import { LobbyView, Menu, ResultsView, SettingsView } from "./ui/menu.ts";

const settings = loadSettings();
const canvas = byId<HTMLCanvasElement>("view");
const coarse = matchMedia("(pointer: coarse)").matches;

// ---------- Renderer ----------

const renderer = new WebGLRenderer({ canvas, antialias: !coarse, alpha: true, powerPreference: "high-performance", stencil: false });
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = NoToneMapping;
const scene = new Scene();
const camera = new PerspectiveCamera(70, 1, 0.12, 700);
let scale = 1;

function detail(): "low" | "high" {
  return settings.graphics === "auto" ? (coarse ? "low" : "high") : settings.graphics;
}
function resize(): void {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, detail() === "low" ? 1.5 : 2) * scale);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // Tall screens would see a sliver with a fixed vertical angle, so keep the horizontal one instead.
  camera.fov = w >= h ? 66 : Math.min(88, (Math.atan(Math.tan((52 * Math.PI) / 360) / camera.aspect) * 360) / Math.PI);
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);

/** Item pictures for the HUD are taken from the real models, once, at start. */
function takeThumbs(models: Models): Thumbs {
  const studio = new Scene();
  studio.add(new HemisphereLight("#ffffff", "#b48ad8", 2.1));
  const key = new DirectionalLight("#ffffff", 2);
  key.position.set(1, 2, 2);
  studio.add(key);
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
  const material = propMaterial({ glow: 0.15 });
  renderer.setPixelRatio(1);
  renderer.setSize(128, 128, false);
  renderer.setClearColor(0x000000, 0);
  const out: Partial<Thumbs> = { bare: "" };
  for (const [kind, model] of Object.entries(LOOT_MODEL) as [LootKind, string][]) {
    const m = new Mesh(models.geometry(model), material);
    m.rotation.set(0.5, kind === "sugar" ? 0.3 : kind === "membrane" ? 0.5 : -0.9, 0);
    studio.add(m);
    const box = new Box3().setFromObject(m, true);
    const mid = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const half = Math.max(size.x, size.y) * 0.54;
    Object.assign(cam, { left: -half, right: half, top: half, bottom: -half });
    cam.position.set(mid.x, mid.y, mid.z + 10);
    cam.updateProjectionMatrix();
    renderer.render(studio, cam);
    out[kind] = canvas.toDataURL("image/png");
    studio.remove(m);
  }
  material.dispose();
  return out as Thumbs;
}

// ---------- The app ----------

const sounds = new Sounds();
const controls = new Controls(canvas, byId("stick"), byId("knob"));
const root = document.documentElement;

let models: Models;
let hud: Hud;
let stage: Stage | null = null;
let game: Game | null = null;
let net: Net | null = null;
let room: RoomMsg | null = null;
let noticeTimer = 0;

function notice(text: string): void {
  const n = byId("notice");
  setText(n, text);
  show(n, true);
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => show(n, false), 5000);
}
function applySettings(): void {
  sounds.setVolume(settings.volume);
  controls.look = settings.look;
  saveSettings(settings);
  if (!room) showOwnGerm();
}
function showOwnGerm(): void {
  stage?.setGuests([{ id: 0, name: settings.name || "You", germ: settings.germ, tint: settings.tint, relation: "self" }]);
}
function openStage(): void {
  game?.dispose();
  game = null;
  stage ??= new Stage(scene, models, detail());
  sounds.ambience("tissue");
  sounds.music("music_lobby");
}

function toMenu(): void {
  net?.close();
  net = null;
  room = null;
  history.replaceState(null, "", location.pathname);
  openStage();
  showOwnGerm();
  results.visible(false);
  lobby.visible(false);
  menu.visible(true);
}

function connect(o: { code: string | null; private: boolean }): void {
  sounds.unlock();
  net?.close();
  if (coarse && document.fullscreenEnabled && !document.fullscreenElement) void root.requestFullscreen().catch(() => {});
  const line = new Net(
    { t: "join", name: settings.name, germ: settings.germ, tint: settings.tint, code: o.code, mode: settings.mode, private: o.private, key: null },
    {
      message: (m) => onMessage(m),
      snapshot: (s) => game?.onSnapshot(s),
      lost: () => notice("Connection lost. Reconnecting"),
      closed: (reason) => {
        toMenu();
        notice(reason);
      },
    },
  );
  net = line;
}

function onMessage(m: ServerMsg): void {
  switch (m.t) {
    case "room": {
      const first = room === null;
      room = m;
      if (first) history.replaceState(null, "", `${location.pathname}?r=${m.code}`);
      menu.visible(false);
      if (m.phase === "lobby") {
        openStage();
        results.visible(false);
        const mine = m.players.find((p) => p.id === m.you)?.team;
        const order = [...m.players].sort((a, b) => Number(b.id === m.you) - Number(a.id === m.you) || Number(b.team === mine) - Number(a.team === mine));
        stage?.setGuests(order.map((p) => ({ id: p.id, name: p.name, germ: p.germ, tint: p.tint, relation: p.id === m.you ? "self" : p.team === mine ? "mate" : "enemy" })));
        lobby.render(m);
        lobby.visible(true);
      } else lobby.visible(false);
      if (m.phase === "results" && m.endsIn !== null) results.endsIn(m.endsIn);
      return;
    }
    case "match":
      stage?.dispose();
      stage = null;
      game?.dispose();
      lobby.visible(false);
      results.visible(false);
      if (!net) throw new Error("A match arrived without a connection");
      game = new Game({ scene, camera, models, sounds, hud, controls, net, detail: detail() }, m);
      lastMe = m.you;
      return;
    case "ev":
      game?.onEvents(m.list);
      return;
    case "skipping":
      hud.message("Only bots are left. Skipping to the end", 8);
      return;
    case "results": {
      game?.end();
      const won = m.standings[0]?.members.some((x) => x.id === lastMe) ?? false;
      sounds.play(won ? "win" : "lose");
      results.render(m.standings, lastMe);
      results.visible(true);
      return;
    }
    case "error":
    case "sync":
      return;
  }
}
let lastMe: number | null = null;

async function invite(): Promise<void> {
  if (!room) return;
  const url = `${location.origin}${location.pathname}?r=${room.code}`;
  if (coarse && navigator.share) {
    // Rejects when the player closes the share sheet, which is not an error.
    await navigator.share({ title: "Battle Cell", url }).catch(() => {});
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    notice("Invite link copied");
  } catch {
    // Clipboard access needs HTTPS. Show the link so it can be copied by hand.
    prompt("Copy this link", url);
  }
}

const invited = /^[A-Za-z]{4}$/.exec(new URLSearchParams(location.search).get("r") ?? "")?.[0].toUpperCase() ?? null;
const settingsView = new SettingsView(settings, coarse, { changed: applySettings, leave: toMenu });
const openSettings = () => {
  if (document.pointerLockElement) document.exitPointerLock();
  settingsView.open(game !== null);
};
const menu = new Menu(settings, invited, { changed: () => { applySettings(); sounds.play("ui"); }, play: connect, settings: openSettings });
const lobby = new LobbyView({
  start: () => net?.send({ t: "start" }),
  leave: toMenu,
  team: (team) => net?.send({ t: "team", team }),
  setup: (mode) => net?.send({ t: "setup", mode }),
  invite: () => void invite(),
});
const results = new ResultsView({ leave: toMenu });
controls.onMenu = openSettings;
byId("btn-menu").addEventListener("click", openSettings);
byId("watch-leave").addEventListener("click", () => connect({ code: null, private: false }));
for (const kind of ["pointerdown", "keydown"]) addEventListener(kind, () => sounds.unlock(), { capture: true });

// ---------- Loop ----------

let last = 0;
let slow = 0;
let fast = 0;
/** Trades sharpness for smoothness: sustained slow frames lower the resolution, sustained fast ones raise it. */
function adapt(dt: number): void {
  if (document.hidden || dt > 0.2) return;
  slow = dt > 1 / 42 ? slow + dt : Math.max(0, slow - dt * 2);
  fast = dt < 1 / 55 ? fast + dt : 0;
  if (slow > 1.5 && scale > 0.5) {
    scale = Math.max(0.5, scale * 0.82);
    slow = 0;
    resize();
  } else if (fast > 12 && scale < 1) {
    scale = Math.min(1, scale * 1.15);
    fast = 0;
    resize();
  }
}
/** Pixels hidden by whichever panel is open over the stage. */
function covered(): { left: number; bottom: number } {
  const panel = [byId("strip"), byId("lobby"), byId("results")].find((p) => p.offsetParent !== null || p.getClientRects().length > 0);
  if (!panel) return { left: 0, bottom: 0 };
  const r = panel.getBoundingClientRect();
  return r.width > innerWidth * 0.8 ? { left: 0, bottom: r.height } : { left: r.width, bottom: 0 };
}
function frame(ms: number): void {
  requestAnimationFrame(frame);
  const t = ms / 1000;
  const dt = Math.min(0.1, Math.max(0.001, t - last));
  adapt(t - last);
  last = t;
  shared.uTime.value = t % 1000;
  if (game) game.frame(dt, t);
  else stage?.update(camera, dt, t, covered());
  show(byId("look-hint"), game !== null && controls.enabled && !controls.touch && document.pointerLockElement === null);
  root.classList.toggle("touch", controls.touch);
  renderer.render(scene, camera);
}

async function boot(): Promise<void> {
  const text = byId("boot-text");
  const [loaded] = await Promise.all([loadModels((done, total) => setText(text, `Loading ${Math.round((done / total) * 100)}%`)), document.fonts.ready]);
  models = loaded;
  hud = new Hud(takeThumbs(models), controls);
  resize();
  applySettings();
  openStage();
  showOwnGerm();
  show(byId("boot"), false);
  menu.visible(true);
  requestAnimationFrame(frame);
}
boot().catch((err: unknown) => {
  console.error(err);
  setText(byId("boot-text"), "The game could not load. Check your connection and reload the page.");
});
