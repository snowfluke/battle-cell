import { DASH_COOLDOWN } from "../../shared/body.ts";
import { WEAPONS } from "../../shared/items.ts";
import { clamp } from "../../shared/math.ts";
import { GERM, LOW } from "../../shared/rules.ts";
import type { PlaceData } from "../../shared/land.ts";
import type { Controls } from "../input.ts";
import type { Cause, HudState } from "../state.ts";
import { byId, el, setText, show } from "./dom.ts";
import { TRAIT_ICON, ICON, icon, ITEM_ICON, setIcon } from "./icons.ts";
import { MapView } from "./map.ts";
import { bearing, HURT_SECONDS, MarkerLayer, type Box, type Looker, type Own } from "./markers.ts";

/**
 * What happens is said by one voice, in the upper middle, one line at a time. The higher kind wins, the lower one is dropped and not kept for later:
 * whatever is said late is only noise. What lasts for a while is not said but stands above it, with the time that is left: the banner.
 */
export type Call = "out" | "danger" | "kill" | "level" | "lesson" | "news" | "place";
const CALLS: Record<Call, { rank: number; seconds: number }> = {
  out: { rank: 9, seconds: Infinity }, danger: { rank: 8, seconds: 1.8 }, kill: { rank: 7, seconds: 1.6 }, level: { rank: 4, seconds: 1.2 }, lesson: { rank: 3, seconds: 2.8 },
  news: { rank: 2, seconds: 2.4 }, place: { rank: 1, seconds: 1.3 },
};
/** Seconds after which a large word gets out of the way of what it is about. */
const LARGE: Partial<Record<Call, number>> = { out: 4, danger: 1 };
/** With a second line there is more to read. */
const WITH_LINE = 1.2;
const BANNER_ICON: Record<NonNullable<HudState["banner"]>["kind"], string> = { closing: ICON.fire, burning: ICON.fire, hunted: ICON.white };

interface Cell {
  root: HTMLButtonElement;
  svg: SVGSVGElement;
  name: HTMLElement;
  count: HTMLElement;
}
/** A round thing to press, with its drawing, and its name for whoever does not know it yet. */
function cell(id: string, key: string, d: string): Cell {
  const root = byId<HTMLButtonElement>(id);
  const svg = icon(d);
  const name = el("span", { class: "name" });
  const count = el("b", { class: "count" });
  root.append(svg, count, name, el("kbd", {}, key));
  return { root, svg, name, count };
}

/** Everything flat drawn over the match, and that is little. Values are pushed in each frame; the page changes only when they do. */
export class Hud {
  /** Watching: play again, or leave. */
  onAgain: () => void = () => {};
  onLeave: () => void = () => {};
  /** A spot was marked on the large map. Not a number: its mark was taken away. */
  onPin: (x: number, z: number) => void = () => {};

  private readonly root = byId("hud");
  private readonly marks = new MarkerLayer(byId<HTMLCanvasElement>("marks"));
  private readonly map: MapView;
  private readonly flash = byId("flash");
  private readonly edge = byId("edge");
  private readonly left = byId("left");
  private readonly leftCount: HTMLElement;
  private readonly killBox = el("span", { class: "kills", "aria-label": "Your kills" });
  private readonly killCount = el("b", {});
  private readonly voice = byId("voice");
  private readonly said = this.voice.children[0] as HTMLElement;
  private readonly line = this.voice.children[1] as HTMLElement;
  private readonly banner = byId("banner");
  private readonly bannerIcon = icon(ICON.fire);
  private readonly bannerText = this.banner.children[1] as HTMLElement;
  private readonly bannerLeft = this.banner.children[2] as HTMLElement;
  private readonly bannerLine = this.banner.children[3] as HTMLElement;
  private readonly outBox = byId("out");
  /** Seconds since it is over for the player. */
  private outFor = 0;
  /** The player is still in the needle, or on the way down. */
  private landing = false;
  private readonly faint = byId("faint");
  private readonly act: Cell;
  private readonly attack: Cell;
  private readonly trait: Cell;
  private readonly dash: Cell;
  private readonly jump: Cell;

  private call: { kind: Call; left: number; age: number } | null = null;
  private spoken: Box | null = null;
  /** The map was opened in the middle of a fight. */
  private boldly = false;
  private measure = 0;
  private hurting: Own["hurt"] = null;
  private looker: Looker | null = null;
  private shock = 0;
  private alive = 0;

