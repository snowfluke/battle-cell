import { CircleGeometry, Color, Mesh, MeshBasicMaterial, RingGeometry, type Object3D, type Scene } from "three";
import type { Arena } from "../../shared/arena.ts";
import { TIERS, type Loot, type LootKind } from "../../shared/items.ts";
import { clamp } from "../../shared/math.ts";
import { SHOT_KINDS, type CellSnap, type ShotKind } from "../../shared/protocol.ts";
import { CELL_KINDS, TICK_HZ, type CellKind } from "../../shared/rules.ts";
import { propMaterial } from "./materials.ts";
import type { Models } from "./models.ts";
import { Swarm } from "./swarm.ts";

export const LOOT_MODEL: Record<LootKind, string> = {
  spike: "spike", whip: "whip", hammer: "hammer", platelets: "platelets", antibody: "antibody", acid: "acid", phages: "phage_trio",
  histamine: "histamine", clot: "clot", sugar: "sugar", membrane: "membrane",
};
const LOOT_SIZE: Partial<Record<LootKind, number>> = { spike: 0.6, whip: 0.7, hammer: 0.7, platelets: 1.1, antibody: 0.85, sugar: 1.1, membrane: 1.2, histamine: 1.1, clot: 1.1 };
/** Things that are long and flat on the floor stand better tipped up. */
const TIPPED: ReadonlySet<LootKind> = new Set(["spike", "whip", "hammer", "antibody"]);
const KIND_COLOUR: Partial<Record<LootKind, string>> = { sugar: "#ff8a1a", membrane: "#1a8ad0", histamine: "#c8461a", clot: "#a81430" };

export interface ShotView {
  id: number;
  kind: ShotKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
}
export interface CellView extends CellSnap {
  /** 0..1, white for a moment after a hit. */
  flash: number;
  /** How the player should read it: null for the body, else whose side it was turned to. */
  side: "mate" | "enemy" | null;
}

/** Loot, things in the air, spores, the body's cells, and the shadows under everyone. */
export class Things {
  private readonly material = propMaterial({ glow: 0.12, fade: true });
  private readonly loot = new Map<LootKind, Swarm>();
  private readonly shots = new Map<ShotKind, Swarm>();
  private readonly cells = new Map<CellKind, Swarm>();
  private readonly healthy: Swarm;
  private readonly husks: Swarm;
  private readonly halo: Swarm;
  private readonly shadow: Swarm;
  private readonly spores: Swarm;
  private readonly pillMesh: Mesh;
  private pill: { x: number; y: number; z: number; landTick: number } | null = null;
  private readonly tones: Color[];
  private readonly kindTones = new Map<LootKind, Color>();
  private readonly all: Swarm[] = [];
  private readonly tone = new Color();

