import { CODE_LENGTH, ROOM_CODE, type RoomMsg, type Standing } from "../../shared/protocol.ts";
import { GERM, GERM_TEXT, GERMS, MODES, SLOTS, type Germ, type Mode } from "../../shared/rules.ts";
import type { Settings } from "../settings.ts";
import type { Actor } from "../stage.ts";
import type { Side } from "../state.ts";
import { TINTS } from "../tints.ts";
import { button, byId, choice, el, ordinal, setText, show } from "./dom.ts";
import { ICON, TRAIT_ICON, icon } from "./icons.ts";
import { unit } from "./markers.ts";

/**
 * Start screen, lobby and results are one stage. The germs on it are real; each stands where an element of the page is, so all of them can be
 * pressed, reached with the keyboard and read aloud.
 */

/** Numbers of the actors: the own germ is 0 on every screen, so it stays where it is from one to the next. */
const ID = { own: 0, row: 1, mates: 10, others: 100 };
const MODE_TEXT: Record<Mode, string> = { solo: "Solo", duo: "Duo", squad: "Squad" };
const MODE_LIST: readonly Mode[] = ["solo", "duo", "squad"];

/** A germ in the middle of an element. */
function stand(e: Element, a: Pick<Actor, "id" | "germ" | "tint" | "side"> & Partial<Actor>): Actor | null {
  const r = e.getBoundingClientRect();
  if (r.width === 0) return null;
  return { rim: 0.6, ...a, x: r.left + r.width / 2, y: r.top + r.height / 2, r: Math.min(r.width, r.height) / 2 };
}
const present = (list: (Actor | null)[]): Actor[] => list.filter((a) => a !== null);

/** Something round to press: a drawing, and its word. */
function blob(name: string, word: string, d: string | null, onClick: () => void): HTMLButtonElement {
  const b = el("button", { type: "button", class: `cell ${name}` }, d ? icon(d) : null, el("span", {}, word));
  b.addEventListener("click", onClick);
  return b;
}

/** The six diseases in a row, their colours, and what the picked one does. */
class Picker {
  readonly about: HTMLElement;
  readonly tints: HTMLElement;
  readonly row: HTMLElement;
  private readonly germs: HTMLButtonElement[];
  private readonly colours: HTMLButtonElement[];

  constructor(public germ: Germ, public tint: number, onPick: (germ: Germ, tint: number) => void) {
    const pick = (g: Germ, i: number) => {
      this.set(g, i);
      onPick(g, i);
    };
    this.germs = GERMS.map((g) => {
      const b = el("button", { type: "button", role: "radio", "aria-label": GERM[g].name }, el("span", {}, GERM[g].name));
      b.addEventListener("click", () => pick(g, this.tint));
      return b;
    });
    this.row = el("div", { class: "row", role: "radiogroup", "aria-label": "Disease" }, ...this.germs);
    this.colours = TINTS[germ].map((_, i) => {
      const b = el("button", { type: "button", role: "radio", "aria-label": `Colour ${i + 1}` });
      b.addEventListener("click", () => pick(this.germ, i));
      return b;
    });
    this.tints = el("div", { class: "tints", role: "radiogroup", "aria-label": "Colour" }, ...this.colours);
    // All six lie on the same spot and only the picked one shows, so nothing moves when another is picked.
    this.about = el("div", { class: "about" }, ...GERMS.map((g) => el("div", {}, el("h2", {}, GERM[g].name), el("p", {}, icon(ICON.attack), GERM_TEXT[g].attack), el("p", {}, icon(TRAIT_ICON[g]), GERM_TEXT[g].trait))));
    // Left and right go through them, as with any row of choices.
    for (const list of [this.germs, this.colours]) list.forEach((b, i) => b.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (step === 0) return;
      const next = list[(i + step + list.length) % list.length];
      next.focus();
      next.click();
    }));
    this.set(germ, tint);
  }
  set(g: Germ, i: number): void {
    this.germ = g;
    this.tint = i;
    this.germs.forEach((b, k) => {
      b.setAttribute("aria-checked", String(GERMS[k] === g));
      b.tabIndex = GERMS[k] === g ? 0 : -1;
    });
    [...this.about.children].forEach((e, k) => e.classList.toggle("on", GERMS[k] === g));
    // Each germ has its own six colours.
    this.colours.forEach((b, k) => {
      b.setAttribute("aria-checked", String(k === i));
      b.tabIndex = k === i ? 0 : -1;
      b.style.setProperty("--tint", TINTS[g][k][0]);
      b.style.setProperty("--accent", TINTS[g][k][1]);
    });
  }
  /** To the next or the previous one, for a swipe across the germ. */
  turn(step: number): void {
    this.germs[(GERMS.indexOf(this.germ) + step + GERMS.length) % GERMS.length].click();
  }
  cast(): Actor[] {
    return present(this.germs.map((b, k) => stand(b, { id: ID.row + k, germ: GERMS[k], tint: GERMS[k] === this.germ ? this.tint : 0, side: "me", rim: GERMS[k] === this.germ ? 0.9 : 0.06 })));
  }
}

