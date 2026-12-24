"""The six playable diseases. Each is one skinned mesh with the same 20 bones, so one animator drives all.

Every bone points straight up. That makes each bone's local axes equal the world axes after export,
so the client can swing a leg with plain x/y/z rotations.
Grey parts take the player's tint. Pure magenta marks the window that shows how much health is left.
"""
import math
import random

import bpy
from kit import *  # noqa: F403

PIVOTS = {
    "root": (0, 0, 0.62), "abdomen": (0, -0.12, 0.66), "thorax": (0, 0.05, 0.72), "head": (0, 0.1, 1.2),
    "antL": (-0.12, 0.3, 1.48), "antR": (0.12, 0.3, 1.48), "tailA": (0, -0.36, 0.7), "tailB": (0, -0.95, 0.62),
    "armLa": (-0.27, 0.16, 1.06), "armLb": (-0.52, 0.34, 0.92), "armRa": (0.27, 0.16, 1.06), "armRb": (0.52, 0.34, 0.92),
    "leg1La": (-0.2, 0.14, 0.62), "leg1Lb": (-0.6, 0.34, 0.74), "leg1Ra": (0.2, 0.14, 0.62), "leg1Rb": (0.6, 0.34, 0.74),
    "leg2La": (-0.2, -0.16, 0.62), "leg2Lb": (-0.6, -0.4, 0.78), "leg2Ra": (0.2, -0.16, 0.62), "leg2Rb": (0.6, -0.4, 0.78),
}
PARENT = {
    "abdomen": "root", "thorax": "root", "head": "thorax", "antL": "head", "antR": "head", "tailA": "root", "tailB": "tailA",
    "armLa": "thorax", "armLb": "armLa", "armRa": "thorax", "armRb": "armRa", "leg1La": "root", "leg1Lb": "leg1La",
    "leg1Ra": "root", "leg1Rb": "leg1Ra", "leg2La": "root", "leg2Lb": "leg2La", "leg2Ra": "root", "leg2Rb": "leg2Ra",
}
HAND = (0.6, 0.72, 0.86)
FEET = {"leg1L": (-0.8, 0.5, 0.02), "leg1R": (0.8, 0.5, 0.02), "leg2L": (-0.86, -0.66, 0.02), "leg2R": (0.86, -0.66, 0.02)}

LIGHT, MID, DEEP = hexc("#ececec"), hexc("#bdbdbd"), hexc("#707070")
INK, WHITE, TOOTH, MAW = hexc("#120616"), hexc("#fffbea"), hexc("#fff6d8"), hexc("#3a0820")


def shell(co, no):
    return mix(MID, LIGHT, step(-0.4, 0.8, no.z))


def limb(a, b, r0, r1, bulge=0.15, segs=9, tone=shell):
    a, b = Vector(a), Vector(b)
    ts = (0, 0.12, 0.4, 0.75, 0.93, 1.0)
    k = [0.7, 1.0, 1 + bulge, 0.95, 1.05, 0.6]
    return paint(tube([a.lerp(b, t) for t in ts], [(r0 + (r1 - r0) * t) * f for t, f in zip(ts, k)], segs), tone)


def evil_eye(x, y, z, r, sx, look=(0.0, 1.0, -0.05), slant=0.6, lid=None):
    """White eye, slit pupil, and a lid cut low toward the nose, which is all a scowl is."""
    c, look = Vector((x, y, z)), Vector(look).normalized()
    slit = ball((0, 0, 0), (r * 0.3, r * 0.3, r * 0.6), 2)
    move(slit, c + look * r * 0.8)
    parts = [paint(ball(c, r, 3), WHITE), paint(slit, INK), paint(ball(c + look * r * 1.02 + Vector((r * 0.16, 0, r * 0.26)), r * 0.13, 1), WHITE)]
    brow = ball(c, r * 1.13, 3)
    for v in brow.data.vertices:
        d = (v.co - c).normalized()
        if d.z < 0.3 + slant * d.x * sx and d.dot(look) > -0.2:
            v.co = c + d * r * 0.8
    parts.append(paint(brow, lid or DEEP))
    return parts


