"""Build the Battle Cell person from Blender Studio's CC0 Human Base Meshes bundle.

blender -b --factory-startup --disable-autoexec -P build.py -- <bundle.blend> <out_dir>

Writes human.glb (skin, shirt, shorts, hair, eyes), figure.glb (figure), vessels.json, human.blend.
Internal coordinates are Blender's (z up, faces -Y, character's left = +X), in metres.
glTF coordinates are (x, z, -y): y up, faces +Z, character's left = +X.
"""
import bpy, bmesh, sys, json, math, os
import numpy as np
from mathutils import Vector, Matrix, noise
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

SRC, OUT = sys.argv[sys.argv.index("--") + 1:][:2]
HEIGHT = 1.75

# ---------------------------------------------------------------- source
bpy.ops.wm.open_mainfile(filepath=SRC, load_ui=False, use_scripts=False)
src = bpy.data.objects["GEO-body_male_realistic"]
me = src.data
V0 = np.array([v.co for v in me.vertices], float)
F0 = [list(p.vertices) for p in me.polygons]
FS = [d.value for d in me.attributes[".sculpt_face_set"].data]
md = next(m for m in src.modifiers if m.type == "MULTIRES")
for o in list(bpy.context.scene.collection.all_objects):
    pass
if src.name not in bpy.context.view_layer.objects:
    bpy.context.scene.collection.objects.link(src)
src.hide_viewport = False
src.hide_set(False)
md.levels = 2
dg = bpy.context.evaluated_depsgraph_get()
m2 = bpy.data.meshes.new_from_object(src.evaluated_get(dg), depsgraph=dg)
V2 = np.array([v.co for v in m2.vertices], float)
F2 = [list(p.vertices) for p in m2.polygons]
print("source L0", len(V0), len(F0), "L2", len(V2), len(F2))
assert len(V2) > 100000, "multires level 2 was not evaluated"
eye_off = {}
for side in "LR":
    e = bpy.data.objects["GEO-body_male_realistic.eye." + side]
    eye_off[side] = np.array(e.matrix_world.translation - src.matrix_world.translation, float)
bpy.ops.wm.read_factory_settings(use_empty=True)

K = HEIGHT / (V0[:, 2].max() - V0[:, 2].min())
Z0 = V0[:, 2].min()
def S(x, y, z):
    """Landmark given in the source mesh's units -> working metres."""
    return np.array([x * K, y * K, (z - Z0) * K])
def scale(P):
    Q = P.copy(); Q[:, 2] -= Z0
    return Q * K
V0 = scale(V0); V2 = scale(V2)
eye_c = {s: S(*eye_off[s]) for s in "LR"}

bvh2 = BVHTree.FromPolygons(V2.tolist(), F2)
def snap_hi(p):
    loc = bvh2.find_nearest(Vector(p))[0]
    return np.array(loc)
B_rest = np.array([snap_hi(p) for p in V0])  # base topology on the sculpted surface
bvh_rest = BVHTree.FromPolygons(B_rest.tolist(), F0)

# face-set groups
UPPER = {"L": {21}, "R": {20}}
FORE = {"L": {12}, "R": {11}}
vsets = [set() for _ in V0]
for f, s in zip(F0, FS):
    for v in f:
        vsets[v].add(s)

# ---------------------------------------------------------------- rig
J = dict(
    hips=((0, -.01, .93), (0, -.005, 1.07), None),
    spine=((0, -.005, 1.07), (0, .005, 1.22), "hips"),
    chest=((0, .005, 1.22), (0, 0, 1.43), "spine"),
    neck=((0, -.015, 1.43), (0, -.025, 1.52), "chest"),
    head=((0, -.025, 1.52), (0, -.035, 1.68), "neck"),
)
ARM = dict(sh=(.170, .01, 1.40), el=(.294, 0.0, 1.091), wr=(.376, -.063, .882), tip=(.415, -.10, .79))
LEG = dict(hip=(.090, -.005, .90), kn=(.139, .010, .448), an=(.172, .060, .070), toe=(.21, -.09, .02))
def mir(p, s):
    return (p[0] if s == "L" else -p[0], p[1], p[2])
for s in "LR":
    J["clav." + s] = (mir((.025, -.03, 1.40), s), mir(ARM["sh"], s), "chest")
    J["uarm." + s] = (mir(ARM["sh"], s), mir(ARM["el"], s), "clav." + s)
    J["farm." + s] = (mir(ARM["el"], s), mir(ARM["wr"], s), "uarm." + s)
    J["hand." + s] = (mir(ARM["wr"], s), mir(ARM["tip"], s), "farm." + s)
    J["thigh." + s] = (mir(LEG["hip"], s), mir(LEG["kn"], s), "hips")
    J["shin." + s] = (mir(LEG["kn"], s), mir(LEG["an"], s), "thigh." + s)
    J["foot." + s] = (mir(LEG["an"], s), mir(LEG["toe"], s), "shin." + s)
BONES = list(J)
HEAD = {b: S(*J[b][0]) for b in BONES}
TAIL = {b: S(*J[b][1]) for b in BONES}

def new_obj(name, verts, faces):
    m = bpy.data.meshes.new(name)
    m.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    m.update()
    o = bpy.data.objects.new(name, m)
    bpy.context.scene.collection.objects.link(o)
    return o

proxy = new_obj("proxy", B_rest, F0)
arm = bpy.data.armatures.new("rig")
rig = bpy.data.objects.new("rig", arm)
bpy.context.scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
eb = {}
for b in BONES:
    e = arm.edit_bones.new(b)
    e.head, e.tail = Vector(HEAD[b]), Vector(TAIL[b])
    if J[b][2]:
        e.parent = eb[J[b][2]]
    eb[b] = e
bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.object.select_all(action="DESELECT")
proxy.select_set(True); rig.select_set(True)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.parent_set(type="ARMATURE_AUTO")
W = np.zeros((len(V0), len(BONES)))
names = {g.index: g.name for g in proxy.vertex_groups}
for v in proxy.data.vertices:
    for g in v.groups:
        W[v.index, BONES.index(names[g.group])] = g.weight
tot = W.sum(1)
print("auto weights: unweighted verts", int((tot < 1e-4).sum()))
assert (tot < 1e-4).sum() < 50, "heat weighting failed"
W[tot < 1e-4, BONES.index("head")] = 1
W /= W.sum(1)[:, None]
bpy.data.objects.remove(proxy)

kd = KDTree(len(B_rest))
for i, p in enumerate(B_rest):
    kd.insert(p, i)
kd.balance()
def weights_at(P, n=5):
    out = np.zeros((len(P), len(BONES)))
    for i, p in enumerate(P):
        near = kd.find_n(Vector(p), n)
        w = np.array([1 / (d * d + 1e-8) for _, _, d in near])
        out[i] = (W[[j for _, j, _ in near]] * w[:, None]).sum(0) / w.sum()
    return out

def rot(axis, deg):
    return np.array(Matrix.Rotation(math.radians(deg), 3, Vector(axis).normalized()))
X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
POSE = {
    "hips": rot(Y, 2.2), "spine": rot(Y, -2.0), "chest": rot(Y, -1.0),
    # the left forearm is held out, palm up, and the eyes follow it: the bite is on a level surface
    "neck": rot(Y, -.4) @ rot(X, 6), "head": rot(Z, 14) @ rot(X, 13) @ rot(Y, 2.0),
    "uarm.L": rot(Y, 7.0) @ rot(X, -10), "farm.L": rot(Y, 2) @ rot(X, -62), "hand.L": rot(Y, 1) @ rot(X, -2),
    "uarm.R": rot(Y, -9) @ rot(X, 2), "farm.R": rot(Y, -5) @ rot(X, -6), "hand.R": rot(Y, -2) @ rot(X, -2),
    "thigh.L": rot(Y, .8), "foot.L": rot(Y, -3.0),
    "thigh.R": rot(Y, -5.0) @ rot(X, -3.5) @ rot(Z, -5), "shin.R": rot(X, 6), "foot.R": rot(X, -2.5) @ rot(Y, 4.8),
}
G = {}
for b in BONES:  # parents precede children
    par = J[b][2]
    Pm = G[par] if par else np.eye(4)
    R = POSE.get(b, np.eye(3))
    L = np.eye(4); L[:3, :3] = R; L[:3, 3] = HEAD[b] - R @ HEAD[b]
    G[b] = Pm @ L
def bone_pt(b, p):
    return G[b][:3, :3] @ p + G[b][:3, 3]

TWIST = -108.0  # supinate the left forearm so the inner side faces up
EL_r, WR_r = S(*ARM["el"]), S(*ARM["wr"])
AX = (WR_r - EL_r) / np.linalg.norm(WR_r - EL_r)
FL = np.linalg.norm(WR_r - EL_r)
ARM_L_IDX = [BONES.index(b) for b in ("uarm.L", "farm.L", "hand.L")]

def smooth01(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)

