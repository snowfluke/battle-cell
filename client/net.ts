import { INPUTS_AT_ONCE, decodeSnapshot, joinInputs, type ClientMsg, type JoinMsg, type ServerMsg, type Snapshot } from "../shared/protocol.ts";

/** Whatever a match is played over: a line to a server, or the server in the page (alone.ts). */
export interface Link {
  send(m: Exclude<ClientMsg, JoinMsg>): void;
  /** `now`: something was pressed, and that does not wait for the next one. */
  sendInput(bytes: ArrayBuffer, now: boolean): void;
  close(): void;
}
export interface LinkHandlers {
  message(m: ServerMsg): void;
  snapshot(s: Snapshot): void;
  /** The line dropped and is being dialled again. */
  lost(): void;
  /** Given up, with a reason worded for the player. */
  closed(reason: string): void;
}
/** Times it dials again: for somebody who was in a room, and for somebody who never got in. */
const RETRIES = { back: 6, first: 2 } as const;
/** Milliseconds a line may take to come about. Some networks swallow it without a word. */
const DIAL = 8000;
/** Milliseconds after which a page that has had nothing to say tells the server that it is still there. */
const SIGN = 30_000;
/** Milliseconds within which a server answers whoever has come back to the page. */
const ANSWER = 3000;

/** One connection to one room. It dials again with the same key if the phone loses signal. */
export class Net implements Link {
  private ws: WebSocket | null = null;
  private tries = 0;
  private done = false;
  private fatal: string | null = null;
  /** Inputs that wait to go out together. */
  private inputs: ArrayBuffer[] = [];
  private spoke = false;
  private readonly signs = setInterval(() => {
    if (!this.spoke) this.send({ t: "sync", at: 0 });
    this.spoke = false;
  }, SIGN);
  private answer: ReturnType<typeof setTimeout> | undefined;
  /** A phone lets the line die while its owner is in another app, sending the link for example, and does not tell anybody. */
  private readonly back = () => {
    if (document.hidden || this.ws?.readyState !== WebSocket.OPEN) return;
    this.send({ t: "sync", at: 0 });
    clearTimeout(this.answer);
    this.answer = setTimeout(() => this.ws?.close(), ANSWER);
  };

  constructor(
    private readonly join: JoinMsg,
    private readonly on: LinkHandlers,
  ) {
    document.addEventListener("visibilitychange", this.back);
    this.dial();
  }

  private dial(): void {
    const url = new URL("ws", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.search = "";
    url.hash = "";
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    const dialled = setTimeout(() => ws.close(), DIAL);
    ws.onopen = () => {
      clearTimeout(dialled);
      ws.send(JSON.stringify(this.join));
    };
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      clearTimeout(this.answer);
      if (typeof e.data !== "string") {
        this.on.snapshot(decodeSnapshot(e.data));
        return;
      }
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.t === "room") {
        this.tries = 0;
        this.join.key = m.key;
        this.join.code = m.code;
      } else if (m.t === "error") {
        this.fatal = m.again === undefined ? m.text : `${m.text} It opens again at ${new Date(m.again).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
        ws.close();
        return;
      }
      this.on.message(m);
    };
    ws.onclose = () => {
      clearTimeout(dialled);
      if (this.done) return;
      if (this.fatal || ++this.tries > (this.join.key ? RETRIES.back : RETRIES.first)) {
        this.close();
        this.on.closed(this.fatal ?? (this.join.key ? "Lost the connection to the server. Check your signal and try again." : "The server does not answer."));
        return;
      }
      if (this.join.key) this.on.lost();
      // Out of sight it waits: nobody plays there, and all tries would be used up before they are back.
      const again = () => {
        if (this.done) return;
        if (document.hidden) document.addEventListener("visibilitychange", again, { once: true });
        else this.dial();
      };
      setTimeout(again, Math.min(4000, 300 * 2 ** this.tries));
    };
  }

  send(m: Exclude<ClientMsg, JoinMsg>): void {
    // Whoever comes back after losing the signal comes back as what they last chose.
    if (m.t === "germ") Object.assign(this.join, { germ: m.germ, tint: m.tint });
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
    this.spoke = true;
  }
  sendInput(bytes: ArrayBuffer, now: boolean): void {
    this.inputs.push(bytes);
    if (this.inputs.length < INPUTS_AT_ONCE && !now) return;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(joinInputs(this.inputs));
    this.inputs = [];
    this.spoke = true;
  }
  close(): void {
    this.done = true;
    clearInterval(this.signs);
    clearTimeout(this.answer);
    document.removeEventListener("visibilitychange", this.back);
    this.ws?.close();
  }
}
