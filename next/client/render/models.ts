import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

/** The germ and item meshes from assets-src/blender. */
export interface Models {
  /**
   * By the name it has in Blender. Germ meshes carry `paint` (lightness, accent, kind), `data` and `level`;
   * item meshes carry their colour in `paint`. Shared: do not change the attributes of what you get.
   */
  geometry(name: string): THREE.BufferGeometry;
}

const FILES = ["germs", "items"] as const;
/** glTF keeps custom attributes under their Blender names, which the loader lowers. */
const ATTRIBUTES = { _paint: "paint", _data: "data", _level: "level" } as const;

export async function loadModels(onProgress: (done: number, total: number) => void = () => {}): Promise<Models> {
  const loader = new GLTFLoader();
  let done = 0;
  const loaded = await Promise.all(
    FILES.map(async (file) => {
      const gltf = await loader.loadAsync(`/models/${file}.glb`);
      onProgress(++done, FILES.length);
      return gltf.scene;
    }),
  );
  const geometries = new Map<string, THREE.BufferGeometry>();
  for (const scene of loaded) {
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = object.geometry as THREE.BufferGeometry;
      for (const [from, to] of Object.entries(ATTRIBUTES)) {
        const attribute = geometry.getAttribute(from);
        if (!attribute) throw new Error(`Model ${object.name} has no ${from}`);
        geometry.setAttribute(to, attribute);
        geometry.deleteAttribute(from);
      }
      geometry.computeVertexNormals();
      geometries.set(object.name, geometry);
    });
  }
  return {
    geometry(name) {
      const geometry = geometries.get(name);
      if (!geometry) throw new Error(`No model called ${name}`);
      return geometry;
    },
  };
}