  constructor(
    private readonly scene: Scene,
    private readonly arena: Arena,
    models: Models,
  ) {
    const make = (model: string, max: number) => {
      const s = new Swarm(models.geometry(model), this.material, max);
      this.all.push(s);
      scene.add(s.mesh);
      return s;
    };
    for (const k of Object.keys(LOOT_MODEL) as LootKind[]) this.loot.set(k, make(LOOT_MODEL[k], 60));
    for (const k of SHOT_KINDS) this.shots.set(k, make(k, 40));
    for (const k of CELL_KINDS) this.cells.set(k, make(k, 24));
    this.healthy = make("cell_healthy", arena.hostCells.length);
    this.husks = make("cell_husk", arena.hostCells.length);
    this.spores = make("spore", 12);
    const flat = (g: CircleGeometry | RingGeometry, m: MeshBasicMaterial, max: number) => {
      const s = new Swarm(g.rotateX(-Math.PI / 2), m, max);
      this.all.push(s);
      scene.add(s.mesh);
      return s;
    };
    this.halo = flat(new RingGeometry(0.6, 0.95, 22), new MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false }), 240);
    this.shadow = flat(new CircleGeometry(1, 20), new MeshBasicMaterial({ color: "#3a0a3a", transparent: true, opacity: 0.32, depthWrite: false }), 90);
    this.shadow.mesh.renderOrder = 1;
    this.pillMesh = new Mesh(models.geometry("pill"), this.material);
    this.pillMesh.visible = false;
    scene.add(this.pillMesh);
    this.tones = TIERS.map((t) => new Color(t.color));
    for (const [k, c] of Object.entries(KIND_COLOUR)) this.kindTones.set(k as LootKind, new Color(c));
  }
  dispose(): void {
    for (const s of this.all) {
      this.scene.remove(s.mesh);
      s.mesh.dispose();
    }
    this.scene.remove(this.pillMesh);
    this.material.dispose();
  }
  dropPill(p: { x: number; y: number; z: number; landTick: number }): void {
    this.pill = p;
  }

  update(o: {
    loot: Iterable<Loot>;
    shots: Iterable<ShotView>;
    spores: Iterable<{ x: number; y: number; z: number; waking: number }>;
    cells: Iterable<CellView>;
    infected: ReadonlySet<number>;
    /** Places where someone is breaking into a cell right now. */
    drills: readonly { x: number; z: number }[];
    feet: Iterable<{ x: number; y: number; z: number }>;
    t: number;
    tick: number;
    camX: number;
    camZ: number;
  }): void {
    for (const s of this.all) s.begin();
    const { t } = o;
    for (const l of o.loot) {
      const d = Math.hypot(l.x - o.camX, l.z - o.camZ);
      if (d > 85) continue;
      this.loot.get(l.kind)?.add((s) => {
        s.position.set(l.x, l.y + 0.85 + Math.sin(t * 2.2 + l.id) * 0.12, l.z);
        s.rotation.set(TIPPED.has(l.kind) ? 0.75 : 0, t * 1.3 + l.id, 0);
        s.scale.setScalar(LOOT_SIZE[l.kind] ?? 1);
      });
      if (d < 60) this.halo.add((s) => s.position.set(l.x, l.y + 0.12, l.z), this.kindTones.get(l.kind) ?? this.tones[l.tier]);
    }
    for (const p of o.shots) {
      this.shots.get(p.kind)?.add((s) => {
        s.position.set(p.x, p.y, p.z);
        spin(s, p, t);
      });
    }
    for (const e of o.spores) {
      this.spores.add((s) => {
        s.position.set(e.x, e.y, e.z);
        s.rotation.z = Math.sin(t * (4 + e.waking * 26)) * (0.03 + e.waking * 0.12);
        s.scale.setScalar(1 + e.waking * 0.15);
      });
    }
    this.arena.hostCells.forEach((c, i) => {
      if (Math.hypot(c.x - o.camX, c.z - o.camZ) > 150) return;
      const sick = o.infected.has(i);
      const drilled = !sick && o.drills.some((d) => Math.hypot(d.x - c.x, d.z - c.z) < 5);
      const breathe = drilled ? Math.sin(t * 34) * 0.07 : Math.sin(t * 1.6 + i) * 0.018;
      (sick ? this.husks : this.healthy).add((s) => {
        s.position.set(c.x, c.y, c.z);
        s.rotation.y = i * 2.4;
        s.scale.set(c.scale * (1 + breathe), c.scale * (1 - breathe) * (sick ? 0.8 : 1), c.scale * (1 + breathe));
      });
    });
    for (const c of o.cells) this.addCell(c, t);
    for (const f of o.feet) this.addShadow(f.x, f.y, f.z, 0.95);
    for (const s of this.all) s.end();
    this.updatePill(o.tick, t);
  }

  private addCell(c: CellView, t: number): void {
    // Amoeboid crawling: the body stretches forward, then catches up.
    const pace = c.kind === "bcell" ? 1.4 : c.hunting ? 9 : 4;
    const k = Math.sin(t * pace + c.id * 1.7);
    this.tone.setRGB(1, 1, 1);
    if (c.side === "mate") this.tone.setRGB(0.55, 0.85, 1.5);
    if (c.side === "enemy") this.tone.setRGB(1.5, 0.62, 0.5);
    this.tone.addScalar(c.flash * 2.5);
    this.cells.get(c.kind)?.add((s) => {
      s.position.set(c.x, c.y + (c.kind === "tcell" ? Math.abs(k) * 0.3 : 0), c.z);
      s.rotation.y = c.yaw;
      s.scale.set(1 - k * 0.05, 1 + k * 0.07, 1 + k * (c.hunting ? 0.09 : 0.04));
    }, this.tone);
    this.addShadow(c.x, c.y, c.z, c.kind === "macrophage" ? 2.5 : c.kind === "bcell" ? 1.9 : 1.15);
  }
  private addShadow(x: number, fy: number, z: number, r: number): void {
    const y = this.arena.floorAt(x, z, fy, 0.3);
    const high = clamp((fy - y) / 16, 0, 1);
    this.shadow.add((s) => {
      s.position.set(x, y + 0.08, z);
      s.scale.setScalar(r * (1 - high * 0.65));
    });
  }

  private updatePill(tick: number, t: number): void {
    if (!this.pill) return;
    const left = (this.pill.landTick - tick) / TICK_HZ;
    this.pillMesh.visible = left > -1.2;
    this.pillMesh.position.set(this.pill.x, this.pill.y + Math.max(0, left) * 14, this.pill.z);
    this.pillMesh.rotation.set(Math.max(0, left) * 1.3, t * 0.6, Math.max(0, left) * 0.7);
    this.pillMesh.scale.setScalar(clamp((1.2 + left) * 2, 0, 1.9));
    if (left < -1.2) this.pill = null;
  }
}

function spin(o: Object3D, p: ShotView, t: number): void {
  const heading = Math.atan2(-p.vx, -p.vz);
  if (p.kind === "phages") o.rotation.y = heading;
  else if (p.kind === "antibody") o.rotation.set(0, t * 24, 0.2);
  else if (p.kind === "platelets") o.rotation.set(0.2, t * 30, 0);
  else if (p.kind === "tag") o.rotation.set(0, heading, t * 5);
  else o.rotation.set(t * 9, heading, 0);
}
