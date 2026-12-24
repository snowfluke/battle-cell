/** Plays bot-only matches as fast as possible, to check balance: bun scripts/sim.ts [matches per mode] [mode ...] */
import { GERMS, TICK_HZ, type Germ, type Mode } from "../shared/rules.ts";
import { Match } from "../server/match.ts";

const rounds = Number(process.argv[2] ?? 8);
const modes = (process.argv.slice(3).length > 0 ? process.argv.slice(3) : ["solo", "squad"]) as Mode[];
const top = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("  ");

for (const mode of modes) {
  const by: Record<string, number> = {};
  const wins: Record<string, number> = {};
  const picked: Record<string, number> = {};
  const lengths: number[] = [];
  const half: number[] = [];
  let ms = 0;
  let ticks = 0;
  let worst = 0;
  let needles = 0;
  let infected = 0;
  let cellkills = 0;
  let revived = 0;
  for (let r = 0; r < rounds; r++) {
    const m = new Match(mode, [], 100 + r);
    for (const f of m.fighters) picked[f.germ] = (picked[f.germ] ?? 0) + 1;
    let left = 24;
    const t0 = performance.now();
    while (!m.over && m.tickNo < 7 * 60 * TICK_HZ) {
      const t = performance.now();
      m.tick();
      worst = Math.max(worst, performance.now() - t);
      for (const e of m.drain()) {
        if (e.e === "kill") {
          by[e.w] = (by[e.w] ?? 0) + 1;
          if (--left === 12) half.push(Math.round(m.tickNo / TICK_HZ));
        } else if (e.e === "needle") needles++;
        else if (e.e === "infect") infected++;
        else if (e.e === "cellkill") cellkills++;
        else if (e.e === "revive") revived++;
      }
    }
    ms += performance.now() - t0;
    ticks += m.tickNo;
    lengths.push(Math.round(m.tickNo / TICK_HZ));
    for (const f of m.fighters) if (f.place === 1) wins[f.germ] = (wins[f.germ] ?? 0) + 1;
  }
  const rate = Object.fromEntries(GERMS.map((g: Germ) => [g, Math.round(((wins[g] ?? 0) / (picked[g] ?? 1)) * 1000) / 10]));
  console.log(
    `${mode}: lengths ${lengths.join(",")}s  half gone at ${half.join(",")}\n  ${(ms / ticks).toFixed(3)} ms/tick, worst ${worst.toFixed(1)}\n  deaths by: ${top(by)}\n  per match: ${(infected / rounds).toFixed(0)} cells infected, ${(cellkills / rounds).toFixed(0)} immune cells killed, ${(needles / rounds).toFixed(1)} needles, ${(revived / rounds).toFixed(1)} revived\n  win rate %: ${top(rate)}`,
  );
}
