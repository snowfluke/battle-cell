import { pickTarget } from "../shared/aim.ts";
import { newBody } from "../shared/body.ts";
import { gap } from "../shared/math.ts";
import { ASSIST, DT, TICK_HZ, TRAIT } from "../shared/rules.ts";
import { preyOf, startLunge } from "./combat.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";

/** Presses the trait button. */
export function useTrait(match: Match, f: Fighter): void {
  if (f.traitCd > 0 || f.traitT > 0 || f.body.crossT > 0) return;
  switch (f.germ) {
    case "virus": {
      const t = pickTarget(f.body, f.yaw, f.pitch, TRAIT.inject.reach, ASSIST.touch, preyOf(match, f, TRAIT.inject.reach), match.space);
      startLunge(match, f, t?.prey ?? null, TRAIT.inject.seconds, TRAIT.inject.dmg * f.power, "trait", true);
      match.notice(f, 5);
      break;
    }
    case "bacterium": {
      const p = { x: f.body.x, y: f.body.y, z: f.body.z };
      match.immune.addTwin(f, p);
      match.notice(f, 4);
      break;
    }
    case "fungus":
      for (const t of match.foesNear(f, f.body, TRAIT.sprout.radius, f.where)) {
        match.strike(t, TRAIT.sprout.dmg * f.power, f, "trait", null, 0);
        match.hold(t, TRAIT.sprout.hold);
      }
      match.notice(f, 8);
      break;
    case "amoeba":
      f.traitT = TRAIT.engulf.seconds;
      f.absorbed = 0;
      match.notice(f, 4);
      break;
    case "parasite":
      f.traitT = TRAIT.coat.seconds;
      f.alert = 0;
      break;
    case "prion": {
      const c = match.immune.cells
        .filter((x) => x.team !== f.team && x.kind !== "twin" && gap(x, f.body) < TRAIT.convert.reach + x.rule.r)
        .sort((a, b) => gap(a, f.body) - gap(b, f.body))[0];
      // Nothing to turn: keep the trait for later.
      if (!c) return;
      match.immune.convert(c, f);
      break;
    }
  }
  f.traitCd = f.def.trait.cooldown;
  match.emit({ e: "trait", by: f.id, x: f.body.x, y: f.body.y, z: f.body.z });
}

export function tickTrait(match: Match, f: Fighter): void {
  f.traitCd = Math.max(0, f.traitCd - DT);
  if (f.traitT <= 0) return;
  f.traitT = Math.max(0, f.traitT - DT);
  if (f.traitT > 0 || f.germ !== "amoeba") return;
  match.heal(f, f.absorbed * TRAIT.engulf.heals);
  for (const t of match.foesNear(f, f.body, TRAIT.engulf.radius, f.where)) match.shove(t, match.away(f.body, t), TRAIT.engulf.shove);
  match.emit({ e: "trait", by: f.id, x: f.body.x, y: f.body.y, z: f.body.z });
}

/** Puts a woken germ back on its feet. */
export function reset(f: Fighter, tick: number): void {
  const { x, y, z, where } = f.body;
  f.body = newBody(x, y, z, where);
  f.traitT = 0;
  f.lunge = null;
  f.alert = 0;
  f.rootedUntil = f.slowedUntil = 0;
  f.safeUntil = tick + 1.5 * TICK_HZ;
}
