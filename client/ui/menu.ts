import { CODE_LENGTH, ROOM_CODE, type RoomMsg, type Standing } from "../../shared/protocol.ts";
import { GERM, GERM_TEXT, GERMS, MODES, SLOTS, type Germ, type Mode } from "../../shared/rules.ts";
import type { Settings } from "../settings.ts";
import { button, byId, choice, el, ordinal, setText, show } from "./dom.ts";
import { GERM_ICON, icon } from "./icons.ts";
import { TINTS } from "../tints.ts";

const MODE_OPTIONS: { value: Mode; text: string }[] = [
  { value: "solo", text: "Solo" }, { value: "duo", text: "Duo" }, { value: "squad", text: "Squad of 4" },
];

/** Germ, colour, and in plain words what that germ does. Used by the start screen and by the lobby. */
function germPicker(germ: Germ, tint: number, onPick: (germ: Germ, tint: number) => void): { root: HTMLElement; set(germ: Germ, tint: number): void } {
  let picked = germ;
  let colour = tint;
  const germs = el("div", { class: "germs", role: "radiogroup", "aria-label": "Disease" });
  const germButtons = GERMS.map((g) => {
    const b = button(GERM[g].name, () => {
      set(g, colour);
      onPick(picked, colour);
    }, { role: "radio" });
    b.prepend(icon(GERM_ICON[g]));
    germs.append(b);
    return b;
  });
  const tints = el("div", { class: "tints", role: "radiogroup", "aria-label": "Colour" });
  const tintButtons = TINTS[germ].map((_, i) => {
    const b = button("", () => {
      set(picked, i);
      onPick(picked, colour);
    }, { role: "radio", "aria-label": `Colour ${i + 1}` });
    tints.append(b);
    return b;
  });
  // All six lie on the same spot and only the picked one shows, so the longest sets the height and nothing below ever moves.
  const facts = GERMS.map((g) => {
    const row = (label: string, ...body: (Node | string)[]) => el("div", {}, el("dt", {}, label), el("dd", {}, ...body));
    return el("dl", {},
      row("Attack", el("b", {}, `${GERM[g].attack.name}. `), GERM_TEXT[g].attack),
      row("Trait", el("b", {}, `${GERM[g].trait.name}. `), GERM_TEXT[g].trait),
      row("True size", GERM_TEXT[g].size),
    );
  });
  function set(g: Germ, i: number): void {
    picked = g;
    colour = i;
    germButtons.forEach((b, k) => b.setAttribute("aria-checked", String(GERMS[k] === picked)));
    facts.forEach((f, k) => f.classList.toggle("on", GERMS[k] === picked));
    // Each germ has its own six colours.
    tintButtons.forEach((b, k) => {
      b.setAttribute("aria-checked", String(k === colour));
      b.style.setProperty("--tint", TINTS[picked][k][0]);
      b.style.setProperty("--accent", TINTS[picked][k][1]);
    });
  }
  set(germ, tint);
  return { root: el("div", { class: "pick" }, germs, tints, el("div", { class: "about" }, ...facts)), set };
}

export interface MenuActions {
  changed(): void;
  play(o: { code: string | null; private: boolean }): void;
  settings(): void;
}

/** The start screen: a panel of choices beside the germ in the live picture. */
export class Menu {
  private readonly root = byId("menu");
  private readonly picker: ReturnType<typeof germPicker>;

  constructor(private readonly settings: Settings, invited: string | null, act: MenuActions) {
    const sheet = byId<HTMLFormElement>("strip");
    const picker = this.picker = germPicker(settings.germ, settings.tint, (germ, tint) => {
      settings.germ = germ;
      settings.tint = tint;
      act.changed();
    });

    const name = el("input", { id: "name", type: "text", maxlength: "16", autocomplete: "nickname", spellcheck: "false", enterkeyhint: "done" });
    name.value = settings.name;
    name.addEventListener("input", () => {
      settings.name = name.value;
      act.changed();
    });
    const mode = choice("Team size", MODE_OPTIONS, settings.mode, (m) => {
      settings.mode = m;
      act.changed();
    });

    const code = el("input", { id: "code", type: "text", maxlength: String(CODE_LENGTH), autocomplete: "off", autocapitalize: "characters", spellcheck: "false", enterkeyhint: "go" });
    const join = () => {
      if (ROOM_CODE.test(code.value.toUpperCase())) act.play({ code: code.value.toUpperCase(), private: false });
      else {
        code.setCustomValidity(`A room code has ${CODE_LENGTH} letters`);
        code.reportValidity();
      }
    };
    code.addEventListener("input", () => code.setCustomValidity(""));
    code.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      join();
    });

    const go = invited
      ? [
          button(`Join room ${invited}`, () => act.play({ code: invited, private: false }), { class: "primary big" }),
          button("Play without friends", () => act.play({ code: null, private: false })),
        ]
      : [
          button("Play", () => act.play({ code: null, private: false }), { class: "primary big" }),
          button("Private room for friends", () => act.play({ code: null, private: true })),
        ];
    sheet.replaceChildren(
      el("h1", {}, "Battle Cell"),
      picker.root,
      el(
        "div",
        { class: "go" },
        el("div", { class: "field name" }, el("label", { class: "label", for: "name" }, "Name"), name),
        mode.root,
        ...go,
        invited ? null : el("div", { class: "join" }, el("label", { class: "label", for: "code" }, "Room code"), code, button("Join", join)),
      ),
    );
    this.root.append(button("Settings", () => act.settings(), { class: "corner" }));
    sheet.addEventListener("submit", (e) => e.preventDefault());
  }
  visible(on: boolean): void {
    // The lobby has a picker too.
    if (on) this.picker.set(this.settings.germ, this.settings.tint);
    show(this.root, on);
  }
}

