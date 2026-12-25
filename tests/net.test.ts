import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { Net } from "../client/net.ts";
import { PROTOCOL, type ClientMsg, type ServerMsg } from "../shared/protocol.ts";

/** A line that does only what the test says. */
class Line {
  static readonly OPEN = 1;
  static all: Line[] = [];
  readyState = 0;
  sent: ClientMsg[] = [];
  onopen = () => {};
  onclose = () => {};
  onmessage: (e: { data: string }) => void = () => {};
  constructor() {
    Line.all.push(this);
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text) as ClientMsg);
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose();
  }
  open(): void {
    this.readyState = 1;
    this.onopen();
  }
  says(m: ServerMsg): void {
    this.onmessage({ data: JSON.stringify(m) });
  }
}
const page = Object.assign(new EventTarget(), { hidden: false });
const look = (away: boolean) => {
  page.hidden = away;
  page.dispatchEvent(new Event("visibilitychange"));
};
const real = { WebSocket: globalThis.WebSocket, document: globalThis.document, location: globalThis.location };
beforeEach(() => {
  jest.useFakeTimers();
  Line.all = [];
  page.hidden = false;
  Object.assign(globalThis, { WebSocket: Line, document: page, location: { href: "https://game.test/?r=KTRWZ", protocol: "https:" } });
});
afterEach(() => {
  jest.useRealTimers();
  Object.assign(globalThis, real);
});
const room = { t: "room", code: "KTRWZ", key: "k1", you: 1, host: 1, private: true, mode: "solo", phase: "lobby", endsIn: null, players: [] } satisfies ServerMsg;
function dial() {
  const told: string[] = [];
  const net = new Net({ t: "join", v: PROTOCOL, name: "Ana", germ: "virus", tint: 0, code: null, mode: "solo", private: true, key: null, touch: true }, {
    message: (m) => void told.push(m.t), snapshot: () => {}, lost: () => void told.push("lost"), closed: (why) => void told.push(`closed: ${why}`),
  });
  return { net, told };
}
const last = () => Line.all[Line.all.length - 1];

test("whoever comes back to the page after the phone has let the line die is in the same room again within seconds", () => {
  const { net, told } = dial();
  last().open();
  last().says(room);
  look(true);
  jest.advanceTimersByTime(60_000);
  look(false);
  // Nothing answers any more, and nothing says so.
  jest.advanceTimersByTime(3000);
  expect(told).toEqual(["room", "lost"]);
  jest.advanceTimersByTime(700);
  expect(Line.all.length).toBe(2);
  last().open();
  expect(last().sent[0]).toMatchObject({ t: "join", code: "KTRWZ", key: "k1" });
  // A line that has survived is left alone.
  last().says(room);
  look(true);
  look(false);
  last().says({ t: "sync", at: 0 });
  jest.advanceTimersByTime(20_000);
  expect(Line.all.length).toBe(2);
  net.close();
});

test("out of sight it does not use up its tries, and goes on when somebody looks", () => {
  const { net, told } = dial();
  last().open();
  last().says(room);
  look(true);
  last().close();
  jest.advanceTimersByTime(600_000);
  expect(Line.all.length).toBe(1);
  look(false);
  expect(Line.all.length).toBe(2);
  expect(told).toEqual(["room", "lost"]);
  net.close();
});

test("it gives up soon when there is no server at all, and says every half minute that it is there when there is one", () => {
  const { told } = dial();
  // A network that swallows everything without a word.
  jest.advanceTimersByTime(40_000);
  expect(Line.all.length).toBe(3);
  expect(told).toEqual(["closed: The server does not answer."]);
  Line.all = [];
  const { net } = dial();
  last().open();
  last().says(room);
  jest.advanceTimersByTime(95_000);
  expect(last().sent.filter((m) => m.t === "sync").length).toBe(3);
  net.close();
  jest.advanceTimersByTime(95_000);
  expect(last().sent.filter((m) => m.t === "sync").length).toBe(3);
});
