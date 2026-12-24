import {
  BackSide, BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DirectionalLight, DoubleSide, Fog, Group, HemisphereLight,
  InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Quaternion, ShaderMaterial, SphereGeometry, Vector3, type Material, type Scene,
} from "three";
import { CELL, HALF, type Arena, type Prop } from "../../shared/arena.ts";
import { ORGANS, regionAt, skin, vesselAt, vesselDistance, VESSELS, type Region } from "../../shared/human.ts";
import { clamp, dsin, fbm, hypot, makeRng, smoothstep, TAU } from "../../shared/math.ts";
import { HEAT_MAX } from "../../shared/rules.ts";
import { groundMaterial, LOOK, propMaterial, shared, type GroundUniforms } from "./materials.ts";
import type { Models } from "./models.ts";
import { Swarm } from "./swarm.ts";

const CHUNKS = 6;
/** Each organ in the colours of the stain a lab uses on it: [flesh, shadow, highlight]. */
export const STAIN: Record<Region, readonly [string, string, string]> = {
  tissue: ["#f7b3cb", "#ea86ad", "#fde3ec"],
  brain: ["#f0bb4e", "#dd9430", "#ffe29a"],
  lung: ["#f6dde9", "#eaa8c4", "#ffffff"],
  heart: ["#f0525c", "#c9283f", "#ff9a92"],
  liver: ["#d9668f", "#b83f6e", "#f3a2b6"],
  stomach: ["#f5a884", "#e2745c", "#ffd9b0"],
  gut: ["#f9a5c6", "#e8719f", "#a8e4ea"],
  marrow: ["#b9cdf2", "#8a9fe0", "#efe6ff"],
  muscle: ["#f58a8c", "#de5c66", "#ffc0b4"],
  lymph: ["#b79be8", "#8f6fd4", "#dccbfa"],
  wound: ["#f5b48f", "#dd7f62", "#ffe3c4"],
};

/** The patient as drawn: tissue, organs, blood, the light behind it all, and the fever closing in. */
export class BodyView {
  readonly root = new Group();
  readonly ground: GroundUniforms;
  private readonly wall: Mesh<CylinderGeometry, ShaderMaterial>;
  private readonly owned: { dispose(): void }[] = [];
  private readonly discs: Swarm;
  private readonly riders: { vessel: number; at: number; side: number; spin: number; size: number }[] = [];
  private readonly lengths: number[];
  private readonly artery = new Color("#ffffff");
  private readonly vein = new Color("#8a78c8");

  constructor(
    private readonly scene: Scene,
    readonly arena: Arena,
    private readonly models: Models,
    detail: "low" | "high",
  ) {
    scene.background = new Color(LOOK.fog);
    scene.fog = new Fog(LOOK.fog, LOOK.fogNear, LOOK.fogFar);
    const sun = new DirectionalLight(LOOK.light, 1.75);
    sun.position.set(0.55, 1, 0.35);
    this.root.add(new HemisphereLight(LOOK.light, LOOK.shade, 1.75), sun);

    const { material, uniforms } = groundMaterial();
    this.ground = uniforms;
    this.owned.push(material, uniforms.uHeat.value, uniforms.uTissue.value);
    this.addGround(material);
    this.addProps();
    this.addBlood();
    this.addLightTable();
    this.wall = this.addWall();

    const cells = propMaterial();
    this.owned.push(cells);
    this.lengths = VESSELS.map((v) => v.pts.reduce((s, p, i) => (i === 0 ? 0 : s + hypot(p[0] - v.pts[i - 1][0], p[1] - v.pts[i - 1][1])), 0));
    const rng = makeRng(31);
    const total = this.lengths.reduce((s, l) => s + l, 0);
    const count = detail === "low" ? 130 : 260;
    this.discs = new Swarm(models.geometry("rbc"), cells, count);
    for (let i = 0; i < count; i++) {
      let at = rng() * total;
      let vessel = 0;
      while (at > this.lengths[vessel]) at -= this.lengths[vessel++];
      this.riders.push({ vessel, at, side: (rng() * 2 - 1) * 2.5, spin: rng() * TAU, size: 0.75 + rng() * 0.45 });
    }
    this.root.add(this.discs.mesh);
    scene.add(this.root);
  }

