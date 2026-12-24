import type { TubeData } from "../../shared/world.ts";
import type { Recipe } from "./builder.ts";
import { add, spline, type P, type PR } from "./vec.ts";

/** Half the distance between the artery side and the vein side of the loop. */
const SIDE = 335;
const R = 62;
export const STEP = 300;
const SPEED = 150;
/** Order along the aorta, as in a real body: neck, arm, liver, spleen. Then the legs, and back up. */
export const ORDER = ["brain", "skin", "liver", "spleen"] as const;

export const centreOf = (id: Recipe["id"]): P => {
  const i = (ORDER as readonly string[]).indexOf(id);
  // The lungs hang between the two halves of the heart, so their blood runs the other way.
  return i < 0 ? [0, 0, -395] : [0, 0, 170 + i * STEP];
};

/**
 * All the large vessels as one loop. Real ones are thousands of germs wide, so their walls are never in sight here:
 * what the player sees is fast blood and the openings that go by.
 */
export function trunk(): PR[] {
  const last = 170 + 3 * STEP;
  const loop: PR[] = [
    [0, 0, -120, 92],
    [-190, 10, -110, 78],
    [-SIDE, 0, 0, R],
    [-SIDE - 6, -6, last / 3, R],
    [-SIDE + 6, 6, (2 * last) / 3, R],
    [-SIDE, 0, last + 60, R],
    [-200, -14, last + 235, R - 6],
    [0, -18, last + 280, R - 12],
    [200, -14, last + 235, R - 6],
    [SIDE, 0, last + 60, R],
    [SIDE - 6, 6, (2 * last) / 3, R],
    [SIDE + 6, -6, last / 3, R],
    [SIDE, 0, 0, R],
    [190, 10, -110, 78],
    [0, 0, -120, 92],
  ];
  return spline(loop, 26);
}
export const trunkTubes = (): TubeData[] => {
  const pts = trunk();
  // One tube per stretch, so signs and the body map can tell where in the loop something is.
  return [{ kind: "trunk", organ: -1, speed: SPEED, pts: pts.flat() }];
};

/** The branch into an organ and the one that joins the loop again, with the middle of each opening. */
export function branches(recipe: Recipe): { into: PR[]; out: PR[]; mouth: P; back: P } {
  const c = centreOf(recipe.id);
  const lungs = recipe.id === "lungs";
  const a = add(c, [recipe.inlet[0], recipe.inlet[1], recipe.inlet[2]]);
  const z = add(c, [recipe.outlet[0], recipe.outlet[1], recipe.outlet[2]]);
  if (lungs) {
    return {
      into: spline([[262, 8, -106, 34], [236, 4, -170, 28], [224, 2, -250, 20], [a[0] + 14, a[1], a[2] + 50, 15], [...a, recipe.inlet[3]]], 12),
      out: spline([[...z, recipe.outlet[3]], [z[0] - 14, z[1], z[2] + 50, 17], [-224, 2, -250, 20], [-226, 4, -170, 26], [-214, 6, -112, 30]], 12),
      mouth: [248, 6, -140],
      back: [-222, 5, -140],
    };
  }
  const x = SIDE - 22;
  return {
    into: spline([[-x, 0, c[2] - 118, 34], [-x + 38, 0, c[2] - 70, 28], [-x + 78, a[1] * 0.5, a[2] - 26, 19], [...a, recipe.inlet[3]]], 12),
    out: spline([[...z, recipe.outlet[3]], [x - 78, z[1] * 0.5, z[2] - 10, 20], [x - 36, 0, c[2] - 60, 26], [x, 0, c[2] - 112, 30]], 12),
    mouth: [-x + 24, 0, c[2] - 90],
    back: [x - 24, 0, c[2] - 80],
  };
}