def grin(y, z, w, bend=0.11, r=0.05, teeth=6, depth=0.0):
    """A dark curved mouth with pointed teeth, wrapped round the front of a body."""
    pts = []
    for i in range(9):
        t = i / 4 - 1
        pts.append((w * t, y - depth * t * t, z + bend * t * t))
    parts = [paint(tube(pts, [r * 0.4] + [r] * 7 + [r * 0.4], 8), MAW)]
    for i in range(teeth):
        t = (i + 0.5) / teeth * 2 - 1
        x, yy, zz = w * t * 0.86, y - depth * t * t + r * 0.7, z + bend * t * t * 0.8
        parts.append(paint(tube([(x, yy, zz + r * 0.75), (x, yy + 0.01, zz - r * 0.7)], [r * 0.5, r * 0.05], 5), TOOTH))
    return parts


class Germ:
    def __init__(self, name):
        self.name = name
        self.parts = {}

    def add(self, bone, *obs):
        self.parts.setdefault(bone, []).extend(obs)

    def legs(self, r0, r1, foot=None, tone=shell, bulge=0.15):
        for leg, f in FEET.items():
            a, b = PIVOTS[leg + "a"], PIVOTS[leg + "b"]
            self.add(leg + "a", limb(a, b, r0, r0 * 0.9, bulge, tone=tone))
            self.add(leg + "b", limb(b, f, r0 * 0.9, r1, bulge * 0.5, tone=tone))
            if foot:
                self.add(leg + "b", *foot(Vector(f)))

    def arms(self, r0, r1, hand=None, tone=shell, bulge=0.15):
        for side, sx in (("L", -1), ("R", 1)):
            a, b = PIVOTS[f"arm{side}a"], PIVOTS[f"arm{side}b"]
            h = Vector((HAND[0] * sx, HAND[1], HAND[2]))
            self.add(f"arm{side}a", limb(a, b, r0, r0 * 0.95, bulge, tone=tone))
            self.add(f"arm{side}b", limb(b, h, r0 * 0.95, r1, bulge * 0.5, tone=tone))
            if hand:
                self.add(f"arm{side}b", *hand(h, sx))

    def finish(self):
        arm = bpy.data.armatures.new(self.name + "_rig")
        rig = bpy.data.objects.new(self.name + "_rig", arm)
        bpy.context.scene.collection.objects.link(rig)
        bpy.context.view_layer.objects.active = rig
        bpy.ops.object.mode_set(mode="EDIT")
        for n, p in PIVOTS.items():
            b = arm.edit_bones.new(n)
            b.head = p
            b.tail = (p[0], p[1], p[2] + 0.1)
            b.roll = 0
        for n, p in PARENT.items():
            arm.edit_bones[n].parent = arm.edit_bones[p]
        bpy.ops.object.mode_set(mode="OBJECT")
        ranges, obs, at = [], [], 0
        for bone, parts in self.parts.items():
            count = sum(len(o.data.vertices) for o in parts)
            ranges.append((bone, at, at + count))
            at += count
            obs += parts
        ob = join(obs, self.name)
        for bone, i0, i1 in ranges:
            ob.vertex_groups.new(name=bone).add(list(range(i0, i1)), 1.0, "REPLACE")
        thin(ob, 4400)
        smooth(ob)
        shade(ob, 0.5, 0.5, ground=False)
        ob.parent = rig
        ob.modifiers.new("rig", "ARMATURE").object = rig
        return ob


def window(ob, inside, tone=shell):
    return paint(ob, lambda p, no: KEY_BLOOD if inside(p, no) else tone(p, no))


def fingers(h, sx, r=0.05, n=3, length=0.15, tone=DEEP):
    out = []
    for i in range(n):
        a = (i - (n - 1) / 2) * 0.55
        d = Vector((math.sin(a) - sx * 0.25, math.cos(a), 0.12)).normalized()
        out.append(paint(tube([h, h + d * length * 0.6, h + d * length + Vector((0, 0, -0.04))], [r, r * 0.85, r * 0.3], 6), tone))
    return out


