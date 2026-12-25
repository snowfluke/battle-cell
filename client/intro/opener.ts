import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { BITE } from "../../shared/rules.ts";
import { AIR } from "../render/land/air.ts";
import { makeGround, makeSky } from "./backdrop.ts";
import { biteFrame, inFrame, smooth, type BiteFrame } from "./frame.ts";
import { film } from "./light.ts";
import { Micro } from "./micro.ts";
import { CASTS, Mosquito } from "./mosquito.ts";
import { FOV, scaleBarFor, shotAt } from "./path.ts";
import { Lens } from "./post.ts";
import { cutPatch, dressMaterial, makeHairs, skinMaterial } from "./skin.ts";

/** Where the mosquito bites, and which way the skin faces there: metres on the person in public/models/human.glb. assets-src/blender/human/build.py works both out and prints them. */
const PUNCTURE = { at: [0.3214, 1.1606, 0.1955], normal: [0.2852, 0.9582, 0.0214] } as const;

export { OPENER_CUES } from "./cues.ts";

/** Everything that needs the downloaded models. */
interface Stage {
  frame: BiteFrame;
  scene: THREE.Scene;
  /** Middle of the person, film coordinates. */
  body: THREE.Vector3;
  person: THREE.Group;
  /** The bitten patch of skin, divided finely and not at all. */
  fine: THREE.Mesh;
  plain: THREE.Mesh;
  /** The person's own meshes: they throw the long shadows seen from afar. */
  whole: THREE.Mesh[];
  lawn: THREE.Mesh;
  grass: THREE.InstancedMesh;
  hairs: THREE.Mesh;
  mosquito: Mosquito;
  micro: Micro;
}

const pause = () => new Promise<void>((done) => setTimeout(done));

