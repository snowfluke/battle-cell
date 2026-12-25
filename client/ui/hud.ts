import { DASH_COOLDOWN } from "../../shared/body.ts";
import { WEAPONS } from "../../shared/items.ts";
import { clamp } from "../../shared/math.ts";
import type { DeathCause } from "../../shared/protocol.ts";
import { ALERT_STEPS, GERM, IMMUNE, MAX_LEVEL, type ImmuneKind } from "../../shared/rules.ts";
import type { OrganId } from "../../shared/world.ts";
import type { Controls } from "../input.ts";
import type { HudState, Side } from "../state.ts";
import { byId, clock, el, setText, show } from "./dom.ts";
import { GERM_ICON, ICON, icon, ITEM_ICON, setIcon } from "./icons.ts";
import { BodyMap, placeText } from "./map.ts";
import { BLOW_SECONDS, MarkerLayer, numberSeconds, type Blow, type Numbers, type Rect } from "./markers.ts";

export interface FeedEntry {
  by: string | null;
  bySide: Side | null;
  to: string;
  toSide: Side;
  /** A `DeathCause`, or words that finish the sentence "<name> ...". */
  how: string;
}

const FEED_SECONDS = 6;
const SAY_SECONDS = 3.8;
const BLAME_SECONDS = 1.8;
const WARNING = { fever: "The fever is burning here", circle: "The fever is burning here", medicine: "There is medicine in this vessel" } as const;

interface Ability {
  root: HTMLButtonElement;
  svg: SVGSVGElement;
  name: HTMLElement;
  count: HTMLElement;
}
function ability(id: string, key: string, d: string): Ability {
  const root = byId<HTMLButtonElement>(id);
  const svg = icon(d);
  const name = el("span", { class: "name" });
  const count = el("b", { class: "count" });
  root.append(el("span", { class: "face" }, svg, count), name, el("kbd", {}, key));
  return { root, svg, name, count };
}

/** What of the body it was, as it reads after "by". Null for what a germ does. */
export function culprit(w: DeathCause): string | null {
  if (w === "fever" || w === "medicine") return `the ${w}`;
  if (w === "burst") return "a bursting cell";
  if (!(w in IMMUNE)) return null;
  const { name } = IMMUNE[w as ImmuneKind];
  return `a ${name === "Killer T cell" ? "killer T cell" : name.toLowerCase()}`;
}
/** How the feed says what happened. */
function sentence(e: FeedEntry): [string, string] {
  const how = e.how as DeathCause;
  const body = culprit(how);
  // A kill belongs to whoever hit the victim shortly before, whatever finished it. The banner says so, and this has to say the same.
  if (body && how !== "twin" && e.by !== null) return [" killed ", ` with ${how === "burst" ? "" : "help from "}${body}`];
  if (how === "fever") return ["", " burned up in the fever"];
  if (how === "medicine") return ["", " was caught by the medicine"];
  if (how === "burst") return ["", " was caught in a bursting cell"];
  if (how === "twin" && e.by !== null) return [`'s twin killed `, ""];
  if (body) return ["", ` was killed by ${body}`];
  if (how in WEAPONS) return [" killed ", ` with ${WEAPONS[how as keyof typeof WEAPONS].name.toLowerCase()}`];
  if (how === "attack" || how === "trait") return [" killed ", ""];
  return ["", ` ${e.how}`];
}

/** Everything flat drawn over the match. Values are pushed in each frame; the DOM changes only when they do. */
export class Hud {
  /** Watching: play again. */
  onLeave: () => void = () => {};
  /** An organ was picked on the body map, to go there. */
  onTravel: (organ: OrganId) => void = () => {};