/** How many play together, as one button that goes through the three. */
class TeamSize {
  readonly root: HTMLButtonElement;
  private readonly word = el("span", {});
  private readonly dots = el("i", { class: "heads", "aria-hidden": "true" });
  constructor(public mode: Mode, onPick: (m: Mode) => void) {
    this.root = el("button", { type: "button", class: "cell size" }, this.dots, this.word);
    this.root.addEventListener("click", () => {
      this.set(MODE_LIST[(MODE_LIST.indexOf(this.mode) + 1) % MODE_LIST.length]);
      onPick(this.mode);
    });
    this.set(mode);
  }
  set(m: Mode): void {
    this.mode = m;
    setText(this.word, MODE_TEXT[m]);
    this.dots.replaceChildren(...Array.from({ length: MODES[m] }, () => icon(ICON.germ)));
    this.root.setAttribute("aria-label", `Team size: ${MODE_TEXT[m]}`);
  }
}

/** Swiping across the large germ goes on to the next one; a tap is something else. */
function swipes(e: HTMLElement, turn: (step: number) => void, tap: () => void): void {
  let from: number | null = null;
  e.addEventListener("pointerdown", (p) => (from = p.clientX));
  e.addEventListener("click", (p) => {
    const by = from === null ? 0 : p.clientX - from;
    from = null;
    if (Math.abs(by) > 40) turn(by < 0 ? 1 : -1);
    else tap();
  });
}

export interface MenuActions {
  changed(): void;
  play(o: { code: string | null; private: boolean }): void;
  settings(): void;
}

export class Menu {
  private readonly root = byId("menu");
  private readonly picker: Picker;
  private readonly hero = el("button", { type: "button", class: "hero", "aria-label": "Next disease" });
  private readonly mates = [0, 1, 2].map((i) => el("i", { class: `mate m${i}`, "aria-hidden": "true" }));
  private readonly code: HTMLInputElement;

