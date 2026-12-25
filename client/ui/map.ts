import { clamp, TAU } from "../../shared/math.ts";
import { FEVER, ORGAN_TEXT } from "../../shared/rules.ts";
import { ORGANS, type OrganId } from "../../shared/world.ts";
import type { HudState, MapSpot, OrganStatus } from "../state.ts";
import { clock, el, setText, show } from "./dom.ts";
import { COLOR, FONT } from "./markers.ts";
import { ARTERIES, FIGURE, HEART, LOOP, LUNG_LEFT, ORGAN_AT, VEINS } from "./vessels.ts";

/** Length of a wave of medicine as a share of the loop (MEDICINE.length over the trunk's 3900 units). */
const WAVE = 0.067;
/** How far u and v of a spot reach from the middle of its organ, in metres of the figure. */
const REACH: Record<OrganId, number> = { skin: 0.02, brain: 0.045, liver: 0.045, spleen: 0.03, lungs: 0.045 };

/** Head to hips, as they sit on the figure. */
const LISTED = ["brain", "lungs", "spleen", "liver", "skin"] as const;

/** MapSpot.loop (and a wave of medicine) as a place on the figure's vessels. */
export function loopPoint(at: number): [number, number] {
  const t = ((at % 1) + 1) % 1;
  let from = 0;
  for (const stretch of LOOP) {
    if (t <= stretch.to) {
      const p = stretch.pts;
      const share = stretch.to > from ? (t - from) / (stretch.to - from) : 0;
      let total = 0;
      for (let i = 2; i < p.length; i += 2) total += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
      let left = share * total;
      for (let i = 2; i < p.length; i += 2) {
        const d = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
        if (left <= d && d > 0) return [p[i - 2] + ((p[i] - p[i - 2]) * left) / d, p[i - 1] + ((p[i + 1] - p[i - 1]) * left) / d];
        left -= d;
      }
      return [p[p.length - 2], p[p.length - 1]];
    }
    from = stretch.to;
  }
  return [HEART[0], HEART[1]];
}

function spotPoint(s: MapSpot): [number, number] {
  if (s.organ === null) return loopPoint(s.loop);
  const [x, y] = ORGAN_AT[s.organ];
  const r = REACH[s.organ];
  return [x + clamp(s.u, -1, 1) * r, y - clamp(s.v, -1, 1) * r];
}

/** Where the names of the organs stand, beside the figure, in metres. */
const LABEL_AT: Record<OrganId, readonly [number, number]> = { brain: [0.2, 1.71], lungs: [-0.27, 1.42], spleen: [0.27, 1.3], liver: [-0.27, 1.16], skin: [0.33, 1.04] };

/** Part of the figure a canvas shows, in metres. */
interface Window {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
/** The corner map stops below the knees: every organ is above them, and they get a third more room. */
const CORNER: Window = { x0: -0.33, x1: 0.44, y0: 0.42, y1: 1.79 };

/** A canvas that keeps its pixels matched to its size on screen, with the still parts drawn once. */
class Sheet {
  readonly base = document.createElement("canvas");
  w = 0;
  h = 0;
  ratio = 1;
  private imageDrawn = false;
  constructor(readonly canvas: HTMLCanvasElement, private readonly view: Window) {}

  /** False while the canvas is not on screen. */
  begin(figure: HTMLImageElement, lineWidth: number): CanvasRenderingContext2D | null {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w === 0 || h === 0) return null;
    const ratio = Math.min(3, devicePixelRatio);
    const ready = figure.complete && figure.naturalWidth > 0;
    if (w !== this.w || h !== this.h || ratio !== this.ratio || this.imageDrawn !== ready) {
      this.w = w;
      this.h = h;
      this.ratio = ratio;
      this.imageDrawn = ready;
      this.canvas.width = this.base.width = Math.round(w * ratio);
      this.canvas.height = this.base.height = Math.round(h * ratio);
      this.paintBase(figure, ready, lineWidth);
    }
    const g = this.canvas.getContext("2d");
    if (!g) return null;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.drawImage(this.base, 0, 0);
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    g.lineCap = "round";
    g.lineJoin = "round";
    return g;
  }