def virus():
    g = Germ("virus")
    c = Vector((0, 0, 0.98))
    body = ball(c, 0.5, 4)
    push(body, lambda p, no: 0.018 * nz(p, 7, 2))
    thin(body, 1500)
    g.add("thorax", window(body, lambda p, no: p.y < -0.14 and abs(p.x) < 0.36 and abs(p.z - c.z) < 0.34))
    # Spike proteins: a stalk with a three-lobed crown, spread evenly by the golden angle.
    crown, stalk = hexc("#c4163e"), hexc("#6a0f3a")
    n = 34
    for i in range(n):
        z = 1 - 2 * (i + 0.5) / n
        a = i * 2.39996
        d = Vector((math.sqrt(1 - z * z) * math.cos(a), math.sqrt(1 - z * z) * math.sin(a), z))
        face = d.y > 0.5 and -0.45 < d.z < 0.55
        rear = d.y < -0.35 and abs(d.x) < 0.7 and abs(d.z) < 0.6
        if face or rear or d.z < -0.75:
            continue
        side = d.cross(Vector((0.3, 0.2, 1))).normalized()
        up = d.cross(side)
        parts = [paint(tube([c + d * 0.47, c + d * 0.62], [0.035, 0.03], 5), stalk)]
        for k in range(3):
            o = (side * math.cos(k * 2.094) + up * math.sin(k * 2.094)) * 0.042
            parts.append(paint(ball(c + d * 0.66 + o, 0.05, 1), crown))
        g.add("thorax", *parts)
    for sx in (-1, 1):
        g.add("thorax", *evil_eye(sx * 0.17, 0.4, 1.1, 0.14, sx, (sx * 0.12, 1, 0)))
    g.add("thorax", *grin(0.49, 0.83, 0.2, 0.07, 0.05, 6, 0.08))
    foot = lambda f: [paint(ball(f + Vector((0, 0, 0.05)), (0.1, 0.1, 0.06), 2), crown)]  # noqa: E731
    g.legs(0.055, 0.045, foot, lambda p, no: stalk * 1.6)
    g.arms(0.05, 0.045, lambda h, sx: [paint(ball(h, 0.085, 2), crown), *fingers(h, sx, 0.035, 3, 0.15, crown)], lambda p, no: stalk * 1.6)
    return g.finish()


def bacterium():
    g = Germ("bacterium")
    a, b = Vector((0, -0.36, 0.72)), Vector((0, 0.14, 1.36))
    pts, rad = [], []
    for i in range(15):
        t = i / 14
        pts.append(a.lerp(b, t) + Vector((0, 0, 0)))
        rad.append(0.4 * math.sqrt(max(0.02, 1 - (abs(t - 0.5) * 2) ** 5)) * (0.94 if abs(t - 0.5) < 0.06 else 1))
    pts = [a + (a - b) * 0.3] + pts + [b + (b - a) * 0.3]
    rad = [0.04] + rad + [0.04]
    body = tube(pts, rad, 20)
    modify(body, "SUBSURF", levels=1, render_levels=1)
    axis = (b - a).normalized()
    g.add("thorax", window(body, lambda p, no: no.y < -0.1 and abs(p.x) < 0.3 and 0.08 < (p - a).dot(axis) < 0.72))
    rnd = random.Random(4)
    for _ in range(46):
        t, w = rnd.random(), rnd.uniform(0, TAU)
        side = axis.cross(Vector((1, 0, 0))).normalized()
        d = Vector((1, 0, 0)) * math.cos(w) + side * math.sin(w)
        p = a.lerp(b, t) + d * 0.38
        if d.y > 0.4 and t > 0.45:
            continue
        g.add("thorax", paint(tube([p, p + d * 0.1, p + d * 0.2 + Vector((0, 0, -0.03))], [0.02, 0.015, 0.004], 4), DEEP))
    for sx in (-1, 1):
        g.add("thorax", *evil_eye(sx * 0.18, 0.42, 1.36, 0.125, sx, (sx * 0.1, 1, 0.05)))
    g.add("thorax", *grin(0.5, 1.12, 0.21, 0.06, 0.055, 5, 0.1))
    # Three flagella trail behind and whip.
    for k in range(3):
        ph = k * 2.1
        wave = lambda y, ph=ph: Vector((0.13 * math.sin(y * 7 + ph) + (ph - 2.1) * 0.05, -y, 0.7 + 0.11 * math.cos(y * 7 + ph) - 0.05 * y))  # noqa: E731
        g.add("tailA", paint(tube([wave(0.42 + i * 0.075) for i in range(9)], [0.036] * 9, 5), DEEP))
        g.add("tailB", paint(tube([wave(1.0 + i * 0.09) for i in range(12)], [0.034 - i * 0.0024 for i in range(12)], 5), DEEP))
    g.legs(0.115, 0.09, lambda f: [paint(ball(f + Vector((0, 0.03, 0.05)), (0.12, 0.15, 0.07), 2), DEEP)], bulge=0.3)
    g.arms(0.095, 0.085, lambda h, sx: [paint(ball(h, 0.1, 2), DEEP), *fingers(h, sx)], bulge=0.3)
    return g.finish()


