import { itemName } from "../../shared/items.ts";
import { clamp, TAU } from "../../shared/math.ts";
import { ORGAN_TEXT } from "../../shared/rules.ts";
import type { Marker } from "../state.ts";
import { clock } from "./dom.ts";
import { ICON, ITEM_ICON } from "./icons.ts";

/**
 * Everything that has to be told apart at a glance, drawn on one canvas over the picture: fixed size on screen,
 * on top of the world, nearest last, each with a dark outline so it reads on red, rose, teal and white.
 * A category is told three times over, by colour, outline shape and drawing:
 *   enemy   magenta, square bar over a down-pointing wedge      mate   blue, round bar under a round dot
 *   immune  shield (grey, yellow ?, red !)                       item   gold ring with the thing in it
 *   act     white ring with arrows going in, and the key          sick   ring that fills
 *   way out rectangular sign with an arrow                       spore  blue ring with a cross
 */
export const COLOR = {
  ink: "#1c0b26",
  white: "#ffffff",
  you: "#c4f22a",
  foe: "#ff2e93",
  foeText: "#ff8cc4",
  mate: "#39b6ff",
  mateText: "#a4dcff",
  item: "#ffc21a",
  calm: "#d9d2e6",
  violet: "#6b3cff",
  searching: "#ffd23f",
  danger: "#ff2146",
  warm: "#ffa36b",
} as const;

export const FONT = "Rubik, system-ui, sans-serif";
const MAX_MARKERS = 40;
const FAINTEST: Record<Marker["kind"], number> = { foe: 0.85, mate: 0.95, immune: 0.85, item: 0.78, act: 1, sick: 0.82, exit: 0.92, way: 0.98, spore: 0.95, ping: 0.92, you: 1 };
/**
 * Where the game loop puts a germ's sign, in units above the germ, and half the germ's length (client/signs.ts and
 * client/camera.ts): together they say where on the screen the germ itself is.
 */
const GERM_LIFT = 2.1;
const GERM_HALF = 1.5;
const CAMERA = { arm: 11, fovWide: 66, fovTall: 82 };
/** One unit of the game, in every organ. */
const MICROMETRES = 1.2;
/** Units a second at which the great vessels carry a germ along. */
const RIDE = 115;
/** Room for a sign and the name under it, which is wider than it is tall. */
const PAD = { x: 46, y: 32 };

export interface Numbers {
  x: number;
  y: number;
  text: string;
  kind: "mine" | "crit" | "heal";
  age: number;
  drift: number;
}
/** A hit taken: where from (radians clockwise from straight ahead) and how hard. */
export interface Blow {
  from: number;
  strength: number;
  age: number;
}
export const NUMBER_SECONDS = 0.8;
export const BLOW_SECONDS = 0.9;

/** A part of the screen that signs pushed to the border must not land on. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Placed {
  m: Marker;
  x: number;
  y: number;
  /** Size and opacity from distance. */
  k: number;
  alpha: number;
  rank: number;
  /** False when a nearer or more urgent sign already sits here. */
  named: boolean;
}

const SHIELD = new Path2D("M0-14L12-9.5V0C12 7.5 6.5 12 0 15C-6.5 12-12 7.5-12 0V-9.5Z");
const paths = new Map<string, Path2D>();
const path = (d: string): Path2D => {
  let p = paths.get(d);
  if (!p) paths.set(d, (p = new Path2D(d)));
  return p;
};

/** Where a crowded sign at the border may move to, nearest first. */
const ASIDE = [36, 72, 108].flatMap((d) => [[0, -d], [0, d], [-d, 0], [d, 0]] as const);

/** How urgent a sign is. Higher ones are placed first and drawn last. */
function rankOf(m: Marker): number {
  switch (m.kind) {
    case "immune": return m.onMe ? 9 : m.friendly ? 4 : 6;
    case "foe": return m.locked ? 10 : 8;
    case "way": return 9;
    case "exit": return 5;
    case "mate": return 4;
    case "spore": return 5;
    case "sick": return 3;
    case "act": return 7;
    case "item": return 1;
    case "ping": return 3;
    case "you": return 11;
  }
}

