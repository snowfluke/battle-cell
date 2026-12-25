/** The few things of Cloudflare's runtime that cloud.ts uses. Its own type package describes a whole platform and replaces the types of the browser. */
declare module "cloudflare:workers" {
  export abstract class DurableObject<Env> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env);
    abstract fetch(req: Request): Promise<Response>;
  }
}
interface DurableObjectState {
  /** Nothing comes in until this is done. */
  blockConcurrencyWhile<T>(work: () => Promise<T>): Promise<T>;
  readonly storage: { readonly kv: { get<T>(key: string): T | undefined; put(key: string, value: unknown): void }; /** Done once everything is written. */ sync(): Promise<void> };
  /** Ends the object with all its lines. The next one who asks for it gets a new one. */
  abort(reason?: string): void;
}
interface DurableObjectNamespace {
  getByName(name: string, options?: { locationHint: string }): { fetch(req: Request): Promise<Response> };
}
interface CloudSocket extends WebSocket {
  accept(): void;
}
declare class WebSocketPair {
  0: CloudSocket;
  1: CloudSocket;
}
interface ResponseInit {
  webSocket?: CloudSocket;
}