  private readonly root = byId("hud");
  private readonly marks = new MarkerLayer(byId<HTMLCanvasElement>("marks"));
  private readonly map: BodyMap;
  private readonly vignette = byId("vignette");
  private readonly temperature = byId("temperature");
  private readonly next = byId("next");
  private readonly alive = byId("alive");
  private readonly warning = byId("warning");
  private readonly bannerBox = byId("banner");
  private readonly sayBox = byId("say");
  private readonly feedList = byId("feed");
  private readonly cardBox = byId<HTMLButtonElement>("card");
  private readonly place = byId("place");
  private readonly progress = byId("progress");
  private readonly hint = byId("hint");
  private readonly top = byId("top");
  private readonly bottom = byId("bottom");
  private readonly act = byId<HTMLButtonElement>("btn-act");
  private readonly actIcon = icon(ICON.enter);
  private readonly strain = byId("strain");
  private readonly pips = byId("pips");
  private readonly alert = byId("alert");
  private readonly health = byId("health");
  private readonly healthFill = byId("health-fill");
  private readonly armourFill = byId("armour-fill");
  private readonly healthText = byId("health-text");
  private readonly watch = byId("watch");
  private readonly watchName = byId("watch-name");
  private readonly attack: Ability;
  private readonly trait: Ability;
  private readonly dash: Ability;

  private bannerLeft = 0;
  private sayLeft = 0;
  private cardLeft = 0;
  private readonly cards: { title: string; text: string; now: boolean }[] = [];
  private feedLines: { node: HTMLElement; left: number }[] = [];
  private numbers: Numbers[] = [];
  /** A lesson is on the screen. Its time only runs then. */
  private reading = false;
  private blows: Blow[] = [];
  private shock = 0;
  private avoid: Rect[] = [];
  private measureIn = 0;

  constructor(private readonly controls: Controls) {
    const minimap = byId<HTMLButtonElement>("minimap");
    const small = minimap.querySelector("canvas");
    if (!small) throw new Error("The corner map has no canvas");
    this.map = new BodyMap(small, byId("bodymap"));
    this.map.onPick = (organ) => this.onTravel(organ);

    this.attack = ability("btn-attack", "Click", ICON.attack);
    this.trait = ability("btn-trait", "E", GERM_ICON.virus);
    this.dash = ability("btn-dash", "Shift", ICON.dash);
    setText(this.dash.name, "Dash");
    controls.bind(this.attack.root, "attack");
    controls.bind(this.trait.root, "trait");
    controls.bind(this.dash.root, "dash");
    this.act.prepend(this.actIcon);
    controls.tap(this.act, () => controls.act());
    controls.onMap = () => this.toggleMap();

    for (let i = 0; i < MAX_LEVEL; i++) this.pips.append(el("i"));
    byId("btn-menu").append(icon(ICON.menu));
    byId("btn-menu").addEventListener("click", () => controls.onMenu());
    minimap.addEventListener("click", () => this.toggleMap());
    byId("bodymap").addEventListener("click", () => this.toggleMap());
    byId("watch-again").addEventListener("click", () => this.onLeave());
    this.cardBox.addEventListener("click", () => this.nextCard());
    // A focused button would take the next Space, which is "swim up".
    this.root.addEventListener("click", (e) => (e.target as HTMLElement).closest("button")?.blur());
  }

  get mapOpen(): boolean {
    return this.map.open;
  }
  toggleMap(): void {
    if (this.root.hidden) return;
    this.map.setOpen(!this.map.open);
    this.root.classList.toggle("map-open", this.map.open);
    // An organ is picked with the mouse, so the map needs it free.
    this.controls.reading = this.map.open;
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
    this.root.classList.remove("map-open");
    this.marks.clear();
    this.feedList.replaceChildren();
    this.feedLines = [];
    this.numbers = [];
    this.blame.left = 0;
    this.blows = [];
    this.cards.length = 0;
    this.shock = this.bannerLeft = this.sayLeft = this.cardLeft = this.measureIn = 0;
    this.vignette.style.opacity = "0";
    for (const e of [this.bannerBox, this.sayBox, this.cardBox, this.warning, this.hint, this.progress, this.watch]) show(e, false);
    this.act.classList.add("off");
    this.root.classList.remove("has-card");
  }

