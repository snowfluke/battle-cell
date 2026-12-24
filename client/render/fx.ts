import {
  BufferAttribute, BufferGeometry, CircleGeometry, Color, DynamicDrawUsage, Group, LineBasicMaterial, LineSegments, Mesh,
  MeshBasicMaterial, Points, ShaderMaterial, type Scene,
} from "three";
import type { Arena } from "../../shared/arena.ts";

const MAX = 900;
export interface Burst {
  x: number;
  y: number;
  z: number;
  count: number;
  colours: readonly string[];
  speed: number;
  up?: number;
  spread?: number;
  size?: number;
  life?: number;
  gravity?: number;
  /** Direction the burst leans toward. */
  dx?: number;
  dz?: number;
}

/** Droplets, crumbs, puddles and sparks. */
export class Fx {
  private readonly pos = new Float32Array(MAX * 3);
  private readonly col = new Float32Array(MAX * 3);
  private readonly size = new Float32Array(MAX);
  private readonly vel = new Float32Array(MAX * 3);
  private readonly life = new Float32Array(MAX);
  private readonly full = new Float32Array(MAX);
  private readonly grav = new Float32Array(MAX);
  private readonly big = new Float32Array(MAX);
  private next = 0;
  private readonly geometry = new BufferGeometry();
  private readonly points: Points;
  private readonly root = new Group();
  private readonly timed: { mesh: Mesh<BufferGeometry, MeshBasicMaterial> | LineSegments<BufferGeometry, LineBasicMaterial>; until: number; full: number; opacity: number; grow: number }[] = [];
  private clock = 0;
  private readonly tmp = new Color();
  private readonly disc = new CircleGeometry(1, 26).rotateX(-Math.PI / 2);