export class MarkerLayer {
  private readonly g: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private ratio = 1;
  private readonly widths = new Map<string, number>();
  private readonly boxes: Rect[] = [];
  private time = 0;
  /** Where the player's own germ is while an enemy's sign lies on it. */
  private fighting: { x: number; y: number; r: number } | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const g = canvas.getContext("2d");
    if (!g) throw new Error("No 2D canvas for the markers");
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

  /** `next` is the fever's countdown, shown on the signs of a closing organ. `fleeing` makes the ways out stand out. */
  draw(markers: readonly Marker[], o: { dt: number; next: number | null; fleeing: boolean; avoid: readonly Rect[]; body: { x: number; y: number; r: number } | null; numbers: readonly Numbers[]; blows: readonly Blow[] }): void {
    this.time += o.dt;
    this.clear();
    this.fit();
    const g = this.g;
    g.lineJoin = "round";
    g.lineCap = "round";

    const placed: Placed[] = [];
    const tagged = markers.some((m) => m.kind === "you");
    for (const m of markers) {
      // Off screen only the signs that ask for action are worth an arrow.
      if (m.edge && (m.kind === "item" || m.kind === "sick" || (m.kind === "immune" && !m.onMe))) continue;
      if (m.kind === "mate" && m.life === "dead") continue;
      // Signs with a word under them need more room than a bare one.
      const room = m.kind === "act" || m.kind === "sick" ? 30 : 12;
      const under = !m.edge && o.avoid.some((r) => m.x > r.left - room && m.x < r.right + room && m.y > r.top - room && m.y < r.bottom + room);
      // Behind a button nobody can read it. Things that matter step aside, the rest waits until it comes out.
      if (under && (m.kind === "item" || m.kind === "sick")) continue;
      const wide = m.kind === "way" || m.kind === "exit" ? 74 : PAD.x;
      const at = m.edge || under ? this.inset(m.x, m.y, o.avoid, wide) : { x: m.x, y: m.y };
      if (o.body && m.kind !== "foe" && m.kind !== "immune" && m.kind !== "you") this.offBody(at, o.body, m.kind === "way" || m.kind === "exit" ? 46 : 20, tagged ? 30 : 0);
      placed.push({
        m, x: at.x, y: at.y, rank: rankOf(m), named: true,
        k: clamp(1.1 - m.dist * 0.0035, 0.74, 1),
        alpha: m.kind === "immune" && m.onMe ? 1 : clamp(1.15 - m.dist / 220, FAINTEST[m.kind], 1),
      });
    }
    // Urgent and near signs claim their space first; the ones that would pile on them fade and lose their names.
    placed.sort((a, b) => b.rank - a.rank || a.m.dist - b.m.dist);
    if (placed.length > MAX_MARKERS) placed.length = MAX_MARKERS;
    this.boxes.length = 0;
    for (const p of placed) {
      const germ = p.m.kind === "foe" || p.m.kind === "mate";
      const half = germ && !p.m.edge ? 30 : p.m.kind === "exit" || p.m.kind === "way" ? 48 : 16;
      // A germ's bar and name stand above its anchor.
      const lift = germ && !p.m.edge ? 24 : 0;
      const boxAt = (x: number, y: number): Rect => ({ left: x - half * p.k, right: x + half * p.k, top: y - lift - 14 * p.k, bottom: y - lift + 14 * p.k });
      const taken = (box: Rect) => this.boxes.some((b) => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top);
      let box = boxAt(p.x, p.y);
      // Signs at the border say "over there", so they may move up to make room for each other.
      if (p.m.edge && taken(box)) {
        const free = ASIDE.map(([x, y]) => ({ x: p.x + x, y: p.y + y })).find((q) => !this.blocked(q.x, q.y, o.avoid) && !taken(boxAt(q.x, q.y)));
        if (free) {
          Object.assign(p, free);
          box = boxAt(p.x, p.y);
        }
      }
      if (taken(box)) {
        // Of things to take that lie together, one sign is enough.
        if (p.m.kind === "item") p.alpha = 0;
        p.named = false;
        // What the button means never looks switched off.
        if (p.rank < 8 && p.m.kind !== "act") p.alpha *= 0.55;
      } else this.boxes.push(box);
    }
    // In a close fight the enemy's sign lies on the player's own germ. Then that one gets its name too.
    const { body } = o;
    if (body && placed.some((p) => p.m.kind === "foe" && !p.m.edge && !p.m.walled && Math.abs(p.x - body.x) < body.r + 34 && Math.abs(p.y - body.y) < body.r + 40) && !placed.some((p) => p.m.kind === "you")) this.fighting = body;
    else this.fighting = null;
    // Least urgent first, far before near, so what matters ends up on top.
    placed.sort((a, b) => a.rank - b.rank || b.m.dist - a.m.dist);
    for (const p of placed) {
      g.globalAlpha = p.alpha;
      this.one(p, o.next, o.fleeing);
    }
    g.globalAlpha = 1;
    if (this.fighting) {
      const { x, y, r } = this.fighting;
      // Under it if there is room, otherwise on the side where no enemy's name is.
      const free = (px: number, py: number) => !this.blocked(px, py, o.avoid, 20) && !this.boxes.some((b) => px + 20 > b.left && px - 20 < b.right && py + 10 > b.top && py - 10 < b.bottom);
      const spots = [[x, y + r + 25, x, y + r + 10, -Math.PI / 2], [x - r - 32, y, x - r - 11, y, 0], [x + r + 32, y, x + r + 11, y, Math.PI]] as const;
      const spot = spots.find(([tx, ty]) => free(tx, ty));
      if (spot) {
        this.wedge(spot[2], spot[3], spot[4], 6, COLOR.you);
        this.text("You", spot[0], spot[1], 14, COLOR.you, 800);
      }
    }
    this.blows(o.blows);
    this.numbers(o.numbers);
  }

