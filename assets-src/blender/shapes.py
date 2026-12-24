"""Meshes built vertex by vertex, in game coordinates (nose toward -z, up +y), so every vertex can carry what the
shaders in client/render/germs-view.ts need to move it:

  _PAINT  (lightness, accent, kind) for germs; a linear RGB colour for items
  _DATA   depends on the kind, see germs.py
  _LEVEL  the strain level from which the vertex exists
"""
import math

import bpy
from mathutils import Vector

TAU = math.tau


class Mesh:
    def __init__(self):
        self.verts, self.faces, self.paint, self.data, self.level = [], [], [], [], []

    def add(self, verts, faces, paint, data=(0.0, 0.0, 0.0), level=0):
        """`paint` and `data` are one value for all, or a function of (index, position)."""
        base = len(self.verts)
        for i, p in enumerate(verts):
            self.verts.append(Vector(p))
            self.paint.append(tuple(paint(i, Vector(p)) if callable(paint) else paint))
            self.data.append(tuple(data(i, Vector(p)) if callable(data) else data))
            self.level.append(float(level))
        self.faces += [[base + i for i in f] for f in faces]

    def triangles(self):
        return sum(len(f) - 2 for f in self.faces)

    def object(self, name):
        me = bpy.data.meshes.new(name)
        # Blender is Z up. The glTF export turns (x, y, z) into (x, z, -y), which undoes this.
        me.from_pydata([(p.x, -p.z, p.y) for p in self.verts], [], self.faces)
        for attr, values in (("_PAINT", self.paint), ("_DATA", self.data)):
            layer = me.attributes.new(attr, "FLOAT_VECTOR", "POINT")
            layer.data.foreach_set("vector", [c for v in values for c in v])
        me.attributes.new("_LEVEL", "FLOAT", "POINT").data.foreach_set("value", self.level)
        me.update()
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        return ob


def export(path, meshes):
    """`meshes` maps a name to a Mesh. Normals are left out: the client computes them, and the file is smaller."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for name, mesh in meshes.items():
        mesh.object(name)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_attributes=True,
        export_normals=False,
        export_texcoords=False,
        export_materials="NONE",
        export_animations=False,
    )
    print("EXPORTED", path, {name: m.triangles() for name, m in meshes.items()})


# ---------- Shapes. Each returns (verts, faces) with faces wound outward. ----------


def ico(sub):
    """Unit icosphere with 20 * 4^sub faces."""
    t = (1 + 5**0.5) / 2
    verts = [Vector(v).normalized() for v in ((-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t), (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1))]
    faces = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
             (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    for _ in range(sub):
        mids, out = {}, []

        def mid(a, b):
            key = (min(a, b), max(a, b))
            if key not in mids:
                mids[key] = len(verts)
                verts.append((verts[a] + verts[b]).normalized())
            return mids[key]

        for a, b, c in faces:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            out += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
        faces = out
    return verts, faces


def ball(centre, radius, sub=1):
    """An ellipsoid when `radius` has three parts."""
    r = Vector(radius) if hasattr(radius, "__len__") else Vector((radius,) * 3)
    c = Vector(centre)
    verts, faces = ico(sub)
    return [c + Vector((v.x * r.x, v.y * r.y, v.z * r.z)) for v in verts], faces


def orb(centre, radius, around=10, rings=7):
    """A lighter ellipsoid than `ball` for parts that are many and small on screen."""
    r = Vector(radius) if hasattr(radius, "__len__") else Vector((radius,) * 3)
    c = Vector(centre)
    verts = [c + Vector((0, r.y, 0))]
    for j in range(1, rings):
        t = j / rings * math.pi
        for i in range(around):
            a = i / around * TAU
            verts.append(c + Vector((math.sin(t) * math.cos(a) * r.x, math.cos(t) * r.y, math.sin(t) * math.sin(a) * r.z)))
    verts.append(c - Vector((0, r.y, 0)))
    end, faces = len(verts) - 1, []
    for i in range(around):
        j = (i + 1) % around
        faces.append((0, 1 + j, 1 + i))
        faces.append((end, end - around + i, end - around + j))
        for k in range(rings - 2):
            a, b = 1 + k * around + i, 1 + k * around + j
            faces.append((a, b, b + around, a + around))
    return verts, faces


def frames(points):
    """A side and an up vector at each point of a path, carried along so they never flip."""
    pts = [Vector(p) for p in points]
    out, up = [], Vector((0.11, 0.97, 0.21)).normalized()
    for i in range(len(pts)):
        d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        side = d.cross(up)
        side = side.normalized() if side.length > 1e-4 else d.orthogonal().normalized()
        up = side.cross(d).normalized()
        out.append((side, up, d))
    return out


def sweep(points, radii, sides, cap=True):
    """A tube along points. Returns (verts, faces, info) with info[i] = (share along the path, share around)."""
    pts = [Vector(p) for p in points]
    verts, faces, info = [], [], []
    n = len(pts)
    for i, (p, (side, up, _)) in enumerate(zip(pts, frames(pts))):
        r = radii(i / (n - 1)) if callable(radii) else radii
        for k in range(sides):
            a = k / sides * TAU
            verts.append(p + side * math.cos(a) * r + up * math.sin(a) * r)
            info.append((i / (n - 1), k / sides))
    for i in range(n - 1):
        for k in range(sides):
            a, b = i * sides + k, i * sides + (k + 1) % sides
            faces.append((a, a + sides, b + sides, b))
    if cap:
        faces.append(tuple(range(sides)))
        faces.append(tuple(range((n - 1) * sides, n * sides))[::-1])
    return verts, faces, info


def spike(root, out, length, width, sides=3):
    """A thorn without a base: `sides` triangles."""
    root, out = Vector(root), Vector(out).normalized()
    a = out.orthogonal().normalized()
    b = out.cross(a)
    verts = [root + (a * math.cos(k / sides * TAU) + b * math.sin(k / sides * TAU)) * width for k in range(sides)]
    verts.append(root + out * length)
    return verts, [(k, (k + 1) % sides, sides) for k in range(sides)]


def scatter(n, turn=0.0):
    """n directions spread evenly over a sphere."""
    golden = math.pi * (3 - 5**0.5)
    out = []
    for i in range(n):
        y = 1 - 2 * (i + 0.5) / n
        r = (1 - y * y) ** 0.5
        a = i * golden + turn
        out.append(Vector((math.cos(a) * r, y, math.sin(a) * r)))
    return out


def spline(points, steps):
    """Catmull-Rom through the points."""
    p = [Vector(v) for v in points]
    p = [p[0] * 2 - p[1], *p, p[-1] * 2 - p[-2]]
    out = []
    spans = len(p) - 3
    for i in range(steps + 1):
        s = i / steps * spans
        k = min(int(s), spans - 1)
        t = s - k
        a, b, c, d = p[k : k + 4]
        out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t))
    return out
