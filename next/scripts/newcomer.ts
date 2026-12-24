import { pickTarget } from "../shared/aim.ts";
import { BTN, type Input } from "../shared/body.ts";
import { feverDps, organStatus } from "../shared/fever.ts";
import { WEAPONS } from "../shared/items.ts";
import { angleDelta, clamp, gap, len3, makeRng, pitchOf, yawOf, type Rng, type V3 } from "../shared/math.ts";
import type { GameEvent } from "../shared/protocol.ts";
import { ASSIST, GERMS, TICK_HZ, type Mode } from "../shared/rules.ts";
import { ORGANS, TISSUE, TUBE } from "../shared/world.ts";
import { wayOut } from "../shared/wayout.ts";
import { preyOf } from "../server/combat.ts";
import type { Fighter } from "../server/fighter.ts";
import { Match } from "../server/match.ts";
import { loadBody } from "../server/body-file.ts";

/**
 * A made-up first-time player among bots:  bun scripts/newcomer.ts 60 [mouse|touch]
 * It reacts after 0.3 s, aims a few degrees off, swims straight at whatever is marked without knowing the way, holds attack when a
 * target is marked, never dashes and rarely uses its trait. If this one cannot infect, hit or live, neither will a real one.
 */
const count = Number(process.argv[2] ?? 60);
const touch = process.argv[3] === "touch";
const mode: Mode = "solo";
const { world, nav } = await loadBody();
const DELAY = 9;

class Newcomer {
  private yaw: number;
  private pitch = 0;
  private readonly memory: { p: V3; foe: boolean }[] = [];
  private wobble = 0;
  private last: V3 = { x: 0, y: 0, z: 0 };
  private stuck = 0;
  private lost = 0;
  private wanderYaw = 0;
  private wanderPitch = 0;
  private readonly leaveAt: number;
  private exitChoice: number | null = null;
  constructor(private readonly rng: Rng) {
    this.yaw = rng() * 6.28;
    this.leaveAt = rng() < 0.6 ? 0.2 + rng() * 0.8 : 2;
  }
  play(m: Match, f: Fighter, seq: number): Input {
    const input = (mz: number, buttons = 0): Input => ({ seq, mx: 0, mz, yaw: this.yaw, pitch: this.pitch, buttons, seenTick: m.tickNo - 5 });
    if (f.life === "riding") return input(0, m.depth > this.leaveAt ? BTN.leave : 0);
    const b = f.body;
    // What it wants, seen a third of a second ago.
    this.memory.push(this.want(m, f));
    const seen = this.memory.length > DELAY ? (this.memory.shift() as { p: V3; foe: boolean }) : this.memory[0];
    this.wobble += (this.rng() - 0.5) * 0.02;
    this.wobble *= 0.985;
    let to = seen.p;
    this.lost = Math.max(0, this.lost - 1);
    if (this.lost > 0) to = { x: b.x - Math.sin(this.wanderYaw) * 20, y: b.y + this.wanderPitch * 20, z: b.z - Math.cos(this.wanderYaw) * 20 };
    const dx = to.x - b.x;
    const dy = to.y - b.y;
    const dz = to.z - b.z;
    const turn = seen.foe ? 0.14 : 0.1;
    this.yaw += angleDelta(this.yaw, yawOf(dx, dz) + this.wobble) * turn;
    this.pitch = clamp(this.pitch + (pitchOf(dx, dy, dz) + this.wobble * 0.6 - this.pitch) * turn, -1.3, 1.3);
    if (gap(b, this.last) > 1.5 || f.where >= 0 || b.crossT > 0) {
      this.last = { x: b.x, y: b.y, z: b.z };
      this.stuck = 0;
    } else if (++this.stuck > 45) {
      this.stuck = 0;
      this.lost = 30 + Math.floor(this.rng() * 30);
      this.wanderYaw = this.rng() * 6.28;
      this.wanderPitch = this.rng() * 2 - 1;
    }
    const range = f.weapon ? WEAPONS[f.weapon.id].range : f.def.attack.range;
    const marked = pickTarget(b, this.yaw, this.pitch, range, touch ? ASSIST.touch : ASSIST.mouse, preyOf(m, f, range), m.space) !== null;
    this.markedFor = marked ? this.markedFor + 1 : 0;
    const buttons = (this.markedFor > DELAY ? BTN.attack : 0) | (marked && this.rng() < 0.004 ? BTN.trait : 0);
    const d = len3(dx, dy, dz);
    return input(f.where >= 0 ? 0 : seen.foe && d < range * 0.5 ? 0 : 1, buttons);
  }
  private markedFor = 0;
  private exit: V3 | null = null;

