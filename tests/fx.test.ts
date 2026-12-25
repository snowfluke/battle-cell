import { expect, test } from "bun:test";
import { Fx } from "../client/render/fx.ts";
import { RIDE_DROP } from "../client/render/needle-view.ts";
import { needleAt, riderAt } from "../shared/flight.ts";
import { SLOTS } from "../shared/rules.ts";

test("whoever is caught in threads wears the colour of who threw them, and no germ is held by its own side", () => {
  const fx = new Fx("low");
  const at = { x: 10, y: 0, z: 0 };
  // Nothing thrown here: a rooted germ is in a white cell's grip.
  expect(fx.heldBy(at, "me")).toBe("body");
  fx.spawn({ kind: "clot", at, radius: 7, side: "me" });
  expect(fx.heldBy(at, "foe")).toBe("me");
  expect(fx.heldBy(at, "me")).toBe("body");
  expect(fx.heldBy({ x: 60, y: 0, z: 0 }, "foe")).toBe("body");
  fx.spawn({ kind: "sprout", at, radius: 11, side: "foe" });
  expect(fx.heldBy(at, "me")).toBe("foe");
  fx.update(5, 0);
  expect(fx.heldBy(at, "me")).toBe("body");
});

test("the drop goes round everybody who rides in it", () => {
  const flight = { from: { x: 0, y: 300, z: 0 }, to: { x: 500, y: 300, z: 0 } };
  const tip = needleAt(flight, 0.5);
  for (let seat = 0; seat < SLOTS; seat++) {
    // A germ is about 1.4 units to every side.
    const at = riderAt(flight, 0.5, seat);
    const out = Math.hypot(at.x - tip.x, at.z - tip.z) + 1.4;
    const off = Math.abs(at.y - (tip.y - RIDE_DROP.down)) + 1.4;
    expect((out / RIDE_DROP.r) ** 2 + (off / RIDE_DROP.high) ** 2).toBeLessThan(1);
  }
});
