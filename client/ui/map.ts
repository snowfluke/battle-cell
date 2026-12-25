import { clamp, lerp, smoothstep, TAU } from "../../shared/math.ts";
import { PLACE_NAME } from "../../shared/rules.ts";
import { safety, type Circle } from "../../shared/fever.ts";
import type { PlaceData } from "../../shared/land.ts";
import type { MapState } from "../state.ts";
import { clock, setText, show } from "./dom.ts";
import { icon, ICON } from "./icons.ts";
import { COLOR, FONT } from "./markers.ts";

/**
 * The maps, as players know them from other battle royales: a window of the land in the corner that goes along with the player, and the whole body
 * on M or a tap. North is up. Lime is the player and where they should go, orange the fever, blue the team, pink an enemy that was just heard.
 */

/** What public/land/map.webp covers, in units of the land. */
const PICTURE = { x0: -600, z0: -1000, w: 1200, h: 2000 } as const;
/** The body in it, from the top of the head to the soles and from hand to hand, with its middle. */
const BODY = { x0: -600, x1: 600, z0: -940, z1: 955, x: 0, z: 7.5 } as const;
/** Units across the corner map. */
const WINDOW = 340;
/** Seconds the corner map takes from the whole body, seen from the needle, to the window round the player. */
const CLOSE_IN = 0.7;
/** Pictures a second. The map changes slowly. */
const RATE = 15;
/** How far the large map can be zoomed in. */
const ZOOM = 6;
/** Pixels a finger may move and still have tapped. */
const TAP_PX = 9;
/** A name must be free of the others at each of these zooms, so that it never has to move while one zooms. */
const ZOOMS = [1, 1.25, 1.6, 2, 2.6, 3.4, 4.5, ZOOM] as const;
/** How large a name is, by how far its place reaches. */
const SIZES = [{ reach: 100, size: 1.22 }, { reach: 68, size: 1 }, { reach: 0, size: 0.86 }] as const;

type Point = { x: number; z: number };
type Flight = NonNullable<MapState["flight"]>;

/** How the land lies on a canvas: the point (x, z) of the land is at (ox, oy), and a unit is k pixels. */
interface View {
  k: number;
  x: number;
  z: number;
  ox: number;
  oy: number;
}
const px = (v: View, x: number): number => v.ox + (x - v.x) * v.k;
const py = (v: View, z: number): number => v.oy + (z - v.z) * v.k;

interface Surface {
  g: CanvasRenderingContext2D;
  w: number;
  h: number;
  ratio: number;
}

/** Keeps a canvas's pixels matched to its size on the screen and wipes it. Null while it is not on the screen. */
function surface(canvas: HTMLCanvasElement): Surface | null {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w === 0 || h === 0) return null;
  const ratio = Math.min(2.5, devicePixelRatio);
  const [wide, high] = [Math.round(w * ratio), Math.round(h * ratio)];
  if (canvas.width !== wide || canvas.height !== high) [canvas.width, canvas.height] = [wide, high];
  const g = canvas.getContext("2d");
  if (!g) throw new Error("No 2D canvas for the map");
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, w, h);
  g.lineCap = "round";
  g.lineJoin = "round";
  return { g, w, h, ratio };
}

/**
 * The body without the dark field around it, so that the large map lies on the match and not on a plate. Only what is dark *and* reached from the
 * border goes: there is as much dark inside the body as outside of it.
 */