  /** Slides a sign off the player's own germ, the shortest way up or to a side. `tag` is the height of the word above it. */
  private offBody(at: { x: number; y: number }, body: { x: number; y: number; r: number }, half: number, tag: number): void {
    const [dx, dy] = [at.x - body.x, at.y - body.y];
    const [w, h] = [body.r + half, body.r + 22 + tag];
    if (Math.abs(dx) >= w || Math.abs(dy) >= h) return;
    if (h + dy < w - Math.abs(dx)) at.y = body.y - h;
    else at.x = body.x + (dx < 0 ? -w : w);
  }

  /** Pixels that one unit of the world takes at this distance from the player. */
  private unit(dist: number): number {
    const fov = this.width > this.height ? CAMERA.fovWide : CAMERA.fovTall;
    return this.height / (2 * Math.tan((fov * Math.PI) / 360) * (dist + CAMERA.arm));
  }

  /** Brings a sign at the border inside, then slides it the shortest way clear of the buttons and bars. */
  private inset(x: number, y: number, avoid: readonly Rect[], wide: number): { x: number; y: number } {
    const at = { x: clamp(x, wide - 6, this.width - wide + 6), y: clamp(y, 40, this.height - 44) };
    if (!this.blocked(at.x, at.y, avoid, wide)) return at;
    let best = at;
    let far = Infinity;
    const consider = (px: number, py: number) => {
      const d = Math.hypot(px - at.x, py - at.y);
      if (d < far && !this.blocked(px, py, avoid, wide)) {
        far = d;
        best = { x: px, y: py };
      }
    };
    for (const r of avoid) {
      consider(at.x, r.top - PAD.y - 1);
      consider(at.x, r.bottom + PAD.y + 1);
      consider(r.left - wide - 1, at.y);
      consider(r.right + wide + 1, at.y);
    }
    return best;
  }
  /** Off the screen, or on a button or a bar. */
  private blocked(x: number, y: number, avoid: readonly Rect[], wide = PAD.x): boolean {
    return x < 24 || x > this.width - 24 || y < 24 || y > this.height - 40 || avoid.some((r) => x > r.left - wide && x < r.right + wide && y > r.top - PAD.y && y < r.bottom + PAD.y);
  }