LEVEL = {}
def deform(P, Wp=None):
    """Rest (A-pose) points -> posed points: forearm twist, then linear blend skinning."""
    P = np.asarray(P, float)
    if Wp is None:
        Wp = weights_at(P)
    Q = P.copy()
    gate = Wp[:, ARM_L_IDX].sum(1)
    for i in np.nonzero(gate > 1e-3)[0]:
        t = float((P[i] - EL_r) @ AX) / FL
        a = TWIST * smooth01((t - .02) / .9) * min(1.0, gate[i])
        if abs(a) > 1e-4:
            R = rot(AX, a)
            c = EL_r + AX * ((P[i] - EL_r) @ AX)
            Q[i] = c + R @ (P[i] - c)
    out = np.zeros_like(Q)
    for bi, b in enumerate(BONES):
        out += Wp[:, bi:bi + 1] * (Q @ G[b][:3, :3].T + G[b][:3, 3])
    for s_, dz in LEVEL.items():  # keep both soles on the ground after the hip tilt
        w = Wp[:, [BONES.index(b + s_) for b in ("thigh.", "shin.", "foot.")]].sum(1)
        out[:, 2] -= dz * w
    return out

def finger_sets():
    """Face sets of each finger, proximal to distal, for both hands."""
    cen = {}
    for i, ss in enumerate(vsets):
        for t in ss:
            cen.setdefault(t, []).append(B_rest[i])
    cen = {t: np.mean(v, 0) for t, v in cen.items()}
    out = {"L": [], "R": []}
    for base in (64, 68, 72, 76, 80):
        seg = [base, base + 1, base + 2, base + 3]
        out["L"].append(seg)
        out["R"].append([min(cen, key=lambda t: np.linalg.norm(cen[t] - cen[u] * [-1, 1, 1])) for u in seg])
    return out
FING = finger_sets()
CURL = [(14, 17, 11), (11, 15, 10), (8, 12, 9), (4, 8, 7), (2, 7, 8)]  # pinky, ring, middle, index, thumb

def curl(P, ssets):
    Q = P.copy()
    for s_, sg in (("L", 1), ("R", -1)):
        palm = np.array([-sg, 0, 0.])
        for seg, ang in zip(FING[s_], CURL):
            hand = 9 if s_ == "L" else 10
            joints = []
            for a, b in ((hand, seg[0]), (seg[0], seg[1]), (seg[1], seg[2])):
                ring = [B_rest[i] for i, ss in enumerate(vsets) if a in ss and b in ss]
                assert ring, ("finger joint missing", a, b)
                joints.append(np.mean(ring, 0))
            d = joints[2] - joints[0]
            d /= np.linalg.norm(d)
            axis = np.cross(d, palm); axis /= np.linalg.norm(axis)
            for j in (2, 1, 0):  # distal joint first
                beyond = set(seg[j:])
                prox = hand if j == 0 else seg[j - 1]
                # the left hand is held out and open while he looks at the arm
                bend = ang[j] * (.35 if s_ == "L" else 1.0)
                R = rot(axis, bend)
                Rh = rot(axis, bend * .5)
                for i, ss in enumerate(ssets):
                    if ss & beyond:
                        M = Rh if prox in ss else R
                        Q[i] = joints[j] + M @ (Q[i] - joints[j])
    return Q

probe = deform(B_rest, W)
for s_, sg in (("L", 1), ("R", -1)):
    feet = (W[:, BONES.index("foot." + s_)] > .5)
    LEVEL[s_] = float(probe[feet, 2].min())
B = deform(curl(B_rest, vsets), W)  # posed body, base topology, closed
bvh_body = BVHTree.FromPolygons(B.tolist(), F0)

def soften(P, faces, iters=45):
    """Flatten groin and nipple detail so neither the clothes nor the map figure carry it."""
    nb = [set() for _ in P]
    for f in faces:
        for a, b in zip(f, f[1:] + f[:1]):
            nb[a].add(b); nb[b].add(a)
    w = np.zeros(len(P))
    for i, (x, y, z) in enumerate(B_rest):
        u = z / K + Z0
        if .73 < u < .99 and abs(x) < .09 * K and y < 0:
            w[i] = 1.0
        if .97 < u < 1.11 and abs(x) < .04 * K and y < -.07 * K:
            w[i] = 1.0
        if 1.20 < u < 1.31 and y < -.08 * K and abs(x) < .16 * K:
            w[i] = max(w[i], .8)
    idx = np.nonzero(w)[0]
    Q = P.copy()
    for _ in range(iters):
        avg = np.array([Q[list(nb[i])].mean(0) for i in idx])
        Q[idx] += (avg - Q[idx]) * (.6 * w[idx])[:, None]
    return Q
B_soft = soften(B, F0)
bvh_soft = BVHTree.FromPolygons(B_soft.tolist(), F0)
floor = B[:, 2].min()

# ---------------------------------------------------------------- anatomy helpers (rest space)
def hit(bvh, o, d, far=2.0):
    loc, n, idx, dist = bvh.ray_cast(Vector(o), Vector(d).normalized(), far)
    return (None, None) if loc is None else (np.array(loc), np.array(n))

def perp(v, a):
    v = np.array(v, float) - a * np.dot(v, a)
    return v / np.linalg.norm(v)

def section(A, Bp, t):
    A, Bp = np.array(A), np.array(Bp)
    a = (Bp - A) / np.linalg.norm(Bp - A)
    o = A + (Bp - A) * t
    e1 = perp((0, -1, 0), a); e2 = np.cross(a, e1)
    pts = []
    for k in range(24):
        d = e1 * math.cos(k * math.tau / 24) + e2 * math.sin(k * math.tau / 24)
        h, _ = hit(bvh2, o, d, .2)
        if h is not None and np.linalg.norm(h - o) < .12:
            pts.append(h)
    return np.mean(pts, 0) if len(pts) > 12 else o, a

def limb(A, Bp, t, direction, frac):
    c, a = section(A, Bp, t)
    d = perp(direction, a)
    h, _ = hit(bvh2, c, d, .2)
    r = np.linalg.norm(h - c) if h is not None else .02
    return c + d * r * frac

def trunk(x, z, f, y0=-.02):
    """Point at width x, height z (source units), a fraction f of the way from front to back."""
    o = S(x, y0, z)
    fr, _ = hit(bvh2, o, (0, -1, 0))
    bk, _ = hit(bvh2, o, (0, 1, 0))
    assert fr is not None and bk is not None, ("trunk ray missed", x, z)
    return np.array([o[0], fr[1] + f * (bk[1] - fr[1]), o[2]])

def arm_pts(s):
    sh, el, wr, tip = (S(*mir(ARM[k], s)) for k in ("sh", "el", "wr", "tip"))
    sg = 1 if s == "L" else -1
    medial, front, back = np.array([-sg, 0, 0.]), np.array([0, -1., 0]), np.array([0, 1., 0])
    ua = lambda t, d, f: limb(sh, el, t, d, f)
    fa = lambda t, d, f: limb(el, wr, t, d, f)
    ha = lambda t, d, f: limb(wr, tip, t, d, f)
    palm = medial      # palm faces the thigh in the source pose
    radial = front     # thumb side
    mix = lambda p, q: palm * p + radial * q
    return dict(ua=ua, fa=fa, ha=ha, palm=palm, radial=radial, medial=medial, front=front, back=back, mix=mix,
                sh=sh, el=el, wr=wr, tip=tip)

AL = arm_pts("L")
bite_t = .60
bc, ba = section(AL["el"], AL["wr"], bite_t)
bite_dir = perp(AL["mix"](1.0, .12), ba)
bite_rest, bite_n_rest = hit(bvh2, bc, bite_dir, .2)

# ---------------------------------------------------------------- skin (rest), refined on the bitten forearm
def bm_from(verts, faces, sets):
    bm = bmesh.new()
    vs = [bm.verts.new(tuple(map(float, v))) for v in verts]
    lay = bm.faces.layers.int.new("fs")
    for f, s in zip(faces, sets):
        bf = bm.faces.new([vs[i] for i in f]); bf[lay] = s; bf.smooth = True
    bm.normal_update()
    return bm, lay

def refine(bm, faces):
    chosen = set(faces)
    edges = list({e for f in faces for e in f.edges})
    seam = [(e.verts[0].co.copy() + e.verts[1].co.copy()) / 2 for e in edges if any(f not in chosen for f in e.link_faces)]
    before = set(bm.verts)
    bmesh.ops.subdivide_edges(bm, edges=edges, cuts=1, use_grid_fill=True)
    new = [v for v in bm.verts if v not in before]
    for v in new:
        if not any((v.co - m).length < 1e-6 for m in seam):
            v.co = Vector(snap_hi(v.co))
    return len(new)

bm, lay = bm_from(B_rest, F0, FS)
refine(bm, [f for f in bm.faces if f[lay] == 12])
bm.normal_update()
refine(bm, [f for f in bm.faces if f[lay] == 12 and f.normal.dot(Vector(AL["palm"])) > .45])
bm.normal_update()
for radius in (.026,):
    refine(bm, [f for f in bm.faces if (f.calc_center_median() - Vector(bite_rest)).length < radius])
bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], ngon_method="BEAUTY")
bm.verts.index_update()
SK_rest = np.array([v.co for v in bm.verts], float)
SK_faces = [[v.index for v in f.verts] for f in bm.faces]
SK_sets = [f[lay] for f in bm.faces]
bm.free()
SK_W = weights_at(SK_rest, 4)
SK_W[:len(B_rest)] = W   # original vertices keep their exact weights
def lower_lids(P):
    Q = P.copy()
    for s_ in "LR":
        c = eye_c[s_]
        for i, p in enumerate(P):
            d = np.linalg.norm(p - c)
            if d < .020 * K and p[2] > c[2] and p[1] < c[1]:
                w = smooth01((.020 * K - d) / (.007 * K)) * smooth01((p[2] - c[2]) / (.004 * K))
                Q[i, 2] -= .0011 * w
    return Q