function cutOut(image: ImageBitmap): { body: ImageBitmap; field: string; inside: (at: Point) => boolean } {
  const { width: w, height: h } = image;
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("No canvas to cut the body out with");
  g.drawImage(image, 0, 0);
  const data = g.getImageData(0, 0, w, h);
  const c = data.data;
  const [r0, g0, b0] = [c[0], c[1], c[2]];
  const off = (i: number) => (c[i * 4 + 3] < 8 ? 0 : Math.abs(c[i * 4] - r0) + Math.abs(c[i * 4 + 1] - g0) + Math.abs(c[i * 4 + 2] - b0));
  const out = new Uint8Array(w * h);
  const todo: number[] = [];
  const reach = (i: number) => {
    if (out[i] === 0 && off(i) < 36) {
      out[i] = 1;
      todo.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    reach(x);
    reach(x + (h - 1) * w);
  }
  for (let y = 0; y < h; y++) {
    reach(y * w);
    reach(y * w + w - 1);
  }
  for (let n = 0; n < todo.length; n++) {
    const i = todo[n];
    if (i % w > 0) reach(i - 1);
    if (i % w < w - 1) reach(i + 1);
    if (i >= w) reach(i - w);
    if (i < w * (h - 1)) reach(i + w);
  }
  for (const i of todo) c[i * 4 + 3] = Math.min(c[i * 4 + 3], clamp((off(i) - 8) / 28, 0, 1) * 255);
  g.putImageData(data, 0, 0);
  return {
    body: canvas.transferToImageBitmap(),
    field: `rgb(${r0}, ${g0}, ${b0})`,
    inside: ({ x, z }) => {
      const i = Math.floor(((x - PICTURE.x0) / PICTURE.w) * w);
      const j = Math.floor(((z - PICTURE.z0) / PICTURE.h) * h);
      return i >= 0 && j >= 0 && i < w && j < h && out[j * w + i] === 0;
    },
  };
}

// ---------- What is drawn on the land ----------

function land(s: Surface, v: View, picture: ImageBitmap): void {
  s.g.drawImage(picture, px(v, PICTURE.x0), py(v, PICTURE.z0), PICTURE.w * v.k, PICTURE.h * v.k);
}

/** Stripes for the burning side. They lie still on the screen, whatever moves under them, or they would shimmer. */
function hatching(ratio: number): HTMLCanvasElement {
  const n = Math.round(7 * ratio);
  const tile = document.createElement("canvas");
  tile.width = tile.height = n;
  const g = tile.getContext("2d");
  if (!g) throw new Error("No 2D canvas for the map");
  g.strokeStyle = "rgba(255, 150, 40, 0.5)";
  g.lineWidth = 1.5 * ratio;
  for (const shift of [-n, 0, n]) {
    g.moveTo(shift, n);
    g.lineTo(shift + n, 0);
  }
  g.stroke();
  return tile;
}

/** Everything beyond the circle burns. */
function fire(s: Surface, v: View, c: Circle, stripes: CanvasPattern): void {
  const g = s.g;
  g.beginPath();
  g.rect(0, 0, s.w, s.h);
  g.arc(px(v, c.x), py(v, c.z), Math.max(0, c.r * v.k), 0, TAU);
  g.fillStyle = "rgba(222, 76, 0, 0.29)";
  g.fill("evenodd");
  g.fillStyle = stripes;
  g.fill("evenodd");
}

function ring(g: CanvasRenderingContext2D, x: number, y: number, r: number, layers: readonly (readonly [color: string, width: number])[]): void {
  g.beginPath();
  g.arc(x, y, Math.max(0, r), 0, TAU);
  for (const [color, width] of layers) {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  }
}

/** A filled shape with the dark line round it that keeps it apart from any ground. */
function shape(g: CanvasRenderingContext2D, color: string, outline: number, path: () => void): void {
  g.beginPath();
  path();
  g.closePath();
  g.strokeStyle = COLOR.ink;
  g.lineWidth = outline * 2;
  g.stroke();
  g.fillStyle = color;
  g.fill();
}

const dot = (g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, u: number): void =>
  shape(g, color, 1.8 * u, () => g.arc(x, y, r, 0, TAU));

/** The edge of the fire and the circle that comes next. Outside of that it is darker, or one could not tell which side of the line is the good one. */
function circles({ g, w, h }: Surface, v: View, now: Circle | null, next: Circle | null, u: number): void {
  if (next) {
    g.beginPath();
    g.rect(0, 0, w, h);
    g.arc(px(v, next.x), py(v, next.z), next.r * v.k, 0, TAU);
    g.fillStyle = "rgba(18, 5, 26, 0.62)";
    g.fill("evenodd");
  }
  if (now) ring(g, px(v, now.x), py(v, now.z), now.r * v.k, [["rgba(255, 122, 26, 0.35)", 10 * u], [COLOR.ink, 5.6 * u], [COLOR.fever, 3 * u]]);
  // The last one is a point, and still has to be seen.
  if (next) ring(g, px(v, next.x), py(v, next.z), Math.max(next.r * v.k, 3.5 * u), [["rgba(28, 11, 38, 0.8)", 3.6 * u], [COLOR.you, 1.7 * u]]);
}

/** A dashed line from the player to where they should be, round whatever one cannot walk through. */
function path(g: CanvasRenderingContext2D, v: View, from: Point, way: readonly Point[], u: number): void {
  g.lineCap = "butt";
  g.setLineDash([5 * u, 4 * u]);
  for (const [color, width] of [[COLOR.ink, 4.4 * u], [COLOR.you, 2.2 * u]] as const) {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(px(v, from.x), py(v, from.z));
    for (const p of way) g.lineTo(px(v, p.x), py(v, p.z));
    g.stroke();
  }
  g.setLineDash([]);
  g.lineCap = "round";
}

/** The way of the needle, fainter where it has been, with arrowheads that say which way it goes. */
function flightLine(g: CanvasRenderingContext2D, v: View, f: Flight, u: number): void {
  const at = clamp(f.at, 0, 1);
  const [x0, y0, x1, y1] = [px(v, f.from.x), py(v, f.from.z), px(v, f.to.x), py(v, f.to.z)];
  const [mx, my] = [lerp(x0, x1, at), lerp(y0, y1, at)];
  const stretch = (ax: number, ay: number, bx: number, by: number, color: string) => {
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(bx, by);
    g.strokeStyle = color;
    g.lineWidth = 2.2 * u;
    g.stroke();
  };
  stretch(x0, y0, x1, y1, "rgba(28, 11, 38, 0.75)");
  stretch(x0, y0, mx, my, "rgba(255, 255, 255, 0.4)");
  g.setLineDash([6 * u, 5 * u]);
  stretch(mx, my, x1, y1, COLOR.white);
  g.setLineDash([]);
  const a = Math.atan2(y1 - y0, x1 - x0);
  for (const t of [0.22, 0.5, 0.78]) {
    const [x, y] = [lerp(x0, x1, t), lerp(y0, y1, t)];
    shape(g, t < at ? "#a59aab" : COLOR.white, 1.4 * u, () => {
      const tip = (along: number, aside: number) => [x + Math.cos(a) * along * u - Math.sin(a) * aside * u, y + Math.sin(a) * along * u + Math.cos(a) * aside * u] as const;
      g.moveTo(...tip(5, 0));
      g.lineTo(...tip(-4, 5));
      g.lineTo(...tip(-1.5, 0));
      g.lineTo(...tip(-4, -5));
    });
  }
}

/** The player: an arrow that turns with the view, and what they look at. */
function arrowOfMe(g: CanvasRenderingContext2D, x: number, y: number, yaw: number, r: number): void {
  g.save();
  g.translate(x, y);
  // Yaw grows to the left, the canvas turns to the right.
  g.rotate(-yaw);
  const seen = g.createRadialGradient(0, 0, 0, 0, 0, r * 4.2);
  seen.addColorStop(0, "rgba(255, 255, 255, 0.42)");
  seen.addColorStop(1, "rgba(255, 255, 255, 0)");
  g.beginPath();
  g.moveTo(0, 0);
  g.arc(0, 0, r * 4.2, -Math.PI / 2 - 0.6, -Math.PI / 2 + 0.6);
  g.fillStyle = seen;
  g.fill();
  shape(g, COLOR.you, r * 0.27, () => {
    g.moveTo(0, -r * 1.3);
    g.lineTo(r, r * 0.95);
    g.lineTo(0, r * 0.4);
    g.lineTo(-r, r * 0.95);
  });
  g.restore();
}

/** Two arrowheads at the border of the corner map: over there. */
function chevrons(g: CanvasRenderingContext2D, x: number, y: number, a: number, color: string, u: number): void {
  g.save();
  g.translate(x, y);
  g.rotate(a);
  for (const at of [-4.5, 3.5]) {
    shape(g, color, 1.6 * u, () => {
      g.moveTo((at + 6) * u, 0);
      g.lineTo((at - 1) * u, 7 * u);
      g.lineTo((at - 4) * u, 7 * u);
      g.lineTo((at + 2) * u, 0);
      g.lineTo((at - 4) * u, -7 * u);
      g.lineTo((at - 1) * u, -7 * u);
    });
  }
  g.restore();
}

/** Its tip is on the spot. */
function pinMark(g: CanvasRenderingContext2D, x: number, y: number, u: number): void {
  shape(g, COLOR.you, 1.6 * u, () => {
    g.moveTo(x, y);
    g.bezierCurveTo(x - 2 * u, y - 5 * u, x - 6 * u, y - 7 * u, x - 6 * u, y - 11 * u);
    g.arc(x, y - 11 * u, 6 * u, Math.PI, 0);
    g.bezierCurveTo(x + 6 * u, y - 7 * u, x + 2 * u, y - 5 * u, x, y);
  });
  g.beginPath();
  g.arc(x, y - 11 * u, 2.2 * u, 0, TAU);
  g.fillStyle = COLOR.ink;
  g.fill();
}

/** A spot somebody of the team has marked: the same wedge as out in the land. */
function pingMark(g: CanvasRenderingContext2D, x: number, y: number, u: number): void {
  ring(g, x, y, 3.5 * u, [[COLOR.ink, 3.6 * u], [COLOR.mate, 1.6 * u]]);
  shape(g, COLOR.mate, 1.6 * u, () => {
    g.moveTo(x, y - 2 * u);
    g.lineTo(x - 6 * u, y - 12 * u);
    g.lineTo(x + 6 * u, y - 12 * u);
  });
}

/** The airdrop: a golden drop that beats. */
function dropMark(g: CanvasRenderingContext2D, x: number, y: number, u: number): void {
  const k = u * (1 + 0.12 * Math.sin(performance.now() / 170));
  shape(g, COLOR.item, 1.6 * u, () => {
    g.moveTo(x, y - 9 * k);
    g.bezierCurveTo(x + 2 * k, y - 5 * k, x + 5.6 * k, y - 1.5 * k, x + 5.6 * k, y + 2.4 * k);
    g.arc(x, y + 2.4 * k, 5.6 * k, 0, Math.PI);
    g.bezierCurveTo(x - 5.6 * k, y - 1.5 * k, x - 2 * k, y - 5 * k, x, y - 9 * k);
  });
}

/** An enemy has just attacked here: a ring of sound that fades. */
function noiseMark(g: CanvasRenderingContext2D, x: number, y: number, age: number, u: number): void {
  g.globalAlpha = 1 - smoothstep(0.35, 1, age);
  ring(g, x, y, (5 + 5 * age) * u, [[COLOR.ink, 3.8 * u], [COLOR.foe, 1.8 * u]]);
  dot(g, x, y, 2.8 * u, COLOR.foe, u * 0.8);
  g.globalAlpha = 1;
}

function mateMark(g: CanvasRenderingContext2D, x: number, y: number, down: boolean, u: number): void {
  if (!down) {
    dot(g, x, y, 4.6 * u, COLOR.mate, u);
    return;
  }
  // A spore to wake: a ring with a cross, as out in the land.
  dot(g, x, y, 6.4 * u, COLOR.ink, u * 0.5);
  ring(g, x, y, 5.6 * u, [[COLOR.mate, 1.8 * u]]);
  g.beginPath();
  g.moveTo(x - 3 * u, y);
  g.lineTo(x + 3 * u, y);
  g.moveTo(x, y - 3 * u);
  g.lineTo(x, y + 3 * u);
  g.strokeStyle = COLOR.white;
  g.lineWidth = 1.8 * u;
  g.stroke();
}

function letters(g: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, color: string): void {
  g.font = `900 ${size}px ${FONT}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.strokeStyle = COLOR.ink;
  g.lineWidth = Math.max(3.4, size * 0.28);
  g.strokeText(text, x, y);
  g.fillStyle = color;
  g.fillText(text, x, y);
}

// ---------- Names of places ----------

interface Name {
  at: Point;
  /** The middle of the place, or of both of them where there is one on each side. */
  spots: readonly Point[];
  text: string;
  /** How far the place reaches, which makes its name larger or smaller. */
  reach: number;
  size: number;
  w: number;
  h: number;
  /** From the place to the middle of the name, in pixels. */
  dx: number;
  dy: number;
  sprite: HTMLCanvasElement;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A name this far from its place is tied to it by a thread. */
const threaded = (n: Name, dx: number, dy: number): boolean => Math.abs(dx) > n.w * 0.6 || Math.abs(dy) > n.h * 0.8;

/**
 * Puts every name on or near its place so that none lies on another, the largest first. `v` is the whole body. A name that had to move away is tied to
 * its place by a thread. A name keeps its offset at every zoom, and was checked at all of them.
 */
function arrange(names: Name[], v: View, screen: { w: number; h: number }, keepOut: readonly Box[]): void {
  const done: Name[] = [];
  for (const n of [...names].sort((a, b) => b.reach - a.reach)) {
    const [ax, ay] = [px(v, n.at.x), py(v, n.at.z)];
    let best = { cost: Infinity, dx: 0, dy: 0 };
    for (let ix = -4; ix <= 4; ix++) {
      for (let iy = -8; iy <= 8; iy++) {
        const [dx, dy] = [ix * n.w * 0.28, iy * n.h * 0.55];
        // Rather sideways than up or down, and rather away from the middle of the body, where it is crowded.
        let cost = Math.hypot(dx, dy * 1.4) * (dx * (n.at.x - BODY.x) < 0 ? 1.5 : 1);
        if (cost >= best.cost) continue;
        const [x, y] = [ax + dx, ay + dy];
        for (const o of names) {
          // Not over the spot of another place, and the thread to one's own not through a name.
          if (o !== n && Math.abs(x - px(v, o.at.x)) < n.w / 2 && Math.abs(y - py(v, o.at.z)) < n.h / 2) cost += 14;
        }
        if (threaded(n, dx, dy)) {
          for (const o of done) {
            for (const t of [0.25, 0.5, 0.75]) {
              if (Math.abs(ax + dx * t - px(v, o.at.x) - o.dx) < o.w / 2 && Math.abs(ay + dy * t - py(v, o.at.z) - o.dy) < o.h / 2) cost += 40;
            }
          }
        }
        if (x - n.w / 2 < 2 || x + n.w / 2 > screen.w - 2 || y - n.h / 2 < 2 || y + n.h / 2 > screen.h - 2) cost += 1e5;
        for (const k of keepOut) if (Math.abs(x - k.x - k.w / 2) < (n.w + k.w) / 2 && Math.abs(y - k.y - k.h / 2) < (n.h + k.h) / 2) cost += 1e5;
        for (const o of done) {
          for (const z of ZOOMS) {
            const gapX = Math.abs((n.at.x - o.at.x) * v.k * z + dx - o.dx) - (n.w + o.w) / 2;
            const gapY = Math.abs((n.at.z - o.at.z) * v.k * z + dy - o.dy) - (n.h + o.h) / 2;
            if (gapX < 0 && gapY < 0) cost += 1e6;
          }
        }
        if (cost < best.cost) best = { cost, dx, dy };
      }
    }
    n.dx = best.dx;
    n.dy = best.dy;
    done.push(n);
  }
}

/** A name is written once into a picture of its own. */
function write(n: Name, ratio: number): void {
  const pad = Math.ceil(n.size * 0.3);
  const measure = n.sprite.getContext("2d");
  if (!measure) throw new Error("No 2D canvas for the names");
  measure.font = `900 ${n.size}px ${FONT}`;
  n.w = Math.ceil(measure.measureText(n.text).width) + pad;
  n.h = Math.ceil(n.size * 1.22);
  n.sprite.width = Math.ceil((n.w + pad * 2) * ratio);
  n.sprite.height = Math.ceil((n.h + pad * 2) * ratio);
  const g = n.sprite.getContext("2d");
  if (!g) return;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.lineJoin = "round";
  letters(g, n.text, n.sprite.width / ratio / 2, n.sprite.height / ratio / 2, n.size, COLOR.white);
}

// ---------- The two maps ----------

/** The clock of the circle: seconds until it closes in, and while it closes, seconds until it has. */
function clockFace(root: HTMLElement): (timer: MapState["timer"]) => void {
  const box = root.querySelector<HTMLElement>(".clock");
  const time = box?.querySelector("b");
  if (!box || !time) throw new Error("The map has no clock");
  const word = document.createElement("span");
  box.prepend(icon(ICON.fire), word);
  return (timer) => {
    show(box, timer !== null);
    if (!timer) return;
    box.classList.toggle("closing", timer.closing);
    // A flame and a number: in every round somebody asked what happens at zero.
    setText(word, timer.closing ? "Closing" : "Closes in");
    setText(time, clock(timer.seconds));
  };
}

function part<T extends Element>(root: Element, selector: string): T {
  const e = root.querySelector<T>(selector);
  if (!e) throw new Error(`The map has no ${selector}`);
  return e;
}

export class MapView {
  /** A tap on the large map marks a spot. A tap on that mark takes it away: then both numbers are NaN. */
  onPin: (x: number, z: number) => void = () => {};

  private readonly small: HTMLCanvasElement;
  private readonly large: HTMLCanvasElement;
  private readonly heading: HTMLElement;
  private readonly cut: ReturnType<typeof cutOut>;
  private readonly names: Name[];
  private readonly smallClock: (timer: MapState["timer"]) => void;
  private readonly largeClock: (timer: MapState["timer"]) => void;
  private readonly stripes = new Map<CanvasRenderingContext2D, { ratio: number; pattern: CanvasPattern }>();
  private state: MapState | null = null;
  private isOpen = false;
  private wait = 0;
  private dirty = true;
  /** 1: the corner map shows the whole body. 0: the window round the player. */
  private wide = 1;
  private zoom = 1;
  private pan: Point = { x: BODY.x, z: BODY.z };
  /** How the large map was last drawn. */
  private shown: View = { k: 1, x: 0, z: 0, ox: 0, oy: 0 };
  private fontReady = false;
  private arranged = "";
  private readonly fingers = new Map<number, { x: number; y: number }>();
  /** Where a tap may be under way. Null as soon as it is something else. */
  private tap: { x: number; y: number } | null = null;

  constructor(private readonly corner: HTMLButtonElement, private readonly panel: HTMLElement, data: { image: ImageBitmap; places: PlaceData[] }) {
    this.small = part(corner, "canvas");
    this.large = part(panel, "canvas");
    this.heading = part(panel, "h2");
    setText(part(this.heading, "span"), document.documentElement.classList.contains("touch") ? "Tap a place" : "Click a place");
    this.cut = cutOut(data.image);
    this.names = data.places.map((p) => ({
      at: { x: p.at[0], z: p.at[1] },
      spots: p.spots.map(([x, z]) => ({ x, z })),
      text: PLACE_NAME[p.id],
      reach: Math.max(...p.spots.map((s) => s[2])),
      size: 0, w: 0, h: 0, dx: 0, dy: 0,
      sprite: document.createElement("canvas"),
    }));
    this.smallClock = clockFace(corner);
    this.largeClock = clockFace(panel);
    part(panel, "#btn-map-close").append(icon(ICON.close));
    const written = () => {
      this.fontReady = true;
      this.dirty = true;
    };
    // Without the font the names would be measured in another one. Should it never come, that other one has to do.
    void document.fonts.load(`900 16px ${FONT}`).then(written, written);
    this.listen();
  }

  get open(): boolean {
    return this.isOpen;
  }

  setOpen(on: boolean): void {
    this.isOpen = on;
    show(this.panel, on);
    // It opens on the whole body every time.
    this.zoom = 1;
    this.pan = { x: BODY.x, z: BODY.z };
    this.fingers.clear();
    this.tap = null;
    this.dirty = true;
  }

  /** Something about the circle has changed: the corner map swells once, so that one looks. */
  alarm(): void {
    this.corner.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.4)", offset: 0.14 }, { transform: "scale(1.4)", offset: 0.72 }, { transform: "scale(1)" }],
      { duration: 2200, easing: "ease-in-out" },
    );
  }

  update(s: MapState, dt: number): void {
    this.state = s;
    const whole = s.flight !== null || s.me === null ? 1 : 0;
    const moving = this.wide !== whole;
    if (moving) this.wide = whole === 1 ? 1 : Math.max(0, this.wide - dt / CLOSE_IN);
    this.wait -= dt;
    // While it closes in on the player it is drawn every time, or it would stutter.
    if (this.wait > 0.004 && !this.dirty && !moving) return;
    this.wait = 1 / RATE;
    this.dirty = false;
    if (this.isOpen) this.drawLarge(s);
    else this.drawSmall(s);
  }

  private stripesFor(s: Surface): CanvasPattern {
    let had = this.stripes.get(s.g);
    if (!had || had.ratio !== s.ratio) {
      const pattern = s.g.createPattern(hatching(s.ratio), "repeat");
      if (!pattern) throw new Error("No stripes for the fire");
      pattern.setTransform(new DOMMatrix().scale(1 / s.ratio));
      this.stripes.set(s.g, (had = { ratio: s.ratio, pattern }));
    }
    return had.pattern;
  }

  private drawSmall(state: MapState): void {
    this.smallClock(state.timer);
    const { me, circle, next, flight, way } = state;
    this.corner.classList.toggle("burning", me !== null && circle !== null && safety(circle, me.x, me.z) < 0);
    // In the next circle already. Its edge is mostly out of the window then, and nobody knew whether they were in it.
    this.corner.classList.toggle("safe", me !== null && next !== null && !flight && safety(next, me.x, me.z) > 0);
    const s = surface(this.small);
    if (!s) return;
    const { g, w } = s;
    /** Everything on it is measured against a map of 140 pixels. */
    const u = w / 140;
    const near = w / WINDOW;
    const all = w / (BODY.z1 - BODY.z0 + 90);
    // In between, what is in the picture grows evenly, and the middle goes along with it.
    const t = smoothstep(0, 1, this.wide);
    const k = near * Math.pow(all / near, t);
    const share = t === 0 ? 0 : (1 / k - 1 / near) / (1 / all - 1 / near);
    const v: View = { k, x: me ? lerp(me.x, BODY.x, share) : BODY.x, z: me ? lerp(me.z, BODY.z, share) : BODY.z, ox: w / 2, oy: s.h / 2 };

    g.fillStyle = this.cut.field;
    g.fillRect(0, 0, w, s.h);
    land(s, v, this.cut.body);
    // Calmer than what is on it.
    g.fillStyle = "rgba(22, 7, 30, 0.2)";
    g.fillRect(0, 0, w, s.h);
    if (circle) fire(s, v, circle, this.stripesFor(s));
    if (flight) flightLine(g, v, flight, u);
    circles(s, v, circle, next, u);
    if (me && way) path(g, v, me, way, u);
    for (const n of state.noises) noiseMark(g, px(v, n.x), py(v, n.z), n.age, u);

    /** What must be seen although it is out of the window waits at the border. */
    const held = (p: Point, margin: number): [number, number] => {
      const [dx, dy] = [px(v, p.x) - v.ox, py(v, p.z) - v.oy];
      // The clock covers part of the lower edge.
      const low = dy > 0 ? margin + 9 * u : margin;
      const f = Math.min(1, (w / 2 - margin) / (Math.abs(dx) || 1), (s.h / 2 - low) / (Math.abs(dy) || 1));
      return [v.ox + dx * f, v.oy + dy * f];
    };
    if (state.drop) dropMark(g, ...held(state.drop, 13 * u), u);
    for (const p of state.pings) pingMark(g, ...held(p, 13 * u), u);
    if (state.pin) pinMark(g, ...held(state.pin, 18 * u), u);
    for (const m of state.mates) mateMark(g, ...held(m, 9 * u), m.down, u);
    // Where the way leaves the window an arrow says that it goes on.
    const off = (p: Point) => [px(v, p.x) - v.ox, py(v, p.z) - v.oy] as const;
    const out = way?.find((p) => Math.abs(off(p)[0]) > w / 2 - 6 * u || off(p)[1] < 6 * u - s.h / 2 || off(p)[1] > s.h / 2 - 15 * u);
    if (out) chevrons(g, ...held(out, 15 * u), Math.atan2(off(out)[1], off(out)[0]), COLOR.you, u);
    if (me) arrowOfMe(g, px(v, me.x), py(v, me.z), me.yaw, 7.6 * u);
  }

  /** The whole body on the screen, then zoomed and moved by as much as the player asked for. */
  private view(s: Surface): { all: View; now: View } {
    const style = getComputedStyle(this.panel);
    const [top, right, bottom, left] = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(parseFloat);
    const [wide, high] = [s.w - left - right - 12, s.h - top - bottom - 12];
    const k = Math.min(wide / (BODY.x1 - BODY.x0), high / (BODY.z1 - BODY.z0));
    const all: View = { k, x: BODY.x, z: BODY.z, ox: left + 6 + wide / 2, oy: top + 6 + high / 2 };
    // No further than to the end of the body.
    const hold = (at: number, mid: number, from: number, to: number, half: number) => (to - from <= half * 2 ? mid : clamp(at, from + half, to - half));
    this.pan = {
      x: hold(this.pan.x, BODY.x, BODY.x0, BODY.x1, wide / 2 / (k * this.zoom)),
      z: hold(this.pan.z, BODY.z, BODY.z0, BODY.z1, high / 2 / (k * this.zoom)),
    };
    return { all, now: { ...all, k: k * this.zoom, x: this.pan.x, z: this.pan.z } };
  }

  private drawLarge(state: MapState): void {
    this.largeClock(state.timer);
    const { me, circle, next, flight } = state;
    // Only whoever still rides has to choose where to come down.
    const riding = flight !== null && me !== null && Math.hypot(me.x - lerp(flight.from.x, flight.to.x, flight.at), me.z - lerp(flight.from.z, flight.to.z, flight.at)) < 40;
    this.heading.style.visibility = riding ? "visible" : "hidden";
    const s = surface(this.large);
    if (!s) return;
    const { g } = s;
    const u = clamp(Math.min(s.w, s.h) / 560, 0.95, 1.4);
    const { all, now: v } = this.view(s);
    this.shown = v;
    this.layout(s, all);

    land(s, v, this.cut.body);
    // Only the body burns and dims, not the dark around it.
    g.globalCompositeOperation = "source-atop";
    g.fillStyle = "rgba(22, 7, 30, 0.2)";
    g.fillRect(0, 0, s.w, s.h);
    if (circle) fire(s, v, circle, this.stripesFor(s));
    g.globalCompositeOperation = "source-over";
    if (flight) flightLine(g, v, flight, u * 1.15);
    circles(s, v, circle, next, u);
    if (me && state.way) path(g, v, me, state.way, u);

    const marks: Point[] = me ? [me, ...state.mates] : state.mates;
    for (const n of this.names) {
      const [ax, ay] = [px(v, n.at.x), py(v, n.at.z)];
      const [x, y] = [ax + n.dx, ay + n.dy];
      // A name steps back while somebody of the team stands on it.
      g.globalAlpha = marks.some((m) => Math.abs(px(v, m.x) - x) < n.w / 2 + 6 * u && Math.abs(py(v, m.z) - y) < n.h / 2 + 6 * u) ? 0.35 : 1;
      if (threaded(n, n.dx, n.dy)) {
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(clamp(ax, x - n.w / 2 + 3, x + n.w / 2 - 3), clamp(ay, y - n.h / 2 + 3, y + n.h / 2 - 3));
        g.strokeStyle = "rgba(255, 255, 255, 0.75)";
        g.lineWidth = 1.3;
        g.stroke();
        dot(g, ax, ay, 2.2, COLOR.white, 0.8);
      }
      const [wide, high] = [n.sprite.width / s.ratio, n.sprite.height / s.ratio];
      // On a whole pixel, so that it stays sharp.
      g.drawImage(n.sprite, Math.round((x - wide / 2) * s.ratio) / s.ratio, Math.round((y - high / 2) * s.ratio) / s.ratio, wide, high);
    }
    g.globalAlpha = 1;

    const words = this.legend(s, v, state, u);
    for (const n of state.noises) noiseMark(g, px(v, n.x), py(v, n.z), n.age, u);
    if (state.drop) dropMark(g, px(v, state.drop.x), py(v, state.drop.z), u * 1.3);
    for (const p of state.pings) pingMark(g, px(v, p.x), py(v, p.z), u * 1.2);
    if (state.pin) pinMark(g, px(v, state.pin.x), py(v, state.pin.z), u * 1.25);
    this.drawMates(s, v, state.mates, me, words, u);
    if (me) arrowOfMe(g, px(v, me.x), py(v, me.z), me.yaw, 9.5 * u);
  }

  /** Says on the large map what the rings and the golden drop are. Each word goes wherever on its ring no name of a place is in the way. */
  private legend({ g, w: wide, h: high }: Surface, v: View, { circle, next, drop }: MapState, u: number): Box[] {
    const size = Math.round(14 * u);
    const words: Box[] = [];
    const names: Box[] = this.names.map((n) => ({ x: px(v, n.at.x) + n.dx, y: py(v, n.at.z) + n.dy, w: n.w, h: n.h }));
    const put = (text: string, color: string, spots: readonly (readonly [x: number, y: number])[]) => {
      g.font = `900 ${size}px ${FONT}`;
      const [w, h] = [g.measureText(text).width + 6, size * 1.2];
      const seen = spots.filter(([x, y]) => x > w / 2 && x < wide - w / 2 && y > h / 2 && y < high - h / 2);
      const spot = seen.find(([x, y]) => ![...names, ...words].some((o) => Math.abs(o.x - x) < (o.w + w) / 2 && Math.abs(o.y - y) < (o.h + h) / 2)) ?? seen[0];
      if (!spot) return;
      const [x, y] = spot;
      words.push({ x, y, w, h });
      letters(g, text, x, y, size, color);
    };
    const round = (c: Circle, out: number) => {
      const r = c.r * v.k + out;
      return [-0.5, -0.35, -0.65, 0.5, 0.35, 0.65, -0.2, -0.8, 0.2, 0.8].map((a) => [px(v, c.x) + Math.cos(a * Math.PI) * r * (Math.abs(a) === 0.5 ? 1 : 1.12), py(v, c.z) + Math.sin(a * Math.PI) * r] as const);
    };
    if (drop) {
      const [x, y] = [px(v, drop.x), py(v, drop.z)];
      put("Airdrop", COLOR.item, [[x, y + 20 * u], [x, y - 22 * u], [x + 46 * u, y], [x - 46 * u, y]]);
    }
    if (next) put("Next circle", COLOR.you, round(next, 12 * u));
    if (circle) put("Fever", COLOR.fever, round(circle, 13 * u));
    return words;
  }

  /** Mates with their names. A name goes over its dot, or wherever round it no other name, no mate and not the player is. */
  private drawMates(s: Surface, v: View, mates: MapState["mates"], me: Point | null, words: readonly Box[], u: number): void {
    const size = Math.round(13 * u);
    const dots = mates.map((m) => ({ x: px(v, m.x), y: py(v, m.z), w: 12 * u, h: 12 * u }));
    const taken: Box[] = [...words, ...dots, ...(me ? [{ x: px(v, me.x), y: py(v, me.z), w: 24 * u, h: 24 * u }] : [])];
    for (const [i, m] of mates.entries()) mateMark(s.g, dots[i].x, dots[i].y, m.down, u * 1.25);
    for (const [i, m] of mates.entries()) {
      const { x, y } = dots[i];
      s.g.font = `900 ${size}px ${FONT}`;
      const [w, h] = [s.g.measureText(m.name).width + 4, size * 1.15];
      const up = y - 8 * u - h / 2;
      const down = y + 8 * u + h / 2;
      const aside = w / 2 + 10 * u;
      const places = [[x, up], [x, down], [x + aside, y], [x - aside, y], [x, up - h], [x, down + h], [x + aside, up], [x - aside, down]] as const;
      const [nx, ny] = places.find(([nx, ny]) => !taken.some((o) => Math.abs(o.x - nx) < (o.w + w) / 2 && Math.abs(o.y - ny) < (o.h + h) / 2)) ?? places[0];
      taken.push({ x: nx, y: ny, w, h });
      letters(s.g, m.name, clamp(nx, w / 2 + 2, s.w - w / 2 - 2), ny, size, COLOR.mateText);
    }
  }

  /** Writes and places the names anew when the screen has changed. */
  private layout(s: Surface, all: View): void {
    const key = `${s.w} ${s.h} ${s.ratio} ${all.ox} ${all.oy} ${this.fontReady}`;
    if (key === this.arranged) return;
    this.arranged = key;
    const base = clamp(Math.min(s.h, s.w * 1.6) / 44, 13, 22);
    for (const n of this.names) {
      n.size = Math.max(12, Math.round(base * (SIZES.find((t) => n.reach >= t.reach) ?? SIZES[2]).size));
      write(n, s.ratio);
    }
    const origin = this.large.getBoundingClientRect();
    // The buttons, the heading and the clock keep their places.
    const keepOut = [...this.panel.querySelectorAll<HTMLElement>("button, h2, .clock")].map((e) => {
      const b = e.getBoundingClientRect();
      return { x: b.left - origin.left, y: b.top - origin.top, w: b.width, h: b.height };
    });
    arrange(this.names, all, s, keepOut);
  }

  // ---------- Hands on the large map ----------

  private listen(): void {
    const c = this.large;
    const at = (e: MouseEvent) => {
      const b = c.getBoundingClientRect();
      return { x: e.clientX - b.left, y: e.clientY - b.top };
    };
    /** The point of the land under a point of the screen. */
    const under = (p: { x: number; y: number }, v = this.shown): Point => ({ x: v.x + (p.x - v.ox) / v.k, z: v.z + (p.y - v.oy) / v.k });
    /** Zooms so that what was under `from` is under `to`. */
    const move = (from: { x: number; y: number }, to: { x: number; y: number }, by: number) => {
      const spot = under(from);
      const was = this.zoom;
      this.zoom = clamp(was * by, 1, ZOOM);
      const k = (this.shown.k * this.zoom) / was;
      this.pan = { x: spot.x - (to.x - this.shown.ox) / k, z: spot.z - (to.y - this.shown.oy) / k };
      const s = surface(c);
      if (!s) return;
      // At once, so that the next event counts from where the map now is, and so that it sticks to the finger.
      this.shown = this.view(s).now;
      if (this.state) this.drawLarge(this.state);
    };
    c.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      const p = at(e);
      this.fingers.set(e.pointerId, p);
      this.tap = this.fingers.size === 1 ? p : null;
    });
    c.addEventListener("pointermove", (e) => {
      const was = this.fingers.get(e.pointerId);
      if (!was) return;
      const p = at(e);
      if (this.tap && Math.hypot(p.x - this.tap.x, p.y - this.tap.y) <= TAP_PX) return;
      this.tap = null;
      this.fingers.set(e.pointerId, p);
      const other = [...this.fingers].find(([id]) => id !== e.pointerId)?.[1];
      if (!other) {
        c.classList.add("dragged");
        move(was, p, 1);
        return;
      }
      const mid = (a: { x: number; y: number }) => ({ x: (a.x + other.x) / 2, y: (a.y + other.y) / 2 });
      const apart = (a: { x: number; y: number }) => Math.max(20, Math.hypot(a.x - other.x, a.y - other.y));
      move(mid(was), mid(p), apart(p) / apart(was));
    });
    const up = (e: PointerEvent) => {
      if (!this.fingers.delete(e.pointerId)) return;
      c.classList.remove("dragged");
      const tap = this.tap;
      this.tap = null;
      if (tap && e.type === "pointerup") this.mark(tap, under(tap));
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const lines = e.deltaMode === 1 ? 16 : 1;
        // A pinch on a trackpad arrives as a wheel with Ctrl and small numbers.
        move(at(e), at(e), Math.exp(-e.deltaY * lines * (e.ctrlKey ? 0.012 : 0.0018)));
      },
      { passive: false },
    );
    // Whatever closes the map by a click must not hear the ones that mark a spot.
    c.addEventListener("click", (e) => e.stopPropagation());
  }

  private mark(tap: { x: number; y: number }, spot: Point): void {
    const pin = this.state?.pin;
    // Anywhere on the drawing of the pin, which stands above its spot.
    if (pin && Math.hypot(tap.x - px(this.shown, pin.x), tap.y - (py(this.shown, pin.z) - 12)) < 26) this.onPin(NaN, NaN);
    else {
      // A name means its place, also where it is written beside the body. Clicks on it did nothing there, and nobody knew why.
      const v = this.shown;
      const name = this.names.find((n) => Math.abs(px(v, n.at.x) + n.dx - tap.x) < n.w / 2 + 3 && Math.abs(py(v, n.at.z) + n.dy - tap.y) < n.h / 2 + 3);
      const far = (p: Point) => Math.hypot(p.x - spot.x, p.z - spot.z);
      const at = name ? name.spots.reduce((a, b) => (far(b) < far(a) ? b : a)) : this.cut.inside(spot) ? spot : null;
      if (!at) return;
      this.onPin(at.x, at.z);
    }
    this.dirty = true;
  }
}
