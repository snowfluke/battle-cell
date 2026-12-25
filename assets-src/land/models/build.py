"""
Writes public/models/land.glb: everything that stands on the land, each kind in its variants and in three levels of detail (near, middle, far; the ribs
have two). The far one is shared by all variants. A mesh is called kind_variant_level.

  Blender -b --factory-startup -P assets-src/land/models/build.py [-- --sheet /some/folder kind ...]

With `--sheet` only the named kinds are made and nothing is written: the near models are set side by side and photographed, to be looked at.
"""
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import lib  # noqa: E402
import blood, bone, breath, connective, kidney, lining, nerves, skin  # noqa: E402

# Kind: how it is made and in how many variants. The names are those of PROPS in ../place.ts, but for the lymph node: the page draws it for the stones
# that lie outside of kidneys and gall bladder.
KINDS = {
    "hair": (skin.hair, 1), "flake": (skin.flake, 1), "loop": (skin.loop, 1), "tooth": (bone.tooth, 3), "rib": (bone.rib, 1), "arch": (bone.arch, 2),
    "cartilage": (bone.cartilage, 1), "papilla": (lining.papilla, 2), "villus": (lining.villus, 3), "flora": (lining.flora, 2), "cilia": (lining.cilia, 1),
    "nerve": (nerves.nerve, 2), "myelin": (nerves.myelin, 2), "corpuscle": (nerves.corpuscle, 1), "bronchus": (breath.bronchus, 2), "alveoli": (breath.alveoli, 3),
    "glomerulus": (kidney.glomerulus, 1), "tubule": (kidney.tubule, 2), "stone": (kidney.stone, 3), "crystal": (kidney.crystal, 1),
    "fat": (connective.fat, 3), "collagen": (connective.collagen, 3), "reticulum": (connective.reticulum, 1), "fibre": (connective.fibre, 2),
    "node": (connective.node, 2),
    "redcell": (blood.redcell, 3), "chorda": (blood.chorda, 1), "valve": (blood.valve, 1),
}
OUT = os.path.join(HERE, "..", "..", "..", "public", "models", "land.glb")


def build(names):
    meshes = {}
    for name in names:
        make, variants = KINDS[name]
        start = time.time()
        for v in range(variants):
            levels = make(v)
            for lod, m in enumerate(levels):
                # Nobody sees a second far model.
                if lod < 2 or v == 0:
                    meshes[f"{name}_{v}_{lod}"] = m
        print("MADE", name, variants, [meshes[f"{name}_0_{lod}"].tris for lod in range(3) if f"{name}_0_{lod}" in meshes], f"{time.time() - start:.1f}s", flush=True)
    return meshes


def sheet(meshes, folder):
    import photo

    photo.take(meshes, folder)


args = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if args[:1] == ["--sheet"]:
    sheet(build(args[2:] or list(KINDS)), args[1])
else:
    made = build(list(KINDS))
    size = lib.write_glb(OUT, made)
    print("WROTE", OUT, size, "bytes,", len(made), "meshes,", sum(m.n for m in made.values()), "vertices")
