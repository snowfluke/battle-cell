import { Pilot, type Act, type Scene } from "../shared/act.ts";
import { canSee } from "../shared/aim.ts";
import { BTN, type Input } from "../shared/body.ts";
import { takes } from "../shared/items.ts";
import { angleDelta, clamp, gap, lookDir, makeRng, pitchOf, yawOf, type Rng, type V3 } from "../shared/math.ts";
import { DT, GERMS, TICK_HZ } from "../shared/rules.ts";
import { TISSUE, TUBE } from "../shared/world.ts";
import { loadBody } from "../server/body-file.ts";
import type { Fighter } from "../server/fighter.ts";
import { Match } from "../server/match.ts";

/**
 * Made-up first-time players among bots:  bun scripts/newcomer.ts 240 [mouse|touch] [alone]
 *
 * They are clumsy on purpose, from poor to decent: they take a third of a second to a second to react, turn at most half a circle a second and
 * overshoot, aim several degrees off, see only what is on the screen, hold "ahead" all the time (in cells as well), never swim up or down, and
 * hardly ever dash or use their trait. They press the action button late, and often do not notice it. `alone`: they never press it.
 * If these cannot get out of the blood, infect or kill, real people cannot either. An earlier version of this script aimed and steered well and
 * found the game easy when its owner did not.
 */
const [count = "240", device = "mouse", button = "button", part] = process.argv.slice(2);
const RAD = Math.PI / 180;
const SEE = 60;

/** Where the lens is: behind, above, and to one side, as in client/camera.ts. */
function lens(f: Fighter, yaw: number, pitch: number): V3 {
  const d = lookDir(yaw, pitch);
  return { x: f.body.x - d.x * 11 + Math.cos(yaw) * 2, y: f.body.y - d.y * 11 + 3, z: f.body.z - d.z * 11 - Math.sin(yaw) * 2 };
}
function onScreen(f: Fighter, yaw: number, pitch: number, p: V3): boolean {
  const eye = lens(f, yaw, pitch);
  const [x, y, z] = [p.x - eye.x, p.y - eye.y, p.z - eye.z];
  return Math.abs(angleDelta(yaw, yawOf(x, z))) < 45 * RAD && Math.abs(pitchOf(x, y, z) - pitch) < 30 * RAD;
}
/** What lights up on the button. Riding on, or going back into the blood, is not what a beginner is after. */
const inviting = (a: Act | null): string => (a === null || a.do === "blood" || a.do === "ride" ? "" : a.do === "enter" ? `cell ${a.cell}` : a.do);

class Newcomer {
  readonly pilot: Pilot;
  yaw: number;
  private pitch = -0.1;
  private turning = { yaw: 0, pitch: 0 };
  private wobble = { yaw: 0, pitch: 0 };
  /** Ticks to react to something new. */
  private readonly react: number;
  private readonly leaveAt: number;
  private foe: Fighter | null = null;
  private seenT = 0;
  private lostT = 0;
  private holding = false;
  private lit = "";
  private litT = 0;
  private notices = false;
  private presses = 0;
  private stuck = 0;
  private wander = 0;
  private to: V3 = { x: 0, y: 0, z: 0 };
  private last: V3 = { x: 0, y: 0, z: 0 };
  hurtBy: { by: Fighter; tick: number } | null = null;
  fought: { who: Fighter; tick: number } | null = null;

  constructor(private readonly rng: Rng, readonly skill: number, match: Match) {
    this.pilot = new Pilot(match.world);
    this.react = Math.round((0.8 - 0.45 * skill) * TICK_HZ);
    this.yaw = rng() * 6.28;
    // Three in ten stay in the needle until it is empty.
    this.leaveAt = button !== "alone" && rng() < 0.7 ? 0.15 + rng() * 0.5 : 2;
  }
  private gauss(): number {
    return Math.sqrt(-2 * Math.log(this.rng() + 1e-12)) * Math.cos(6.283185 * this.rng());
  }

  play(m: Match, f: Fighter, seq: number): Input {
    const input = (o: Partial<Input>): Input => ({ seq, mx: 0, mz: 1, yaw: this.yaw, pitch: this.pitch, buttons: 0, seenTick: m.tickNo - 5, ...o });
    if (f.life === "riding") return input({ mz: 0, buttons: m.depth > this.leaveAt ? BTN.leave : 0 });
    const b = f.body;
    this.watch(m, f);
    this.steer(m, f);
    let buttons = this.holding ? BTN.attack : 0;
    if (this.rng() < DT / 60) buttons |= BTN.dash;
    if (this.holding && this.rng() < DT / 20) buttons |= BTN.trait;
    if (button !== "alone") this.press(m, f);
    const near = this.foe !== null && this.foe.where === f.where && gap(this.foe.body, b) < 3 + 3 * this.skill;
    const { led: _, ...keys } = this.pilot.drive(this.scene(m, f), b, { mx: 0, mz: near ? 0 : 1, yaw: this.yaw, pitch: this.pitch, buttons });
    return input(keys);
  }