export interface LobbyActions {
  start(): void;
  leave(): void;
  team(n: number): void;
  setup(mode: Mode): void;
  invite(): void;
  germ(g: Germ, tint: number): void;
}

/** The room before a match. */
export class LobbyView {
  private readonly root = byId("lobby");
  private readonly countdown = el("p", { class: "countdown", role: "timer" });
  private endsAt: number | null = null;
  /** Kept from one message to the next: the room is sent again on every change, and the picker must not go away under the finger. */
  private picker: ReturnType<typeof germPicker> | null = null;

  constructor(private readonly act: LobbyActions) {
    setInterval(() => this.tick(), 250);
  }
  visible(on: boolean): void {
    show(this.root, on);
  }

  private tick(): void {
    if (this.endsAt === null || this.root.hidden) return;
    setText(this.countdown, `Starts in ${Math.max(0, Math.ceil((this.endsAt - performance.now()) / 1000))}`);
  }

  render(room: RoomMsg): void {
    const { act } = this;
    const host = room.you === room.host;
    const size = MODES[room.mode];
    this.endsAt = room.endsIn === null ? null : performance.now() + room.endsIn * 1000;
    const hostName = room.players.find((p) => p.id === room.host)?.name ?? "the host";
    const me = room.players.find((p) => p.id === room.you);

    if (me && this.picker) this.picker.set(me.germ, me.tint);
    else this.picker = me ? germPicker(me.germ, me.tint, (g, tint) => act.germ(g, tint)) : null;
    const parts: (Node | null)[] = [
      el("div", { class: "head" }, el("h1", {}, `Room ${room.code}`), button("Invite friends", () => act.invite())),
      el("p", { class: "count" }, `${room.players.length} of ${SLOTS} places taken. Bots fill the rest.`),
      this.picker?.root ?? null,
      room.private && host ? choice("Team size", MODE_OPTIONS, room.mode, (m) => act.setup(m)).root : null,
      size === 1 ? this.names(room) : this.teams(room, size),
      el(
        "div",
        { class: "foot" },
        this.endsAt !== null ? this.countdown : null,
        host ? button("Start now", () => act.start(), { class: "primary big" }) : el("p", { class: "wait" }, this.endsAt === null ? `Waiting for ${hostName} to start` : ""),
        button("Leave", () => act.leave(), { class: "quiet" }),
      ),
    ];
    const scroll = this.root.scrollTop;
    this.root.replaceChildren(...parts.filter((p) => p !== null));
    this.root.scrollTop = scroll;
    this.tick();
  }

  private names(room: RoomMsg): HTMLElement {
    return el("ul", { class: "names" }, ...room.players.map((p) => this.person(p, room)));
  }
  private person(p: RoomMsg["players"][number], room: RoomMsg): HTMLElement {
    const you = p.id === room.you;
    const li = el("li", { class: you ? "you" : "" }, icon(GERM_ICON[p.germ]), el("span", {}, you ? `${p.name} (you)` : p.name));
    li.style.setProperty("--tint", TINTS[p.germ][p.tint]?.[0] ?? "");
    return li;
  }
  private teams(room: RoomMsg, size: number): HTMLElement {
    const used = [...new Set(room.players.map((p) => p.team))].sort((a, b) => a - b);
    const mine = room.players.find((p) => p.id === room.you)?.team;
    const all = SLOTS / size;
    const free = Array.from({ length: all }, (_, i) => i).find((i) => !used.includes(i));
    const alone = room.players.filter((p) => p.team === mine).length === 1;
    const box = (team: number) => {
      const members = room.players.filter((p) => p.team === team);
      const open = size - members.length;
      return el(
        "section",
        { class: team === mine ? "team mine" : "team" },
        el("h3", {}, team === mine ? `Team ${team + 1} (yours)` : `Team ${team + 1}`),
        el("ul", { class: "names" }, ...members.map((p) => this.person(p, room))),
        team !== mine && open > 0 ? button("Join team", () => this.act.team(team)) : null,
      );
    };
    return el("div", { class: "teams" }, ...used.map(box), free !== undefined && !alone ? button("New team", () => this.act.team(free), { class: "new" }) : null);
  }
}

/** Who came where. */
export class ResultsView {
  private readonly root = byId("results");
  private readonly next = el("p", { class: "countdown", role: "timer" });
  private endsAt = 0;