SK_rest = lower_lids(SK_rest)
sk_vsets = [set() for _ in SK_rest]
for f, s_ in zip(SK_faces, SK_sets):
    for v in f:
        sk_vsets[v].add(s_)
SK = deform(curl(SK_rest, sk_vsets), SK_W)

# ---------------------------------------------------------------- garment cuts (posed space)
def zs(z):  # source height -> metres
    return (z - Z0) * K
HEM_SHIRT, WAIST, HEM_SHORTS = zs(.915), zs(1.005), zs(.535)
SLEEVE_T = .64
SH_p = {s: bone_pt("clav." + s, HEAD["uarm." + s]) for s in "LR"}
EL_p = {s: bone_pt("uarm." + s, TAIL["uarm." + s]) for s in "LR"}

def f_neck(p):
    x, y, z = p
    yc = -.030 * K
    back = min(max((y - yc) / (.065 * K) * .5 + .5, 0), 1)
    zn = zs(1.394) + (zs(1.470) - zs(1.394)) * back
    if y < yc:
        s = abs(x) / (.074 * K) - 1
    else:
        s = math.hypot(x / (.074 * K), (y - yc) / (.070 * K)) - 1
    return max(zn - z, s * .07)

def f_shirt(p, side):
    f = min(p[2] - HEM_SHIRT, f_neck(p), zs(1.505) - p[2])
    if side:
        a = EL_p[side] - SH_p[side]
        L = np.linalg.norm(a)
        f = min(f, (SLEEVE_T - float((np.array(p) - SH_p[side]) @ a) / L ** 2) * L)
    return f

def f_shorts(p):
    return min(WAIST - p[2], p[2] - HEM_SHORTS)

SHIRT_SETS = {1, 17, 18, 19, 20, 21, 22}
SHORT_SETS = {18, 19, 23, 24}

def implicit_cut(bm, fun):
    """Keep the part of the mesh where fun(vert) >= 0, splitting edges on the zero line."""
    val = {v: fun(v) for v in bm.verts}
    for e in list(bm.edges):
        a, b = e.verts
        fa, fb = val[a], val[b]
        if (fa > 1e-5 and fb < -1e-5) or (fa < -1e-5 and fb > 1e-5):
            _, nv = bmesh.utils.edge_split(e, a, fa / (fa - fb))
            for layer in bm.verts.layers.int.values():
                nv[layer] = max(a[layer], b[layer], key=abs)
            val[nv] = 0.0
    for f in list(bm.faces):
        zero = [v for v in f.verts if abs(val[v]) <= 1e-5]
        if len(zero) >= 2:
            a = zero[0]
            for b in zero[1:]:
                if f.is_valid and a in f.verts and b in f.verts and not any(b in e.verts for e in a.link_edges if e in f.edges):
                    try:
                        nf, _ = bmesh.utils.face_split(f, a, b)
                    except ValueError:
                        pass
                    break
    dead = [f for f in bm.faces if min(val[v] for v in f.verts) < -1e-5]
    bmesh.ops.delete(bm, geom=dead, context="FACES")
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")

def largest_island(bm):
    seen, groups = set(), []
    for v in bm.verts:
        if v in seen:
            continue
        stack, grp = [v], []
        seen.add(v)
        while stack:
            x = stack.pop(); grp.append(x)
            for e in x.link_edges:
                y = e.other_vert(x)
                if y not in seen:
                    seen.add(y); stack.append(y)
        groups.append(grp)
    groups.sort(key=len, reverse=True)
    small = [v for g in groups[1:] for v in g]
    bmesh.ops.delete(bm, geom=small, context="VERTS")
    return len(groups)

def smooth_shell(bm, iters, lam=.5):
    for _ in range(iters):
        new = {}
        for v in bm.verts:
            if v.is_boundary:
                nb = [e.other_vert(v) for e in v.link_edges if e.is_boundary]
                lm = lam * .6
            else:
                nb = [e.other_vert(v) for e in v.link_edges]
                lm = lam
            if nb:
                c = sum((n.co for n in nb), Vector()) / len(nb)
                new[v] = v.co.lerp(c, lm)
        for v, c in new.items():
            v.co = c

def push_out(bm, bvh, gap, reach=.06):
    for v in bm.verts:
        loc, n, _, dist = bvh.find_nearest(v.co)
        sd = (v.co - loc).dot(n)
        if dist < reach and sd < gap(v):
            v.co = loc + n * gap(v)

def radial_drape(bm, verts, origin, axis, gap_fn, taper, bodies, s_from, s_to, blend=.05, nth=60, rmax=.24):
    """Cloth hangs: along `axis` (pointing the way it falls) the radius never shrinks faster than `taper`."""
    a = Vector(axis).normalized()
    e1 = Vector((0, -1, 0)) - a * a.dot(Vector((0, -1, 0))); e1.normalize()
    e2 = a.cross(e1)
    O = Vector(origin)
    def cyl(p):
        d = Vector(p) - O
        s = d.dot(a)
        q = d - a * s
        return s, math.atan2(q.dot(e2), q.dot(e1)) % math.tau, q.length, q
    ds = .015
    ns = int((s_to - s_from) / ds) + 2
    R = np.zeros((nth, ns))
    for j in range(ns):
        o = O + a * (s_from + j * ds)
        for i in range(nth):
            th = (i + .5) / nth * math.tau
            d = e1 * math.cos(th) + e2 * math.sin(th)
            for b in bodies:
                loc, _, _, dist = b.ray_cast(o, d, rmax)
                if loc is not None:
                    R[i, j] = max(R[i, j], dist)
    H = R.copy()
    for j in range(1, ns):
        H[:, j] = np.maximum(R[:, j], H[:, j - 1] - taper * ds)
    for _ in range(3):
        H = np.maximum(R, (np.roll(H, 1, 0) + H * 2 + np.roll(H, -1, 0)) / 4)
    for v in verts:
        s, th, r, q = cyl(v.co)
        if s < s_from or r < 1e-4:
            continue
        x = min((s - s_from) / ds, ns - 1.001)
        y = th / math.tau * nth - .5
        j, i = int(x), int(math.floor(y))
        fx, fy = x - j, y - i
        h = ((H[i % nth, j] * (1 - fy) + H[(i + 1) % nth, j] * fy) * (1 - fx)
             + (H[i % nth, j + 1] * (1 - fy) + H[(i + 1) % nth, j + 1] * fy) * fx)
        k = smooth01((s - s_from) / blend)
        target = h + gap_fn(s)
        if target > r:
            v.co += q.normalized() * (target - r) * k

def bm_to_obj(name, bm):
    m = bpy.data.meshes.new(name)
    bm.to_mesh(m); m.update()
    o = bpy.data.objects.new(name, m)
    bpy.context.scene.collection.objects.link(o)
    return o

def decimate(obj, target_tris):
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    if tris <= target_tris:
        return
    md = obj.modifiers.new("d", "DECIMATE")
    md.ratio = target_tris / tris
    md.use_collapse_triangulate = True
    dg = bpy.context.evaluated_depsgraph_get()
    m = bpy.data.meshes.new_from_object(obj.evaluated_get(dg), depsgraph=dg)
    old = obj.data
    obj.modifiers.clear()
    obj.data = m
    m.name = old.name
    bpy.data.meshes.remove(old)

def obj_bm(obj):
    bm = bmesh.new(); bm.from_mesh(obj.data); bm.normal_update()
    return bm

def bvh_of(obj):
    return BVHTree.FromPolygons([v.co.copy() for v in obj.data.vertices], [list(p.vertices) for p in obj.data.polygons])

def shell(sets, fun, name):
    keep = [i for i, s in enumerate(FS) if s in sets]
    bm, lay = bm_from(B_soft, [F0[i] for i in keep], [FS[i] for i in keep])
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    side = bm.verts.layers.int.new("side")
    for v in bm.verts:
        ss = {f[lay] for f in v.link_faces}
        v[side] = 1 if ss & (UPPER["L"]) else (-1 if ss & UPPER["R"] else 0)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1, use_grid_fill=True, smooth=.6)
    side = bm.verts.layers.int["side"]
    for _ in range(2):  # new verts inherit the arm flag from neighbours that agree
        for v in bm.verts:
            if v[side] == 0:
                nb = [e.other_vert(v)[side] for e in v.link_edges]
                if len(nb) >= 2 and sum(1 for n in nb if n) * 2 >= len(nb):
                    v[side] = max(nb, key=abs)
    implicit_cut(bm, lambda v: fun(v.co, {1: "L", -1: "R", 0: None}[v[side]]))
    n = largest_island(bm)
    bm.normal_update()
    print(name, "cut: islands", n)
    return bm

def snap_hems(bm, snaps):
    """Even out each hem: smooth along the boundary loop, then put it back on its cut surface."""
    bverts = [v for v in bm.verts if v.is_boundary]
    for _ in range(6):
        new = {}
        for v in bverts:
            nb = [e.other_vert(v) for e in v.link_edges if e.is_boundary]
            if len(nb) == 2:
                new[v] = v.co.lerp((nb[0].co + nb[1].co) / 2, .5)
        for v, c in new.items():
            v.co = c
        for v in bverts:
            snaps(v)