def fungus():
    g = Germ("fungus")
    trunk = lathe([(0.05, 0.42), (0.36, 0.46), (0.4, 0.66), (0.34, 0.92), (0.26, 1.12), (0.24, 1.24), (0.05, 1.28)], 20, wobble=0.12, seed=3)
    modify(trunk, "SUBSURF", levels=1, render_levels=1)
    g.add("thorax", window(trunk, lambda p, no: no.y < -0.05 and abs(p.x) < 0.27 and 0.52 < p.z < 1.1))
    # The spore head: a dome with chains of beads bursting out of it, like Aspergillus.
    g.add("head", paint(ball((0, 0.02, 1.42), (0.33, 0.33, 0.27), 3), shell))
    bead = [hexc("#2c5a3c"), hexc("#4f8f4a"), hexc("#a8cf5a"), hexc("#e6f0a0")]
    for i in range(30):
        z = 1 - 1.25 * (i + 0.5) / 30
        a = i * 2.39996
        d = Vector((math.sqrt(1 - z * z) * math.cos(a), math.sqrt(1 - z * z) * math.sin(a), z))
        if d.y > 0.45 and d.z < 0.6:
            continue
        for k in range(4):
            g.add("head", paint(ball(Vector((0, 0.02, 1.42)) + Vector((d.x * 0.33, d.y * 0.33, d.z * 0.27)) + d * (0.05 + k * 0.085), 0.058 - k * 0.006, 1), bead[k]))
    for sx in (-1, 1):
        g.add("head", *evil_eye(sx * 0.15, 0.3, 1.42, 0.12, sx, (sx * 0.1, 1, -0.05)))
    g.add("thorax", *grin(0.3, 1.04, 0.15, 0.05, 0.045, 4, 0.06))
    rnd = random.Random(2)

    def root(f):
        out = []
        for i in range(4):
            a = rnd.uniform(0, TAU)
            out.append(paint(tube([f + Vector((0, 0, 0.09)), f + Vector((math.cos(a) * 0.14, math.sin(a) * 0.14, 0.05)), f + Vector((math.cos(a) * 0.3, math.sin(a) * 0.3, 0.02))], [0.05, 0.035, 0.008], 5), DEEP))
        return out

    g.legs(0.13, 0.085, root, bulge=0.05)
    g.arms(0.09, 0.07, lambda h, sx: fingers(h, sx, 0.045, 4, 0.2), bulge=0.05)
    return g.finish()


