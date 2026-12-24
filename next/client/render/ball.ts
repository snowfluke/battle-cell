import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const made = new Map<number, THREE.BufferGeometry>();

/**
 * A ball of radius 1 with only positions. three.js gives every triangle its own three corners; joined, the vertex shader runs a sixth as
 * often. The shape is shared, so what differs per instance can go on the geometry that comes back.
 */
export function ball(detail: number): THREE.BufferGeometry {
  let shape = made.get(detail);
  if (!shape) {
    const loose = new THREE.IcosahedronGeometry(1, detail);
    loose.deleteAttribute("normal");
    loose.deleteAttribute("uv");
    shape = mergeVertices(loose, 1e-4);
    made.set(detail, shape);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", shape.getAttribute("position"));
  g.setIndex(shape.getIndex());
  return g;
}
