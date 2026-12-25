import type { PlaceData } from "../../shared/land.ts";
import type { MapState } from "../state.ts";
import { byId } from "../ui/dom.ts";
import { icon, ICON } from "../ui/icons.ts";
import { MapView } from "../ui/map.ts";

/**
 * The maps with made-up data, on the markup and the style sheet of the game.
 *   ?state=calm|near|burning|needle|team|late     what goes on
 *   &open                                         the large map, &zoom=3 closer
 *   &touch                                        as on a phone
 *   &notch                                        with the safe areas of a phone with a notch
 *   &play                                         things move
 * M or a tap on the corner map opens the large one. A tap on it marks a spot.
 */
const q = new URLSearchParams(location.search);
if (q.has("touch")) document.documentElement.classList.add("touch");
if (q.has("notch")) {
  const up = innerHeight > innerWidth;
  for (const [side, size] of up ? [["--t", 47], ["--b", 34]] : [["--l", 47], ["--r", 47], ["--b", 21]]) document.documentElement.style.setProperty(String(side), `${size}px`);
}

const page = new DOMParser().parseFromString(await (await fetch("/index.html")).text(), "text/html");
const hud = document.adoptNode(page.getElementById("hud") as HTMLElement);
document.body.append(hud);
hud.hidden = false;
byId("btn-menu").append(icon(ICON.gear));

const RAW: ImageBitmapOptions = { colorSpaceConversion: "none", premultiplyAlpha: "none" };
const image = await createImageBitmap(await (await fetch("/land/map.webp")).blob(), RAW);
const { places } = (await (await fetch("/land/land.json")).json()) as { places: PlaceData[] };

const corner = byId<HTMLButtonElement>("body");
const view = new MapView(corner, byId("bodymap"), { image, places });

const nothing: MapState = { me: { x: 40, z: -240, yaw: 0.5 }, circle: null, next: null, timer: null, mates: [], pings: [], noises: [], flight: null, pin: null, drop: null, way: null };
const STATES: Record<string, MapState> = {
  calm: { ...nothing, next: { x: 30, z: -120, r: 430 }, timer: { closing: false, seconds: 42 } },
  near: {
    ...nothing, me: { x: 186, z: -250, yaw: 2.2 }, circle: { x: -20, z: -180, r: 250 }, next: { x: -10, z: -130, r: 160 }, timer: { closing: true, seconds: 17 },
    noises: [{ x: 120, z: -300, age: 0.1 }],
  },
  burning: { ...nothing, me: { x: 150, z: -230, yaw: 1.9 }, circle: { x: -60, z: 10, r: 200 }, next: { x: -110, z: 50, r: 96 }, timer: { closing: true, seconds: 8 } },
  needle: {
    ...nothing, me: { x: -74, z: -230, yaw: -2.2 }, next: { x: 0, z: -40, r: 430 }, timer: { closing: false, seconds: 58 },
    flight: { from: { x: -430, z: -480 }, to: { x: 418, z: 115 }, at: 0.42 },
  },
  team: {
    ...nothing, me: { x: -130, z: -150, yaw: -0.8 }, circle: { x: -40, z: -60, r: 430 }, next: { x: -100, z: -20, r: 235 }, timer: { closing: false, seconds: 21 },
    mates: [{ name: "Ana", x: -158, z: -178, down: false }, { name: "Bartholomew", x: -96, z: -112, down: true }, { name: "Kim", x: 190, z: -40, down: false }],
    pings: [{ x: -66, z: -196 }], noises: [{ x: -184, z: -96, age: 0.05 }, { x: -52, z: -108, age: 0.45 }, { x: -212, z: -206, age: 0.75 }], pin: { x: 10, z: 330 },
  },
  late: {
    ...nothing, me: { x: -14, z: 22, yaw: 0.9 }, circle: { x: 26, z: 52, r: 58 }, next: { x: 36, z: 62, r: 0 }, timer: { closing: true, seconds: 29 },
    mates: [{ name: "Ana", x: 8, z: 46, down: false }, { name: "Kim", x: 2, z: 52, down: false }], noises: [{ x: 62, z: 30, age: 0.2 }], pin: { x: 30, z: 58 },
  },
};
const name = q.get("state") ?? "calm";
const state = structuredClone(STATES[name]);
if (!state) throw new Error(`No state ${name}`);

function setOpen(on: boolean): void {
  view.setOpen(on);
  hud.classList.toggle("map-open", on);
}
corner.addEventListener("click", () => setOpen(true));
byId("bodymap").addEventListener("click", () => setOpen(false));
window.addEventListener("keydown", (e) => e.code === "KeyM" && !e.repeat && setOpen(!view.open));
view.onPin = (x, z) => {
  state.pin = Number.isNaN(x) ? null : { x, z };
};
if (q.has("open")) setOpen(true);
// As if it had been zoomed in on the player with the wheel.
if (q.has("zoom")) Object.assign(view as unknown as { zoom: number; pan: { x: number; z: number } }, { zoom: Number(q.get("zoom")), pan: { x: state.me?.x ?? 0, z: state.me?.z ?? 0 } });

// What else stands at the top of the screen, to see that nothing lies on anything.
byId("left").append(icon(ICON.germ), "17");
const banner = byId("banner");
if (state.timer?.closing) {
  banner.hidden = false;
  banner.dataset.kind = "closing";
  banner.children[1].textContent = "Get inside";
}
if (name === "needle") hud.classList.add("needle");
for (const id of ["btn-attack", "btn-trait", "btn-dash", "btn-act"]) byId(id).hidden = true;

await document.fonts.load("900 16px Rubik");
const status = window as unknown as { ready?: boolean; report?: string; view: MapView; state: MapState };
status.view = view;
status.state = state;

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (q.has("play")) {
    if (state.me) {
      state.me.yaw += dt * 0.3;
      state.me.x -= Math.sin(state.me.yaw) * dt * 9;
      state.me.z -= Math.cos(state.me.yaw) * dt * 9;
    }
    if (state.flight) {
      const f = state.flight;
      f.at = Math.min(1, f.at + dt / 17);
      if (state.me) Object.assign(state.me, { x: f.from.x + (f.to.x - f.from.x) * f.at, z: f.from.z + (f.to.z - f.from.z) * f.at });
    }
  }
  view.update(state, dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// What one picture costs, with the player walking. Copying a dot of each into another canvas makes the graphics chip finish it without giving the
// pixels back; reading that canvas once at the end waits for all of them.
setTimeout(() => {
  const canvas = (view.open ? byId("bodymap") : corner).querySelector("canvas") as HTMLCanvasElement;
  const sink = document.createElement("canvas");
  sink.width = sink.height = 8;
  const g = sink.getContext("2d") as CanvasRenderingContext2D;
  const rounds = 200;
  const at = state.me ? { ...state.me } : null;
  let written = 0;
  const start = performance.now();
  for (let i = 0; i < rounds; i++) {
    if (state.me && at) state.me.x = at.x + (i % 40) * 0.25;
    const t = performance.now();
    view.update(state, 1);
    written += performance.now() - t;
    g.drawImage(canvas, i % 8, i % 8, 8, 8, 0, 0, 8, 8);
  }
  g.getImageData(0, 0, 1, 1);
  const done = performance.now() - start;
  if (state.me && at) state.me.x = at.x;
  view.update(state, 1);
  status.report = `${canvas.width}x${canvas.height}: ${(written / rounds).toFixed(3)} ms in the script, ${(done / rounds).toFixed(3)} ms with the graphics chip's share`;
  status.ready = true;
}, 700);
