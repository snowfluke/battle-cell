"""
The kit the models of the land are made with. Everything is built in the game's own coordinates: one unit is one unit on the land, y is up, the foot of
a thing is at the origin. Blender only does what it is good at here: it thins meshes out and casts the rays that bake the shade.

Each vertex carries its colour (linear light), how much light reaches it, and what the shader in client/render/shaders.ts has to know: which close-up
tile it wears, how far it sways, which effect it shows and how strong, and how far along its thing it lies (for signals and stripes).
"""
import json
import math
import random
import struct

import bpy
import numpy as np
from mathutils import Vector, noise
from mathutils.bvhtree import BVHTree

TAU = math.tau

# In the order of TILES in client/render/land/files.ts.
TILES = ("tissue", "fat", "muscle", "bone", "marrow", "brain", "lung", "heart", "liver", "stomach", "gut", "kidney", "spleen", "skin", "smooth", "tongue")
# The effects PROP_FRAG knows.
PLAIN, SIGNAL, VESSELS, SCALES, BANDS, VELVET, PAVING, GLOSS = range(8)


def rgb(h):
    """#rrggbb to linear light."""
    h = h.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return np.array(out)


def mixc(a, b, t):
    """Colours `a` to `b` by `t`, a number or one for each vertex."""
    t = np.clip(np.asarray(t, float), 0.0, 1.0)
    if t.ndim == 1:
        t = t[:, None]
    return np.asarray(a) * (1 - t) + np.asarray(b) * t


def smooth01(a, b, v):
    t = np.clip((np.asarray(v, float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def vnoise(p, scale=1.0, seed=0.0):
    """Smooth noise about -1..1 for each point."""
    p = np.asarray(p, float)
    return np.array([noise.noise(Vector((q[0] * scale + seed, q[1] * scale + seed * 1.7, q[2] * scale - seed))) for q in p])


class Mesh:
    FIELDS = ("col", "shade", "tile", "sway", "fx", "amt", "along")

    def __init__(self, v, f, **extra):
        self.v = np.asarray(v, float).reshape(-1, 3)
        self.f = np.asarray(f, np.int64).reshape(-1, 3)
        n = len(self.v)
        self.col = np.ones((n, 3)) * 0.5
        self.shade = np.ones(n)
        self.tile = np.zeros(n)
        self.sway = np.zeros(n)
        self.fx = np.zeros(n)
        self.amt = np.zeros(n)
        self.along = np.zeros(n)
        for k, val in extra.items():
            setattr(self, k, val)

    @property
    def n(self):
        return len(self.v)

    @property
    def tris(self):
        return len(self.f)

    def paint(self, col=None, tile=None, fx=None, amt=None, sway=None, along=None, shade=None):
        """Each is one value for all or one for each vertex."""
        n = self.n
        if col is not None:
            self.col = np.broadcast_to(np.asarray(col, float), (n, 3)).copy()
        if tile is not None:
            self.tile = np.full(n, TILES.index(tile), float)
        for name, val in (("fx", fx), ("amt", amt), ("sway", sway), ("along", along), ("shade", shade)):
            if val is not None:
                setattr(self, name, np.broadcast_to(np.asarray(val, float), (n,)).copy())
        return self

    def move(self, offset=(0, 0, 0), scale=1.0):
        self.v = self.v * np.asarray(scale, float) + np.asarray(offset, float)
        return self

    def turn(self, about_y=0.0, tilt=0.0):
        """Tilts about x, then turns about y."""
        c, s = math.cos(tilt), math.sin(tilt)
        self.v = self.v @ np.array([[1, 0, 0], [0, c, s], [0, -s, c]])
        c, s = math.cos(about_y), math.sin(about_y)
        self.v = self.v @ np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]])
        return self

    def copy(self):
        m = Mesh(self.v.copy(), self.f.copy())
        for k in self.FIELDS:
            setattr(m, k, getattr(self, k).copy())
        return m

    def normals(self):
        v, f = self.v, self.f
        face = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
        out = np.zeros_like(v)
        for k in range(3):
            np.add.at(out, f[:, k], face)
        length = np.linalg.norm(out, axis=1, keepdims=True)
        return out / np.where(length > 1e-12, length, 1)

    def facets(self):
        """Every triangle gets corners of its own, so that its edges stay sharp."""
        idx = self.f.reshape(-1)
        m = Mesh(self.v[idx], np.arange(len(idx)).reshape(-1, 3))
        for k in self.FIELDS:
            setattr(m, k, getattr(self, k)[idx])
        return m