  dispose(): void {
    this.scene.remove(this.root);
    for (const o of this.owned) o.dispose();
    this.root.traverse((o) => {
      if (o instanceof InstancedMesh) o.dispose();
    });
  }

  // ---------- Tissue ----------

  private addGround(material: Material): void {
    const { arena } = this;
    const n = arena.n;
    const h = (i: number, j: number) => arena.heights[clamp(j, 0, n - 1) * n + clamp(i, 0, n - 1)];
    const cols = new Float32Array(n * n * 3);
    const c = new Color();
    const paint = painter();
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const y = h(i, j);
        paint(i * CELL - HALF, j * CELL - HALF, y, c);
        // Hollows are dark: a cheap stand-in for shadow, from how far a point sits below its surroundings.
        const around = (h(i + 2, j) + h(i - 2, j) + h(i, j + 2) + h(i, j - 2)) / 4;
        c.multiplyScalar(clamp(1 - (around - y) * 0.13, 0.55, 1.08));
        cols.set([c.r, c.g, c.b], (j * n + i) * 3);
      }
    }
    const step = (n - 1) / CHUNKS;
    const w = step + 1;
    for (let cj = 0; cj < CHUNKS; cj++) {
      for (let ci = 0; ci < CHUNKS; ci++) {
        const pos = new Float32Array(w * w * 3);
        const nor = new Float32Array(w * w * 3);
        const col = new Float32Array(w * w * 3);
        const index: number[] = [];
        for (let b = 0; b < w; b++) {
          for (let a = 0; a < w; a++) {
            const i = ci * step + a;
            const j = cj * step + b;
            const k = (b * w + a) * 3;
            const x = i * CELL - HALF;
            const z = j * CELL - HALF;
            pos.set([x, h(i, j), z], k);
            const dx = (h(i + 1, j) - h(i - 1, j)) / (2 * CELL);
            const dz = (h(i, j + 1) - h(i, j - 1)) / (2 * CELL);
            const l = Math.sqrt(dx * dx + dz * dz + 1);
            nor.set([-dx / l, 1 / l, -dz / l], k);
            const g = (j * n + i) * 3;
            col.set(cols.subarray(g, g + 3), k);
            // Nothing beyond the skin is part of the patient.
            if (a === step || b === step || skin(x + CELL / 2, z + CELL / 2) > 6) continue;
            const q = b * w + a;
            index.push(q, q + w, q + 1, q + 1, q + w, q + w + 1);
          }
        }
        if (index.length === 0) continue;
        const g = new BufferGeometry();
        g.setAttribute("position", new BufferAttribute(pos, 3));
        g.setAttribute("normal", new BufferAttribute(nor, 3));
        g.setAttribute("color", new BufferAttribute(col, 3));
        g.setIndex(index);
        this.owned.push(g);
        this.root.add(new Mesh(g, material));
      }
    }
  }

  private addProps(): void {
    const byModel = new Map<string, Prop[]>();
    for (const p of this.arena.props) byModel.set(p.model, [...(byModel.get(p.model) ?? []), p]);
    const plain = propMaterial({ fade: true });
    const thin = propMaterial({ fade: true, side: DoubleSide });
    this.owned.push(plain, thin);
    for (const [model, list] of byModel) {
      for (const group of split(list, list.length > 30 ? 3 : 2)) this.root.add(instances(this.models.geometry(model), model === "keratin" ? thin : plain, group));
    }
  }

  // ---------- Blood ----------

  /** One sheet of fluid wherever the ground dips under it. Each corner knows its colour and which way it runs. */
  private addBlood(): void {
    const { arena } = this;
    const { fluidY } = arena.spec;
    const n = arena.n;
    const red = new Color("#d4112c");
    const blue = new Color("#5d58c4");
    const acid = new Color("#b4e018");
    const mixed = new Color();
    const pos: number[] = [];
    const col: number[] = [];
    const flow: number[] = [];
    const corner = (i: number, j: number) => {
      const x = i * CELL - HALF;
      const z = j * CELL - HALF;
      // Where an artery and a vein cross, their colours mingle.
      const c = arena.spec.isAcid(x, z) ? acid : mixed.copy(red).lerp(blue, smoothstep(-3, 3, vesselDistance(x, z, true) - vesselDistance(x, z, false)));
      const f = arena.flowAt(x, z);
      pos.push(x, fluidY, z);
      col.push(c.r, c.g, c.b);
      flow.push(f.x, f.z);
    };
    for (let j = 0; j + 1 < n; j++) {
      for (let i = 0; i + 1 < n; i++) {
        const low = Math.min(arena.heights[j * n + i], arena.heights[j * n + i + 1], arena.heights[(j + 1) * n + i], arena.heights[(j + 1) * n + i + 1]);
        if (low > fluidY) continue;
        for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]]) corner(i + a, j + b);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute("tone", new BufferAttribute(new Float32Array(col), 3));
    g.setAttribute("flow", new BufferAttribute(new Float32Array(flow), 2));
    const m = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { ...shared, uFog: { value: new Color(LOOK.fog) }, uFar: { value: LOOK.fogFar } },
      vertexShader: "attribute vec3 tone; attribute vec2 flow; varying vec3 vT; varying vec2 vF; varying vec2 vP; varying float vD; void main(){ vT = tone; vF = flow; vP = position.xz; vec4 mv = modelViewMatrix * vec4(position,1.0); vD = -mv.z; gl_Position = projectionMatrix * mv; }",
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform vec3 uFog; uniform float uFar; varying vec3 vT; varying vec2 vF; varying vec2 vP; varying float vD;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          // Two copies of the pattern slide downstream and take turns, so neither stretches out of shape.
          float t = uTime * 0.55;
          float a = fract(t), b = fract(t + 0.5);
          vec2 q = vP * 0.55;
          vec2 v = vF * 0.55 * 1.8;
          float n = mix(noise(q - v * a + 7.0), noise(q - v * b), abs(a * 2.0 - 1.0));
          float foam = smoothstep(0.62, 0.78, n);
          vec3 c = mix(vT * 0.8, vT * 1.15, n) + foam * 0.16;
          gl_FragColor = vec4(mix(c, uFog, clamp((vD - 40.0) / (uFar - 40.0), 0.0, 1.0)), 0.86);
          #include <colorspace_fragment>
        }`,
    });
    this.owned.push(g, m);
    const sheet = new Mesh(g, m);
    sheet.renderOrder = 1;
    this.root.add(sheet);
  }

  private drift(dt: number): void {
    this.discs.begin();
    for (const r of this.riders) {
      r.at += dt * 8.5;
      if (r.at > this.lengths[r.vessel]) r.at = 0;
      const v = VESSELS[r.vessel];
      let left = r.at;
      let i = 0;
      let l = hypot(v.pts[1][0] - v.pts[0][0], v.pts[1][1] - v.pts[0][1]);
      while (left > l && i + 2 < v.pts.length) {
        left -= l;
        i++;
        l = hypot(v.pts[i + 1][0] - v.pts[i][0], v.pts[i + 1][1] - v.pts[i][1]);
      }
      const [ax, az] = v.pts[i];
      const dx = (v.pts[i + 1][0] - ax) / l;
      const dz = (v.pts[i + 1][1] - az) / l;
      r.spin += dt * 1.4;
      this.discs.add((o) => {
        o.position.set(ax + dx * left - dz * r.side, this.arena.spec.fluidY + 0.1 + Math.sin(r.spin * 1.7) * 0.12, az + dz * left + dx * r.side);
        o.rotation.set(Math.sin(r.spin) * 0.5, r.spin * 0.4, Math.cos(r.spin * 0.8) * 0.5);
        o.scale.setScalar(r.size);
      }, v.artery ? this.artery : this.vein);
    }
    this.discs.end();
  }

  // ---------- Around the body ----------

  /** Behind the slide: the bright field, with cells far out of focus drifting in it. */
  private addLightTable(): void {
    const cv = document.createElement("canvas");
    cv.width = 1024;
    cv.height = 512;
    const g = cv.getContext("2d");
    if (!g) throw new Error("No 2D canvas");
    const sky = g.createLinearGradient(0, 0, 0, 512);
    sky.addColorStop(0, "#fffaf4");
    sky.addColorStop(0.38, "#fdeaf0");
    sky.addColorStop(0.56, LOOK.fog);
    g.fillStyle = sky;
    g.fillRect(0, 0, 1024, 512);
    const rng = makeRng(5);
    for (let i = 0; i < 40; i++) {
      const x = rng() * 1024;
      const y = 20 + rng() * 235;
      const r = 14 + rng() * 52;
      const tone = ["232,110,160", "150,110,220", "240,150,120", "110,190,220"][Math.floor(rng() * 4)];
      const strong = 0.05 + rng() * 0.09;
      for (const wrap of [-1024, 0, 1024]) {
        // Defocused cells: a pale disc, a darker rim, a smudge of nucleus.
        g.fillStyle = `rgba(${tone},${strong})`;
        g.strokeStyle = `rgba(${tone},${strong * 2.2})`;
        g.lineWidth = r * 0.14;
        g.beginPath();
        g.ellipse(x + wrap, y, r, r * 0.9, 0.4, 0, TAU);
        g.fill();
        g.stroke();
        g.fillStyle = `rgba(90,50,150,${strong * 1.6})`;
        g.beginPath();
        g.ellipse(x + wrap + r * 0.2, y - r * 0.1, r * 0.32, r * 0.26, 0, 0, TAU);
        g.fill();
      }
    }
    const t = new CanvasTexture(cv);
    t.colorSpace = "srgb";
    const m = new MeshBasicMaterial({ map: t, side: BackSide, fog: false, depthWrite: false });
    const s = new SphereGeometry(480, 32, 16);
    this.owned.push(t, m, s);
    const dome = new Mesh(s, m);
    dome.renderOrder = -1;
    this.root.add(dome);
  }

  private addWall(): Mesh<CylinderGeometry, ShaderMaterial> {
    const g = new CylinderGeometry(1, 1, 1, 128, 1, true).translate(0, 0.5, 0);
    const m = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { ...shared, uColor: { value: new Color(LOOK.fever) }, uRadius: { value: 100 }, uShow: { value: 1 } },
      vertexShader: "varying vec2 vUv2; varying vec3 vW; void main(){ vUv2 = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform vec3 uColor; uniform float uRadius; uniform float uShow; varying vec2 vUv2; varying vec3 vW;
        void main() {
          // Heat haze: tongues that rise and waver.
          float arc = vUv2.x * 6.2831 * max(uRadius, 4.0);
          float wave = sin(arc * 0.35 + sin(vW.y * 0.3 - uTime * 2.4) * 1.6) + sin(arc * 0.8 - uTime * 1.1 + sin(vW.y * 0.5 - uTime * 3.4) * 1.2) * 0.6;
          float tongue = smoothstep(0.1, 1.1, wave);
          float top = 1.0 - smoothstep(0.15 + 0.35 * tongue, 0.55 + 0.45 * tongue, vUv2.y);
          vec3 c = mix(uColor, vec3(1.0, 0.82, 0.25), tongue * 0.6);
          gl_FragColor = vec4(c, (0.3 + 0.42 * tongue) * top * uShow);
          #include <colorspace_fragment>
        }`,
    });
    this.owned.push(g, m);
    const wall = new Mesh(g, m);
    wall.renderOrder = 3;
    wall.frustumCulled = false;
    this.root.add(wall);
    return wall;
  }

  setHeat(cells: number[]): void {
    const t = this.ground.uHeat.value;
    const data = t.image.data as Uint8Array;
    cells.forEach((v, i) => {
      data[i * 4] = clamp(v / HEAT_MAX, 0, 1) * 255;
    });
    t.needsUpdate = true;
  }

  update(dt: number, fever: { x: number; z: number; r: number }, next: { x: number; z: number; r: number }): void {
    this.drift(dt);
    this.ground.uFever.value.set(fever.x, fever.z, fever.r);
    this.ground.uNext.value.set(next.x, next.z, next.r < fever.r - 0.5 ? next.r : 9999);
    this.wall.position.set(fever.x, -6, fever.z);
    this.wall.scale.set(Math.max(0.01, fever.r), 48, Math.max(0.01, fever.r));
    this.wall.material.uniforms.uRadius.value = fever.r;
    // Before the first closing the circle is wider than the body. Drawing it then would only hide the view.
    const shown = clamp((205 - fever.r) / 20, 0, 1);
    this.wall.material.uniforms.uShow.value = shown;
    this.wall.visible = shown > 0;
  }
}

