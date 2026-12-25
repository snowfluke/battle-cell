import { NO_MARK } from "../../shared/aim.ts";
import * as THREE from "three";
import { BTN, newBody, stepBody, type Input } from "../../shared/body.ts";
import { makeRng } from "../../shared/math.ts";
import { DT } from "../../shared/rules.ts";
import { ORGANS, Space, TISSUE, TUBE, World, type OrganId } from "../../shared/world.ts";
import { ChaseCamera } from "../camera.ts";
import { BODY_VERT, GERM_FRAG, env, lin, shader } from "../render/shaders.ts";
import { QUALITY, WorldView } from "../render/world-view.ts";

/**
 * A swimmer without a server, for building organs.
 *   ?organ=skin&in=tissue|tube|cell|trunk&seed=1&yaw=&pitch=&go=seconds   (go: swim ahead for that long, then hold still)
 *   &at=x,y,z starts near that spot, relative to the organ's centre; &kind=vein picks the vessel, &type=skincell the cell
 * Click to look around. WASD, Space, C, Shift.
 */
const q = new URLSearchParams(location.search);
const world = new World(await (await fetch("/world/world.json")).json());
const space = new Space(world);
const canvas = document.querySelector("canvas") as HTMLCanvasElement;
const low = q.has("low");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !low, powerPreference: "high-performance" });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
const scene = new THREE.Scene();
const view = new WorldView(space, QUALITY[low ? "low" : "high"]);
scene.add(view.scene);
const chase = new ChaseCamera();

const organ = (q.get("organ") ?? "skin") as OrganId;
const o = world.data.organs[ORGANS.indexOf(organ)];
const rng = makeRng(Number(q.get("seed") ?? 1) * 977);
const start = () => {
  const place = q.get("in") ?? "tissue";
  if (place === "trunk") return newBody(...o.mouth, TUBE);
  if (place === "tube" && !q.has("at")) {
    const own = world.data.tubes.filter((t) => t.organ === ORGANS.indexOf(organ) && t.kind === (q.get("kind") ?? "capillary"));
    const t = own[Math.floor(rng() * own.length)];
    const i = Math.floor(t.pts.length / 8) * 4;
    return newBody(t.pts[i], t.pts[i + 1], t.pts[i + 2], TUBE);
  }
  if (place === "cell") {
    const ids = world.data.cells.flatMap((c, i) => (c.organ === ORGANS.indexOf(organ) && c.enter && (!q.has("type") || c.type === q.get("type")) ? [i] : []));
    const id = ids[Math.floor(rng() * ids.length)];
    const c = world.data.cells[id];
    const b = newBody(c.p[0] + c.r[0] * 0.55, c.p[1] + c.r[1] * 0.3, c.p[2] + c.r[2] * 0.4, id);
    space.settle(id, b, 1);
    return b;
  }
  if (q.has("at")) {
    const [x, y, z] = (q.get("at") as string).split(",").map(Number);
    const b = newBody(o.c[0] + x, o.c[1] + y, o.c[2] + z, place === "tube" ? TUBE : TISSUE);
    if (!space.settle(b.where, b, 1, 40)) console.warn(`No room at ${q.get("at")}`);
    return b;
  }
  for (;;) {
    const p = { x: o.c[0] + (rng() * 2 - 1) * o.r * 0.6, y: o.c[1] + (rng() * 2 - 1) * o.r * 0.6, z: o.c[2] + (rng() * 2 - 1) * o.r * 0.6 };
    if (space.clearance(TISSUE, p.x, p.y, p.z) > 3) return newBody(p.x, p.y, p.z, TISSUE);
  }
};
const body = start();
let yaw = Number(q.get("yaw") ?? rng() * 6);
let pitch = Number(q.get("pitch") ?? 0);
if (body.where === TUBE && !q.has("yaw")) {
  const f = world.flow(body.x, body.y, body.z, { x: 0, y: 0, z: 0 });
  yaw = Math.atan2(-f.x, -f.z);
  pitch = Math.atan2(f.y, Math.hypot(f.x, f.z));
}

const me = new THREE.Mesh(new THREE.CapsuleGeometry(0.6, 1.3, 8, 18).rotateX(Math.PI / 2), shader(BODY_VERT, GERM_FRAG, { uBase: { value: lin("#8dff3a") }, uLine: { value: lin("#eaffc8") } }));
scene.add(me);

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
  renderer.setPixelRatio(Math.min(devicePixelRatio, low ? 1.25 : 2));
  renderer.setSize(innerWidth, innerHeight, false);
  chase.resize(innerWidth, innerHeight);
};
window.addEventListener("resize", size);
size();

const label = document.querySelector("p") as HTMLParagraphElement;
const status = window as unknown as { ready?: boolean; report?: string };
await Promise.all([view.load("trunk"), view.load(organ)]);
let last = performance.now();
let due = 0;
let clock = 0;
let travel = 0;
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
    travel += DT * 150;
    const down = (k: string) => (keys.has(k) ? 1 : 0);
    const input: Input = {
      seq: 0, mx: down("KeyD") - down("KeyA"), mz: clock < go ? 1 : down("KeyW") - down("KeyS"), yaw, pitch, seenTick: 0, target: NO_MARK,
      buttons: (down("Space") && BTN.up) | (down("KeyC") && BTN.down) | (down("ShiftLeft") && BTN.dash),
    };
    // A still picture should stay still.
    const hold = q.has("shot") && clock >= go;
    stepBody(body, input, space, { speed: 1, rooted: hold });
  }
  at.lerp(new THREE.Vector3(body.x, body.y, body.z), 1 - Math.exp(-dt * 30));
  chase.update(at, body.where, yaw, pitch, space, dt, now);
  env.uTime.value = now / 1000;
  env.uMe.value.copy(at);
  me.position.copy(at);
  me.rotation.set(0, 0, 0);
  me.lookAt(at.x - Math.sin(yaw) * Math.cos(pitch), at.y + Math.sin(pitch), at.z - Math.cos(yaw) * Math.cos(pitch));
  view.update(chase.camera, body.where, travel, () => 0, dt);
  renderer.render(scene, chase.camera);
  frames++;
  if (frames % 20 === 0) label.textContent = `${body.where === TUBE ? "blood" : body.where === TISSUE ? "tissue" : `cell ${body.where} (${world.data.cells[body.where].type})`}  ${Math.round(body.x - o.c[0])}, ${Math.round(body.y - o.c[1])}, ${Math.round(body.z - o.c[2])}`;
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
