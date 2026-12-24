import { Arena, type ArenaSpec } from "./arena.ts";
import { clamp, dcos, dsin, fbm, hypot, lerp, noise2, smoothstep, TAU } from "./math.ts";

/**
 * The arena: a human body lying on its back, seen from above. Head at -z, feet at +z, and the
 * body's own left on +x, the way a chart faces the doctor.
 */
export type Region = "brain" | "lung" | "heart" | "liver" | "stomach" | "gut" | "marrow" | "muscle" | "lymph" | "wound" | "tissue";

function capsule(x: number, z: number, ax: number, az: number, bx: number, bz: number, ra: number, rb: number): number {
  const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1);
  return hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t) - lerp(ra, rb, t);
}
const smin = (a: number, b: number, k: number) => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * h - k * h * (1 - h);
};
const oval = (x: number, z: number, o: { x: number; z: number; rx: number; rz: number }) => hypot((x - o.x) / o.rx, (z - o.z) / o.rz);

const headDist = (x: number, z: number) => (hypot(x / 33, (z + 116) / 34) - 1) * 33;

/** Distance to the skin. Negative is inside the body. */
export function skin(x: number, z: number): number {
  const ax = Math.abs(x);
  const w = 57 - 11 * smoothstep(-30, 6, z) + 8 * smoothstep(6, 34, z);
  const dx = ax - (w - 14);
  const dz = Math.abs(z + 12) - 42;
  const torso = hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0) - 14;
  const arm = smin(capsule(ax, z, 44, -54, 98, -14, 20, 18), capsule(ax, z, 98, -14, 122, 40, 18, 17), 5);
  const leg = smin(capsule(ax, z, 27, 34, 37, 86, 24, 20), capsule(ax, z, 37, 86, 43, 126, 20, 18), 5);
  let d = smin(torso, arm, 9);
  d = smin(d, leg, 7);
  d = smin(d, capsule(ax, z, 0, -94, 0, -64, 17, 22), 9);
  d = smin(d, headDist(x, z), 7);
  d = smin(d, hypot(ax - 125, z - 54) - 21, 5);
  return smin(d, hypot(ax - 46, z - 130) - 20, 5);
}

export const ORGANS = {
  heart: { x: 9, z: -36, rx: 12, rz: 12 },
  lungL: { x: 34, z: -28, rx: 17, rz: 17 },
  lungR: { x: -31, z: -28, rx: 19, rz: 18 },
  liver: { x: -29, z: 2, rx: 19, rz: 12 },
  stomach: { x: 29, z: 4, rx: 16, rz: 13 },
  gut: { x: 0, z: 26, rx: 46, rz: 15 },
} as const;
const NODES = [{ x: -14, z: -76 }, { x: 55, z: -40 }, { x: -55, z: -40 }, { x: 0, z: 52 }] as const;
export const LYMPH_NODES: readonly { x: number; z: number }[] = NODES;
const LYMPH_R = 9;

/** Arteries lead away from the heart, veins lead back. Points run in the direction of flow. */
interface Vessel {
  artery: boolean;
  pts: readonly (readonly [number, number])[];
}
export const VESSELS: readonly Vessel[] = [
  { artery: true, pts: [[7, -50], [5, -66], [6, -92], [13, -126]] },
  { artery: false, pts: [[-13, -126], [-6, -92], [-6, -66], [-3, -46]] },
  { artery: true, pts: [[18, -47], [44, -62], [102, -22], [124, 36], [130, 58]] },
  { artery: false, pts: [[119, 55], [113, 39], [91, -9], [44, -50], [22, -41]] },
  { artery: true, pts: [[0, -47], [-18, -54], [-44, -62], [-102, -22], [-124, 36], [-130, 58]] },
  { artery: false, pts: [[-119, 55], [-113, 39], [-91, -9], [-44, -50], [-18, -44], [-4, -39]] },
  { artery: true, pts: [[7, -23], [6, 8], [7, 32], [23, 50], [33, 88], [38, 128]] },
  { artery: true, pts: [[7, 32], [-14, 50], [-32, 88], [-37, 128]] },
  { artery: false, pts: [[48, 126], [42, 88], [33, 48], [-4, 24], [-5, 6], [-1, -26]] },
  { artery: false, pts: [[-47, 126], [-42, 88], [-26, 44], [-4, 24]] },
];
const VESSEL_R = 3.7;
const FLOW = 9;