  /** Metres on the figure to pixels of this sheet. The figure keeps its shape and is centred. */
  at(x: number, y: number): [number, number] {
    const s = this.scale;
    const v = this.view;
    return [this.w / 2 + (x - (v.x0 + v.x1) / 2) * s, this.h / 2 - (y - (v.y0 + v.y1) / 2) * s];
  }
  get scale(): number {
    const v = this.view;
    return Math.min(this.h / (v.y1 - v.y0), this.w / (v.x1 - v.x0));
  }

  private paintBase(figure: HTMLImageElement, ready: boolean, lineWidth: number): void {
    const g = this.base.getContext("2d");
    if (!g) return;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    const [left, top] = this.at(FIGURE.x0, FIGURE.y1);
    const s = this.scale;
    if (ready) g.drawImage(figure, left, top, (FIGURE.x1 - FIGURE.x0) * s, (FIGURE.y1 - FIGURE.y0) * s);
    g.lineCap = "round";
    g.lineJoin = "round";
    g.lineWidth = lineWidth;
    for (const [list, color] of [[VEINS, "#6d78d6"], [ARTERIES, "#d9566a"]] as const) {
      g.strokeStyle = color;
      g.beginPath();
      for (const v of list) {
        g.moveTo(...this.at(v[0], v[1]));
        for (let i = 2; i < v.length; i += 2) g.lineTo(...this.at(v[i], v[i + 1]));
      }
      g.stroke();
    }
  }
}

const FLAME = new Path2D("M0.6-7.5C1.2-4.2 5.4-2.6 5.4 1.8A5.4 5.4 0 0 1-5.4 1.8C-5.4-0.8-3.9-2-3.6-4.4C-2.2-3.8-1.4-2.7-1.2-1.4C0-3 0.8-5 0.600-7.500Z");
/** The same four signs on the figure and in the list: shape first, colour second. */
function organSign(g: CanvasRenderingContext2D, x: number, y: number, r: number, state: OrganStatus, share: number): void {
  g.lineWidth = r * 0.55;
  g.strokeStyle = COLOR.ink;
  g.beginPath();
  g.arc(x, y, r + r * 0.25, 0, TAU);
  g.stroke();
  g.lineWidth = Math.max(1.4, r * 0.34);
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  if (state === "open") {
    g.fillStyle = "rgba(255,255,255,0.28)";
    g.fill();
    g.strokeStyle = COLOR.white;
    g.stroke();
  } else if (state === "closing") {
    g.fillStyle = COLOR.ink;
    g.fill();
    // The time left, as a ring that empties round a flame.
    g.beginPath();
    g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(share, 0.04, 1));
    g.strokeStyle = COLOR.warm;
    g.stroke();
    g.save();
    g.translate(x, y);
    g.scale(r / 8, r / 8);
    g.fillStyle = COLOR.warm;
    g.fill(FLAME);
    g.restore();
  } else if (state === "closed") {
    g.fillStyle = "#6e0f26";
    g.fill();
    g.strokeStyle = COLOR.danger;
    g.stroke();
    const d = r * 0.45;
    g.strokeStyle = COLOR.white;
    g.beginPath();
    g.moveTo(x - d, y - d);
    g.lineTo(x + d, y + d);
    g.moveTo(x + d, y - d);
    g.lineTo(x - d, y + d);
    g.stroke();
  } else {
    g.fillStyle = COLOR.white;
    g.fill();
    g.strokeStyle = COLOR.ink;
    g.beginPath();
    g.arc(x, y, r * 0.5, 0, TAU);
    g.stroke();
    g.strokeStyle = COLOR.white;
    g.lineWidth = Math.max(1.2, r * 0.22);
    g.beginPath();
    g.arc(x, y, r * 1.6, 0, TAU);
    g.stroke();
  }
}

