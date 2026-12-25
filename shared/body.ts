import { GRID, OPEN, SKIN, STANDS, type Space, type Where } from "./land.ts";
import { clamp, len3, lookDir, type V3 } from "./math.ts";
import { DT, count } from "./rules.ts";

/** For the ground and the walls a germ is a ball, whatever it looks like: 2.3 micrometres across. */
export const BODY_R = 0.95;
/** Units per second. */
export const RUN = 16.5;
/** In blood, acid and urine, and inside a cell. */
export const WADE = 0.9;
/** At this size nothing has any weight to speak of: one starts and stops almost at once. */
const ACCEL = { ground: 130, air: 42, glide: 70 } as const;
const GRAVITY = 46;
/** Three units high, one and a half times a germ. */
const JUMP = 17;
/** Off a fat cell: eleven units. */
const BOUNCE = 32;
/** On the way down from the needle: how fast it falls, and how fast it can be steered. */
export const GLIDE = { fall: 21, dive: 40, run: 46 } as const;
/** Whoever looks down goes down faster: how fast at which pitch, and which pitch for how fast. */
const glideFall = (pitch: number): number => GLIDE.fall + (GLIDE.dive - GLIDE.fall) * clamp((-pitch - 0.55) / 0.6, 0, 1);
export const glidePitch = (fall: number): number => -0.55 - 0.6 * clamp((fall - GLIDE.fall) / (GLIDE.dive - GLIDE.fall), 0, 1);
export const DASH_SECONDS = 0.22;
export const DASH_COOLDOWN = 2;
const DASH_SPEED = 44;
/** Seconds it takes to squeeze through a membrane. */
export const CROSS_SECONDS = 0.34;
/** Steeper than this nobody gets up on foot: sixty degrees. Things of this size stick to whatever they crawl on. */
const STEEP = 1.75;
/** Under this height whoever is still beyond the skin on the way down sinks no further: it is more than the highest ground on the body. */
const OUT_THERE = 55;
/** Units one steps down without leaving the ground. */
const STEP_DOWN = 0.9;

export const BTN = { jump: 1, dash: 2, attack: 4, trait: 8, /** Out of the needle. */ leave: 16, /** Through the membrane it touches. */ act: 32 } as const;

export interface Input {
  seq: number;
  /** Right and forward, -1..1, relative to the view. */
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  buttons: number;
  /** Server tick the player was looking at, so a hit counts where it was seen. */
  seenTick: number;
  /** What is marked on the player's screen: see `NO_MARK` and `cellMark` in shared/aim.ts. What is marked is what gets hit. */
  target: number;
}

export interface Body extends V3 {
  /** Own movement. */
  vx: number;
  vy: number;
  vz: number;
  /** Shove from hits. Fades on its own and cannot be steered. */
  kx: number;
  ky: number;
  kz: number;
  where: Where;
  /** Squeezing through a membrane: seconds left, and where it ends. */
  crossT: number;
  tx: number;
  ty: number;
  tz: number;
  to: Where;
  dashT: number;
  dashCd: number;
  dashX: number;
  dashY: number;
  dashZ: number;
  dashHeld: boolean;
  jumpHeld: boolean;
  /** Stands on something. */
  ground: boolean;
  /** On the way down from the needle. */
  glide: boolean;
}

export interface Limits {
  /** 1 is normal. */
  speed: number;
  /** Held in place, even in a stream. */
  rooted: boolean;
}

export const newBody = (x: number, y: number, z: number, where: Where = OPEN): Body => ({
  x, y, z, vx: 0, vy: 0, vz: 0, kx: 0, ky: 0, kz: 0, where, crossT: 0, tx: 0, ty: 0, tz: 0, to: where,
  dashT: 0, dashCd: 0, dashX: 0, dashY: 0, dashZ: 0, dashHeld: false, jumpHeld: false, ground: false, glide: false,
});

const stream: V3 = { x: 0, y: 0, z: 0 };

