import { RUN } from "../../shared/body.ts";
import { angleDelta, clamp, smoothstep, TAU, yawOf } from "../../shared/math.ts";
import { LOW } from "../../shared/rules.ts";
import type { Cause, HudState, Marker } from "../state.ts";
import { ICON } from "./icons.ts";

/** One colour, one meaning, on the canvas as in the style sheet: lime is you and what you can do, magenta an enemy, blue a teammate, icy white the immune system, orange the fever. */
export const COLOR = {
  ink: "#1c0b26",
  white: "#ffffff",
  you: "#c4f22a",
  foe: "#ff2e93",
  foeText: "#ff8cc4",
  mate: "#39b6ff",
  mateText: "#a4dcff",
  body: "#e6f8ff",
  fever: "#ff7a1a",
  item: "#ffc21a",
} as const;
export const FONT = "Rubik, system-ui, sans-serif";

const HURT: Record<Cause, { color: string; icon: string }> = {
  foe: { color: COLOR.foe, icon: ICON.germ },
  body: { color: COLOR.body, icon: ICON.white },
  fever: { color: COLOR.fever, icon: ICON.fire },
};
/** Seconds for which one's own bar tells what has just hurt. */
export const HURT_SECONDS = 3;
/** Seconds the crosshair answers a hit, and a kill. */
const ANSWER = { hit: 0.18, kill: 0.5 } as const;
/** Seconds for which one sees where a blow came from, and units within which two of them came from the same one. */
const BLOW = { stays: 1.2, same: 14 } as const;
/** Who looks where: what is marked on a ring round the crosshair is measured from here. */
export interface Looker {
  x: number;
  z: number;
  yaw: number;
}
/** Which way on the screen something lies, as on a compass: ahead is up. In screen radians, 0 is right. */
export const bearing = (me: Looker, to: { x: number; z: number }): number => -Math.PI / 2 - angleDelta(me.yaw, yawOf(to.x - me.x, to.z - me.z));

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
  /** Somebody holds it, and it cannot run. */
  held: boolean;
  /** What its trait is doing to it. */
  doing: string | null;
  /** What it has just picked up. */
  got: string | null;
  /** What has just hurt it, and for how much longer that is to be seen. */
  hurt: { by: Cause; left: number } | null;
}
/** How far something is, in what the body is measured in: one sees whether one gets nearer. In fives, or it would never stand still. */
const far = (units: number): string => `${Math.max(5, Math.round((units * 1.2) / 5) * 5)} µm`;
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
const overlap = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** What a bar still shows of the health just lost. */
interface Ghost {
  health: number;
  shown: number;
  wait: number;
  seen: number;
}

/** Units from the corner of the screen that the small map takes, with its clock. */
export const CORNER = 26;
/** One hundredth of the screen's height, or less where it is narrow. The style sheet has the same as --h. */
export const unit = (): number => Math.min(innerHeight / 100, innerWidth * (innerWidth > innerHeight ? 0.0062 : 0.019));

/** Where a phone has its buttons, as boxes in the lower right corner: units from the right, and from below. */
export const thumbs = (w: number, h: number): readonly (readonly [wide: number, high: number])[] => (w < h ? [[40, 20], [26, 57]] : [[62, 34], [51, 53]]);
const touch = (): boolean => document.documentElement.classList.contains("touch");
const SHIELD = "M12 2l9 3.2v6.300c0 5.300-3.700 9-9 10.500-5.300-1.500-9-5.200-9-10.500V5.200z";
const paths = new Map<string, Path2D>();
function pathOf(d: string): Path2D {
  let p = paths.get(d);
  if (!p) paths.set(d, (p = new Path2D(d)));
  return p;
}