def join(*meshes):
    meshes = [m for m in meshes if m is not None]
    faces, base = [], 0
    for m in meshes:
        faces.append(m.f + base)
        base += m.n
    out = Mesh(np.concatenate([m.v for m in meshes]), np.concatenate(faces))
    for k in Mesh.FIELDS:
        setattr(out, k, np.concatenate([getattr(m, k) for m in meshes]))
    return out


# ---------- Shapes. All are wound so that their faces look outwards. ----------


def ico(sub=2):
    t = (1 + 5**0.5) / 2
    verts = [np.array(v, float) / np.linalg.norm(v) for v in ((-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t), (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1))]
    faces = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
             (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    for _ in range(sub):
        mids, out = {}, []

        def mid(a, b):
            key = (min(a, b), max(a, b))
            if key not in mids:
                mids[key] = len(verts)
                p = verts[a] + verts[b]
                verts.append(p / np.linalg.norm(p))
            return mids[key]

        for a, b, c in faces:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            out += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
        faces = out
    return Mesh(np.array(verts), faces)


def ball(centre, radius, sub=2):
    """An ellipsoid when `radius` has three parts."""
    m = ico(sub)
    return m.move(centre, radius)


def grid_faces(rows, cols, closed=True):
    """Faces between `rows` rings of `cols` points each."""
    faces = []
    last = cols if closed else cols - 1
    for i in range(rows - 1):
        for k in range(last):
            a, b = i * cols + k, i * cols + (k + 1) % cols
            faces.append((a, a + cols, b + cols))
            faces.append((a, b + cols, b))
    return faces


def spline(points, steps):
    """Catmull-Rom through the points, any number of numbers each."""
    p = [np.asarray(v, float) for v in points]
    p = [p[0] * 2 - p[1], *p, p[-1] * 2 - p[-2]]
    spans = len(p) - 3
    out = []
    for i in range(steps + 1):
        s = i / steps * spans
        k = min(int(s), spans - 1)
        t = s - k
        a, b, c, d = p[k : k + 4]
        out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t))
    return np.array(out)


def frames(pts):
    """A side and an up vector at each point of a path, carried along so they never flip."""
    up = np.array([0.11, 0.21, 0.97])
    up /= np.linalg.norm(up)
    out = []
    for i in range(len(pts)):
        d = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
        d = d / (np.linalg.norm(d) or 1)
        side = np.cross(d, up)
        if np.linalg.norm(side) < 1e-4:
            side = np.cross(d, np.array([1.0, 0, 0]))
        side /= np.linalg.norm(side)
        up = np.cross(side, d)
        up /= np.linalg.norm(up)
        out.append((side, up, d))
    return out


def tube(pts, radius, sides=8, cap=(True, True), flat=1.0, wave=None):
    """
    A tube along the points. `radius` is a number, a list, or a function of the share along it. `flat` squashes it across its second side axis.
    `wave(t, a)` is added to the radius. The ends are rounded off. `t` of the result says how far along each vertex is, 0..1.
    """
    pts = np.asarray(pts, float)
    n = len(pts)
    length = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))])
    share = length / (length[-1] or 1)
    if callable(radius):
        radii = np.array([radius(t) for t in share])
    else:
        radii = np.broadcast_to(np.asarray(radius, float), (n,)) if np.ndim(radius) == 0 else np.interp(share, np.linspace(0, 1, len(radius)), radius)
    fr = frames(pts)
    verts, ts, angles = [], [], []
    for i in range(n):
        side, up, _ = fr[i]
        for k in range(sides):
            a = k / sides * TAU
            r = radii[i] + (wave(share[i], a) if wave else 0)
            verts.append(pts[i] + side * math.cos(a) * r + up * math.sin(a) * r * flat)
            ts.append(share[i])
            angles.append(a)
    faces = grid_faces(n, sides)
    for end, want in ((0, cap[0]), (n - 1, cap[1])):
        if not want:
            continue
        side, up, d = fr[end]
        out = d if end else -d
        tip = len(verts)
        verts.append(pts[end] + out * radii[end] * 0.7)
        ts.append(share[end])
        angles.append(0)
        for k in range(sides):
            a, b = end * sides + k, end * sides + (k + 1) % sides
            faces.append((b, a, tip) if end else (a, b, tip))
    m = Mesh(verts, faces)
    m.t = np.array(ts)
    m.a = np.array(angles)
    m.len = length[-1]
    return m


