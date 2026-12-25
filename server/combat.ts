import { canSee, cellMark, lensOf, offAxis, pickTarget, type Target } from "../shared/aim.ts";
import { DASH_SECONDS } from "../shared/body.ts";
import { WEAPONS } from "../shared/items.ts";
import { OPEN } from "../shared/land.ts";
import { gap, len3, lerp, lookDir, type V3 } from "../shared/math.ts";
import { ASSIST, DT, type AttackDef } from "../shared/rules.ts";
import type { Fighter } from "./fighter.ts";
import type { Match } from "./match.ts";
import type { Prey } from "./shots.ts";

type Aimed = Target & { prey: Prey };

/** Everything this fighter could hit, where the player saw it. */
export function preyOf(match: Match, f: Fighter, reach: number): Aimed[] {
  const out: Aimed[] = [];
  for (const o of match.fighters) {
    if (o.team === f.team || !match.canBeHit(o) || o.where !== f.where) continue;
    // In a river the page already draws others where the blood has carried them by now.
    const p = f.mind || match.space.drifts(o.body) ? o.body : o.at(f.seenTick, match.tickNo);
    if (gap(p, f.body) < reach + 4) out.push({ x: p.x, y: p.y, z: p.z, where: o.where, r: 1, faint: o.cloaked, prey: o });
  }
  for (const c of match.immune.cells) {
    if (c.team === f.team || c.where !== f.where || gap(c, f.body) > reach + 12) continue;
    // A calm cell is scenery to the aim help. Waking it should be a choice, not an accident.
    if (c.mood === "calm" && c.team === null && gap(c, f.body) > c.rule.r + 7) continue;
    out.push({ x: c.x, y: c.y, z: c.z, where: c.where, r: c.rule.r * 0.8, second: c.kind !== "twin", prey: c });
  }
  return out;
}
const cone = (f: Fighter): number => (f.touch || f.mind ? ASSIST.touch : ASSIST.mouse);
/** What this fighter looks at things from: a person sees them over the shoulder of their germ. */
const eyeOf = (match: Match, f: Fighter): V3 => (f.mind ? f.body : lensOf(f.body, f.yaw, f.pitch, match.space));
/** Units beyond its range at which a marked target still counts: on the player's screen it was a little nearer. */
const SLACK = 1.5;
/** What is marked on the player's screen, if it can be hit from here. */
function own(match: Match, f: Fighter, range: number, prey: readonly Aimed[]): Aimed | null {
  const t = prey.find((t) => ("germ" in t.prey ? t.prey.id : cellMark(t.prey.id)) === f.marked);
  return t && gap(t, f.body) - t.r <= range + SLACK && canSee(f.body, t, match.space) ? t : null;
}
/** What an attack goes for: what is marked on the player's screen, as long as it can be hit, or else whatever is nearest their crosshair. */
export function mark(match: Match, f: Fighter, range: number, wide = cone(f)): Aimed | null {
  const prey = preyOf(match, f, range);
  return own(match, f, range, prey) ?? pickTarget(f.body, eyeOf(match, f), f.yaw, f.pitch, range, wide, prey, match.space);
}
/** What a shot steers after. It cannot smell a germ in its coat. */
const scent = (t: Aimed | null): Prey | null => (t && !t.faint ? t.prey : null);

/** Where to send something so that it meets a moving target. */
function lead(match: Match, f: Fighter, t: Prey, speed: number): V3 {
  const p = match.spotOf(t);
  const v = match.speedOf(t);
  const s = (gap(p, f.body) / speed) * 0.85;
  return { x: p.x + v.x * s - f.body.x, y: p.y + v.y * s - f.body.y, z: p.z + v.z * s - f.body.z };
}

/** Plays the attack button for one tick. */
export function fight(match: Match, f: Fighter, held: boolean): void {
  if (f.lunge) lunging(match, f);
  f.firing = false;
  const busy = f.body.crossT > 0 || f.lunge !== null || f.engulfing;
  if (!held || busy) {
    f.rayOn = null;
    f.rayT = 0;
    return;
  }
  if (f.weapon) {
    if (f.cooldown <= 0) useWeapon(match, f);
    return;
  }
  const { attack } = f.def;
  if (attack.kind === "beam") {
    ray(match, f, attack);
    return;
  }
  if (f.cooldown > 0) return;
  ownAttack(match, f, attack);
}

function used(f: Fighter, every: number): void {
  f.cooldown = every;
  f.attacks = (f.attacks + 1) & 255;
  if (f.cloaked) f.traitT = 0;
}