  constructor(private readonly settings: Settings, invited: string | null, act: MenuActions) {
    this.picker = new Picker(settings.germ, settings.tint, (germ, tint) => {
      Object.assign(settings, { germ, tint });
      act.changed();
    });
    swipes(this.hero, (step) => this.picker.turn(step), () => this.picker.turn(1));

    const name = el("input", { id: "name", class: "tag", type: "text", maxlength: "16", autocomplete: "nickname", spellcheck: "false", enterkeyhint: "done", "aria-label": "Your name", placeholder: "Your name" });
    name.value = settings.name;
    name.addEventListener("input", () => {
      settings.name = name.value;
      act.changed();
    });
    name.addEventListener("keydown", (e) => e.key === "Enter" && name.blur());

    const size = new TeamSize(settings.mode, (m) => {
      settings.mode = m;
      act.changed();
    });
    const together = (on: boolean) => this.root.classList.toggle("together", on);
    window.addEventListener("keydown", (e) => e.key === "Escape" && !this.root.hidden && together(false));
    const friends = blob("side", "Friends", ICON.friends, () => {
      together(true);
      this.code.focus({ preventScroll: true });
    });
    this.root.classList.toggle("invited", invited !== null);

    // Five bubbles. A real field lies over them and takes what is typed or pasted; the fifth letter opens the door.
    const bubbles = Array.from({ length: CODE_LENGTH }, () => el("i", {}));
    this.code = el("input", { id: "code", type: "text", maxlength: String(CODE_LENGTH), autocomplete: "off", autocapitalize: "characters", spellcheck: "false", enterkeyhint: "go", "aria-label": `Room code, ${CODE_LENGTH} letters` });
    this.code.addEventListener("input", () => {
      const text = this.code.value.toUpperCase();
      bubbles.forEach((b, i) => setText(b, text[i] ?? ""));
      if (!ROOM_CODE.test(text)) return;
      act.play({ code: text, private: false });
      this.code.value = "";
      for (const b of bubbles) setText(b, "");
    });
    const door = el("div", { class: "door" }, el("h2", {}, "Room code"), el("div", { class: "bubbles" }, ...bubbles, this.code));

    this.root.append(
      el("h1", { class: "logo" }, "Battle Cell"), blob("corner", "Settings", ICON.gear, () => act.settings()),
      ...this.mates, this.hero, name, this.picker.about, this.picker.tints, this.picker.row, door,
      el("div", { class: "keys alone" }, size.root, friends, blob("go", "Play", null, () => act.play({ code: null, private: false }))),
      el("div", { class: "keys guest-of" }, blob("side", "Alone", ICON.back, () => this.uninvite()), blob("go", "Join", null, () => act.play({ code: invited, private: false }))),
      el("div", { class: "keys with" }, blob("side", "Back", ICON.back, () => together(false)), blob("go", "New room", null, () => act.play({ code: null, private: true }))),
    );
  }
  /** The link has been used, or leads nowhere, or is not wanted. */
  uninvite(): void {
    this.root.classList.remove("invited");
  }
  visible(on: boolean): void {
    // The lobby has a picker too.
    if (on) this.picker.set(this.settings.germ, this.settings.tint);
    this.root.classList.remove("together");
    show(this.root, on);
  }
  cast(): Actor[] {
    const { germ, tint, mode } = this.settings;
    const own = stand(this.hero, { id: ID.own, germ, tint, side: "me", performs: true });
    // Whoever picks a team sees how many that are.
    const mates = this.mates.slice(0, MODES[mode] - 1).map((e, i) => stand(e, { id: ID.mates + i, germ: GERMS[(GERMS.indexOf(germ) + 1 + i * 2) % GERMS.length], tint: i + 1, side: "mate", rim: 0.9, swims: true }));
    return present([own, ...mates, ...this.picker.cast()]);
  }
}

// ---------- Lobby ----------

export interface LobbyActions {
  start(): void;
  leave(): void;
  team(n: number): void;
  setup(mode: Mode): void;
  invite(): void;
  germ(g: Germ, tint: number): void;
}
type Player = RoomMsg["players"][number];
interface Spot {
  x: number;
  y: number;
}
/** Pixels that a name takes under its germ. */
const NAME = 20;
const box = (at: Spot, wide: number) => `left:${at.x}px;top:${at.y}px;width:calc(${wide}*var(--h));height:calc(${wide}*var(--h))`;

/** The same place, and whoever else is coming swims in. */
export class LobbyView {
  private readonly root = byId("lobby");
  private readonly count = el("p", { class: "count", role: "timer" });
  private readonly code = el("p", { class: "code" });
  private readonly hero = el("button", { type: "button", class: "hero", "aria-label": "Change your disease" });
  private readonly name = el("p", { class: "tag" });
  private readonly mates = [0, 1, 2].map((i) => el("p", { class: `mate m${i}` }, el("span", {})));
  private readonly invite: HTMLButtonElement;
  private readonly crowd = el("div", { class: "crowd" });
  private readonly start: HTMLButtonElement;
  private readonly wait = el("p", { class: "wait" });
  private readonly size: TeamSize;
  private readonly picker: Picker;
  private room: RoomMsg | null = null;
  private endsAt: number | null = null;
  private second = -1;
  /** Which actor stands in which element. */
  private standing: { e: Element; p: Player; side: Side }[] = [];
  onSecond: (left: number) => void = () => {};