def lathe(profile, segs, wobble=None):
    """Turns (radius, height) pairs about y, from the first to the last. A radius of 0 closes it. `wobble(y, a)` scales the radius."""
    rows = []
    verts, ys, angles = [], [], []
    for r, y in profile:
        if r <= 1e-6:
            rows.append([len(verts)])
            verts.append((0, y, 0))
            ys.append(y)
            angles.append(0)
            continue
        ring = []
        for k in range(segs):
            a = k / segs * TAU
            rr = r * (wobble(y, a) if wobble else 1)
            ring.append(len(verts))
            verts.append((math.cos(a) * rr, y, math.sin(a) * rr))
            ys.append(y)
            angles.append(a)
        rows.append(ring)
    faces = []
    for low, high in zip(rows, rows[1:]):
        for k in range(segs):
            j = (k + 1) % segs
            if len(low) == 1:
                faces.append((low[0], high[k], high[j]))
            elif len(high) == 1:
                faces.append((low[k], high[0], low[j]))
            else:
                faces += [(low[k], high[k], high[j]), (low[k], high[j], low[j])]
    m = Mesh(verts, faces)
    m.a = np.array(angles)
    return m


# ---------- Organic shapes out of distances ----------


class Field:
    """Distances on a grid of points: below zero inside. Shapes are melted into it, cut out of it, and its surface is then drawn."""

    def __init__(self, lo, hi, step):
        self.step = step
        self.lo = np.asarray(lo, float)
        self.n = np.ceil((np.asarray(hi, float) - self.lo) / step).astype(int) + 1
        axes = [self.lo[i] + np.arange(self.n[i]) * step for i in range(3)]
        self.x, self.y, self.z = np.meshgrid(*axes, indexing="ij")
        self.d = np.full(self.x.shape, 1e3)

    def blank(self):
        """Another field on the same grid with nothing in it."""
        other = Field.__new__(Field)
        other.__dict__.update(self.__dict__)
        other.d = np.full(self.d.shape, 1e3)
        return other

    def capsule(self, a, b, ra, rb=None):
        a, b = np.asarray(a, float), np.asarray(b, float)
        rb = ra if rb is None else rb
        ab = b - a
        l2 = float(ab @ ab) or 1e-9
        px, py, pz = self.x - a[0], self.y - a[1], self.z - a[2]
        t = np.clip((px * ab[0] + py * ab[1] + pz * ab[2]) / l2, 0, 1)
        return np.sqrt((px - ab[0] * t) ** 2 + (py - ab[1] * t) ** 2 + (pz - ab[2] * t) ** 2) - (ra + (rb - ra) * t)

    def sphere(self, c, r):
        return np.sqrt((self.x - c[0]) ** 2 + (self.y - c[1]) ** 2 + (self.z - c[2]) ** 2) - r

    def ellipsoid(self, c, r):
        qx, qy, qz = (self.x - c[0]) / r[0], (self.y - c[1]) / r[1], (self.z - c[2]) / r[2]
        k0 = np.sqrt(qx * qx + qy * qy + qz * qz)
        k1 = np.sqrt((qx / r[0]) ** 2 + (qy / r[1]) ** 2 + (qz / r[2]) ** 2)
        return k0 * (k0 - 1) / np.where(k1 > 1e-9, k1, 1)

    def add(self, shape, melt=0.0):
        if melt > 0:
            h = np.maximum(melt - np.abs(self.d - shape), 0) / melt
            self.d = np.minimum(self.d, shape) - h * h * melt / 4
        else:
            self.d = np.minimum(self.d, shape)

    def cut(self, shape, melt=0.0):
        if melt > 0:
            h = np.maximum(melt - np.abs(self.d + shape), 0) / melt
            self.d = np.maximum(self.d, -shape) + h * h * melt / 4
        else:
            self.d = np.maximum(self.d, -shape)

    def surface(self):
        """The skin of what is inside: one point in each cube the skin runs through, joined across each edge that goes from inside to outside."""
        d = self.d
        inside = d < 0
        cells = self.n - 1
        total = np.zeros((*cells, 3))
        count = np.zeros(cells)
        points = (self.x, self.y, self.z)
        quads = []
        for axis in range(3):
            a = [slice(None)] * 3
            b = [slice(None)] * 3
            a[axis], b[axis] = slice(0, -1), slice(1, None)
            a, b = tuple(a), tuple(b)
            crossing = inside[a] != inside[b]
            i = np.argwhere(crossing)
            if not len(i):
                continue
            va, vb = d[a][crossing], d[b][crossing]
            t = va / (va - vb)
            p = np.stack([points[k][a][crossing] for k in range(3)], axis=1)
            p[:, axis] += t * self.step
            u, v = (axis + 1) % 3, (axis + 2) % 3
            # The four cubes about this edge. Edges on the rim of the grid have fewer: there the shape is cut off.
            ok = (i[:, u] > 0) & (i[:, u] < self.n[u] - 1) & (i[:, v] > 0) & (i[:, v] < self.n[v] - 1)
            i, p, was = i[ok], p[ok], inside[a][crossing][ok]
            corners = []
            for du, dv in ((-1, -1), (0, -1), (0, 0), (-1, 0)):
                c = i.copy()
                c[:, u] += du
                c[:, v] += dv
                np.add.at(total, (c[:, 0], c[:, 1], c[:, 2]), p)
                np.add.at(count, (c[:, 0], c[:, 1], c[:, 2]), 1)
                corners.append(c)
            quads.append((corners, was))
        used = count > 0
        ids = -np.ones(cells, np.int64)
        ids[used] = np.arange(used.sum())
        verts = total[used] / count[used][:, None]
        faces = []
        for corners, was in quads:
            q = np.stack([ids[c[:, 0], c[:, 1], c[:, 2]] for c in corners], axis=1)
            q[~was] = q[~was][:, ::-1]
            faces.append(q[:, [0, 1, 2]])
            faces.append(q[:, [0, 2, 3]])
        return Mesh(verts, np.concatenate(faces))