  update(s: HudState, dt: number): void {
    const me = s.self;
    const needle = s.place.in === "needle";
    const c = this.root.classList;
    c.toggle("watching", me === null);
    c.toggle("needle", needle && me !== null);
    c.toggle("locked", s.locked && me !== null && !needle);
    c.toggle("hunted", me?.hunted === true);
    c.toggle("burning", (s.burning === "fever" || s.burning === "circle") && me !== null);
    c.toggle("medicated", s.burning === "medicine" && me !== null);

    this.status(s);
    show(this.warning, me !== null && s.burning !== null);
    if (s.burning) setText(this.warning, WARNING[s.burning]);
    setText(this.place, me === null ? "" : placeText(s.place));
    if (me) this.bars(me);

    // It keeps its place when there is nothing to do, or the line above it would jump up and down.
    this.act.classList.toggle("off", s.act === null || me === null);
    if (s.act) {
      setText(this.act.querySelector(".long") as HTMLElement, s.act.label);
      setText(this.act.querySelector(".short") as HTMLElement, s.act.short);
      setIcon(this.actIcon, ICON[s.act.icon]);
      this.act.dataset.tone = s.act.tone;
      this.act.classList.toggle("busy", s.act.busy);
    }
    // Nothing to click for while the mouse is caught, and "Play again" needs the mouse back.
    const watching = me === null && s.out?.again === true;
    if (watching && !this.controls.watching && document.pointerLockElement) document.exitPointerLock();
    this.controls.watching = watching;
    // One thing to read at a time: on a phone a lesson waits until there is nothing to be told.
    this.reading = this.cards.length > 0 && s.burning === null && !(this.controls.touch && s.hint !== null);
    show(this.cardBox, this.reading);
    c.toggle("has-card", this.reading);
    show(this.hint, s.hint !== null && !this.map.open);
    if (s.hint !== null) setText(this.hint, s.hint);
    // Under the thumbs' half of a phone it would sit on your own germ, so there it lives at the top.
    const home = this.controls.touch ? this.top : this.bottom;
    if (this.hint.parentElement !== home) {
      if (this.controls.touch) this.top.insertBefore(this.hint, this.sayBox);
      else this.bottom.prepend(this.hint);
    }
    // Upright phones have one column for everything that is said. Side by side, a card would cover the help.
    const upright = innerWidth < innerHeight && innerWidth <= 760;
    if ((this.cardBox.parentElement === this.top) !== upright) {
      if (upright) this.top.append(this.cardBox, this.feedList);
      else byId("corner-right").append(this.feedList, this.cardBox);
    }
    const working = me !== null && me.progress > 0;
    show(this.progress, working);
    if (working) {
      this.progress.style.setProperty("--p", String(clamp(me.progress, 0, 1)));
      setText(this.progress.lastElementChild as HTMLElement, me.progressText);
    }
    show(this.watch, me === null);
    if (s.out) {
      setText(byId("watch-note"), s.out.title);
      setText(this.watchName, s.out.text);
      show(byId("watch-again"), s.out.again);
    }

    this.age(dt);
    this.measure(dt);
    this.marks.draw(s.markers, { dt, next: s.next?.seconds ?? null, avoid: this.avoid, body: s.body, numbers: this.numbers, blows: this.blows });
    this.map.update(s, dt);
  }

  private status(s: HudState): void {
    setText(this.temperature, `${s.temperature.toFixed(1)} °C`);
    this.temperature.classList.toggle("fevered", s.temperature >= 38);
    show(this.next, s.next !== null);
    if (s.next) {
      setText(this.next, s.next.told ? `${s.next.text} ${clock(s.next.seconds)}` : s.next.text);
      this.next.classList.toggle("urgent", s.next.urgent);
    }
    setText(this.alive, s.mode === "solo" ? `${s.alive} alive` : `${s.alive} alive, ${s.teams === 1 ? "1 team" : `${s.teams} teams`}`);
  }

