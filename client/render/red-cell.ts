import * as THREE from "three";
/** Half of a red cell's outline: thick at the rim, thin in the middle. */
export function redCell(around: number, across: number): THREE.LatheGeometry {
  const top: THREE.Vector2[] = [];
  for (let i = 0; i <= across; i++) {
    const x = Math.sin((i / across) * (Math.PI / 2));
    top.push(new THREE.Vector2(x, 0.5 * Math.sqrt(Math.max(0, 1 - x * x)) * (0.21 + 2 * x * x - 1.12 * x ** 4)));
  }
  const outline = [...top.map((p) => new THREE.Vector2(p.x, -p.y)), ...top.slice(0, -1).reverse()];
  return new THREE.LatheGeometry(outline, around);
}
