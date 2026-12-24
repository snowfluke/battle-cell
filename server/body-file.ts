import { join } from "node:path";
import { World, type WorldData } from "../shared/world.ts";
import { Nav } from "./nav.ts";

/**
 * Loads the baked body and works out the ways through it. Takes about half a second, once per server. The server passes the folder it
 * serves to players, so both sides always move through the same body; tools and tests use the freshly baked one.
 */
export async function loadBody(folder = process.env.WORLD_DIR ?? join(import.meta.dir, "../public/world")): Promise<{ world: World; nav: Nav }> {
  const file = Bun.file(join(folder, "world.json"));
  if (!(await file.exists())) throw new Error(`No body in ${file.name}. Run "bun run assets:world" first.`);
  const world = new World((await file.json()) as WorldData);
  return { world, nav: new Nav(world) };
}