  private scene(m: Match, f: Fighter): Scene {
    const organ = m.organOf(f.body);
    const { order, at } = m.fever;
    return {
      space: m.space, p: f.body, where: f.where, yaw: this.yaw, pitch: this.pitch, burning: organ >= 0 && m.space.leaving[organ] === 1, way: f.way,
      taken: new Set([...m.sick].filter(([, s]) => s.by !== f).map(([c]) => c)),
      refuge: this.fought && m.tickNo - this.fought.tick < 6 * TICK_HZ && this.fought.who.life === "alive" ? this.fought.who.where : -1,
      spores: [], worth: (o) => order.indexOf(o) === order.length - 1 || (at[order.indexOf(o)] - m.tickNo) / TICK_HZ > 45, busy: this.holding && this.foe !== null && m.canBeHit(this.foe),
    };
  }
  /** The same choice the screen makes: in a cell the button only lights up when there is danger. */
  private get shown(): Act | null {
    return this.pilot.going ?? this.pilot.offer;
  }
  private press(m: Match, f: Fighter): void {
    const danger = m.immune.condemned(f.where) || (this.hurtBy !== null && m.tickNo - this.hurtBy.tick < 2.5 * TICK_HZ);
    const lit = this.pilot.going || (f.where >= 0 && this.shown?.do === "out" && !danger) ? "" : inviting(this.shown);
    if (lit !== this.lit) {
      this.lit = lit;
      this.litT = 0;
      this.notices = this.rng() < 0.45 + this.skill * 0.45;
      return;
    }
    if (lit === "") return;
    this.litT++;
    // Busy shooting nobody reads buttons. The first time it takes a while to understand what it is for.
    const late = this.react + (this.presses < 2 ? 1.5 : 0.3) * TICK_HZ;
    if (!this.notices && this.litT % (4 * TICK_HZ) === 0) this.notices = true;
    if (this.holding || !this.notices || this.litT < late) return;
    this.pilot.press();
    this.presses++;
    this.litT = 0;
  }

  // ---------- Eyes and hands ----------

