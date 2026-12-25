import type { Act, Scene } from "../shared/act.ts";
import { LOW, TICK_HZ } from "../shared/rules.ts";
import type { Fighter } from "../server/fighter.ts";
import type { Match } from "../server/match.ts";
import { lensOf } from "../shared/aim.ts";

/** What the action button would know, read straight from a match. For made-up players in scripts and tests; real ones have it from snapshots (`scene` in client/game.ts). */
export function sceneOf(m: Match, f: Fighter, over: Partial<Scene> = {}): Scene {
  const { order, at } = m.fever;
  return {
    space: m.space, p: f.body, where: f.where, eye: lensOf(f.body, over.yaw ?? f.yaw, over.pitch ?? f.pitch), yaw: f.yaw, pitch: f.pitch, way: f.way,
    taken: new Set(m.fighters.filter((o) => o.team !== f.team && o.life === "alive" && o.where >= 0 && !o.cloaked).map((o) => o.where)), refuge: -1,
    doomed: m.immune.doomed, hiding: f.hunted > 0 || f.health < f.maxHealth * LOW,
    spores: m.fighters.filter((o) => o.team === f.team && o.life === "spore").map((o) => ({ id: o.id, where: o.where, x: o.body.x, y: o.body.y, z: o.body.z })),
    worth: (o, seconds) => order.indexOf(o) === order.length - 1 || (at[order.indexOf(o)] - m.tickNo) / TICK_HZ - seconds > 38, busy: false, ...over,
  };
}
/** What lights up on the button. Whoever has never seen it presses whatever does: leaving out what "nobody would press" once hid the worst flaw of the game. */
export const inviting = (a: Act | null): string => (a === null ? "" : a.do === "enter" ? `cell ${a.cell}` : a.do);