/** Moves one germ by one tick. The server and the predicting page both run this. */
export function stepBody(b: Body, input: Input, space: Space, lim: Limits): void {
  const { land } = space;
  const [sin, cos] = [Math.sin(input.yaw), Math.cos(input.yaw)];
  let wx = -sin * input.mz + cos * input.mx;
  let wz = -cos * input.mz - sin * input.mx;
  const wl = Math.sqrt(wx * wx + wz * wz);
  if (wl > 1) {
    wx /= wl;
    wz /= wl;
  }
  if (lim.rooted) wx = wz = 0;

  const dash = (input.buttons & BTN.dash) !== 0;
  const dashed = dash && !b.dashHeld;
  b.dashHeld = dash;
  b.dashCd = count(b.dashCd);
  const jump = (input.buttons & BTN.jump) !== 0;
  const jumped = jump && !b.jumpHeld;
  b.jumpHeld = jump;

  if (b.crossT > 0) {
    // The end point is fixed when the squeeze begins, so nothing can go wrong half way through a wall.
    const k = Math.min(1, DT / b.crossT);
    b.x += (b.tx - b.x) * k;
    b.y += (b.ty - b.y) * k;
    b.z += (b.tz - b.z) * k;
    b.crossT = Math.max(0, b.crossT - DT);
    if (b.crossT < DT * 0.5) {
      b.crossT = 0;
      b.where = b.to;
      b.vx = b.vy = b.vz = 0;
      b.ground = true;
    }
    return;
  }

  if (dashed && b.dashCd === 0 && !lim.rooted && !b.glide) {
    const f = lookDir(input.yaw, 0);
    const still = wl < 0.2;
    const l = still ? 1 : Math.sqrt(wx * wx + wz * wz);
    b.dashX = still ? f.x : wx / l;
    b.dashY = 0;
    b.dashZ = still ? f.z : wz / l;
    b.dashT = DASH_SECONDS;
    b.dashCd = DASH_COOLDOWN;
  }
  // What holds a germ also stops one that is already on its way.
  if (lim.rooted) b.dashT = 0;

  const wet = b.ground && land.wet(b.x, b.z);
  if (b.dashT > 0) {
    b.dashT = count(b.dashT);
    const s = DASH_SPEED * lim.speed;
    b.vx = b.dashX * s;
    b.vz = b.dashZ * s;
    // A lunge may go up or down at its target.
    if (b.dashY !== 0) b.vy = b.dashY * s;
    else if (!b.ground) b.vy = Math.max(b.vy - GRAVITY * DT * 0.3, -12);
  } else {
    const top = (b.glide ? GLIDE.run : RUN * lim.speed * (wet || b.where >= 0 ? WADE : 1)) * (lim.rooted ? 0 : 1);
    const dx = wx * top - b.vx;
    const dz = wz * top - b.vz;
    const d = Math.sqrt(dx * dx + dz * dz);
    const k = d > 0 ? Math.min(1, ((b.glide ? ACCEL.glide : b.ground ? ACCEL.ground : ACCEL.air) * DT) / d) : 0;
    b.vx += dx * k;
    b.vz += dz * k;
    if (b.glide) {
      b.vy += (-glideFall(input.pitch) - b.vy) * Math.min(1, 5 * DT);
    } else if (jumped && b.ground && b.where === OPEN && !lim.rooted) {
      b.vy = JUMP;
      b.ground = false;
    } else if (!b.ground) b.vy = Math.max(-60, b.vy - GRAVITY * DT);
  }

  if (wet && !lim.rooted) space.flow(b, stream);
  else stream.x = stream.z = 0;
  const mx = b.vx + b.kx + stream.x;
  const my = b.vy + b.ky;
  const mz = b.vz + b.kz + stream.z;
  const fade = Math.max(0, 1 - 7 * DT);
  b.kx *= fade;
  b.ky *= fade;
  b.kz *= fade;
  if (len3(b.kx, b.ky, b.kz) < 0.3) b.kx = b.ky = b.kz = 0;

  // Short steps, so nothing fast can skip through a wall.
  const steps = clamp(Math.ceil((len3(mx, my, mz) * DT) / 0.6), 1, 20);
  const act = (input.buttons & BTN.act) !== 0;
  let door = -1;
  let [nx, nz] = [0, 0];
  let stood = b.ground && b.vy <= 0 && b.ky <= 0;
  for (let i = 0; i < steps; i++) {
    walk(b, (mx * DT) / steps, (mz * DT) / steps, space, stood);
    if (!stood) b.y += (my * DT) / steps;
    let held = false;
    for (let round = 0; round < 3; round++) {
      let hit = false;
      space.contacts(b.where, b, BODY_R, (c) => {
        // Up in the air the skin is no wall: from the chest one flies over to the hand. Off the map nobody gets, and whoever has sunk as low as one can
        // out there is brought back over the body faster than they can fly.
        if (b.glide && c.what === "edge") {
          if (round > 0) return;
          if (b.y > OUT_THERE + 1 && Math.abs(b.x) < -GRID.x0 && Math.abs(b.z) < -GRID.z0) return;
          c.depth = Math.min(c.depth, (2 * GLIDE.run * DT) / steps);
        }
        hit = true;
        b.x += c.nx * c.depth;
        b.y += c.ny * c.depth;
        b.z += c.nz * c.depth;
        if (c.ny >= STANDS) {
          held = true;
          if (b.vy < -6 && c.what === "solid" && land.solids[c.id].bouncy) {
            b.vy = BOUNCE;
            b.glide = held = false;
          }
        }
        // Whoever is outside touches a membrane from above as well: one comes down on a cell and goes in from there. Inside, where the ground falls
        // away under a cell, one stands on the membrane itself, and it is a way out for whoever heads into it.
        if (c.what === "cell" && (b.where === OPEN || c.ny < STANDS || c.nx * mx + c.nz * mz < 0)) {
          const flat = Math.sqrt(c.nx * c.nx + c.nz * c.nz) || 1;
          door = c.id;
          nx = c.nx / flat;
          nz = c.nz / flat;
        }
      });
      if (!hit) break;
    }
    // Whoever rests on something touches it by nothing at all. A hair more tells that it is still there: without that every second jump off a rib failed.
    if (stood && !held) space.contacts(b.where, b, BODY_R + 0.03, (c) => {
      if (c.ny < STANDS) return;
      held = true;
      // From up there one gets into a cell as well.
      if (c.what === "cell") door = c.id;
    });
    const floor = land.floor(b.x, b.z) + BODY_R;
    // Beyond the skin nobody comes down: whoever is still out there stops sinking, higher than any hill, until they are over the body again.
    if (aloft(b, b.x, b.z, space)) {
      if (b.y < OUT_THERE) b.y -= (Math.min(0, my) * DT) / steps;
    } else if (b.y <= floor || (stood && b.y - floor < STEP_DOWN)) {
      b.y = floor;
      held = b.vy <= 0 || b.y < floor;
    }
    if (b.vy > 0) held = false;
    if (held) {
      b.vy = 0;
      b.glide = false;
    }
    stood = held;
  }
  b.ground = stood;
  if (b.glide) return;

  // Through the membrane it touches: only on purpose. In, for whoever is outside, and out again, which a dash does as well.
  if (door < 0 || lim.rooted) return;
  if (b.where === OPEN ? act : act || b.dashT > 0) {
    const far = b.where === OPEN ? inside(space, door, b) : outside(space, b, nx, nz);
    if (!far) return;
    b.crossT = CROSS_SECONDS;
    b.tx = far.x;
    b.ty = far.y;
    b.tz = far.z;
    b.to = b.where === OPEN ? door : OPEN;
    b.dashT = 0;
  }
}