  private want(m: Match, f: Fighter): { p: V3; foe: boolean } {
    const b = f.body;
    const here = m.organOf(b);
    const ahead = { x: b.x - Math.sin(this.yaw) * 20, y: b.y, z: b.z - Math.cos(this.yaw) * 20 };
    if (f.where >= 0) return { p: ahead, foe: false };
    if (f.where === TUBE) {
      world.tube(b.x, b.y, b.z);
      if (world.nearTube >= 0 && world.data.tubes[world.nearTube].kind === "trunk") {
        // Signs go by. It takes most of them, unless the sign says the organ is closing.
        for (const [i, o] of world.data.organs.entries()) {
          const p = { x: o.mouth[0], y: o.mouth[1], z: o.mouth[2] };
          const flow = world.flow(b.x, b.y, b.z, { x: 0, y: 0, z: 0 });
          if (gap(p, b) > 190 || (p.x - b.x) * flow.x + (p.y - b.y) * flow.y + (p.z - b.z) * flow.z < 0) continue;
          const s = organStatus(m.fever, i, m.tickNo);
          if (s === "closed" || s === "closing") continue;
          if (this.exitChoice === null) this.exitChoice = this.rng();
          if (this.exitChoice < 0.7) return { p, foe: false };
        }
        this.exitChoice = null;
        const flow = world.flow(b.x, b.y, b.z, { x: 0, y: 0, z: 0 });
        return { p: { x: b.x + flow.x, y: b.y + flow.y, z: b.z + flow.z }, foe: false };
      }
      const burning = here >= 0 && organStatus(m.fever, here, m.tickNo) !== "open" && organStatus(m.fever, here, m.tickNo) !== "last";
      const flow = world.flow(b.x, b.y, b.z, { x: 0, y: 0, z: 0 });
      // In a small vessel it is told: push against the wall to get out. After a while it does.
      if (!burning && world.nearTube >= 0 && world.data.tubes[world.nearTube].kind !== "artery" && this.rng() < 0.5) {
        const n = world.tubeNormal(b.x, b.y, b.z, { x: 0, y: 0, z: 0 });
        return { p: { x: b.x + n.x * 20, y: b.y + n.y * 20, z: b.z + n.z * 20 }, foe: false };
      }
      return { p: { x: b.x + flow.x, y: b.y + flow.y, z: b.z + flow.z }, foe: false };
    }
    // Tissue. Danger first, as the screen shouts about it: into the nearest vessel.
    const s = here >= 0 ? organStatus(m.fever, here, m.tickNo) : "open";
    const left = here >= 0 ? (m.fever.at[m.fever.order.indexOf(here)] - m.tickNo) / TICK_HZ : 99;
    if (s === "closed" || (s === "closing" && left < 20)) {
      if (m.tickNo % 20 === 0 || !this.exit) this.exit = wayOut(m.space, b);
      if (this.exit) return { p: this.exit, foe: false };
    }
    if (s === "last" && feverDps(m.fever, world, b, m.tickNo) > 0) return { p: m.circle, foe: false };
    let best: { p: V3; foe: boolean } | null = null;
    let bestD = 1e9;
    for (const o of m.fighters) {
      if (o.team === f.team || o.life !== "alive" || o.where !== f.where || o.cloaked) continue;
      const d = gap(o.body, b);
      // The screen points at germs a good way off.
      if (d < 60 && d * 0.8 < bestD) {
        bestD = d * 0.8;
        best = { p: { x: o.body.x, y: o.body.y, z: o.body.z }, foe: true };
      }
    }
    for (const i of m.items.values()) {
      const d = gap(i, b);
      if (i.where === TISSUE && d < 26 && d < bestD && !(i.kind === "sugar" && f.health >= f.maxHealth)) {
        bestD = d;
        best = { p: i, foe: false };
      }
    }
    // The nearest cell carries a sign.
    let cell: V3 | null = null;
    let cellD = 60;
    for (const [c, id] of nav.cellSpot) {
      const p = nav.spots[id];
      if (m.space.burst[c] || p.organ !== here) continue;
      const d = gap(p, b);
      if (d < cellD) {
        cellD = d;
        cell = { x: world.data.cells[c].p[0], y: world.data.cells[c].p[1], z: world.data.cells[c].p[2] };
      }
    }
    if (cell && cellD * 0.9 < bestD) best = { p: cell, foe: false };
    return best ?? { p: ahead, foe: false };
  }
}