  private bars(me: NonNullable<HudState["self"]>): void {
    const health = Math.max(0, Math.ceil(me.health));
    const armour = Math.ceil(me.membrane);
    this.healthFill.style.transform = `scaleX(${clamp(me.health / me.maxHealth, 0, 1)})`;
    this.armourFill.style.transform = `scaleX(${clamp(me.membrane / me.maxHealth, 0, 1)})`;
    setText(this.healthText, me.safe ? "Nobody can hurt you yet" : this.blame.left > 0 ? `${health} health, −${this.blame.dmg} from ${this.blame.what}` : armour > 0 ? `${health} + ${armour} armour` : `${health} health`);
    this.health.setAttribute("aria-label", `Health ${health} of ${me.maxHealth}${armour > 0 ? `, armour ${armour}` : ""}`);
    this.health.classList.toggle("low", me.health <= me.maxHealth * 0.3);

    const pips = this.pips.children;
    for (let i = 0; i < pips.length; i++) (pips[i] as HTMLElement).style.setProperty("--full", String(Math.max(0, Math.min(1, me.strain - i))));
    this.strain.setAttribute("aria-label", `Level ${Math.floor(me.strain)} of ${MAX_LEVEL}`);

    const state = me.hunted || me.alert >= ALERT_STEPS.hunted ? "hunted" : me.alert >= ALERT_STEPS.noticed ? "noticed" : "hidden";
    if (this.alert.dataset.state !== state) {
      this.alert.dataset.state = state;
      this.alert.setAttribute("aria-label", `Immune system: ${state}`);
    }
    this.alert.style.setProperty("--p", String(clamp(me.alert / 100, 0, 1)));

    const germ = GERM[me.germ];
    const weapon = me.weapon;
    setIcon(this.attack.svg, weapon ? ITEM_ICON[weapon.id] : ICON.attack);
    setText(this.attack.name, weapon ? WEAPONS[weapon.id].name : "Attack");
    setText(this.attack.count, weapon ? String(weapon.charges) : "");
    this.attack.root.classList.toggle("loaded", weapon !== null);
    this.attack.root.setAttribute("aria-label", weapon ? `Attack with ${WEAPONS[weapon.id].name}, ${weapon.charges} left` : `Attack with ${germ.attack.name}`);
    setIcon(this.trait.svg, GERM_ICON[me.germ]);
    setText(this.trait.name, germ.trait.name);
    this.cooldown(this.trait, me.traitIn, germ.trait.cooldown);
    this.cooldown(this.dash, me.dashIn, DASH_COOLDOWN);
  }

  private cooldown(a: Ability, left: number, full: number): void {
    a.root.classList.toggle("waiting", left > 0.05);
    a.root.style.setProperty("--p", String(clamp(left / full, 0, 1)));
    // A number is only worth reading when the wait is long enough to plan around.
    setText(a.count, left > 0.05 && full > 3 ? String(Math.ceil(left)) : "");
  }

  private age(dt: number): void {
    if (this.bannerLeft > 0 && (this.bannerLeft -= dt) <= 0) show(this.bannerBox, false);
    if (this.sayLeft > 0 && (this.sayLeft -= dt) <= 0) show(this.sayBox, false);
    if (this.reading && this.cardLeft > 0 && (this.cardLeft -= dt) <= 0) this.nextCard();
    for (const line of this.feedLines) if ((line.left -= dt) <= 0) line.node.remove();
    this.feedLines = this.feedLines.filter((l) => l.left > 0);
    this.blame.left -= dt;
    for (const n of this.numbers) n.age += dt;
    this.numbers = this.numbers.filter((n) => n.age < numberSeconds(n));
    for (const b of this.blows) b.age += dt;
    this.blows = this.blows.filter((b) => b.age < BLOW_SECONDS);
    if (this.shock > 0) {
      this.shock = Math.max(0, this.shock - dt * 2.2);
      this.vignette.style.opacity = this.shock.toFixed(2);
    }
  }

  /** Where signs pushed to the border may not go. Read twice a second: the layout rarely changes. */
  private measure(dt: number): void {
    this.measureIn -= dt;
    if (this.measureIn > 0) return;
    this.measureIn = 0.5;
    this.avoid = [...document.querySelectorAll("#corner-left, #top, #corner-right, #hint, #vitals, #btn-attack, #btn-trait, #btn-dash, #btn-act:not(.off), #stick, #watch, #progress, #progress span")]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
  }

  /** Damage numbers drift up from where the hit landed. Screen position is in CSS pixels. */
  damage(x: number, y: number, amount: number, kind: Numbers["kind"]): void {
    if (amount <= 0) return;
    const value = Math.max(1, Math.round(amount));
    // A ray hits ten times a second; one growing number says more than a heap of small ones.
    const old = this.numbers.find((n) => n.kind === kind && n.age < 0.25 && Math.hypot(n.x - x, n.y - y) < 44);
    const sum = value + (old ? Number(old.text.replace("+", "")) : 0);
    const text = kind === "heal" ? `+${sum}` : String(sum);
    if (old) {
      old.text = text;
      old.age = 0.1;
      return;
    }
    if (this.numbers.length >= 14) this.numbers.shift();
    // To one side of what was hit: above it stands its name.
    const side = Math.random() < 0.5 ? -1 : 1;
    this.numbers.push({ x: x + side * (30 + Math.random() * 12), y: y + 26, text, kind, age: 0, drift: side * 22 });
  }

