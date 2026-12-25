import { clamp, TAU } from "../../shared/math.ts";
import { ORGAN_TEXT } from "../../shared/rules.ts";
import type { Marker } from "../state.ts";

/** One colour, one meaning, on the canvas as in the style sheet: lime is you, magenta an enemy, blue a teammate, orange what to press and what burns. */
export const COLOR = {
  ink: "#1c0b26",
  white: "#ffffff",
  you: "#c4f22a",
  foe: "#ff2e93",
  foeText: "#ff8cc4",
  mate: "#39b6ff",
  mateText: "#a4dcff",
  searching: "#ffd23f",
  danger: "#ff2146",
  warm: "#ffa36b",
} as const;
export const FONT = "Rubik, system-ui, sans-serif";

/** A hit taken: where from (radians clockwise from straight ahead) and how hard. */
export interface Blow {
  from: number;
  strength: number;
  age: number;
}
export const BLOW_SECONDS = 0.8;

/** The player's own germ on the screen, with what it carries. */
export interface Own {
  x: number;
  y: number;
  r: number;
  health: number;
  armour: number;
  /** From 0, with a fraction. */
  strain: number;
  /** 0..1 while it infects a cell or wakes somebody. */
  busy: number;
}
/** What a bar still shows of the health just lost. */
interface Ghost {
  health: number;
  shown: number;
  wait: number;
  seen: number;
}

/** One hundredth of the screen's height, or less where it is narrow. The style sheet has the same as --h. */
export const unit = (): number => Math.min(innerHeight / 100, innerWidth * (innerWidth > innerHeight ? 0.0062 : 0.019));

const touch = (): boolean => document.documentElement.classList.contains("touch");

/**
 * What is written on the picture itself. Everybody carries the same tag, a level in a circle and a bar of health: the player always, others only while
 * they are being fought. That way one shape has to be learned, once.
 */