/** The person: small in a corner, large when asked for. On the large one an organ is a place to go to. */
export class BodyMap {
  private readonly figure = new Image();
  private readonly small: Sheet;
  private readonly large: Sheet;
  private readonly organs = new Map<OrganId, { root: HTMLButtonElement; state: HTMLElement }>();
  private wait = 0;
  private time = 0;
  open = false;
  onPick: (organ: OrganId) => void = () => {};

  constructor(smallCanvas: HTMLCanvasElement, private readonly panel: HTMLElement) {
    this.figure.src = FIGURE.src;
    this.small = new Sheet(smallCanvas, CORNER);
    const canvas = panel.querySelector("canvas");
    if (!canvas) throw new Error("The body map has no canvas");
    this.large = new Sheet(canvas, FIGURE);
    for (const [i, organ] of LISTED.entries()) {
      const state = el("small", {});
      // The click goes on to the panel, which closes.
      const root = el("button", { type: "button", class: "organ" }, el("kbd", {}, String(i + 1)), el("b", {}, ORGAN_TEXT[organ].name), state);
      root.addEventListener("click", () => this.onPick(organ));
      this.organs.set(organ, { root, state });
      panel.append(root);
    }
    // The number keys do the same as a click on an organ.
    window.addEventListener("keydown", (e) => {
      const n = /^Digit([1-5])$/.exec(e.code);
      if (n && this.open && !e.repeat) this.organs.get(LISTED[Number(n[1]) - 1])?.root.click();
    });
    canvas.addEventListener("click", (e) => {
      const box = canvas.getBoundingClientRect();
      const away = (x: number, y: number) => Math.hypot(e.clientX - box.left - x, e.clientY - box.top - y);
      const spots = [...ORGANS.map((id) => ({ id, at: ORGAN_AT[id] })), { id: "lungs" as const, at: LUNG_LEFT }].map(({ id, at }) => ({ id, d: away(...this.large.at(...at)) }));
      const nearest = spots.sort((a, b) => a.d - b.d)[0];
      if (nearest.d < 30) this.onPick(nearest.id);
    });
  }

  setOpen(on: boolean): void {
    this.open = on;
    show(this.panel, on);
    this.wait = 0;
  }

  update(s: HudState, dt: number): void {
    this.time += dt;
    // The map changes slowly; fifteen pictures a second are plenty.
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = 1 / 15;
    this.draw(this.small, s, false);
    if (!this.open) return;
    this.draw(this.large, s, true);
    const box = this.large.canvas.getBoundingClientRect();
    for (const organ of ORGANS) {
      const row = this.organs.get(organ);
      if (!row) continue;
      const state = s.organs[organ];
      const soon = s.next?.organs.includes(organ) ? s.next : null;
      setText(row.state, state === "closing" && soon ? `Burns in ${clock(soon.seconds)}` : state === "closed" ? "Burning" : "");
      row.root.dataset.state = state;
      const [x, y] = this.large.at(...LABEL_AT[organ]);
      const wide = row.root.offsetWidth;
      // On a narrow screen the names move in over the body rather than out of the picture.
      const left = clamp(box.left + x - (LABEL_AT[organ][0] < 0 ? wide : 0), 6, innerWidth - wide - 6);
      row.root.style.transform = `translate(${Math.round(left)}px, ${Math.round(box.top + y)}px) translateY(-50%)`;
    }
  }

