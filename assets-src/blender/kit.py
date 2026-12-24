"""Small modelling kit. Blender is Z up; the glTF export turns (x, y, z) into (x, z, -y), so +Y here is "forward"."""
import math
import random

import bmesh
import bpy
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree

TAU = math.tau


def hexc(h):
    """#rrggbb to linear RGB, which is what glTF vertex colours store."""
    h = h.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return Vector(out)


def mix(a, b, t):
    t = max(0.0, min(1.0, t))
    return a * (1 - t) + b * t


def step(a, b, v):
    t = max(0.0, min(1.0, (v - a) / (b - a)))
    return t * t * (3 - 2 * t)


def nz(p, scale=1.0, seed=0.0):
    """Smooth noise around 0, about -1..1."""
    return noise.noise(Vector((p[0] * scale + seed, p[1] * scale + seed * 1.7, p[2] * scale - seed)))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def from_bm(bm, name):
    me = bpy.data.meshes.new(name)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def bake_modifiers(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    bpy.data.meshes.remove(old)
    return ob


def modify(ob, kind, **kw):
    m = ob.modifiers.new(kind, kind)
    for k, v in kw.items():
        setattr(m, k, v)
    return bake_modifiers(ob)


def join(obs, name):
    """Merges objects into one mesh and keeps their vertex colours."""
    verts, faces, cols = [], [], []
    painted = all("Col" in o.data.color_attributes for o in obs)
    for o in obs:
        base = len(verts)
        verts += [tuple(v.co) for v in o.data.vertices]
        layer = o.data.color_attributes["Col"].data if painted else None
        for p in o.data.polygons:
            faces.append([base + i for i in p.vertices])
            if layer:
                cols += [tuple(layer[i].color) for i in p.loop_indices]
        bpy.data.objects.remove(o)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    if painted:
        out = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER").data
        for i, c in enumerate(cols):
            out[i].color = c
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


# ---------- Shapes ----------


def ball(center, radius, sub=3, name="ball"):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=1)
    r = Vector(radius) if hasattr(radius, "__len__") else Vector((radius,) * 3)
    bm.transform(Matrix.Translation(Vector(center)) @ Matrix.Diagonal((*r, 1)))
    return from_bm(bm, name)


