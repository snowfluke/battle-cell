import type { RoomMsg, Standing } from "../../shared/protocol.ts";
import { GERM_TEXT, GERMS, MODES, SLOTS, type Mode } from "../../shared/rules.ts";
import { TINTS } from "../render/germ-view.ts";
import type { Settings } from "../settings.ts";
import { button, byId, choice, el, ordinal, setText, show } from "./dom.ts";

const TINT_NAMES = ["Green", "Orange", "Blue", "Violet", "Yellow", "Pink"];
const MODE_OPTIONS: { value: Mode; text: string }[] = [
  { value: "solo", text: "Solo" }, { value: "duo", text: "Duo" }, { value: "squad", text: "Squad of 4" },
];

export interface MenuActions {
  changed(): void;
  play(o: { code: string | null; private: boolean }): void;
  settings(): void;
}

/** The start screen: one strip of choices under the picture. */
export class Menu {
  private readonly root = byId("menu");

  constructor(settings: Settings, invited: string | null, act: MenuActions) {
    const strip = byId<HTMLFormElement>("strip");
    const name = el("input", { id: "name", type: "text", maxlength: "16", autocomplete: "nickname", spellcheck: "false", enterkeyhint: "done" });
    name.value = settings.name;
    name.addEventListener("input", () => {
      settings.name = name.value;
      act.changed();
    });
    const about = el("p", { id: "about" });
    const describe = () => {
      const g = GERM_TEXT[settings.germ];
      about.replaceChildren(el("b", {}, g.trait), ` ${g.does} ${g.also}`);
    };
    describe();
    const germ = choice("Disease", GERMS.map((g) => ({ value: g, text: GERM_TEXT[g].name })), settings.germ, (g) => {
      settings.germ = g;
      describe();
      act.changed();
    });
    const tint = choice("Colour", TINTS.map((_, i) => ({ value: String(i), text: "" })), String(settings.tint), (v) => {
      settings.tint = Number(v);
      act.changed();
    });
    tint.root.classList.add("tints");
    tint.root.querySelectorAll("button").forEach((b, i) => {
      b.setAttribute("aria-label", TINT_NAMES[i]);
      b.style.setProperty("--tint", TINTS[i]);
    });
    const mode = choice("Team size", MODE_OPTIONS, settings.mode, (m) => {
      settings.mode = m;
      act.changed();
    });

    const code = el("input", { id: "code", type: "text", maxlength: "4", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", enterkeyhint: "go" });
    const join = () => {
      if (/^[A-Za-z]{4}$/.test(code.value)) act.play({ code: code.value.toUpperCase(), private: false });
      else {
        code.setCustomValidity("A room code has 4 letters");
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
          button(`Join room ${invited}`, () => act.play({ code: invited, private: false }), { class: "primary" }),
          button("Play without friends", () => act.play({ code: null, private: false })),
        ]
      : [
          button("Play", () => act.play({ code: null, private: false }), { class: "primary" }),
          button("Play with friends", () => act.play({ code: null, private: true })),
        ];
    strip.append(
      el("div", { class: "group" }, el("div", { class: "field" }, el("label", { class: "label", for: "name" }, "Name"), name), tint.root, mode.root),
      el("div", { class: "group germs" }, germ.root, about),
      el("div", { class: "group go" }, ...go, invited ? null : el("div", { class: "join" }, el("label", { class: "label", for: "code" }, "Room code"), code, button("Join", join))),
    );
    strip.addEventListener("submit", (e) => e.preventDefault());
    this.root.append(button("Settings", () => act.settings(), { class: "corner" }));
  }
  visible(on: boolean): void {
    show(this.root, on);
  }
}

export interface LobbyActions {
  start(): void;
  leave(): void;
  team(n: number): void;
  setup(mode: Mode): void;
  invite(): void;
}

/** The room before a match. */
export class LobbyView {
  private readonly root = byId("lobby");
  private readonly countdown = el("p", { class: "countdown", role: "timer" });
  private endsAt: number | null = null;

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
    const parts: (Node | null)[] = [
      el("h2", {}, `Room ${room.code}`),
      el("p", { class: "count" }, `${room.players.length} of ${SLOTS} places taken. Bots fill the rest.`),
      button("Invite friends", () => act.invite(), { class: "invite" }),
    ];
    if (room.private && host) {
      parts.push(
        choice("Team size", MODE_OPTIONS, room.mode, (m) => act.setup(m)).root,
      );
    }
    parts.push(size === 1 ? this.names(room) : this.teams(room, size));
    if (this.endsAt !== null) parts.push(this.countdown);
    parts.push(
      el(
        "div",
        { class: "row" },
        host ? button("Start now", () => act.start(), { class: "primary" }) : el("p", { class: "wait" }, this.endsAt === null ? `Waiting for ${hostName} to start` : ""),
        button("Leave", () => act.leave()),
      ),
    );
    this.root.replaceChildren(...parts.filter((p) => p !== null));
    this.tick();
  }

  private names(room: RoomMsg): HTMLElement {
    return el("ul", { class: "names" }, ...room.players.map((p) => this.person(p, room)));
  }
  private person(p: RoomMsg["players"][number], room: RoomMsg): HTMLElement {
    const li = el("li", { class: p.id === room.you ? "you" : "" }, el("i", {}), el("span", {}, p.name));
    li.style.setProperty("--tint", TINTS[p.tint]);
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
        { class: "team" },
        el("h3", {}, `Team ${team + 1}`),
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
    const top = standings.slice(0, 5);
    if (mine && !top.includes(mine)) top.push(mine);
    const winner = standings[0]?.members.map((m) => m.name).join(", ") ?? "";
    this.root.replaceChildren(
      el("h2", {}, mine ? (mine.place === 1 ? "The body is yours" : `You came ${ordinal(mine.place)}`) : `${winner} won`),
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
            el("span", { class: "k" }, `${kills === 1 ? "1 kill" : `${kills} kills`}, ${infected} infected`),
          );
        }),
      ),
      this.next,
      el("div", { class: "row" }, button("Leave", () => this.act.leave())),
    );
  }
}

const KEYS_HELP: [string, string][] = [
  ["W A S D", "Move. Push into anything tall to climb it"], ["Mouse", "Aim. Left button attacks, right button throws"], ["Space", "Jump, or drop from the mosquito"],
  ["Shift", "Dash"], ["R", "Use your trait"], ["E", "Hold to infect a cell, feed, wake a spore or swap weapon"], ["F", "Eat sugar to heal"], ["1 2 3, wheel", "Change weapon"], ["Q, T", "Throw, change throwable"],
  ["Z", "Mark a spot for your team"], ["M", "Large map"],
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
    const leave = button("Leave match", () => {
      this.root.close();
      act.leave();
    }, { id: "set-leave" });
    this.root.append(
      el("h2", {}, "Settings"),
      range("Volume", "volume", "0", "1"),
      range("Look speed", "look", "0.3", "2.5"),
      graphics.root,
      ...(touch ? [] : [el("dl", {}, ...KEYS_HELP.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]))]),
      el("div", { class: "row" }, button("Done", () => this.root.close(), { class: "primary" }), leave),
    );
  }
  open(inMatch: boolean): void {
    show(byId("set-leave"), inMatch);
    if (!this.root.open) this.root.showModal();
  }
}
