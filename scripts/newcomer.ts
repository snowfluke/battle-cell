import { Pilot, type Act } from "../shared/act.ts";
import { NO_MARK, cellMark, lensOf, offAxis } from "../shared/aim.ts";
import { BTN, RUN, type Input } from "../shared/body.ts";
import { mustRun, nextCircle, safety, timeToGo } from "../shared/fever.ts";
import { FIGHT, Fight, type Candidate } from "../shared/fight.ts";
import { WEAPONS, takes } from "../shared/items.ts";
import { angleDelta, clamp, gap, lookDir, makeRng, pitchOf, yawOf, type Rng, type V3 } from "../shared/math.ts";
import { ASSIST, DT, GERMS, IMMUNE, TICK_HZ } from "../shared/rules.ts";
import { OPEN } from "../shared/land.ts";
import { WayIn, along } from "../shared/ways.ts";
import type { Fighter } from "../server/fighter.ts";
import type { Ground } from "../server/ground.ts";
import { loadLand } from "../server/land-file.ts";
import { Match } from "../server/match.ts";
import { inviting, sceneOf } from "./scene.ts";

/**
 * Made-up first-time players among bots:  bun scripts/newcomer.ts 240 [mouse|touch] [all|worst|alone]
 *
 * They are clumsy on purpose, from hopeless to decent: they take a third of a second to a second and a half to react, turn 70 to 210 degrees a second and
 * overshoot, aim 3 to 15 degrees off, know only what is on the screen, hold "ahead" all the time (in cells and in fights as well), never jump, and hardly ever
 * dash or use their trait. They come down wherever the wind takes them, or at some place whose name they know, and run into the circle a few seconds after they were told to. Half of them click instead of holding the button. They press the action button late, whatever it says,
 * and half of them in the middle of a fight as well. `worst`: only the hopeless ones. `alone`: they never press the action button.
 *
 * If these cannot infect or kill, real people cannot either. Three times this script has found the game easy when its owner had
 * not killed anybody: because it aimed well, because it aimed from the germ and not from the lens, and because it noticed every enemy at once, held the
 * button and never pressed the wrong thing. What it leaves out because "nobody would do that" is where the game is broken.
 */
const [count = "240", device = "mouse", who = "all", part] = process.argv.slice(2);
const RAD = Math.PI / 180;

function onScreen(eye: V3, yaw: number, pitch: number, p: V3): boolean {
  const [x, y, z] = [p.x - eye.x, p.y - eye.y, p.z - eye.z];
  return Math.abs(angleDelta(yaw, yawOf(x, z))) < 45 * RAD && Math.abs(pitchOf(x, y, z) - pitch) < 30 * RAD;
}

class Newcomer {
  readonly pilot: Pilot;
  private readonly fight: Fight;
  yaw: number;
  private pitch = -0.1;
  private turning = { yaw: 0, pitch: 0 };
  private wobble = { yaw: 0, pitch: 0 };
  /** Ticks to react to something new. */
  private readonly react: number;
  private readonly leaveAt: number;
  private readonly clicks: boolean;
  /** Presses the action button in a fight as well. */
  private readonly eager: boolean;
  /** For how many ticks each enemy has been seen, more or less. */
  private readonly noticed = new Map<number, number>();
  private foe: Fighter | null = null;
  private lostT = 0;
  /** Looks since somebody out of sight began to hurt them. */
  private struck = 0;
  private down = false;
  private downT = 0;
  private lit = "";
  private litT = 0;
  private notices = false;
  private presses = 0;
  /** Ticks for which the screen has told them to get into the circle. */
  private warned = 0;
  /** Where they want to come down, or null for wherever that is. */
  private readonly aim: { x: number; z: number } | null;
  /** The way into the circle, once the screen says that it is time. */
  private way: ReturnType<WayIn["from"]> = null;
  private readonly wayIn: WayIn;
  private stuck = 0;
  private wander = 0;
  private to: V3 = { x: 0, y: 0, z: 0 };
  private last: V3 = { x: 0, y: 0, z: 0 };
  hurtBy: { by: Fighter; tick: number } | null = null;

