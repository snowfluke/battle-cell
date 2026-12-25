import type { DeathCause, GameEvent } from "../shared/protocol.ts";
import { GERMS, TICK_HZ, type Mode } from "../shared/rules.ts";
import { OPEN } from "../shared/land.ts";
import { Match } from "../server/match.ts";
import { loadLand } from "../server/land-file.ts";

/**
 * Plays matches between bots without a network and prints how they went:  bun scripts/sim.ts 30 solo
 * A third number picks other matches, so several runs side by side add up:  bun scripts/sim.ts 30 solo 1
 */
const count = Number(process.argv[2] ?? 20);
const mode = (process.argv[3] ?? "solo") as Mode;
const set = Number(process.argv[4] ?? 0);
const ground = await loadLand();
const deaths = new Map<DeathCause, number>();
const wins = new Map<string, number>();
const lengths: number[] = [];
const halves: number[] = [];
const totals = { infected: 0, immune: 0, revived: 0, took: 0, hits: 0 };
const landed = new Map<string, number>();
const where = [0, 0, 0, 0];
/** Metres run, and how many fights each match has at each time. */
let ran = 0;
const kills: number[] = [];
let ms = 0;
let ticks = 0;
let worst = 0;
for (let n = 0; n < count; n++) {
  const m = new Match(mode, [], 1000 + (n + set * 1000) * 77, ground);
  const last = m.fighters.map((f) => ({ x: f.body.x, z: f.body.z, down: false }));
  const seen = (e: GameEvent) => {
    if (e.e === "kill") {
      kills.push(m.tickNo / TICK_HZ - 32);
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
    if (m.tickNo % 30 === 0) for (const f of m.fighters) if (f.life === "alive") {
      where[f.body.glide ? 0 : f.where !== OPEN ? 3 : m.space.drifts(f.body) ? 2 : 1]++;
      const l = last[f.id];
      if (!f.body.glide) {
        if (l.down) ran += Math.hypot(f.body.x - l.x, f.body.z - l.z);
        else {
          const p = ground.land.place(f.body.x, f.body.z);
          const name = p < 0 ? "open" : ground.land.data.places[p].id;
          landed.set(name, (landed.get(name) ?? 0) + 1);
        }
        Object.assign(l, { x: f.body.x, z: f.body.z, down: true });
      }
    }
  }
  if (!m.over) console.log(`match ${n} did not end:`, m.fighters.filter((f) => f.inPlay).map((f) => `${f.germ} at ${Math.round(f.body.x)},${Math.round(f.body.z)} hp ${Math.round(f.health)}`));
  lengths.push(m.tickNo / TICK_HZ);
  for (const f of m.fighters) if (f.place === 1) wins.set(f.germ, (wins.get(f.germ) ?? 0) + 1);
}
lengths.sort((a, b) => a - b);
halves.sort((a, b) => a - b);
const mid = (l: number[]) => (l[Math.floor(l.length / 2)] ?? 0).toFixed(0);
const total = where.reduce((a, b) => a + b, 1);
console.log(`${count} ${mode} matches: ${lengths[0].toFixed(0)}-${lengths[lengths.length - 1].toFixed(0)} s, median ${mid(lengths)}; half are gone at ${mid(halves)} s`);
console.log(`  ${(ms / ticks).toFixed(2)} ms a tick, worst ${worst.toFixed(1)}`);
console.log(`  time spent: coming down ${Math.round((where[0] / total) * 100)}%, on foot ${Math.round((where[1] / total) * 100)}%, in rivers ${Math.round((where[2] / total) * 100)}%, in cells ${Math.round((where[3] / total) * 100)}%; ${(ran / total).toFixed(1)} units a second`);
console.log(`  came down: ${[...landed].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("  ")}`);
kills.sort((a, b) => a - b);
console.log(`  kills in each 30 s after the needle: ${Array.from({ length: 11 }, (_, i) => (kills.filter((k) => k >= i * 30 - 12 && k < i * 30 + 18).length / count).toFixed(1)).join(" ")}`);
console.log(`  deaths by: ${[...deaths].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("  ")}`);
console.log(`  a match: ${Object.entries(totals).map(([k, v]) => `${k} ${(v / count).toFixed(1)}`).join("  ")}`);
const share = (g: string) => ((wins.get(g) ?? 0) / Math.max(1, [...wins.values()].reduce((a, b) => a + b, 0))) * 100;
console.log(`  wins %: ${[...GERMS].sort((a, b) => share(b) - share(a)).map((g) => `${g} ${share(g).toFixed(0)}`).join("  ")}`);
