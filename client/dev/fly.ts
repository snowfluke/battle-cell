import * as THREE from "three";
import { NO_MARK } from "../../shared/aim.ts";
import { BTN, newBody, stepBody, type Input } from "../../shared/body.ts";
import { Land, OPEN, Space } from "../../shared/land.ts";
import { DT } from "../../shared/rules.ts";
import { ChaseCamera } from "../camera.ts";
import { loadLand } from "../render/land/files.ts";
import { LandView, QUALITY } from "../render/land-view.ts";
import { BODY_VERT, GERM_FRAG, env, lin, shader } from "../render/shaders.ts";

/**
 * A germ on the land without a server, for whoever builds the land.
 *   ?at=x,z&yaw=&pitch=        stands there; &high=300 holds the lens that far over the ground instead, with nobody in sight
 *   &go=seconds                runs ahead for that long, then holds still
 *   &fever=x,z,r               the circle of the fever
 *   &cell=12                   in that cell
 * Click to look around. WASD, Space, Shift, F.
 */
const q = new URLSearchParams(location.search);
const low = q.has("low");
const quality = QUALITY[low ? "low" : "high"];
const files = await loadLand(quality.tile, () => {});
const land = new Land(files.data, files.grids);
const space = new Space(land);
const canvas = document.querySelector("canvas") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !low, powerPreference: "high-performance" });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
const scene = new THREE.Scene();
const view = new LandView(space, files, quality);
scene.add(view.scene);
const chase = new ChaseCamera();

const [x, z] = (q.get("at") ?? "0,-250").split(",").map(Number);
const cell = Number(q.get("cell") ?? -1);
const high = Number(q.get("high") ?? 0);
const body = newBody(x, land.floor(x, z) + 1, z, cell >= 0 ? cell : OPEN);
if (cell >= 0) {
  const [cx, , cz] = land.data.cells[cell].p;
  Object.assign(body, { x: cx + 2, z: cz + 2, y: land.floor(cx + 2, cz + 2) + 1 });
} else space.settle(OPEN, body, 1, 20);
let yaw = (Number(q.get("yaw") ?? 0) * Math.PI) / 180;
let pitch = (Number(q.get("pitch") ?? -8) * Math.PI) / 180;
const me = new THREE.Mesh(new THREE.CapsuleGeometry(0.6, 1.3, 8, 18).rotateX(Math.PI / 2), shader(BODY_VERT, GERM_FRAG, { uBase: { value: lin("#8dff3a") }, uLine: { value: lin("#eaffc8") } }));
me.visible = high === 0;
scene.add(me);
if (q.has("fever")) {
  const [fx, fz, r] = (q.get("fever") as string).split(",").map(Number);
  view.setFever({ x: fx, z: fz, r });
}

const keys = new Set<string>();
window.addEventListener("keydown", (e) => keys.add(e.code));
window.addEventListener("keyup", (e) => keys.delete(e.code));
canvas.addEventListener("click", () => void canvas.requestPointerLock());
window.addEventListener("mousemove", (e) => {
  if (document.pointerLockElement !== canvas) return;
  yaw -= e.movementX * 0.0024;
  pitch = Math.max(-1.4, Math.min(1.4, pitch - e.movementY * 0.0024));
});
const size = () => {
  renderer.setPixelRatio(Math.min(devicePixelRatio, low ? 1.5 : 2));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.getDrawingBufferSize(env.uScreen.value);
  chase.resize(innerWidth, innerHeight);
};
window.addEventListener("resize", size);
size();

const label = document.querySelector("p") as HTMLParagraphElement;
const status = window as unknown as { ready?: boolean; report?: string };
let last = performance.now();
let due = 0;
let clock = 0;
let frames = 0;
const go = Number(q.get("go") ?? 0);
const at = new THREE.Vector3(body.x, body.y, body.z);
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  due += dt;
  while (due >= DT) {
    due -= DT;
    clock += DT;
    const down = (k: string) => (keys.has(k) ? 1 : 0);
    const input: Input = {
      seq: 0, mx: down("KeyD") - down("KeyA"), mz: clock < go ? 1 : down("KeyW") - down("KeyS"), yaw, pitch, seenTick: 0, target: NO_MARK,
      buttons: (down("Space") && BTN.jump) | (down("ShiftLeft") && BTN.dash) | (down("KeyF") && BTN.act),
    };
    // A still picture should stay still.
    stepBody(body, input, space, { speed: 1, rooted: q.has("shot") && clock >= go });
  }
  at.lerp(new THREE.Vector3(body.x, body.y, body.z), 1 - Math.exp(-dt * 30));
  if (high > 0) {
    chase.camera.position.set(x, land.floor(x, z) + high, z);
    chase.camera.lookAt(x - Math.sin(yaw) * Math.cos(pitch), land.floor(x, z) + high + Math.sin(pitch), z - Math.cos(yaw) * Math.cos(pitch));
  } else chase.update(at, body.where, yaw, pitch, space, dt, now);
  env.uTime.value = now / 1000;
  env.uMe.value.copy(high > 0 ? new THREE.Vector3(1e4, 0, 0) : at);
  me.position.copy(at);
  me.rotation.set(0, yaw, 0);
  view.update(chase.camera, body.where, () => 0, dt);
  renderer.render(scene, chase.camera);
  frames++;
  if (frames % 20 === 0) label.textContent = q.has("shot") ? "" : `${land.kind(body.x, body.z)}  ${Math.round(body.x)}, ${Math.round(body.z)}  height ${Math.round(body.y)}  yaw ${Math.round((yaw * 180) / Math.PI)}`;
  if (!status.ready && clock > go + 1.2) {
    const gl = renderer.getContext();
    const px = new Uint8Array(4);
    const t = performance.now();
    for (let i = 0; i < 12; i++) {
      renderer.render(scene, chase.camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    }
    status.report = `${((performance.now() - t) / 12).toFixed(1)} ms, ${Math.round(renderer.info.render.triangles / 1000)}k triangles, ${renderer.info.render.calls} draws`;
    status.ready = true;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
