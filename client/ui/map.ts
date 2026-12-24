import { CELL, HALF, type Arena } from "../../shared/arena.ts";
import { clamp, forwardX, forwardZ, hypot } from "../../shared/math.ts";
import { regionAt, skin, vesselAt } from "../../shared/human.ts";
import { HEAT_N } from "../../shared/rules.ts";
import { STAIN } from "../render/body-view.ts";
import { LOOK } from "../render/materials.ts";

export interface MapState {
  x: number;
  z: number;
  yaw: number;
  mates: { x: number; z: number; spore: boolean }[];
  fever: { x: number; z: number; r: number };
  next: { x: number; z: number; r: number };
  heat: readonly number[];
  needle: { x: number; z: number; r: number } | null;
  pings: { x: number; z: number }[];
  pills: { x: number; z: number }[];
}
const BASE = 312;

/** The map. Small in the corner, or large with place names. */
export class MiniMap {
  private readonly base = document.createElement("canvas");

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly arena: Arena,
  ) {
    this.paintBase();
  }

  private paintBase(): void {
    const { arena } = this;
    this.base.width = this.base.height = BASE;
    const g = this.base.getContext("2d");
    if (!g) throw new Error("No 2D canvas");
    const img = g.createImageData(BASE, BASE);
    const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    const flesh = Object.fromEntries(Object.entries(STAIN).map(([k, v]) => [k, rgb(v[0])]));
    const outline = rgb("#5a1f6a");
    for (let j = 0; j < BASE; j++) {
      for (let i = 0; i < BASE; i++) {
        const x = (i / BASE) * HALF * 2 - HALF;
        const z = (j / BASE) * HALF * 2 - HALF;
        const s = skin(x, z);
        if (s > 0.6) continue;
        const v = vesselAt(x, z);
        const slope = (arena.groundAt(x + CELL, z + CELL) - arena.groundAt(x - CELL, z - CELL)) / CELL;
        const c = s > -2.6 ? outline : arena.spec.isAcid(x, z) ? [180, 224, 24] : v.d < 2.9 ? (v.artery ? [214, 20, 46] : [84, 80, 196]) : flesh[regionAt(x, z)];
        const lit = s > -2.6 ? 1 : clamp(0.96 + slope * 0.1, 0.7, 1.1);
        img.data.set([c[0] * lit, c[1] * lit, c[2] * lit, 255], (j * BASE + i) * 4);
      }
    }
    g.putImageData(img, 0, 0);
    const s = BASE / (HALF * 2);
    g.fillStyle = "rgba(74,31,140,0.38)";
    for (const c of arena.colliders) {
      g.beginPath();
      g.arc((c.x + HALF) * s, (c.z + HALF) * s, Math.max(0.8, (c.kind === "cyl" ? c.r : c.hz) * s), 0, 7);
      g.fill();
    }
  }

  /** World position under a tap on the large map. */
  locate(clientX: number, clientY: number): { x: number; z: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * HALF * 2 - HALF, z: ((clientY - r.top) / r.height) * HALF * 2 - HALF };
  }

  draw(m: MapState, large: boolean): void {
    const css = this.canvas.clientWidth;
    if (css === 0) return;
    const px = Math.round(css * Math.min(2, devicePixelRatio));
    if (this.canvas.width !== px) this.canvas.width = this.canvas.height = px;
    const g = this.canvas.getContext("2d");
    if (!g) return;
    // The small map follows the player at twice the zoom.
    const span = large ? HALF * 2 : HALF * 0.86;
    const x0 = large ? -HALF : m.x - span / 2;
    const z0 = large ? -HALF : m.z - span / 2;
    const s = px / span;
    const u = px / css;
    const at = (x: number, z: number): [number, number] => [(x - x0) * s, (z - z0) * s];
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#fbeaf1";
    g.fillRect(0, 0, px, px);
    g.drawImage(this.base, (-HALF - x0) * s, (-HALF - z0) * s, HALF * 2 * s, HALF * 2 * s);

    const cell = (HALF * 2) / HEAT_N;
    m.heat.forEach((v, i) => {
      if (v < 25) return;
      const [cx, cy] = at(((i % HEAT_N) + 0.5) * cell - HALF, (Math.floor(i / HEAT_N) + 0.5) * cell - HALF);
      const glow = g.createRadialGradient(cx, cy, 0, cx, cy, cell * s * 0.8);
      glow.addColorStop(0, `rgba(255,40,10,${clamp(v / 110, 0, 0.85)})`);
      glow.addColorStop(1, "rgba(255,40,10,0)");
      g.fillStyle = glow;
      g.fillRect(cx - cell * s, cy - cell * s, cell * s * 2, cell * s * 2);
    });

    const zoneColour = LOOK.fever;
    const [zx, zy] = at(m.fever.x, m.fever.z);
    g.beginPath();
    g.rect(0, 0, px, px);
    g.moveTo(zx + m.fever.r * s, zy);
    g.arc(zx, zy, m.fever.r * s, 0, Math.PI * 2);
    g.fillStyle = zoneColour;
    g.globalAlpha = 0.5;
    g.fill("evenodd");
    g.globalAlpha = 1;
    if (m.next.r < m.fever.r - 0.5) {
      g.strokeStyle = "#1c0b26";
      g.lineWidth = 1.8 * u;
      g.setLineDash([5 * u, 4 * u]);
      g.beginPath();
      g.arc(...at(m.next.x, m.next.z), Math.max(2 * u, m.next.r * s), 0, 7);
      g.stroke();
      g.setLineDash([]);
    }
    if (m.needle) {
      g.beginPath();
      g.arc(...at(m.needle.x, m.needle.z), m.needle.r * s, 0, 7);
      g.fillStyle = "rgba(200,0,36,0.55)";
      g.fill();
    }
    const dot = (x: number, z: number, r: number, fill: string) => {
      let [dx, dy] = at(x, z);
      if (!large) {
        dx = clamp(dx, r * u, px - r * u);
        dy = clamp(dy, r * u, px - r * u);
      }
      g.beginPath();
      g.arc(dx, dy, r * u, 0, 7);
      g.fillStyle = fill;
      g.fill();
      g.lineWidth = 1.5 * u;
      g.strokeStyle = "#1c0b26";
      g.stroke();
    };
    for (const c of m.pills) dot(c.x, c.z, 5, "#ffffff");
    for (const p of m.pings) dot(p.x, p.z, 5, "#ffd23f");
    for (const f of m.mates) dot(f.x, f.z, 4.5, f.spore ? "#c4e04a" : "#3f8cff");

    const [px0, py0] = at(m.x, m.z);
    g.save();
    g.translate(px0, py0);
    g.rotate(Math.atan2(forwardX(m.yaw), -forwardZ(m.yaw)));
    g.beginPath();
    g.moveTo(0, -8 * u);
    g.lineTo(6 * u, 6 * u);
    g.lineTo(0, 3 * u);
    g.lineTo(-6 * u, 6 * u);
    g.closePath();
    g.fillStyle = "#ffffff";
    g.strokeStyle = "#1c0b26";
    g.lineWidth = 2 * u;
    g.stroke();
    g.fill();
    g.restore();
    if (!large) return;
    g.font = `600 ${13 * u}px Rubik, sans-serif`;
    g.textAlign = "center";
    g.lineWidth = 4 * u;
    g.strokeStyle = "rgba(28,11,38,0.9)";
    g.fillStyle = "#ffffff";
    for (const p of this.arena.spec.pois) {
      const [tx, ty] = at(p.x, p.z);
      if (hypot(p.x - m.x, p.z - m.z) < 8) continue;
      g.strokeText(p.name, tx, ty);
      g.fillText(p.name, tx, ty);
    }
  }
}
