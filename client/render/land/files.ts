import * as THREE from "three";
import type { LandData } from "../../../shared/land.ts";
import { loadPropModels } from "./props.ts";

/** The tiles of assets-src/land/detail.ts, in the order they have in the file. */
export const TILES = ["tissue", "fat", "muscle", "bone", "marrow", "brain", "lung", "heart", "liver", "stomach", "gut", "kidney", "spleen", "skin", "smooth", "tongue"] as const;
export type Tile = (typeof TILES)[number];

export interface LandFiles {
  data: LandData;
  grids: ArrayBuffer;
  ground: THREE.Texture;
  light: THREE.Texture;
  kinds: THREE.Texture;
  tiles: THREE.DataArrayTexture;
  /** The land from above, for the maps. */
  map: ImageBitmap;
}

const get = async (name: string): Promise<Response> => {
  const r = await fetch(`/land/${name}`, { signal: AbortSignal.timeout(90_000) });
  if (!r.ok) throw new Error(`Could not load ${name}: ${r.status}`);
  return r;
};
/** Without this a browser may mix colours with what a colour profile says, and the numbers in these pictures are not colours. */
const RAW: ImageBitmapOptions = { colorSpaceConversion: "none", premultiplyAlpha: "none" };
const picture = async (name: string) => createImageBitmap(await (await get(name)).blob(), RAW);

/** Fetches the land. `size`: points along the side of a tile, 512 at most. */
export async function loadLand(size: number, step: () => void): Promise<LandFiles> {
  const counted = async <T>(p: Promise<T>): Promise<T> => {
    const v = await p;
    step();
    return v;
  };
  const [data, grids, ground, light, kinds, tiles, map] = await Promise.all([
    counted(get("land.json").then((r) => r.json() as Promise<LandData>)), counted(get("land.bin").then((r) => r.arrayBuffer())),
    counted(picture("ground.webp")), counted(picture("light.webp")), counted(picture("kinds.png")), counted(picture("detail.webp")), counted(picture("map.webp")), counted(loadPropModels()),
  ]);
  const flat = (image: ImageBitmap, colour: boolean) => {
    const t = new THREE.Texture(image);
    // The first row of the picture is the north of the land, and so is the first row of the texture.
    t.flipY = false;
    t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  };
  const what = flat(kinds, false);
  what.minFilter = what.magFilter = THREE.NearestFilter;
  what.generateMipmaps = false;
  return { data, grids, ground: flat(ground, true), light: flat(light, false), kinds: what, tiles: stack(tiles, size), map };
}

/** One long picture, cut into the layers of a texture. */
function stack(image: ImageBitmap, size: number): THREE.DataArrayTexture {
  const n = TILES.length;
  if (image.height !== image.width * n) throw new Error(`The tiles are ${image.width} by ${image.height}`);
  const canvas = new OffscreenCanvas(size, size);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("No canvas to cut the tiles with");
  g.imageSmoothingQuality = "high";
  const all = new Uint8Array(size * size * 4 * n);
  for (let k = 0; k < n; k++) {
    g.drawImage(image, 0, k * image.width, image.width, image.width, 0, 0, size, size);
    all.set(g.getImageData(0, 0, size, size).data, k * size * size * 4);
  }
  image.close();
  const t = new THREE.DataArrayTexture(all, size, size, n);
  t.format = THREE.RGBAFormat;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
