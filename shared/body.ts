import { penetration, pushOut, type Arena, type Collider } from "./arena.ts";
import { clamp, forwardX, forwardZ, hypot } from "./math.ts";
import { DT, type Traits } from "./rules.ts";

export const BODY_R = 0.62;
export const BODY_H = 1.7;
const RUN = 9.6;
const GRAVITY = 28;
const JUMP = 11;
const CLIMB = 5.4;
const STEP = 0.6;
/** Rise over run that feet can still walk up. */
const MAX_SLOPE = 1.75;
export const DASH_SECONDS = 0.2;
export const DASH_COOLDOWN = 2;
const DASH_SPEED = 25;

export const BTN = { jump: 1, dash: 2, attack: 4, use: 8, heal: 16, throw: 32, trait: 64 } as const;

export interface Input {
  seq: number;
  /** Strafe and forward, -1..1, relative to yaw. */
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  buttons: number;
  slot: 0 | 1 | 2;
  /** Server tick the player was looking at, for fair melee. */
  seenTick: number;
  /** Throw the second throwable instead of the first. */
  alt: boolean;
}

export interface Body {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Shove from hits. Fades on its own and cannot be steered. */
  kx: number;
  kz: number;
  grounded: boolean;
  climbing: boolean;
  jumpHeld: boolean;
  dashHeld: boolean;
  stamina: number;
  dashT: number;
  dashCd: number;
  dashX: number;
  dashZ: number;
  /** Seconds spent pushing against something climbable. */
  pushT: number;
}

export interface Limits {
  speed: number;
  rooted: boolean;
  /** Gliding down from the ride. */
  gliding: boolean;
}

export const newBody = (x: number, y: number, z: number): Body => ({
  x, y, z, vx: 0, vy: 0, vz: 0, kx: 0, kz: 0, grounded: false, climbing: false, jumpHeld: false, dashHeld: false,
  stamina: 100, dashT: 0, dashCd: 0, dashX: 0, dashZ: 0, pushT: 0,
});

const approach = (v: number, target: number, by: number) => (v < target ? Math.min(v + by, target) : Math.max(v - by, target));

/** Moves one body by one tick. The server and the predicting client both run this. */
export function stepBody(b: Body, input: Input, arena: Arena, traits: Traits, lim: Limits): void {
  const fx = forwardX(input.yaw);
  const fz = forwardZ(input.yaw);
  let wx = fx * input.mz - fz * input.mx;
  let wz = fz * input.mz + fx * input.mx;
  const wl = hypot(wx, wz);
  if (wl > 1) {
    wx /= wl;
    wz /= wl;
  }
  if (lim.rooted) wx = wz = 0;
  const pushing = hypot(wx, wz) > 0.25;

  const jump = (input.buttons & BTN.jump) !== 0;
  const jumpPressed = jump && !b.jumpHeld && !lim.rooted;
  b.jumpHeld = jump;
  const dash = (input.buttons & BTN.dash) !== 0;
  const dashPressed = dash && !b.dashHeld;
  b.dashHeld = dash;

  b.dashCd = Math.max(0, b.dashCd - DT);
  if (dashPressed && b.dashCd === 0 && !lim.rooted && !lim.gliding) {
    if (b.climbing) b.climbing = false;
    const l = pushing ? hypot(wx, wz) : 1;
    b.dashX = pushing ? wx / l : fx;
    b.dashZ = pushing ? wz / l : fz;
    b.dashT = DASH_SECONDS;
    b.dashCd = DASH_COOLDOWN;
  }

  const inFluid = b.grounded && arena.isFluid(b.x, b.z);
  const speed = (lim.gliding ? 17 : RUN * traits.speed) * lim.speed * (inFluid ? 0.75 : 1);
  if (b.dashT > 0) {
    b.dashT = Math.max(0, b.dashT - DT);
    b.vx = b.dashX * DASH_SPEED * lim.speed;
    b.vz = b.dashZ * DASH_SPEED * lim.speed;
    b.vy = Math.max(b.vy, 0);
    if (b.dashT === 0) {
      b.vx *= 0.45;
      b.vz *= 0.45;
    }
  } else {
    const accel = (b.grounded ? 95 : 42) * DT;
    b.vx = approach(b.vx, wx * speed, accel);
    b.vz = approach(b.vz, wz * speed, accel);
  }

  if (b.climbing) stepClimb(b, arena, traits, jumpPressed, wx, wz);
  else if (jumpPressed && b.grounded) {
    b.vy = JUMP * traits.jump;
    b.grounded = false;
  }
  if (!b.climbing && !b.grounded && b.dashT === 0) {
    b.vy -= GRAVITY * DT;
    b.vy = Math.max(b.vy, lim.gliding ? -17 : -42);
  }

  // The bloodstream carries whatever stands in it.
  const flow = inFluid && !lim.rooted ? arena.flowAt(b.x, b.z) : null;
  const mx = (b.climbing ? 0 : b.vx) + b.kx + (flow ? flow.x * traits.swim : 0);
  const mz = (b.climbing ? 0 : b.vz) + b.kz + (flow ? flow.z * traits.swim : 0);
  const fade = Math.max(0, 1 - (b.grounded ? 6 : 2.2) * DT);
  b.kx *= fade;
  b.kz *= fade;
  if (hypot(b.kx, b.kz) < 0.2) b.kx = b.kz = 0;
  // Two half steps keep a dash from skipping through a thin wall.
  moveFlat(b, arena, mx * DT * 0.5, mz * DT * 0.5);
  const wall = moveFlat(b, arena, mx * DT * 0.5, mz * DT * 0.5);
  b.y += b.vy * DT;

  if (!b.climbing && !lim.rooted) startClimb(b, wall, wx, wz);
  land(b, arena);
}