  private draw(sheet: Sheet, s: HudState, large: boolean): void {
    const g = sheet.begin(this.figure, large ? 2 : 1);
    if (!g) return;
    const unit = large ? clamp(sheet.h / 560, 0.8, 1.3) : clamp(sheet.h / 190, 0.6, 1.1);

    // Medicine: a bright stretch of vessel that moves round.
    for (const head of s.map.medicine) {
      for (const [color, width] of [[COLOR.ink, large ? 10 : 6], ["#8ff6ff", large ? 6 : 3.5]] as const) {
        g.strokeStyle = color;
        g.lineWidth = width * unit;
        g.beginPath();
        for (let i = 0; i <= 10; i++) {
          const p = sheet.at(...loopPoint(head - WAVE * (1 - i / 10)));
          if (i === 0) g.moveTo(...p);
          else g.lineTo(...p);
        }
        g.stroke();
      }
    }

    const share = s.next ? s.next.seconds / FEVER.warn : 1;
    const r = (large ? 9 : 4.6) * unit;
    for (const organ of ORGANS) {
      const state = s.organs[organ];
      const [x, y] = sheet.at(...ORGAN_AT[organ]);
      organSign(g, x, y, r, state, share);
      if (organ === "lungs") organSign(g, ...sheet.at(...LUNG_LEFT), r, state, share);
      if (large) {
        // A thread from the organ to its name beside the figure.
        const [tx, ty] = sheet.at(...LABEL_AT[organ]);
        g.beginPath();
        g.moveTo(x + Math.sign(tx - x) * r * 1.9, y);
        g.lineTo(tx - Math.sign(tx - x) * 4, ty);
        g.strokeStyle = "rgba(255,255,255,0.45)";
        g.lineWidth = 1.5;
        g.stroke();
      }
      // Where the germ is on its way to.
      if (s.map.goal === organ) {
        const beat = (this.time * 1.2) % 1;
        g.beginPath();
        g.arc(x, y, r * (1.6 + beat), 0, TAU);
        g.globalAlpha = 1 - beat;
        g.strokeStyle = COLOR.you;
        g.lineWidth = 2.4 * unit;
        g.stroke();
        g.globalAlpha = 1;
      }
    }

    const dot = (at: [number, number], radius: number, fill: string, ring: string) => {
      g.beginPath();
      g.arc(at[0], at[1], radius, 0, TAU);
      g.lineWidth = 3 * unit;
      g.strokeStyle = COLOR.ink;
      g.stroke();
      g.fillStyle = fill;
      g.fill();
      g.lineWidth = 1.3 * unit;
      g.strokeStyle = ring;
      g.stroke();
    };
    for (const p of s.map.pings) {
      const at = sheet.at(...spotPoint(p));
      const beat = (this.time * 1.6) % 1;
      g.beginPath();
      g.arc(at[0], at[1], (large ? 8 + beat * 14 : 5 + beat * 8) * unit, 0, TAU);
      g.strokeStyle = COLOR.mate;
      g.lineWidth = 2.6 * unit;
      g.globalAlpha = 1 - beat * 0.8;
      g.stroke();
      g.globalAlpha = 1;
    }
    for (const [i, m] of s.map.mates.entries()) {
      const at = sheet.at(...spotPoint(m.spot));
      dot(at, (large ? 5.5 : 3.2) * unit, COLOR.mate, COLOR.white);
      if (large) {
        g.font = `600 ${Math.round(12 * unit)}px ${FONT}`;
        g.textAlign = "center";
        g.lineWidth = 4;
        g.strokeStyle = COLOR.ink;
        // Over and under by turns, so mates who stay together can both be read.
        const ny = at[1] + (i % 2 === 0 ? -13 : 15) * unit;
        g.strokeText(m.name, at[0], ny);
        g.fillStyle = COLOR.mateText;
        g.fillText(m.name, at[0], ny);
      }
    }
    if (!s.map.me) return;
    const me = sheet.at(...spotPoint(s.map.me));
    // A ring that breathes, so the eye finds it first.
    const beat = (this.time * 1.1) % 1;
    g.beginPath();
    g.arc(me[0], me[1], (large ? 8 + beat * 12 : 5 + beat * 6) * unit, 0, TAU);
    g.strokeStyle = COLOR.you;
    g.globalAlpha = 1 - beat;
    g.lineWidth = 2 * unit;
    g.stroke();
    g.globalAlpha = 1;
    dot(me, (large ? 7 : 4.2) * unit, COLOR.you, COLOR.ink);
  }
}
