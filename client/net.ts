import { decodeSnapshot, type ClientMsg, type JoinMsg, type ServerMsg, type Snapshot } from "../shared/protocol.ts";

export interface NetHandlers {
  message(m: ServerMsg): void;
  snapshot(s: Snapshot): void;
  /** The line dropped and is being dialled again. */
  lost(): void;
  /** Given up, with a reason worded for the player. */
  closed(reason: string): void;
}
const RETRIES = 6;

/** One connection to one room. It dials again with the same key if the phone loses signal. */
export class Net {
  private ws: WebSocket | null = null;
  private tries = 0;
  private done = false;
  private fatal: string | null = null;

  constructor(
    private readonly join: JoinMsg,
    private readonly on: NetHandlers,
  ) {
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
    ws.onopen = () => ws.send(JSON.stringify(this.join));
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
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
        this.fatal = m.text;
        ws.close();
        return;
      }
      this.on.message(m);
    };
    ws.onclose = () => {
      if (this.done) return;
      if (this.fatal || ++this.tries > RETRIES) {
        this.done = true;
        this.on.closed(this.fatal ?? "Lost the connection to the server. Check your signal and try again.");
        return;
      }
      if (this.join.key) this.on.lost();
      setTimeout(() => {
        if (!this.done) this.dial();
      }, Math.min(4000, 300 * 2 ** this.tries));
    };
  }

  send(m: Exclude<ClientMsg, JoinMsg>): void {
    // Whoever comes back after losing the signal comes back as what they last chose.
    if (m.t === "germ") Object.assign(this.join, { germ: m.germ, tint: m.tint });
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
  sendInput(bytes: ArrayBuffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(bytes);
  }
  close(): void {
    this.done = true;
    this.ws?.close();
  }
}