/** The nearest vessel: distance to its middle, which way it runs, and what kind it is. */
export function vesselAt(x: number, z: number): { d: number; dx: number; dz: number; artery: boolean } {
  let best = { d: 1e9, dx: 0, dz: 0, artery: true };
  for (const v of VESSELS) {
    for (let i = 0; i + 1 < v.pts.length; i++) {
      const [ax, az] = v.pts[i];
      const [bx, bz] = v.pts[i + 1];
      const l = hypot(bx - ax, bz - az);
      const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / (l * l), 0, 1);
      const d = hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t);
      if (d < best.d) best = { d, dx: (bx - ax) / l, dz: (bz - az) / l, artery: v.artery };
    }
  }
  return best;
}
/** Distance to the nearest vessel that leads away from the heart, or back to it. */
export function vesselDistance(x: number, z: number, artery: boolean): number {
  let best = 1e9;
  for (const v of VESSELS) {
    if (v.artery !== artery) continue;
    for (let i = 0; i + 1 < v.pts.length; i++) best = Math.min(best, capsule(x, z, v.pts[i][0], v.pts[i][1], v.pts[i + 1][0], v.pts[i + 1][1], 0, 0));
  }
  return best;
}
const ACID = { x: 30, z: 4, r: 7.5 };
const acidDist = (x: number, z: number) => hypot(x - ACID.x, z - ACID.z) - ACID.r * (0.85 + 0.3 * noise2(x / 5, z / 5, 6));

export function regionAt(x: number, z: number): Region {
  for (const n of NODES) if (hypot(x - n.x, z - n.z) < LYMPH_R) return "lymph";
  if (headDist(x, z) < 1) return "brain";
  if (oval(x, z, ORGANS.heart) < 1.05) return "heart";
  if (oval(x, z, ORGANS.lungL) < 1 || oval(x, z, ORGANS.lungR) < 1) return "lung";
  if (oval(x, z, ORGANS.liver) < 1) return "liver";
  if (oval(x, z, ORGANS.stomach) < 1) return "stomach";
  if (oval(x, z, ORGANS.gut) < 1) return "gut";
  const ax = Math.abs(x);
  if (hypot(ax - 125, z - 54) < 20 || hypot(ax - 46, z - 130) < 18) return "wound";
  if (z > 54 && z < 104) return "marrow";
  if (ax > 62 || z >= 104) return "muscle";
  return "tissue";
}

function ground(x: number, z: number): number {
  const s = skin(x, z);
  let h = 0.9 + fbm(x / 17, z / 17, 11) * 1.5 + fbm(x / 6, z / 6, 12) * 0.35;
  // Folds of the brain: ridges with narrow grooves between them.
  h += 2.5 * smoothstep(0.03, 0.4, Math.abs(fbm(x / 12, z / 12, 40))) * smoothstep(-4, -9, headDist(x, z));
  h += 4.6 * smoothstep(1, 0.5, oval(x, z, ORGANS.heart));
  h += 2.2 * smoothstep(1, 0.86, oval(x, z, ORGANS.liver));
  h += 1.4 * smoothstep(1.05, 0.95, oval(x, z, ORGANS.stomach));
  for (const n of NODES) h += 2.4 * smoothstep(LYMPH_R, LYMPH_R * 0.55, hypot(x - n.x, z - n.z));
  if (regionAt(x, z) === "muscle") h += 0.45 * dsin((x * 0.8 + z * 0.25) * 1.1);
  // Banks: level the land beside a vessel, then cut the channel.
  const v = vesselAt(x, z).d;
  h = lerp(0.45, h, smoothstep(VESSEL_R + 0.6, VESSEL_R + 7, v));
  h -= 1.95 * smoothstep(VESSEL_R + 0.7, VESSEL_R - 1.4, v);
  const a = acidDist(x, z);
  h = lerp(-1.5, h, smoothstep(-1.5, 2, a));
  return h + 25 * smoothstep(-4.5, 4.5, s);
}

