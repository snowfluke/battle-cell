import * as THREE from "three";
import type { RoomMsg, ServerMsg } from "../shared/protocol.ts";
import { Space, World, type WorldData } from "../shared/world.ts";
import { Sounds } from "./audio.ts";
import { ChaseCamera } from "./camera.ts";
import { Coach } from "./coach.ts";
import { Game, type Stage } from "./game.ts";
import { Controls } from "./input.ts";
import { Opener } from "./intro/opener.ts";
import { Net } from "./net.ts";
import { Fx } from "./render/fx.ts";
import { GermsView } from "./render/germs-view.ts";
import { ImmuneView } from "./render/immune-view.ts";
import { ItemsView } from "./render/items-view.ts";
import { loadModels } from "./render/models.ts";
import { NeedleView } from "./render/needle-view.ts";
import { ShotsView } from "./render/shots-view.ts";
import { QUALITY, WorldView } from "./render/world-view.ts";
import { loadSettings, saveSettings } from "./settings.ts";
import { MenuScene, type Guest } from "./stage.ts";
import { byId, setText, show } from "./ui/dom.ts";
import { Hud } from "./ui/hud.ts";
import { LobbyView, Menu, ResultsView, SettingsView } from "./ui/menu.ts";

const settings = loadSettings();
const canvas = byId<HTMLCanvasElement>("view");
const coarse = matchMedia("(pointer: coarse)").matches;
const root = document.documentElement;

// ---------- Renderer ----------

const quality = (): "low" | "high" => (settings.graphics === "auto" ? (coarse ? "low" : "high") : settings.graphics);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !coarse, powerPreference: "high-performance", stencil: false });
// The shaders write finished display colours.
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setClearColor("#1c0b26");
let scale = 1;

const sounds = new Sounds();
const controls = new Controls(canvas, byId("stick"), byId("knob"));

let stage: Stage;
let menuScene: MenuScene;
let game: Game | null = null;
let net: Net | null = null;
let room: RoomMsg | null = null;
let lastMe: number | null = null;
let noticeTimer = 0;

function resize(): void {
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality() === "low" ? 1.5 : 2) * scale);
  renderer.setSize(innerWidth, innerHeight, false);
  stage?.chase.resize(innerWidth, innerHeight);
  stage?.opener.resize(innerWidth, innerHeight);
}
window.addEventListener("resize", resize);

function notice(text: string): void {
  const n = byId("notice");
  setText(n, text);
  show(n, true);
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => show(n, false), 5000);
}

// ---------- Menu, lobby and match ----------

const ownGerm = (): Guest => ({ id: 0, name: settings.name || "You", germ: settings.germ, tint: settings.tint, side: "me" });

function applySettings(): void {
  sounds.setVolume(settings.volume);
  controls.look = settings.look;
  game?.setAuto(settings.auto);
  saveSettings(settings);
  if (!room) menuScene.setGuests([ownGerm()]);
}
function openMenuScene(): void {
  game?.dispose();
  game = null;
  controls.enabled = false;
  if (document.pointerLockElement) document.exitPointerLock();
  stage.space.burst.fill(0);
  stage.space.shut.fill(0);
  sounds.place("blood", "skin");
  sounds.music("lobby", 0);
}
function toMenu(): void {
  net?.close();
  net = null;
  room = null;
  history.replaceState(null, "", location.pathname);
  openMenuScene();
  menuScene.setGuests([ownGerm()]);
  results.visible(false);
  lobby.visible(false);
  menu.visible(true);
}

