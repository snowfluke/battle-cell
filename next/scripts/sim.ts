import type { DeathCause, GameEvent } from "../shared/protocol.ts";
import { GERMS, TICK_HZ, type Mode } from "../shared/rules.ts";
import { ORGANS } from "../shared/world.ts";
import { Match } from "../server/match.ts";
import { loadBody } from "../server/body-file.ts";

/**
 * Plays matches between bots without a network and prints how they went:  bun scripts/sim.ts 30 solo
 * A third number picks other matches, so several runs side by side add up:  bun scripts/sim.ts 30 solo 1
 */
const count = Number(process.argv[2] ?? 20);
const mode = (process.argv[3] ?? "solo") as Mode;
const set = Number(process.argv[4] ?? 0);
const { world, nav } = await loadBody();
const deaths = new Map<DeathCause, number>();
const wins = new Map<string, number>();
const lengths: number[] = [];
const halves: number[] = [];
const totals = { infected: 0, immune: 0, revived: 0, took: 0, hits: 0 };
const lastOrgan = new Map<string, number>();
const where = [0, 0, 0];
const burnt = new Map<string, number>();
let ms = 0;
let ticks = 0;
let worst = 0;
for (let n = 0; n < count; n++) {
  const m = new Match(mode, [], 1000 + (n + set * 1000) * 77, world, nav);
  const seen = (e: GameEvent) => {
    if (e.e === "kill") {
      if (e.w === "fever") {
        const o = m.organOf(m.fighters[e.to].body);
        const k = o < 0 ? "trunk" : o === m.fever.order[4] ? "last organ" : "closed organ";
        burnt.set(k, (burnt.get(k) ?? 0) + 1);
      }
      deaths.set(e.w, (deaths.get(e.w) ?? 0) + 1);
      if (m.fighters.filter((f) => f.inPlay).length === 12) halves.push(m.tickNo / TICK_HZ);
    } else if (e.e === "burst" && e.by !== null) totals.infected++;
    else if (e.e === "cellkill") totals.immune++;
    else if (e.e === "revive") totals.revived++;
    else if (e.e === "took") totals.took++;
    else if (e.e === "hit") totals.hits++;
  };
  while (!m.over && m.tickNo < 420 * TICK_HZ) {
    const t = performance.now();
    m.tick();
    const d = performance.now() - t;
    ms += d;
    worst = Math.max(worst, d);
    ticks++;
    m.drain().forEach(seen);
    if (m.tickNo % 30 === 0) for (const f of m.fighters) if (f.life === "alive") where[f.where === -2 ? 0 : f.where === -1 ? 1 : 2]++;
  }
  if (!m.over) console.log(`match ${n} did not end:`, m.fighters.filter((f) => f.inPlay).map((f) => `${f.germ} in ${ORGANS[m.organOf(f.body)] ?? "trunk"} hp ${Math.round(f.health)}`));
  lengths.push(m.tickNo / TICK_HZ);
  lastOrgan.set(ORGANS[m.fever.order[4]], (lastOrgan.get(ORGANS[m.fever.order[4]]) ?? 0) + 1);
  for (const f of m.fighters) if (f.place === 1) wins.set(f.germ, (wins.get(f.germ) ?? 0) + 1);
}
lengths.sort((a, b) => a - b);
halves.sort((a, b) => a - b);
const mid = (l: number[]) => (l[Math.floor(l.length / 2)] ?? 0).toFixed(0);
const total = where.reduce((a, b) => a + b, 1);
console.log(`${count} ${mode} matches: ${lengths[0].toFixed(0)}-${lengths[lengths.length - 1].toFixed(0)} s, median ${mid(lengths)}; half are gone at ${mid(halves)} s`);
console.log(`  ${(ms / ticks).toFixed(2)} ms a tick, worst ${worst.toFixed(1)}`);
console.log(`  time spent: blood ${Math.round((where[0] / total) * 100)}%, tissue ${Math.round((where[1] / total) * 100)}%, in cells ${Math.round((where[2] / total) * 100)}%`);
console.log(`  deaths by: ${[...deaths].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("  ")}`);
console.log(`  fever deaths: ${[...burnt].map(([k, v]) => `${k} ${v}`).join("  ")}`);
console.log(`  a match: ${Object.entries(totals).map(([k, v]) => `${k} ${(v / count).toFixed(1)}`).join("  ")}`);
const share = (g: string) => ((wins.get(g) ?? 0) / Math.max(1, [...wins.values()].reduce((a, b) => a + b, 0))) * 100;
console.log(`  wins %: ${[...GERMS].sort((a, b) => share(b) - share(a)).map((g) => `${g} ${share(g).toFixed(0)}`).join("  ")}`);
