import { join } from "node:path";
import { Land, type LandData } from "../shared/land.ts";
import { Ground } from "./ground.ts";

/**
 * Loads the baked land and works out the ways over it. Takes about a tenth of a second, once per server. The server passes the folder it serves to players, so
 * both sides always move over the same ground; tools and tests use the freshly baked one.
 */
export async function loadLand(folder = process.env.LAND_DIR ?? join(import.meta.dir, "../public/land")): Promise<Ground> {
  const file = Bun.file(join(folder, "land.json"));
  if (!(await file.exists())) throw new Error(`No land in ${file.name}. Run "bun run assets:land" first.`);
  return new Ground(new Land((await file.json()) as LandData, await Bun.file(join(folder, "land.bin")).arrayBuffer()));
}
