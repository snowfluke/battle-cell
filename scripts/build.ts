import { cp, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dir, "..");
export const DIST = join(ROOT, "dist");

/** What index.html names by its source, and the start of what that is called once it is built. */
const PARTS = { "./main.ts": "main-", "./style.css": "style-", "./page.ts": "page-" } as const;

/** Bundles the client into dist/, next to the models, sounds, fonts and icons from public/. */
export async function buildClient(minify: boolean): Promise<void> {
  const out = await Bun.build({
    entrypoints: [join(ROOT, "client/main.ts"), join(ROOT, "client/style.css"), join(ROOT, "server/page.ts")],
    naming: "[name]-[hash].[ext]",
    minify,
    sourcemap: minify ? "none" : "linked",
    external: ["/fonts/*"],
  });
  if (!out.success) throw new AggregateError(out.logs, "Client build failed");
  // Built next to dist/ and swapped in at the end, so a server that starts meanwhile never finds half a client.
  const fresh = await mkdtemp(join(ROOT, "dist-new-"));
  await cp(join(ROOT, "public"), fresh, { recursive: true });
  let html = await Bun.file(join(ROOT, "client/index.html")).text();
  for (const file of out.outputs) {
    const name = basename(file.path);
    await Bun.write(join(fresh, name), file);
    if (name.endsWith(".map")) continue;
    for (const [source, start] of Object.entries(PARTS)) if (name.startsWith(start)) html = html.replace(source, `/${name}`);
  }
  for (const source of Object.keys(PARTS)) if (html.includes(source)) throw new Error(`The bundle has no ${source}`);
  await Bun.write(join(fresh, "index.html"), html);
  const old = `${fresh}-old`;
  const had = await rename(DIST, old).then(() => true, () => false);
  await rename(fresh, DIST);
  if (had) await rm(old, { recursive: true, force: true });
}

if (import.meta.main) {
  await buildClient(true);
  console.log(`Built ${DIST}`);
}
