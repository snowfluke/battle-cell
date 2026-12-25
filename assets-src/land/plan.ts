import { clamp, lerp, smoothstep } from "../../shared/math.ts";

/**
 * The plan of the land: a person who lies on their back, seen from above, head in the north. x grows to the right, z towards the feet, as on the map.
 * All shapes are distances: below zero inside. One unit is 1.2 micrometres for everything that stands on the land. The body itself is drawn 800 times
 * smaller than it is, as the island of a battle royale is to a country.
 */
export type P2 = readonly [x: number, z: number];

export const circle = (x: number, z: number, cx: number, cz: number, r: number): number => Math.hypot(x - cx, z - cz) - r;
/** An ellipse, turned by `turn` radians. Near its edge the distance is right to first order. */
export function ellipse(x: number, z: number, cx: number, cz: number, rx: number, rz: number, turn = 0): number {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const u = ((x - cx) * c + (z - cz) * s) / rx;
  const v = (-(x - cx) * s + (z - cz) * c) / rz;
  const f = Math.hypot(u, v);
  const g = Math.hypot(u / rx, v / rz);
  return f < 1e-6 ? -Math.min(rx, rz) : ((f - 1) * f) / g;
}
/** A line that is `ra` wide at one end and `rb` at the other. */
export function bar(x: number, z: number, a: P2, b: P2, ra: number, rb = ra): number {
  const [bx, bz] = [b[0] - a[0], b[1] - a[1]];
  const t = clamp(((x - a[0]) * bx + (z - a[1]) * bz) / (bx * bx + bz * bz), 0, 1);
  return Math.hypot(x - a[0] - bx * t, z - a[1] - bz * t) - lerp(ra, rb, t);
}
/** Several of them in a row: x, z and half the width. */
export function chain(x: number, z: number, pts: readonly (readonly [number, number, number])[], melt = 0): number {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    d = join(d, bar(x, z, [a[0], a[1]], [b[0], b[1]], a[2], b[2]), melt);
  }
  return d;
}
/** The nearest point of a line through many points: how far off, how far along, and which way it runs there. */
export function along(x: number, z: number, pts: readonly (readonly number[])[]): { d: number; s: number; ux: number; uz: number; t: number; i: number } {
  let best = { d: Infinity, s: 0, ux: 0, uz: 1, t: 0, i: 0 };
  let walked = 0;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const [bx, bz] = [b[0] - a[0], b[1] - a[1]];
    const l = Math.hypot(bx, bz);
    const t = clamp(((x - a[0]) * bx + (z - a[1]) * bz) / (l * l), 0, 1);
    const d = Math.hypot(x - a[0] - bx * t, z - a[1] - bz * t);
    if (d < best.d) best = { d, s: walked + t * l, ux: bx / l, uz: bz / l, t, i: i - 1 };
    walked += l;
  }
  return best;
}
/** Both shapes, melted into each other over `k` units. */
export function join(a: number, b: number, k: number): number {
  if (k <= 0 || !Number.isFinite(a) || !Number.isFinite(b)) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}
/** Rounded triangle or any other polygon that bulges outwards. */
export function polygon(x: number, z: number, pts: readonly P2[], round: number): number {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [a, b] = [pts[j], pts[i]];
    d = Math.min(d, bar(x, z, a, b, 0));
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return (inside ? -d : d) - round;
}

// ---------- The outline ----------

