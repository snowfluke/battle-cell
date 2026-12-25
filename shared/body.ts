import { clamp, len3, lookDir, type V3 } from "./math.ts";
import { DT } from "./rules.ts";
import { TISSUE, TUBE, type Space, type Where } from "./world.ts";

/** A germ is a ball for the walls, whatever it looks like: 2.3 micrometres across. */
export const BODY_R = 0.95;
/** Units per second. In micrometres that is about what a fast bacterium swims. */
const SWIM = 14;
/** At this size water is like honey: you start and stop almost at once. */
const ACCEL = 95;
export const DASH_SECONDS = 0.22;
export const DASH_COOLDOWN = 2;
const DASH_SPEED = 44;
/** Seconds it takes to squeeze through a wall once it gives way. */
export const CROSS_SECONDS = 0.34;
/** How much faster the great vessels carry a germ that rushes along. */
export const RUSHING = 1.8;
/** After getting into a vessel its walls hold this long. It is only a few germs wide, and most people keep pressing ahead. */
const VESSEL_HOLDS = 1.1;

export const BTN = { up: 1, down: 2, dash: 4, attack: 8, trait: 16, leave: 32, /** On purpose: through the wall it touches, without pushing for long, and out of the great vessels at the next opening. */ act: 64, /** With the great vessels' stream, as fast as it goes. */ rush: 128, /** After the marked enemy: the server looks for a way. */ chase: 256 } as const;
/** How much faster a wall gives way to a dash, and to the action button. */
const HARD = { dash: 3, act: 8 } as const;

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
  /** Own swimming. */
  vx: number;
  vy: number;
  vz: number;
  /** Shove from hits. Fades on its own and cannot be steered. */
  kx: number;
  ky: number;
  kz: number;
  where: Where;
  /** Seconds spent pushing against a wall that gives way. Negative while the wall does not give way yet. */
  push: number;
  /** Squeezing through a wall: seconds left, and where it ends. */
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
}

export interface Limits {
  /** 1 is normal. */
  speed: number;
  /** Held in place, even in a stream. */
  rooted: boolean;
}

export const newBody = (x: number, y: number, z: number, where: Where = TISSUE): Body => ({
  x, y, z, vx: 0, vy: 0, vz: 0, kx: 0, ky: 0, kz: 0, where, push: 0, crossT: 0, tx: 0, ty: 0, tz: 0, to: where,
  dashT: 0, dashCd: 0, dashX: 0, dashY: 0, dashZ: 0, dashHeld: false,
});

const stream: V3 = { x: 0, y: 0, z: 0 };