  private sees(m: Match, f: Fighter, o: Fighter): boolean {
    return o.life === "alive" && !o.cloaked && o.where === f.where && gap(o.body, f.body) < SEE && onScreen(f, this.yaw, this.pitch, o.body) && canSee(f.body, { x: o.body.x, y: o.body.y, z: o.body.z, where: o.where, r: 1 }, m.space);
  }
  private watch(m: Match, f: Fighter): void {
    if (this.foe && this.sees(m, f, this.foe)) this.lostT = 0;
    else if (this.foe && (++this.lostT > TICK_HZ || this.foe.life !== "alive")) this.foe = null;
    if (!this.foe && m.tickNo % 5 === 0) {
      const seen = m.fighters.filter((o) => o.team !== f.team && gap(o.body, f.body) < 45 && this.sees(m, f, o)).sort((a, c) => gap(a.body, f.body) - gap(c.body, f.body))[0];
      this.seenT = seen ? this.seenT + 5 : 0;
      if (seen && this.seenT >= this.react) this.foe = seen;
    }
    this.holding = this.foe !== null && this.lostT < this.react;
  }
  /** Where it would like to look, and a hand that does not quite get it there. */
  private steer(m: Match, f: Fighter): void {
    const b = f.body;
    if (gap(b, this.last) > 1.5 || f.where >= 0 || b.crossT > 0) {
      this.last = { x: b.x, y: b.y, z: b.z };
      this.stuck = 0;
    } else if (++this.stuck > 60) {
      this.stuck = 0;
      this.wander = 30 + Math.floor(this.rng() * 30);
      const a = this.rng() * 6.28;
      this.to = { x: b.x + Math.cos(a) * 60, y: b.y + (this.rng() - 0.5) * 60, z: b.z + Math.sin(a) * 60 };
    }
    let to: V3 | null = null;
    if (this.foe) to = this.foe.body;
    else if (this.wander > 0) {
      this.wander--;
      ({ to } = this);
    } else if (f.where === TUBE) {
      const v = m.space.flow(b, { x: 0, y: 0, z: 0 });
      to = { x: b.x + v.x, y: b.y + v.y, z: b.z + v.z };
    } else if (this.hurtBy && m.tickNo - this.hurtBy.tick < 2 * TICK_HZ && this.hurtBy.by.where === f.where) to = this.hurtBy.by.body;
    else {
      const items = [...m.items.values()].filter((i) => i.where === f.where && gap(i, b) < 26 && takes(f, i) && onScreen(f, this.yaw, this.pitch, i)).sort((p, q) => gap(p, b) - gap(q, b));
      const sign = this.shown?.do === "enter" || this.shown?.do === "way" ? this.shown.at : null;
      to = items[0] ?? sign;
    }
    const d = to ? { x: to.x - b.x, y: to.y - b.y, z: to.z - b.z } : lookDir(this.yaw, 0);
    const k = DT / 0.5;
    const off = (7 - 4 * this.skill) * RAD;
    this.wobble.yaw += -this.wobble.yaw * k + this.gauss() * off * Math.sqrt(2 * k);
    this.wobble.pitch += -this.wobble.pitch * k + this.gauss() * off * 0.7 * Math.sqrt(2 * k);
    const fast = 6 + 2 * this.skill;
    const top = (150 + 60 * this.skill) * RAD;
    const spring = (v: number, miss: number) => clamp(v + (fast * fast * miss - fast * v) * DT, -top, top);
    this.turning.yaw = spring(this.turning.yaw, angleDelta(this.yaw, yawOf(d.x, d.z) + this.wobble.yaw));
    this.turning.pitch = spring(this.turning.pitch, clamp(pitchOf(d.x, d.y, d.z) + this.wobble.pitch, -1.3, 1.3) - this.pitch);
    this.yaw += this.turning.yaw * DT;
    this.pitch = clamp(this.pitch + this.turning.pitch * DT, -1.35, 1.35);
    // While Attack is held the view goes with the target: `followPrey` in client/game.ts.
    if (!this.holding || !this.foe) return;
    const eye = lens(f, this.yaw, this.pitch);
    const p = this.foe.body;
    const dy = angleDelta(this.yaw, yawOf(p.x - eye.x, p.z - eye.z));
    const dp = pitchOf(p.x - eye.x, p.y - eye.y, p.z - eye.z) - this.pitch;
    const miss = Math.hypot(dy, dp) || 1;
    const pull = Math.min(1 - Math.exp(-DT * 9), (4.2 * DT) / miss);
    this.yaw += dy * pull;
    this.pitch = clamp(this.pitch + dp * pull, -1.35, 1.35);
  }
}

interface Result {
  germ: string;
  /** Seconds after leaving the needle, or null if it never happened. */
  out: number | null;
  cell: number | null;
  hit: number | null;
  kill: number | null;
  /** For each fight in which it took at least a quarter of somebody's health: how long until the kill, or null. */
  fights: (number | null)[];
  kills: number;
  cells: number;
  lived: number;
  place: number;
  end: string;
  /** Ticks in blood, tissue and cells. */
  spent: [number, number, number];
}

