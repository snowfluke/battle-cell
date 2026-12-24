import * as THREE from "three";

interface MeshHead {
  name: string;
  verts: number;
  count: number;
  lo: [number, number, number];
  step: number;
  pos: number;
  extra: number;
  idx: number;
  parts: [from: number, count: number, x: number, y: number, z: number, r: number][];
}

export interface MeshPart {
  geometry: THREE.BufferGeometry;
  centre: THREE.Vector3;
  radius: number;
}

/** Runs `each` for 0 to n, and lets a frame through every few milliseconds. An organ at once would freeze a phone for a third of a second. */
async function inSlices(n: number, each: (i: number) => void): Promise<void> {
  let start = performance.now();
  for (let i = 0; i < n; i++) {
    each(i);
    if ((i & 1023) !== 1023 || performance.now() - start < 4) continue;
    await new Promise((resolve) => setTimeout(resolve));
    start = performance.now();
  }
}

/** Undoes `squeeze` in assets-src/world/mesher.ts and hands out the numbers one by one. */
async function unsqueeze(bytes: Uint8Array, at: number, n: number, stride: number, take: (i: number, v: number) => void): Promise<void> {
  const row = n / stride;
  for (let k = 0; k < stride; k++) {
    let v = 0;
    await inSlices(row, (i) => {
      const z = bytes[at + k * row + i] | (bytes[at + n + k * row + i] << 8);
      v = (v + (z & 1 ? -((z + 1) >> 1) : z >> 1)) & 0xffff;
      take(i * stride + k, v);
    });
  }
}

/** Reads a file written by assets-src/world/mesher.ts: named meshes, each in parts that can be skipped when out of view. */
export async function readMeshFile(buffer: ArrayBuffer): Promise<Map<string, MeshPart[]>> {
  const headLength = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headLength))) as { meshes: MeshHead[] };
  const bytes = new Uint8Array(buffer, 4 + headLength);
  const out = new Map<string, MeshPart[]>();
  for (const m of head.meshes) {
    const position = new Float32Array(m.verts * 3);
    await unsqueeze(bytes, m.pos, m.verts * 3, 3, (i, v) => (position[i] = m.lo[i % 3] + v * m.step));
    const extra = new Uint8Array(m.verts);
    await unsqueeze(bytes, m.extra, m.verts, 1, (i, v) => (extra[i] = v));
    const index = new Uint32Array(m.count);
    let newest = 0;
    await inSlices(m.count, (i) => {
      const back = bytes[m.idx + i] | (bytes[m.idx + m.count + i] << 8) | (bytes[m.idx + m.count * 2 + i] << 16);
      index[i] = back === 0 ? newest++ : newest - back;
    });

    // Each triangle adds its own direction to its three corners, larger ones more.
    const normal = new Float32Array(m.verts * 3);
    await inSlices(m.count / 3, (t) => {
      const [a, b, c] = [index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3];
      const ux = position[c] - position[b], uy = position[c + 1] - position[b + 1], uz = position[c + 2] - position[b + 2];
      const vx = position[a] - position[b], vy = position[a + 1] - position[b + 1], vz = position[a + 2] - position[b + 2];
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (const k of [a, b, c]) {
        normal[k] += x;
        normal[k + 1] += y;
        normal[k + 2] += z;
      }
    });
    await inSlices(m.verts, (i) => {
      const k = i * 3;
      const l = Math.sqrt(normal[k] * normal[k] + normal[k + 1] * normal[k + 1] + normal[k + 2] * normal[k + 2]) || 1;
      normal[k] /= l;
      normal[k + 1] /= l;
      normal[k + 2] /= l;
    });

    const shared: [string, THREE.BufferAttribute][] = [["position", new THREE.BufferAttribute(position, 3)], ["normal", new THREE.BufferAttribute(normal, 3)], ["extra", new THREE.BufferAttribute(extra, 1, true)]];
    const corners = new THREE.BufferAttribute(index, 1);
    out.set(m.name, m.parts.map(([from, count, x, y, z, r]) => {
      const geometry = new THREE.BufferGeometry();
      for (const [name, attribute] of shared) geometry.setAttribute(name, attribute);
      geometry.setIndex(corners);
      geometry.setDrawRange(from, count);
      const centre = new THREE.Vector3(x, y, z);
      geometry.boundingSphere = new THREE.Sphere(centre, r);
      return { geometry, centre, radius: r };
    }));
  }
  return out;
}