/**
 * What is written on the picture itself. Everybody carries the same tag, a level in a circle and a bar of health: the player always, others only while
 * the player has to do with them. That way one shape has to be learned, once.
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
  /** Where no arrow may lie: first of all on the player's own germ with its bar. */
  private readonly full: Box[] = [];
  /** Where names of places stand already. */
  private readonly named: Box[] = [];
  /** Where enemies have their names and bars. */
  private readonly tags: Box[] = [];
  /** Which ways the arrows of this frame point that say where somebody is. */
  private readonly arrows: number[] = [];
  /** Counts down from a new level. */
  private grown = 0;
  private level = 0;
  /** The crosshair's answer to what the player did. */
  private answer: { kind: keyof typeof ANSWER; left: number } | null = null;
  /** Blows the player has taken, and from where. */
  private blows: { by: Cause; from: { x: number; z: number }; left: number }[] = [];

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
    this.answer = null;
    this.blows = [];
  }
  /** The player has hit somebody. A kill is not covered up by the next hit. */
  hit(kind: keyof typeof ANSWER): void {
    if (kind === "hit" && this.answer?.kind === "kill") return;
    this.answer = { kind, left: ANSWER[kind] };
  }
  /** Somebody has hit the player from there. Whoever goes on hitting has one mark and not many. */
  blow(by: Cause, from: { x: number; z: number }): void {
    this.blows = this.blows.filter((b) => b.by !== by || Math.hypot(b.from.x - from.x, b.from.z - from.z) > BLOW.same).slice(-2);
    this.blows.push({ by, from, left: BLOW.stays });
  }

  /** `said`: where on the screen something is being said just now. */
  draw(markers: readonly Marker[], own: Own | null, aim: HudState["aim"], me: Looker | null, said: Box | null, dt: number): void {
    this.time += dt;
    this.frame++;
    this.clear();
    this.fit();
    const g = this.g;
    g.lineJoin = "round";
    g.lineCap = "round";
    const u = unit();
    if (own && own.busy > 0) this.ring(own, u);
    // Its bar hangs under the germ: see below.
    this.full.length = this.named.length = this.tags.length = this.arrows.length = 0;
    if (own) {
      const bar = this.barY(own, u);
      const half = (own.health < LOW ? 14 : 9) * u + 12;
      this.full.push({ left: own.x - half, right: own.x + half, top: Math.min(own.y - own.r, bar - 3 * u), bottom: Math.max(own.y, bar) + 3 * u });
    }
    const corner = { left: 0, right: (CORNER + 2) * u, top: 0, bottom: (CORNER + 4) * u };
    this.named.push(corner);
    if (own) this.full.push(corner);
    if (own) this.named.push(this.full[0]);
    // The buttons of a phone lie over the signs.
    if (touch()) for (const [wide, high] of thumbs(this.width, this.height)) this.named.push({ left: this.width - wide * u, right: this.width, top: this.height - high * u, bottom: this.height });
    else this.named.push({ left: this.width / 2 - 24 * u, right: this.width / 2 + 24 * u, top: this.height - 16 * u, bottom: this.height });
    if (own && touch()) for (const [wide, high] of thumbs(this.width, this.height)) this.full.push({ left: this.width - wide * u, right: this.width, top: this.height - high * u, bottom: this.height });
    if (said) for (const list of [this.named, this.full]) list.push(said);
    // Names of places are what one aims at up there.
    if (aim && !markers.some((m) => m.kind === "place")) this.named.push({ left: this.width / 2 - 3.4 * u, right: this.width / 2 + 3.4 * u, top: this.height / 2 - 3.4 * u, bottom: this.height / 2 + 3.4 * u });
    for (const m of markers) if (m.kind === "you") for (const list of [this.named, this.full]) list.push({ left: m.x - 5 * u, right: m.x + 5 * u, top: m.y - 46, bottom: m.y + 12 });
    this.lift += ((own && own.busy > 0 ? 1 : 0) - this.lift) * (1 - Math.exp(-dt * 10));
    for (const m of markers) {
      if (m.kind === "foe") this.foe(m, dt, u);
      else if (m.kind === "mate") this.mate(m, dt, u);
      else if (m.kind === "white") this.white(m, u);
      else if (m.kind === "scent") this.scent(m, u);
      else if (m.kind === "cell") this.cell(m, u);
      else if (m.kind === "item") this.item(m, u);
      else if (m.kind === "safe") this.safe(m, u);
      else if (m.kind === "place") this.place(m, u);
      else if (m.kind === "pin") this.pin(m, u);
      else if (m.kind === "spore") this.spore(m, u);
      else if (m.kind === "ping") this.ping(m, u);
      else this.you(m, u);
    }
    // Before the own bar, which has to be read just then.
    if (me) this.struck(me, dt, u);
    if (own) {
      const level = Math.floor(own.strain);
      if (level > this.level) this.grown = 0.6;
      this.level = level;
      this.grown = Math.max(0, this.grown - dt);
      // Under the germ: whoever it fights is nearly always above it on the screen, with a tag of their own.
      // Two of three did not see how little was left.
      this.tag(own.x, this.barY(own, u), own.health < LOW ? 1.6 : 1, -1, own.health, own.armour, own.strain, COLOR.you, COLOR.you, null, dt, u, own.hurt);
    }
    // The threads round it were seen, but not what they do. And one weapon turned into another without a word.
    const word = own?.held ? "Held" : (own?.doing ?? own?.got);
    if (own && word) this.text(word, own.x, Math.min(own.y - own.r, this.barY(own, u) - 1.6 * u) - 1.8 * u, Math.max(17, 3 * u), own.held ? COLOR.foeText : own.doing ? COLOR.you : COLOR.item, 900);
    if (aim) this.crosshair(aim, dt, u);
    for (const [id, h] of this.ghosts) if (h.seen !== this.frame) this.ghosts.delete(id);
  }

  // ---------- Pieces ----------

  private text(s: string, x: number, y: number, size: number, color: string, weight = 700, align: CanvasTextAlign = "center"): void {
    const g = this.g;
    g.font = `${weight} ${Math.round(size)}px ${FONT}`;
    g.textAlign = align;
    g.textBaseline = "middle";
    g.strokeStyle = COLOR.ink;
    g.lineWidth = Math.max(3.5, size * 0.24);
    g.strokeText(s, x, y);
    g.fillStyle = color;
    g.fillText(s, x, y);
  }
  /** A line drawn twice: wide and dark first, so that it can be read on anything. */
  private line(path: () => void, width: number, color: string): void {
    const g = this.g;
    for (const [c, w] of [[COLOR.ink, width + 3], [color, width]] as const) {
      g.strokeStyle = c;
      g.lineWidth = w;
      g.beginPath();
      path();
      g.stroke();
    }
  }
  private icon(d: string, x: number, y: number, size: number, color: string): void {
    const g = this.g;
    g.save();
    g.translate(x - size / 2, y - size / 2);
    g.scale(size / 24, size / 24);
    for (const [c, w] of [[COLOR.ink, 8], [color, 3.4]] as const) {
      g.strokeStyle = c;
      g.lineWidth = w;
      g.stroke(pathOf(d));
    }
    g.restore();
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
  /**
   * An arrow on the ring round the crosshair, and beyond it the name. The ring runs through the player's own germ and its bar, and two may come from the
   * same side. So whatever would lie on something else goes to the side of the germ, with its name beside it, and up until there is room.
   */
  private pointer(m: { x: number; y: number }, name: string, size: number, u: number, color: string, nameColor: string, key = false): void {
    const text = Math.max(15, 2.5 * u);
    this.g.font = `900 ${Math.round(text)}px ${FONT}`;
    const wide = name === "" ? 0 : this.g.measureText(name).width;
    const a = Math.atan2(m.y - this.height / 2, m.x - this.width / 2);
    if (color !== COLOR.you) this.arrows.push(a);
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    // On a phone held upright a name beside the arrow pushed the arrow onto the crosshair. There it stands over or under it.
    const upright = this.width < this.height;
    let align: CanvasTextAlign = upright ? "center" : cos > 0.35 ? "left" : cos < -0.35 ? "right" : "center";
    let { x, y } = m;
    const out = size * (key ? 2.4 : 1.5);
    let at = upright ? { x, y: y + (sin < -0.2 ? -1 : 1) * (out + text * 0.5) } : { x: x + cos * out, y: name === "" ? y : y + sin * (out + text * 0.5) };
    const box = (): Box => {
      const left = align === "left" ? at.x : align === "right" ? at.x - wide : at.x - wide / 2;
      return { left: Math.min(x - size, left), right: Math.max(x + size, left + wide), top: Math.min(y - size, at.y - text * 0.6), bottom: Math.max(y + size, at.y + text * 0.6) };
    };
    const lies = () => this.full.some((b) => overlap(b, box()));
    if (upright && lies()) {
      // Beside the germ is where the crosshair is. Between that and the words there is room on either side.
      x = this.width * (cos < 0 ? 0.24 : 0.76);
      y = this.height / 2 - 9 * u;
      at = { x, y: y + out + text * 0.5 };
      for (let i = 0; i < 8 && lies(); i++, y -= text * 0.7) at.y -= text * 0.7;
    } else if (this.full.length > 0 && lies()) {
      const own = this.full[0];
      const right = x >= (own.left + own.right) / 2 || own.left - size * 2.8 - wide < 8;
      x = right ? own.right + size * 1.4 : own.left - size * 1.4;
      align = right ? "left" : "right";
      at = { x: x + (right ? 1 : -1) * size * 1.4, y };
      for (let i = 0; i < 6 && lies(); i++) at.y = y -= text * 0.7;
    }
    // All of it on the screen, the name as well.
    const { left, right } = box();
    const back = left < 8 ? 8 - left : Math.min(0, this.width - 8 - right);
    x += back;
    at.x += back;
    for (let i = 0; i < 8 && back !== 0 && lies(); i++) at.y = y -= text * 0.7;
    this.full.push(box());
    if (key) {
      this.key(x, y, u);
      this.wedge(x + cos * size * 1.5, y + sin * size * 1.5, a, size * 0.55, color);
    } else this.wedge(x, y, a, size, color);
    if (name !== "") this.text(name, at.x, at.y, text, nameColor, 900, align);
  }

  private ghost(id: number, health: number, dt: number): Ghost {
    let h = this.ghosts.get(id);
    if (!h) this.ghosts.set(id, (h = { health, shown: health, wait: 0, seen: 0 }));
    if (health < h.health - 0.004) h.wait = 0.45;
    h.health = health;
    h.wait -= dt;
    if (h.wait <= 0) h.shown += (health - h.shown) * (1 - Math.exp(-dt * 9));
    // Under a hail of hits the piece would grow until a germ with nothing left had a full bar, in the wrong colour.
    h.shown = clamp(h.shown, health, health + 0.25);
    h.seen = this.frame;
    return h;
  }
  /** Height of the player's own bar on the screen: under the germ, and over it when the germ is so far down that the bar would lie across it. */
  private barY(own: Own, u: number): number {
    // On a phone held upright the buttons lie where the germ is.
    const [wide, high] = thumbs(this.width, this.height)[0];
    const lowest = this.height - (!touch() ? 17.5 : own.x + 9 * u > this.width - wide * u ? high + 2 : 3) * u;
    const away = own.r + (2.4 + 3.2 * this.lift) * u;
    // Nor on the ring round it.
    return clamp(own.y + own.r * 0.5 > lowest || (own.busy > 0 && own.y + away > lowest) ? own.y - away : own.y + away, 5 * u, lowest);
  }
  /**
   * Level (none below 0) and health of one germ. The piece just lost stays for a moment before it falls off, on the player's own in the colour of what
   * took it: that is where one looks when it hurts.
   */
  private tag(x: number, y: number, size: number, id: number, health: number, armour: number, strain: number, color: string, nameColor: string, name: string | null, dt: number, u: number, hurt: Own["hurt"] = null): void {
    const g = this.g;
    const w = clamp(15 * u, 92, 150) * size;
    const h = clamp(1.6 * u, 10, 14) * size;
    const r = h * 1.3;
    const left = x - w / 2 + r * 0.5;
    const top = y - h / 2;
    const { shown } = this.ghost(id, health, dt);
    // The circle with the level lies on the first piece of the bar. Counted from the very left, an eighth of the health looked like none.
    const hidden = strain < 0 ? 0 : r * 0.65 + 4;
    const wide = (share: number) => hidden + (w - hidden) * share;
    const low = health < LOW;
    const beat = low ? 0.5 + 0.5 * Math.sin(this.time * 11) : 0;
    g.beginPath();
    g.roundRect(left - 3, top - 3, w + 6, h + 6, h);
    g.fillStyle = COLOR.ink;
    g.fill();
    if (armour > 0) {
      // A bar of its own: as a white stripe in the other one it was taken for a shine, for damage and for health.
      const thin = h * 0.5;
      const over = top - 3 - thin - 1;
      g.beginPath();
      g.roundRect(left - 3, over - 3, w + 6, thin + 6, thin);
      g.fill();
      g.beginPath();
      g.roundRect(left, over, wide(clamp(armour, 0, 1)), thin, thin / 2);
      g.fillStyle = COLOR.white;
      g.fill();
      // Nobody guessed what the thin bar was.
      const size = h * 1.7;
      g.save();
      g.translate(left + w - size * 0.45, over + thin / 2 - size / 2);
      g.scale(size / 24, size / 24);
      g.strokeStyle = COLOR.ink;
      g.lineWidth = 8;
      g.stroke(pathOf(SHIELD));
      g.fill(pathOf(SHIELD));
      g.restore();
    }
    g.save();
    g.beginPath();
    g.roundRect(left, top, w, h, h / 2);
    g.clip();
    g.fillStyle = "rgba(255,255,255,0.2)";
    g.fillRect(left, top, w, h);
    g.fillStyle = hurt ? HURT[hurt.by].color : COLOR.white;
    g.fillRect(left, top, wide(clamp(shown, 0, 1)), h);
    // It blinks, but it stays the same colour: white was read as something else than health, and see-through over pink it turned orange.
    g.fillStyle = COLOR.ink;
    g.fillRect(left, top, wide(clamp(health, health > 0 ? 0.05 : 0, 1)), h);
    g.fillStyle = color;
    g.globalAlpha = low ? 0.55 + 0.45 * beat : 1;
    // Whoever is alive has something left in it.
    g.fillRect(left, top, wide(clamp(health, health > 0 ? 0.05 : 0, 1)), h);
    g.globalAlpha = 1;
    g.restore();
    if (hurt) {
      const { color: c, icon } = HURT[hurt.by];
      const pop = 1 + 0.5 * clamp(hurt.left / HURT_SECONDS - 0.8, 0, 0.2) * 5;
      g.globalAlpha = clamp(hurt.left * 4, 0, 1);
      this.icon(icon, left + w + h * 1.6, y, h * 2.3 * pop, c);
      g.globalAlpha = 1;
    }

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

  /**
   * Always in the middle, and always the truth: magenta when somebody will be hit. What it says is said by its shape as well, because colours alone are
   * not for everybody: the four strokes close in on whoever is in reach. Every hit is answered by a cross, a kill by a large one.
   */
  private crosshair(aim: NonNullable<HudState["aim"]>, dt: number, u: number): void {
    const x = this.width / 2;
    const y = this.height / 2;
    const on = aim === "near";
    const color = on ? COLOR.foe : COLOR.white;
    const from = (on ? 0.8 : 1.35) * u + 2;
    const to = from + Math.max(7, 1.55 * u);
    const wide = Math.max(3, 0.5 * u);
    this.line(() => {
      for (let i = 0; i < 4; i++) {
        const [dx, dy] = [Math.cos((i * Math.PI) / 2), Math.sin((i * Math.PI) / 2)];
        this.g.moveTo(x + dx * from, y + dy * from);
        this.g.lineTo(x + dx * to, y + dy * to);
      }
      this.g.moveTo(x, y);
      this.g.lineTo(x, y + 0.01);
    }, wide, color);
    const a = this.answer;
    if (!a) return;
    a.left -= dt;
    if (a.left <= 0) {
      this.answer = null;
      return;
    }
    const k = 1 - a.left / ANSWER[a.kind];
    const kill = a.kind === "kill";
    const [r0, r1] = kill ? [1.8 * u + 1.6 * u * k, 5 * u + 1.2 * u * k] : [1.5 * u, 3.4 * u];
    this.g.globalAlpha = kill ? clamp((1 - k) * 2.5, 0, 1) : 1;
    this.line(() => {
      for (let i = 0; i < 4; i++) {
        const [dx, dy] = [Math.cos((i + 0.5) * (Math.PI / 2)), Math.sin((i + 0.5) * (Math.PI / 2))];
        this.g.moveTo(x + dx * r0, y + dy * r0);
        this.g.lineTo(x + dx * r1, y + dy * r1);
      }
    }, wide * (kill ? 2 : 1.35), kill ? COLOR.foe : COLOR.white);
    this.g.globalAlpha = 1;
  }
  /**
   * On the side a blow came from there is a piece of a ring round the crosshair, as in every shooter. A germ's is one curved claw, the immune system's a
   * row of teeth: who it was must be told without the colour as well.
   */
  private struck(me: Looker, dt: number, u: number): void {
    const g = this.g;
    for (const b of this.blows) {
      // Whoever it was often stands right there, with their name over them: then further out.
      const a0 = bearing(me, b.from);
      const lies = (r: number) => [-0.32, -0.16, 0, 0.16, 0.32].some((a) => [r, r + 3.4 * u].some((d) => {
        const [x, y] = [this.width / 2 + Math.cos(a0 + a) * d, this.height / 2 + Math.sin(a0 + a) * d];
        return this.full.some((o) => x > o.left && x < o.right && y > o.top && y < o.bottom);
      }));
      // Outside of the own germ and its bar, which are below the crosshair: on a narrower ring a blow from behind was drawn right across them.
      const near = Math.min(27 * u, this.width * 0.38);
      const r = [1, 1.18, 1.36].map((k) => near * k).find((d) => !lies(d)) ?? near;
      b.left -= dt;
      // An arrow with a name on it says the same, and more.
      if (this.arrows.some((a) => Math.abs(angleDelta(a, a0)) < 0.45)) continue;
      const age = BLOW.stays - b.left;
      const thick = Math.max(5, 1.3 * u) * (1 + (1 - smoothstep(0, 0.16, age)));
      const tip = r + thick * 0.5 + 3 * u;
      g.save();
      g.translate(this.width / 2, this.height / 2);
      g.rotate(a0);
      g.globalAlpha = clamp(b.left / 0.45, 0, 1);
      // A thin piece of the ring with an arrow on it, the same for whoever it was: that is said by the colour. A thick crescent had the shape of the sickles
      // that fly about, and claws and teeth beside it were three signs for one thing.
      for (const [color, more] of [[COLOR.ink, 6], [HURT[b.by].color, 0]] as const) {
        g.strokeStyle = g.fillStyle = color;
        g.lineWidth = thick + more;
        g.beginPath();
        g.arc(0, 0, r, -0.32, 0.32);
        g.stroke();
        g.lineWidth = more;
        g.beginPath();
        g.moveTo(tip, 0);
        g.lineTo(r + thick * 0.3, -2.1 * u);
        g.lineTo(r + thick * 0.3, 2.1 * u);
        g.closePath();
        if (more > 0) g.stroke();
        g.fill();
      }
      g.restore();
    }
    this.blows = this.blows.filter((b) => b.left > 0);
  }
  /** Four corners round whoever is marked. They are thin while the crosshair is only on them, and thick while the germ is at them. */
  private corners(x: number, y: number, r: number, wide: number, color: string): void {
    const c = r * 0.45;
    this.line(() => {
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        this.g.moveTo(x + sx * r, y + sy * (r - c));
        this.g.lineTo(x + sx * r, y + sy * r);
        this.g.lineTo(x + sx * (r - c), y + sy * r);
      }
    }, wide, color);
  }
  private foe(m: Extract<Marker, { kind: "foe" }>, dt: number, u: number): void {
    if (m.edge) {
      this.pointer(m, m.name, Math.max(15, 2.9 * u) * (1 + 0.12 * Math.sin(this.time * 14)), u, COLOR.foe, COLOR.foeText);
      return;
    }
    const r = clamp(m.r * 1.35, 2.2 * u, 12 * u);
    if (m.mark !== "none") {
      const locked = m.mark === "locked";
      this.g.globalAlpha = locked || m.reached ? 1 : 0.6;
      this.corners(m.x, m.y, r * (locked ? 1 : 1.12 + 0.05 * Math.sin(this.time * 6)), Math.max(2.4, (locked ? 0.55 : 0.32) * u), COLOR.foe);
      this.g.globalAlpha = 1;
    }
    // At the upper border it would be cut off.
    let y = Math.max(m.y - r - 1.8 * u, 5.4 * u);
    const box = (): Box => ({ left: m.x - 9 * u, right: m.x + 9 * u, top: y - 5 * u, bottom: y + 1.4 * u });
    // Over the tag of another one who stands beside it.
    for (let i = 0; i < 4 && this.tags.some((b) => overlap(b, box())); i++) y -= 3 * u;
    this.tags.push(box());
    this.full.push(box());
    this.tag(m.x, y, 0.92, m.id, m.health, 0, m.level, COLOR.foe, COLOR.foeText, m.name, dt, u);
  }

  private white(m: Extract<Marker, { kind: "white" }>, u: number): void {
    if (m.edge) {
      const coming = m.mood === "hunting" || m.mood === "striking";
      this.pointer(m, m.name ?? "White cell", Math.max(15, 2.9 * u) * (coming ? 1 + 0.12 * Math.sin(this.time * 14) : 0.8), u, COLOR.body, COLOR.body);
      return;
    }
    if (m.name === null) return;
    const [size, small] = [Math.max(17, 2.9 * u), Math.max(14, 2.2 * u)];
    const line = m.line === null ? 0 : Math.max(19, 3.2 * u);
    const y = this.free(m.x, m.y - line, Math.max(m.name.length * size, (m.line?.length ?? 0) * small) * 0.3, size, line);
    this.text(m.name, m.x, y, size, COLOR.body, 900);
    if (m.line !== null) this.text(m.line, m.x, y + line, small, COLOR.body, 800);
  }
  /** Which way to the nearest enemy. */
  private scent(m: Extract<Marker, { kind: "scent" }>, u: number): void {
    this.pointer(m, `Enemy ${far(m.dist)}`, Math.max(13, 2.5 * u) * (1 + 0.14 * Math.sin(this.time * 4)), u, COLOR.foe, COLOR.foe);
  }
  /** On the cell that the action button means: the same key as on the button. */
  private cell(m: Extract<Marker, { kind: "cell" }>, u: number): void {
    if (m.edge) {
      this.pointer(m, m.hide ? `Hide ${far(m.dist)}` : "", Math.max(12, 2.2 * u), u, COLOR.you, COLOR.you, true);
      return;
    }
    // Not on the name of whoever is in that cell, nor on the germ itself that stands before it: over them.
    const r = 3.4 * u;
    const size = Math.max(15, 2.5 * u);
    const half = m.hide ? size * 3 : r;
    let { y } = m;
    const box = (): Box => ({ left: m.x - half, right: m.x + half, top: y - r - (m.hide ? size * 1.1 : 0), bottom: y + r });
    for (let i = 0; i < 5; i++) {
      const under = this.full.find((b) => overlap(b, box()));
      if (!under) break;
      y = under.top - r - 1;
    }
    this.full.push(box());
    this.key(m.x, y, u);
    if (m.hide) this.text(`Hide ${far(m.dist)}`, m.x, y - r - size * 0.5, size, COLOR.you, 900);
  }
  /** What lies there, for whoever comes by. */
  private item(m: Extract<Marker, { kind: "item" }>, u: number): void {
    const size = Math.max(14, 2.1 * u);
    this.text(m.name, m.x, this.free(m.x, m.y - size, m.name.length * size * 0.3, size, 4 * u), size, COLOR.item, 800);
  }
  /** The action button in small: its key, or for thumbs its drawing. */
  private key(x: number, y: number, u: number): void {
    const g = this.g;
    const r = touch() ? Math.max(11, 2.3 * u) : Math.max(9, 1.55 * u);
    g.beginPath();
    g.arc(x, y, r + 2.5, 0, TAU);
    g.fillStyle = COLOR.ink;
    g.fill();
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fillStyle = COLOR.you;
    g.fill();
    if (touch()) {
      const size = r * 1.5;
      g.save();
      g.translate(x - size / 2, y - size / 2);
      g.scale(size / 24, size / 24);
      g.strokeStyle = COLOR.ink;
      g.lineWidth = 3.4;
      g.stroke(pathOf(ICON.enter));
      g.restore();
      return;
    }
    g.font = `900 ${Math.round(r * 1.25)}px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = COLOR.ink;
    g.fillText("F", x, y + r * 0.08);
  }
  /** The way into the circle. */
  private safe(m: Extract<Marker, { kind: "safe" }>, u: number): void {
    // In seconds, like the clock of the fever: nobody has a feeling for how far a germ gets in one.
    const text = `Circle ${Math.ceil(m.dist / RUN)} s on foot`;
    if (m.edge) this.pointer(m, text, Math.max(15, 2.9 * u) * (1 + 0.1 * Math.sin(this.time * 5)), u, COLOR.you, COLOR.you);
    else {
      const size = Math.max(17, 3 * u);
      const r = Math.max(14, 2.6 * u) * (1 + 0.08 * Math.sin(this.time * 5));
      const down = Math.max(30, 5.4 * u);
      const y = this.free(m.x, m.y - down, text.length * size * 0.3, size, down);
      // A ring and no arrow: one that pointed down at a spot ahead was read as "behind you".
      const g = this.g;
      for (const [color, width] of [[COLOR.ink, 11], [COLOR.you, 6]] as const) {
        g.beginPath();
        g.arc(m.x, y + down, r, 0, TAU);
        g.strokeStyle = color;
        g.lineWidth = width;
        g.stroke();
      }
      this.text(text, m.x, y, size, COLOR.you, 900);
    }
  }
  /** The name of a place, seen from the air. The one below is larger. */
  private place(m: Extract<Marker, { kind: "place" }>, u: number): void {
    const deep = clamp((m.dist - 250) / 700, 0, 1);
    const size = Math.max(14, (m.near ? 4 : 3) * u * (1 - 0.4 * deep)) * (m.aimed ? 1.25 : 1);
    const half = m.name.length * size * 0.33 + 4;
    const x = clamp(m.x, half + 4, this.width - half - 4);
    // On its place, or a line higher: the one a germ flies to is right under the crosshair. That goes through the one aimed at.
    const box = (m.aimed ? [1.6, 2.7, 0] : [0, 1.3, 2.4]).map((up) => ({ left: x - half, right: x + half, top: m.y - size * (up + 0.6), bottom: m.y - size * (up - 0.6) })).find((b) => !this.named.some((o) => overlap(o, b)));
    if (!box) return;
    this.named.push(box);
    this.g.globalAlpha = m.aimed ? 1 : 1 - 0.3 * deep;
    this.text(m.name, x, box.top + size * 0.6, size, m.aimed ? COLOR.you : COLOR.white, 900);
    this.g.globalAlpha = 1;
  }
  private pin(m: Extract<Marker, { kind: "pin" }>, u: number): void {
    const size = Math.max(14, 1.9 * u);
    const large = Math.max(20, 3.4 * u);
    const half = Math.max(size * 2, (m.name?.length ?? 0) * large * 0.33);
    const over = m.name === null ? 0 : size * 0.5 + large * 0.55;
    const y = this.free(m.x, m.y - 34, half, size, 34);
    this.named.push({ left: m.x - half, right: m.x + half, top: y - over - large * 0.5, bottom: y + 34 });
    this.wedge(m.x, y + 22, Math.PI / 2, 12, COLOR.you);
    if (m.name !== null) this.text(m.name, clamp(m.x, half + 4, this.width - half - 4), y - over, large, COLOR.you, 900);
    this.text(far(m.dist), m.x, y, size, COLOR.you, 800);
    if (m.edge) this.arrow(m.x, y + 34, 18, 8, COLOR.you);
  }
  /** The height for a word at (x, y): there, or as much further up as it takes for no other sign to be in the way. `down`: how far below it still belongs to it. */
  private free(x: number, y: number, half: number, size: number, down: number): number {
    const box = (): Box => ({ left: x - half, right: x + half, top: y - size * 0.6, bottom: y + down });
    for (let i = 0; i < 9 && this.full.some((b) => overlap(b, box())); i++) y -= size * 0.7;
    this.full.push(box());
    return y;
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
    const r = Math.max(13, 2 * u);
    this.line(() => {
      const g = this.g;
      g.arc(m.x, m.y, r, 0, TAU);
      g.moveTo(m.x - r * 0.45, m.y);
      g.lineTo(m.x + r * 0.45, m.y);
      g.moveTo(m.x, m.y - r * 0.45);
      g.lineTo(m.x, m.y + r * 0.45);
    }, 4, COLOR.mate);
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
    this.text(m.name, m.x, m.y - 24, Math.max(20, 3.4 * u), COLOR.you, 900);
  }
}