const FINGERS: readonly (readonly [P2, P2, number])[] = [
  [[556, 148], [584, 206], 11.5], [[546, 166], [570, 244], 12.5], [[524, 172], [540, 258], 13], [[504, 166], [508, 240], 12], [[492, 116], [456, 180], 13],
];
/** From the big one to the small one. */
const TOES: readonly (readonly [number, number, number])[] = [[174, 918, 19.5], [203, 921, 14], [226, 912, 13], [244, 897, 12.5], [255, 878, 12]];
/** How far a point is from the skin. Below zero inside the body. */
export function outline(x: number, z: number): number {
  const a = Math.abs(x);
  // Above the brain there is room for the scalp with its hairs.
  let d = join(ellipse(a, z, 0, -756, 158, 192), ellipse(a, z, 0, -655, 112, 118), 40);
  d = join(d, bar(a, z, [0, -600], [0, -470], 62, 84), 46);
  // Ears.
  d = join(d, ellipse(a, z, 160, -706, 16, 34, 0.12), 14);
  let trunk = join(bar(a, z, [0, -398], [150, -398], 142), bar(a, z, [0, -150], [92, -150], 170), 90);
  trunk = join(trunk, bar(a, z, [0, 82], [112, 88], 144), 90);
  d = join(d, trunk, 66);
  const arm = chain(a, z, [[232, -442, 86], [388, -176, 62], [496, 62, 44], [528, 132, 46]], 30);
  d = join(d, arm, 34);
  for (const [p, q, r] of FINGERS) d = join(d, bar(a, z, p, q, r + 1.5, r), 3);
  const leg = chain(a, z, [[116, 176, 116], [140, 486, 82], [160, 776, 54]], 40);
  const foot = join(leg, chain(a, z, [[162, 800, 52], [201, 866, 46]], 20), 24);
  d = join(d, foot, 30);
  // Each begins well inside of the foot. Set on its edge they hung on necks too thin to get through.
  for (const [x0, z0, r] of TOES) d = join(d, bar(a, z, [lerp(x0, 201, 0.6), lerp(z0, 866, 0.6)], [x0, z0], r + 1, r), 3);
  return d;
}
/** The way the limb, and with it the muscle, runs here. */
export function grain(x: number, z: number): P2 {
  const side = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const limbs: (readonly [number, number])[][] = [
    [[180, -470], [260, -420], [388, -176], [496, 62], [560, 200]],
    [[92, 150], [116, 220], [140, 486], [160, 776], [205, 900]],
  ];
  const best = limbs.map((pts) => along(a, z, pts)).sort((p, q) => p.d - q.d)[0];
  return best.d < 130 ? [best.ux * side, best.uz] : [0, 1];
}

// ---------- The organs ----------

export const BRAIN = { x: 0, z: -768, rx: 104, rz: 88 } as const;
export const LUNG = [{ x: -142, z: -380, rx: 96, rz: 122, turn: 0.1 }, { x: 150, z: -380, rx: 88, rz: 122, turn: -0.12 }] as const;
export const HEART = { x: 14, z: -330, rx: 56, rz: 74, turn: -0.5 } as const;
export const COLON: readonly P2[] = [[-112, 158], [-146, 108], [-152, 40], [-146, -24], [-116, -50], [-60, -40], [0, -34], [62, -42], [118, -54], [150, -22], [154, 44], [146, 104], [108, 152], [52, 158]];
export const STOMACH: readonly (readonly [number, number, number])[] = [[86, -214, 26], [128, -182, 44], [136, -140, 42], [104, -106, 32], [62, -98, 18]];

export const organs = {
  brain: (x: number, z: number) => ellipse(x, z, BRAIN.x, BRAIN.z, BRAIN.rx, BRAIN.rz),
  lungs: (x: number, z: number) => {
    const d = Math.min(...LUNG.map((l) => ellipse(x, z, l.x, l.z, l.rx, l.rz, l.turn)));
    // The heart has pushed its place into them.
    return Math.max(d, 16 - organs.heart(x, z));
  },
  heart: (x: number, z: number) => ellipse(x, z, HEART.x, HEART.z, HEART.rx, HEART.rz, HEART.turn),
  liver: (x: number, z: number) => polygon(x, z, [[-206, -180], [-66, -184], [-62, -158], [-118, -102], [-204, -82]], 24),
  gall: (x: number, z: number) => ellipse(x, z, -92, -88, 13, 22, 0.5),
  stomach: (x: number, z: number) => chain(x, z, STOMACH, 24),
  spleen: (x: number, z: number) => ellipse(x, z, 218, -160, 27, 48, 0.18),
  kidneys: (x: number, z: number) => {
    const a = Math.abs(x);
    // A bean: the side that looks to the middle is hollow.
    return Math.max(ellipse(a, z, 208, -22, 33, 64, -0.12), 15 - Math.hypot(a - 171, z + 22));
  },
  colon: (x: number, z: number) => {
    const { d, s } = along(x, z, COLON);
    return d - (22 + 3.4 * Math.cos((s * Math.PI * 2) / 31));
  },
  gut: (x: number, z: number) => ellipse(x, z, 0, 58, 112, 84),
  bladder: (x: number, z: number) => ellipse(x, z, 0, 171, 45, 23),
  eyes: (x: number, z: number) => circle(Math.abs(x), z, 54, -664, 23),
  mouth: (x: number, z: number) => ellipse(x, z, 0, -596, 48, 21),
} as const;
export type OrganName = keyof typeof organs;