def thin(m, target):
    """Fewer triangles, the same shape. Only the shape is kept: paint afterwards."""
    if m.tris <= target:
        return Mesh(m.v, m.f)
    me = bpy.data.meshes.new("thin")
    me.from_pydata(m.v.tolist(), [], m.f.tolist())
    ob = bpy.data.objects.new("thin", me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new("d", "DECIMATE")
    mod.ratio = target / m.tris
    mod.use_collapse_triangulate = True
    out = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    v = np.array([p.co[:] for p in out.vertices])
    out.calc_loop_triangles()
    f = np.array([t.vertices[:] for t in out.loop_triangles])
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    bpy.data.meshes.remove(out)
    return Mesh(v, f)


# ---------- Shade ----------


def bake(m, reach, strength=0.7, rays=24, ground=True, foot=0.0, foot_shade=0.45):
    """
    How much light reaches each vertex: less in folds, between neighbours and near the ground. It is multiplied onto what the maker has set already.
    `foot`: up to this height the light falls off towards the ground.
    """
    tree = BVHTree.FromPolygons(m.v.tolist(), m.f.tolist())
    normals = m.normals()
    rnd = random.Random(4)
    dirs = []
    while len(dirs) < rays:
        d = np.array([rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)])
        if 0.05 < np.linalg.norm(d) < 1:
            dirs.append(d / np.linalg.norm(d))
    ao = np.ones(m.n)
    for i in range(m.n):
        n = normals[i]
        o = m.v[i] + n * 0.02 * reach
        hit = 0.0
        for d in dirs:
            if d @ n < 0:
                d = -d
            _, _, _, dist = tree.ray_cast(Vector(o), Vector(d), reach)
            if dist is not None:
                hit += 1 - dist / reach
            elif ground and d[1] < -0.15 and max(o[1], 0) / -d[1] < reach:
                hit += 0.45
        ao[i] = 1 - strength * min(1.0, hit / rays * 1.6)
    m.shade = m.shade * ao
    if foot > 0:
        m.shade = m.shade * (foot_shade + (1 - foot_shade) * np.clip(m.v[:, 1] / foot, 0, 1))
    return m