export class MarkerLayer {
  private readonly g: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private ratio = 1;
  private time = 0;
  private frame = 0;
  private readonly ghosts = new Map<number, Ghost>();
  /** 0..1, makes room under the germ for the ring round it. */
  private lift = 0;
  /** Counts down from a new level. */
  private grown = 0;
  private level = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const g = canvas.getContext("2d");
    if (!g) throw new Error("No 2D canvas for the signs");
    this.g = g;
  }

  private fit(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const ratio = Math.min(3, devicePixelRatio);
    if (w !== this.width || h !== this.height || ratio !== this.ratio) {
      this.width = w;
      this.height = h;
      this.ratio = ratio;
      this.canvas.width = Math.round(w * ratio);
      this.canvas.height = Math.round(h * ratio);
    }
    this.g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
  }
  clear(): void {
    this.g.setTransform(1, 0, 0, 1, 0, 0);
    this.g.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
  /** Nothing from one match may show up in the next. */
  reset(): void {
    this.clear();
    this.ghosts.clear();
    this.grown = this.level = 0;
  }

  draw(markers: readonly Marker[], own: Own | null, blows: readonly Blow[], dt: number): void {
    this.time += dt;
    this.frame++;
    this.clear();
    this.fit();
    const g = this.g;
    g.lineJoin = "round";
    g.lineCap = "round";
    const u = unit();
    if (own && own.busy > 0) this.ring(own, u);
    this.lift += ((own && own.busy > 0 ? 1 : 0) - this.lift) * (1 - Math.exp(-dt * 10));
    for (const m of markers) {
      if (m.kind === "foe") this.tag(m.x, m.y - 0.4 * u, 0.92, m.id, m.health, 0, m.level, COLOR.foe, COLOR.foeText, m.name, dt, u);
      else if (m.kind === "mate") this.mate(m, dt, u);
      else if (m.kind === "white") this.white(m, u);
      else if (m.kind === "scent") this.scent(m, u);
      else if (m.kind === "exit") this.text(ORGAN_TEXT[m.organ].name, m.x, m.y, Math.max(17, 3 * u), m.closing ? COLOR.warm : COLOR.white, 800);
      else if (m.kind === "spore") this.spore(m, u);
      else if (m.kind === "ping") this.ping(m, u);
      else this.you(m, u);
    }
    if (own) {
      const level = Math.floor(own.strain);
      if (level > this.level) this.grown = 0.6;
      this.level = level;
      this.grown = Math.max(0, this.grown - dt);
      // Under the germ: whoever it fights is nearly always above it on the screen, with a tag of their own.
      this.tag(own.x, clamp(own.y + own.r + (2.4 + 3.2 * this.lift) * u, 5 * u, this.height - (touch() ? 3 : 14) * u), 1, -1, own.health, own.armour, own.strain, COLOR.you, COLOR.you, null, dt, u);
    }
    this.blows(blows);
    for (const [id, h] of this.ghosts) if (h.seen !== this.frame) this.ghosts.delete(id);
  }

  // ---------- Pieces ----------

  private text(s: string, x: number, y: number, size: number, color: string, weight = 700): void {
    const g = this.g;
    g.font = `${weight} ${Math.round(size)}px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.strokeStyle = COLOR.ink;
    g.lineWidth = Math.max(3.5, size * 0.24);
    g.strokeText(s, x, y);
    g.fillStyle = color;
    g.fillText(s, x, y);
  }
  /** A wedge at (x, y) pointing along `a` (screen radians, 0 is right). */
  private wedge(x: number, y: number, a: number, size: number, color: string): void {
    const g = this.g;
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.beginPath();
    g.moveTo(size, 0);
    g.lineTo(-size * 0.55, -size * 0.85);
    g.lineTo(-size * 0.55, size * 0.85);
    g.closePath();
    g.lineWidth = 5;
    g.strokeStyle = COLOR.ink;
    g.stroke();
    g.fillStyle = color;
    g.fill();
    g.restore();
  }
  /** Points from the middle of the screen to something at its border: which way to turn. */
  private arrow(x: number, y: number, away: number, size: number, color: string): void {
    const a = Math.atan2(y - this.height / 2, x - this.width / 2);
    this.wedge(x + Math.cos(a) * away, y + Math.sin(a) * away, a, size, color);
  }

  private ghost(id: number, health: number, dt: number): Ghost {
    let h = this.ghosts.get(id);
    if (!h) this.ghosts.set(id, (h = { health, shown: health, wait: 0, seen: 0 }));
    if (health < h.health - 0.004) h.wait = 0.35;
    h.health = health;
    h.wait -= dt;
    if (h.wait <= 0) h.shown += (health - h.shown) * (1 - Math.exp(-dt * 9));
    h.shown = Math.max(h.shown, health);
    h.seen = this.frame;
    return h;
  }
  /** Level (none below 0) and health of one germ. The piece just lost stays white for a moment before it falls off. */
  private tag(x: number, y: number, size: number, id: number, health: number, armour: number, strain: number, color: string, nameColor: string, name: string | null, dt: number, u: number): void {
    const g = this.g;
    const w = clamp(15 * u, 92, 150) * size;
    const h = clamp(1.6 * u, 10, 14) * size;
    const r = h * 1.3;
    const left = x - w / 2 + r * 0.5;
    const top = y - h / 2;
    const { shown } = this.ghost(id, health, dt);
    const low = health < 0.3;
    const beat = low ? 0.5 + 0.5 * Math.sin(this.time * 11) : 0;
    g.beginPath();
    g.roundRect(left - 3, top - 3, w + 6, h + 6, h);
    g.fillStyle = COLOR.ink;
    g.fill();
    g.save();
    g.beginPath();
    g.roundRect(left, top, w, h, h / 2);
    g.clip();
    g.fillStyle = "rgba(255,255,255,0.2)";
    g.fillRect(left, top, w, h);
    g.fillStyle = COLOR.white;
    g.fillRect(left, top, w * clamp(shown, 0, 1), h);
    g.fillStyle = low && beat > 0.5 ? COLOR.danger : color;
    // Whoever is alive has something left in it.
    g.fillRect(left, top, w * clamp(health, health > 0 ? 0.05 : 0, 1), h);
    if (armour > 0) {
      g.fillStyle = COLOR.ink;
      g.fillRect(left, top, w * clamp(armour, 0, 1), h * 0.48);
      g.fillStyle = COLOR.white;
      g.fillRect(left, top, w * clamp(armour, 0, 1), h * 0.36);
    }
    g.restore();

    if (name !== null) this.text(name, x + r * 0.3, top - Math.max(13, 1.7 * u), Math.max(14, 2.1 * u), nameColor, 800);
    if (strain < 0) return;
    // The level, in a ring that fills up to the next one. The player's first is called 1.
    const mine = id < 0;
    const grow = mine && this.grown > 0 ? 1 + 0.7 * Math.sin((this.grown / 0.6) * Math.PI) : 1;
    const [cx, cy, cr] = [left - r * 0.35, y, r * grow];
    g.beginPath();
    g.arc(cx, cy, cr + 3, 0, TAU);
    g.fillStyle = COLOR.ink;
    g.fill();
    if (mine) {
      g.lineWidth = cr * 0.3;
      g.strokeStyle = "rgba(255,255,255,0.25)";
      g.beginPath();
      g.arc(cx, cy, cr * 0.86, 0, TAU);
      g.stroke();
      const part = strain >= 5 ? 1 : strain % 1;
      if (part > 0) {
        g.strokeStyle = color;
        g.lineCap = "butt";
        g.beginPath();
        g.arc(cx, cy, cr * 0.86, -Math.PI / 2, -Math.PI / 2 + TAU * part);
        g.stroke();
        g.lineCap = "round";
      }
    } else {
      g.fillStyle = color;
      g.beginPath();
      g.arc(cx, cy, cr * 0.9, 0, TAU);
      g.fill();
    }
    g.font = `900 ${Math.round(cr * (mine ? 1.05 : 1.25))}px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = COLOR.white;
    g.fillText(String(Math.floor(strain) + 1), cx, cy + cr * 0.06);
  }

  /** How far the cell is that the germ is at work on. */
  private ring(own: Own, u: number): void {
    const g = this.g;
    const r = own.r + 2 * u;
    const wide = clamp(0.9 * u, 5, 8);
    g.lineCap = "butt";
    for (const [color, width, share] of [[COLOR.ink, wide + 5, 1], ["rgba(255,255,255,0.28)", wide, 1], [COLOR.you, wide, own.busy]] as const) {
      g.beginPath();
      g.arc(own.x, own.y, r, -Math.PI / 2, -Math.PI / 2 + TAU * share);
      g.strokeStyle = color;
      g.lineWidth = width;
      g.globalAlpha = color === COLOR.ink ? 0.7 : 1;
      g.stroke();
    }
    g.globalAlpha = 1;
    g.lineCap = "round";
  }

  private white(m: Extract<Marker, { kind: "white" }>, u: number): void {
    const coming = m.mood === "hunting" || m.mood === "striking";
    const swell = m.mood === "striking" ? 1.3 + 0.2 * Math.sin(this.time * 24) : 1;
    const size = Math.max(26, 5 * u) * swell * (m.edge ? 0.85 : 1);
    const color = coming ? COLOR.danger : COLOR.searching;
    if (m.mood !== "calm") this.text(coming ? "!" : "?", m.x, m.y, size, color, 900);
    if (m.edge) this.arrow(m.x, m.y, size * 0.75, size * 0.36, color);
    if (!m.word) return;
    const [name, line] = m.word;
    const y = m.y - (m.mood === "calm" ? 0 : size * 0.8);
    this.text(name, m.x, y - Math.max(19, 3.2 * u), Math.max(17, 2.9 * u), COLOR.white, 900);
    this.text(line, m.x, y, Math.max(14, 2.2 * u), COLOR.white, 800);
  }
  /** Which way to the nearest enemy. */
  private scent(m: Extract<Marker, { kind: "scent" }>, u: number): void {
    const size = Math.max(12, 2.3 * u) * (1 + 0.14 * Math.sin(this.time * 4));
    if (m.edge) this.arrow(m.x, m.y, 0, size, COLOR.foe);
    else this.wedge(m.x, m.y, Math.PI / 2, size, COLOR.foe);
  }
  private mate(m: Extract<Marker, { kind: "mate" }>, dt: number, u: number): void {
    if (m.edge) {
      this.g.beginPath();
      this.g.arc(m.x, m.y, 9, 0, TAU);
      this.g.fillStyle = COLOR.ink;
      this.g.fill();
      this.g.beginPath();
      this.g.arc(m.x, m.y, 6, 0, TAU);
      this.g.fillStyle = COLOR.mate;
      this.g.fill();
      this.arrow(m.x, m.y, 16, 8, COLOR.mate);
    } else if (m.health < 0.98) this.tag(m.x, m.y - 0.4 * u, 0.7, m.id + 100, m.health, 0, m.level ?? -1, COLOR.mate, COLOR.mateText, m.name, dt, u);
    else this.text(m.name, m.x, m.y - 6, Math.max(14, 2 * u), COLOR.mateText, 800);
  }
  private spore(m: Extract<Marker, { kind: "spore" }>, u: number): void {
    const g = this.g;
    const r = Math.max(13, 2 * u);
    for (const [color, width] of [[COLOR.ink, 8], [COLOR.mate, 4]] as const) {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.beginPath();
      g.arc(m.x, m.y, r, 0, TAU);
      g.moveTo(m.x - r * 0.45, m.y);
      g.lineTo(m.x + r * 0.45, m.y);
      g.moveTo(m.x, m.y - r * 0.45);
      g.lineTo(m.x, m.y + r * 0.45);
      g.stroke();
    }
    this.text(m.name, m.x, m.y - r - 14, Math.max(14, 2 * u), COLOR.mateText, 800);
    if (m.edge) this.arrow(m.x, m.y, r + 10, 9, COLOR.mate);
  }
  private ping(m: Extract<Marker, { kind: "ping" }>, u: number): void {
    this.wedge(m.x, m.y - 12, Math.PI / 2, 12, COLOR.mate);
    this.text(m.name, m.x, m.y - 34, Math.max(14, 1.9 * u), COLOR.mateText, 800);
    if (m.edge) this.arrow(m.x, m.y, 18, 8, COLOR.mate);
  }
  private you(m: Extract<Marker, { kind: "you" }>, u: number): void {
    this.wedge(m.x, m.y, Math.PI / 2, 10, COLOR.you);
    this.text("You", m.x, m.y - 24, Math.max(20, 3.4 * u), COLOR.you, 900);
  }

  private blows(blows: readonly Blow[]): void {
    const g = this.g;
    const r = Math.min(this.width, this.height) * 0.24;
    g.lineCap = "butt";
    for (const b of blows) {
      // Straight ahead is up on the screen.
      const a = b.from - Math.PI / 2;
      const half = 0.24 + 0.16 * clamp(b.strength, 0, 1);
      g.globalAlpha = clamp((1 - b.age / BLOW_SECONDS) * 1.4, 0, 1);
      for (const [color, width] of [[COLOR.ink, 11 + 5 * b.strength], [COLOR.white, 7 + 5 * b.strength], [COLOR.danger, 4 + 5 * b.strength]] as const) {
        g.beginPath();
        g.arc(this.width / 2, this.height / 2, r, a - half, a + half);
        g.strokeStyle = color;
        g.lineWidth = width;
        g.stroke();
      }
    }
    g.lineCap = "round";
    g.globalAlpha = 1;
  }
}
