import * as THREE from "three";
import { PROTOCOL, ROOM_CODE, type FighterInfo, type JoinMsg, type RoomMsg, type ServerMsg } from "../shared/protocol.ts";
import { Land, Space } from "../shared/land.ts";
import { Ways } from "../shared/ways.ts";
import { Alone } from "./alone.ts";
import { Sounds } from "./audio.ts";
import { ChaseCamera } from "./camera.ts";
import { Coach } from "./coach.ts";
import { Game, type Stage } from "./game.ts";
import { Controls } from "./input.ts";
import { Opener } from "./intro/opener.ts";
import { Net, type Link } from "./net.ts";
import { Fx } from "./render/fx.ts";
import { GermsView } from "./render/germs-view.ts";
import { ImmuneView } from "./render/immune-view.ts";
import { ItemsView } from "./render/items-view.ts";
import { loadLand } from "./render/land/files.ts";
import { Beacon } from "./render/beacon.ts";
import { LandView, QUALITY } from "./render/land-view.ts";
import { loadModels } from "./render/models.ts";
import { NeedleView } from "./render/needle-view.ts";
import { env } from "./render/shaders.ts";
import { Shadows } from "./render/shadows.ts";
import { ShotsView } from "./render/shots-view.ts";
import { loadSettings, saveSettings } from "./settings.ts";
import { MenuScene } from "./stage.ts";
import { byId, setText, show } from "./ui/dom.ts";
import { Hud } from "./ui/hud.ts";
import { LobbyView, Menu, ResultsView, SettingsView } from "./ui/menu.ts";

const settings = loadSettings();
const canvas = byId<HTMLCanvasElement>("view");
const coarse = matchMedia("(pointer: coarse)").matches;
const root = document.documentElement;

// ---------- Renderer ----------

const quality = (): "low" | "high" => (settings.graphics === "auto" ? (coarse ? "low" : "high") : settings.graphics);
const renderer = makeRenderer();
function makeRenderer(): THREE.WebGLRenderer {
  try {
    return new THREE.WebGLRenderer({ canvas, antialias: !coarse, powerPreference: "high-performance", stencil: false });
  } catch (err) {
    setText(byId("boot-text"), "This browser cannot draw the game, because it has no WebGL 2. Update the browser, or turn on hardware acceleration in its settings.");
    throw err;
  }
}
env.uSmooth.value = renderer.getContext().getContextAttributes()?.antialias ? 1 : 0;
// The shaders write finished display colours.
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setClearColor("#1c0b26");
let scale = 1;

const sounds = new Sounds();
const controls = new Controls(canvas, byId("stick"), byId("knob"));

let stage: Stage;
let menuScene: MenuScene;
let game: Game | null = null;
let net: Link | null = null;
let room: RoomMsg | null = null;
let lastMe: number | null = null;
/** Who played in the last match, for their colours on the podium. */
let lastCast: readonly FighterInfo[] = [];
/** Runs out when the last picture of a match has been seen, and the podium comes. */
let curtain = 0;
let noticeTimer = 0;
/** How many were in the lobby. */
let crowd = 0;

function resize(): void {
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality() === "low" ? 1.5 : 2) * scale);
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.getDrawingBufferSize(env.uScreen.value);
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

function applySettings(): void {
  sounds.setVolume(settings.volume);
  controls.look = settings.look;
  saveSettings(settings);
}
function openMenuScene(): void {
  clearTimeout(curtain);
  game?.dispose();
  game = null;
  controls.enabled = false;
  if (document.pointerLockElement) document.exitPointerLock();
  stage.space.burst.fill(0);
  sounds.place("land", null);
  sounds.music("lobby", 0);
}
function toMenu(): void {
  net?.close();
  net = null;
  room = null;
  history.replaceState(null, "", location.pathname);
  openMenuScene();
  results.visible(false);
  lobby.visible(false);
  menu.uninvite();
  menu.visible(true);
}

/** Plays on without a server, or without waiting for one any longer. `why`: said to the player, if it is not what they had asked for. */
function playAlone(join: JoinMsg, why: string | null): void {
  net?.close();
  // There is no room behind the address that anybody could come to.
  history.replaceState(null, "", location.pathname);
  if (why) notice(why);
  net = new Alone(join, { message: onMessage, snapshot: (s) => game?.onSnapshot(s), closed: given }, () => connect({ code: null, private: false }));
}
/** There is no way to go on. */
function given(reason: string): void {
  toMenu();
  notice(reason);
}
function connect(o: { code: string | null; private: boolean }): void {
  sounds.unlock();
  net?.close();
  room = null;
  lastMe = null;
  if (coarse && document.fullscreenEnabled && !document.fullscreenElement) void root.requestFullscreen().catch(() => {});
  // On its way since the menu opened. This only matters when the line dropped it.
  stage.opener.load().catch((err: unknown) => console.error(err));
  const join: JoinMsg = { t: "join", v: PROTOCOL, name: settings.name, germ: settings.germ, tint: settings.tint, code: o.code, mode: settings.mode, private: o.private, key: null, touch: controls.touch };
  const quick = o.code === null && !o.private;
  net = new Net(join, {
    message: (m) => (m.t === "alone" ? playAlone(join, null) : onMessage(m)),
    snapshot: (s) => game?.onSnapshot(s),
    lost: () => notice("Connection lost. Reconnecting"),
    // Whoever only wanted to play can do that without a server as well. Whoever wanted to meet friends has to know why that is not possible.
    closed: (reason) => (quick && room === null ? playAlone(join, `${reason} You play against bots.`) : given(reason)),
  });
}