  constructor(private readonly rng: Rng, readonly skill: number, match: Match) {
    this.pilot = new Pilot(match.ground.ways);
    this.fight = new Fight(match.ground.ways);
    this.wayIn = new WayIn(match.ground.ways);
    const { places } = match.space.land.data;
    const [x, z] = places[Math.floor(rng() * places.length)].at;
    this.aim = rng() < 0.7 ? { x, z } : null;
    this.react = Math.round((1.6 - 1.25 * skill) * TICK_HZ);
    this.yaw = rng() * 6.28;
    this.clicks = who === "worst" || rng() < 0.5;
    this.eager = who === "worst" || rng() < 0.5;
    // Most press "Jump" as soon as they have understood it, wherever that is. Two in ten stay in the needle until it is empty.
    this.leaveAt = who !== "alone" && rng() < 0.8 ? 0.05 + rng() * rng() * 0.6 : 2;
  }
  private gauss(): number {
    return Math.sqrt(-2 * Math.log(this.rng() + 1e-12)) * Math.cos(6.283185 * this.rng());
  }

  play(m: Match, f: Fighter, seq: number): Input {
    const input = (o: Partial<Input>): Input => ({ seq, mx: 0, mz: 1, yaw: this.yaw, pitch: this.pitch, buttons: 0, seenTick: m.tickNo - 5, target: NO_MARK, ...o });
    if (f.life === "riding") return input({ mz: 0, buttons: m.depth > this.leaveAt ? BTN.leave : 0 });
    if (f.body.glide) {
      const [dx, dz] = this.aim ? [this.aim.x - f.body.x, this.aim.z - f.body.z] : [0, 0];
      const far = Math.hypot(dx, dz);
      if (far > 5) this.yaw += clamp(angleDelta(this.yaw, yawOf(dx, dz)), -1.6 * DT, 1.6 * DT);
      return input({ mz: this.aim && far < 12 ? 0 : 1, pitch: -0.4 });
    }
    const eye = lensOf(f.body, this.yaw, this.pitch, m.space);
    this.watch(m, f, eye);
    this.steer(m, f, eye);
    this.hand(m, eye);
    const { fight } = this;
    if (fight.look(this.sight(m, f, eye))) this.pilot.letGo();
    const { marked } = fight;
    // On a phone whoever is marked and in reach is attacked without being told to.
    const attacks = fight.fires(this.down || (device === "touch" && marked?.reached === true && marked.germ !== null && !f.weapon), this.down && this.downT === 0, f.weapon !== null);
    let buttons = attacks ? BTN.attack : 0;
    if (this.rng() < DT / 60) buttons |= BTN.dash;
    if (fight.on && this.rng() < DT / 20) buttons |= BTN.trait;
    if (who !== "alone") this.press(m, f);
    const keys = fight.steer({ mx: 0, mz: 1, yaw: this.yaw, pitch: this.pitch, buttons }, f.body, m.space);
    const { led: _, ...driven } = this.pilot.drive(sceneOf(m, f, { yaw: this.yaw, pitch: this.pitch, way: this.way }), f.body, keys);
    return input({ ...driven, target: marked?.mark ?? NO_MARK });
  }

  private sight(m: Match, f: Fighter, eye: V3): Parameters<Fight["look"]>[0] {
    const list: Candidate[] = m.fighters.filter((o) => o.team !== f.team && (o.life === "alive" || o.life === "spore") && !o.body.glide).map((o) => ({ x: o.body.x, y: o.body.y, z: o.body.z, where: o.where, r: 1, mark: o.id, germ: o.id, immune: null, safe: m.tickNo < o.safeUntil, faint: o.cloaked }));
    for (const c of m.immune.cells) if (c.team !== f.team && (c.mood !== "calm" || gap(c, f.body) < c.rule.r + 7)) list.push({ x: c.x, y: c.y, z: c.z, where: c.where, r: IMMUNE[c.kind].r * 0.8, mark: cellMark(c.id), germ: null, immune: c.id, second: c.kind !== "twin" });
    return {
      space: m.space, from: f.body, eye, yaw: this.yaw, pitch: this.pitch, range: f.weapon ? WEAPONS[f.weapon.id].range : f.def.attack.range, cone: device === "touch" ? ASSIST.touch : ASSIST.mouse, list,
      hurtBy: this.hurtBy && m.tickNo - this.hurtBy.tick < 3 * TICK_HZ ? this.hurtBy.by.id : null, held: this.down, sent: this.pilot.going !== null, runs: lookDir(this.yaw, 0), flick: 0, now: m.tickNo * DT,
    };
  }
  /** The same choice the screen makes: in a cell the button only lights up when there is danger. */
  private get shown(): Act | null {
    return this.pilot.going ?? this.pilot.offer;
  }
  private press(m: Match, f: Fighter): void {
    const danger = m.immune.doomed.has(f.where);
    const lit = this.pilot.going || (f.where >= 0 && this.shown?.do === "out" && !danger) ? "" : inviting(this.shown);
    if (lit !== this.lit) {
      this.lit = lit;
      this.litT = 0;
      this.notices = this.rng() < 0.45 + this.skill * 0.45;
      return;
    }
    if (lit === "") return;
    this.litT++;
    // The first time it takes a while to understand what it is for.
    const late = this.react + (this.presses < 2 ? 1.5 : 0.3) * TICK_HZ;
    if (!this.notices && this.litT % (4 * TICK_HZ) === 0) this.notices = true;
    if ((this.fight.on && !this.eager) || !this.notices || this.litT < late) return;
    this.fight.stop();
    this.pilot.press();
    this.presses++;
    this.litT = 0;
  }