function ownAttack(match: Match, f: Fighter, a: AttackDef): void {
  const dir = lookDir(f.yaw, f.pitch);
  const target = mark(match, f, a.range);
  const dmg = a.dmg * f.power;
  switch (a.kind) {
    case "shots": {
      const to = target ? lead(match, f, target.prey, a.speed) : dir;
      for (let i = 0; i < a.count; i++) {
        // Several shots fan out and find their own way in.
        const l = len3(to.x, to.y, to.z) || 1;
        const wide = a.count > 1 ? 0.24 : 0.02;
        const d = { x: to.x / l + (match.rng() - 0.5) * wide, y: to.y / l + (match.rng() - 0.5) * wide, z: to.z / l + (match.rng() - 0.5) * wide };
        match.shots.add(a.count > 1 ? "virion" : "toxin", f, d, a.speed, dmg, a.range * 1.15, scent(target), a.homing);
      }
      used(f, a.every);
      return;
    }
    case "cloud": {
      const aim = target ? { x: target.x - f.body.x, y: target.y - f.body.y, z: target.z - f.body.z } : dir;
      const l = len3(aim.x, aim.y, aim.z) || 1;
      const end = { x: f.body.x + (aim.x / l) * a.range, y: f.body.y + (aim.y / l) * a.range, z: f.body.z + (aim.z / l) * a.range };
      match.emit({ e: "strike", by: f.id, kind: "cloud", pts: flat([f.body, end]) });
      for (const t of preyOf(match, f, a.range)) {
        const v = { x: t.x - f.body.x, y: t.y - f.body.y, z: t.z - f.body.z };
        const d = len3(v.x, v.y, v.z) || 1;
        if (d - t.r > a.range || (d > 3 && (v.x * aim.x + v.y * aim.y + v.z * aim.z) / (d * l) < Math.cos(a.arc)) || !canSee(f.body, t, match.space)) continue;
        match.strike(t.prey, dmg * lerp(1, 0.65, d / a.range), f, "attack", { x: v.x / d, y: v.y / d, z: v.z / d }, 3);
      }
      used(f, a.every);
      return;
    }
    case "lash": {
      const end = target ?? { x: f.body.x + dir.x * a.range, y: f.body.y + dir.y * a.range, z: f.body.z + dir.z * a.range };
      match.emit({ e: "strike", by: f.id, kind: "lash", pts: flat([f.body, end]) });
      if (target) match.strike(target.prey, dmg, f, "attack", match.away(target, f.body), a.pull);
      used(f, a.every);
      return;
    }
    case "lunge":
      if (startLunge(match, f, target?.prey ?? null, a.seconds, dmg, "attack", false)) used(f, a.every);
      return;
    case "beam":
      return;
  }
}

/**
 * Throws a germ at its target. It is carried by the same dash the running code knows, so the player's own screen follows. False in a cell with nobody to
 * go for: it would only throw the germ out of its hiding place.
 */
export function startLunge(match: Match, f: Fighter, target: Prey | null, seconds: number, dmg: number, cause: "attack" | "trait", drinks: boolean): boolean {
  if (!target && f.where !== OPEN) return false;
  const b = f.body;
  // Without a target it goes over the ground, wherever the player looks.
  const dir = target ? toward(b, match.spotOf(target)) : lookDir(f.yaw, 0);
  b.dashX = dir.x;
  b.dashY = dir.y;
  b.dashZ = dir.z;
  b.dashT = Math.max(seconds, DASH_SECONDS);
  f.lungeT = b.dashT + 0.05;
  f.lunge = { target: target instanceof Object && "germ" in target ? (target as Fighter) : null, dmg, cause, drinks };
  return true;
}
function lunging(match: Match, f: Fighter): void {
  const l = f.lunge;
  if (!l) return;
  f.lungeT -= DT;
  if (l.target && match.canBeHit(l.target) && l.target.where === f.where && f.body.dashT > 0) {
    const d = toward(f.body, l.target.body);
    f.body.dashX = d.x;
    f.body.dashY = d.y;
    f.body.dashZ = d.z;
  }
  const [hit] = match.foesNear(f, f.body, 2.1, f.where);
  if (hit) {
    match.strike(hit, l.dmg, f, l.cause, match.away(f.body, hit), 6);
    if (l.drinks) match.heal(f, l.dmg * 0.8);
    f.lunge = null;
    // It stops there. With the speed of the lunge left, one shot past the target and had to look for it behind one's back.
    f.body.dashT = 0;
    f.body.vx = f.body.vy = f.body.vz = 0;
  } else if (f.lungeT <= 0) f.lunge = null;
}

