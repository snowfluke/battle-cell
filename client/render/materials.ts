import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, MeshLambertMaterial, RepeatWrapping, RGBAFormat, Vector3, Vector4, type Side, type Texture } from "three";
import { HALF } from "../../shared/arena.ts";
import { HEAT_N } from "../../shared/rules.ts";

/**
 * The look: stained tissue under a light microscope. The light comes through from below, so the world is
 * bright, and a cell is darkest at its edge, where you look through the most membrane. That edge is one
 * dot product, which makes it an outline a phone can afford.
 */
export const shared = {
  uTime: { value: 0 },
  uGrain: { value: 0.028 },
  /** The germ the camera follows, in view space. Scenery in front of it dissolves. */
  uSubject: { value: new Vector3(0, 0, -6) },
};
export const LOOK = {
  fog: "#f3d3e0", fogNear: 48, fogFar: 205, light: "#fff8f2", shade: "#b48ad8", fever: "#ff5a1f", nucleus: "#4a1f8c",
} as const;

const HEAD = /* glsl */ `
uniform vec3 uSubject; uniform float uTime; uniform float uGrain;
float cellGrain(vec2 p) { return fract(sin(dot(p + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5; }
`;
const FACING = /* glsl */ `float cellEdge = 1.0 - abs(dot(normalize(normal), normalize(vViewPosition)));`;
const TAIL = /* glsl */ `
outgoingLight *= 1.0 + cellGrain(gl_FragCoord.xy) * uGrain * 4.0;
#include <opaque_fragment>`;
/** Anything between the camera and the player dissolves instead of blocking the view. */
const NEAR_FADE = /* glsl */ `
float semNear = smoothstep(0.8, 2.6, vViewPosition.z);
vec3 semAt = -vViewPosition;
float semAlong = dot(semAt, uSubject) / max(0.01, dot(uSubject, uSubject));
float semOff = length(semAt - uSubject * semAlong);
semNear = min(semNear, max(smoothstep(0.82, 0.97, semAlong), smoothstep(0.55, 1.5, semOff / max(0.35, semAlong))));
if (semNear < 1.0 && fract(dot(floor(gl_FragCoord.xy), vec2(0.5, 0.25)) + 0.125) > semNear) discard;`;

