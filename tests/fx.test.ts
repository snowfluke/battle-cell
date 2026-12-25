import { expect, test } from "bun:test";
import { Fx } from "../client/render/fx.ts";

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
