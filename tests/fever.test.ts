import { expect, test } from "bun:test";
import { feverHeat } from "../shared/fever.ts";
import type { FeverState } from "../shared/protocol.ts";
import { FEVER, TICK_HZ } from "../shared/rules.ts";
import type { World } from "../shared/world.ts";

// Organ n is where x is n, and x = -1 is the great vessels.
const world = { organAt: (x: number) => Math.round(x / 1000) } as unknown as World;
const at = (s: number) => s * TICK_HZ;
const f: FeverState = { order: [0, 1, 2, 3, 4], at: [62, 62, 122, 122, 170].map(at), endTick: at(230), x: 4000, y: 0, z: 0, r0: 60, r1: 9 };
const heat = (x: number, seconds: number) => feverHeat(f, world, { x, y: 0, z: 0 }, at(seconds));

test("the picture warms before an organ burns and is full heat while it does", () => {
  expect(heat(0, 62 - FEVER.warn - 1)).toBe(0);
  expect(heat(0, 62 - FEVER.warn)).toBeCloseTo(0.15);
  expect(heat(0, 61.99)).toBeCloseTo(0.45);
  expect(heat(0, 62)).toBe(1);
  expect(heat(2000, 62)).toBe(0);
});

test("in the last organ only what is beyond the circle heats, and the great vessels much later", () => {
  expect(heat(4000, 160)).toBe(0);
  expect(heat(4070, 160)).toBeGreaterThan(0.15);
  expect(heat(4070, 171)).toBe(1);
  expect(heat(4000, 171)).toBe(0);
  expect(heat(-1000, 170)).toBe(0);
  expect(heat(-1000, 170 + FEVER.last.grace - 1)).toBeGreaterThan(0.15);
  expect(heat(-1000, 170 + FEVER.last.grace)).toBe(1);
});
