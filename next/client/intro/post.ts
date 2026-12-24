import * as THREE from "three";

/**
 * The lens: depth of field, the game's tone curve, a little vignette and grain, and at the very end the haze of the
 * skin's tissue, so the game can take over behind it.
 */
const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uColour; uniform sampler2D uDepth; uniform vec2 uPixel; uniform float uNear; uniform float uFar; uniform float uFocus;
uniform float uLens; uniform float uMaxBlur; uniform float uHaze; uniform vec3 uFogA; uniform vec3 uFogB; uniform mat3 uView; uniform vec2 uHalf; uniform float uTime;
in vec2 vUv; out vec4 frag;
float away(vec2 uv) { float z = texture(uDepth, uv).r * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
float blurAt(float d) { return min(uMaxBlur, uLens * abs(d - uFocus) / max(d, 1e-6)); }
vec3 tone(vec3 c) { c = max(c, 0.0); c = c * (1.0 + c * 0.18) / (1.0 + c * 0.55) * 1.28; return pow(c, vec3(1.0 / 2.2)); }
void main() {
  float here = away(vUv);
  float own = blurAt(here);
  vec3 sum = textureLod(uColour, vUv, 0.0).rgb;
  float total = 1.0;
  float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  for (int i = 0; i < TAPS; i++) {
    float r = sqrt((float(i) + 0.5) / float(TAPS)) * uMaxBlur;
    float a = float(i) * 2.39996323 + turn;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * uPixel * r;
    float d = away(uv);
    float size = blurAt(d);
    // Something behind must not bleed over something sharp in front of it.
    if (d > here) size = min(size, own * 2.0);
    float m = smoothstep(r - 1.0, r + 1.0, size);
    vec3 s = textureLod(uColour, uv, clamp(log2(max(size, 1.0) * 2.6 / sqrt(float(TAPS))), 0.0, 4.0)).rgb;
    sum += mix(sum / total, s, m);
    total += 1.0;
  }
  vec3 c = sum / total;
  if (uHaze > 0.0) {
    vec3 dir = normalize(uView * vec3((vUv * 2.0 - 1.0) * uHalf, -1.0));
    c = mix(c, mix(uFogB, uFogA, clamp(0.5 + 0.5 * dir.y, 0.0, 1.0)), uHaze);
  }
  vec2 q = vUv - 0.5;
  c *= 1.0 - 0.34 * smoothstep(0.18, 0.75, dot(q, q) * 1.6) * (1.0 - uHaze);
  c = tone(c);
  float grain = fract(sin(dot(gl_FragCoord.xy + fract(uTime * 7.0) * 100.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  frag = vec4(c + grain * (0.018 * (1.0 - uHaze) + 0.004), 1.0);
}`;

export class Lens {
  readonly target: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: THREE.ShaderMaterial;

  constructor(private readonly low: boolean, fogA: THREE.Color, fogB: THREE.Color) {
    this.target = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      samples: low ? 2 : 4,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      depthTexture: new THREE.DepthTexture(4, 4, THREE.FloatType),
    });
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      defines: { TAPS: low ? 16 : 28 },
      depthTest: false,
      depthWrite: false,
      vertexShader: "out vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: FRAG,
      uniforms: {
        uColour: { value: this.target.texture }, uDepth: { value: this.target.depthTexture }, uPixel: { value: new THREE.Vector2() },
        uNear: { value: 1 }, uFar: { value: 100 }, uFocus: { value: 10 }, uLens: { value: 0 }, uMaxBlur: { value: 0 }, uHaze: { value: 0 },
        uFogA: { value: fogA }, uFogB: { value: fogB }, uView: { value: new THREE.Matrix3() }, uHalf: { value: new THREE.Vector2() }, uTime: { value: 0 },
      },
    });
    const triangle = new THREE.BufferGeometry();
    triangle.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const mesh = new THREE.Mesh(triangle, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  setSize(w: number, h: number): void {
    if (this.target.width === w && this.target.height === h) return;
    // Past about 1440p, four samples a pixel cost more memory than they show.
    this.target.samples = this.low || w * h > 2_600_000 ? 2 : 4;
    this.target.setSize(w, h);
    this.material.uniforms.uPixel.value.set(1 / w, 1 / h);
  }

  /** `blur` is the softness of things far behind the focus, as a share of the picture's height. */
  draw(renderer: THREE.WebGLRenderer, to: THREE.WebGLRenderTarget | null, camera: THREE.PerspectiveCamera, focus: number, blur: number, haze: number, t: number): void {
    const u = this.material.uniforms;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    u.uFocus.value = focus;
    u.uLens.value = blur * this.target.height;
    u.uMaxBlur.value = blur * this.target.height * 1.5;
    u.uHaze.value = haze;
    u.uTime.value = t;
    (u.uView.value as THREE.Matrix3).setFromMatrix4(camera.matrixWorld);
    const half = Math.tan((camera.fov * Math.PI) / 360);
    u.uHalf.value.set(half * camera.aspect, half);
    renderer.setRenderTarget(to);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.material.dispose();
    (this.scene.children[0] as THREE.Mesh).geometry.dispose();
  }
}