/** The windpipe and its two branches. */
export const PIPES: readonly (readonly (readonly [number, number, number])[])[] = [
  [[0, -556, 13], [0, -452, 13]],
  [[0, -458, 11], [-44, -424, 10], [-96, -398, 8], [-146, -380, 6]],
  [[0, -458, 11], [48, -430, 10], [100, -402, 8], [148, -384, 6]],
];

/** Bones: where they run, and half their width at each point. */
export const BONES: readonly (readonly (readonly [number, number, number])[])[] = [-1, 1].flatMap((s) => [
  [[122 * s, 214, 27], [128 * s, 262, 19], [134 * s, 372, 17], [138 * s, 432, 27]],
  [[140 * s, 528, 27], [146 * s, 580, 18], [155 * s, 706, 14], [158 * s, 752, 21]],
  [[268 * s, -398, 21], [298 * s, -346, 13], [352 * s, -246, 12], [372 * s, -206, 19]],
  [[398 * s, -152, 14], [430 * s, -84, 9], [474 * s, 14, 9], [488 * s, 48, 13]],
  // The wings of the pelvis.
  [[196 * s, 66, 10], [212 * s, 112, 15], [190 * s, 156, 17], [150 * s, 178, 12]],
] as [number, number, number][][]);
/** Small ones, as large pebbles. */
export const KNUCKLES: readonly (readonly [number, number, number])[] = [-1, 1].flatMap((s) => [
  [140 * s, 482, 25], [512 * s, 92, 10], [530 * s, 96, 9], [500 * s, 104, 8], [168 * s, 800, 17], [184 * s, 832, 13],
] as [number, number, number][]);
/** Bones of hands and feet: thin bars. */
export const RAYS: readonly (readonly [P2, P2, number])[] = [-1, 1].flatMap((s) => [
  ...FINGERS.slice(0, 4).map(([p, q, r]): [P2, P2, number] => [[(p[0] - 12) * s, p[1] - 28], [q[0] * s, q[1] - 6], r * 0.42]),
  ...TOES.map(([x, z], i): [P2, P2, number] => [[(180 + i * 11) * s, 858 - i * 3], [x * s, z - 3], 5]),
]);

/** Ribs: arches from the middle of the chest to its sides. They hang over the lungs, and only their feet stand on the ground. */
export const RIBS: readonly { from: P2; to: P2 }[] = [-1, 1].flatMap((s) => [0, 1, 2, 3, 4].map((i) => ({ from: [s * (38 + i * 2), -470 + i * 46] as P2, to: [s * (246 + (i === 0 ? -34 : i * 4)), -444 + i * 48] as P2 })));

// ---------- The rivers ----------