  constructor(act: LobbyActions) {
    this.invite = blob("invite", "Invite", ICON.plus, () => act.invite());
    this.start = blob("go", "Start", null, () => act.start());
    this.size = new TeamSize("solo", (m) => act.setup(m));
    this.picker = new Picker("virus", 0, (g, tint) => act.germ(g, tint));
    swipes(this.hero, (step) => this.picker.turn(step), () => this.root.classList.toggle("picking"));
    this.root.append(
      blob("corner back", "Leave", ICON.back, () => act.leave()), this.code, this.count, this.crowd, ...this.mates, this.invite, this.hero, this.name, this.picker.tints, this.picker.row,
      el("div", { class: "keys" }, this.size.root, this.wait, this.start),
    );
    this.crowd.addEventListener("click", (e) => {
      const team = (e.target as HTMLElement).closest<HTMLElement>("[data-team]")?.dataset.team;
      if (team !== undefined) act.team(Number(team));
    });
    setInterval(() => this.tick(), 100);
    window.addEventListener("resize", () => this.room && this.place(this.room));
  }
  visible(on: boolean): void {
    if (on && this.root.hidden) this.root.classList.remove("picking");
    show(this.root, on);
  }
  get shown(): boolean {
    return !this.root.hidden;
  }
  private tick(): void {
    show(this.count, this.endsAt !== null);
    if (this.endsAt === null || this.root.hidden) return;
    const left = Math.max(0, Math.ceil((this.endsAt - performance.now()) / 1000));
    if (left === this.second) return;
    this.second = left;
    setText(this.count, String(left));
    this.count.classList.toggle("soon", left <= 5);
    if (left <= 5) this.count.animate([{ transform: "translateX(-50%) scale(1.45)" }, { transform: "translateX(-50%) scale(1)" }], { duration: 320, easing: "cubic-bezier(.16,1,.3,1)" });
    this.onSecond(left);
  }

  render(room: RoomMsg): void {
    this.room = room;
    const host = room.you === room.host;
    this.endsAt = room.endsIn === null ? null : performance.now() + room.endsIn * 1000;
    const me = room.players.find((p) => p.id === room.you);
    if (me) this.picker.set(me.germ, me.tint);
    setText(this.name, me?.name ?? "");
    setText(this.code, room.private ? room.code : "");
    this.size.set(room.mode);
    show(this.size.root, room.private && host);
    show(this.start, host);
    show(this.wait, !host && this.endsAt === null);
    setText(this.wait, `Waiting for ${room.players.find((p) => p.id === room.host)?.name ?? "the host"}`);
    // The countdown first, so that nobody is put where it will be.
    this.tick();
    this.place(room);
  }

  /** Everyone gets a fixed place, the nearest to the middle first, so nobody jumps when somebody comes. */
  private place(room: RoomMsg): void {
    const me = room.players.find((p) => p.id === room.you);
    const size = MODES[room.mode];
    const mine = room.players.filter((p) => p !== me && size > 1 && p.team === me?.team);
    this.standing = me ? [{ e: this.hero, p: me, side: "me" }] : [];
    this.mates.forEach((e, i) => {
      setText(e.firstElementChild as HTMLElement, mine[i]?.name ?? "");
      if (mine[i]) this.standing.push({ e, p: mine[i], side: "mate" });
    });
    // Friends go to the first free place beside the own germ. In a full team they still get into the room.
    this.invite.className = `cell invite m${Math.min(2, mine.length)}`;
    show(this.invite, room.players.length < SLOTS && mine.length < Math.max(1, size - 1));

    const others = room.players.filter((p) => p !== me && !mine.includes(p));
    if (size === 1) {
      const { spots, wide } = this.spots(others.length, others.length > 7 ? 13 : 19);
      this.crowd.replaceChildren(...others.map((p, i) => this.guest(p, spots[i], wide * 0.68)));
      return;
    }
    // Teams float in one bubble each. One more bubble is empty, for whoever would rather start a team.
    const teams = [...new Set(others.map((p) => p.team))].sort((a, b) => a - b);
    const free = Array.from({ length: SLOTS / size }, (_, i) => i).find((t) => !room.players.some((p) => p.team === t));
    const all = [...teams, ...(free !== undefined && mine.length > 0 ? [free] : [])];
    const { spots, wide } = this.spots(all.length, size === 2 ? 26 : 30);
    this.crowd.replaceChildren(...all.map((t, i) => this.bubble(t, others.filter((p) => p.team === t), size, spots[i], wide * 0.84)));
  }
  private guest(p: Player, at: Spot, wide: number): HTMLElement {
    const e = el("p", { class: "guest" }, el("span", {}, p.name));
    e.style.cssText = box(at, wide);
    this.standing.push({ e, p, side: "foe" });
    return e;
  }
  /** A free place in it is a ring with a plus, as with the invitation: press the bubble and swim in. */
  private bubble(team: number, members: Player[], size: number, at: Spot, wide: number): HTMLElement {
    const places = Array.from({ length: size }, (_, i) => el("i", { class: `in i${i} of${size}` }, i === members.length ? icon(ICON.plus) : null));
    members.forEach((p, i) => this.standing.push({ e: places[i], p, side: "foe" }));
    // In a small bubble there is room for one name. Which friend is in which is read aloud in full.
    const shown = members.slice(0, wide > 20 ? 2 : 1);
    const rest = members.length - shown.length;
    const names = shown.map((p, i) => el("span", {}, el("em", {}, p.name), i === shown.length - 1 && rest > 0 ? ` +${rest}` : null));
    const b = el("button", { type: "button", class: "bubble", "data-team": String(team), "aria-label": members.length > 0 ? `Join ${members.map((p) => p.name).join(", ")}` : "New team" }, ...places, el("div", {}, ...names));
    b.disabled = members.length >= size;
    b.style.cssText = box(at, wide);
    return b;
  }
  /** Middles of round places, all over the free part of the screen, nearest to the own germ first. On a small screen with many people they get smaller. */
  private spots(count: number, wide: number): { spots: Spot[]; wide: number } {
    const own = this.hero.getBoundingClientRect();
    const middle = { x: innerWidth / 2, y: own.top + own.height / 2 };
    const mates = this.mates.filter((e) => e.textContent).flatMap((e) => [e, e.firstElementChild]);
    const keep = [this.hero, this.name, this.invite, ...mates, this.code, this.root.querySelector(".back"), this.root.querySelector(".keys"), this.count].flatMap((e) => (e ? [e.getBoundingClientRect()] : [])).filter((r) => r.width > 0);
    const step = wide * unit();
    const r = step / 2;
    const spots: Spot[] = [];
    for (let row = 0; row * step * 0.9 < innerHeight; row++) for (let col = -20; col <= 20; col++) {
      const x = middle.x + (col + (row % 2 ? 0.5 : 0)) * step;
      const y = step * 0.62 + row * step * 0.9;
      if (x < r || x > innerWidth - r || y > innerHeight - r) continue;
      if (keep.some((k) => x + r * 0.85 > k.left && x - r * 0.85 < k.right && y + r * 0.85 + NAME > k.top && y - r * 0.85 < k.bottom)) continue;
      spots.push({ x, y });
    }
    if (spots.length < count && wide > 5) return this.spots(count, wide * 0.86);
    return { spots: spots.sort((a, b) => Math.hypot(a.x - middle.x, a.y - middle.y) - Math.hypot(b.x - middle.x, b.y - middle.y)), wide };
  }

