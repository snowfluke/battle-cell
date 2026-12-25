import { decodeSnapshot, type ClientMsg, type JoinMsg, type ServerMsg } from "../shared/protocol.ts";
import type { Link, LinkHandlers } from "./net.ts";

/**
 * A match without a line: the server runs in the page, in a thread of its own (server/page.ts), for whoever finds nobody else and for when there is no server.
 * Nothing is late here, and with the page out of sight the match stands still.
 */
export class Alone implements Link {
  private readonly server: Worker;
  private played = false;
  private readonly seen = () => this.server.postMessage(document.hidden);

  /** `again`: the match and its results are over. */
  constructor(join: JoinMsg, on: Pick<LinkHandlers, "message" | "snapshot" | "closed">, again: () => void) {
    const { server } = document.documentElement.dataset;
    if (!server) throw new Error("The page does not say where its server is");
    this.server = new Worker(server, { type: "module" });
    this.server.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      if (typeof e.data !== "string") {
        on.snapshot(decodeSnapshot(e.data));
        return;
      }
      const m = JSON.parse(e.data) as ServerMsg;
      if (m.t === "match") this.played = true;
      if (m.t === "error") {
        this.close();
        on.closed(m.text);
      }
      // For the next one somebody else may be there.
      else if (this.played && m.t === "room" && m.phase === "lobby") again();
      else on.message(m);
    };
    this.server.onerror = () => {
      this.close();
      on.closed("The match could not be started. Reload the page.");
    };
    document.addEventListener("visibilitychange", this.seen);
    // Whoever has gone elsewhere while the lobby was counting down.
    this.seen();
    this.send({ ...join, code: null, key: null, private: false });
    this.send({ t: "start" });
  }
  send(m: ClientMsg): void {
    this.server.postMessage(JSON.stringify(m));
  }
  sendInput(bytes: ArrayBuffer): void {
    this.server.postMessage(bytes, [bytes]);
  }
  close(): void {
    document.removeEventListener("visibilitychange", this.seen);
    this.server.onmessage = null;
    this.server.terminate();
  }
}
