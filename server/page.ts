import { Land, type LandData } from "../shared/land.ts";
import { DT } from "../shared/rules.ts";
import { Connection } from "./connection.ts";
import { Ground } from "./ground.ts";
import { Lobby, OWN } from "./lobby.ts";

/**
 * The server inside of the page, in a thread of its own, for whoever plays alone: see client/alone.ts. What comes in and goes out is what goes over a line
 * otherwise. Besides that there is only `true` for "nobody is looking", which stops the clock, and `false`.
 */
type Word = string | ArrayBuffer | boolean;
const page = self as unknown as { postMessage(m: string | ArrayBuffer, transfer: ArrayBuffer[]): void; onmessage: ((e: MessageEvent<Word>) => void) | null };
/** What comes in before the land is there. Whoever only begins to listen then has missed it. */
const early: Word[] = [];
page.onmessage = ({ data }) => void early.push(data);

async function file(name: string): Promise<Response> {
  const res = await fetch(`/land/${name}`);
  if (!res.ok) throw new Error(`Could not load ${name}: ${res.status}`);
  return res;
}
const [data, grid] = await Promise.all([file("land.json").then((r) => r.json() as Promise<LandData>), file("land.bin").then((r) => r.arrayBuffer())]);
const lobby = new Lobby(new Ground(new Land(data, grid)), OWN);
const connection = new Connection(lobby, { sendText: (text) => page.postMessage(text, []), sendBytes: (bytes) => page.postMessage(bytes, [bytes]), close: () => {} }, { aSecond: Infinity, atOnce: Infinity });
let paused = false;
const take = (m: Word) => {
  if (typeof m === "boolean") paused = m;
  else connection.message(m);
};
early.forEach(take);
page.onmessage = ({ data: m }) => take(m);
setInterval(() => {
  if (!paused) lobby.advance(performance.now());
}, (DT * 1000) / 4);
