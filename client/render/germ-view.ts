import { CanvasTexture, Group, Mesh, SkinnedMesh, Sprite, SpriteMaterial, type Material, type Object3D } from "three";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { WEAPONS, type WeaponId } from "../../shared/items.ts";
import { angleDelta, clamp, forwardX, forwardZ, hypot, lerp } from "../../shared/math.ts";
import { FLAG, type FighterInfo, type Life } from "../../shared/protocol.ts";
import { MAX_MEMBRANE } from "../../shared/rules.ts";
import { germMaterial, propMaterial, type GermUniforms } from "./materials.ts";
import type { Models } from "./models.ts";

export const TINTS = ["#8fd62a", "#ff8a1f", "#25b7c9", "#8a5cf0", "#f0c419", "#e8437a"] as const;
export type Relation = "self" | "mate" | "enemy";
const RIMS: Record<Relation, string> = { self: "#12061c", mate: "#0050d8", enemy: "#c80024" };
const HELD: Record<WeaponId, string | null> = {
  bare: null, spike: "spike", whip: "whip", hammer: "hammer", platelets: "platelets", antibody: "antibody", acid: "acid", phages: "phage_trio",
};
const LEGS = [
  { name: "leg1L", side: -1, phase: 0 }, { name: "leg2R", side: 1, phase: 0 },
  { name: "leg1R", side: 1, phase: Math.PI }, { name: "leg2L", side: -1, phase: Math.PI },
] as const;
const BONES = [
  "root", "abdomen", "thorax", "head", "antL", "antR", "tailA", "tailB", "armLa", "armLb", "armRa", "armRb",
  "leg1La", "leg1Lb", "leg1Ra", "leg1Rb", "leg2La", "leg2Lb", "leg2Ra", "leg2Rb",
] as const;
type Bone = (typeof BONES)[number];

export interface GermPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  health: number;
  /** Full health for this germ. */
  most: number;
  membrane: number;
  weapon: WeaponId;
  flags: number;
  attacks: number;
  life: Life;
}

/** One germ on screen. All motion is worked out from where it is and what it is doing. */
export class GermView {
  readonly root = new Group();
  readonly uniforms: GermUniforms;
  private readonly bones = {} as Record<Bone, Object3D>;
  private readonly rest = {} as Record<Bone, { x: number; y: number; z: number }>;
  private readonly material: Material;
  private readonly hand = new Group();
  private held: WeaponId = "bare";
  private phase = 0;
  private bodyYaw = 0;
  private speed = 0;
  private lastX = 0;
  private lastY = 0;
  private lastZ = 0;
  private lean = 0;
  private wall = 0;
  private air = 0;
  private swing = 0;
  private swingSpeed = 1;
  private swingKind: "stab" | "slash" | "throw" | "kick" = "slash";
  private attacks = -1;
  private flash = 0;
  private born = 0;
  private puff = 1;
  private tag: Sprite | null = null;
  dying = 0;

  constructor(
    private readonly models: Models,
    readonly info: FighterInfo,
    readonly relation: Relation,
  ) {
    const { material, uniforms } = germMaterial();
    this.material = material;
    this.uniforms = uniforms;
    uniforms.uTint.value.set(TINTS[info.tint]);
    uniforms.uLine.value.set(RIMS[relation]);
    const rig = clone(models.germ(info.germ));
    rig.traverse((o) => {
      if (o instanceof SkinnedMesh) {
        o.material = material;
        // The rest-pose bounds miss a raised arm or a tilted body; the root group is culled by hand instead.
        o.frustumCulled = false;
      }
      // The loader renames nodes that share a name across the four rigs and keeps the original here.
      const name: unknown = o.userData.name ?? o.name;
      if ((BONES as readonly unknown[]).includes(name)) {
        const n = name as Bone;
        this.bones[n] = o;
        this.rest[n] = { x: o.position.x, y: o.position.y, z: o.position.z };
      }
    });
    for (const n of BONES) if (!this.bones[n]) throw new Error(`Germ ${info.germ} is missing bone ${n}`);
    this.hand.position.set(0.08, -0.04, -0.36);
    this.bones.armRb.add(this.hand);
    this.root.add(rig);
    if (relation !== "self") this.setName(info.name);
  }