/** Moves one germ by one tick. The server and the predicting client both run this. */
export function stepBody(b: Body, input: Input, space: Space, lim: Limits): void {
  const f = lookDir(input.yaw, input.pitch);
  const up = ((input.buttons & BTN.up) !== 0 ? 1 : 0) - ((input.buttons & BTN.down) !== 0 ? 1 : 0);
  let wx = f.x * input.mz + Math.cos(input.yaw) * input.mx;
  let wy = f.y * input.mz + up;
  let wz = f.z * input.mz - Math.sin(input.yaw) * input.mx;
  const wl = len3(wx, wy, wz);
  if (wl > 1) {
    wx /= wl;
    wy /= wl;
    wz /= wl;
  }
  if (lim.rooted) wx = wy = wz = 0;

  const dash = (input.buttons & BTN.dash) !== 0;
  const pressed = dash && !b.dashHeld;
  b.dashHeld = dash;
  b.dashCd = Math.max(0, b.dashCd - DT);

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
      b.push = b.where === TUBE ? -VESSEL_HOLDS : 0;
    }
    return;
  }

  if (pressed && b.dashCd === 0 && !lim.rooted) {
    const still = wl < 0.2;
    const l = still ? 1 : len3(wx, wy, wz);
    b.dashX = still ? f.x : wx / l;
    b.dashY = still ? f.y : wy / l;
    b.dashZ = still ? f.z : wz / l;
    b.dashT = DASH_SECONDS;
    b.dashCd = DASH_COOLDOWN;
  }

  const act = (input.buttons & BTN.act) !== 0;
  const inTube = b.where === TUBE;
  let trunk = false;
  if (inTube) {
    space.flow(b, stream, act);
    space.world.tube(b.x, b.y, b.z);
    const t = space.world.nearTube;
    trunk = t >= 0 && space.world.data.tubes[t].kind === "trunk";
    if ((input.buttons & BTN.rush) !== 0) {
      stream.x *= RUSHING;
      stream.y *= RUSHING;
      stream.z *= RUSHING;
    }
  } else stream.x = stream.y = stream.z = 0;

  // What holds a germ also stops one that is already on its way.
  if (lim.rooted) b.dashT = 0;
  if (b.dashT > 0) {
    b.dashT = Math.max(0, b.dashT - DT);
    const s = DASH_SPEED * lim.speed * (trunk ? 1.6 : 1);
    b.vx = b.dashX * s;
    b.vy = b.dashY * s;
    b.vz = b.dashZ * s;
  } else {
    // The great vessels are wide and quick, so steering across them has to be quick too.
    const s = SWIM * lim.speed * (trunk ? 3.2 : b.where >= 0 ? 0.85 : 1);
    const dx = wx * s - b.vx;
    const dy = wy * s - b.vy;
    const dz = wz * s - b.vz;
    const d = len3(dx, dy, dz);
    const k = d > 0 ? Math.min(1, (ACCEL * (trunk ? 2 : 1) * DT) / d) : 0;
    b.vx += dx * k;
    b.vy += dy * k;
    b.vz += dz * k;
  }

  const drift = lim.rooted ? 0 : 1;
  const mx = b.vx + b.kx + stream.x * drift;
  const my = b.vy + b.ky + stream.y * drift;
  const mz = b.vz + b.kz + stream.z * drift;
  const fade = Math.max(0, 1 - 7 * DT);
  b.kx *= fade;
  b.ky *= fade;
  b.kz *= fade;
  if (len3(b.kx, b.ky, b.kz) < 0.3) b.kx = b.ky = b.kz = 0;

  // Short steps, so nothing fast can skip through a wall.
  const far = len3(mx, my, mz) * DT;
  const steps = clamp(Math.ceil(far / 0.6), 1, 20);
  let wall: number | null = null;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let facing = 0;
  for (let i = 0; i < steps; i++) {
    b.x += (mx * DT) / steps;
    b.y += (my * DT) / steps;
    b.z += (mz * DT) / steps;
    for (let round = 0; round < 3; round++) {
      let hit = false;
      space.contacts(b.where, b, BODY_R, (c) => {
        hit = true;
        b.x += c.nx * c.depth;
        b.y += c.ny * c.depth;
        b.z += c.nz * c.depth;
        const into = -(wx * c.nx + wy * c.ny + wz * c.nz);
        if (into > 0.5 && into > facing) {
          const seconds = space.crossSeconds(c, b, b.where, act, b.dashT > 0);
          if (seconds !== null) {
            facing = into;
            wall = seconds;
            nx = c.nx;
            ny = c.ny;
            nz = c.nz;
          }
        }
      });
      if (!hit) break;
    }
  }

  if (b.push < 0) {
    b.push = act ? 0 : Math.min(0, b.push + DT);
    return;
  }
  if (wall === null || lim.rooted) {
    // A bumpy wall breaks contact for a tick now and then. That should not start the push over.
    b.push = Math.max(0, b.push - DT * 2);
    return;
  }
  b.push += DT * (act ? HARD.act : b.dashT > 0 ? HARD.dash : 1);
  if (b.push < wall) return;
  const far2 = space.beyond(b.where, b, nx, ny, nz, BODY_R);
  b.push = 0;
  if (!far2) return;
  b.crossT = CROSS_SECONDS;
  b.tx = far2.p.x;
  b.ty = far2.p.y;
  b.tz = far2.p.z;
  b.to = far2.where;
  b.dashT = 0;
}

/** Turns a direction in the world into the swim keys of someone who looks along yaw and pitch. */
export function swimKeys(dx: number, dy: number, dz: number, yaw: number, pitch: number): { mx: number; mz: number; up: number } {
  const mx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  const flat = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
  // Ahead means where one looks, so a steep view needs a lot of it to get on, and the up and down keys to make up for the climb.
  const mz = flat / Math.max(Math.cos(pitch), 0.05);
  const up = dy - Math.sin(pitch) * mz;
  const k = 1 / Math.max(1, Math.abs(mx), Math.abs(mz), Math.abs(up));
  return { mx: mx * k, mz: mz * k, up: up * k };
}