def amoeba():
    g = Germ("amoeba")
    blob = melt([ball((0, -0.2, 0.74), (0.6, 0.62, 0.44)), ball((0, 0.12, 0.98), (0.42, 0.4, 0.42)), ball((-0.42, -0.35, 0.6), 0.27, 2), ball((0.46, -0.2, 0.62), 0.25, 2), ball((0.1, -0.72, 0.6), 0.26, 2), ball((-0.18, 0.1, 1.38), 0.2, 2)], 0.055, smooth=10, faces=1700)
    g.add("thorax", window(blob, lambda p, no: p.y < -0.22 and p.z > 0.5 and abs(p.x) < 0.42))
    # What it ate: a nucleus and a few unlucky things, showing through the skin.
    for c, r, col in (((0.24, 0.02, 1.27), 0.14, "#5a2a8a"), ((-0.36, -0.1, 1.02), 0.09, "#d8542a"), ((0.42, -0.08, 0.92), 0.075, "#2a8a6a"), ((-0.5, -0.28, 0.74), 0.07, "#c8a02a")):
        g.add("thorax", paint(ball(c, r, 2), hexc(col)))
    g.add("thorax", *evil_eye(-0.16, 0.46, 1.1, 0.15, -1, (-0.05, 1, 0)), *evil_eye(0.19, 0.44, 1.02, 0.115, 1, (0.1, 1, 0)))
    g.add("thorax", *grin(0.5, 0.78, 0.24, 0.08, 0.06, 5, 0.12))
    flop = lambda f: [paint(ball(f + Vector((0, 0, 0.04)), (0.2, 0.21, 0.08), 2), shell)]  # noqa: E731
    g.legs(0.2, 0.14, flop, bulge=0.2)
    g.arms(0.15, 0.12, lambda h, sx: [paint(ball(h, (0.14, 0.16, 0.13), 2), shell), *fingers(h, sx, 0.07, 3, 0.17, MID)], bulge=0.2)
    return g.finish()


def parasite():
    """A trypanosome: a flat ribbon with a frilled fin and a whip at the front, reared up like a cobra."""
    g = Germ("parasite")
    spine = [Vector(p) for p in ((0, 0.24, 1.55), (0, 0.27, 1.4), (0, 0.2, 1.16), (0, 0.04, 0.92), (0, -0.1, 0.66), (0, -0.22, 0.4), (0, -0.4, 0.22))]
    body = tube([spine[0] + Vector((0, 0.02, 0.1)), *spine], [0.05, 0.2, 0.26, 0.27, 0.27, 0.28, 0.27, 0.24], 16)
    modify(body, "SUBSURF", levels=1, render_levels=1)
    g.add("thorax", window(body, lambda p, no: no.y < -0.05 and 0.42 < p.z < 1.24 and abs(no.x) < 0.95))
    tail = [Vector((0.1 * math.sin(i * 0.9), -0.36 - i * 0.12, 0.2 - 0.008 * i)) for i in range(6)]
    g.add("tailA", paint(tube(tail, [0.24, 0.235, 0.225, 0.21, 0.19, 0.17], 12), shell))
    tip = [Vector((0.1 * math.sin(4.5 + i * 0.8), -0.95 - i * 0.13, 0.16 - 0.01 * i)) for i in range(8)]
    g.add("tailB", paint(tube(tip, [0.17, 0.16, 0.14, 0.12, 0.09, 0.06, 0.035, 0.01], 10), shell))
    # The undulating membrane, a frill down the back.
    bm = bmesh.new()
    rows = []
    for i in range(27):
        t = i / 26 * (len(spine) - 1)
        k = min(int(t), len(spine) - 2)
        p = spine[k].lerp(spine[k + 1], t - k)
        out = Vector((0.13 * math.sin(i * 1.05), -0.2 - 0.16 * math.sin(i / 26 * math.pi), 0.06))
        rows.append([bm.verts.new(p + Vector((0.02, -0.16, 0))), bm.verts.new(p + out), bm.verts.new(p + Vector((-0.02, -0.16, 0)))])
    for r0, r1 in zip(rows, rows[1:]):
        bm.faces.new((r0[0], r0[1], r1[1], r1[0]))
        bm.faces.new((r0[1], r0[2], r1[2], r1[1]))
    frill = hexc("#7a2ad0")
    left = move(from_bm(bm, "frill"), (-0.13, 0, 0))
    for fin in (left, move(copy(left), (0.26, 0, 0))):
        g.add("thorax", paint(fin, lambda p, no: mix(frill, hexc("#ff9adf"), step(0.2, 0.42, -(p.y - 0.1)))))
    whip = [Vector((0.12 * math.sin(i * 0.8), 0.3 + 0.06 * i, 1.64 + 0.09 * i - 0.007 * i * i)) for i in range(11)]
    g.add("antR", paint(tube(whip, [0.045 - i * 0.0036 for i in range(11)], 6), frill))
    for sx in (-1, 1):
        g.add("head", *evil_eye(sx * 0.16, 0.38, 1.42, 0.12, sx, (sx * 0.25, 1, 0)))
    g.add("head", *grin(0.45, 1.22, 0.13, 0.05, 0.045, 4, 0.07))
    g.arms(0.075, 0.06, lambda h, sx: fingers(h, sx, 0.04, 3, 0.18), bulge=0.1)
    return g.finish()