  setName(name: string): void {
    if (this.relation === "self") return;
    if (this.tag) {
      this.root.remove(this.tag);
      this.tag.material.map?.dispose();
      this.tag.material.dispose();
    }
    this.tag = nameTag(name, this.relation === "mate" ? "#9cc4ff" : "#ffffff");
    this.tag.position.y = 2.55;
    this.root.add(this.tag);
  }
  hit(): void {
    this.flash = 1;
  }
  dispose(): void {
    this.material.dispose();
    this.tag?.material.map?.dispose();
    this.tag?.material.dispose();
  }

  private hold(weapon: WeaponId): void {
    this.held = weapon;
    this.hand.clear();
    const model = HELD[weapon];
    if (!model) return;
    const m = new Mesh(this.models.geometry(model), HELD_MATERIAL);
    this.hand.add(m);
  }

  /** `t` is seconds since the page loaded; `camera` distance decides whether to show the name. */
  update(p: GermPose, dt: number, t: number, distance: number): void {
    const b = this.bones;
    for (const n of BONES) b[n].rotation.set(0, 0, 0);
    if (this.dying > 0) {
      this.updateDeath(dt);
      return;
    }
    this.born = Math.min(1, this.born + dt * 5);
    const vx = (p.x - this.lastX) / Math.max(dt, 1e-3);
    const vz = (p.z - this.lastZ) / Math.max(dt, 1e-3);
    const vy = (p.y - this.lastY) / Math.max(dt, 1e-3);
    const jumped = hypot(p.x - this.lastX, p.z - this.lastZ) > 6;
    this.lastX = p.x;
    this.lastY = p.y;
    this.lastZ = p.z;
    this.speed = lerp(this.speed, jumped ? 0 : Math.min(26, hypot(vx, vz)), clamp(dt * 12, 0, 1));
    const climbing = (p.flags & FLAG.climbing) !== 0;
    const grounded = (p.flags & FLAG.grounded) !== 0;
    const gliding = p.life === "falling";
    const riding = p.life === "riding";
    this.root.position.set(p.x, p.y, p.z);
    this.root.scale.setScalar(this.born);

    this.bodyYaw += angleDelta(this.bodyYaw, p.yaw) * clamp(dt * 16, 0, 1);
    this.root.rotation.y = this.bodyYaw;
    this.wall = lerp(this.wall, climbing ? 1 : 0, clamp(dt * 10, 0, 1));
    this.air = lerp(this.air, grounded || climbing || riding ? 0 : 1, clamp(dt * 14, 0, 1));

    // Walk: diagonal pairs of legs swing together.
    const forward = vx * forwardX(this.bodyYaw) + vz * forwardZ(this.bodyYaw);
    const moving = climbing ? Math.abs(vy) * 1.3 : this.speed;
    this.phase += moving * dt * 2.4 * (forward < -1 && !climbing ? -1 : 1);
    const stride = clamp(moving / 9, 0, 1) * (1 - this.air);
    for (const l of LEGS) {
      const a = b[`${l.name}a` as Bone];
      const k = b[`${l.name}b` as Bone];
      const s = Math.sin(this.phase + l.phase);
      const up = Math.max(0, Math.cos(this.phase + l.phase));
      a.rotation.y = s * 0.55 * stride * l.side;
      a.rotation.z = (up * 0.4 * stride + this.air * 0.5) * l.side + (gliding ? Math.sin(t * 26 + l.phase) * 0.22 : 0);
      k.rotation.z = (-up * 0.5 * stride - this.air * (vy > 0 ? 0.9 : 0.2)) * l.side;
      k.rotation.y = -s * 0.25 * stride * l.side;
    }
    const bob = Math.abs(Math.sin(this.phase)) * 0.09 * stride;
    const breathe = Math.sin(t * 2.4 + this.info.id) * 0.02;
    b.root.position.y = this.rest.root.y + bob + breathe * (1 - stride);
    this.lean = lerp(this.lean, clamp(-forward * 0.022, -0.25, 0.25), clamp(dt * 8, 0, 1));
    b.root.rotation.x = this.lean * (1 - this.wall) + this.wall * 1.35 + (gliding ? -0.35 : 0);
    b.root.rotation.z = Math.sin(this.phase) * 0.05 * stride;
    b.root.position.z = this.rest.root.z - this.wall * 0.1;
    b.abdomen.rotation.y = Math.sin(this.phase) * 0.12 * stride + Math.sin(t * 1.3 + this.info.id * 2) * 0.04;
    b.abdomen.rotation.x = -0.05 * stride + breathe * 2;
    // Tails and flagella never stop, and whip harder on the move.
    const whip = 0.16 + 0.3 * Math.min(1, moving / 9);
    b.tailA.rotation.y = Math.sin(t * 6 + this.info.id - this.phase * 0.5) * whip;
    b.tailB.rotation.y = Math.sin(t * 6 + this.info.id - this.phase * 0.5 - 1.3) * whip * 1.7;
    b.tailB.rotation.x = Math.sin(t * 4.2 + this.info.id) * 0.12;
    b.head.rotation.x = clamp(p.pitch * 0.6, -0.5, 0.5) - this.lean - this.wall * 0.9;
    b.head.rotation.y = Math.sin(t * 0.8 + this.info.id * 3) * 0.12 * (1 - stride);
    b.antL.rotation.set(Math.sin(t * 5 + 1 + this.info.id) * 0.2, 0, Math.sin(t * 3.1) * 0.2);
    b.antR.rotation.set(Math.sin(t * 4.6 + this.info.id) * 0.2, 0, -Math.sin(t * 3.4) * 0.2);
    b.thorax.rotation.x = clamp(p.pitch * 0.35, -0.3, 0.3);

    this.arms(p, dt, t);
    if ((p.flags & (FLAG.feeding | FLAG.infecting)) !== 0) {
      b.thorax.rotation.x -= 1.05 + Math.sin(t * 9) * 0.08;
      b.head.rotation.x = -0.6;
      b.abdomen.rotation.x = 0.25 + Math.sin(t * 9) * 0.06;
    }
    if ((p.flags & FLAG.healing) !== 0) {
      b.armLa.rotation.set(0.9, -0.7, 0);
      b.armLb.rotation.set(1.1 + Math.sin(t * 14) * 0.1, -0.6, 0);
      b.head.rotation.x = 0.35;
    }
    if ((p.flags & FLAG.reviving) !== 0) {
      b.armLa.rotation.x = Math.sin(t * 13) * 0.5;
      b.armRa.rotation.x = -Math.sin(t * 13) * 0.5;
    }
    if ((p.flags & FLAG.rooted) !== 0) b.root.rotation.z += Math.sin(t * 30) * 0.06;

    if (p.weapon !== this.held) this.hold(p.weapon);
    this.flash = Math.max(0, this.flash - dt * 7);
    const u = this.uniforms;
    u.uFlash.value = this.flash * 0.8;
    u.uHealth.value = lerp(u.uHealth.value, clamp(p.health / p.most, 0, 1), clamp(dt * 8, 0, 1));
    u.uMembrane.value = p.membrane / MAX_MEMBRANE;
    u.uTagged.value = (p.flags & FLAG.tagged) !== 0 ? 1 : 0;
    const active = (p.flags & FLAG.trait) !== 0;
    // A parasite in its new coat is a shimmer to enemies and a ghost to friends.
    const solid = active && this.info.germ === "parasite" ? (this.relation === "enemy" ? 0.06 : 0.4) : 1;
    u.uSolid.value = lerp(u.uSolid.value, solid, clamp(dt * 9, 0, 1));
    if (u.uSolid.value > 0.98) u.uSolid.value = 1;
    this.puff = lerp(this.puff, active && this.info.germ === "amoeba" ? 1.55 : 1, clamp(dt * 12, 0, 1));
    this.root.scale.multiplyScalar(this.puff);
    u.uCharge.value = (p.flags & FLAG.charged) !== 0 ? 1 : 0;
    if (this.tag) {
      this.tag.visible = !riding && u.uSolid.value > 0.3 && distance > 3 && distance < (this.relation === "mate" ? 200 : 24);
      const k = clamp(distance / 14, 0.25, this.relation === "mate" ? 5 : 1.6);
      this.tag.scale.set(3.2 * k, 0.8 * k, 1);
    }
  }