def lathe(profile, segs=24, name="lathe", wobble=0.0, seed=0.0):
    """Turns (radius, z) pairs around Z."""
    bm = bmesh.new()
    rings = []
    for r, z in profile:
        ring = []
        for i in range(segs):
            a = i / segs * TAU
            rr = r * (1 + wobble * nz((math.cos(a) * 1.5, math.sin(a) * 1.5, z * 0.4), 1, seed))
            ring.append(bm.verts.new((math.cos(a) * rr, math.sin(a) * rr, z)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for i in range(segs):
            j = (i + 1) % segs
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    return from_bm(bm, name)


def tube(points, radii, segs=8, name="tube", flat=1.0):
    """A tube along points. `flat` squashes it across its first side axis."""
    pts = [Vector(p) for p in points]
    bm = bmesh.new()
    rings = []
    up = Vector((0.13, 0.21, 1)).normalized()
    for i, p in enumerate(pts):
        d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        side = d.cross(up)
        side = side.normalized() if side.length > 1e-3 else Vector((1, 0, 0))
        up2 = side.cross(d).normalized()
        up = up2
        r = radii[i] if hasattr(radii, "__len__") else radii
        rings.append([bm.verts.new(p + side * math.cos(k / segs * TAU) * r + up2 * math.sin(k / segs * TAU) * r * flat) for k in range(segs)])
    for a, b in zip(rings, rings[1:]):
        for k in range(segs):
            j = (k + 1) % segs
            bm.faces.new((a[k], a[j], b[j], b[k]))
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    return from_bm(bm, name)


def box(hx, hy, hz, bevel=0.2, center=(0, 0, 0), sub=0, name="box"):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2)
    bm.transform(Matrix.Translation(Vector(center)) @ Matrix.Diagonal((hx, hy, hz, 1)))
    ob = from_bm(bm, name)
    if bevel:
        modify(ob, "BEVEL", width=bevel, segments=2, limit_method="NONE")
    if sub:
        modify(ob, "SUBSURF", levels=sub, render_levels=sub)
    return ob


def melt(obs, voxel, name="melt", smooth=6, faces=None):
    """Fuses parts into one skin, like clay."""
    ob = join(obs, name)
    modify(ob, "REMESH", mode="VOXEL", voxel_size=voxel)
    if smooth:
        modify(ob, "SMOOTH", iterations=smooth, factor=0.5)
    if faces:
        thin(ob, faces)
    return ob


def thin(ob, faces):
    have = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    if have > faces:
        modify(ob, "DECIMATE", ratio=faces / have)
    return ob


def push(ob, fn):
    """Moves each vertex along its normal by fn(co, normal)."""
    me = ob.data
    normals = [v.normal.copy() for v in me.vertices]
    for v, n in zip(me.vertices, normals):
        v.co = v.co + n * fn(v.co, n)
    me.update()
    return ob


def warp(ob, fn):
    for v in ob.data.vertices:
        v.co = fn(v.co.copy())
    ob.data.update()
    return ob


def move(ob, loc=(0, 0, 0), rot=(0, 0, 0), scale=1.0):
    s = Vector(scale) if hasattr(scale, "__len__") else Vector((scale,) * 3)
    m = Matrix.Translation(Vector(loc))
    for axis, a in zip("XYZ", rot):
        m = m @ Matrix.Rotation(a, 4, axis)
    ob.data.transform(m @ Matrix.Diagonal((*s, 1)))
    if s.x * s.y * s.z < 0:
        ob.data.flip_normals()
    ob.data.update()
    return ob


def copy(ob):
    c = ob.copy()
    c.data = ob.data.copy()
    bpy.context.scene.collection.objects.link(c)
    return c


# ---------- Colour ----------


def paint(ob, fn):
    """fn(co, normal) gives linear RGB, or pass one colour."""
    me = ob.data
    for a in list(me.color_attributes):
        me.color_attributes.remove(a)
    layer = me.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
    call = fn if callable(fn) else (lambda co, n: fn)
    cols = [call(v.co, v.normal) for v in me.vertices]
    for loop in me.loops:
        c = cols[loop.vertex_index]
        layer.data[loop.index].color = (c[0], c[1], c[2], 1)
    return ob


KEY_BLOOD = Vector((1, 0, 1))


def shade(ob, strength=0.75, reach=1.5, rays=28, ground=True):
    """Bakes ambient occlusion into the vertex colours."""
    me = ob.data
    bm = bmesh.new()
    bm.from_mesh(me)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    rnd = random.Random(4)
    dirs = []
    while len(dirs) < rays:
        d = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)))
        if 0.05 < d.length < 1:
            dirs.append(d.normalized())
    ao = []
    low = min(v.co.z for v in me.vertices)
    for v in me.vertices:
        n = v.normal
        o = v.co + n * 0.012 * reach
        hit = 0.0
        for d in dirs:
            if d.dot(n) < 0:
                d = -d
            _, _, _, dist = tree.ray_cast(o, d, reach)
            if dist is not None:
                hit += 1 - dist / reach
            elif ground and d.z < -0.15 and (o.z - low) / -d.z < reach:
                hit += 0.55
        ao.append(1 - strength * min(1.0, hit / rays * 1.7))
    layer = me.color_attributes["Col"]
    for loop in me.loops:
        c = layer.data[loop.index].color
        if c[0] > 0.99 and c[1] < 0.01 and c[2] > 0.99:
            continue
        k = ao[loop.vertex_index]
        layer.data[loop.index].color = (c[0] * k, c[1] * k, c[2] * k, 1)
    return ob


def smooth(ob, angle=None):
    for p in ob.data.polygons:
        p.use_smooth = True
    if angle is not None:
        ob.data.set_sharp_from_angle(angle=angle)
    return ob


def done(ob, name, ao=0.75, reach=1.5, ground=True, angle=None, faces=None):
    if faces:
        thin(ob, faces)
    ob.name = name
    ob.data.name = name
    smooth(ob, angle)
    shade(ob, ao, reach, ground=ground)
    return ob


def export(path, obs):
    mat = bpy.data.materials.new("sem")
    bpy.ops.object.select_all(action="DESELECT")
    for o in obs:
        o.data.materials.clear()
        o.data.materials.append(mat)
        o.data.color_attributes.active_color = o.data.color_attributes["Col"]
        o.select_set(True)
        for c in o.children_recursive:
            c.select_set(True)
        if o.parent:
            o.parent.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_texcoords=False,
        export_vertex_color="ACTIVE",
        export_animations=False,
        export_skins=True,
    )
    tris = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in obs}
    print("EXPORTED", path, tris)