function playOne(n: number, world: Match["world"], nav: Match["nav"]): Result {
  const m = new Match("solo", [{ name: "Newcomer", germ: GERMS[n % 6], tint: 0, team: 0, touch: device === "touch" }], 900 + n * 31, world, nav);
  const f = m.fighters[0];
  const me = new Newcomer(makeRng(n * 13 + 5), (n * 0.37) % 1, m);
  const r: Result = { germ: f.germ, out: null, cell: null, hit: null, kill: null, fights: [], kills: 0, cells: 0, lived: 0, place: 0, end: "won", spent: [0, 0, 0] };
  const open = new Map<number, { from: number; last: number; dealt: number }>();
  let left = 0;
  while (!m.over && f.life !== "dead" && m.tickNo < 420 * TICK_HZ) {
    m.receive(f, me.play(m, f, m.tickNo));
    m.tick();
    if (f.life !== "riding" && left === 0) left = m.tickNo;
    const t = (m.tickNo - left) / TICK_HZ;
    if (f.life === "alive") {
      r.spent[f.where === TUBE ? 0 : f.where === TISSUE ? 1 : 2]++;
      if (f.where !== TUBE) r.out ??= t;
    }
    for (const e of m.drain()) {
      if (e.e === "burst" && e.by === f.id) r.cell ??= t;
      if (e.e === "hit" && e.to === f.id && e.by !== null) me.hurtBy = { by: m.fighters[e.by], tick: m.tickNo };
      if (e.e === "hit" && e.by === f.id && e.to !== f.id) {
        r.hit ??= t;
        me.fought = { who: m.fighters[e.to], tick: m.tickNo };
        const o = open.get(e.to) ?? { from: m.tickNo, last: 0, dealt: 0 };
        open.set(e.to, { from: o.from, last: m.tickNo, dealt: o.dealt + e.dmg });
      }
      if (e.e !== "kill") continue;
      if (e.to === f.id) r.end = e.by !== null && e.w !== "fever" ? "germs" : e.w;
      const o = open.get(e.to);
      if (e.by === f.id && e.to !== f.id) {
        r.kill ??= t;
        r.kills++;
        if (o) r.fights.push((m.tickNo - o.from) / TICK_HZ);
      } else if (o && o.dealt > 25) r.fights.push(null);
      open.delete(e.to);
    }
    // Seven seconds without a hit: it got away.
    for (const [id, o] of open) if (m.tickNo - o.last > 7 * TICK_HZ) {
      if (o.dealt > 25) r.fights.push(null);
      open.delete(id);
    }
  }
  return { ...r, cells: f.infected, lived: (m.tickNo - left) / TICK_HZ, place: f.place || m.fighters.filter((o) => o.inPlay).length + 1 };
}

const total = Number(count);
const PARTS = 4;
if (part !== undefined) {
  const { world, nav } = await loadBody();
  const list: Result[] = [];
  for (let n = Number(part); n < total; n += PARTS) list.push(playOne(n, world, nav));
  console.log(JSON.stringify(list));
} else {
  const outs = await Promise.all(Array.from({ length: PARTS }, async (_, k) => new Response(Bun.spawn(["bun", process.argv[1], count, device, button, String(k)], { stderr: "inherit" }).stdout).text()));
  const all = outs.flatMap((s) => JSON.parse(s) as Result[]);
  const mean = (l: number[]) => (l.reduce((a, b) => a + b, 0) / Math.max(1, l.length)).toFixed(1);
  const at = (l: (number | null)[], k: number) => (l.length === 0 ? "-" : (([...l].map((x) => x ?? Infinity).sort((a, b) => a - b)[Math.floor(l.length * k)] ?? Infinity).toFixed(1).replace("Infinity", "never")));
  const share = (l: Result[], f: (r: Result) => boolean) => `${Math.round((l.filter(f).length / l.length) * 100)}%`;
  const line = (name: string, l: Result[]) => {
    const fights = l.flatMap((r) => r.fights);
    const won = fights.filter((x) => x !== null);
    console.log(`${name.padEnd(10)} kills ${mean(l.map((r) => r.kills))} (none: ${share(l, (r) => r.kills === 0)})  fights won ${Math.round((won.length / Math.max(1, fights.length)) * 100)}% of ${(fights.length / l.length).toFixed(1)}, in ${at(won, 0.5)} s  cells ${mean(l.map((r) => r.cells))}  place ${at(l.map((r) => r.place), 0.5)}, won ${share(l, (r) => r.end === "won")}  lived ${at(l.map((r) => r.lived), 0.5)} s`);
  };
  console.log(`${all.length} clumsy beginners (${device}${button === "alone" ? ", who never press the action button" : ""}). Seconds after leaving the needle: half of them / nine in ten`);
  for (const [k, name] of [["out", "out of the blood"], ["cell", "first cell infected"], ["hit", "first hit landed"], ["kill", "first kill"]] as const) console.log(`  ${name.padEnd(20)} ${at(all.map((r) => r[k]), 0.5).padStart(6)} / ${at(all.map((r) => r[k]), 0.9)}`);
  const [blood, tissue, cells] = [0, 1, 2].map((i) => all.reduce((s, r) => s + r.spent[i], 0));
  console.log(`  time spent: blood ${Math.round((blood / (blood + tissue + cells)) * 100)}%, tissue ${Math.round((tissue / (blood + tissue + cells)) * 100)}%, cells ${Math.round((cells / (blood + tissue + cells)) * 100)}%`);
  line("all", all);
  for (const g of GERMS) line(g, all.filter((r) => r.germ === g));
  const ends = new Map<string, number>();
  for (const r of all) ends.set(r.end, (ends.get(r.end) ?? 0) + 1);
  console.log(`  ended by: ${[...ends].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("  ")}`);
}