  // ---------- Eyes and hands ----------

  /** What the screen shows of an enemy: itself, or its shape through whatever is in between. */
  private sees(f: Fighter, o: Fighter, eye: V3): boolean {
    // In a cell they mind whoever is in it with them, and nobody else.
    return o.life === "alive" && !o.cloaked && !o.body.glide && (f.where < 0 || o.where === f.where) && gap(o.body, f.body) < FIGHT.through && onScreen(eye, this.yaw, this.pitch, o.body);
  }
  private watch(m: Match, f: Fighter, eye: V3): void {
    if (this.foe && this.foe.life === "alive" && this.sees(f, this.foe, eye)) this.lostT = 0;
    else if (this.foe && (this.foe.life !== "alive" || ++this.lostT > this.react)) this.foe = null;
    if (m.tickNo % 5 !== 0) return;
    for (const o of m.fighters) {
      if (o.team === f.team) continue;
      const t = (this.noticed.get(o.id) ?? 0) + (this.sees(f, o, eye) ? 5 : -2);
      this.noticed.set(o.id, clamp(t, 0, this.react + 20));
    }
    if (this.foe) return;
    // An arrow with a name points at whoever hurts them. After a moment they turn round.
    const h = this.hurtBy;
    if (h && h.by.life === "alive" && m.tickNo - h.tick < 3 * TICK_HZ && gap(h.by.body, f.body) < FIGHT.through) {
      if (++this.struck > this.react) this.foe = h.by;
      return;
    }
    this.struck = 0;
    this.foe = m.fighters.filter((o) => o.team !== f.team && (this.noticed.get(o.id) ?? 0) >= this.react && this.sees(f, o, eye)).sort((a, b) => gap(a.body, f.body) - gap(b.body, f.body))[0] ?? null;
  }
  /** The finger on the button. They press once the enemy is about in the middle, and again when nothing comes of it. */
  private hand(m: Match, eye: V3): void {
    this.downT++;
    const on = this.foe !== null && offAxis(eye, this.yaw, this.pitch, this.foe.body) < 0.35;
    if (this.down) {
      if (this.clicks ? this.downT > 3 : !this.foe) {
        this.down = false;
        this.downT = 0;
      }
    } else if (on && this.downT > (this.clicks ? 12 : 4) && !(this.clicks && this.fight.on && m.tickNo % 30 > 0)) {
      this.down = true;
      this.downT = 0;
    }
  }
  /** Where it would like to look, and a hand that does not quite get it there. */
  private steer(m: Match, f: Fighter, eye: V3): void {
    const b = f.body;
    if (gap(b, this.last) > 1.5 || f.where >= 0 || b.crossT > 0 || this.fight.on) {
      this.last = { x: b.x, y: b.y, z: b.z };
      this.stuck = 0;
    } else if (++this.stuck > 60) {
      this.stuck = 0;
      this.wander = 30 + Math.floor(this.rng() * 30);
      const a = this.rng() * 6.28;
      this.to = { x: b.x + Math.cos(a) * 60, y: b.y, z: b.z + Math.sin(a) * 60 };
    }
    // "Get into the circle", with an arrow: they do, a while after they have read it.
    const goal = nextCircle(m.fever, m.tickNo) ?? m.circle;
    const way = safety(goal, b.x, b.z) < 0 ? this.wayIn.from(b, goal) : null;
    const late = way !== null && (safety(m.circle, b.x, b.z) < 0 || timeToGo(m.fever, m.tickNo, along(b, way, 0).length / RUN));
    this.way = way && mustRun(m.fever, b, m.tickNo, along(b, way, 0).length) ? way : null;
    this.warned = late ? this.warned + 1 : 0;
    const flees = this.warned > this.react + 2 * TICK_HZ;
    let to: V3 | null = null;
    // People bring an enemy to the middle of the picture, and that is seen from the lens.
    let from: V3 = b;
    if (this.foe) {
      to = this.foe.body;
      from = eye;
    } else if (this.wander > 0) {
      this.wander--;
      ({ to } = this);
    } else if (flees) {
      const sign = along(b, way ?? [], 45);
      to = { x: sign.x, y: b.y, z: sign.z };
    } else {
      const items = [...m.items.values()].filter((i) => i.where === f.where && gap(i, b) < 26 && takes(f, i) && onScreen(eye, this.yaw, this.pitch, i)).sort((p, q) => gap(p, b) - gap(q, b));
      const sign = this.shown?.do === "enter" ? this.shown.at : null;
      to = items[0] ?? sign;
    }
    const d = to ? { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z } : lookDir(this.yaw, 0);
    const k = DT / 0.5;
    const off = (15 - 12 * this.skill) * RAD;
    this.wobble.yaw += -this.wobble.yaw * k + this.gauss() * off * Math.sqrt(2 * k);
    this.wobble.pitch += -this.wobble.pitch * k + this.gauss() * off * 0.7 * Math.sqrt(2 * k);
    const fast = 6 + 2 * this.skill;
    const top = (70 + 140 * this.skill) * RAD;
    const spring = (v: number, miss: number) => clamp(v + (fast * fast * miss - fast * v) * DT, -top, top);
    this.turning.yaw = spring(this.turning.yaw, angleDelta(this.yaw, yawOf(d.x, d.z) + this.wobble.yaw));
    this.turning.pitch = spring(this.turning.pitch, clamp(pitchOf(d.x, d.y, d.z) + this.wobble.pitch, -1.3, 1.3) - this.pitch);
    this.yaw += this.turning.yaw * DT;
    this.pitch = clamp(this.pitch + this.turning.pitch * DT, -1.35, 1.35);
    // The view goes with whoever the germ is at: `followPrey` in client/game.ts.
    const t = this.fight.on ? this.fight.marked : null;
    if (!t) return;
    const dy = angleDelta(this.yaw, yawOf(t.x - eye.x, t.z - eye.z));
    const dp = pitchOf(t.x - eye.x, t.y - eye.y, t.z - eye.z) - this.pitch;
    const pull = Math.min(1 - Math.exp(-DT * 9), (4.2 * DT) / (Math.hypot(dy, dp) || 1));
    this.yaw += dy * pull;
    this.pitch = clamp(this.pitch + dp * pull, -1.35, 1.35);
  }
}

