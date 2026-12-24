import { heldWeapon, lootName, THROWABLES, TIERS, WEAPONS, type Inventory, type LootKind } from "../../shared/items.ts";
import type { DeathCause } from "../../shared/protocol.ts";
import { ALERT_STEPS, CELLS, GERM_TEXT, MAX_MEMBRANE, type Germ } from "../../shared/rules.ts";
import type { Controls } from "../input.ts";
import { byId, clock, el, microns, setText, show } from "./dom.ts";

export type Thumbs = Record<LootKind | "bare", string>;
export interface MateRow {
  id: number;
  name: string;
  /** 0..1 */
  health: number;
  state: "alive" | "spore" | "dead";
}
export interface HudState {
  left: number;
  teamsLeft: number;
  kills: number;
  mode: "solo" | "duo" | "squad";
  health: number;
  most: number;
  membrane: number;
  feverSeconds: number;
  feverMoving: boolean;
  /** The patient's temperature in degrees Celsius. */
  temperature: number;
  /** Distance to where the next circle will be safe; 0 when already there. */
  toSafe: number;
  outside: boolean;
  charge: number;
  boomerangOut: boolean;
  progress: number;
  alert: number;
  tagged: boolean;
  germ: Germ;
  /** Seconds until the trait is ready. */
  traitIn: number;
  traitOf: number;
}

/** How the feed words a death the body dealt out itself. */
export function fate(how: DeathCause): string {
  if (how === "fever") return "burned up in the fever";
  if (how === "needle") return "was treated by a doctor";
  if (how === "acidpool") return "dissolved in stomach acid";
  if (how === "macrophage") return "was eaten by a macrophage";
  if (how === "bcell") return "was stopped by antibodies";
  return how in CELLS ? `was killed by a ${CELLS[how as keyof typeof CELLS].name.toLowerCase().replace("t cell", "T cell")}` : "died";
}

/** Everything drawn over the match. Values are pushed in each frame; the DOM changes only when they do. */
export class Hud {
  private readonly root = byId("hud");
  private readonly left = byId("left");
  private readonly kills = byId("kills");
  private readonly fever = byId("fever");
  private readonly temperature = byId("temperature");
  private readonly alert = byId("alert");
  private readonly alertText = byId("alert-text");
  private readonly trait = byId("btn-trait");
  private readonly traitName = byId("trait-name");
  private readonly traitTime = byId("trait-time");
  private readonly scale = byId("scale");
  private readonly scaleText = byId("scale-text");
  private readonly health = byId("health");
  private readonly healthFill = byId("health-fill");
  private readonly membraneFill = byId("membrane-fill");
  private readonly healthText = byId("health-text");
  private readonly feed = byId("feed");
  private readonly banner = byId("banner");
  private readonly say = byId("say");
  private readonly danger = byId("danger");
  private readonly prompt = byId("prompt");
  private readonly promptText = byId("prompt-text");
  private readonly mates = byId("mates");
  private readonly slots = byId("slots");
  private readonly cross = byId("cross");
  private readonly progress = byId("progress");
  private readonly numbers = byId("numbers");
  private readonly hurtFlash = byId("hurt");
  private readonly watch = byId("watch");
  private bannerTimer = 0;
  private sayTimer = 0;
  private slotKey = "";
  private mateKey = "";

  constructor(
    private readonly thumbs: Thumbs,
    controls: Controls,
  ) {
    controls.bind(byId("btn-attack"), "attack");
    controls.bind(byId("btn-jump"), "jump");
    controls.bind(byId("btn-dash"), "dash");
    controls.bind(byId("btn-heal"), "heal");
    controls.bind(byId("btn-throw"), "throw");
    controls.bind(this.prompt, "use");
    controls.bind(this.trait, "trait");
    byId("btn-swap").addEventListener("click", () => controls.onSwap());
  }

  visible(on: boolean): void {
    show(this.root, on);
  }
  reset(): void {
    this.feed.replaceChildren();
    this.numbers.replaceChildren();
    for (const e of [this.banner, this.say, this.danger, this.prompt, this.watch, this.progress]) show(e, false);
    this.slotKey = this.mateKey = "";
  }
  /** Hides what only a living player needs. */
  playing(on: boolean): void {
    this.root.classList.toggle("watching", !on);
  }

