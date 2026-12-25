import { clamp, lerp, smoothstep } from "../../shared/math.ts";
import { KINDS, type Kind } from "../../shared/land.ts";
import { Field, folds, layers, makeNoise2, makeSpots } from "./noise.ts";
import { BONES, BRAIN, KNUCKLES, LUNG, PIPES, RAYS, RIVERS, along, bar, chain, circle, grain, organs, outline, trace } from "./plan.ts";

/** Units between two points of the picture that the land is worked out on. */
export const FINE = 2;
export const [X0, Z0, W, H] = [-600, -1000, 600, 1000];
/** How low the land lies where there is no body any more. */
const VOID = -40;
/** No water here. */
export const DRY = -1000;
/** Units a second in the middle of a river: with the stream a germ gets on twice as fast as on foot, and it can still cross it or turn round at the bank. */
const CURRENT = 13;

export interface Relief {
  /** The ground, and under water its bed. */
  height: Field;
  water: Field;
  kind: Uint8Array;
  /** Distance from the skin, below zero outside of the body. */
  edge: Field;
  flowX: Field;
  flowZ: Field;
  /** 0..1: how fresh the blood of a river is. */
  fresh: Field;
  /** 0..1 inside an organ, falling to 0 over its border: where the painter lets colours meet. */
  firm: Field;
  /** What makes the pattern of a place: folds, cells, fibres. -1..1. */
  pattern: Field;
}
const kindOf = (k: Kind): number => KINDS.indexOf(k);