interface Result {
  germ: string;
  /** Seconds after coming down, or null if it never happened. */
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
  /** Ticks in the air, on foot, in rivers and in cells. */
  spent: [number, number, number, number];
  /** Seconds after coming down until the first enemy is within sight, and units run. */
  met: number | null;
  ran: number;
}

function playOne(n: number, ground: Ground): Result {
  const m = new Match("solo", [{ name: "Newcomer", germ: GERMS[n % 6], tint: 0, team: 0, touch: device === "touch" }], 900 + n * 31, ground);
  const f = m.fighters[0];
  const me = new Newcomer(makeRng(n * 13 + 5), who === "worst" ? 0 : (n * 0.37) % 1, m);
  const r: Result = { germ: f.germ, met: null, ran: 0, cell: null, hit: null, kill: null, fights: [], kills: 0, cells: 0, lived: 0, place: 0, end: "won", spent: [0, 0, 0, 0] };
  const open = new Map<number, { from: number; last: number; dealt: number }>();
  let left = 0;
  let at = { x: 0, z: 0 };
  while (!m.over && f.life !== "dead" && m.tickNo < 420 * TICK_HZ) {
    m.receive(f, me.play(m, f, m.tickNo));
    m.tick();
    if (f.life !== "riding" && !f.body.glide && left === 0) {
      left = m.tickNo;
      at = { x: f.body.x, z: f.body.z };
    }
    const t = (m.tickNo - left) / TICK_HZ;
    if (f.life === "alive") {
      r.spent[f.body.glide ? 0 : f.where !== OPEN ? 3 : m.space.drifts(f.body) ? 2 : 1]++;
      if (left > 0) {
        r.ran += Math.hypot(f.body.x - at.x, f.body.z - at.z);
        at = { x: f.body.x, z: f.body.z };
        if (r.met === null && m.fighters.some((o) => o !== f && o.life === "alive" && !o.body.glide && gap(o.body, f.body) < FIGHT.through)) r.met = t;
      }
    }
    for (const e of m.drain()) {
      if (e.e === "burst" && e.by === f.id) r.cell ??= t;
      if (e.e === "hit" && e.to === f.id && e.by !== null) me.hurtBy = { by: m.fighters[e.by], tick: m.tickNo };
      if (e.e === "hit" && e.by === f.id && e.to !== f.id) {
        r.hit ??= t;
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
  const ground = await loadLand();
  const list: Result[] = [];
  for (let n = Number(part); n < total; n += PARTS) list.push(playOne(n, ground));
  console.log(JSON.stringify(list));
} else {
  const outs = await Promise.all(Array.from({ length: PARTS }, async (_, k) => new Response(Bun.spawn(["bun", process.argv[1], count, device, who, String(k)], { stderr: "inherit" }).stdout).text()));
  const all = outs.flatMap((s) => JSON.parse(s) as Result[]);
  const mean = (l: number[]) => (l.reduce((a, b) => a + b, 0) / Math.max(1, l.length)).toFixed(1);
  const at = (l: (number | null)[], k: number) => (l.length === 0 ? "-" : (([...l].map((x) => x ?? Infinity).sort((a, b) => a - b)[Math.floor(l.length * k)] ?? Infinity).toFixed(1).replace("Infinity", "never")));
  const share = (l: Result[], f: (r: Result) => boolean) => `${Math.round((l.filter(f).length / l.length) * 100)}%`;
  const line = (name: string, l: Result[]) => {
    const fights = l.flatMap((r) => r.fights);
    const won = fights.filter((x) => x !== null);
    console.log(`${name.padEnd(10)} kills ${mean(l.map((r) => r.kills))} (none: ${share(l, (r) => r.kills === 0)})  fights won ${Math.round((won.length / Math.max(1, fights.length)) * 100)}% of ${(fights.length / l.length).toFixed(1)}, in ${at(won, 0.5)} s  cells ${mean(l.map((r) => r.cells))}  place ${at(l.map((r) => r.place), 0.5)}, won ${share(l, (r) => r.end === "won")}  lived ${at(l.map((r) => r.lived), 0.5)} s`);
  };
  console.log(`${all.length} clumsy beginners (${device}${who === "alone" ? ", who never press the action button" : who === "worst" ? ", only the hopeless ones" : ""}). Seconds after coming down: half of them / nine in ten`);
  for (const [k, name] of [["met", "first enemy near"], ["cell", "first cell infected"], ["hit", "first hit landed"], ["kill", "first kill"]] as const) console.log(`  ${name.padEnd(20)} ${at(all.map((r) => r[k]), 0.5).padStart(6)} / ${at(all.map((r) => r[k]), 0.9)}`);
  const spent = [0, 1, 2, 3].map((i) => all.reduce((s, r) => s + r.spent[i], 0));
  const whole = spent.reduce((a, b) => a + b, 0);
  console.log(`  time spent: coming down ${Math.round((spent[0] / whole) * 100)}%, on foot ${Math.round((spent[1] / whole) * 100)}%, in rivers ${Math.round((spent[2] / whole) * 100)}%, in cells ${Math.round((spent[3] / whole) * 100)}%; ${Math.round(all.reduce((s, r) => s + r.ran, 0) / all.length)} units run`);
  console.log(`  dead within a minute: ${share(all, (r) => r.end !== "won" && r.lived < 60)}`);
  line("all", all);
  for (const g of GERMS) line(g, all.filter((r) => r.germ === g));
  const ends = new Map<string, number>();
  for (const r of all) ends.set(r.end, (ends.get(r.end) ?? 0) + 1);
  console.log(`  ended by: ${[...ends].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("  ")}`);
}