def prion():
    """A misfolded protein, drawn the way chemists draw one: a coiled ribbon and flat arrows, badly tangled."""
    g = Germ("prion")
    coil = []
    for i in range(74):
        t = i / 73
        a = t * TAU * 3.6
        r = 0.36 + 0.07 * math.sin(t * 9)
        coil.append(Vector((math.cos(a) * r, math.sin(a) * r, 0.52 + t * 1.0 + 0.04 * math.sin(a * 2))))
    ribbon = tube(coil, 0.1, 8, flat=0.45)
    g.add("thorax", paint(ribbon, lambda p, no: mix(MID, LIGHT, step(-0.2, 0.7, no.z))))
    core = melt([ball((0, 0, 0.8), 0.24, 3), ball((0.04, 0, 1.12), 0.23, 3)], 0.05, smooth=4, faces=500)
    g.add("thorax", window(core, lambda p, no: True))

    def arrow(a, b, w, col):
        """A beta strand: flat, with a wide arrowhead."""
        a, b = Vector(a), Vector(b)
        d = (b - a).normalized()
        side = d.cross(Vector((0.2, 0.1, 1))).normalized()
        nrm = side.cross(d) * 0.035
        neck = a.lerp(b, 0.62)
        bm = bmesh.new()
        ring = [a - side * w, a + side * w, neck + side * w, neck + side * w * 2.1, b, neck - side * w * 2.1, neck - side * w]
        top, bot = [bm.verts.new(p + nrm) for p in ring], [bm.verts.new(p - nrm) for p in ring]
        for tri in ((0, 1, 2, 6), (6, 2, 3, 4, 5)):
            bm.faces.new([top[i] for i in tri])
            bm.faces.new([bot[i] for i in reversed(tri)])
        for i in range(7):
            j = (i + 1) % 7
            bm.faces.new((top[i], bot[i], bot[j], top[j]))
        return paint(from_bm(bm, "arrow"), col)

    red, gold = hexc("#d8203a"), hexc("#ffb21f")
    g.add("head", arrow((-0.28, -0.16, 1.4), (0.36, -0.1, 1.86), 0.09, red), arrow((0.3, -0.05, 1.38), (-0.36, -0.2, 1.72), 0.08, gold))
    g.add("abdomen", arrow((0.3, -0.3, 0.8), (-0.42, -0.62, 1.16), 0.09, red))
    g.add("head", *evil_eye(0, 0.36, 1.28, 0.24, 0.9, (0, 1, -0.05), 0.0))
    for sx in (-1, 1):
        g.add("head", paint(tube([(sx * 0.34, 0.42, 1.62), (sx * 0.04, 0.58, 1.46)], [0.045, 0.06], 6), DEEP))
    for leg, f in FEET.items():
        a, b = PIVOTS[leg + "a"], PIVOTS[leg + "b"]
        g.add(leg + "a", limb(a, b, 0.07, 0.07, 0))
        g.add(leg + "b", arrow(b, f, 0.07, gold if "1" in leg else red))
    g.arms(0.06, 0.055, lambda h, sx: fingers(h, sx, 0.045, 3, 0.2, red), bulge=0)
    return g.finish()


def build():
    return [virus(), bacterium(), fungus(), amoeba(), parasite(), prion()]