export function makeRelief(): Relief {
  const n = makeNoise2(11);
  const m = makeNoise2(29);
  const spots = makeSpots(5);
  const small = makeSpots(8);
  const brainFolds = folds(150, 130, 15, 3, 30);
  const gutFolds = folds(150, 110, 19.5, 14, 34);
  const rugae = folds(110, 110, 10, 21, 20);

  const height = new Field(W, H);
  const water = new Field(W, H, new Float32Array(W * H).fill(DRY));
  const edge = new Field(W, H);
  // The height the rivers find their level by: with a high wall all round, so that a river near the skin does not run lower than the rest of it.
  const banked = new Field(W, H);
  const firm = new Field(W, H);
  const pattern = new Field(W, H);
  const kind = new Uint8Array(W * H);

  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const o = j * W + i;
    const [x, z] = [X0 + i * FINE, Z0 + j * FINE];
    const e = -outline(x, z);
    edge.v[o] = e;
    if (e < -48) {
      height.v[o] = VOID;
      banked.v[o] = 123;
      continue;
    }
    const big = layers(n, x / 150, z / 150, 3);
    let h = 11 + 7 * big + 0.7 * n(x / 13, z / 13);
    let k = kindOf("tissue");
    let p = 0;
    let f = 0;

    // Limbs are muscle, in long bundles.
    const a = Math.abs(x);
    const inLimb = Math.max(smoothstep(8, -26, chain(a, z, [[262, -430, 74], [388, -176, 60], [492, 52, 42]], 20)), smoothstep(6, -26, chain(a, z, [[120, 250, 96], [140, 486, 80], [160, 780, 50]], 30)));
    if (inLimb > 0) {
      const [ux, uz] = grain(x, z);
      const across = x * uz - z * ux + 9 * n(x / 70, z / 70);
      const lengthways = x * ux + z * uz;
      const bundle = Math.abs(Math.sin((across / 40) * Math.PI + 0.5 * n(lengthways / 90, across / 60)));
      const fibre = Math.abs(Math.sin((across / 9.4) * Math.PI + 0.6 * m(lengthways / 40, across / 20)));
      h += inLimb * (6.5 * Math.sqrt(bundle) + 1.5 * fibre - 2.5);
      if (inLimb > 0.45) {
        k = kindOf("muscle");
        p = fibre * 0.6 + bundle * 0.8 - 0.7;
        f = inLimb;
      }
    }
    // Under the skin lies fat, in round lumps.
    const fat = smoothstep(52, 34, e + 9 * n(x / 40, z / 40)) * (z < -560 ? 0.55 : 1);
    if (fat > 0) {
      const s = spots(x / 19, z / 19);
      const lump = Math.sqrt(Math.max(0, 1 - (s.a / 0.78) ** 2));
      h += fat * (5.5 * lump - 1);
      if (fat > 0.5 && k !== kindOf("muscle")) {
        k = kindOf("fat");
        p = lump * 2 - 1;
        f = fat;
      }
    }

    /** An organ lies on the ground there, `d` units inside of its edge. */
    const lay = (name: Kind, d: number, level: number, pat: number, soft = 9) => {
      const w = smoothstep(-soft * 0.5, soft * 0.5, d);
      if (w <= 0) return;
      h = lerp(h, level, w);
      if (d > 0) {
        k = kindOf(name);
        p = pat;
        f = clamp(d / 10, 0, 1);
      }
    };

    const lung = -organs.lungs(x, z);
    if (lung > -6) {
      // Air sacs: a sponge of round pits. Broad hollows between the lobes.
      const s = spots(x / 15, z / 15);
      const wall = smoothstep(0.02, 0.3, s.b - s.a);
      const l = LUNG[x < 0 ? 0 : 1];
      const lobe = Math.min(Math.abs(z - l.z + 26 - 0.35 * a + 40), x < 0 ? Math.abs(z - l.z - 34 + 0.12 * a) : 99);
      lay("lung", lung, 17 + 5 * big + 3 * smoothstep(0, 60, lung) - 2.1 * wall - 6 * smoothstep(9, 2, lobe), 1 - 2 * wall);
    }
    const heart = -organs.heart(x, z);
    if (heart > -8) {
      const up = clamp(heart / 58, 0, 1);
      lay("heart", heart, 10 + 40 * Math.sin((up * Math.PI) / 2) ** 1.25 + 0.7 * Math.sin((x * 0.5 + z * 0.9) / 2.6 + 2 * n(x / 30, z / 30)), Math.sin((x * 0.5 + z * 0.9) / 2.6 + 2 * n(x / 30, z / 30)), 10);
    }
    const liver = -organs.liver(x, z);
    if (liver > -6) {
      const hex = lobule(x, z);
      const street = smoothstep(4.6, 7.4, hex.edge);
      const plates = Math.sin(hex.angle * 16 + 1.4 * n(x / 9, z / 9)) * smoothstep(5, 13, hex.mid) * street;
      lay("liver", liver, 15.5 + 4 * big + 2.4 * street + 0.45 * plates - 2.6 * smoothstep(5.5, 2.5, hex.mid), street < 0.5 ? -1 : 0.25 + 0.6 * plates);
    }
    lay("gall", -organs.gall(x, z), 13, 0, 6);
    const stomach = -organs.stomach(x, z);
    if (stomach > -8) {
      const r = rugae.at((x - 40) / 1.6 + 20, (z + 250) / 1.6);
      const deep = smoothstep(9, 27, stomach);
      lay("stomach", stomach, lerp(24, 6, deep) + 2.6 * r * smoothstep(2, 10, stomach), r, 12);
      if (stomach > 6) {
        const level = 9.2;
        if (height.v[o] < level) water.v[o] = level;
      }
    }
    const spleen = -organs.spleen(x, z);
    if (spleen > -6) {
      const s = small(x / 13, z / 13);
      const islet = smoothstep(0.42, 0.26, s.a);
      lay("spleen", spleen, 16 + 5 * smoothstep(0, 24, spleen) + 2.2 * islet + 0.6 * n(x / 3, z / 3), islet * 2 - 1);
    }
    const kidney = -organs.kidneys(x, z);
    if (kidney > -6) {
      const rays = Math.sin(Math.atan2(z + 22, a - 176) * 26);
      const rind = smoothstep(15, 9, kidney);
      lay("kidney", kidney, 14 + 9 * Math.sqrt(clamp(kidney / 26, 0, 1)) + (1 - rind) * 0.8 * rays, rind > 0.5 ? 1 : 0.4 * rays - 0.4);
    }
    const gut = -organs.gut(x, z);
    const colon = -organs.colon(x, z);
    if (gut > -6) {
      const g = gutFolds.at((x + 130) / 1.75, (z + 40) / 1.75);
      const coil = Math.sqrt(clamp((g + 0.62) / 1.62, 0, 1));
      lay("gut", gut, 8 + 11.5 * coil, coil * 2 - 1);
    }
    if (colon > -6) {
      // One long pouch behind the other.
      lay("colon", colon, 9 + 19 * Math.sqrt(clamp(colon / 20, 0, 1)), Math.cos((along(x, z, COLON_LINE).s * Math.PI * 2) / 31), 5);
    }
    const bladder = -organs.bladder(x, z);
    if (bladder > -10) {
      lay("bladder", bladder, lerp(20, 4, smoothstep(2, 13, bladder)), 0, 9);
      if (bladder > 4) water.v[o] = 11;
    }
    const brain = -organs.brain(x, z);
    if (brain > -34) {
      // The skull is a wall round the brain, with gates where its plates meet.
      const turn = Math.atan2(x, BRAIN.z - z);
      const gate = Math.min(...[0.62, -0.62, 1.75, -1.75, 2.62, -2.62].map((g) => Math.abs(turn - g))) * 130;
      const bone = smoothstep(6, 11, -brain) * smoothstep(29, 23, -brain) * smoothstep(10, 17, gate);
      if (bone > 0) {
        h = lerp(h, 33 + 1.5 * n(x / 8, z / 8), bone);
        if (bone > 0.4) {
          k = kindOf("bone");
          p = n(x / 5, z / 5);
          f = bone;
        }
      }
      const g = brainFolds.at((x + 125) / 1.7, (z + 880) / 1.7);
      const fold = Math.sqrt(clamp((g + 0.72) / 1.72, 0, 1));
      const cleft = smoothstep(9, 3, Math.abs(x + 3 * n(0, z / 24)));
      lay("brain", brain, lerp(10 + 12 * fold + 6 * smoothstep(0, 70, brain), 9, cleft), lerp(fold * 2 - 1, -1, cleft), 10);
    }
    // The face: two eyes that look up, a nose, a mouth with its teeth.
    const eye = -organs.eyes(x, z);
    if (eye > -10) {
      lay("tissue", eye + 8, 12, -0.4, 6);
      if (eye > 0) lay("eye", eye, 13 + 15 * Math.sqrt(clamp(1 - ((23 - eye) / 23) ** 2, 0, 1)), 23 - eye, 1);
    }
    const nose = -Math.min(bar(x, z, [0, -668], [0, -636], 6, 11), circle(a, z, 11, -632, 7));
    if (nose > -6) h += 11 * smoothstep(-6, 8, nose);
    const mouth = -organs.mouth(x, z);
    if (mouth > -12) {
      h += 6 * smoothstep(-12, -4, mouth) * smoothstep(5, -2, mouth);
      if (mouth > 2) lay("mouth", mouth - 2, 6, 0, 6);
      const tongue = -circle(x / 1.5, z, 0, -592, 13);
      if (tongue > -3) lay("tongue", tongue, 6 + 6.5 * Math.sqrt(clamp(tongue / 12, 0, 1)), n(x / 2, z / 2), 4);
    }

    // Bones: ridges one can run along. The long ones are broken open in the middle, and in there is the marrow.
    BONES.forEach((b, nth) => {
      const d = -chain(x, z, b, 6);
      if (d < -5) return;
      const { s } = along(x, z, b.map(([bx, bz]) => [bx, bz]));
      const whole = b.reduce((sum, q, i) => sum + (i > 0 ? Math.hypot(q[0] - b[i - 1][0], q[1] - b[i - 1][1]) : 0), 0);
      const open = nth % 5 < 2 ? smoothstep(0.16, 0.3, s / whole) * smoothstep(0.86, 0.72, s / whole) : 0;
      const canal = open * smoothstep(5, 9, d);
      const top = 11 + 15 * Math.sqrt(clamp(d / 12, 0, 1));
      const red = canal > 0.5;
      lay(red ? "marrow" : "bone", d, lerp(top, 9.5 + 1.8 * n(x / 6, z / 6), canal), red ? n(x / 4, z / 4) : n(x / 5, z / 9), 5);
    });
    for (const [cx, cz, r] of KNUCKLES) {
      const d = -circle(x, z, cx, cz, r);
      if (d > -4) lay("bone", d, h + 1 + (r * 0.62) * Math.sqrt(clamp(d / r, 0, 1)) * 0.75, n(x / 5, z / 5), 3);
    }
    for (const [p0, p1, r] of RAYS) {
      const d = -bar(x, z, p0, p1, r);
      // Low ones: in a finger there is no way round them.
      if (d > -3) lay("bone", d, h + 0.4 + r * 0.45 * Math.sqrt(clamp(d / r, 0, 1)), n(x / 5, z / 5), 3);
    }
    // The windpipe: rings of gristle, half in the ground.
    for (const pipe of PIPES) {
      const d = -chain(x, z, pipe, 4);
      if (d < -4) continue;
      const { s } = along(x, z, pipe.map(([bx, bz]) => [bx, bz]));
      const ring = 0.5 + 0.5 * Math.cos((s * Math.PI * 2) / 9);
      lay("pipe", d, h + pipe[0][2] * 1.05 * Math.sqrt(clamp(d / pipe[0][2], 0, 1)) + ring * 1.1 * smoothstep(0, 5, d), ring * 2 - 1, 4);
    }

    // The skin: the land ends at its inner side.
    const rim = smoothstep(17, 9, e);
    if (rim > 0.5) {
      k = kindOf("skin");
      p = n(x / 3, z / 3);
      f = 1;
    }
    // The wall of skin that ends the land: a rounded crest just beyond the last step one can take, and behind it the body's flank falls away.
    banked.v[o] = h + 108 * smoothstep(12, -30, e) + 4 * rim;
    h += 40 * smoothstep(9, -13, e) + 3 * rim;
    h = lerp(h, VOID, smoothstep(-14, -48, e));
    height.v[o] = h;
    kind[o] = e < -30 ? 0 : k;
    firm.v[o] = f;
    pattern.v[o] = p;
  }

  // ---------- The rivers cut through all of it ----------

  const flowX = new Field(W, H);
  const flowZ = new Field(W, H);
  const fresh = new Field(W, H);
  const calm = banked.blur(7);
  const near = new Float32Array(W * H).fill(1e9);
  const level = new Float32Array(W * H);
  const wide = new Float32Array(W * H);
  for (const river of RIVERS) {
    const line = trace(river, 4);
    let levels = line.map(([x, z]) => clamp(calm.at((x - X0) / FINE, (z - Z0) / FINE), 6, 17) - 3.4);
    for (let round = 0; round < 60; round++) levels = levels.map((v, i) => (levels[Math.max(0, i - 1)] + v * 2 + levels[Math.min(levels.length - 1, i + 1)]) / 4);
    for (let q = 1; q < line.length; q++) {
      const [x, z, r, red] = line[q];
      const [px, pz] = line[q - 1];
      const l = Math.hypot(x - px, z - pz) || 1;
      const reach = Math.ceil((r + 18) / FINE);
      const [ci, cj] = [Math.round((x - X0) / FINE), Math.round((z - Z0) / FINE)];
      for (let j = Math.max(0, cj - reach); j <= Math.min(H - 1, cj + reach); j++) for (let i = Math.max(0, ci - reach); i <= Math.min(W - 1, ci + reach); i++) {
        const o = j * W + i;
        const d = Math.hypot(X0 + i * FINE - x, Z0 + j * FINE - z);
        if (d >= near[o]) continue;
        near[o] = d;
        level[o] = levels[q];
        wide[o] = r;
        fresh.v[o] = red;
        // The stream springs up at the heart and ends there.
        const ends = Math.min(1, (q * l) / 14, ((line.length - 1 - q) * l) / 14);
        const v = d < r ? CURRENT * (1 - 0.65 * (d / r) ** 2) * ends : 0;
        flowX.v[o] = ((x - px) / l) * v;
        flowZ.v[o] = ((z - pz) / l) * v;
      }
    }
  }
  for (let o = 0; o < W * H; o++) {
    const d = near[o];
    const r = wide[o];
    if (d > r + 18 || edge.v[o] < 4) continue;
    if (d < r + 1) {
      height.v[o] = level[o] - 0.6 - 4 * Math.max(0, 1 - (d / r) ** 2);
      water.v[o] = level[o];
      kind[o] = kindOf("blood");
      firm.v[o] = 1;
      pattern.v[o] = d / r;
    } else {
      const bank = smoothstep(r + 1, r + 15, d);
      height.v[o] = lerp(level[o] + 1.2 * smoothstep(r + 1, r + 4, d), height.v[o], bank);
    }
  }
  // Lakes only where the ground is lower than their level.
  for (let o = 0; o < W * H; o++) {
    if (water.v[o] === DRY || kind[o] === kindOf("blood")) continue;
    if (height.v[o] >= water.v[o]) water.v[o] = DRY;
    else kind[o] = kind[o] === kindOf("stomach") ? kindOf("acid") : kindOf("urine");
  }
  return { height, water, kind, edge, flowX, flowZ, fresh, firm, pattern };
}
import { COLON as COLON_LINE } from "./plan.ts";

/** The liver is made of six-sided lobules with a vein in the middle of each. How far a point is from the border of its own, from its middle, and in which direction. */
export const LOBULE = 47;
export function lobule(x: number, z: number): { edge: number; mid: number; angle: number; cx: number; cz: number } {
  const s = LOBULE;
  const hx = s * 0.8660254;
  let best = { d: 1e9, x: 0, z: 0 };
  const col = Math.round(x / hx);
  for (let c = col - 1; c <= col + 1; c++) {
    const shift = c & 1 ? s / 2 : 0;
    const row = Math.round((z - shift) / s);
    for (let r = row - 1; r <= row + 1; r++) {
      const [px, pz] = [c * hx, r * s + shift];
      const d = Math.hypot(px - x, pz - z);
      if (d < best.d) best = { d, x: px, z: pz };
    }
  }
  const [dx, dz] = [x - best.x, z - best.z];
  let edge = 1e9;
  for (let k = 0; k < 6; k++) {
    const t = (k * Math.PI) / 3 + Math.PI / 6;
    edge = Math.min(edge, s / 2 - (dx * Math.cos(t) + dz * Math.sin(t)));
  }
  return { edge, mid: best.d, angle: Math.atan2(dz, dx), cx: best.x, cz: best.z };
}
