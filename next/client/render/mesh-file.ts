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

/** Undoes `squeeze` in assets-src/world/mesher.ts. */
function unsqueeze(bytes: Uint8Array, at: number, n: number, stride: number): Uint16Array {
  const out = new Uint16Array(n);
  const row = n / stride;
  for (let k = 0; k < stride; k++) {
    let v = 0;
    for (let i = 0; i < row; i++) {
      const z = bytes[at + k * row + i] | (bytes[at + n + k * row + i] << 8);
      v += z & 1 ? -((z + 1) >> 1) : z >> 1;
      out[i * stride + k] = v;
    }
  }
  return out;
}

/** Reads a file written by assets-src/world/mesher.ts: named meshes, each in parts that can be skipped when out of view. */
export function readMeshFile(buffer: ArrayBuffer): Map<string, MeshPart[]> {
  const headLength = new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headLength))) as { meshes: MeshHead[] };
  const bytes = new Uint8Array(buffer, 4 + headLength);
  const out = new Map<string, MeshPart[]>();
  for (const m of head.meshes) {
    const steps = unsqueeze(bytes, m.pos, m.verts * 3, 3);
    const position = new Float32Array(m.verts * 3);
    for (let i = 0; i < position.length; i++) position[i] = m.lo[i % 3] + steps[i] * m.step;
    const extra = Uint8Array.from(unsqueeze(bytes, m.extra, m.verts, 1));
    const index = new Uint32Array(m.count);
    let newest = 0;
    for (let i = 0; i < m.count; i++) {
      const back = bytes[m.idx + i] | (bytes[m.idx + m.count + i] << 8) | (bytes[m.idx + m.count * 2 + i] << 16);
      index[i] = back === 0 ? newest++ : newest - back;
    }
    const whole = new THREE.BufferGeometry();
    whole.setAttribute("position", new THREE.BufferAttribute(position, 3));
    whole.setAttribute("extra", new THREE.BufferAttribute(extra, 1, true));
    whole.setIndex(new THREE.BufferAttribute(index, 1));
    whole.computeVertexNormals();
    out.set(m.name, m.parts.map(([from, count, x, y, z, r]) => {
      const geometry = new THREE.BufferGeometry();
      for (const name of ["position", "normal", "extra"]) geometry.setAttribute(name, whole.getAttribute(name));
      geometry.setIndex(whole.index);
      geometry.setDrawRange(from, count);
      const centre = new THREE.Vector3(x, y, z);
      geometry.boundingSphere = new THREE.Sphere(centre, r);
      return { geometry, centre, radius: r };
    }));
  }
  return out;
}