def add_hem(bm, depth, up=0.0):
    """Fold the cloth edge inward so hems and collar have visible thickness."""
    bm.normal_update()
    edges = [e for e in bm.edges if e.is_boundary]
    normals = {v: v.normal.copy() for e in edges for v in e.verts}
    for e in edges:
        e.smooth = False
    inner = {v: (sum((e.other_vert(v).co for e in v.link_edges if not e.is_boundary), Vector()), v.co.copy()) for v in normals}
    res = bmesh.ops.extrude_edge_only(bm, edges=edges)
    new = [g for g in res["geom"] if isinstance(g, bmesh.types.BMVert)]
    kdv = KDTree(len(normals))
    keys = list(normals)
    for i, v in enumerate(keys):
        kdv.insert(v.co, i)
    kdv.balance()
    for nv in new:
        _, i, _ = kdv.find(nv.co)
        nv.co -= normals[keys[i]] * depth
    for f in bm.faces:
        f.smooth = True
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])

# ----- shorts
bm = shell(SHORT_SETS, lambda p, side: f_shorts(p), "shorts")
def snap_short(v):
    if abs(v.co.z - WAIST) < .03:
        v.co.z = WAIST
    elif abs(v.co.z - HEM_SHORTS) < .03:
        v.co.z = HEM_SHORTS
snap_hems(bm, snap_short)
for _ in range(3):
    smooth_shell(bm, 6)
    push_out(bm, bvh_soft, lambda v: .008)
pelvis = [v for v in bm.verts if v.co.z > zs(.80)]
radial_drape(bm, pelvis, (0, -.02 * K, WAIST), (0, 0, -1), lambda t: .007, .30,
             [bvh_soft], 0.0, WAIST - zs(.80), .05, 56, .21)
for s, sg in (("L", 1), ("R", -1)):
    hip = bone_pt("hips", HEAD["thigh." + s]); knee = bone_pt("thigh." + s, TAIL["thigh." + s])
    a = (knee - hip) / np.linalg.norm(knee - hip)
    top = float((np.array([hip[0], hip[1], zs(.77)]) - hip) @ a)
    end = float((np.array([hip[0], hip[1], HEM_SHORTS]) - hip) @ a) + .02
    legs = [v for v in bm.verts if v.co.x * sg > 0 and v.co.z < zs(.80)]
    radial_drape(bm, legs, hip, a, lambda t: .006 + .011 * smooth01((t - top) / (end - top)), .14, [bvh_soft], top, end, .09, 40, .11)
smooth_shell(bm, 5, .45)
push_out(bm, bvh_soft, lambda v: .007)
bm.normal_update()
for v in bm.verts:  # creases: diagonals from the crotch, soft vertical folds down each leg
    p = v.co
    if v.is_boundary:
        continue
    d = math.hypot(p.x, p.z - zs(.79))
    ang = math.atan2(p.z - zs(.79), abs(p.x))
    fold = noise.noise(Vector((ang * 5.5, d * 6, 2.0 if p.y < 0 else 9.0))) * .006 * max(0, 1 - d / .22)
    fold += noise.noise(Vector((p.x * 34, p.y * 34, p.z * 6))) * .0045 * smooth01((zs(.82) - p.z) / .1)
    v.co += v.normal * fold
for v in bm.verts:  # keep the two legs from crossing
    if v.co.z < zs(.70):
        sg = 1 if v.co.x > 0 else -1
        if abs(v.co.x) < .001:
            v.co.x = sg * .001
push_out(bm, bvh_soft, lambda v: .005)
for v in bm.verts:  # inseam: let the two legs meet, or daylight shows through the fork
    if zs(.70) < v.co.z < zs(.81) and abs(v.co.x) < .012:
        v.co.x = 0.0
snap_hems(bm, snap_short)
shorts = bm_to_obj("shorts", bm); bm.free()
decimate(shorts, 2900)

# ----- shirt
bm = shell(SHIRT_SETS, f_shirt, "shirt")
side = bm.verts.layers.int["side"]
def snap_shirt(v):
    if abs(v.co.z - HEM_SHIRT) < .03 and not v[side]:
        v.co.z = HEM_SHIRT
    elif v[side]:
        s = "L" if v[side] > 0 else "R"
        a = EL_p[s] - SH_p[s]; L = np.linalg.norm(a); a = a / L
        t = float((np.array(v.co) - SH_p[s]) @ a)
        if abs(t - SLEEVE_T * L) < .035:
            v.co += Vector(a * (SLEEVE_T * L - t))
snap_hems(bm, snap_shirt)
for _ in range(4):
    smooth_shell(bm, 7)
    push_out(bm, bvh_soft, lambda v: .008)
torso = [v for v in bm.verts if not v[side] and v.co.z < zs(1.34)]
radial_drape(bm, torso, (0, -.025 * K, zs(1.34)), (0, 0, -1), lambda t: .011 + .005 * smooth01(t / .35),
             .14, [bvh_soft, bvh_of(shorts)], 0.0, zs(1.34) - HEM_SHIRT + .02, .10, 64, .20)
for s in "LR":
    a = EL_p[s] - SH_p[s]; L = np.linalg.norm(a)
    sleeve = [v for v in bm.verts if v[side] == (1 if s == "L" else -1)]
    radial_drape(bm, sleeve, SH_p[s], a, lambda t: .004 + .006 * smooth01((t - .10) / .10), .24, [bvh_soft],
                 L * .26, L * SLEEVE_T + .02, .08, 32, .085)
smooth_shell(bm, 5, .4)
bm.normal_update()
smooth_shell(bm, 8, .5)  # no muscle relief through the cloth
push_out(bm, bvh_soft, lambda v: .009)
smooth_shell(bm, 3, .4)
bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if e.calc_length() > .016], cuts=1, use_grid_fill=True)
bm.normal_update()
side = bm.verts.layers.int["side"]
pits = {}
for s, sg in (("L", 1), ("R", -1)):
    pits[sg] = Vector((sg * .165 * K, 0.0, zs(1.30)))
for v in bm.verts:  # fabric folds: drape under the chest, bunching above the hem, creases from the armpits
    p = v.co
    low = smooth01((zs(1.30) - p.z) / .14)
    fold = noise.noise(Vector((p.x * 24, p.y * 24, p.z * 6))) * .0085 * low
    wob = noise.noise(Vector((p.x * 7, p.y * 7, 0.3)))
    band = math.sin((p.z + .035 * wob + .10 * abs(p.x)) * math.tau / .062)
    fold += band * .0030 * max(0, 1 - abs(p.z - zs(1.045)) / .12) * smooth01((abs(p.x) - .05) / .08)
    pit = pits[1 if p.x > 0 else -1]
    d = (p - pit).length
    ang = math.atan2(p.z - pit.z, p.y - pit.y)
    fold += noise.noise(Vector((ang * 4.2, d * 7, 1.0 if p.x > 0 else 5.0))) * .0085 * max(0, 1 - d / .19)
    if v[side]:
        fold += noise.noise(Vector((p.x * 14, p.y * 34, p.z * 34))) * .0028
    if not v.is_boundary:
        v.co += v.normal * fold
push_out(bm, bvh_body, lambda v: .007)
push_out(bm, bvh_of(shorts), lambda v: .006, .03)
smooth_shell(bm, 1, .3)
push_out(bm, bvh_body, lambda v: .006)
push_out(bm, bvh_of(shorts), lambda v: .0055, .03)
snap_hems(bm, snap_shirt)
shirt = bm_to_obj("shirt", bm); bm.free()
decimate(shirt, 5100)

# finish clothes: hems, collar
def finish(obj, depth):
    bm = obj_bm(obj)
    add_hem(bm, depth)
    bm.to_mesh(obj.data); bm.free(); obj.data.update()

finish(shorts, .004)
finish(shirt, .003)

# crew-neck rib band
def collar(obj):
    bm = obj_bm(obj)
    # boundary of the hem fold nearest the neck
    edges = [e for e in bm.edges if e.is_boundary and min(v.co.z for v in e.verts) > zs(1.39)]
    adj = {}
    for e in edges:
        a, b = e.verts
        adj.setdefault(a, []).append(b); adj.setdefault(b, []).append(a)
    loop = [next(iter(adj))]
    while len(loop) < len(adj):
        nxt = [v for v in adj[loop[-1]] if v not in loop]
        if not nxt:
            break
        loop.append(nxt[0])
    pts = [v.co.copy() for v in loop]
    bm.free()
    for _ in range(8):
        pts = [(pts[i - 1] + pts[i] * 2 + pts[(i + 1) % len(pts)]) / 4 for i in range(len(pts))]
    ring = 5
    verts, faces = [], []
    n = len(pts)
    for i, p in enumerate(pts):
        t = (pts[(i + 1) % n] - pts[i - 1]).normalized()
        loc, nrm, _, _ = bvh_body.find_nearest(p)
        u = (nrm - t * nrm.dot(t)).normalized()
        w = t.cross(u).normalized()
        c = loc + u * .0048
        for k in range(ring):
            an = k / ring * math.tau
            verts.append(c + u * math.cos(an) * .0017 + w * math.sin(an) * .0068)
    for i in range(n):
        for k in range(ring):
            a, b = i * ring + k, i * ring + (k + 1) % ring
            c, d = ((i + 1) % n) * ring + (k + 1) % ring, ((i + 1) % n) * ring + k
            faces.append([a, b, c, d])
    bm, _ = bm_from(verts, faces, [0] * len(faces))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.from_mesh(obj.data)
    bm.to_mesh(obj.data); bm.free()
    for p in obj.data.polygons:
        p.use_smooth = True
    return len(loop), len(adj), np.array(pts)