function painter(): (x: number, z: number, y: number, out: Color) => void {
  const tones = Object.fromEntries(Object.entries(STAIN).map(([k, v]) => [k, v.map((c) => new Color(c))])) as Record<Region, [Color, Color, Color]>;
  const hide = new Color("#8a4a9a");
  const horn = new Color("#ffd9bd");
  const bed = new Color("#a8364a");
  const veinBed = new Color("#6a5aa8");
  const fissure = new Color("#a8661a");
  const collagen = new Color("#4f8fd8");
  const mix = new Color();
  return (x, z, y, out) => {
    // Regions blend over a few units, because real organs have connective tissue between them.
    out.setRGB(0, 0, 0);
    const spots = [[0, 0], [2.4, 0], [-2.4, 0], [0, 2.4], [0, -2.4]] as const;
    const region = regionAt(x, z);
    for (const [a, b] of spots) {
      const [base, deep, high] = tones[regionAt(x + a, z + b)];
      const m = clamp(0.5 + fbm(x / 21, z / 21, 60) * 0.9, 0, 1);
      mix.copy(base).lerp(deep, m * 0.55).lerp(high, clamp(fbm(x / 8, z / 8, 61) * 0.8, 0, 0.6));
      out.r += mix.r / spots.length;
      out.g += mix.g / spots.length;
      out.b += mix.b / spots.length;
    }
    if (region === "brain") out.lerp(fissure, 0.7 * smoothstep(0.2, 0.0, Math.abs(fbm(x / 12, z / 12, 40))));
    if (region === "muscle" || region === "heart") out.lerp(tones.muscle[1], 0.4 * clamp(dsin((x * 0.8 + z * 0.25) * 1.1), 0, 1));
    if (region === "heart") out.lerp(collagen, 0.6 * smoothstep(0.9, 1.05, hypot((x - ORGANS.heart.x) / ORGANS.heart.rx, (z - ORGANS.heart.z) / ORGANS.heart.rz)));
    const v = vesselAt(x, z);
    if (v.d < 5.6) out.lerp(mix.copy(bed).lerp(veinBed, smoothstep(-3, 3, vesselDistance(x, z, true) - vesselDistance(x, z, false))), smoothstep(5.6, 3.4, v.d) * 0.85);
    // The skin, from the inside: a dark living layer, then pale dead horn.
    const s = skin(x, z);
    out.lerp(hide, 0.75 * smoothstep(-5, -1.5, s));
    out.lerp(horn, smoothstep(-0.5, 3, s));
    if (y < -0.4) out.multiplyScalar(0.9);
  };
}

function split(list: Prop[], grid: number): Prop[][] {
  const size = (HALF * 2) / grid;
  const cells = new Map<number, Prop[]>();
  for (const p of list) {
    const k = clamp(Math.floor((p.z + HALF) / size), 0, grid - 1) * grid + clamp(Math.floor((p.x + HALF) / size), 0, grid - 1);
    cells.set(k, [...(cells.get(k) ?? []), p]);
  }
  return [...cells.values()];
}

const UP = new Vector3(0, 1, 0);
function instances(g: BufferGeometry, m: Material, list: Prop[]): InstancedMesh {
  const mesh = new InstancedMesh(g, m, list.length);
  const mat = new Matrix4();
  const q = new Quaternion();
  list.forEach((p, i) => {
    q.setFromAxisAngle(UP, p.yaw);
    mesh.setMatrixAt(i, mat.compose(new Vector3(p.x, p.y, p.z), q, new Vector3(p.scale, p.scaleY, p.scale)));
  });
  mesh.computeBoundingSphere();
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  return mesh;
}