/** One of the two rounds that the blood makes from the heart and back to it: x, z, half its width. It runs in this order, and nowhere do two of them cross. */
export interface River {
  id: "upper" | "lower";
  pts: readonly (readonly [number, number, number])[];
  /** Which way round it is bright, fresh blood, by the number of the point: from, to. The rest is dark. */
  fresh: readonly (readonly [number, number])[];
}
const mirror = (pts: readonly (readonly [number, number, number])[]) => pts.map(([x, z, r]) => [-x, z, r] as const);
/** Out along the inner side of the left arm of the map, back over the shoulder, and up the neck. */
const ARM = [[-52, -262, 15], [-92, -240, 15], [-160, -230, 15], [-214, -239, 15], [-262, -290, 14], [-296, -296, 13], [-342, -222, 12], [-394, -122, 11], [-446, -8, 10], [-484, 84, 10], [-506, 128, 10], [-538, 128, 10], [-528, 66, 10], [-487, -32, 11], [-442, -157, 11], [-390, -265, 12], [-338, -371, 13], [-286, -468, 14], [-222, -508, 14], [-140, -518, 14], [-70, -512, 14]] as const;
const HEAD = [[-36, -548, 13], [-44, -590, 11], [-84, -632, 12], [-114, -690, 12], [-124, -752, 12], [-118, -808, 12], [-92, -848, 12], [-50, -872, 12], [0, -879, 12]] as const;
const LEG = [[44, -14, 15], [96, 14, 14], [124, 70, 13], [120, 132, 13], [140, 186, 13], [186, 232, 13], [204, 320, 13], [203, 431, 13], [202, 539, 12], [197, 660, 11], [195, 761, 11], [215, 836, 11], [212, 880, 10], [179, 881, 10], [150, 840, 10], [124, 776, 11], [106, 658, 11], [79, 529, 12], [70, 420, 13], [56, 316, 13], [42, 244, 13]] as const;
export const RIVERS: readonly River[] = [
  { id: "upper", pts: [...ARM, ...HEAD, ...mirror([...HEAD].slice(0, -1).reverse()), ...mirror([...ARM].reverse())], fresh: [[0, 11], [21, 29], [38, 48]] },
  { id: "lower", pts: [[34, -256, 16], [28, -196, 16], [20, -120, 16], [18, -44, 16], ...LEG, [0, 208, 11], ...mirror([...LEG].reverse()), [-18, -44, 16], [-20, -120, 16], [-24, -196, 16], [-14, -252, 16]], fresh: [[0, 16], [25, 38]] },
];

/** A round line through the points, a step every few units: x, z, half the width, share of fresh blood. */
export function trace(r: River, step = 5): [number, number, number, number][] {
  const p = r.pts;
  const out: [number, number, number, number][] = [];
  for (let i = 0; i + 1 < p.length; i++) {
    const [a, b, c, d] = [p[Math.max(0, i - 1)], p[i], p[i + 1], p[Math.min(p.length - 1, i + 2)]];
    const n = Math.max(1, Math.round(Math.hypot(c[0] - b[0], c[1] - b[1]) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const at = (j: 0 | 1 | 2) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
      const s = i + t;
      const fresh = Math.max(...r.fresh.map(([from, to]) => smoothstep(from - 0.6, from + 0.6, s) * (1 - smoothstep(to - 0.6, to + 0.6, s))));
      out.push([at(0), at(1), at(2), r.fresh[0][0] === 0 && s < 1 ? 1 : fresh]);
    }
  }
  const last = p[p.length - 1];
  out.push([last[0], last[1], last[2], 0]);
  return out;
}

// ---------- The names on the map ----------

export interface PlacePlan {
  id: string;
  /** Where the name stands on the map, and circles that make up the place. */
  at: P2;
  spots: readonly (readonly [number, number, number])[];
}
export const PLACE_PLANS: readonly PlacePlan[] = [
  { id: "scalp", at: [0, -914], spots: [[0, -914, 44], [-72, -898, 40], [72, -898, 40], [-124, -856, 36], [124, -856, 36]] },
  { id: "brain", at: [0, -768], spots: [[0, -768, 100]] },
  { id: "mouth", at: [0, -596], spots: [[0, -600, 52]] },
  { id: "lungs", at: [-142, -382], spots: [[-142, -372, 116], [150, -372, 112]] },
  { id: "heart", at: [14, -330], spots: [[14, -330, 74]] },
  { id: "liver", at: [-146, -148], spots: [[-160, -140, 74], [-100, -160, 56]] },
  { id: "stomach", at: [118, -152], spots: [[120, -154, 70]] },
  { id: "spleen", at: [218, -160], spots: [[218, -160, 48]] },
  { id: "kidneys", at: [-208, -22], spots: [[-208, -22, 62], [208, -22, 62]] },
  { id: "gut", at: [0, 58], spots: [[0, 58, 134]] },
  { id: "bladder", at: [0, 174], spots: [[0, 176, 54]] },
  { id: "biceps", at: [-330, -300], spots: [[-318, -318, 74], [318, -318, 74]] },
  { id: "hand", at: [-520, 130], spots: [[-524, 150, 84], [524, 150, 84]] },
  { id: "thigh", at: [130, 330], spots: [[-130, 320, 88], [130, 320, 88]] },
  { id: "knee", at: [-140, 484], spots: [[-140, 484, 60], [140, 484, 60]] },
  { id: "foot", at: [186, 850], spots: [[-188, 860, 84], [188, 860, 84]] },
];