/** On the way down beyond the skin, where there is nothing to come down on or to run into. */
const aloft = (b: Body, x: number, z: number, space: Space): boolean => b.glide && space.land.edge(x, z) < SKIN;

/** One short step over the ground, along a slope that is too steep instead of up it. */
function walk(b: Body, dx: number, dz: number, space: Space, stood: boolean): void {
  if (dx === 0 && dz === 0) return;
  const { land } = space;
  if (aloft(b, b.x + dx, b.z + dz, space)) {
    b.x += dx;
    b.z += dz;
    return;
  }
  const here = b.y - BODY_R;
  if (stood) {
    // Uphill the way along the ground is longer than it looks from above.
    const rise = (land.floor(b.x + dx, b.z + dz) - here) / Math.sqrt(dx * dx + dz * dz);
    if (rise > 0.1) {
      const k = 1 / Math.sqrt(1 + 0.6 * Math.min(rise * rise, 4));
      dx *= k;
      dz *= k;
    }
  }
  const far = Math.sqrt(dx * dx + dz * dz);
  // Whoever is in the air has to get over what is in front of them.
  const most = stood ? STEEP * far + 0.02 : 0.05;
  if (land.floor(b.x + dx, b.z + dz) - here <= most) {
    b.x += dx;
    b.z += dz;
    return;
  }
  const g = land.gx * land.gx + land.gz * land.gz;
  if (g < 1e-6) return;
  const up = (dx * land.gx + dz * land.gz) / g;
  const [sx, sz] = [dx - land.gx * up, dz - land.gz * up];
  if (land.floor(b.x + sx, b.z + sz) - here > most) return;
  b.x += sx;
  b.z += sz;
}

/** Where a germ stands that comes into a cell from this side. */
function inside(space: Space, cell: number, from: V3): V3 {
  const [x, , z] = space.land.data.cells[cell].p;
  const p = { x: x + (from.x - x) * 0.3, y: 0, z: z + (from.z - z) * 0.3 };
  p.y = space.land.floor(p.x, p.z) + BODY_R;
  return p;
}
/** Where one stands that gets out of a cell on this side: the first place with room. The normal points into the cell. */
function outside(space: Space, from: V3, nx: number, nz: number): V3 | null {
  for (let s = BODY_R + 1.4; s < 14; s += 0.7) {
    const p = { x: from.x - nx * s, y: 0, z: from.z - nz * s };
    p.y = space.land.floor(p.x, p.z) + BODY_R;
    if (p.y - from.y < 5 && space.clearance(OPEN, p.x, p.y + 0.05, p.z) > BODY_R * 0.8) return p;
  }
  return space.room(from, BODY_R, 6, 30);
}

/** Turns a direction over the ground into the keys of someone who looks along yaw. */
export function runKeys(dx: number, dz: number, yaw: number): { mx: number; mz: number } {
  const mx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  const mz = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
  const k = 1 / Math.max(1, Math.abs(mx), Math.abs(mz));
  return { mx: mx * k, mz: mz * k };
}