n_loop, n_adj, collar_pts = collar(shirt)
print("collar loop", n_loop, "of", n_adj)

def head_move(P):
    return np.asarray(P) @ G["head"][:3, :3].T + G["head"][:3, 3]

PHI = [0, 30, 50, 66, 76, 83, 93, 106, 120, 140, 180]
HL = [1.646, 1.649, 1.633, 1.604, 1.576, 1.590, 1.595, 1.582, 1.548, 1.524, 1.516]
def f_hair(p):
    x, y, z = p[0] / K, p[1] / K, p[2] / K + Z0
    phi = math.degrees(math.atan2(abs(x), -(y + .035)))
    f = z - np.interp(phi, PHI, HL)
    f += noise.noise(Vector((x * 160, y * 160, z * 160))) * .0034 + noise.noise(Vector((x * 420, y * 420, z * 420))) * .0016
    ear = math.hypot((y + .036) / .026, (z - 1.553) / .040)   # leave the ears free
    if abs(x) > .055:
        f = min(f, (ear - 1) * .03)
    return f * K

# ---------------------------------------------------------------- skin: drop what clothes hide
def covered(p, ss):
    m = .035
    if ss & {17, 22, 1} and p[2] > zs(1.36):
        if f_shirt(p, None) > .0 and f_neck(p) > .022:
            return True
        return False
    side_ = "L" if ss & UPPER["L"] else ("R" if ss & UPPER["R"] else None)
    if ss & SHIRT_SETS and f_shirt(p, side_) > m:
        return True
    if ss & SHORT_SETS and f_shorts(p) > m:
        return True
    return False

cov = [covered(SK[i], sk_vsets[i]) for i in range(len(SK))]
hidden_scalp = [f_hair(SK_rest[i]) > .016 and SK_rest[i][2] > zs(1.55) for i in range(len(SK_rest))]
keep = [i for i, f in enumerate(SK_faces) if not all(cov[v] for v in f) and not all(hidden_scalp[v] for v in f)]
used = sorted({v for i in keep for v in SK_faces[i]})
remap = {v: j for j, v in enumerate(used)}
skin = new_obj("skin", SK[used], [[remap[v] for v in SK_faces[i]] for i in keep])
for p in skin.data.polygons:
    p.use_smooth = True
skin_rest = SK_rest[used]
skin_sets = [sk_vsets[v] for v in used]
bm = obj_bm(skin); n_isl = largest_island  # islands are reported, not removed (head, arms, legs are separate)
bm.free()

# pull skin that sits under a hem back inside the cloth
tucked = 0
for cloth in (shirt, shorts):
    cb = bvh_of(cloth)
    for i, v in enumerate(skin.data.vertices):
        ss = skin_sets[i]
        if not ss & (SHIRT_SETS | SHORT_SETS):
            continue
        p = SK[used[i]]
        side_ = "L" if ss & UPPER["L"] else ("R" if ss & UPPER["R"] else None)
        fv = f_shirt(p, side_) if cloth is shirt else f_shorts(p)
        if fv < .008:
            continue
        loc, nrm, _, dist = cb.find_nearest(v.co)
        _, bn, _, _ = bvh_body.find_nearest(v.co)
        if dist < .03 and nrm.dot(bn) > .3 and (v.co - loc).dot(nrm) > -.003:
            v.co = loc - nrm * .004
            tucked += 1
print("skin verts tucked under cloth", tucked)

# ---------------------------------------------------------------- colours
def lin(c):
    return np.array([((x / 255 + .055) / 1.055) ** 2.4 if x / 255 > .04045 else x / 255 / 12.92 for x in c])

def set_colors(obj, cols):
    att = obj.data.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
    flat = np.ones((len(obj.data.vertices), 4))
    flat[:, :3] = np.clip(cols, 0, 1)
    att.data.foreach_set("color", flat.ravel())
    obj.data.color_attributes.active_color = att

def mix(a, b, t):
    return a + (b - a) * min(max(t, 0), 1)

def near(p, c, r):
    return smooth01(1 - np.linalg.norm(p - c) / r)

BASE = lin((196, 146, 120))
RED = lin((188, 108, 96))
PALM = lin((205, 150, 128))
PALE = lin((200, 156, 134))
LIP = lin((166, 92, 90))
MOUTH = lin((70, 30, 32))
STUBBLE = lin((140, 112, 104))
LID = lin((112, 70, 62))
VEIN = lin((138, 134, 146))

# finger-joint rings: vertices shared by two finger face sets
knuckle_pts, tip_pts = [], []
for base in (64, 68, 72, 76, 80):
    for off in (0, 4 * 0):
        pass
for base in list(range(64, 84, 4)) + list(range(46, 64, 1)):
    pass
for a, b in [(9, 64), (9, 68), (9, 72), (9, 76), (64, 65), (65, 66), (68, 69), (69, 70), (72, 73), (73, 74), (76, 77), (77, 78), (80, 81), (81, 82)]:
    ring = [B_rest[i] for i, ss in enumerate(vsets) if a in ss and b in ss]
    if ring:
        ring = np.array(ring)
        knuckle_pts.append(ring[np.argmax(ring[:, 0])])   # most lateral = back of the hand
for t in (67, 71, 75, 79, 83):
    P = [B_rest[i] for i, ss in enumerate(vsets) if t in ss]
    if P:
        tip_pts.append(np.mean(P, 0))
mirx = lambda p: p * np.array([-1, 1, 1])
knuckle_pts += [mirx(p) for p in knuckle_pts]
tip_pts += [mirx(p) for p in tip_pts]
elbows = [limb(S(*mir(ARM["sh"], s)), S(*mir(ARM["el"], s)), .98, (0, 1, 0), 1.0) for s in "LR"]
knees = [limb(S(*mir(LEG["hip"], s)), S(*mir(LEG["kn"], s)), .99, (0, -1, 0), 1.0) for s in "LR"]

def surface_vein(ts_fr):
    return [limb(AL["el"], AL["wr"], t, AL["mix"](1.0, r), .78) for t, r in ts_fr]
arm_vein_fore = surface_vein([(.93, .30), (.80, .22), (.60, .10), (.42, .05), (.22, .15), (.04, .10)])
branch_vein = surface_vein([(.95, -.45), (.75, -.40), (.55, -.28), (.42, .05)])
ceph_vein = surface_vein([(.92, .95), (.65, .75), (.40, .55), (.22, .15)])

def seg_dist(p, line):
    best = 9.0
    for a, b in zip(line, line[1:]):
        ab = b - a
        t = min(max(float((p - a) @ ab) / float(ab @ ab), 0), 1)
        best = min(best, float(np.linalg.norm(p - a - ab * t)))
    return best

def skin_colour(p, ss, n):
    u = p / K
    zz = u[2] + Z0
    c = BASE.copy()
    nz = noise.noise(Vector(p * 55)) * .5 + noise.noise(Vector(p * 190)) * .5
    nr = noise.noise(Vector(p * 24 + np.array([7.1, 3.3, 1.7])))
    c = mix(c, RED, max(0, nr) * .28)
    c = c * (1 + nz * .085)
    head = bool(ss & {1, 17, 22, 2, 3, 4, 5, 7, 8}) and zz > 1.36
    if ss & {4, 5}:
        c = mix(c, RED, .55)
    if head:
        x, y = p[0] / K, p[1] / K
        c = mix(c, RED, .55 * near(u + [0, 0, Z0], np.array([0, -.163, 1.532]), .022))
        for sx in (-.046, .046):
            c = mix(c, RED, .32 * near(u + [0, 0, Z0], np.array([sx, -.108, 1.535]), .034))
        if 1.462 < zz < 1.526 and y < -.085:   # beard shadow
            c = mix(c, STUBBLE, .30 * smooth01((1.526 - zz) / .012) * smooth01((zz - 1.462) / .012))
        lip = (abs(x) / .027) ** 2 + ((zz - 1.5025) / (.0115 - .004 * min(1, abs(x) / .027))) ** 2
        if y < -.128 and lip < 1.35:
            c = mix(c, LIP, smooth01((1.35 - lip) / .6))
            if abs(zz - 1.5025) < .0022:
                c = mix(c, MOUTH, .55)
        if ss & {7, 8} and y > -.128:
            c = MOUTH.copy()
        for s in "LR":
            d = np.linalg.norm(p - eye_c[s])
            c = mix(c, LID, .75 * smooth01((.0150 * K - d) / .0022))
    if ss & {9, 10}:
        sg = 1 if p[0] > 0 else -1
        if n[0] * sg < -.35:
            c = mix(c, PALM, .7)
    for k in knuckle_pts:
        c = mix(c, RED, .75 * near(p, k, .014))
    for k in tip_pts:
        c = mix(c, RED, .40 * near(p, k, .016))
    for k in elbows:
        c = mix(c, RED * .9, .70 * near(p, k, .042))
    for k in knees:
        c = mix(c, RED, .45 * near(p, k, .055))
    if ss & {13, 14, 25, 26} or p[2] < .08:
        c = mix(c, RED, .18 * smooth01((.06 - p[2]) / .05))
    if ss & {12} and p[0] > 0:
        inner = smooth01(float(n @ AL["palm"]) * 1.4)
        c = mix(c, PALE, .5 * inner)
        wob = noise.noise(Vector(p * 70)) * .0016
        for line, w, amp in ((arm_vein_fore, .0086, .62), (branch_vein, .0076, .44), (ceph_vein, .0076, .36)):
            d = seg_dist(p, line) + wob
            c = mix(c, VEIN, amp * smooth01((w - d) / .0042) * inner)
        c = c * (1 + noise.noise(Vector(p * 420)) * .06)
    return c

