import { Mesh, SkinnedMesh, type BufferGeometry, type Object3D } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Germ } from "../../shared/rules.ts";

export interface Models {
  /** Static models by name: scenery, items and the giant things. */
  geometry(name: string): BufferGeometry;
  /** The rig that holds a germ's skinned mesh. Clone it before use. */
  germ(germ: Germ): Object3D;
}

export async function loadModels(onProgress: (done: number, total: number) => void): Promise<Models> {
  const loader = new GLTFLoader();
  const files = ["props", "items", "host", "germs", "cells"];
  let done = 0;
  const loaded = await Promise.all(
    files.map(async (f) => {
      const gltf = await loader.loadAsync(`models/${f}.glb`);
      onProgress(++done, files.length);
      return gltf.scene;
    }),
  );
  const geometries = new Map<string, BufferGeometry>();
  const rigs = new Map<string, Object3D>();
  for (const scene of loaded) {
    scene.updateMatrixWorld(true);
    scene.traverse((o) => {
      if (o instanceof SkinnedMesh) {
        if (!o.parent) throw new Error(`Germ ${o.name} has no rig`);
        rigs.set(o.name, o.parent);
      } else if (o instanceof Mesh) geometries.set(o.name, o.geometry as BufferGeometry);
    });
  }
  return {
    geometry(name) {
      const g = geometries.get(name);
      if (!g) throw new Error(`No model called ${name}`);
      return g;
    },
    germ(germ) {
      const r = rigs.get(germ);
      if (!r) throw new Error(`No germ called ${germ}`);
      return r;
    },
  };
}