function ray(match: Match, f: Fighter, a: Extract<AttackDef, { kind: "beam" }>): void {
  const on = f.rayOn;
  const seen = on && match.canBeHit(on) && on.where === f.where && gap(on.body, f.body) < a.range + 3 && canSee(f.body, { ...at(on), where: on.where, r: 1 }, match.space);
  // It holds on a little longer than it takes to catch, but not to something the player has turned away from, or cannot see.
  const eye = eyeOf(match, f);
  const still = seen && (f.marked === on.id || !own(match, f, a.range, preyOf(match, f, a.range))) && (f.marked === on.id || offAxis(eye, f.yaw, f.pitch, on.body) < (on.cloaked ? Math.atan2(1.6, gap(on.body, eye)) : cone(f) + 0.35));
  if (!still) {
    f.rayT = 0;
    const t = mark(match, f, a.range);
    f.rayOn = t && "germ" in t.prey ? (t.prey as Fighter) : null;
    if (t && !f.rayOn) {
      // On an immune cell the ray does not grow, but it does hurt.
      f.firing = true;
      if (f.cooldown <= 0) {
        match.strike(t.prey, (a.dmg + a.top) * 0.5 * a.every * f.power, f, "attack", null, 0);
        match.emit({ e: "strike", by: f.id, kind: "arc", pts: flat([f.body, t]) });
        used(f, a.every * 3);
      }
      return;
    }
  }
  f.firing = true;
  if (!f.rayOn) return;
  f.rayT += DT;
  if (f.cooldown > 0) return;
  match.strike(f.rayOn, lerp(a.dmg, a.top, Math.min(1, f.rayT / a.ramp)) * a.every * f.power, f, "attack", null, 0);
  used(f, a.every);
}

function useWeapon(match: Match, f: Fighter): void {
  const w = f.weapon;
  if (!w) return;
  const def = WEAPONS[w.id];
  const target = mark(match, f, def.range);
  const dir = lookDir(f.yaw, f.pitch);
  const dmg = def.dmg * f.power;
  if (def.kind === "arc") {
    // Lightning needs something to jump to; a miss should not cost a charge.
    if (!target) {
      f.cooldown = 0.15;
      return;
    }
    const pts: V3[] = [{ ...at(f) }, { x: target.x, y: target.y, z: target.z }];
    const hit = new Set<Prey>([target.prey]);
    match.strike(target.prey, dmg, f, "nerve", null, 0);
    let from: V3 = target;
    for (let i = 0; i < def.jumps; i++) {
      const next = match.foesNear(f, from, def.reach, f.where).filter((t) => !hit.has(t)).sort((a, b) => gap(match.spotOf(a), from) - gap(match.spotOf(b), from))[0];
      if (!next) break;
      hit.add(next);
      from = { ...match.spotOf(next) };
      pts.push(from);
      match.strike(next, def.jumpDmg * f.power, f, "nerve", null, 0);
    }
    match.emit({ e: "strike", by: f.id, kind: "arc", pts: flat(pts) });
  } else if (def.kind === "swarm") {
    for (let i = 0; i < def.count; i++) {
      const d = { x: dir.x + (match.rng() - 0.5) * 1.3, y: dir.y + (match.rng() - 0.5) * 1.3, z: dir.z + (match.rng() - 0.5) * 1.3 };
      match.shots.add("phage", f, d, def.speed, dmg, def.range * 1.4, scent(target), def.homing);
    }
  } else {
    const to = target ? lead(match, f, target.prey, def.speed) : dir;
    const kind = def.kind === "boomerang" ? "sickle" : def.kind === "blob" ? "acid" : "clot";
    match.shots.add(kind, f, to, def.speed, dmg, target && def.kind !== "boomerang" ? gap(target, f.body) + 1.5 : def.range, scent(target), 2.5);
  }
  used(f, def.every);
  w.charges--;
  if (w.charges <= 0) f.weapon = null;
}

const at = (f: Fighter): V3 => ({ x: f.body.x, y: f.body.y, z: f.body.z });
const flat = (pts: V3[]): number[] => pts.flatMap((p) => [p.x, p.y, p.z].map((v) => Math.round(v * 10) / 10));
function toward(a: V3, b: V3): V3 {
  const d = gap(a, b) || 1;
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d, z: (b.z - a.z) / d };
}