  /** Who or what has just cost health. What comes in one volley is one number. */
  private blame = { what: "", dmg: 0, left: 0 };
  felt(dmg: number, what: string): void {
    const same = this.blame.left > BLAME_SECONDS - 0.5 && this.blame.what === what;
    this.blame = { what, dmg: Math.round(dmg) + (same ? this.blame.dmg : 0), left: BLAME_SECONDS };
  }

  /** Names what was picked up, where it was. */
  took(x: number, y: number, text: string): void {
    this.numbers.push({ x, y, text, kind: "took", age: 0, drift: 0 });
  }

  /** Where a hit came from, radians clockwise from straight ahead; null when it came from nowhere in particular. */
  hurt(from: number | null, strength: number): void {
    const k = clamp(strength, 0, 1);
    this.shock = Math.max(this.shock, 0.35 + 0.65 * k);
    this.vignette.style.opacity = this.shock.toFixed(2);
    if (from === null) return;
    const near = this.blows.find((b) => Math.abs(Math.atan2(Math.sin(b.from - from), Math.cos(b.from - from))) < 0.5);
    if (near) {
      near.age = 0;
      near.from = from;
      near.strength = Math.max(near.strength, k);
    } else {
      if (this.blows.length >= 4) this.blows.shift();
      this.blows.push({ from, strength: k, age: 0 });
    }
  }

  feed(e: FeedEntry): void {
    const name = (text: string, side: Side | null) => el("b", { class: side ?? "body" }, text);
    const [mid, end] = sentence(e);
    const line = el("li", { class: e.bySide === "me" || e.toSide === "me" ? "about-me" : "" });
    // Causes without a doer read "<victim> burned up"; the rest read "<doer> killed <victim>".
    if (mid === "") line.append(name(e.to, e.toSide), end);
    else if (e.by !== null) line.append(name(e.by, e.bySide), mid, name(e.to, e.toSide), end);
    else line.append(name(e.to, e.toSide), " died");
    this.feedList.append(line);
    this.feedLines.push({ node: line, left: FEED_SECONDS });
    while (this.feedLines.length > 4) this.feedLines.shift()?.node.remove();
  }

  banner(text: string, tone: "good" | "bad" | "plain", seconds = 2.6): void {
    setText(this.bannerBox, text);
    this.bannerBox.dataset.tone = tone;
    show(this.bannerBox, true);
    this.bannerLeft = seconds;
  }

  /** The patient's voice. */
  say(text: string): void {
    setText(this.sayBox, `Patient: “${text}”`);
    show(this.sayBox, true);
    this.sayLeft = SAY_SECONDS;
  }

  /** First meeting with something. One at a time, at the side, never over the middle. */
  /** `now`: about the weapon that has just changed the button under the thumb. It goes first, and one about the weapon before is out of date. */
  card(title: string, text: string, now = false): void {
    if (this.cards.some((c) => c.title === title)) return;
    if (now) {
      const rest = this.cards.filter((c) => !c.now);
      this.cards.splice(0, this.cards.length, { title, text, now }, ...rest.slice(0, 2));
      this.showCard();
      return;
    }
    this.cards.push({ title, text, now });
    // A backlog of lessons is noise; keep the one showing and the two after it.
    if (this.cards.length > 3) this.cards.splice(1, this.cards.length - 3);
    if (this.cards.length === 1) this.showCard();
  }
  private showCard(): void {
    const card = this.cards[0];
    this.cardLeft = 0;
    if (!card) return;
    setText(this.cardBox.children[0] as HTMLElement, card.title);
    setText(this.cardBox.children[1] as HTMLElement, card.text);
    this.cardLeft = clamp(2.5 + card.text.length * 0.06, 4.5, 10);
  }
  private nextCard(): void {
    this.cards.shift();
    this.showCard();
  }
}