  cast(): Actor[] {
    // While one picks a disease the others make room for it.
    const picking = this.root.classList.contains("picking");
    const people = this.standing.filter((s) => !picking || s.side !== "foe").map(({ e, p, side }) => stand(e, { id: side === "me" ? ID.own : ID.others + p.id, germ: p.germ, tint: p.tint, side, rim: side === "me" ? 0.6 : 0.8, swims: true }));
    return present([...people, ...this.picker.cast()]);
  }
}

// ---------- Results ----------

/** The best three on their blood cells, how far one got, and the next match. */
export class ResultsView {
  private readonly root = byId("results");
  private readonly place = el("h1", { class: "place" });
  private readonly steps = [1, 2, 3].map((n) => el("p", { class: `step s${n}` }));
  private readonly own = el("p", { class: "step own" }, "You");
  private readonly tally = el("p", { class: "tally" });
  private readonly again: HTMLButtonElement;
  private cast_: { e: Element; a: Pick<Actor, "id" | "germ" | "tint" | "side"> }[] = [];
  private endsAt = 0;
  private seconds = 1;

  constructor(act: { leave(): void; again(): void }) {
    this.again = blob("go", "Again", null, () => {
      this.again.classList.add("done");
      act.again();
    });
    this.root.append(this.place, ...this.steps, this.own, this.tally, blob("corner back", "Leave", ICON.back, () => act.leave()), el("div", { class: "keys" }, this.again));
    setInterval(() => {
      if (!this.root.hidden) this.again.style.setProperty("--p", String(Math.max(0, (this.endsAt - performance.now()) / 1000 / this.seconds)));
    }, 100);
  }
  visible(on: boolean): void {
    show(this.root, on);
  }
  get shown(): boolean {
    return !this.root.hidden;
  }
  endsIn(seconds: number): void {
    this.endsAt = performance.now() + seconds * 1000;
    this.seconds = Math.max(1, seconds);
  }
  /** `tintOf`: the colour somebody had in the match. */
  render(standings: Standing[], me: number | null, tintOf: (id: number) => number): void {
    this.again.classList.remove("done");
    const mine = standings.find((s) => s.members.some((m) => m.id === me));
    const myself = mine?.members.find((m) => m.id === me);
    setText(this.place, mine ? (mine.place === 1 ? "You won" : ordinal(mine.place)) : "The end");
    this.cast_ = [];
    const actor = (m: Standing["members"][number], s: Standing): Pick<Actor, "id" | "germ" | "tint" | "side"> => ({ id: m.id === me ? ID.own : ID.others + m.id, germ: m.germ, tint: tintOf(m.id), side: m.id === me ? "me" : s === mine ? "mate" : "foe" });
    // Of a team, whoever did most stands on the cell. The others are named with them.
    this.steps.forEach((e, i) => {
      const s = standings[i];
      const best = s?.members.toSorted((a, b) => Number(b.id === me) - Number(a.id === me) || b.kills - a.kills)[0];
      setText(e, s ? s.members.map((m) => m.name).join(", ") : "");
      e.classList.toggle("you", s !== undefined && s === mine);
      if (s && best) this.cast_.push({ e, a: actor(best, s) });
    });
    const below = mine !== undefined && standings.indexOf(mine) > 2;
    show(this.own, below);
    if (below && mine && myself) this.cast_.push({ e: this.own, a: actor(myself, mine) });
    const n = (count: number, one: string, many: string) => [el("b", {}, String(count)), count === 1 ? one : many];
    this.tally.replaceChildren(...(myself ? [...n(myself.kills, " kill", " kills"), ...n(myself.infected, " cell", " cells")] : []));
  }
  cast(): Actor[] {
    return present(this.cast_.map(({ e, a }) => stand(e, { ...a, rim: a.side === "me" ? 0.6 : 0.4, stands: e !== this.own, performs: e === this.steps[0] })));
  }
}