def vein_relief(p, ss):
    if not (ss & {12} and p[0] > 0):
        return 0.0
    r = 0.0
    for line, w, amp in ((arm_vein_fore, .0065, .0006), (branch_vein, .0055, .0004), (ceph_vein, .0055, .0004)):
        r = max(r, amp * smooth01(1 - seg_dist(p, line) / w))
    return r

# normals on the rest skin for anatomical side tests
bm, _ = bm_from(skin_rest, [list(p.vertices) for p in skin.data.polygons], [0] * len(skin.data.polygons))
bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:]); bm.normal_update()
rest_n = [np.array(v.normal) for v in bm.verts]
bm.free()
set_colors(skin, np.array([skin_colour(skin_rest[i], skin_sets[i], rest_n[i]) for i in range(len(skin_rest))]))
skin.data.update()
push = [(skin.data.vertices[i].normal * vein_relief(skin_rest[i], skin_sets[i])) for i in range(len(skin_rest))]
for v, d in zip(skin.data.vertices, push):
    v.co += d

# ---------------------------------------------------------------- hair and brows (rest space, rigid with the head)
head_faces = [i for i, f in enumerate(F0) if FS[i] not in (4, 5, 2, 3, 7, 8) and all(B_rest[v][2] > zs(1.49) for v in f)]
bm, _ = bm_from(B_rest, [F0[i] for i in head_faces], [FS[i] for i in head_faces])
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=1, use_grid_fill=True)
for v in bm.verts:
    v.co = Vector(snap_hi(v.co))
implicit_cut(bm, lambda v: f_hair(v.co))
largest_island(bm)
smooth_shell(bm, 2, .4)
bm.normal_update()
moves = []
for v in bm.verts:
    p = v.co
    f = 0 if v.is_boundary else max(0, f_hair(p))
    top = smooth01((p.z - zs(1.628)) / (.045 * K))
    front = smooth01((-p.y - .06 * K) / (.05 * K))
    loc, n, _, _ = bvh2.find_nearest(p)
    t = .0016 + smooth01(f / .024) * (.0032 + .0100 * top + .0045 * top * front)
    strand = noise.noise(Vector((p.x * 190, p.y * 55, p.z * 110)))
    t += strand * .0024 * smooth01(f / .012) * (.5 + top)
    moves.append((v, Vector(loc) + n * (.00045 if v.is_boundary else max(.0007, t))))
for v, c in moves:
    v.co = c
hair = bm_to_obj("hair", bm); bm.free()
decimate(hair, 2700)
HAIR = lin((50, 33, 24))
hv = np.array([v.co for v in hair.data.vertices], float)
hcol = []
for p in hv:
    s1 = noise.noise(Vector((p[0] * 260, p[1] * 60, p[2] * 130)))
    s2 = noise.noise(Vector((p[0] * 45, p[1] * 45, p[2] * 45)))
    c = HAIR * (1 + .75 * s1 + .3 * s2)
    c = mix(c, lin((104, 70, 54)), .35 * smooth01(1 - max(0, f_hair(p)) / .006))  # thinning at the hairline
    hcol.append(c)

# eyebrows
BROW = lin((74, 50, 36))
brow_v, brow_f, brow_c = [], [], []
for sg in (1, -1):
    start = len(brow_v)
    N = 9
    for i in range(N):
        t = i / (N - 1)
        x = .0115 + t * .0475
        z = 1.5916 + .0038 * math.sin(math.pi * min(1, t * .72)) - .0024 * smooth01((t - .7) / .3)
        half = (.0031 - .0022 * t ** 1.6) * (.45 + .55 * smooth01(t / .2))
        for k, dz in enumerate((-half, 0, half)):
            o = S(sg * x, -.30, z + dz)
            h, n = hit(bvh2, o, (0, 1, 0))
            if n[1] > 0:
                n = -n
            brow_v.append(h + n * (.0011 if k == 1 else .0003))
            end = smooth01(t / .22) * smooth01((1 - t) / .2)
            brow_c.append(mix(BASE * .75, BROW, (1.0 if k == 1 else .55) * (.55 + .45 * end))
                          * (1 + .5 * noise.noise(Vector(h * 900))))
    for i in range(N - 1):
        for k in range(2):
            a = start + i * 3 + k
            q = [a, a + 3, a + 4, a + 1]
            brow_f.append(q if sg > 0 else q[::-1])
# upper lashes: a thin dark line where the upper lid meets the eyeball
bvh_lid = BVHTree.FromPolygons([tuple(map(float, v)) for v in SK_rest], SK_faces)
LASH = lin((48, 32, 26))
for s_ in "LR":
    c = eye_c[s_]
    R = .01185 * K
    line = []
    for i in range(11):
        x = c[0] + (-.0095 + .019 * i / 10) * K
        z = c[2] + .012 * K
        while z > c[2] - .006 * K:
            o = Vector((x, -.3 * K, z))
            h = bvh_lid.ray_cast(o, Vector((0, 1, 0)))[0]
            rr = R * R - (x - c[0]) ** 2 - (z - c[2]) ** 2
            eye_y = c[1] - math.sqrt(rr) if rr > 0 else 1e9
            if h is None or eye_y < h.y - .0001:
                line.append((x, z, min(eye_y, h.y if h is not None else eye_y)))
                break
            z -= .00025
    if len(line) < 5:
        continue
    start = len(brow_v)
    for i, (x, z, y) in enumerate(line):
        w = .0005 + .0007 * math.sin(math.pi * (i + .5) / len(line))
        for dz, dy, k in ((-.0002, -.0006, 1.0), (w, -.0012, .9), (w * 1.7, -.0004, .25)):
            brow_v.append(np.array([x, y + dy, z + dz]))
            brow_c.append(mix(BASE * .65, LASH, k))
    for i in range(len(line) - 1):
        for k in range(2):
            a = start + i * 3 + k
            brow_f.append([a, a + 3, a + 4, a + 1])
    print("lash", s_, len(line))

hair_all_v = [np.array(v.co) for v in hair.data.vertices]
hair_faces = [list(p.vertices) for p in hair.data.polygons]
off = len(hair_all_v)
hair_all_v += brow_v
hair_faces += [[i + off for i in f] for f in brow_f]
hcol += brow_c
bpy.data.objects.remove(hair)
hair = new_obj("hair", head_move(hair_all_v), hair_faces)
for p in hair.data.polygons:
    p.use_smooth = True
set_colors(hair, np.array(hcol))

# ---------------------------------------------------------------- eyes
RING = [0, .09, .165, .19, .33, .46, .50, .54, .75, 1.05, 1.5, 2.1, 2.7, math.pi]
SEG = 20
SCL = lin((206, 198, 192)); IRIS = lin((104, 66, 38)); LIMB = lin((52, 34, 26)); PUP = lin((10, 8, 8))
ev, ef, ec = [], [], []
for s in "LR":
    start = len(ev)
    c = eye_c[s]
    R = .01185 * K
    for j, th in enumerate(RING):
        count = 1 if j in (0, len(RING) - 1) else SEG
        for i in range(count):
            an = i / SEG * math.tau
            r = R * (1 + .055 * max(0, 1 - (th / .55) ** 2))
            ev.append(c + r * np.array([math.sin(th) * math.cos(an), -math.cos(th), math.sin(th) * math.sin(an)]))
            if th < .17:
                col = PUP
            elif th < .47:
                col = IRIS * (1 + .45 * noise.noise(Vector((an * 4, th * 9, 0))))
            elif th < .52:
                col = LIMB
            else:
                col = mix(SCL, lin((190, 140, 130)), smooth01((th - .9) / .8))
            ec.append(col)
    def vid(j, i):
        if j == 0:
            return start
        if j == len(RING) - 1:
            return start + 1 + SEG * (len(RING) - 2)
        return start + 1 + SEG * (j - 1) + i % SEG
    for j in range(len(RING) - 1):
        for i in range(SEG):
            q = [vid(j, i), vid(j + 1, i), vid(j + 1, i + 1), vid(j, i + 1)]
            q = list(dict.fromkeys(q))
            ef.append(q)
eyes = new_obj("eyes", head_move(ev), ef)
bm = obj_bm(eyes); bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:]); bm.to_mesh(eyes.data); bm.free()
for p in eyes.data.polygons:
    p.use_smooth = True
set_colors(eyes, np.array(ec))