/** Scenery, items and the body's own cells: vertex colours with a dark, saturated edge. */
export function propMaterial(o: { fade?: boolean; side?: Side; glow?: number } = {}): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ vertexColors: true });
  if (o.side) m.side = o.side;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared);
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\n${HEAD}`)
      .replace("#include <map_fragment>", o.fade ? NEAR_FADE : "")
      .replace(
        "#include <opaque_fragment>",
        `${FACING}
        outgoingLight += diffuseColor.rgb * ${(o.glow ?? 0).toFixed(2)};
        outgoingLight = mix(outgoingLight * 1.05, diffuseColor.rgb * diffuseColor.rgb * 0.42, smoothstep(0.48, 0.96, cellEdge) * 0.82);
        ${TAIL}`,
      );
  };
  m.customProgramCacheKey = () => `prop${o.fade ? 1 : 0}${o.glow ?? 0}`;
  return m;
}

export interface GermUniforms {
  uTint: { value: Color };
  /** Outline colour: who this germ is to the player. */
  uLine: { value: Color };
  uHealth: { value: number };
  uMembrane: { value: number };
  uFlash: { value: number };
  uCharge: { value: number };
  /** 1 is solid, 0 is a parasite in its new coat. */
  uSolid: { value: number };
  /** Marked by antibodies. */
  uTagged: { value: number };
}
/** A germ: its grey shell takes the tint, and the window in its body fills up to show health. */
export function germMaterial(): { material: MeshLambertMaterial; uniforms: GermUniforms } {
  const uniforms: GermUniforms = {
    uTint: { value: new Color("#ffffff") }, uLine: { value: new Color("#ffffff") }, uHealth: { value: 1 }, uMembrane: { value: 0 },
    uFlash: { value: 0 }, uCharge: { value: 0 }, uSolid: { value: 1 }, uTagged: { value: 0 },
  };
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, uniforms);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBind;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBind = position;");
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\n${HEAD}\nvarying vec3 vBind; uniform vec3 uTint; uniform vec3 uLine; uniform float uHealth; uniform float uMembrane;
        uniform float uFlash; uniform float uCharge; uniform float uSolid; uniform float uTagged;`,
      )
      .replace("#include <map_fragment>", "if (uSolid < 1.0 && fract(dot(floor(gl_FragCoord.xy), vec2(0.5, 0.25)) + 0.125) > uSolid) discard;")
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        float semKey = min(vColor.r, vColor.b) - vColor.g;
        float semGrey = 1.0 - smoothstep(0.004, 0.03, max(abs(vColor.r - vColor.g), abs(vColor.g - vColor.b)));
        vec3 semCol = mix(vColor.rgb, vColor.rgb * uTint, semGrey);
        float semLevel = mix(0.44, 1.36, uHealth) + 0.02 * sin(vBind.x * 14.0 + uTime * 4.0);
        float semFull = 1.0 - smoothstep(semLevel - 0.02, semLevel + 0.02, vBind.y);
        vec3 semJuice = mix(vec3(0.05, 0.02, 0.08), vec3(0.62, 1.0, 0.03), semFull);
        float semWindow = step(0.62, semKey);
        semCol = mix(semCol, vec3(0.06, 0.02, 0.09), smoothstep(0.06, 0.16, semKey));
        semCol = mix(semCol, semJuice, semWindow);
        diffuseColor.rgb *= semCol;`,
      )
      .replace(
        "#include <opaque_fragment>",
        /* glsl */ `${FACING}
        outgoingLight = outgoingLight * 1.08 + semJuice * semWindow * 0.45;
        outgoingLight = mix(outgoingLight, uLine, smoothstep(0.62, 0.8, cellEdge));
        float beads = smoothstep(0.15, 0.6, sin(vBind.y * 46.0) * sin(atan(vBind.x, vBind.z) * 22.0));
        outgoingLight = mix(outgoingLight, mix(vec3(0.1, 0.5, 0.85), vec3(0.6, 0.93, 1.0), beads), uMembrane * smoothstep(0.25, 0.6, cellEdge) * 0.8);
        outgoingLight = mix(outgoingLight, vec3(1.0, 0.1, 0.45), uTagged * 0.55 * step(0.5, fract(uTime * 2.6)));
        float arc = abs(sin(vBind.y * 9.0 + sin(vBind.x * 11.0 + uTime * 13.0) * 1.6 + sin(vBind.z * 8.0 - uTime * 9.0) * 1.4));
        outgoingLight += uCharge * vec3(1.0, 0.85, 0.2) * smoothstep(0.12, 0.0, arc) * step(0.35, fract(uTime * 7.0)) * 1.8;
        outgoingLight = mix(outgoingLight, vec3(1.0), uFlash);
        ${TAIL}`,
      );
  };
  material.customProgramCacheKey = () => "germ";
  return { material, uniforms };
}

/** A tile of tissue: soft cells packed edge to edge. RG is the surface tilt, B the membranes, A the nuclei. */
function tissueTexture(): Texture {
  const cells = 10;
  const round = 0.75;
  const size = 256;
  const pts: [number, number, number][] = [];
  let seed = cells * 977 + 13;
  const rnd = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) pts.push([(i + 0.15 + rnd() * 0.7) / cells, (j + 0.15 + rnd() * 0.7) / cells, rnd()]);
  const height = new Float32Array(size * size);
  const crack = new Float32Array(size * size);
  const nucleus = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const ci = Math.floor(u * cells);
      const cj = Math.floor(v * cells);
      let d1 = 9;
      let d2 = 9;
      let id = 0;
      for (let b = -1; b <= 1; b++) {
        for (let a = -1; a <= 1; a++) {
          const p = pts[((cj + b + cells) % cells) * cells + ((ci + a + cells) % cells)];
          const px = p[0] + Math.floor((ci + a) / cells);
          const py = p[1] + Math.floor((cj + b) / cells);
          const d = Math.hypot(px - u, py - v) * cells;
          if (d < d1) {
            d2 = d1;
            d1 = d;
            id = p[2];
          } else if (d < d2) d2 = d;
        }
      }
      const k = y * size + x;
      const edge = Math.min(1, (d2 - d1) * 3.2);
      crack[k] = edge;
      const big = 0.2 + id * 0.12;
      nucleus[k] = Math.max(0, Math.min(1, (big + 0.05 - d1) / 0.07));
      height[k] = round * (1 - d1 * d1) + (1 - round) * (edge * 0.6 + id * 0.5 + Math.max(0, 0.35 - Math.abs(edge - 0.45)) * 0.8);
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const k = y * size + x;
      const dx = height[y * size + ((x + 1) % size)] - height[y * size + ((x + size - 1) % size)];
      const dy = height[((y + 1) % size) * size + x] - height[((y + size - 1) % size) * size + x];
      data[k * 4] = Math.max(0, Math.min(255, 128 + dx * 420));
      data[k * 4 + 1] = Math.max(0, Math.min(255, 128 + dy * 420));
      data[k * 4 + 2] = crack[k] * 255;
      data[k * 4 + 3] = nucleus[k] * 255;
    }
  }
  const t = new DataTexture(data, size, size, RGBAFormat);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
export interface GroundUniforms {
  uHeat: { value: DataTexture };
  /** Needle x, z, radius and how close it is: 0..1 while it falls, 2 once the medicine is out. */
  uNeedle: { value: Vector4 };
  uFever: { value: Vector3 };
  uFeverColor: { value: Color };
  uNext: { value: Vector3 };
  uTissue: { value: Texture };
}
export function groundMaterial(): { material: MeshLambertMaterial; uniforms: GroundUniforms } {
  const heat = new DataTexture(new Uint8Array(HEAT_N * HEAT_N * 4), HEAT_N, HEAT_N, RGBAFormat);
  heat.magFilter = heat.minFilter = LinearFilter;
  heat.needsUpdate = true;
  const uniforms: GroundUniforms = {
    uHeat: { value: heat }, uNeedle: { value: new Vector4(0, 0, 0, 0) }, uFever: { value: new Vector3(0, 0, 999) }, uFeverColor: { value: new Color(LOOK.fever) },
    uNext: { value: new Vector3(0, 0, 999) }, uTissue: { value: tissueTexture() },
  };
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, uniforms);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGround;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGround = position;");
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\n${HEAD}
        varying vec3 vGround; uniform sampler2D uHeat; uniform sampler2D uTissue; uniform vec4 uNeedle; uniform vec3 uFever; uniform vec3 uFeverColor; uniform vec3 uNext;`,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
        vec4 tisA = texture2D(uTissue, vGround.xz / 19.0);
        vec4 tisB = texture2D(uTissue, vGround.zx / 71.0 + 0.37);
        vec3 stain = diffuseColor.rgb;
        diffuseColor.rgb *= 0.9 + 0.16 * tisB.b;
        diffuseColor.rgb = mix(stain * stain * 0.5, diffuseColor.rgb, smoothstep(0.0, 0.55, tisA.b));
        diffuseColor.rgb = mix(diffuseColor.rgb, stain * stain * vec3(0.3, 0.16, 0.62), tisA.a * 0.72);
        float heat = texture2D(uHeat, vGround.xz / ${(HALF * 2).toFixed(1)} + 0.5).r;
        float beat = 0.82 + 0.18 * sin(uTime * 7.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.06, 0.02) * (0.65 + 0.5 * tisA.b), clamp(heat * heat * 1.3 * beat, 0.0, 0.9));
        float nd = length(vGround.xz - uNeedle.xy);
        float warn = 0.0;
        if (uNeedle.w > 0.0 && uNeedle.w <= 1.0) {
          float inside = smoothstep(uNeedle.z, uNeedle.z - 1.0, nd);
          diffuseColor.rgb *= 1.0 - 0.55 * inside * uNeedle.w;
          warn = smoothstep(0.9, 0.0, abs(nd - uNeedle.z)) + inside * step(0.86, fract(nd * 0.22 + uTime * 1.5)) * 0.8 + smoothstep(0.5, 0.0, abs(nd - uNeedle.z * (1.0 - uNeedle.w)));
        } else if (uNeedle.w > 1.0) {
          float pool = smoothstep(uNeedle.z, uNeedle.z - 1.2, nd + sin(atan(vGround.z - uNeedle.y, vGround.x - uNeedle.x) * 9.0) * 0.5);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.86, 0.12) * (0.75 + 0.3 * sin(nd * 1.7 - uTime * 4.0)), pool * 0.8 * min(1.0, (uNeedle.w - 1.0) * 3.0));
        }
        float fd = length(vGround.xz - uFever.xy) - uFever.z;
        float ring = abs(length(vGround.xz - uNext.xy) - uNext.z);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `
        vec3 tilt = vec3((tisA.r - 0.5) * 1.1 + (tisB.r - 0.5) * 0.5, 0.0, (tisA.g - 0.5) * 1.1 + (tisB.g - 0.5) * 0.5);
        normal = normalize(normal - (viewMatrix * vec4(tilt, 0.0)).xyz);`,
      )
      .replace(
        "#include <opaque_fragment>",
        /* glsl */ `
        outgoingLight = mix(outgoingLight, vec3(0.86, 0.0, 0.12), clamp(warn, 0.0, 1.0));
        float hot = 0.75 + 0.25 * sin(vGround.x * 0.5 + uTime * 2.0 + sin(vGround.z * 0.4 - uTime * 1.3) * 2.0);
        outgoingLight = mix(outgoingLight, uFeverColor * (0.6 + 0.5 * tisA.b) * hot, smoothstep(-0.4, 1.6, fd) * 0.6);
        outgoingLight = mix(outgoingLight, vec3(0.16, 0.03, 0.2), smoothstep(0.55, 0.2, ring) * step(0.35, fract(atan(vGround.z - uNext.y, vGround.x - uNext.x) * 18.0)) * 0.85);
        ${TAIL}`,
      );
  };
  material.customProgramCacheKey = () => "ground";
  return { material, uniforms };
}