  update(s: HudState): void {
    setText(this.left, s.mode === "solo" ? `${s.left} left` : `${s.left} left in ${s.teamsLeft} teams`);
    setText(this.kills, s.kills === 1 ? "1 kill" : `${s.kills} kills`);
    setText(this.temperature, `${s.temperature.toFixed(1)}°`);
    setText(this.fever, s.feverMoving ? `Fever closing in ${clock(s.feverSeconds)}` : `Fever rises in ${clock(s.feverSeconds)}`);
    this.root.classList.toggle("rising", s.feverMoving);
    show(this.scale, s.toSafe > 0);
    if (s.toSafe > 0) {
      setText(this.scaleText, `${microns(s.toSafe)} to safety`);
      this.scale.style.setProperty("--len", `${Math.min(150, 24 + s.toSafe * 1.4)}px`);
    }
    this.root.classList.toggle("outside", s.outside);
    const health = Math.ceil(s.health);
    this.healthFill.style.transform = `scaleX(${s.health / s.most})`;
    this.membraneFill.style.transform = `scaleX(${s.membrane / MAX_MEMBRANE})`;
    setText(this.healthText, s.membrane > 0 ? `${health} + ${Math.ceil(s.membrane)}` : String(health));
    this.health.classList.toggle("low", s.health <= s.most * 0.3);
    const state = s.tagged ? "Tagged" : s.alert >= ALERT_STEPS.hunted ? "Hunted" : s.alert >= ALERT_STEPS.noticed ? "Noticed" : "Hidden";
    setText(this.alertText, state);
    this.alert.dataset.state = s.tagged || s.alert >= ALERT_STEPS.hunted ? "hunted" : s.alert >= ALERT_STEPS.noticed ? "noticed" : "hidden";
    this.alert.style.setProperty("--p", String(s.tagged ? 1 : s.alert / 100));
    setText(this.traitName, GERM_TEXT[s.germ].trait);
    setText(this.traitTime, s.traitIn > 0 ? String(Math.ceil(s.traitIn)) : "");
    this.trait.classList.toggle("waiting", s.traitIn > 0);
    this.trait.style.setProperty("--p", String(s.traitIn / s.traitOf));
    show(this.progress, s.progress > 0);
    if (s.progress > 0) this.progress.style.setProperty("--p", String(s.progress));
    this.root.classList.toggle("charged", s.charge >= 1);
    this.slots.style.setProperty("--charge", String(s.charge));
    byId("btn-attack").classList.toggle("waiting", s.boomerangOut);
  }

  inventory(inv: Inventory, active: 0 | 1 | 2, alt: boolean): void {
    const key = JSON.stringify([inv, active, alt]);
    if (key === this.slotKey) return;
    this.slotKey = key;
    const row = ([0, 1, 2] as const).map((i) => {
      const c = i === 2 ? null : inv.slots[i];
      const id = i === 2 ? "bare" : c?.id;
      const slot = el("div", { class: `slot${active === i ? " on" : ""}${id ? "" : " none"}` }, el("kbd", {}, String(i + 1)));
      if (!id) return slot;
      if (id !== "bare") slot.append(el("img", { src: this.thumbs[id], alt: "" }));
      slot.append(el("span", { class: "name" }, WEAPONS[id].name));
      const def = WEAPONS[id];
      if (c && def.kind !== "melee" && def.ammo !== null) slot.append(el("span", { class: "count" }, String(c.ammo)));
      if (c) slot.style.setProperty("--tier", TIERS[c.tier].color);
      return slot;
    });
    const pack = (kind: "sugar" | "histamine" | "clot", count: number, keyName: string, on: boolean) => {
      return el("div", { class: `slot small${on ? " on" : ""}${count > 0 ? "" : " none"}` }, el("kbd", {}, keyName), el("img", { src: this.thumbs[kind], alt: lootName(kind) }), el("span", { class: "count" }, String(count)));
    };
    this.slots.replaceChildren(...row, pack("sugar", inv.sugar, "F", false), pack("histamine", inv.histamine, "Q", !alt && inv.histamine > 0), pack("clot", inv.clot, "Q", alt && inv.clot > 0));

    const held = heldWeapon({ ...inv, active });
    const attack = byId("btn-attack");
    attack.style.backgroundImage = held.id === "bare" ? "none" : `url(${this.thumbs[held.id]})`;
    attack.setAttribute("aria-label", `Attack with ${WEAPONS[held.id].name}`);
    const c = active === 2 ? null : inv.slots[active];
    const def = WEAPONS[held.id];
    setText(byId("attack-count"), c && def.kind !== "melee" && def.ammo !== null ? String(c.ammo) : held.id === "bare" ? "Hit" : "");
    const kind = alt ? "clot" : "histamine";
    const throwBtn = byId("btn-throw");
    throwBtn.style.backgroundImage = `url(${this.thumbs[kind]})`;
    throwBtn.setAttribute("aria-label", `Throw ${THROWABLES[kind].name}`);
    setText(byId("throw-count"), String(inv[kind]));
    show(throwBtn, inv.histamine + inv.clot > 0);
    byId("btn-heal").style.backgroundImage = `url(${this.thumbs.sugar})`;
    setText(byId("heal-count"), String(inv.sugar));
    byId("btn-heal").classList.toggle("none", inv.sugar === 0);
    show(byId("btn-swap"), inv.slots.some((x) => x !== null));
  }