# cloth shading multipliers: darker inside folds and at the hem fold
def cloth_colors(obj):
    bm = obj_bm(obj)
    col = []
    for v in bm.verts:
        nb = [e.other_vert(v).co for e in v.link_edges]
        cav = (sum(nb, Vector()) / len(nb) - v.co).dot(v.normal) if nb else 0
        k = 1.0 - min(max(cav * 55, -.06), .16)
        k *= 1 + noise.noise(v.co * 260) * .05
        col.append((k, k, k))
    bm.free()
    set_colors(obj, np.array(col))
cloth_colors(shirt); cloth_colors(shorts)

# coarser feet: the camera never gets close to them
def thin_feet(obj, budget):
    g = obj.vertex_groups.new(name="feet")
    idx = [v.index for v in obj.data.vertices if v.co.z < .105]
    g.add(idx, 1.0, "REPLACE")
    total = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    md = obj.modifiers.new("d", "DECIMATE")
    md.ratio = (total - budget) / total
    md.vertex_group = "feet"
    dg = bpy.context.evaluated_depsgraph_get()
    m = bpy.data.meshes.new_from_object(obj.evaluated_get(dg), depsgraph=dg)
    obj.modifiers.clear(); obj.vertex_groups.clear()
    old = obj.data; obj.data = m; bpy.data.meshes.remove(old)
    obj.data.name = "skin"
    print("feet thinned", total, "->", sum(len(p.vertices) - 2 for p in obj.data.polygons))
thin_feet(skin, 2600)

# ---------------------------------------------------------------- map figure: smooth bare silhouette
bm, _ = bm_from(B_soft, F0, FS)
def region_w(v):
    x, y, z = v.co
    u = z / K + Z0
    w = 0.0
    if .76 < u < .99 and abs(x) < .10 * K and y < 0:
        w = 1.0                                    # groin: featureless
    if 1.20 < u < 1.30 and y < -.08 * K and abs(x) < .16 * K:
        w = 1.0                                    # chest detail
    if 1.47 < u < 1.61 and y < -.09 * K:
        w = max(w, .7)                             # face
    return w
rw = {v: region_w(v) for v in bm.verts}
def taubin(bm, iters):
    for _ in range(iters):
        for lam in (.55, -.57):
            new = {v: v.co.lerp(sum((e.other_vert(v).co for e in v.link_edges), Vector()) / len(v.link_edges), lam) for v in bm.verts}
            for v, c in new.items():
                v.co = c
taubin(bm, 8)
for _ in range(60):
    new = {v: v.co.lerp(sum((e.other_vert(v).co for e in v.link_edges), Vector()) / len(v.link_edges), .6 * w) for v, w in rw.items() if w > 0}
    for v, c in new.items():
        v.co = c
figure = bm_to_obj("figure", bm); bm.free()
decimate(figure, 5200)
for p in figure.data.polygons:
    p.use_smooth = True

# ---------------------------------------------------------------- vessels
def nodes_and_routes():
    N, art, ven = {}, [], []
    N["heart"] = trunk(.022, 1.268, .40)
    N["asc"] = trunk(.000, 1.318, .42)
    N["arch_r"] = trunk(-.004, 1.352, .47)
    N["arch_l"] = trunk(.014, 1.356, .55)
    N["hep"] = trunk(.012, 1.150, .60)
    N["bif"] = trunk(.000, 1.020, .50)
    N["liver"] = trunk(-.080, 1.150, .42)
    N["brain"] = trunk(0.0, 1.632, .52, -.035)
    N["lung_r"] = trunk(-.085, 1.300, .55)
    N["lung_l"] = trunk(.092, 1.300, .55)
    N["brachioceph"] = trunk(-.026, 1.386, .45)
    N["svc_top"] = trunk(-.026, 1.350, .38)
    N["ivc_hep"] = trunk(-.024, 1.165, .55)
    N["bif_v"] = trunk(-.016, 1.012, .55)
    art.append(("aorta", [N["heart"], N["asc"], N["arch_r"], N["arch_l"], trunk(.020, 1.325, .70), trunk(.018, 1.240, .68),
                          N["hep"], trunk(.008, 1.085, .55), N["bif"]]))
    art.append(("hepatic_artery", [N["hep"], trunk(-.022, 1.142, .46), trunk(-.055, 1.146, .43), N["liver"]]))
    art.append(("pulmonary_artery_L", [N["heart"], trunk(.038, 1.305, .46), N["lung_l"]]))
    art.append(("pulmonary_artery_R", [N["heart"], trunk(-.030, 1.300, .50), N["lung_r"]]))
    art.append(("brachiocephalic_artery", [N["arch_r"], N["brachioceph"]]))
    ven.append(("superior_vena_cava", [N["svc_top"], trunk(-.022, 1.310, .42), N["heart"]]))
    ven.append(("hepatic_vein", [N["liver"], trunk(-.050, 1.165, .50), N["ivc_hep"]]))
    ven.append(("inferior_vena_cava", [N["bif_v"], trunk(-.022, 1.090, .57), N["ivc_hep"], trunk(-.012, 1.215, .45), N["heart"]]))
    ven.append(("pulmonary_vein_L", [N["lung_l"], trunk(.050, 1.280, .52), N["heart"]]))
    ven.append(("pulmonary_vein_R", [N["lung_r"], trunk(-.040, 1.275, .52), N["heart"]]))
    for s, sg in (("L", 1), ("R", -1)):
        A = arm_pts(s); ua, fa, ha, mx = A["ua"], A["fa"], A["ha"], A["mix"]
        med, fr = A["medial"], A["front"]
        root = N["arch_l"] if s == "L" else N["brachioceph"]
        N["axilla" + s] = trunk(sg * .150, 1.355, .50, .0)
        N["cubital" + s] = ua(.97, mx(1, .15), .50)
        N["palm" + s] = ha(.45, mx(1, 0), .30)
        car = [root, trunk(sg * .022, 1.425, .42), trunk(sg * .030, 1.485, .55, -.03), trunk(sg * .030, 1.545, .55, -.03),
               trunk(sg * .020, 1.590, .48, -.035), N["brain"]]
        art.append(("carotid_" + s, car))
        art.append(("subclavian_" + s, [root, trunk(sg * .055, 1.395, .46), trunk(sg * .105, 1.395, .48, .0), N["axilla" + s]]))
        art.append(("brachial_" + s, [N["axilla" + s], ua(.18, med, .50), ua(.45, med * .9 + fr * .3, .55),
                                       ua(.72, med * .7 + fr * .6, .52), N["cubital" + s]]))
        art.append(("radial_" + s, [N["cubital" + s], fa(.20, mx(.8, .5), .45), fa(.45, mx(.75, .65), .52),
                                     fa(.70, mx(.75, .65), .58), fa(.97, mx(.75, .65), .55), N["palm" + s]]))
        art.append(("ulnar_" + s, [N["cubital" + s], fa(.20, mx(.6, -.5), .45), fa(.50, mx(.65, -.7), .52),
                                    fa(.97, mx(.7, -.65), .55), N["palm" + s]]))
        # veins
        N["axv" + s] = trunk(sg * .148, 1.340, .42, .0)
        N["junc" + s] = trunk(sg * .036, 1.385, .36)
        N["cubv" + s] = ua(.95, mx(1, .12), .72)
        ven.append(("jugular_" + s, [N["brain"], trunk(sg * .040, 1.590, .62, -.035), trunk(sg * .045, 1.535, .55, -.03),
                                     trunk(sg * .043, 1.470, .44, -.025), N["junc" + s]]))
        ven.append(("brachiocephalic_vein_" + s, [N["junc" + s], N["svc_top"]]))
        ven.append(("subclavian_vein_" + s, [N["axv" + s], trunk(sg * .100, 1.385, .40, .0), N["junc" + s]]))
        fore = [fa(t, mx(1.0, r), .84) for t, r in ((.93, .30), (.80, .22), (.60, .10), (.42, .05), (.22, .15))]
        ven.append(("median_vein_" + s, [N["palm" + s]] + fore + [N["cubv" + s]]))
        ven.append(("basilic_vein_" + s, [N["cubv" + s], ua(.70, med, .68), ua(.40, med, .66), ua(.15, med, .55), N["axv" + s]]))
        ceph_start = fa(.95, mx(-.2, 1.0), .72)
        ven.append(("cephalic_vein_" + s, [N["palm" + s], ceph_start, fa(.60, mx(.2, 1.0), .72), fa(.25, mx(.5, .8), .70),
                                           ua(.90, fr - med * .3, .70), ua(.50, fr - med * .5, .66), ua(.15, fr - med * .4, .60), N["axv" + s]]))
        # legs
        hip, kn, an, toe = (S(*mir(LEG[k], s)) for k in ("hip", "kn", "an", "toe"))
        th = lambda t, d, f: limb(hip, kn, t, d, f)
        sh = lambda t, d, f: limb(kn, an, t, d, f)
        lm, lf, lb = np.array([-sg, 0, 0.]), np.array([0, -1., 0]), np.array([0, 1., 0])
        N["ing" + s] = trunk(sg * .082, .880, .26)
        N["ingv" + s] = trunk(sg * .064, .874, .30)
        N["pop" + s] = th(.97, lb, .45)
        N["popv" + s] = th(.97, lb + lm * .5, .55)
        ankle = sh(.95, lm * .7 + lb * .7, .55)
        sole = an + (toe - an) * .55
        sole = np.array([sole[0], sole[1], .028])
        art.append(("iliac_" + s, [N["bif"], trunk(sg * .040, .975, .50), trunk(sg * .070, .925, .36), N["ing" + s]]))
        art.append(("femoral_" + s, [N["ing" + s], trunk(sg * .086, .800, .34), th(.45, lm + lf * .3, .42),
                                      th(.72, lm * .8 + lb * .4, .45), N["pop" + s]]))
        art.append(("tibial_" + s, [N["pop" + s], sh(.18, lb, .35), sh(.45, lb + lm * .5, .40), sh(.75, lb + lm * .8, .45), ankle, sole]))
        ven.append(("iliac_vein_" + s, [N["ingv" + s], trunk(sg * .050, .945, .42), N["bif_v"]]))
        ven.append(("femoral_vein_" + s, [N["popv" + s], th(.72, lm * .8 + lb * .6, .55), th(.45, lm + lf * .1, .56),
                                           trunk(sg * .068, .798, .40), N["ingv" + s]]))
        ven.append(("tibial_vein_" + s, [sole, sh(.95, lm + lb * .4, .68), sh(.60, lb + lm * .9, .55), sh(.25, lb + lm * .3, .52), N["popv" + s]]))
        ven.append(("saphenous_vein_" + s, [sole, sh(.92, lm + lf * .4, .72), sh(.55, lm, .72), sh(.15, lm, .74),
                                            th(.80, lm, .76), th(.45, lm + lf * .4, .72), N["ingv" + s]]))
    return N, art, ven