const SPEC: ArenaSpec = {
  ground,
  flow: (x, z) => {
    const v = vesselAt(x, z);
    const k = FLOW * smoothstep(VESSEL_R + 0.4, VESSEL_R - 1.2, v.d);
    return { x: v.dx * k, z: v.dz * k };
  },
  fluidY: -0.6,
  isAcid: (x, z) => acidDist(x, z) < 1.5,
  inside: (x, z) => skin(x, z) < -2.6,
  rideSeconds: 17,
  ride: (u, turn) => {
    // Always passes over the torso, at any angle.
    const a = turn * TAU;
    const s = (u * 2 - 1) * 152;
    const side = ((turn * 7) % 1) * 70 - 45;
    return { x: dcos(a) * s, y: 60, z: dsin(a) * s + side, yaw: -a - Math.PI / 2 };
  },
  pois: [
    { name: "Brain", x: 0, z: -122 }, { name: "Heart", x: 9, z: -36 }, { name: "Left Lung", x: 36, z: -26 }, { name: "Right Lung", x: -33, z: -26 },
    { name: "Liver", x: -30, z: 2 }, { name: "Stomach", x: 30, z: 4 }, { name: "Gut", x: -26, z: 27 }, { name: "Bone Marrow", x: 36, z: 74 },
    { name: "Tattoo", x: -88, z: -22 }, { name: "Paper Cut", x: 126, z: 58 }, { name: "Hangnail", x: -126, z: 58 },
    { name: "Stubbed Toe", x: 46, z: 134 }, { name: "Athlete's Foot", x: -46, z: 134 }, { name: "Tonsils", x: -13, z: -77 },
  ],
  populate(b) {
    const { rng } = b;
    const turn = () => rng() * TAU;
    const dry = (x: number, z: number) => vesselAt(x, z).d > VESSEL_R + 1.6 && acidDist(x, z) > 2.5;
    const at = (r: Region) => (x: number, z: number) => regionAt(x, z) === r && dry(x, z) && skin(x, z) < -5;
    const anywhere = (x: number, z: number) => dry(x, z) && skin(x, z) < -5;

    // Things that throw you up in the air.
    const pad = (model: string, count: number, region: Region, r: number, h: number, power: number) =>
      b.scatter(count, 2.4, at(region), (x, z) => b.pad(model, x, z, 0.95 + rng() * 0.3, r, h, power));
    pad("alveolus", 9, "lung", 2.9, 3, 25);
    pad("synapse", 5, "brain", 2.3, 1.2, 27);
    pad("fat", 9, "tissue", 2.9, 2.6, 24);
    pad("fat", 5, "gut", 2.9, 2.6, 24);
    pad("fat", 5, "marrow", 2.9, 2.6, 24);
    pad("mushroom", 3, "wound", 2.7, 2.9, 24);
    pad("fat", 5, "muscle", 2.9, 2.6, 24);

    // Healthy cells first, so every organ gets its share before the scenery fills up.
    const cells: [Region, number][] = [["brain", 7], ["lung", 6], ["liver", 5], ["stomach", 2], ["gut", 6], ["marrow", 8], ["muscle", 8], ["wound", 8], ["tissue", 8], ["heart", 2], ["lymph", 3]];
    for (const [region, count] of cells) b.scatter(count, 2.6, at(region), (x, z) => b.hostCell(x, z, 0.9 + rng() * 0.3));

    // Brain: nerve cells and the insulated cables between them.
    b.scatter(17, 2.4, at("brain"), (x, z) => b.place("neuron", x, z, 0.85 + rng() * 0.5, turn(), { r: 1.9, h: 5.2 }, 0.5));
    b.scatter(8, 2, at("brain"), (x, z) => b.place("axon", x, z, 0.9 + rng() * 0.3, turn(), { hx: 7.2, hz: 0.95, h: 1.7 }, 0.3));
    // Heart: striped muscle.
    b.scatter(6, 1.4, at("heart"), (x, z) => b.place("fibre", x, z, 0.75, 0.6 + rng() * 0.6, { hx: 5.4, hz: 1.25, h: 2.3 }, 0.5));
    // Lungs: clusters of air sacs.
    b.scatter(16, 1.8, at("lung"), (x, z) => b.place("alveoli", x, z, 0.75 + rng() * 0.45, turn(), { r: 3.1, h: 4.6 }, 0.6));
    // Liver: hexagonal cells at different heights, a staircase in every direction.
    b.scatter(26, 0.6, at("liver"), (x, z) => b.place("hepatocyte", x, z, 0.75 + rng() * 0.45, turn(), { r: 2.5, h: 4.2 }, 0.8 + rng() * 2.2));
    b.scatter(7, 1.6, at("stomach"), (x, z) => b.place("goblet", x, z, 0.9 + rng() * 0.4, turn(), { r: 1.7, h: 4.6 }, 0.2));
    b.scatter(64, 1.3, at("gut"), (x, z) => {
      if (rng() < 0.8) b.place("villus", x, z, 0.75 + rng() * 0.5, turn(), { r: 1.15, h: 7.6 }, 0.2);
      else b.place("goblet", x, z, 0.8 + rng() * 0.4, turn(), { r: 1.7, h: 4.6 }, 0.2);
    });
    // Bone: spongy struts, with young blood cells growing between them.
    b.scatter(44, 2, at("marrow"), (x, z) => {
      if (rng() < 0.68) b.place("strut", x, z, 0.8 + rng() * 0.5, turn(), { r: 1.35, h: 8.5 }, 0.4);
      else b.place("stem_cell", x, z, 0.8 + rng() * 0.6, turn(), { r: 1.7, h: 3 }, 0.4);
    });
    // The tattoo: ink that immune cells swallowed years ago and never got rid of.
    b.scatter(20, 1, (x, z) => hypot(x + 88, z + 22) < 17 && anywhere(x, z), (x, z) => b.place("ink", x, z, 0.8 + rng() * 0.9, turn(), { r: 1.1, h: 2.1 }, 0.2));
    b.scatter(40, 1.8, at("muscle"), (x, z) => {
      const leg = z > 60;
      b.place("fibre", x, z, 0.75 + rng() * 0.5, (leg ? 1.45 : x > 0 ? 2.3 : 0.85) + (rng() - 0.5) * 0.3, { hx: 5.4, hz: 1.25, h: 2.3 }, 0.4);
    });
    // The hands and feet are where the outside gets in.
    b.scatter(20, 1.8, at("wound"), (x, z) => {
      if (x > 60) b.place("fibrin", x, z, 0.8 + rng() * 0.5, turn(), { r: 1.6, h: 4.4 }, 0.3);
      else b.place("keratin", x, z, 0.75 + rng() * 0.5, turn(), { r: 2.5, h: 2.9 }, 0.2);
    });
    b.scatter(30, 2.4, at("tissue"), (x, z) => {
      if (rng() < 0.5) b.place("collagen", x, z, 0.8 + rng() * 0.5, turn(), { r: 1.2, h: 7 }, 0.3);
      else b.place("stem_cell", x, z, 0.8 + rng() * 0.5, turn(), { r: 1.7, h: 3 }, 0.4);
    });
    // Dead skin stacks up against the inside of the hide.
    b.scatter(34, 1.6, (x, z) => dry(x, z) && skin(x, z) > -8 && skin(x, z) < -4.6, (x, z) => b.place("keratin", x, z, 0.8 + rng() * 0.5, turn(), { r: 2.5, h: 2.9 }, 0.2));
    // Loose organelles are decoration only.
    b.scatter(230, 0.3, anywhere, (x, z) => b.place(rng() < 0.6 ? "mitochondrion" : "vesicle", x, z, 0.6 + rng() * 0.8, turn()));
  },
};

let body: Arena | null = null;
/** The body never changes after it is built, so every match shares one. */
export function getBody(): Arena {
  body ??= new Arena(SPEC);
  return body;
}
