import { DASH_COOLDOWN } from "../../shared/body.ts";
import { WEAPONS } from "../../shared/items.ts";
import { clamp } from "../../shared/math.ts";
import { GERM } from "../../shared/rules.ts";
import type { OrganId } from "../../shared/world.ts";
import type { Controls } from "../input.ts";
import type { HudState } from "../state.ts";
import { byId, el, setText, show } from "./dom.ts";
import { TRAIT_ICON, ICON, icon, ITEM_ICON, setIcon } from "./icons.ts";
import { BodyMap } from "./map.ts";
import { BLOW_SECONDS, MarkerLayer, type Blow } from "./markers.ts";

/**
 * There is one voice: one line in the upper middle, never two. The higher kind wins, the lower one is dropped and not kept for later: whatever is said
 * late is only noise.
 */
export type Call = "out" | "danger" | "hunted" | "noticed" | "kill" | "level" | "lesson" | "news" | "place";
const CALLS: Record<Call, { rank: number; seconds: number }> = {
  out: { rank: 9, seconds: Infinity }, danger: { rank: 8, seconds: 1.8 }, kill: { rank: 7, seconds: 1.3 }, hunted: { rank: 6, seconds: 1.8 }, noticed: { rank: 5, seconds: 1.4 },
  level: { rank: 4, seconds: 1.2 }, lesson: { rank: 3, seconds: 2.8 }, news: { rank: 2, seconds: 2.4 }, place: { rank: 1, seconds: 1.3 },
};
/** Seconds after which a large word gets out of the way of what it is about. */
const LARGE: Partial<Record<Call, number>> = { out: 4, hunted: 0.8, danger: 1 };
/** With a second line there is more to read. */
const WITH_LINE = 1.2;
/** Glows and shades at the border of the picture. Only the first that applies is there. */
type Edge = "burning" | "medicine" | "hunted" | "noticed" | "none";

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
  /** An organ was picked on the body map, to go there. */
  onTravel: (organ: OrganId) => void = () => {};

  private readonly root = byId("hud");
  private readonly marks = new MarkerLayer(byId<HTMLCanvasElement>("marks"));
  private readonly map: BodyMap;
  private readonly flash = byId("flash");
  private readonly edge = byId("edge");
  private readonly left = byId("left");
  private readonly leftCount: HTMLElement;
  private readonly voice = byId("voice");
  private readonly said = this.voice.children[0] as HTMLElement;
  private readonly line = this.voice.children[1] as HTMLElement;
  private readonly timer = byId("timer");
  private readonly outBox = byId("out");
  private readonly act: Cell;
  private readonly attack: Cell;
  private readonly trait: Cell;
  private readonly dash: Cell;

  private call: { kind: Call; left: number; age: number } | null = null;
  private blows: Blow[] = [];
  private shock = 0;
  private alive = 0;
  private weapon: string | null = null;
  private hurrying = 0;

  constructor(private readonly controls: Controls) {
    const body = byId<HTMLButtonElement>("body");
    const small = body.querySelector("canvas");
    if (!small) throw new Error("The small body has no canvas");
    this.map = new BodyMap(small, byId("bodymap"));
    this.map.onPick = (organ) => this.onTravel(organ);
    this.leftCount = el("b", {});
    this.left.append(icon(ICON.germ), this.leftCount);

    this.act = cell("btn-act", "F", ICON.enter);
    this.attack = cell("btn-attack", "Click", ICON.attack);
    this.trait = cell("btn-trait", "E", TRAIT_ICON.virus);
    this.dash = cell("btn-dash", "Shift", ICON.dash);
    setText(this.attack.name, "Attack");
    setText(this.dash.name, "Dash");
    controls.bind(this.attack.root, "attack");
    controls.bind(this.trait.root, "trait");
    controls.bind(this.dash.root, "dash");
    controls.tap(this.act.root, () => controls.act());
    controls.onMap = () => this.toggleMap();

    body.addEventListener("click", () => this.toggleMap());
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
    // A focused button would take the next Space, which is "swim up".
    this.root.addEventListener("click", (e) => (e.target as HTMLElement).closest("button")?.blur());
  }

  get mapOpen(): boolean {
    return this.map.open;
  }
  private showMap(on: boolean): void {
    this.map.setOpen(on);
    this.root.classList.toggle("map-open", on);
    // An organ is picked with the mouse, so the map needs it free.
    this.controls.reading = on;
  }
  toggleMap(): void {
    if (this.root.hidden) return;
    this.showMap(!this.map.open);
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
    this.blows = [];
    this.call = null;
    this.weapon = null;
    this.shock = this.alive = this.hurrying = 0;
    this.flash.style.opacity = "0";
    this.voice.hidden = this.timer.hidden = this.outBox.hidden = true;
    this.act.root.classList.add("off");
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
    c.toggle("locked", s.locked && me !== null && !needle);
    // What burns is the more urgent of the two, and two at once is one too many.
    const edge: Edge = me === null ? "none" : s.burning === "fever" ? "burning" : s.burning === "medicine" ? "medicine" : s.hurry ? "none" : me.wanted === 2 ? "hunted" : me.wanted === 1 ? "noticed" : "none";
    if (this.edge.dataset.edge !== edge) this.edge.dataset.edge = edge;

    if (s.alive !== this.alive) {
      setText(this.leftCount, String(s.alive));
      if (this.alive > 0) this.left.animate([{ transform: "scale(1.35)" }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" });
      this.alive = s.alive;
    }
    this.hurry(s, dt);
    if (me) this.cells(me);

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
    show(this.outBox, over);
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
    for (const b of this.blows) b.age += dt;
    this.blows = this.blows.filter((b) => b.age < BLOW_SECONDS);
    if (this.shock > 0) {
      this.shock = Math.max(0, this.shock - dt * 2.6);
      this.flash.style.opacity = this.shock.toFixed(2);
    }
    const at = s.body ?? { x: innerWidth / 2, y: innerHeight * 0.86, r: 0 };
    const own = me && !needle ? { ...at, health: me.health / me.maxHealth, armour: me.membrane / me.maxHealth, strain: me.strain, busy: me.progress } : null;
    this.marks.draw(s.markers, own, this.blows, dt);
    this.map.update(s, dt);
  }

  /** The countdown for whoever is in the wrong place. It is large at first and then only a number. */
  private hurry(s: HudState, dt: number): void {
    const h = s.self ? s.hurry : null;
    show(this.timer, h !== null);
    if (!h) {
      this.hurrying = 0;
      return;
    }
    this.hurrying += dt;
    const left = Math.max(0, Math.ceil(h.seconds));
    if (this.timer.textContent !== String(left)) {
      setText(this.timer, String(left));
      if (left <= 5) this.timer.animate([{ transform: "scale(1.5)" }, { transform: "scale(1)" }], { duration: 300, easing: "ease-out" });
    }
    this.timer.classList.toggle("large", this.hurrying < 3 || left <= 5);
  }

  private cells(me: NonNullable<HudState["self"]>): void {
    const { weapon } = me;
    const germ = GERM[me.germ];
    this.attack.root.classList.toggle("loaded", weapon !== null);
    setIcon(this.attack.svg, weapon ? ITEM_ICON[weapon.id] : ICON.attack);
    setText(this.attack.name, weapon ? WEAPONS[weapon.id].name : "Attack");
    this.attack.root.style.setProperty("--p", weapon ? String(weapon.charges / WEAPONS[weapon.id].charges) : "0");
    this.attack.root.setAttribute("aria-label", weapon ? `Attack with ${WEAPONS[weapon.id].name}, ${weapon.charges} left` : `Attack with ${germ.attack.name}`);
    if ((weapon?.id ?? null) !== this.weapon) {
      this.weapon = weapon?.id ?? null;
      // Its name shows once, on the thing itself.
      this.attack.root.classList.remove("fresh");
      void this.attack.root.offsetWidth;
      if (weapon) this.attack.root.classList.add("fresh");
    }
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

  /** Something is about to happen on the small body: it swells for a moment, so that one looks. */
  alarm(): void {
    byId("body").animate([{ transform: "scale(1)" }, { transform: "scale(1.45)", offset: 0.12 }, { transform: "scale(1.45)", offset: 0.85 }, { transform: "scale(1)" }], { duration: 3200, easing: "ease-out" });
  }

  /** Points out something to press: its name and its key show, and it pulses. Null ends that. */
  point(id: "btn-act" | "btn-attack" | "btn-trait" | "btn-dash" | "body" | null): void {
    for (const e of [this.act.root, this.attack.root, this.trait.root, this.dash.root, byId("body")]) e.classList.toggle("pointed", e.id === id);
  }
  /** What a player has used needs no name any more, and what they have never needed does not have to be there yet. */
  known(what: { attack: boolean; trait: boolean; dash: boolean; map: boolean; showTrait: boolean; showDash: boolean }): void {
    this.attack.root.classList.toggle("known", what.attack);
    this.trait.root.classList.toggle("known", what.trait);
    this.dash.root.classList.toggle("known", what.dash);
    byId("body").classList.toggle("known", what.map);
    this.trait.root.classList.toggle("later", !what.showTrait);
    this.dash.root.classList.toggle("later", !what.showDash);
  }

  /** A hit: where it came from, radians clockwise from straight ahead; null when it came from nowhere in particular. */
  hurt(from: number | null, strength: number): void {
    const k = clamp(strength, 0, 1);
    this.shock = Math.max(this.shock, 0.3 + 0.6 * k);
    this.flash.style.opacity = this.shock.toFixed(2);
    if (from === null) return;
    const near = this.blows.find((b) => Math.abs(Math.atan2(Math.sin(b.from - from), Math.cos(b.from - from))) < 0.5);
    if (near) Object.assign(near, { age: 0, from, strength: Math.max(near.strength, k) });
    else {
      if (this.blows.length >= 3) this.blows.shift();
      this.blows.push({ from, strength: k, age: 0 });
    }
  }
}
