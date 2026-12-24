import { hypot } from "../shared/math.ts";
import { CELLS, DT, TICK_HZ, TRAIT, type Germ } from "../shared/rules.ts";
import { forwardX, forwardZ } from "../shared/math.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";

/** Starts a germ's trait. False when it cannot be used here, which costs nothing. */
const START: Record<Germ, (m: Match, f: Fighter) => boolean> = {
  virus(_m, f) {
    const { body } = f;
    f.traitT = TRAIT.inject.seconds;
    body.climbing = false;
    body.dashT = TRAIT.inject.seconds;
    body.dashX = forwardX(f.yaw);
    body.dashZ = forwardZ(f.yaw);
    return true;
  },
  bacterium(m, f) {
    const c = m.immune.spawn("twin", f.body.x + forwardZ(f.yaw) * 1.6, f.body.z - forwardX(f.yaw) * 1.6, f.team, f);
    c.y = f.body.y;
    c.health = TRAIT.divide.health;
    c.dieAt = m.tickNo + TRAIT.divide.seconds * TICK_HZ;
    return true;
  },
  fungus(m, f) {
    const { x, y, z } = f.body;
    const hold = m.tickNo + Math.round(TRAIT.sprout.hold * TICK_HZ);
    for (const o of m.fighters) {
      if (o.team === f.team || o.life !== "alive" || hypot(o.body.x - x, o.body.z - z) > TRAIT.sprout.radius || Math.abs(o.body.y - y) > 3) continue;
      m.hurt(o, TRAIT.sprout.dmg, f, "trait", 0, 0, 0);
      if (o.life === "alive") o.rootedUntil = Math.max(o.rootedUntil, hold);
    }
    for (const c of [...m.immune.cells]) {
      if (c.team === f.team || hypot(c.x - x, c.z - z) > TRAIT.sprout.radius) continue;
      c.rootedUntil = hold;
      m.immune.hurt(c, TRAIT.sprout.dmg, f, 0, 0);
    }
    return true;
  },
  amoeba(_m, f) {
    f.traitT = TRAIT.engulf.seconds;
    f.absorbed = 0;
    return true;
  },
  parasite(_m, f) {
    f.traitT = TRAIT.coat.seconds;
    f.alert = 0;
    f.taggedUntil = 0;
    return true;
  },
  prion(m, f) {
    const c = m.immune.turnable(f);
    if (!c) return false;
    m.immune.turn(c, f);
    m.emit({ e: "zap", pts: [f.body.x, f.body.y + 1, f.body.z, c.x, c.y + CELLS[c.kind].h * 0.5, c.z] });
    return true;
  },
};

export function useTrait(m: Match, f: Fighter): void {
  if (f.traitCd > 0 || f.traitT > 0 || f.rootedUntil > m.tickNo) return;
  if (!START[f.germ](m, f)) return;
  f.traitCd = f.traits.cooldown;
  f.healT = 0;
  if (f.germ !== "parasite") m.notice(f, 14);
  m.fever.add(f.body.x, f.body.z, 5);
  m.emit({ e: "trait", by: f.id, x: f.body.x, y: f.body.y, z: f.body.z });
}

/** Runs while a trait is active. */
export function tickTrait(m: Match, f: Fighter): void {
  f.traitCd = Math.max(0, f.traitCd - DT);
  if (f.traitT <= 0) return;
  f.traitT = Math.max(0, f.traitT - DT);
  if (f.germ === "virus") inject(m, f);
  else if (f.germ === "amoeba" && f.traitT === 0) letGo(m, f);
}

function inject(m: Match, f: Fighter): void {
  const { x, y, z } = f.body;
  const { reach, dmg } = TRAIT.inject;
  const steal = () => {
    f.health = Math.min(f.traits.health, f.health + dmg);
    f.traitT = 0;
    f.body.dashT = 0;
  };
  for (const o of m.fighters) {
    if (o.team === f.team || o.life !== "alive" || hypot(o.body.x - x, o.body.z - z) > reach || Math.abs(o.body.y - y) > 2.2) continue;
    m.hurt(o, dmg, f, "trait", 0, 0, 0);
    steal();
    return;
  }
  for (const c of m.immune.cells) {
    if (c.team === f.team || hypot(c.x - x, c.z - z) > reach + CELLS[c.kind].r * 0.7) continue;
    m.immune.hurt(c, dmg, f, 0, 0);
    steal();
    return;
  }
}

/** The amoeba opens up again: what it soaked becomes health, and everyone close is pushed off. */
function letGo(m: Match, f: Fighter): void {
  const { radius, shove, heals } = TRAIT.engulf;
  f.health = Math.min(f.traits.health, f.health + f.absorbed * heals);
  const { x, y, z } = f.body;
  for (const o of m.fighters) {
    const d = hypot(o.body.x - x, o.body.z - z);
    if (o.team === f.team || o.life !== "alive" || d > radius || Math.abs(o.body.y - y) > 3) continue;
    m.hurt(o, 10, f, "trait", ((o.body.x - x) / (d || 1)) * shove, ((o.body.z - z) / (d || 1)) * shove, 6);
  }
  for (const c of [...m.immune.cells]) {
    const d = hypot(c.x - x, c.z - z);
    if (c.team !== f.team && d < radius) m.immune.hurt(c, 10, f, ((c.x - x) / (d || 1)) * shove, ((c.z - z) / (d || 1)) * shove);
  }
}
