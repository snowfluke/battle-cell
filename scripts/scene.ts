import type { Act, Scene } from "../shared/act.ts";
import { TICK_HZ } from "../shared/rules.ts";
import type { Fighter } from "../server/fighter.ts";
import type { Match } from "../server/match.ts";

/** What the action button would know, read straight from a match. For made-up players in scripts and tests; real ones have it from snapshots (`scene` in client/game.ts). */
export function sceneOf(m: Match, f: Fighter, over: Partial<Scene> = {}): Scene {
  const { order, at } = m.fever;
  return {
    space: m.space, p: f.body, where: f.where, yaw: f.yaw, pitch: f.pitch, way: f.way,
    taken: new Set(m.fighters.filter((o) => o.team !== f.team && o.life === "alive" && o.where >= 0 && !o.cloaked).map((o) => o.where)), refuge: -1,
    doomed: m.immune.doomed,
    spores: m.fighters.filter((o) => o.team === f.team && o.life === "spore").map((o) => ({ id: o.id, where: o.where, x: o.body.x, y: o.body.y, z: o.body.z })),
    worth: (o) => order.indexOf(o) === order.length - 1 || (at[order.indexOf(o)] - m.tickNo) / TICK_HZ > 45, busy: false, ...over,
  };
}
/** What lights up on the button for somebody who has never seen it. Riding on, or going back into the blood, is not what they are after. */
export const inviting = (a: Act | null): string => (a === null || a.do === "blood" || a.do === "ride" ? "" : a.do === "enter" ? `cell ${a.cell}` : a.do);