  constructor(private readonly act: { leave(): void }) {
    setInterval(() => {
      if (!this.root.hidden) setText(this.next, `Back to the lobby in ${Math.max(0, Math.ceil((this.endsAt - performance.now()) / 1000))}`);
    }, 250);
  }
  visible(on: boolean): void {
    show(this.root, on);
  }
  endsIn(seconds: number): void {
    this.endsAt = performance.now() + seconds * 1000;
  }
  render(standings: Standing[], me: number | null): void {
    const mine = standings.find((s) => s.members.some((m) => m.id === me));
    // The best three and the own team: that fits on a small phone without scrolling.
    const top = standings.filter((s, i) => i < 3 || s === mine);
    const winner = standings[0]?.members.map((m) => m.name).join(", ") ?? "";
    this.root.replaceChildren(
      el("h1", {}, mine ? (mine.place === 1 ? "The body is yours" : `You came ${ordinal(mine.place)}`) : `${winner} won`),
      el(
        "ol",
        {},
        ...top.map((s) => {
          const kills = s.members.reduce((n, m) => n + m.kills, 0);
          const infected = s.members.reduce((n, m) => n + m.infected, 0);
          return el(
            "li",
            { class: s === mine ? "you" : "" },
            el("b", {}, String(s.place)),
            el("span", { class: "who" }, s.members.map((m) => (m.bot ? `${m.name} (bot)` : m.name)).join(", ")),
            el("span", { class: "k" }, `${kills === 1 ? "1 kill" : `${kills} kills`}, ${infected === 1 ? "1 cell" : `${infected} cells`} infected`),
          );
        }),
      ),
      el("div", { class: "foot" }, this.next, button("Leave", () => this.act.leave())),
    );
  }
}

const KEYS_HELP: [string, string][] = [
  ["W A S D", "Swim where you look"], ["Mouse", "Look around"], ["F", "Do what the button at the bottom says"], ["Left button", "Attack. Hold it, and your germ goes after the target"],
  ["E or right button", "Use your trait"], ["Shift", "Dash"], ["Space, C", "Swim up and down"], ["M", "Body map. Pick an organ to go there, with 1 to 5 or a click"], ["Z", "Mark a spot for your team"],
];
const TOUCH_HELP: [string, string][] = [
  ["Left thumb", "Swim"], ["Right thumb", "Look around"], ["Orange button", "Does what it says"], ["Attack", "Hold it, and your germ goes after the target"], ["Trait, Dash", "Tap them"], ["The small body", "Tap for the map. Tap an organ there to go to it"],
];
export class SettingsView {
  private readonly root = byId<HTMLDialogElement>("settings");
  constructor(settings: Settings, touch: boolean, act: { changed(): void; leave(): void }) {
    const range = (label: string, key: "volume" | "look", min: string, max: string) => {
      const input = el("input", { type: "range", min, max, step: "0.05", id: `set-${key}` });
      input.value = String(settings[key]);
      input.addEventListener("input", () => {
        settings[key] = Number(input.value);
        act.changed();
      });
      return el("div", { class: "field" }, el("label", { class: "label", for: `set-${key}` }, label), input);
    };
    const graphics = choice("Graphics", [{ value: "auto", text: "Auto" }, { value: "low", text: "Low" }, { value: "high", text: "High" }] as const, settings.graphics, (g) => {
      settings.graphics = g;
      act.changed();
    });
    // Only thumbs get this: with a mouse, attacking is the player's own job.
    const auto = choice("Attack the marked target by itself", [{ value: "on", text: "On" }, { value: "off", text: "Off" }] as const, settings.auto ? "on" : "off", (v) => {
      settings.auto = v === "on";
      act.changed();
    });
    const turns = choice("Turn the view by itself", [{ value: "on", text: "On" }, { value: "off", text: "Off" }] as const, settings.turns ? "on" : "off", (v) => {
      settings.turns = v === "on";
      act.changed();
    });
    const leave = button("Leave match", () => {
      this.root.close();
      act.leave();
    }, { id: "set-leave" });
    this.root.replaceChildren(
      el("h2", {}, "Settings"),
      range("Volume", "volume", "0", "1"),
      range("Look speed", "look", "0.3", "2.5"),
      graphics.root,
      turns.root,
      ...(touch ? [auto.root] : []),
      el("h3", {}, "How to play"),
      el("p", {}, "Infect cells to grow stronger. Kill the others, and be the last one alive. When an organ burns, get out of it. Stay away from the white immune cells."),
      el("dl", {}, ...(touch ? TOUCH_HELP : KEYS_HELP).flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
      el("div", { class: "row" }, button("Done", () => this.root.close(), { class: "primary" }), leave),
    );
    // Beside the window: that puts it away too. Not when a slider is only let go of out there.
    let beside = false;
    this.root.addEventListener("pointerdown", (e) => {
      const r = this.root.getBoundingClientRect();
      beside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    });
    this.root.addEventListener("click", () => {
      if (beside) this.root.close();
      beside = false;
    });
  }
  open(inMatch: boolean): void {
    show(byId("set-leave"), inMatch);
    if (!this.root.open) this.root.showModal();
  }
}
