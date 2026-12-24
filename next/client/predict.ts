import { newBody, stepBody, type Body, type Input, type Limits } from "../shared/body.ts";
import { len3, type V3 } from "../shared/math.ts";
import type { SelfSnap } from "../shared/protocol.ts";
import { DT } from "../shared/rules.ts";
import type { Space } from "../shared/world.ts";

/** Corrections larger than this are shown at once; smaller ones are smoothed away. */
const SNAP = 9;

/** The player's own germ, moved at once by the same code the server runs, and corrected when the server disagrees. */
export class Predictor {
  body: Body = newBody(0, 0, 0);
  private before: V3 = { x: 0, y: 0, z: 0 };
  private readonly waiting: Input[] = [];
  private limits: Limits = { speed: 1, rooted: false };
  /** Difference between what was drawn and what is right, fading out. */
  private readonly slip: V3 = { x: 0, y: 0, z: 0 };
  /** False until the server has said where we are. */
  known = false;

  constructor(private readonly space: Space) {}

  step(input: Input): void {
    this.waiting.push(input);
    if (this.waiting.length > 60) this.waiting.shift();
    if (!this.known) return;
    this.before = { x: this.body.x, y: this.body.y, z: this.body.z };
    stepBody(this.body, input, this.space, this.limits);
  }

  correct(self: SelfSnap, simulate: boolean): void {
    const old = { x: this.body.x, y: this.body.y, z: this.body.z };
    const oldBefore = this.before;
    while (this.waiting.length > 0 && this.waiting[0].seq <= self.ack) this.waiting.shift();
    this.body = { ...self.body };
    this.limits = { speed: self.speed, rooted: self.rooted };
    if (simulate) for (const i of this.waiting) stepBody(this.body, i, this.space, this.limits);
    if (!this.known) {
      this.known = true;
      this.before = { x: this.body.x, y: this.body.y, z: this.body.z };
      this.slip.x = this.slip.y = this.slip.z = 0;
      return;
    }
    const dx = old.x - this.body.x;
    const dy = old.y - this.body.y;
    const dz = old.z - this.body.z;
    if (len3(dx, dy, dz) > SNAP) {
      this.slip.x = this.slip.y = this.slip.z = 0;
      this.before = { x: this.body.x, y: this.body.y, z: this.body.z };
      return;
    }
    this.slip.x += dx;
    this.slip.y += dy;
    this.slip.z += dz;
    this.before = { x: oldBefore.x - dx, y: oldBefore.y - dy, z: oldBefore.z - dz };
  }

  /** Where to draw it: between the last two steps, plus what is left of an old mistake. */
  place(sinceStep: number, dt: number, out: V3): V3 {
    const k = Math.min(1, sinceStep / DT);
    const fade = Math.exp(-dt * 11);
    this.slip.x *= fade;
    this.slip.y *= fade;
    this.slip.z *= fade;
    out.x = this.before.x + (this.body.x - this.before.x) * k + this.slip.x;
    out.y = this.before.y + (this.body.y - this.before.y) * k + this.slip.y;
    out.z = this.before.z + (this.body.z - this.before.z) * k + this.slip.z;
    return out;
  }
}
