import { join } from "node:path";
import { buildClient, DIST } from "../scripts/build.ts";

interface Asset {
  body: Uint8Array<ArrayBuffer>;
  gzip: Uint8Array<ArrayBuffer> | null;
  type: string;
  etag: string;
}

/** The built client, held in memory so a match never waits on the disk. */
export class Assets {
  private files = new Map<string, Asset>();

  private constructor(private readonly dev: boolean) {}

  static async load(dev: boolean): Promise<Assets> {
    const a = new Assets(dev);
    if (dev) await buildClient(false);
    await a.read();
    if (!a.files.has("/index.html")) throw new Error(`No client in ${DIST}. Run "bun run build" first.`);
    return a;
  }

  private async read(): Promise<void> {
    const files = new Map<string, Asset>();
    for await (const name of new Bun.Glob("**/*").scan({ cwd: DIST })) {
      const file = Bun.file(join(DIST, name));
      const body = new Uint8Array(await file.arrayBuffer());
      const packed = /\.(html|js|css|json|glb|bin|svg|webmanifest)$/.test(name) ? Bun.gzipSync(body) : null;
      // On Windows the folders come with backslashes, and no page asks for /land\land.json.
      files.set(`/${name.replaceAll("\\", "/")}`, { body, gzip: packed, type: file.type, etag: `"${Bun.hash(body).toString(36)}"` });
    }
    this.files = files;
  }

  async respond(pathname: string, req: Request): Promise<Response> {
    const path = pathname === "/" ? "/index.html" : pathname;
    if (this.dev && path === "/index.html") {
      await buildClient(false);
      await this.read();
    }
    const a = this.files.get(path);
    if (!a) return new Response("Not found", { status: 404 });
    const headers: Record<string, string> = { "content-type": a.type, etag: a.etag, "cache-control": "no-cache", "x-content-type-options": "nosniff" };
    if (req.headers.get("if-none-match") === a.etag) return new Response(null, { status: 304, headers });
    if (a.gzip && req.headers.get("accept-encoding")?.includes("gzip")) {
      return new Response(a.gzip, { headers: { ...headers, "content-encoding": "gzip", vary: "accept-encoding" } });
    }
    return new Response(a.body, { headers });
  }
}