  private one(p: Placed, next: number | null, fleeing: boolean): void {
    const { m } = p;
    switch (m.kind) {
      case "foe": return this.foe(p, m);
      case "you": return this.you(p);
      case "mate": return this.mate(p, m);
      case "immune": return this.immune(p, m);
      case "item": return this.item(p, m);
      case "act": return this.act(p, m);
      case "sick": return this.sick(p, m);
      case "exit": return this.exit(p, m, next, fleeing);
      case "way": return this.way(p, m);
      case "spore": return this.spore(p, m.name);
      case "ping": return this.ping(p, m.name);
    }
  }

  // ---------- Pieces ----------

  private text(s: string, x: number, y: number, size: number, color: string, weight = 700, align: CanvasTextAlign = "center"): void {
    const g = this.g;
    g.font = `${weight} ${size}px ${FONT}`;
    g.textAlign = align;
    g.textBaseline = "middle";
    g.strokeStyle = COLOR.ink;
    g.lineWidth = 3.5;
    g.strokeText(s, x, y);
    g.fillStyle = color;
    g.fillText(s, x, y);
  }
  private measure(s: string, font: string): number {
    const key = font + s;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.g.font = font;
      w = this.g.measureText(s).width;
      if (this.widths.size > 300) this.widths.clear();
      this.widths.set(key, w);
    }
    return w;
  }
  private icon(d: string, x: number, y: number, size: number, color: string, weight: number, under: number): void {
    const g = this.g;
    g.save();
    g.translate(x - size / 2, y - size / 2);
    g.scale(size / 24, size / 24);
    const p = path(d);
    if (under > 0) {
      g.strokeStyle = COLOR.ink;
      g.lineWidth = weight + under;
      g.stroke(p);
    }
    g.strokeStyle = color;
    g.lineWidth = weight;
    g.stroke(p);
    g.restore();
  }
  private dot(x: number, y: number, r: number, fill: string | null, stroke: string, width: number): void {
    const g = this.g;
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    if (fill !== null) {
      g.fillStyle = fill;
      g.fill();
    }
    g.lineWidth = width + 3;
    g.strokeStyle = COLOR.ink;
    g.stroke();
    g.lineWidth = width;
    g.strokeStyle = stroke;
    g.stroke();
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
    // Magenta and red are close to the colour of blood, so those two get a white rim inside the dark one.
    const threat = color === COLOR.foe || color === COLOR.danger;
    g.lineWidth = threat ? 6.5 : 4;
    g.strokeStyle = COLOR.ink;
    g.stroke();
    if (threat) {
      g.lineWidth = 2.5;
      g.strokeStyle = COLOR.white;
      g.stroke();
    }
    g.fillStyle = color;
    g.fill();
    g.restore();
  }
  /** Points from the middle of the screen to the sign: which way to turn. */
  private arrow(p: Placed, gap: number, color: string, size = 9): void {
    const a = Math.atan2(p.m.y - this.height / 2, p.m.x - this.width / 2);
    this.wedge(p.x + Math.cos(a) * gap, p.y + Math.sin(a) * gap, a, size, color);
  }
  private bar(x: number, y: number, w: number, h: number, share: number, color: string, round: number): void {
    const g = this.g;
    g.fillStyle = COLOR.ink;
    g.beginPath();
    g.roundRect(x - w / 2 - 2, y - h / 2 - 2, w + 4, h + 4, round ? round + 2 : 1.5);
    g.fill();
    g.fillStyle = "rgba(255,255,255,0.22)";
    g.beginPath();
    g.roundRect(x - w / 2, y - h / 2, w, h, round);
    g.fill();
    if (share <= 0) return;
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(x - w / 2, y - h / 2, Math.max(round * 2, w * clamp(share, 0, 1)), h, round);
    g.fill();
  }

  // ---------- Categories ----------

  private foe(p: Placed, m: Extract<Marker, { kind: "foe" }>): void {
    const g = this.g;
    if (m.edge) {
      this.dot(p.x, p.y, 8, COLOR.foe, COLOR.white, 1.5);
      this.arrow(p, 17, COLOR.foe);
      return;
    }
    if (m.walled) {
      // There, but behind something: a wedge that is only an outline, struck through. No attack gets there yet.
      const [r, y] = [7 * p.k, p.y - 6];
      g.save();
      g.globalAlpha *= 0.8;
      g.beginPath();
      g.moveTo(p.x, y + r);
      g.lineTo(p.x - r * 0.85, y - r * 0.55);
      g.lineTo(p.x + r * 0.85, y - r * 0.55);
      g.closePath();
      g.moveTo(p.x - r * 1.25, y + r * 0.85);
      g.lineTo(p.x + r * 1.25, y - r * 0.95);
      for (const [width, color] of [[5, COLOR.ink], [2, COLOR.foeText]] as const) {
        g.lineWidth = width;
        g.strokeStyle = color;
        g.stroke();
      }
      g.restore();
      return;
    }
    if (m.locked) {
      const unit = this.unit(m.dist);
      const r = clamp(GERM_HALF * unit, 16, 70);
      const cy = p.y + GERM_LIFT * unit;
      const arm = r * 0.45;
      for (const pass of [[COLOR.ink, 8], [COLOR.white, 5.5], [COLOR.foe, 3]] as const) {
        g.strokeStyle = pass[0];
        g.lineWidth = pass[1];
        g.beginPath();
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          g.moveTo(p.x + sx * r, cy + sy * (r - arm));
          g.lineTo(p.x + sx * r, cy + sy * r);
          g.lineTo(p.x + sx * (r - arm), cy + sy * r);
        }
        g.stroke();
      }
    }
    const top = p.y - 4;
    this.wedge(p.x, top, Math.PI / 2, 6.5 * p.k, COLOR.foe);
    // In a crowd only the first keeps its bar and name, or they would pile up into a block nobody can read.
    if (!p.named) return;
    const w = 46 * p.k;
    this.bar(p.x, top - 11, w, 6, m.health, COLOR.foe, 0);
    this.text(m.name, p.x, top - 23, Math.round(13 * Math.max(0.9, p.k)), COLOR.foeText);
    // Strain level: one square each, so a strong enemy is seen before the fight.
    for (let i = 0; i < m.level; i++) {
      const x = p.x + w / 2 + 6 + i * 6;
      g.fillStyle = COLOR.ink;
      g.fillRect(x - 1.5, top - 14, 7, 7);
      g.fillStyle = COLOR.foe;
      g.fillRect(x, top - 12.5, 4, 4);
    }
  }

  private mate(p: Placed, m: Extract<Marker, { kind: "mate" }>): void {
    const spore = m.life === "spore";
    if (m.edge) {
      this.dot(p.x, p.y, 11, COLOR.mate, COLOR.white, 2);
      this.text(m.name.slice(0, 1).toUpperCase(), p.x, p.y + 0.5, 13, COLOR.white, 800);
      this.arrow(p, 20, COLOR.mate);
      return;
    }
    const top = p.y - 4;
    this.dot(p.x, top, 5 * p.k, COLOR.mate, COLOR.white, 1.5);
    if (!spore) this.bar(p.x, top - 12, 44 * p.k, 6, m.health, COLOR.mate, 3);
    if (p.named) this.text(m.name, p.x, top - (spore ? 14 : 24), Math.round(13 * Math.max(0.9, p.k)), COLOR.mateText);
  }

  private immune(p: Placed, m: Extract<Marker, { kind: "immune" }>): void {
    const g = this.g;
    const mood = m.mood;
    const hunting = !m.friendly && (mood === "hunting" || mood === "striking" || m.onMe);
    const fill = m.friendly ? COLOR.mate : hunting ? COLOR.danger : mood === "searching" ? COLOR.searching : COLOR.calm;
    // The one about to hit swells, so the swing is seen coming.
    const swell = hunting && mood === "striking" ? 1.2 + 0.15 * Math.sin(this.time * 22) : hunting ? 1.1 : 0.92;
    const s = swell * p.k;
    g.save();
    g.translate(p.x, p.y);
    g.scale(s, s);
    g.lineWidth = 5;
    g.strokeStyle = COLOR.ink;
    g.stroke(SHIELD);
    g.fillStyle = fill;
    g.fill(SHIELD);
    g.lineWidth = 1.5;
    g.strokeStyle = hunting || m.friendly ? COLOR.white : COLOR.violet;
    g.stroke(SHIELD);
    g.restore();
    if (m.friendly) this.text("+", p.x, p.y, Math.round(17 * s), COLOR.white, 900);
    else if (hunting) this.text("!", p.x, p.y + s, Math.round(18 * s), COLOR.white, 900);
    else if (mood === "searching") {
      g.fillStyle = COLOR.ink;
      g.font = `900 ${Math.round(17 * s)}px ${FONT}`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("?", p.x, p.y + s);
    } else this.dot(p.x, p.y, 4 * s, COLOR.violet, COLOR.violet, 1);
    if (m.edge) {
      this.arrow(p, 23, COLOR.danger);
      if (p.named) this.text(m.name, clamp(p.x, 50, this.width - 50), p.y + 26, 12, COLOR.white);
      return;
    }
    if (m.health < 1) this.bar(p.x, p.y + 20 * s, 30 * p.k, 4, m.health, fill, 0);
    if (p.named) this.text(m.name, p.x, p.y - 23 * s, 12, hunting ? "#ffb3c0" : COLOR.white);
  }

  private item(p: Placed, m: Extract<Marker, { kind: "item" }>): void {
    const r = 12.5 * p.k;
    // Lifted off the thing itself, so a near item is still seen under its sign.
    const y = p.y - Math.min(44, 1.7 * this.unit(m.dist));
    this.dot(p.x, y, r, "rgba(28,11,38,0.82)", COLOR.item, 2.5);
    this.icon(ITEM_ICON[m.item], p.x, y, r * 1.45, COLOR.item, 2.4, 0);
    if (p.named && m.dist < 36) this.text(itemName(m.item), p.x, y - r - 10, 12, COLOR.item);
  }

  /** What the action button means, with its key in it: the sign and the button have to be seen as one thing. */
  private act(p: Placed, m: Extract<Marker, { kind: "act" }>): void {
    const r = (m.edge ? 15 : 21) * p.k;
    this.dot(p.x, p.y, r, m.edge ? "rgba(28,11,38,0.82)" : null, COLOR.white, 3);
    // Four chevrons pointing in: go inside. Out of view there is only a ring with an arrow, or it would seem to mark whatever it lies on.
    for (let i = 0; i < 4 && !m.edge; i++) {
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      this.wedge(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, a + Math.PI, 6 * p.k, COLOR.white);
    }
    if (m.key !== null) this.cap(m.key, p.x, p.y);
    else this.dot(p.x, p.y, 3, COLOR.white, COLOR.white, 1);
    if (m.edge) this.arrow(p, r + 12, COLOR.white, 11);
    // The arrow may point down, where the word would be.
    const below = !m.edge || m.y < this.height / 2 || Math.abs(m.x - this.width / 2) > (m.y - this.height / 2) * 1.2;
    if (p.named) this.text(m.label, clamp(p.x, 60, this.width - 60), p.y + (below ? r + 14 : -r - 14), 15, COLOR.white, 800);
  }
  /** A key of the keyboard, as the buttons at the bottom show theirs. */
  private cap(key: string, x: number, y: number): void {
    const g = this.g;
    g.beginPath();
    g.roundRect(x - 10, y - 10, 20, 20, 4);
    g.lineWidth = 3;
    g.strokeStyle = COLOR.ink;
    g.stroke();
    g.fillStyle = COLOR.white;
    g.fill();
    g.font = `800 14px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = COLOR.ink;
    g.fillText(key, x, y + 1);
  }

  private you(p: Placed): void {
    this.wedge(p.x, p.y, Math.PI / 2, 7, COLOR.you);
    this.text("You", p.x, p.y - 16, 15, COLOR.you, 800);
  }
  private sick(p: Placed, m: Extract<Marker, { kind: "sick" }>): void {
    const g = this.g;
    const r = 17 * p.k;
    const color = m.mine ? COLOR.you : COLOR.foe;
    this.dot(p.x, p.y, r, "rgba(28,11,38,0.6)", "rgba(255,255,255,0.35)", 4);
    g.strokeStyle = color;
    g.lineWidth = 4;
    g.lineCap = "butt";
    g.beginPath();
    g.arc(p.x, p.y, r, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(m.progress, 0, 1));
    g.stroke();
    g.lineCap = "round";
    // A germ inside, spiked so it reads as a germ and not as a clock.
    this.icon("M12 7a5 5 0 1 0 0 10a5 5 0 0 0 0-10zM12 7V3M12 17v4M7 12H3M17 12h4", p.x, p.y, r * 1.25, color, 2.4, 0);
    if (p.named && !m.mine) this.text("Enemy inside", p.x, p.y + r + 12, 13, COLOR.foeText, 800);
  }

  private exit(p: Placed, m: Extract<Marker, { kind: "exit" }>, next: number | null, fleeing: boolean): void {
    const closing = m.closing && !m.closed;
    const name = ORGAN_TEXT[m.organ].name;
    const label = m.closed ? `${name} burns` : closing && next !== null ? `${name} ${clock(next)}` : name;
    this.plate(p, label, m.closed ? "closed" : closing ? "closing" : "open", fleeing && !m.closed);
  }

  /** The nearest vessel out of an organ that is about to burn. */
  private way(p: Placed, m: Extract<Marker, { kind: "way" }>): void {
    this.plate(p, m.into ? "Safe zone" : "Way out", "closing", true);
  }

  private plate(p: Placed, label: string, state: "open" | "closing" | "closed", pulse: boolean): void {
    const g = this.g;
    const size = Math.round(13 * Math.max(0.92, p.k));
    // How far: in the true size of things, or in seconds where the blood brings one there and nothing has its true size. Out of view an arrow
    // says which way to turn; in view the stem stands on the spot itself.
    const far = state === "closed" ? "" : p.m.kind === "exit" ? ` in ${Math.max(1, Math.round(p.m.dist / RIDE))} s` : p.m.edge ? "" : ` ${Math.max(5, Math.round((p.m.dist * MICROMETRES) / 5) * 5)} µm`;
    const lead = p.m.edge || state === "closed" ? 26 : 10;
    const wide = this.measure(label, `800 ${size}px ${FONT}`);
    const w = lead + wide + this.measure(far, `600 ${size - 1}px ${FONT}`) + 8;
    const h = size + 11;
    const grow = pulse ? 1.06 + 0.06 * Math.sin(this.time * 8) : 1;
    const x = clamp(p.x, (w * grow) / 2 + 6, this.width - (w * grow) / 2 - 6);
    const accent = state === "closed" ? COLOR.danger : state === "closing" ? COLOR.warm : COLOR.white;
    // Whoever swims at it has the crosshair on it. The words make room, the stem stays.
    const aimed = !p.m.edge && Math.abs(x - this.width / 2) < w / 2 + 12 && Math.abs(p.y - this.height / 2) < h / 2 + 14;
    const y = aimed ? this.height / 2 - h / 2 - 16 : p.y;
    g.save();
    g.translate(x, y);
    g.scale(grow, grow);
    g.beginPath();
    g.roundRect(-w / 2, -h / 2, w, h, 4);
    g.lineWidth = 4;
    g.strokeStyle = COLOR.ink;
    g.stroke();
    g.fillStyle = state === "closed" ? "rgba(28,11,38,0.88)" : accent;
    g.fill();
    if (state === "closed") {
      g.lineWidth = 1.5;
      g.strokeStyle = COLOR.danger;
      g.stroke();
    }
    const fg = state === "closed" ? "#ff9aa8" : COLOR.ink;
    if (state === "closed") this.icon(ICON.close, -w / 2 + 14, 0, 16, fg, 3, 0);
    else if (p.m.edge) {
      g.save();
      g.translate(-w / 2 + 14, 0);
      g.rotate(Math.atan2(p.m.y - this.height / 2, p.m.x - this.width / 2));
      this.icon(ICON.out, 0, 0, 16, fg, 3, 0);
      g.restore();
    }
    g.fillStyle = fg;
    g.font = `800 ${size}px ${FONT}`;
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillText(label, -w / 2 + lead, 1);
    g.font = `600 ${size - 1}px ${FONT}`;
    g.fillText(far, -w / 2 + lead + wide, 1);
    g.restore();
    // A stem down to the opening itself.
    if (!p.m.edge) this.wedge(x, y + h / 2 + 7, Math.PI / 2, 6, accent);
  }

  private spore(p: Placed, name: string): void {
    this.dot(p.x, p.y, 13, "rgba(28,11,38,0.85)", COLOR.mate, 3);
    this.icon("M12 4v16M4 12h16", p.x, p.y, 17, COLOR.white, 4, 0);
    if (p.named) this.text(`Wake ${name}`, p.x, p.y - 24, 13, COLOR.mateText, 800);
    if (p.m.edge) this.arrow(p, 22, COLOR.mate);
  }

  private ping(p: Placed, name: string): void {
    const g = this.g;
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.bezierCurveTo(p.x - 14, p.y - 14, p.x - 9, p.y - 27, p.x, p.y - 27);
    g.bezierCurveTo(p.x + 9, p.y - 27, p.x + 14, p.y - 14, p.x, p.y);
    g.lineWidth = 4;
    g.strokeStyle = COLOR.ink;
    g.stroke();
    g.fillStyle = COLOR.mate;
    g.fill();
    this.dot(p.x, p.y - 17, 3.5, COLOR.white, COLOR.white, 1);
    if (p.named) this.text(name, p.x, p.y - 37, 12, COLOR.mateText);
    if (p.m.edge) this.arrow(p, 20, COLOR.mate);
  }

  // ---------- Feedback ----------

  private blows(blows: readonly Blow[]): void {
    const g = this.g;
    const r = Math.min(this.width, this.height) * 0.27;
    for (const b of blows) {
      const fade = 1 - b.age / BLOW_SECONDS;
      // Straight ahead is up on the screen.
      const a = b.from - Math.PI / 2;
      const half = 0.28 + 0.2 * clamp(b.strength, 0, 1);
      g.globalAlpha = clamp(fade * 1.4, 0, 1);
      g.lineCap = "butt";
      g.beginPath();
      g.arc(this.width / 2, this.height / 2, r, a - half, a + half);
      g.strokeStyle = COLOR.ink;
      g.lineWidth = 8 + 8 * b.strength;
      g.stroke();
      g.strokeStyle = COLOR.danger;
      g.lineWidth = 5 + 8 * b.strength;
      g.stroke();
      this.wedge(this.width / 2 + Math.cos(a) * (r + 15), this.height / 2 + Math.sin(a) * (r + 15), a, 9, COLOR.danger);
    }
    g.lineCap = "round";
    g.globalAlpha = 1;
  }

  private numbers(numbers: readonly Numbers[]): void {
    for (const n of numbers) {
      const t = n.age / NUMBER_SECONDS;
      this.g.globalAlpha = clamp((1 - t) * 2.5, 0, 1);
      const pop = t < 0.12 ? 1.35 - (t / 0.12) * 0.35 : 1;
      const size = (n.kind === "crit" ? 27 : n.kind === "heal" ? 20 : 19) * pop;
      const color = n.kind === "crit" ? COLOR.searching : n.kind === "heal" ? COLOR.you : COLOR.white;
      this.text(n.text, n.x + n.drift * t, n.y - 46 * (1 - (1 - t) * (1 - t)), Math.round(size), color, 900);
    }
    this.g.globalAlpha = 1;
  }
}