// ---------- Settings ----------

const KEYS_HELP: [string, string][] = [["W A S D", "Swim"], ["Mouse", "Look"], ["F", "Go in, get out"], ["Left button", "Attack"], ["E", "Trait"], ["Shift", "Dash"], ["Space, C", "Up, down"], ["M", "Map"], ["Z", "Mark a spot"]];
export class SettingsView {
  private readonly root = byId<HTMLDialogElement>("settings");
  private readonly leave: HTMLButtonElement;
  constructor(settings: Settings, touch: boolean, act: { changed(): void; leave(): void }) {
    const range = (label: string, key: "volume" | "look", min: string, max: string) => {
      const input = el("input", { type: "range", min, max, step: "0.05", id: `set-${key}` });
      input.value = String(settings[key]);
      input.addEventListener("input", () => {
        settings[key] = Number(input.value);
        act.changed();
      });
      return el("div", { class: "field" }, el("label", { for: `set-${key}` }, label), input);
    };
    const pick = <T extends string>(label: string, options: readonly { value: T; text: string }[], value: T, set: (v: T) => void) => choice(label, options, value, (v) => {
      set(v);
      act.changed();
    }).root;
    const onOff = [{ value: "on", text: "On" }, { value: "off", text: "Off" }] as const;
    this.leave = button("Leave match", () => {
      this.root.close();
      act.leave();
    }, { class: "word" });
    this.root.replaceChildren(
      el("div", { class: "fields" },
        range("Volume", "volume", "0", "1"),
        range("Look speed", "look", "0.3", "2.5"),
        pick("Graphics", [{ value: "auto", text: "Auto" }, { value: "low", text: "Low" }, { value: "high", text: "High" }] as const, settings.graphics, (g) => (settings.graphics = g)),
        pick("Turn the view for me", onOff, settings.turns ? "on" : "off", (v) => (settings.turns = v === "on")),
        // Only thumbs get this: with a mouse, attacking is the player's own job.
        touch ? pick("Attack for me", onOff, settings.auto ? "on" : "off", (v) => (settings.auto = v === "on")) : null,
      ),
      touch ? el("span", {}) : el("dl", {}, ...KEYS_HELP.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
      el("div", { class: "keys" }, this.leave, blob("go", "Done", null, () => this.root.close())),
    );
    // Beside the controls: that puts it away too. Not when a slider is only let go of out there.
    let beside = false;
    this.root.addEventListener("pointerdown", (e) => (beside = e.target === this.root));
    this.root.addEventListener("click", (e) => {
      if (beside && e.target === this.root) this.root.close();
      beside = false;
    });
  }
  open(inMatch: boolean): void {
    show(this.leave, inMatch);
    if (!this.root.open) this.root.showModal();
  }
}