function connect(o: { code: string | null; private: boolean }): void {
  sounds.unlock();
  net?.close();
  if (coarse && document.fullscreenEnabled && !document.fullscreenElement) void root.requestFullscreen().catch(() => {});
  // The film and the rest of the body arrive while people gather.
  void stage.opener.load().catch((err: unknown) => console.error(err));
  void stage.world.load("trunk");
  net = new Net(
    { t: "join", name: settings.name, germ: settings.germ, tint: settings.tint, code: o.code, mode: settings.mode, private: o.private, key: null, touch: controls.touch },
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
}

function onMessage(m: ServerMsg): void {
  switch (m.t) {
    case "room": {
      const first = room === null;
      room = m;
      if (first) history.replaceState(null, "", `${location.pathname}?r=${m.code}`);
      menu.visible(false);
      if (m.phase === "lobby") {
        if (game) openMenuScene();
        results.visible(false);
        const mine = m.players.find((p) => p.id === m.you)?.team;
        const order = [...m.players].sort((a, b) => Number(b.id === m.you) - Number(a.id === m.you) || Number(b.team === mine) - Number(a.team === mine));
        menuScene.setGuests(order.map((p) => ({ id: p.id, name: p.name, germ: p.germ, tint: p.tint, side: p.id === m.you ? "me" : p.team === mine ? "mate" : "foe" })));
        lobby.render(m);
        lobby.visible(true);
      } else lobby.visible(false);
      if (m.phase === "results" && m.endsIn !== null) results.endsIn(m.endsIn);
      return;
    }
    case "match":
      game?.dispose();
      lobby.visible(false);
      results.visible(false);
      if (!net) throw new Error("A match arrived without a connection");
      game = new Game(stage, net, m, settings.auto);
      lastMe = m.you;
      return;
    case "ev":
      game?.onEvents(m.list);
      return;
    case "skipping":
      stage.hud.banner("Only bots are left. Skipping to the end", "plain", 8);
      return;
    case "results": {
      game?.end();
      if (document.pointerLockElement) document.exitPointerLock();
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
const menu = new Menu(settings, invited, {
  changed: () => {
    applySettings();
    sounds.play("ui");
  },
  play: connect,
  settings: openSettings,
});
const lobby = new LobbyView({
  start: () => net?.send({ t: "start" }),
  leave: toMenu,
  team: (team) => net?.send({ t: "team", team }),
  setup: (mode) => net?.send({ t: "setup", mode }),
  germ: (germ, tint) => {
    settings.germ = germ;
    settings.tint = tint;
    saveSettings(settings);
    net?.send({ t: "germ", germ, tint });
  },
  invite: () => void invite(),
});
const results = new ResultsView({ leave: toMenu });
controls.onMenu = openSettings;
controls.onMap = () => stage.hud.toggleMap();
controls.onTap = () => (game?.opening ? game.skip() : game?.next());
byId("btn-menu").addEventListener("click", openSettings);
for (const kind of ["pointerdown", "keydown"]) window.addEventListener(kind, () => sounds.unlock(), { capture: true });
window.addEventListener("keydown", () => game?.opening && game.skip());

// ---------- Loop ----------

let last = 0;
let slow = 0;
let fast = 0;
/** Trades sharpness for smoothness: sustained slow frames lower the resolution, sustained fast ones raise it. */
function adapt(dt: number): void {
  if (document.hidden || dt > 0.2) return;
  slow = dt > 1 / 42 ? slow + dt : Math.max(0, slow - dt * 2);
  fast = dt < 1 / 55 ? fast + dt : 0;
  if (slow > 1.5 && scale > 0.45) {
    scale = Math.max(0.45, scale * 0.82);
    slow = 0;
    resize();
  } else if (fast > 12 && scale < 1) {
    scale = Math.min(1, scale * 1.15);
    fast = 0;
    resize();
  }
}
/** Pixels hidden by whichever panel is open over the picture. */
function covered(): { left: number; bottom: number } {
  const panel = [byId("strip"), byId("lobby"), byId("results")].find((p) => p.getClientRects().length > 0);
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
  if (game) game.frame(dt, t);
  else {
    const cam = menuScene.update(dt, t, covered());
    renderer.render(stage.scene, cam);
  }
  const opening = game?.opening ?? false;
  show(byId("opening"), opening);
  if (opening) {
    const { text, share } = stage.opener.scaleBar;
    setText(byId("scale-text"), text);
    byId("scale-bar").style.width = `${Math.round(share * innerWidth)}px`;
  }
  show(byId("look-hint"), game !== null && !opening && controls.enabled && !controls.touch && document.pointerLockElement === null);
  root.classList.toggle("touch", controls.touch);
}

async function boot(): Promise<void> {
  const text = byId("boot-text");
  const [data, models] = await Promise.all([
    fetch("/world/world.json").then((r) => {
      if (!r.ok) throw new Error(`world.json: ${r.status}`);
      return r.json() as Promise<WorldData>;
    }),
    loadModels((done, total) => setText(text, `Loading ${Math.round((done / total) * 100)}%`)),
    document.fonts.ready,
  ]);
  const space = new Space(new World(data));
  const scene = new THREE.Scene();
  const q = quality();
  const vec = (p: [number, number, number]) => ({ x: p[0], y: p[1], z: p[2] });
  stage = {
    renderer, scene, space, world: new WorldView(space, QUALITY[q]), germs: new GermsView(models, q), items: new ItemsView(models), immune: new ImmuneView(space, q), shots: new ShotsView(q), fx: new Fx(q),
    needle: new NeedleView(vec(data.needle.from), vec(data.needle.to)), opener: new Opener(renderer, q), chase: new ChaseCamera(), hud: new Hud(controls), controls, sounds, coach: new Coach(),
  };
  stage.hud.onLeave = () => connect({ code: null, private: false });
  scene.add(stage.world.scene, stage.germs.group, stage.items.group, stage.immune.group, stage.shots.group, stage.fx.group, stage.needle.group);
  stage.needle.group.visible = false;
  menuScene = new MenuScene(space, stage.world, stage.germs);
  await stage.world.load("skin");
  resize();
  applySettings();
  openMenuScene();
  show(byId("boot"), false);
  menu.visible(true);
  requestAnimationFrame(frame);
}
boot().catch((err: unknown) => {
  console.error(err);
  setText(byId("boot-text"), "The game could not load. Check your connection and reload the page.");
});
