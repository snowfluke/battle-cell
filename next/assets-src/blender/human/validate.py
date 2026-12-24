"""Check the exported files against what the game relies on. Exits non-zero on any failure.

blender -b --factory-startup --disable-autoexec --python-exit-code 1 -P validate.py -- <out_dir>
"""
import bpy, bmesh, sys, os, json, struct
from mathutils import Vector
from mathutils.bvhtree import BVHTree

OUT = sys.argv[sys.argv.index("--") + 1]
V = json.load(open(os.path.join(OUT, "vessels.json")))
fails = []
def check(ok, msg):
    print(("ok   " if ok else "FAIL ") + msg)
    if not ok:
        fails.append(msg)

def glb_json(path):
    with open(path, "rb") as fh:
        fh.read(12)
        n, _ = struct.unpack("<II", fh.read(8))
        return json.loads(fh.read(n))

for f, want in (("human.glb", ["eyes", "hair", "shirt", "shorts", "skin"]), ("figure.glb", ["figure"])):
    j = glb_json(os.path.join(OUT, f))
    names = sorted(m["name"] for m in j["meshes"])
    check(names == want and sorted(n["name"] for n in j["nodes"]) == want, f"{f}: node and mesh names {names}")
    check(not any(k in n for n in j["nodes"] for k in ("rotation", "translation", "scale", "matrix")), f"{f}: nodes have no transforms")
    total = 0
    for m in j["meshes"]:
        pr = m["primitives"][0]
        a = pr["attributes"]
        t = j["accessors"][pr["indices"]]["count"] // 3
        lo, hi = j["accessors"][a["POSITION"]]["min"], j["accessors"][a["POSITION"]]["max"]
        mat = j["materials"][pr["material"]]
        total += t
        print(f"     {m['name']}: {t} tris, {j['accessors'][a['POSITION']]['count']} verts, {sorted(a)}, "
              f"y {lo[1]:.3f}..{hi[1]:.3f}, material {mat['name']} factor "
              f"{[round(c, 3) for c in mat['pbrMetallicRoughness'].get('baseColorFactor', [1, 1, 1, 1])[:3]]}")
    print(f"     {f}: {total} tris, {os.path.getsize(os.path.join(OUT, f)) // 1024} KiB")
    if f == "human.glb":
        check(25000 <= total <= 35000, f"triangle budget {total}")

def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    out = {}
    for o in bpy.data.objects:
        if o.type == "MESH":
            vs = [o.matrix_world @ v.co for v in o.data.vertices]
            out[o.name] = (vs, [list(p.vertices) for p in o.data.polygons])
    return out

def bl(p):
    return Vector((p[0], -p[2], p[1]))

fig_v, fig_f = load(os.path.join(OUT, "figure.glb"))["figure"]
# glTF splits vertices on seams: weld before testing closedness
bm = bmesh.new()
bv = [bm.verts.new(v) for v in fig_v]
for f in fig_f:
    bm.faces.new([bv[i] for i in f])
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
open_edges = sum(1 for e in bm.edges if not e.is_manifold)
check(open_edges == 0, f"figure is a closed surface (non-manifold edges: {open_edges})")
bm.free()
fig = BVHTree.FromPolygons(fig_v, fig_f)

def inside(p):
    votes = 0
    for d in ((.577, .577, .577), (-.8, .36, -.48), (.1, -.99, .07)):
        o, d = p.copy(), Vector(d).normalized()
        n = 0
        for _ in range(64):
            loc = fig.ray_cast(o, d)[0]
            if loc is None:
                break
            n += 1
            o = loc + d * 2e-5
        votes += n % 2
    return votes >= 2

outside, samples, min_depth = [], 0, 9.0
for kind in ("arteries", "veins"):
    for v in V[kind]:
        pts = [bl(p) for p in v["points"]]
        for a, b in zip(pts, pts[1:]):
            for i in range(11):
                p = a.lerp(b, i / 10)
                samples += 1
                min_depth = min(min_depth, fig.find_nearest(p)[3])
                if not inside(p):
                    outside.append(v["name"])
check(not outside, f"{len(V['arteries'])} arteries and {len(V['veins'])} veins: {samples} samples inside the figure "
      f"(outside: {sorted(set(outside))}, shallowest {min_depth * 1000:.1f} mm)")
for k, p in list(V["organs"].items()) + [("heart", V["heart"])]:
    check(inside(bl(p)), f"organ {k} inside the figure")
graph, ends = {}, {}
for kind in ("arteries", "veins"):
    for v in V[kind]:
        for a, b in zip(v["points"], v["points"][1:]):
            graph.setdefault(tuple(a), set()).add(tuple(b)); graph.setdefault(tuple(b), set()).add(tuple(a))
seen, stack = set(), [next(iter(graph))]
while stack:
    q = stack.pop()
    if q not in seen:
        seen.add(q); stack += graph[q]
check(len(seen) == len(graph), f"vessels form one connected network ({len(seen)} of {len(graph)} points reachable)")
H = load(os.path.join(OUT, "human.glb"))
allz = [p.z for n in H for p in H[n][0]]
check(abs(min(allz)) < .003, f"feet on the ground (min y {min(allz):.4f})")
skin_top = max(p.z for p in H["skin"][0])
hair_top = max(p.z for p in H["hair"][0])
print(f"     highest skin vertex {skin_top:.4f} m (scalp under hair is removed), hair top {hair_top:.4f} m, "
      f"figure crown {max(p.z for p in fig_v):.4f} m")
check(1.73 < hair_top < 1.77, "stature about 1.75 m")
sk = BVHTree.FromPolygons(*H["skin"])
bite, bn = bl(V["bite"]), bl(V["biteNormal"]).normalized()
d = sk.find_nearest(bite)[3]
check(d < .0008, f"bite point is on the skin ({d * 1000:.2f} mm)")
hit = sk.ray_cast(bite + bn * .002, bn, 1.0)[0]
cloth_hit = any(BVHTree.FromPolygons(*H[n]).ray_cast(bite + bn * .002, bn, 1.0)[0] is not None for n in ("shirt", "shorts"))
check(hit is None and not cloth_hit, "nothing blocks the view along the bite normal for 1 m")
covered = [p for p in H["skin"][0] if .76 < p.z < 1.33 and abs(p.x) < .10]
check(not covered, f"no skin mesh under the trunk of the clothes ({len(covered)} verts)")
for n in ("shirt", "shorts"):
    b = BVHTree.FromPolygons(*H[n])
    z = 1.20 if n == "shirt" else .85
    check(all(b.ray_cast(Vector((x, -1, z)), Vector((0, 1, 0)))[0] is not None for x in (-.08, -.03, .03, .08)), f"{n} closes the front at y={z}")
front = lambda lo, hi: min(p.y for p in fig_v if abs(p.x) < .03 and lo < p.z < hi and p.y < 0)
check(front(.76, .95) > front(.98, 1.12), "figure groin does not stand proud of the belly")
print("RESULT", "PASS" if not fails else f"{len(fails)} FAILURES")
if fails:
    sys.exit(1)