# ---------- The file ----------


def write_glb(path, meshes):
    """`meshes`: name to Mesh. Positions in 16 bits, the rest in bytes; the page computes the normals itself."""
    accessors, nodes, out = [], [], []
    # One long run of bytes for each attribute, so that the list at the head of the file stays short.
    runs = [bytearray() for _ in range(4)]

    def accessor(run, data, ctype, count, kind, **more):
        accessors.append({"bufferView": run, "byteOffset": len(runs[run]), "componentType": ctype, "count": count, "type": kind, **more})
        runs[run].extend(data)
        runs[run].extend(bytes(-len(runs[run]) % 4))
        return len(accessors) - 1

    for name, m in meshes.items():
        if m.n > 65535:
            raise ValueError(f"{name} has {m.n} vertices")
        lo, hi = m.v.min(axis=0), m.v.max(axis=0)
        centre = (lo + hi) / 2
        scale = max(float((hi - lo).max()) / 2, 1e-3) / 32000
        q = np.round((m.v - centre) / scale).astype(np.int16)
        pos = np.zeros((m.n, 4), np.int16)
        pos[:, :3] = q
        # The colour as its square root: eight bits then hold the dark colours too.
        tint = np.round(np.clip(np.concatenate([np.sqrt(np.clip(m.col, 0, 1)), m.shade[:, None]], axis=1), 0, 1) * 255).astype(np.uint8)
        part = np.zeros((m.n, 4), np.uint8)
        part[:, 0] = m.tile
        part[:, 1] = np.clip(np.round(m.sway * 64), 0, 255)
        part[:, 2] = m.fx * 32 + np.round(np.clip(m.amt, 0, 1) * 31)
        part[:, 3] = np.clip(np.round(m.along), 0, 255)
        attributes = {
            "POSITION": accessor(0, pos.tobytes(), 5122, m.n, "VEC3", min=q.min(axis=0).tolist(), max=q.max(axis=0).tolist()),
            "_TINT": accessor(1, tint.tobytes(), 5121, m.n, "VEC4", normalized=True),
            "_PART": accessor(2, part.tobytes(), 5121, m.n, "VEC4"),
        }
        indices = accessor(3, m.f.astype(np.uint16).tobytes(), 5123, m.tris * 3, "SCALAR")
        out.append({"name": name, "primitives": [{"attributes": attributes, "indices": indices}]})
        nodes.append({"name": name, "mesh": len(out) - 1, "translation": [round(float(c), 4) for c in centre], "scale": [float(f"{scale:.6g}")] * 3})
    blob = bytearray()
    views = []
    for run, stride in zip(runs, (8, 4, 4, None)):
        view = {"buffer": 0, "byteOffset": len(blob), "byteLength": len(run), "target": 34962 if stride else 34963}
        if stride:
            view["byteStride"] = stride
        views.append(view)
        blob.extend(run)
    while len(blob) % 4:
        blob.append(0)
    head = {
        "asset": {"version": "2.0", "generator": "assets-src/land/models"},
        "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"],
        "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": out,
        "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(blob)}],
    }
    text = json.dumps(head, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as file:
        file.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob)))
        file.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
        file.write(struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
    return 28 + len(text) + len(blob)