function onMessage(m: ServerMsg): void {
  switch (m.t) {
    case "room": {
      const first = room === null;
      room = m;
      if (first && !(net instanceof Alone)) history.replaceState(null, "", `${location.pathname}?r=${m.code}`);
      menu.visible(false);
      if (m.phase === "lobby") {
        if (game) openMenuScene();
        results.visible(false);
        // Somebody new swims in.
        if (!first && m.players.length > crowd) sounds.play("membrane");
        crowd = m.players.length;
        // Shown first: where everyone stands is measured on the page.
        lobby.visible(true);
        lobby.render(m);
      } else lobby.visible(false);
      if (m.phase === "results" && m.endsIn !== null) results.endsIn(m.endsIn);
      return;
    }
    case "match":
      clearTimeout(curtain);
      game?.dispose();
      menuScene.rest();
      lobby.visible(false);
      results.visible(false);
      if (!net) throw new Error("A match arrived without a connection");
      game = new Game(stage, net, m, settings);
      lastMe = m.you;
      lastCast = m.fighters;
      return;
    case "ev":
      game?.onEvents(m.list);
      return;
    case "skipping":
      if (game) game.rushed = true;
      return;
    case "results": {
      const { standings } = m;
      const played = game !== null;
      const names = standings[0]?.members.map((x) => x.name) ?? [];
      const place = standings.find((t) => t.members.some((x) => x.id === lastMe))?.place ?? null;
      game?.end(place, names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)} win` : `${names[0] ?? "Nobody"} wins`);
      if (document.pointerLockElement) document.exitPointerLock();
      const podium = () => {
        openMenuScene();
        // Someone who only just came in has not lost anything.
        if (played) sounds.play(place === 1 ? "win" : "lose");
        results.visible(true);
        results.render(standings, lastMe, (id) => lastCast.find((f) => f.id === id)?.tint ?? 0);
      };
      // One breath to see how it ended.
      if (played) curtain = window.setTimeout(podium, 2300);
      else podium();
      return;
    }
    case "notice":
      notice(m.text);
      return;
    case "stale":
      given("There is a new version of the game. Reload the page.");
      return;
    // Both are dealt with where the line is.
    case "error":
    case "alone":
    case "sync":
      return;
  }
}

async function invite(): Promise<void> {
  if (!room) return;
  net?.send({ t: "invite" });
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

const invited = ROOM_CODE.exec((new URLSearchParams(location.search).get("r") ?? "").toUpperCase())?.[0] ?? null;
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
lobby.onSecond = (left) => {
  if (left > 0 && left <= 5) sounds.play("tick");
};
const results = new ResultsView({ leave: toMenu, again: () => (net instanceof Alone ? connect({ code: null, private: false }) : net?.send({ t: "skip" })) });
controls.onMenu = openSettings;
controls.onPing = () => game?.ping();
controls.onAct = () => game?.act();
controls.onTap = (x, y) => (game?.opening ? game.skip() : game?.tap(x, y));
// A button pressed with the mouse must not keep the keyboard.
document.addEventListener("click", (e) => e.detail > 0 && e.target instanceof Element && e.target.closest<HTMLElement>(".stage button")?.blur());
for (const kind of ["pointerdown", "keydown"]) window.addEventListener(kind, () => sounds.unlock(), { capture: true });
window.addEventListener("keydown", (e) => {
  if (game?.opening) game.skip();
  // Enter is the large button, as long as nothing else has been picked with the keyboard. In a field it only ends the typing.
  else if (e.key === "Enter" && !e.repeat && !(e.target instanceof HTMLInputElement) && document.activeElement === document.body && !document.querySelector("dialog[open]"))
    [...document.querySelectorAll<HTMLButtonElement>(".stage:not([hidden]) .go")].find((b) => b.getClientRects().length > 0)?.click();
});

// ---------- Loop ----------

let last = 0;
/** Frames of the last second and a half: how long they took together, how many, and how many of them were slow. */
const span = { time: 0, frames: 0, slow: 0 };
/** Set for one such span after the picture was made smaller, to see whether that helped. */
let trial: { mean: number; scale: number } | null = null;
/** Frames this long are the phone's own limit, for example while it saves power. A smaller picture does not make them faster. */
let limit = 0;
let calm = 0;
/** Trades sharpness for smoothness: the picture gets smaller while frames are slow and grows back when they are not. */
function adapt(dt: number): void {
  if (document.hidden || dt > 0.2) return;
  span.time += dt;
  span.frames++;
  if (dt > 1 / 42) span.slow++;
  if (span.time < 1.5) return;
  const mean = span.time / span.frames;
  const slow = span.slow / span.frames;
  span.time = span.frames = span.slow = 0;
  if (trial) {
    if (mean > trial.mean * 0.88) {
      limit = trial.mean * 1.15;
      setScale(trial.scale);
    }
    trial = null;
  } else if (slow > 0.4 && scale > 0.45 && mean > limit) {
    // One large step. After a small one a slow phone would still miss every second picture, and nothing would seem to have changed.
    trial = { mean, scale };
    calm = 0;
    setScale(Math.max(0.45, scale * 0.67));
  } else if (slow > 0.05) calm = 0;
  else if (++calm >= 5 && scale < 1) {
    calm = 0;
    setScale(Math.min(1, scale * 1.15));
  }
}
function setScale(to: number): void {
  scale = to;
  resize();
}
function frame(ms: number): void {
  requestAnimationFrame(frame);
  const t = ms / 1000;
  const dt = Math.min(0.1, Math.max(0.001, t - last));
  adapt(t - last);
  last = t;
  if (game) game.frame(dt, t);
  else {
    const view = [results, lobby].find((v) => v.shown) ?? menu;
    renderer.render(stage.scene, menuScene.update(dt, t, view.cast()));
  }
  const opening = game?.opening ?? false;
  show(byId("opening"), opening);
  if (opening) {
    const { text, share } = stage.opener.scaleBar;
    const { ready } = stage.opener;
    setText(byId("scale-text"), ready ? text : "Loading");
    byId("scale-bar").style.width = ready ? `${Math.round(share * innerWidth)}px` : "0";
  }
  // In the needle a click means a place to land, and says so itself.
  show(byId("look-hint"), game !== null && !opening && !game.aboard && controls.enabled && !controls.touch && !controls.watching && document.pointerLockElement === null);
  root.classList.toggle("touch", controls.touch);
}

/** Fetches the rest in the order it is needed, one after the other. All at once would mean everything late on a slow line. */
async function fetchRest(): Promise<void> {
  const { opener, scene, chase } = stage;
  let filmIsHere = () => {};
  sounds.hold = new Promise<void>((resolve) => (filmIsHere = resolve));
  const steps: (() => Promise<unknown>)[] = [
    // Compiled as soon as it is there, or the first moment in the needle would freeze.
    () => renderer.compileAsync(scene, chase.camera), () => opener.load().finally(filmIsHere),
  ];
  // What fails is asked for again when it is needed.
  for (const step of steps) await step().catch((err: unknown) => console.warn(err));
}

async function boot(): Promise<void> {
  const text = byId("boot-text");
  const q = quality();
  // Eight files of the land and two of models.
  let done = 0;
  const step = () => setText(text, `Loading ${Math.round((++done / 10) * 100)}%`);
  const [files, models] = await Promise.all([loadLand(QUALITY[q].tile, step), loadModels(step), document.fonts.ready]);
  const land = new Land(files.data, files.grids);
  const space = new Space(land);
  const scene = new THREE.Scene();
  stage = {
    renderer, scene, space, ways: new Ways(land), land: new LandView(space, files, QUALITY[q]), shadows: new Shadows(land), beacon: new Beacon(), germs: new GermsView(models, q), items: new ItemsView(models), immune: new ImmuneView(space, q), shots: new ShotsView(q),
    fx: new Fx(q), needle: new NeedleView(), opener: new Opener(renderer, q), chase: new ChaseCamera(), hud: new Hud(controls, { image: files.map, places: files.data.places }), controls, sounds, coach: new Coach(),
  };
  stage.hud.onAgain = () => connect({ code: null, private: false });
  stage.hud.onLeave = toMenu;
  stage.hud.onPin = (x, z) => game?.mark(x, z);
  scene.add(stage.land.scene, stage.shadows.mesh, stage.beacon.mesh, stage.germs.group, stage.items.group, stage.immune.group, stage.shots.group, stage.fx.group, stage.needle.group);
  stage.needle.group.visible = false;
  menuScene = new MenuScene(space, stage.land, stage.germs);
  scene.add(menuScene.group);
  resize();
  applySettings();
  openMenuScene();
  show(byId("boot"), false);
  menu.visible(true);
  requestAnimationFrame(frame);
  void fetchRest();
  // For scripts/play.ts, which drives the real page. Only on the machine that runs the server.
  if (location.hostname === "localhost") Object.assign(window, { battlecell: { stage, controls, game: () => game } });
}
boot().catch((err: unknown) => {
  console.error(err);
  setText(byId("boot-text"), "The game could not load. Check your connection and reload the page.");
});