export class Opener {
  /** The length of the bar to draw and what it stands for, as of the last `render`. `share` is of the screen's width. */
  readonly scaleBar = { text: "1 m", share: 0.25 };
  private stage: Stage | null = null;
  private loading: Promise<void> | null = null;
  private readonly camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 1, 100000);
  private readonly lens: Lens;
  private readonly shadow: THREE.WebGLRenderTarget;
  private readonly shadowCamera = new THREE.OrthographicCamera();
  private readonly shadowMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  private aspect = 16 / 9;
  private disposed = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly quality: "high" | "low") {
    const low = quality === "low";
    this.lens = new Lens(low, new THREE.Color(AIR.open.a), new THREE.Color(AIR.open.b));
    const size = low ? 768 : 1536;
    this.shadow = new THREE.WebGLRenderTarget(size, size, { depthTexture: new THREE.DepthTexture(size, size, THREE.FloatType) });
    this.shadow.depthTexture!.minFilter = this.shadow.depthTexture!.magFilter = THREE.NearestFilter;
  }

  /** Fetches the models and builds the scenery, a piece at a time so the page keeps answering. Safe to call again. */
  load(): Promise<void> {
    this.loading ??= this.build().catch((error: unknown) => {
      // A failed download may be tried again.
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  private async build(): Promise<void> {
    const low = this.quality === "low";
    const loader = new GLTFLoader();
    const [human, insect] = await Promise.all([loader.loadAsync("/models/human.glb"), loader.loadAsync("/models/mosquito.glb")]);
    if (this.disposed) return;
    const part = (name: string): THREE.Mesh => {
      const mesh = human.scene.getObjectByName(name);
      if (!(mesh instanceof THREE.Mesh)) throw new Error(`human.glb has no part "${name}"`);
      return mesh;
    };
    const frame = biteFrame(new THREE.Vector3(...PUNCTURE.normal));
    const bitten = part("skin");
    const { patch, origin } = await cutPatch(bitten.geometry, new THREE.Vector3(...PUNCTURE.at), frame, low, pause);
    await pause();

    const scene = new THREE.Scene();
    const mm = (metres: THREE.Vector3, out = new THREE.Vector3()) => out.copy(metres).sub(origin).multiplyScalar(1000);

    // The person, moved from metres into the film's millimetres with the bite at the origin.
    const person = new THREE.Group();
    person.scale.setScalar(1000);
    person.position.copy(origin).multiplyScalar(-1000);
    const bare = skinMaterial(frame, low);
    const whole: THREE.Mesh[] = [];
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, into: THREE.Object3D) => {
      const mesh = new THREE.Mesh(geometry, material);
      into.add(mesh);
      return mesh;
    };
    whole.push(add(patch.rest, bare, person));
    for (const [name, kind] of [["shirt", 0], ["shorts", 0], ["hair", 1], ["eyes", 2]] as const) {
      const mesh = part(name);
      const geometry = mesh.geometry;
      geometry.setAttribute("tint", geometry.getAttribute("color"));
      // The whites of the eyes are toned down, or he stares.
      const colour = (mesh.material as THREE.MeshStandardMaterial).color.clone().multiplyScalar(kind === 2 ? 0.55 : 1);
      whole.push(add(geometry, dressMaterial(colour, kind), person));
    }
    scene.add(person);
    const fine = add(patch.geometry, bare, scene);
    const plain = add(patch.plain, bare, scene);
    fine.frustumCulled = false;
    whole.push(plain);
    await pause();

    // Where the soles are, for the shade under them.
    const soles = bitten.geometry.getAttribute("position");
    const sum = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < soles.count; i++) {
      if (soles.getY(i) > 0.02) continue;
      const side = soles.getX(i) > 0 ? 0 : 3;
      sum[side] += soles.getX(i);
      sum[side + 1] += soles.getZ(i);
      sum[side + 2]++;
    }
    const foot = (k: number) => mm(new THREE.Vector3(sum[k] / sum[k + 2], 0, sum[k + 1] / sum[k + 2]));
    const feet = new THREE.Vector4(foot(0).x, foot(0).z, foot(3).x, foot(3).z);
    const floor = -origin.y * 1000;
    const { lawn, grass } = makeGround(floor, feet, low ? 2400 : 6000);
    scene.add(lawn, grass, makeSky());
    await pause();

    const hairs = makeHairs(patch.coarse, frame, low);
    hairs.layers.enable(CASTS);
    scene.add(hairs);
    await pause();

    const mosquito = new Mosquito(insect.scene, frame, patch.heightAt);
    scene.add(mosquito.group);
    await pause();
    const micro = new Micro(frame, mosquito.needleUp, patch.colour, low);
    scene.add(micro.group);

    const body = mm(new THREE.Vector3(0.05, 0.93, 0.07));
    if (this.disposed) return;
    this.stage = { frame, scene, body, person, fine, plain, whole, lawn, grass, hairs, mosquito, micro };
    // Compile now, while nothing is waiting for a frame, and for the picture it will draw into.
    const target = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.lens.target);
    const compiled = this.renderer.compileAsync(scene, this.camera);
    this.renderer.setRenderTarget(target);
    await compiled;
  }

  /** Everything is here and the film can be shown. */
  get ready(): boolean {
    return this.stage !== null;
  }
  /** Gives back the memory of the film's pictures, about 30 MB on a phone, until it is shown again. */
  rest(): void {
    this.lens.target.depthTexture?.dispose();
    this.lens.target.dispose();
    this.shadow.depthTexture?.dispose();
    this.shadow.dispose();
  }

  resize(w: number, h: number): void {
    this.aspect = w / Math.max(1, h);
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Draws the film at `t` seconds. Any time may be asked for, in any order. Draws nothing before `load` has finished. */
  render(t: number): void {
    const stage = this.stage;
    if (!stage) return;
    const s = Math.min(BITE.intro, Math.max(0, t));
    const { renderer, camera } = this;
    const { frame, scene, micro } = stage;

    const view = shotAt(s, this.aspect, frame, stage.body, (at, out) => micro.tipAt(at, out));
    camera.position.copy(view.eye);
    camera.up.copy(view.up);
    camera.lookAt(view.target);
    // The lens opens nearer as it closes in: depth precision follows the zoom.
    camera.near = view.distance * 0.06;
    camera.far = Math.max(40000, view.distance * 30);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    Object.assign(this.scaleBar, scaleBarFor(view.distance, this.aspect));

    const span = view.span;
    stage.person.visible = span > 0.45;
    stage.lawn.visible = span > 0.45;
    stage.grass.visible = span > 40;
    // Detail only where it can be seen: a phone draws this too.
    const afar = span > 220;
    stage.plain.visible = afar;
    stage.fine.visible = !afar;
    stage.hairs.visible = span > 0.3 && !afar;
    stage.mosquito.update(s, span);
    if (span > 1500) stage.mosquito.group.visible = false;

    // The cut: everything nearer than a plane just behind the needle is taken away.
    const cutting = s > 11.95;
    const cut = cutting ? -0.4 + (0.4 + 0.021) * smooth(11.95, 12.75, s) : null;
    micro.update(s, span, cut);
    if (cut === null) film.uCut.value.set(0, 0, -1, 1e9);
    else {
      const z = frame.z;
      film.uCut.value.set(-z.x, -z.y, -z.z, -cut);
    }
    film.uTime.value = s;

    const target = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    const scissor = renderer.getScissorTest();
    renderer.autoClear = true;
    renderer.setScissorTest(false);

    this.drawShadow(stage, span);

    const buffer = target ? new THREE.Vector2(target.width, target.height) : renderer.getDrawingBufferSize(new THREE.Vector2());
    this.lens.setSize(Math.max(1, Math.floor(buffer.x)), Math.max(1, Math.floor(buffer.y)));
    renderer.setRenderTarget(this.lens.target);
    renderer.render(scene, camera);

    // A wide picture keeps most of the person sharp; up close the focus is as thin as a real macro lens's.
    const macro = smooth(Math.log(700), Math.log(12), Math.log(span));
    const blur = 0.0045 + 0.018 * macro - 0.008 * smooth(12.2, 13.2, s);
    // Inside the skin the focus is on the needle's mouth, a touch nearer than its middle.
    const focus = view.distance - 0.011 * smooth(12.6, 13.4, s);
    this.lens.draw(renderer, target, camera, focus, blur, smooth(14.3, 14.98, s), s);

    renderer.autoClear = autoClear;
    renderer.setScissorTest(scissor);
  }

  /** The evening sun's shadows: the whole person from afar, the mosquito and the hairs up close. */
  private drawShadow(stage: Stage, span: number): void {
    film.uShadowOn.value = 0;
    if (span < 0.45) return;
    const wide = span > 90;
    const close = this.shadowCamera;
    for (const mesh of stage.whole) {
      if (wide) mesh.layers.enable(CASTS);
      else mesh.layers.disable(CASTS);
    }
    const half = wide ? 1300 : 8;
    const centre = wide ? stage.body : inFrame(stage.frame, -0.8, 0, 0);
    const far = wide ? 9000 : 80;
    close.left = close.bottom = -half;
    close.right = close.top = half;
    close.near = 0;
    close.far = far;
    close.position.copy(centre).addScaledVector(film.uSun.value, far / 2);
    close.lookAt(centre);
    close.updateProjectionMatrix();
    close.updateMatrixWorld();
    close.layers.set(CASTS);
    const { renderer } = this;
    const { scene } = stage;
    scene.overrideMaterial = this.shadowMaterial;
    renderer.setRenderTarget(this.shadow);
    renderer.clear();
    renderer.render(scene, close);
    scene.overrideMaterial = null;
    film.uShadowMat.value.multiplyMatrices(close.projectionMatrix, close.matrixWorldInverse);
    film.uShadowMap.value = this.shadow.depthTexture;
    film.uShadowTexel.value = 1 / this.shadow.width;
    film.uShadowOn.value = 1;
  }

  dispose(): void {
    this.disposed = true;
    this.lens.dispose();
    this.shadow.depthTexture?.dispose();
    this.shadow.dispose();
    this.shadowMaterial.dispose();
    this.stage?.scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
    });
    this.stage = null;
    film.uShadowMap.value = null;
  }
}