const mid = (l: number[]) => (l.length === 0 ? "-" : [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)].toFixed(1));
const share = (n: number) => `${Math.round((n / count) * 100)}%`;
const first = { hit: [] as number[], hurt: [] as number[], infect: [] as number[], item: [] as number[] };
const life: number[] = [];
const places: number[] = [];
const kills: number[] = [];
const infected: number[] = [];
const fights: number[] = [];
const killers = new Map<string, number>();
/** For those the fever got: where, and how many were still alive. */
const burnt: string[] = [];
/** For those who never infected anything: where they spent their time. */
const never: string[] = [];
let early = 0;
let hits = 0;
let attacks = 0;
for (let n = 0; n < count; n++) {
  const m = new Match(mode, [{ name: "Newcomer", germ: GERMS[n % 6], tint: 0, team: 0, touch }], 500 + n * 31, world, nav);
  const f = m.fighters[0];
  const me = new Newcomer(makeRng(n * 13 + 5));
  let out = 0;
  let foughtFrom = -1;
  const way: string[] = [];
  const got = { hit: false, hurt: false, infect: false, item: false };
  while (!m.over && f.life !== "dead" && m.tickNo < 420 * TICK_HZ) {
    m.receive(f, me.play(m, f, m.tickNo));
    const before = f.attacks;
    m.tick();
    if (f.attacks !== before) attacks++;
    if (f.life !== "riding" && out === 0) out = m.tickNo;
    const t = (m.tickNo - out) / TICK_HZ;
    if (m.tickNo % 30 === 0 && f.life === "alive") {
      const here = `${f.where === TUBE ? "blood" : f.where === TISSUE ? "tissue" : "cell"} ${ORGANS[m.organOf(f.body)] ?? "trunk"}`;
      if (!way[way.length - 1]?.endsWith(here)) way.push(`${Math.round(t)}s ${here}`);
    }
    for (const e of m.drain() as GameEvent[]) {
      if (e.e === "hit" && e.by === f.id) {
        hits++;
        if (!got.hit) first.hit.push(t);
        got.hit = true;
      }
      if (e.e === "hit" && e.to === f.id && e.w !== "fever" && e.w !== "medicine") {
        if (!got.hurt) first.hurt.push(t);
        got.hurt = true;
        if (foughtFrom < 0 || m.tickNo - foughtFrom > 12 * TICK_HZ) foughtFrom = m.tickNo;
      }
      if (e.e === "burst" && e.by === f.id && !got.infect) {
        first.infect.push(t);
        got.infect = true;
      }
      if (e.e === "took" && e.by === f.id && !got.item) {
        first.item.push(t);
        got.item = true;
      }
      if (e.e === "kill" && e.to === f.id) {
        const by = e.by !== null && e.w !== "fever" ? "germs" : e.w;
        killers.set(by, (killers.get(by) ?? 0) + 1);
        if (e.w === "fever") {
          const o = m.organOf(f.body);
          burnt.push(`${o < 0 ? "great vessels" : o === m.fever.order[4] ? "last circle" : `closed ${ORGANS[o]}`} at ${Math.round((m.tickNo - m.emptyTick) / TICK_HZ)} s with ${m.fighters.filter((x) => x.inPlay).length} left (${f.where === TUBE ? "in blood" : f.where === TISSUE ? "in tissue" : "in a cell"})`);
        }
        if (foughtFrom >= 0) fights.push((m.tickNo - foughtFrom) / TICK_HZ);
      }
    }
  }
  const lived = (m.tickNo - out) / TICK_HZ;
  life.push(lived);
  if (lived < 30) early++;
  if (f.infected === 0) never.push(`${f.germ}: ${way.join(" > ")}`);
  places.push(f.place || m.fighters.filter((o) => o.inPlay).length + 1);
  kills.push(f.kills);
  infected.push(f.infected);
}
const mean = (l: number[]) => (l.reduce((a, b) => a + b, 0) / l.length).toFixed(1);
console.log(`${count} first-time players (${touch ? "touch" : "mouse"}):`);
console.log(`  first cell infected after ${mid(first.infect)} s (${share(first.infect.length)} managed it), ${mean(infected)} cells a match`);
console.log(`  first item after ${mid(first.item)} s (${share(first.item.length)})`);
console.log(`  first hit landed after ${mid(first.hit)} s (${share(first.hit.length)}), ${(hits / Math.max(1, attacks)).toFixed(2)} hits per attack, ${mean(kills)} kills a match`);
console.log(`  first hit taken after ${mid(first.hurt)} s; from first blow to death ${mid(fights)} s`);
console.log(`  lived ${mid(life)} s (dead within 30 s: ${share(early)}); place ${mid(places)} of 24, won ${places.filter((p) => p === 1).length}`);
console.log(`  killed by ${[...killers].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("  ")}`);
if (burnt.length > 0) console.log(`  the fever got them in the ${burnt.join(", ")}`);
if (never.length > 0) console.log(`  never infected anything:\n    ${never.join("\n    ")}`);