  constructor(private readonly controls: Controls, land: { image: ImageBitmap; places: PlaceData[] }) {
    const body = byId<HTMLButtonElement>("body");
    this.map = new MapView(body, byId("bodymap"), land);
    this.map.onPin = (x, z) => {
      this.onPin(x, z);
      // Up there that was all it was open for: the needle flies on meanwhile.
      if (this.landing && Number.isFinite(x)) this.toggleMap();
    };
    this.leftCount = el("b", {});
    this.left.append(icon(ICON.germ), this.leftCount, this.killBox);
    this.killBox.append(icon(ICON.close), this.killCount);
    (this.banner.children[0] as HTMLElement).append(this.bannerIcon);

    this.act = cell("btn-act", "F", ICON.enter);
    this.attack = cell("btn-attack", "Click", ICON.attack);
    this.trait = cell("btn-trait", "E", TRAIT_ICON.virus);
    this.dash = cell("btn-dash", "Shift", ICON.dash);
    this.jump = cell("btn-jump", "Space", ICON.jump);
    setText(this.attack.name, "Attack");
    setText(this.dash.name, "Dash");
    setText(this.jump.name, "Jump");
    controls.bind(this.attack.root, "attack");
    controls.bind(this.trait.root, "trait");
    controls.bind(this.dash.root, "dash");
    controls.bind(this.jump.root, "jump");
    controls.tap(this.act.root, () => controls.act());
    controls.onMap = () => this.toggleMap();

    body.addEventListener("click", () => this.toggleMap());
    // The canvas keeps its own clicks: they set the mark. What is left is the button that closes the map.
    byId("bodymap").addEventListener("click", () => this.toggleMap());
    byId("btn-menu").append(icon(ICON.gear));
    byId("btn-menu").addEventListener("click", (e) => {
      e.stopPropagation();
      // Not the usual way to close it: that would catch the mouse again, which the settings need.
      this.showMap(false);
      controls.onMenu();
    });
    byId("again").addEventListener("click", () => this.onAgain());
    byId("leave").addEventListener("click", () => this.onLeave());
    // A focused button would take the next Space, which is "jump".
    this.root.addEventListener("click", (e) => (e.target as HTMLElement).closest("button")?.blur());
  }

  get mapOpen(): boolean {
    return this.map.open;
  }
  private showMap(on: boolean): void {
    this.map.setOpen(on);
    this.root.classList.toggle("map-open", on);
    // A spot is marked with the mouse, so the map needs it free.
    this.controls.reading = on;
  }
  toggleMap(): void {
    if (this.root.hidden) return;
    this.showMap(!this.map.open);
    this.boldly = this.hurting !== null;
    if (this.map.open) {
      if (document.pointerLockElement) document.exitPointerLock();
    } else if (!this.controls.watching) this.controls.lock();
  }

  visible(on: boolean): void {
    if (this.root.hidden !== on) return;
    show(this.root, on);
    // Nothing from one match may show up in the next.
    this.controls.watching = this.controls.reading = false;
    this.map.setOpen(false);
    this.root.className = "";
    this.marks.reset();
    this.call = this.hurting = null;
    this.shock = this.alive = 0;
    this.flash.style.opacity = "0";
    this.edge.dataset.edge = "none";
    this.voice.hidden = this.banner.hidden = this.outBox.hidden = true;
    this.act.root.classList.add("off");
  }

  /** The match is over. The picture goes on for a moment, with nothing over it but how it ended. */
  finish(title: string, line: string): void {
    this.visible(false);
    this.visible(true);
    this.root.className = "finish";
    this.say("out", title, line);
  }

  // ---------- The voice ----------

  /** Nobody is being told anything. Lessons wait for that. */
  get silent(): boolean {
    return this.call === null;
  }
  telling(kind: Call): boolean {
    return this.call?.kind === kind;
  }
  /** Says something, unless something more important is being said. `line` explains it, once. */
  say(kind: Call, text: string, line: string | null = null): boolean {
    const now = this.call;
    if (now && now.kind !== kind && CALLS[now.kind].rank > CALLS[kind].rank) return false;
    // Whoever watches goes from one germ to the next. That is no news, and the place reached stays small.
    const goesOn = kind === "out" && now?.kind === "out";
    this.call = { kind, left: CALLS[kind].seconds + (line ? WITH_LINE : 0), age: goesOn ? now.age : 0 };
    setText(this.said, text);
    setText(this.line, line ?? "");
    this.voice.dataset.kind = kind;
    show(this.voice, true);
    if (goesOn) return true;
    this.voice.classList.remove("settled");
    // Starts the entrance again when one line follows another.
    this.voice.style.animation = "none";
    void this.voice.offsetWidth;
    this.voice.style.animation = "";
    return true;
  }
  /** Takes a line back that is no longer true. */
  hush(kind: Call): void {
    if (this.call?.kind !== kind) return;
    this.call = null;
    show(this.voice, false);
  }

  // ---------- Every frame ----------