  private arms(p: GermPose, dt: number, t: number): void {
    const b = this.bones;
    if (this.attacks < 0) this.attacks = p.attacks;
    // The local player's swings start from their own button press, not from the server's count.
    if (p.attacks !== this.attacks && this.relation !== "self") this.startSwing(p.weapon);
    this.attacks = p.attacks;
    const idle = Math.sin(t * 2.2 + this.info.id) * 0.05;
    b.armLa.rotation.set(idle, 0.1, 0);
    b.armRa.rotation.set(-idle + p.pitch * 0.4, 0, 0);
    if (this.swing <= 0) return;
    this.swing = Math.max(0, this.swing - dt * this.swingSpeed);
    const k = 1 - this.swing;
    // Pull back for the first third, then snap through.
    const hit = k < 0.3 ? -k / 0.3 : 1 - ((k - 0.3) / 0.7) ** 2 * 1;
    switch (this.swingKind) {
      case "stab":
        b.armRa.rotation.x += 0.15;
        b.armRb.position.set(this.rest.armRb.x, this.rest.armRb.y, this.rest.armRb.z);
        this.hand.position.z = -0.36 - hit * 1.0;
        b.thorax.rotation.y = hit * 0.35;
        break;
      case "slash":
        b.armRa.rotation.y = hit * 1.25;
        b.armRa.rotation.x += 0.35 - Math.max(0, hit) * 0.5;
        b.thorax.rotation.y = hit * 0.7;
        b.armLa.rotation.y = this.held === "bare" ? -hit * 1.0 : 0;
        break;
      case "kick":
        b.armRa.rotation.x += -0.5 + hit * 1.5;
        b.root.rotation.x += Math.max(0, hit) * 0.35;
        break;
      case "throw":
        b.armRa.rotation.x += hit < 0 ? -hit * 1.7 : 1.7 - k * 2.6;
        b.thorax.rotation.y = -hit * 0.35;
        break;
    }
    if (this.swing === 0) this.hand.position.z = -0.36;
  }