/** Moves on the ground plane, stopping at steep ground, the map edge and colliders. */
function moveFlat(b: Body, arena: Arena, dx: number, dz: number): { c: Collider; nx: number; nz: number } | null {
  const free = (x: number, z: number) => {
    if (!arena.spec.inside(x, z)) return false;
    const rise = arena.groundAt(x, z) - Math.max(b.y, arena.groundAt(b.x, b.z));
    return rise <= hypot(x - b.x, z - b.z) * MAX_SLOPE + 0.02;
  };
  if (free(b.x + dx, b.z + dz)) {
    b.x += dx;
    b.z += dz;
  } else if (free(b.x + dx, b.z)) b.x += dx;
  else if (free(b.x, b.z + dz)) b.z += dz;

  let touched: { c: Collider; nx: number; nz: number } | null = null;
  arena.eachNear(b.x, b.z, BODY_R + 0.2, (c) => {
    if (b.y >= c.y1 - (b.grounded ? STEP : 0.12) || b.y + BODY_H <= c.y0) return;
    const n = pushOut(c, b, BODY_R);
    if (n) touched = { c, ...n };
  });
  return touched;
}

function startClimb(b: Body, wall: { c: Collider; nx: number; nz: number } | null, wx: number, wz: number): void {
  const into = wall ? -(wx * wall.nx + wz * wall.nz) : 0;
  if (!wall || into < 0.55 || b.y >= wall.c.climbTo - 0.05 || b.stamina < 5) {
    b.pushT = 0;
    return;
  }
  b.pushT += DT;
  // Low ledges are mantled at once. Tall things need a deliberate push, so brushing past them does not grab hold.
  const low = wall.c.climbTo - b.y < 1.7;
  if (b.pushT >= (low ? DT : 0.16)) {
    b.climbing = true;
    b.grounded = false;
    b.pushT = 0;
    b.vy = 0;
  }
}

function stepClimb(b: Body, arena: Arena, traits: Traits, jumpPressed: boolean, wx: number, wz: number): void {
  let hold: Collider | null = null;
  let best = 0;
  arena.eachNear(b.x, b.z, BODY_R + 0.4, (c) => {
    if (b.y >= c.y1 || b.y + BODY_H <= c.y0) return;
    const p = penetration(c, b.x, b.z, BODY_R + 0.3);
    if (p > best) {
      best = p;
      hold = c;
    }
  });
  const c = hold as Collider | null;
  if (!c || b.stamina <= 0 || hypot(b.kx, b.kz) > 6) {
    b.climbing = false;
    return;
  }
  const l = hypot(b.x - c.x, b.z - c.z) || 1;
  const nx = (b.x - c.x) / l;
  const nz = (b.z - c.z) / l;
  if (jumpPressed) {
    b.climbing = false;
    b.vy = JUMP * 0.95 * traits.jump;
    const away = wx * nx + wz * nz > 0.1;
    b.vx = (away ? wx : nx) * 10;
    b.vz = (away ? wz : nz) * 10;
    return;
  }
  const into = -(wx * nx + wz * nz);
  const up = into > 0.25 ? 1 : into < -0.4 ? -1.3 : 0;
  b.vy = up * CLIMB * traits.climb;
  b.stamina = Math.max(0, b.stamina - (up > 0 ? 13 : 4) * DT);
  if (b.y + b.vy * DT >= c.climbTo) {
    if (c.climbTo >= c.y1) {
      // Over the lip and on to the top.
      b.climbing = false;
      b.y = c.y1 + 0.05;
      b.vy = 2;
      b.x -= nx * 0.5;
      b.z -= nz * 0.5;
      b.vx = wx * 6;
      b.vz = wz * 6;
    } else b.vy = 0;
  }
}

function land(b: Body, arena: Arena): void {
  for (const p of arena.pads) {
    if (b.vy <= 0 && b.y < p.y && b.y > p.y - 4 && hypot(b.x - p.x, b.z - p.z) < p.r * 0.95) {
      b.vy = p.power;
      b.grounded = false;
      b.climbing = false;
      return;
    }
  }
  const floor = arena.floorAt(b.x, b.z, b.y, b.grounded ? STEP : 0.35);
  const stick = b.grounded && b.vy <= 0 ? 0.45 : 0;
  // Climbing down reaches the ground; holding on at ground level does not count as standing.
  if (b.y <= floor + stick && (b.climbing ? b.vy < 0 : b.vy <= 0.01)) {
    b.y = floor;
    b.vy = 0;
    b.grounded = true;
    b.climbing = false;
    b.stamina = Math.min(100, b.stamina + 34 * DT);
  } else if (b.y < floor) {
    b.y = floor;
  } else {
    b.grounded = false;
  }
  b.stamina = clamp(b.stamina, 0, 100);
}