  update(s: HudState, dt: number): void {
    const me = s.self;
    const needle = s.place.in === "needle";
    const c = this.root.classList;
    c.toggle("watching", me === null);
    c.toggle("needle", needle && me !== null);
    c.toggle("air", s.place.in === "air" && me !== null);
    c.toggle("locked", s.strike);
    c.toggle("flee", s.act?.tone === "urgent");
    this.landing = me !== null && (needle || s.place.in === "air");

    if (s.alive !== this.alive) {
      setText(this.leftCount, String(s.alive));
      if (this.alive > 0) this.left.animate([{ transform: "scale(1.35)" }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" });
      this.alive = s.alive;
    }
    show(this.killBox, s.kills > 0);
    setText(this.killCount, String(s.kills));
    this.lasting(me ? s.banner : null);
    // Nearly dead, it gets dark from the border inwards. The bar alone went empty in a picture as calm as ever.
    this.faint.style.setProperty("--low", (me && !needle ? clamp(1.15 - me.health / me.maxHealth / LOW, 0, 1) : 0).toFixed(2));
    if (me) this.cells(me, s.chasing);

    const act = me ? s.act : null;
    this.act.root.classList.toggle("off", act === null);
    if (act) {
      setText(this.act.name, act.word);
      setIcon(this.act.svg, ICON[act.icon]);
      this.act.root.dataset.tone = act.tone;
      this.act.root.classList.toggle("busy", act.busy);
    }
    // Whoever is out for good gets the mouse back, to press "Again" or to click on to the next germ. A spore keeps it and looks around.
    const over = me === null && s.out?.over === true;
    if (over && !this.controls.watching && document.pointerLockElement) document.exitPointerLock();
    this.controls.watching = over;
    if (over && this.outBox.hidden) this.outFor = 0;
    show(this.outBox, over);
    // A thumb that is still hammering on "Attack" pressed "Leave", and its owner never saw who had got them.
    this.outFor += dt;
    this.outBox.inert = this.outFor < 1.6;
    show(byId("again"), s.out?.again === true);
    if (s.out && (this.call?.kind !== "out" || this.said.textContent !== s.out.title || this.line.textContent !== s.out.text)) this.say("out", s.out.title, s.out.text);
    if (!s.out) this.hush("out");

    if (this.call) {
      this.call.age += dt;
      this.call.left -= dt;
      this.voice.classList.toggle("settled", this.call.age > (LARGE[this.call.kind] ?? Infinity));
      if (this.call.left <= 0) {
        this.call = null;
        show(this.voice, false);
      }
    }
    if (this.hurting && (this.hurting.left -= dt) <= 0) this.hurting = null;
    if (this.shock > 0) {
      this.shock = Math.max(0, this.shock - dt * 2.6);
      this.flash.style.opacity = this.shock.toFixed(2);
    }
    const at = s.body ?? { x: innerWidth / 2, y: innerHeight * 0.86, r: 0 };
    const own = me && !needle ? { ...at, health: me.health / me.maxHealth, armour: me.membrane / me.maxHealth, strain: me.strain, busy: me.progress, held: me.held, doing: me.doing, got: me.got, hurt: this.hurting } : null;
    this.looker = s.map.me;
    this.marks.draw(s.markers, own, s.aim, s.map.me, this.words(dt), dt);
    this.map.update(s.map, dt);
  }

  /** Where on the screen something is being said. Looked up now and then only, as it makes the browser lay out the page. */
  private words(dt: number): Box | null {
    if ((this.measure -= dt) > 0) return this.spoken;
    this.measure = 0.2;
    const all = [this.banner, this.voice].filter((e) => !e.hidden).map((e) => e.getBoundingClientRect());
    this.spoken = all.length === 0 ? null : { left: Math.min(...all.map((r) => r.left)), right: Math.max(...all.map((r) => r.right)), top: Math.min(...all.map((r) => r.top)), bottom: Math.max(...all.map((r) => r.bottom)) };
    return this.spoken;
  }

  /** What lasts for a while: that it burns, that one is hunted, that the fever is coming. The border of the picture goes with it. */
  private lasting(b: HudState["banner"]): void {
    const edge = b ? b.kind : "none";
    if (this.edge.dataset.edge !== edge) this.edge.dataset.edge = edge;
    show(this.banner, b !== null);
    if (!b) {
      delete this.banner.dataset.kind;
      return;
    }
    if (this.banner.dataset.kind !== b.kind) {
      this.banner.dataset.kind = b.kind;
      // Nobody needs to know now what sugar is good for.
      for (const kind of ["lesson", "news", "place"] as const) this.hush(kind);
      setIcon(this.bannerIcon, BANNER_ICON[b.kind]);
      // It comes in larger, so that one looks up once, but not so large that it covers who has just been killed.
      this.banner.animate([{ transform: "scale(1.5)", opacity: 0 }, { transform: "scale(1.14)", opacity: 1, offset: 0.12 }, { transform: "scale(1.14)", offset: 0.7 }, { transform: "scale(1)" }], { duration: 1300, easing: "ease-out" });
    }
    setText(this.bannerText, b.text);
    setText(this.bannerLine, b.line ?? "");
    // Without the "s" nobody knew whether these were seconds or hunters.
    const seconds = Math.max(0, Math.ceil(b.seconds ?? 0));
    const left = b.seconds === null ? "" : `${seconds} s`;
    if (this.bannerLeft.textContent === left) return;
    setText(this.bannerLeft, left);
    if (b.kind === "closing" && seconds <= 5) this.bannerLeft.animate([{ transform: "scale(1.35)" }, { transform: "scale(1)" }], { duration: 300, easing: "ease-out" });
  }

  private cells(me: NonNullable<HudState["self"]>, chasing: boolean): void {
    const { weapon } = me;
    const germ = GERM[me.germ];
    this.attack.root.classList.toggle("loaded", weapon !== null);
    setIcon(this.attack.svg, weapon ? ITEM_ICON[weapon.id] : ICON.attack);
    // Whoever clicks on somebody far away sees that something happens, although nothing is hit yet.
    setText(this.attack.name, chasing ? "Chasing" : weapon ? WEAPONS[weapon.id].name : "Attack");
    this.attack.root.classList.toggle("chasing", chasing);
    setText(this.attack.count, weapon ? String(weapon.charges) : "");
    this.attack.root.setAttribute("aria-label", weapon ? `Attack with ${WEAPONS[weapon.id].name}, ${weapon.charges} left` : `Attack with ${germ.attack.name}`);
    setIcon(this.trait.svg, TRAIT_ICON[me.germ]);
    setText(this.trait.name, germ.trait.name);
    this.trait.root.setAttribute("aria-label", germ.trait.name);
    this.cooldown(this.trait, me.traitIn, germ.trait.cooldown);
    this.cooldown(this.dash, me.dashIn, DASH_COOLDOWN);
  }
  private cooldown(a: Cell, left: number, full: number): void {
    a.root.classList.toggle("waiting", left > 0.05);
    a.root.style.setProperty("--p", String(clamp(1 - left / full, 0, 1)));
  }

  /** Something about the circle has changed: the corner map swells for a moment, so that one looks. */
  alarm(): void {
    this.map.alarm();
  }

  /** Points out something to press: its name and its key show, and it pulses. Null ends that. */
  point(id: "btn-act" | "btn-attack" | "btn-trait" | "btn-dash" | "btn-jump" | "body" | null): void {
    for (const e of [this.act.root, this.attack.root, this.trait.root, this.dash.root, this.jump.root, byId("body")]) e.classList.toggle("pointed", e.id === id);
  }
  /** What a player has used needs no name any more, and what they have never needed does not have to be there yet. */
  known(what: { attack: boolean; trait: boolean; dash: boolean; jump: boolean; map: boolean; showTrait: boolean; showDash: boolean }): void {
    this.attack.root.classList.toggle("known", what.attack);
    this.trait.root.classList.toggle("known", what.trait);
    this.dash.root.classList.toggle("known", what.dash);
    this.jump.root.classList.toggle("known", what.jump);
    byId("body").classList.toggle("known", what.map);
    this.trait.root.classList.toggle("later", !what.showTrait);
    this.dash.root.classList.toggle("later", !what.showDash);
  }

  /** The player has been hurt, 0..1, and by what: that decides the colour and the shape of the flash, and of the health that falls off. */
  hurt(by: Cause, strength: number, from: { x: number; z: number } | null): void {
    this.shock = Math.max(this.shock, 0.35 + 0.65 * clamp(strength, 0, 1));
    this.flash.dataset.by = by;
    // On the side it came from. The fever comes from below.
    const a = from && this.looker ? bearing(this.looker, from) : Math.PI / 2;
    this.flash.style.setProperty("--from-x", Math.cos(a).toFixed(2));
    this.flash.style.setProperty("--from-y", Math.sin(a).toFixed(2));
    if (from) this.marks.blow(by, from);
    // Nobody looks at a map while they are being hit, and with it open they did not notice that they were.
    // Whoever opens it while they are being hit wants it: it used to close again at once, and seemed not to open at all.
    if (this.map.open && by !== "fever" && !this.boldly) this.toggleMap();
    this.flash.style.opacity = this.shock.toFixed(2);
    this.hurting = { by, left: HURT_SECONDS };
  }
  /** The crosshair's answer: that hit, or that killed. */
  hit(kind: "hit" | "kill"): void {
    this.marks.hit(kind);
  }
}