  /** Starts at once for the local player, who should not wait for the server to see their own swing. */
  startSwing(weapon: WeaponId): void {
    const def = WEAPONS[weapon];
    this.swing = 1;
    this.swingSpeed = 1 / clamp(def.cooldown * 0.75, 0.22, 0.6);
    this.swingKind = def.kind !== "melee" ? "throw" : weapon === "spike" ? "stab" : weapon === "whip" ? "kick" : "slash";
    this.hand.position.z = -0.36;
  }

  /** Flips on to its back, curls up and shrinks away. */
  private updateDeath(dt: number): void {
    this.dying += dt;
    const k = clamp(this.dying / 0.45, 0, 1);
    const b = this.bones;
    this.root.position.y = this.lastY + Math.sin(k * Math.PI) * 1.3 + k * 0.5;
    b.root.rotation.z = k * Math.PI;
    for (const l of LEGS) {
      b[`${l.name}a` as Bone].rotation.z = l.side * k * 0.9;
      b[`${l.name}b` as Bone].rotation.z = -l.side * k * 1.9 + Math.sin(this.dying * 30 + l.phase) * 0.15 * (1 - clamp(this.dying - 0.6, 0, 1));
    }
    this.root.scale.setScalar(clamp((1.7 - this.dying) * 3, 0, 1));
    this.uniforms.uHealth.value = 0;
    this.uniforms.uSolid.value = 1;
    this.uniforms.uFlash.value = 0;
    if (this.tag) this.tag.visible = false;
  }
  get gone(): boolean {
    return this.dying > 1.7;
  }
}

const HELD_MATERIAL = propMaterial();

function nameTag(name: string, colour: string): Sprite {
  const cv = document.createElement("canvas");
  cv.width = 256;
  cv.height = 64;
  const g = cv.getContext("2d");
  if (!g) throw new Error("No 2D canvas");
  g.font = "600 30px Rubik, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.lineWidth = 7;
  g.lineJoin = "round";
  g.strokeStyle = "rgba(28,11,38,0.95)";
  g.strokeText(name, 128, 34, 244);
  g.fillStyle = colour;
  g.fillText(name, 128, 34, 244);
  const map = new CanvasTexture(cv);
  const s = new Sprite(new SpriteMaterial({ map, transparent: true, depthWrite: false, fog: false, toneMapped: false }));
  s.renderOrder = 5;
  return s;
}