  constructor(
    private readonly scene: Scene,
    private arena: Arena,
  ) {
    for (const [name, arr, n] of [["position", this.pos, 3], ["color", this.col, 3], ["size", this.size, 1]] as const) {
      this.geometry.setAttribute(name, new BufferAttribute(arr, n).setUsage(DynamicDrawUsage));
    }
    const m = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 600 } },
      vertexShader: "attribute float size; attribute vec3 color; varying vec3 vC; uniform float uScale; void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = min(90.0, size * uScale / max(0.1, -mv.z)); gl_Position = projectionMatrix * mv; if (size <= 0.0) gl_Position = vec4(2.0,2.0,2.0,1.0); }",
      // Droplets are lit like the cells: bright middle, dark rim.
      fragmentShader: "varying vec3 vC; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard; vec3 c = mix(vC * 1.08, vC * vC * 0.4, smoothstep(0.55, 1.0, d)); gl_FragColor = vec4(c, 1.0 - smoothstep(0.86, 1.0, d));\n#include <colorspace_fragment>\n}",
    });
    this.points = new Points(this.geometry, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    this.root.add(this.points);
    scene.add(this.root);
  }

  setArena(arena: Arena): void {
    this.arena = arena;
  }
  setScale(pixelHeight: number, fov: number): void {
    (this.points.material as ShaderMaterial).uniforms.uScale.value = pixelHeight / (2 * Math.tan((fov * Math.PI) / 360));
  }
  dispose(): void {
    this.scene.remove(this.root);
    this.geometry.dispose();
    this.disc.dispose();
    (this.points.material as ShaderMaterial).dispose();
    for (const t of this.timed) t.mesh.material.dispose();
  }

  burst(b: Burst): void {
    for (let n = 0; n < b.count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % MAX;
      const a = Math.random() * Math.PI * 2;
      const s = b.speed * (0.35 + Math.random() * 0.8);
      const r = (b.spread ?? 0.2) * Math.random();
      this.pos.set([b.x + Math.cos(a) * r, b.y + Math.random() * 0.3, b.z + Math.sin(a) * r], i * 3);
      this.vel.set([Math.cos(a) * s + (b.dx ?? 0) * b.speed, (b.up ?? b.speed * 0.8) * (0.4 + Math.random()), Math.sin(a) * s + (b.dz ?? 0) * b.speed], i * 3);
      this.tmp.set(b.colours[Math.floor(Math.random() * b.colours.length)]);
      this.col.set([this.tmp.r, this.tmp.g, this.tmp.b], i * 3);
      this.big[i] = (b.size ?? 0.16) * (0.5 + Math.random());
      this.full[i] = this.life[i] = (b.life ?? 0.7) * (0.6 + Math.random() * 0.7);
      this.grav[i] = b.gravity ?? 18;
    }
    this.geometry.attributes.color.needsUpdate = true;
  }

  /** A stain that lies on the ground and fades. */
  puddle(x: number, z: number, y: number, r: number, colour: string, seconds: number, opacity = 0.75): void {
    const m = new Mesh<BufferGeometry, MeshBasicMaterial>(this.disc.clone(), new MeshBasicMaterial({ color: colour, transparent: true, opacity, depthWrite: false }));
    // Drape the disc over the bumps so it never sinks into them.
    const p = m.geometry.attributes.position as BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const wob = 0.86 + 0.24 * Math.sin(i * 2.7) * Math.cos(i * 1.3);
      const px = x + p.getX(i) * r * wob;
      const pz = z + p.getZ(i) * r * wob;
      p.setXYZ(i, px, Math.max(this.arena.floorAt(px, pz, y + 1, 0), this.arena.groundAt(px, pz)) + 0.09, pz);
    }
    m.geometry.computeBoundingSphere();
    m.renderOrder = 1;
    this.root.add(m);
    this.timed.push({ mesh: m, until: this.clock + seconds, full: seconds, opacity, grow: 0 });
  }

  /** A thin shell that expands from a point. */
  ring(x: number, y: number, z: number, r: number, colour: string, seconds = 0.35): void {
    const m = new Mesh<BufferGeometry, MeshBasicMaterial>(this.disc, new MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.5, depthWrite: false }));
    m.position.set(x, y + 0.2, z);
    m.scale.setScalar(0.1);
    this.root.add(m);
    this.timed.push({ mesh: m, until: this.clock + seconds, full: seconds, opacity: 0.5, grow: r });
  }

  zap(pts: number[]): void {
    const v: number[] = [];
    for (let i = 0; i + 5 < pts.length; i += 3) {
      const from = i === 0 ? 0 : 3;
      const a = [pts[from], pts[from + 1], pts[from + 2]];
      const b = [pts[i + 3], pts[i + 4], pts[i + 5]];
      for (let strand = 0; strand < 3; strand++) {
        let last = a;
        for (let s = 1; s <= 7; s++) {
          const j = s === 7 ? 0 : 0.7;
          const p = a.map((n, k) => n + ((b[k] - n) * s) / 7 + (Math.random() - 0.5) * j);
          v.push(...last, ...p);
          last = p;
        }
      }
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(v), 3));
    const l = new LineSegments(g, new LineBasicMaterial({ color: "#ffd21f", transparent: true, depthWrite: false }));
    l.frustumCulled = false;
    this.root.add(l);
    this.timed.push({ mesh: l, until: this.clock + 0.28, full: 0.28, opacity: 1, grow: 0 });
  }

  update(dt: number): void {
    this.clock += dt;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      this.vel[k + 1] -= this.grav[i] * dt;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      const floor = this.arena.groundAt(this.pos[k], this.pos[k + 2]) + 0.06;
      if (this.pos[k + 1] < floor && this.grav[i] > 0) {
        this.pos[k + 1] = floor;
        this.vel.fill(0, k, k + 3);
      }
      this.size[i] = this.life[i] <= 0 ? 0 : this.big[i] * Math.min(1, (this.life[i] / this.full[i]) * 2.5);
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.size.needsUpdate = true;
    for (let i = this.timed.length - 1; i >= 0; i--) {
      const t = this.timed[i];
      const left = (t.until - this.clock) / t.full;
      if (left <= 0) {
        this.root.remove(t.mesh);
        t.mesh.material.dispose();
        if (t.mesh.geometry !== this.disc) t.mesh.geometry.dispose();
        this.timed.splice(i, 1);
        continue;
      }
      t.mesh.material.opacity = t.opacity * Math.min(1, left * (t.grow > 0 ? 1 : 3));
      if (t.grow > 0) t.mesh.scale.setScalar(0.1 + (1 - left ** 2) * t.grow);
    }
  }
}