  team(rows: MateRow[]): void {
    const key = JSON.stringify(rows.map((r) => [r.id, r.name, Math.round(r.health * 25), r.state]));
    if (key === this.mateKey) return;
    this.mateKey = key;
    this.mates.replaceChildren(
      ...rows.map((r) => {
        const bar = el("i", {});
        bar.style.transform = `scaleX(${r.state === "alive" ? r.health : 0})`;
        return el("li", { class: r.state }, el("span", { class: "name" }, r.name), r.state === "alive" ? el("span", { class: "bar" }, bar) : el("span", { class: "state" }, r.state === "spore" ? "Spore" : "Dead"));
      }),
    );
  }

  setPrompt(text: string | null): void {
    show(this.prompt, text !== null);
    if (text !== null) setText(this.promptText, text);
  }
  setDanger(title: string | null, tip = ""): void {
    show(this.danger, title !== null);
    if (title === null) return;
    setText(this.danger.firstElementChild as HTMLElement, title);
    setText(this.danger.lastElementChild as HTMLElement, tip);
  }
  aim(on: boolean): void {
    this.cross.classList.toggle("on", on);
  }
  marker(): void {
    this.cross.classList.remove("hit");
    void this.cross.offsetWidth;
    this.cross.classList.add("hit");
  }
  hurt(amount: number): void {
    this.hurtFlash.style.setProperty("--k", String(Math.min(1, 0.35 + amount / 40)));
    this.hurtFlash.classList.remove("on");
    void this.hurtFlash.offsetWidth;
    this.hurtFlash.classList.add("on");
  }

  message(text: string, seconds = 2.6): void {
    setText(this.banner, text);
    show(this.banner, true);
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => show(this.banner, false), seconds * 1000);
  }
  patientSays(text: string): void {
    setText(this.say, `“${text}”`);
    show(this.say, true);
    clearTimeout(this.sayTimer);
    this.sayTimer = window.setTimeout(() => show(this.say, false), 3800);
  }
  kill(killer: string | null, victim: string, how: DeathCause, mine: boolean): void {
    const line = el("li", { class: mine ? "mine" : "" });
    if (killer !== null) {
      const icon = how in this.thumbs && how !== "bare" ? el("img", { src: this.thumbs[how as LootKind], alt: "killed" }) : el("span", {}, how === "trait" ? "infected" : "killed");
      line.append(el("b", {}, killer), icon, el("b", {}, victim));
    } else line.append(el("b", {}, victim), el("span", {}, fate(how)));
    this.feed.append(line);
    while (this.feed.children.length > 4) this.feed.firstElementChild?.remove();
    setTimeout(() => line.remove(), 6000);
  }

  /** Damage numbers drift up from where the hit landed. Screen position is in CSS pixels. */
  number(x: number, y: number, amount: number, big: boolean): void {
    if (this.numbers.children.length > 14) this.numbers.firstElementChild?.remove();
    const n = el("span", { class: big ? "big" : "" }, String(amount));
    n.style.left = `${x + (Math.random() - 0.5) * 26}px`;
    n.style.top = `${y}px`;
    n.addEventListener("animationend", () => n.remove());
    this.numbers.append(n);
  }

  /** `final` is false while a teammate can still bring the player back. */
  watching(name: string | null, note: string, final = true): void {
    show(this.watch, name !== null);
    show(byId("watch-leave"), final);
    if (name === null) return;
    setText(byId("watch-note"), note);
    setText(byId("watch-name"), `Watching ${name}`);
  }
}