N, arteries, veins = nodes_and_routes()
bvh_fig = bvh_of(figure)
bvh_full = bvh_body

def inside(bvh, p):
    votes = 0
    for d in ((.577, .577, .577), (-.8, .36, -.48), (.1, -.99, .07)):
        o, d = Vector(p), Vector(d).normalized()
        n = 0
        for _ in range(64):
            loc = bvh.ray_cast(o, d)[0]
            if loc is None:
                break
            n += 1
            o = loc + d * 2e-5
        votes += n % 2
    return votes >= 2

def depth_ok(p, m):
    return all(inside(b, p) and b.find_nearest(Vector(p))[3] >= m for b in (bvh_full, bvh_fig))

pushed = []
def settle(p, label, m=.0025):
    """Move a posed point inward until it is inside both the body and the map figure."""
    p = np.array(p, float)
    start = p.copy()
    for _ in range(40):
        if depth_ok(p, m):
            break
        for b in (bvh_full, bvh_fig):
            loc, n, _, dist = b.find_nearest(Vector(p))
            if not inside(b, p) or dist < m:
                p = np.array(loc - n * (m + .0008))
    d = float(np.linalg.norm(p - start))
    if d > .001:
        pushed.append((label, round(d * 1000, 1)))
    assert depth_ok(p, m * .6), ("could not bring vessel point inside", label, p)
    return p

cache = {}
def posed(p, label):
    key = tuple(np.round(p, 6))
    if key not in cache:
        cache[key] = settle(deform([p], weights_at([p], 8))[0], label)
    return cache[key]

def route(name, pts):
    # densify in rest space first, so a polyline follows a twisted limb, then pose and settle every point
    dense = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        n = max(1, int(np.linalg.norm(b - a) / .05) + 1)
        dense += [a + (b - a) * i / n for i in range(1, n + 1)]
    out = [posed(p, name) for p in dense]
    for _ in range(3):  # segments must stay inside too
        fixed = [out[0]]
        for a, b in zip(out, out[1:]):
            bad = [t for t in (.2, .4, .5, .6, .8) if not inside(bvh_full, a + (b - a) * t) or not inside(bvh_fig, a + (b - a) * t)]
            if bad:
                fixed.append(settle(a + (b - a) * bad[len(bad) // 2], name + " midpoint"))
            fixed.append(b)
        out = fixed
    return out

art_out = [(n, route(n, p)) for n, p in arteries]
ven_out = [(n, route(n, p)) for n, p in veins]

# bite point: on the skin of the posed inner left forearm
bvh_skin = bvh_of(skin)
bite_guess = deform([bite_rest], weights_at([bite_rest], 4))[0]
ahead = deform([bite_rest + bite_n_rest * .02], weights_at([bite_rest], 4))[0]
dirn = (ahead - bite_guess) / np.linalg.norm(ahead - bite_guess)
h, hn = hit(bvh_skin, bite_guess + dirn * .03, -dirn, .1)
assert h is not None, "bite ray missed the skin"
loc, fn, fi, _ = bvh_skin.find_nearest(Vector(h))
bite = np.array(loc)
ns = [skin.data.polygons[i].normal for (_, _, i, d) in bvh_skin.find_nearest_range(Vector(h), .012)]
bn = np.array(sum(ns, Vector()).normalized())
if bn @ dirn < 0:
    bn = -bn

# ---------------------------------------------------------------- final placement: feet on y=0, crown at 1.75 m
# stature = crown of the posed body (the exported skin has no scalp under the hair)
zmin = min(min(v.co.z for v in o.data.vertices) for o in (skin, figure))
zmax = float(B[:, 2].max())
kf = HEIGHT / (zmax - zmin)
T = lambda p: (np.asarray(p, float) - [0, 0, zmin]) * kf
for o in (skin, shirt, shorts, hair, eyes, figure):
    co = np.array([v.co for v in o.data.vertices], float)
    co = T(co)
    o.data.vertices.foreach_set("co", co.ravel())
    o.data.update()

def gl(p):
    q = T(p)
    return [round(float(q[0]), 4), round(float(q[2]), 4), round(float(-q[1]), 4)]

def gld(v):
    return [round(float(v[0]), 4), round(float(v[2]), 4), round(float(-v[1]), 4)]

def posedN(k):
    return posed(N[k], "organ " + k)

skin_organ = settle(bite - bn * .004, "organ skin")
vessels = {
    "axes": "glTF / three.js: metres, y up, the figure faces +Z, the character's left is +X, origin on the floor between the feet",
    "heart": gl(posedN("heart")),
    "bite": gl(bite),
    "biteNormal": gld(bn),
    "organs": {"skin": gl(skin_organ), "lungs": gl(posedN("lung_r")), "liver": gl(posedN("liver")),
               "brain": gl(posedN("brain")), "heart": gl(posedN("heart"))},
    "lungs_both": [gl(posedN("lung_r")), gl(posedN("lung_l"))],
    "arteries": [{"name": n, "points": [gl(p) for p in pts]} for n, pts in art_out],
    "veins": [{"name": n, "points": [gl(p) for p in pts]} for n, pts in ven_out],
}
with open(os.path.join(OUT, "vessels.json"), "w") as fh:
    json.dump(vessels, fh, indent=1)
print("vessel points pushed inward >1 mm:", len(pushed), sorted(pushed, key=lambda t: -t[1])[:12])
bite_vein = min(seg_dist(T(bite), [T(p) for p in pts]) for n, pts in ven_out if n == "median_vein_L")
print("bite", vessels["bite"], "normal", vessels["biteNormal"], "distance bite->median vein mm", round(bite_vein * 1000, 1))

# ---------------------------------------------------------------- materials and export
def material(name, rough, factor=None, spec=.35):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Specular IOR Level"].default_value = spec
    att = nt.nodes.new("ShaderNodeVertexColor"); att.layer_name = "Color"
    if factor is None:
        nt.links.new(att.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        mx = nt.nodes.new("ShaderNodeMix"); mx.data_type = "RGBA"; mx.blend_type = "MULTIPLY"
        mx.inputs[0].default_value = 1.0
        nt.links.new(att.outputs["Color"], mx.inputs[6])
        mx.inputs[7].default_value = (*lin(factor), 1)
        nt.links.new(mx.outputs[2], bsdf.inputs["Base Color"])
    m.use_backface_culling = False
    return m

mats = {"skin": material("skin", .52), "shirt": material("shirt", .92, (74, 112, 142), .15),
        "shorts": material("shorts", .9, (72, 68, 62), .15), "hair": material("hair", .72, None, .18),
        "eyes": material("eyes", .12, None, .5)}
for o in (skin, shirt, shorts, hair, eyes):
    o.data.materials.clear()
    o.data.materials.append(mats[o.name])
    o.data.name = o.name
fm = bpy.data.materials.new("figure"); fm.use_nodes = True
next(n for n in fm.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs["Base Color"].default_value = (.25, .5, .8, 1)
figure.data.materials.clear(); figure.data.materials.append(fm); figure.data.name = "figure"

def tris(o):
    return sum(len(p.vertices) - 2 for p in o.data.polygons)

def export(path, objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True,
                              export_apply=True, export_texcoords=False, export_normals=True,
                              export_animations=False, export_skins=False, export_morph=False,
                              export_vertex_color="MATERIAL")

bpy.data.objects.remove(rig)
export(os.path.join(OUT, "human.glb"), [skin, shirt, shorts, hair, eyes])
export(os.path.join(OUT, "figure.glb"), [figure])
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "human.blend"), compress=True)
counts = {o.name: tris(o) for o in (skin, shirt, shorts, hair, eyes, figure)}
print("TRIS", counts, "human total", sum(v for k, v in counts.items() if k != "figure"))
