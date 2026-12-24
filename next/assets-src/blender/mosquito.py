"""A female Aedes aegypti at true proportions, in millimetres, as named parts the browser poses itself.

    blender -b --factory-startup -P assets-src/blender/mosquito.py [-- out.glb]

Body and proboscis are about 6 mm. Coordinates below are glTF's (x left, y up, z forward), origin in the thorax.
Parts: thorax, head, abdomen, wing (the left one; the right is its mirror), sheath and needle (straight, along +z, bent by
the browser), and every leg segment (along +z from its joint), shared by both sides.

The alpha of the vertex colour says what the surface is: 1 matte scales, 0.9 wet and glossy (eyes), 0.8 silver scales,
below 0.5 wing membrane. The GLB is written here, not by Blender's exporter, to keep that alpha and to stay small
(16-bit colours, 8-bit normals).
"""
import json
import math
import os
import random
import struct
import sys

from mathutils import Vector, noise

TAU = math.tau
random.seed(7)


def srgb(h, a=1.0):
    h = h.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (out[0], out[1], out[2], a)


DARK = srgb("#211915")
BROWN = srgb("#3d2e23")
BELLY = srgb("#5a4a3a")
SILVER = srgb("#e6e2d6", 0.8)
PALE = srgb("#cfc6b2", 0.85)
EYE = srgb("#0c1210", 0.9)
VEIN = srgb("#2c241f", 0.95)
MEMBRANE = srgb("#8d8478", 0.2)
BRISTLE = srgb("#120d0a")


def shade(c, k):
    return (c[0] * k, c[1] * k, c[2] * k, c[3])


def smooth(a, b, v):
    t = max(0.0, min(1.0, (v - a) / (b - a)))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def interp(x, table):
    """Piecewise smooth lookup in [(x, value), ...]."""
    if x <= table[0][0]:
        return table[0][1]
    for (x0, v0), (x1, v1) in zip(table, table[1:]):
        if x <= x1:
            return lerp(v0, v1, smooth(x0, x1, x) * 0.5 + (x - x0) / (x1 - x0) * 0.5)
    return table[-1][1]


class Mesh:
    def __init__(self):
        self.p, self.c, self.f = [], [], []

    def vert(self, p, c):
        self.p.append(Vector(p))
        self.c.append(c)
        return len(self.p) - 1

    def tri(self, a, b, c):
        self.f.append((a, b, c))

    def quad(self, a, b, c, d):
        self.tri(a, b, c)
        self.tri(a, c, d)

    def loft(self, rings, sides, point, colour, caps=True):
        """`rings` are values of s; point(s, a) gives the surface at angle a, colour(s, a) its colour. A repeated s gives a
        hard colour edge."""
        rows = []
        for s, side_of in rings:
            rows.append([self.vert(point(s, k / sides * TAU), colour(side_of, k / sides * TAU)) for k in range(sides)])
        for r0, r1 in zip(rows, rows[1:]):
            for k in range(sides):
                n = (k + 1) % sides
                self.quad(r0[k], r0[n], r1[n], r1[k])
        if caps:
            for row, flip in ((rows[0], True), (rows[-1], False)):
                mid = sum((self.p[i] for i in row), Vector()) / sides
                m = self.vert(mid, self.c[row[0]])
                for k in range(sides):
                    n = (k + 1) % sides
                    self.tri(m, row[n], row[k]) if flip else self.tri(m, row[k], row[n])

    def ball(self, centre, radii, colour, rings=10, sides=16, rot=None):
        c = Vector(centre)

        def point(t, a):
            v = Vector((math.cos(a) * math.sin(t) * radii[0], math.sin(a) * math.sin(t) * radii[1], -math.cos(t) * radii[2]))
            return c + (rot @ v if rot else v)

        ts = [(math.pi * (i + 0.02) / (rings + 0.04), None) for i in range(rings + 1)]
        col = colour if callable(colour) else (lambda *_: colour)
        ts = [(t, t) for t, _ in ts]
        self.loft(ts, sides, point, col)

    def tube(self, pts, radii, colour, sides=6, caps=True):
        """A tube along a polyline. colour(i, angle)."""
        n = len(pts)
        frames = []
        up = Vector((0, 1, 0))
        for i in range(n):
            d = (Vector(pts[min(n - 1, i + 1)]) - Vector(pts[max(0, i - 1)])).normalized()
            ref = up if abs(d.dot(up)) < 0.95 else Vector((1, 0, 0))
            x = ref.cross(d).normalized()
            frames.append((x, d.cross(x)))
        col = colour if callable(colour) else (lambda *_: colour)
        rows = []
        for i in range(n):
            x, y = frames[i]
            rows.append([self.vert(Vector(pts[i]) + (x * math.cos(k / sides * TAU) + y * math.sin(k / sides * TAU)) * radii[i], col(i, k / sides * TAU)) for k in range(sides)])
        for r0, r1 in zip(rows, rows[1:]):
            for k in range(sides):
                m = (k + 1) % sides
                self.quad(r0[k], r0[m], r1[m], r1[k])
        if caps:
            for row, i, flip in ((rows[0], 0, True), (rows[-1], n - 1, False)):
                mid = self.vert(pts[i], col(i, 0))
                for k in range(sides):
                    m = (k + 1) % sides
                    self.tri(mid, row[m], row[k]) if flip else self.tri(mid, row[k], row[m])

    def hair(self, at, direction, length, width, colour):
        """A bristle: one thin triangle, drawn from both sides."""
        d = Vector(direction).normalized()
        side = d.cross(Vector((0.3, 0.9, 0.2))).normalized() * width
        a = self.vert(Vector(at) - side, colour)
        b = self.vert(Vector(at) + side, colour)
        c = self.vert(Vector(at) + d * length, colour)
        self.tri(a, b, c)

    def fleck(self, at, normal, size, colour):
        """One scale lying on the surface."""
        n = Vector(normal).normalized()
        t = n.cross(Vector((0.2, 0.3, 1.0))).normalized()
        u = n.cross(t)
        o = Vector(at) + n * 0.006
        a = random.random() * TAU
        pts = [o + (t * math.cos(a + k * TAU / 3) * (0.6 if k else 1.5) + u * math.sin(a + k * TAU / 3)) * size for k in range(3)]
        self.tri(*[self.vert(p, colour) for p in pts])


def segments(n):
    return [(i / n, i / n) for i in range(n + 1)]


# ------------------------------------------------------------ thorax

TZ0, TZ1 = -0.6, 0.62
TOP = [(0, 0.12), (0.12, 0.34), (0.38, 0.52), (0.62, 0.53), (0.82, 0.38), (1, 0.12)]
BOT = [(0, -0.12), (0.2, -0.34), (0.5, -0.46), (0.8, -0.34), (1, -0.1)]
WID = [(0, 0.12), (0.18, 0.29), (0.5, 0.36), (0.8, 0.3), (1, 0.12)]


def thorax_point(s, a):
    top, bot, w = interp(s, TOP), interp(s, BOT), interp(s, WID)
    mid = (top + bot) / 2
    h = (top - bot) / 2
    cx, sy = math.cos(a), math.sin(a)
    # slightly boxy cross-section: flanks are flat in a real thorax
    x = math.copysign(abs(cx) ** 0.85, cx) * w
    y = mid + math.copysign(abs(sy) ** 0.9, sy) * h
    return Vector((x, y, lerp(TZ0, TZ1, s)))


def thorax_top(x, z):
    """Point and normal on the upper surface."""
    s = (z - TZ0) / (TZ1 - TZ0)
    w = interp(s, WID)
    cx = math.copysign(min(0.999, abs(x / w)) ** (1 / 0.85), x)
    a = math.acos(cx)
    p = thorax_point(s, a)
    da = thorax_point(s, a + 0.02) - thorax_point(s, a - 0.02)
    ds = thorax_point(min(1, s + 0.01), a) - thorax_point(max(0, s - 0.01), a)
    n = ds.cross(da).normalized()
    if n.y < 0:
        n = -n
    return p, n


def scale_colour(p, base, k=0.45):
    n = noise.noise(Vector((p.x * 23, p.y * 23, p.z * 23)))
    return shade(base, 1 + k * n)


def build_thorax():
    m = Mesh()
    m.loft(segments(26), 36, thorax_point, lambda s, a: scale_colour(thorax_point(s, a), BROWN if math.sin(a) < -0.2 else DARK))
    # the little shield behind, and the knobbed stalks that replaced the hind wings
    m.ball((0, 0.2, -0.58), (0.17, 0.07, 0.11), lambda *_: DARK, 6, 14)
    for s in (1, -1):
        m.tube([(s * 0.24, 0.12, -0.42), (s * 0.36, 0.16, -0.52), (s * 0.43, 0.17, -0.6)], [0.018, 0.014, 0.012], BROWN, 5)
        m.ball((s * 0.45, 0.17, -0.62), (0.04, 0.04, 0.045), lambda *_: PALE, 5, 8)

    def ribbon(path, width, colour, lift=0.007, steps=34):
        pts = []
        for i in range(steps + 1):
            t = i / steps
            x, z = interp(t, [(q[0], q[1]) for q in path]), interp(t, [(q[0], q[2]) for q in path])
            pts.append((x, z))
        prev = None
        for i, (x, z) in enumerate(pts):
            x2, z2 = pts[min(steps, i + 1)]
            x1, z1 = pts[max(0, i - 1)]
            d = Vector((x2 - x1, 0, z2 - z1)).normalized()
            across = Vector((d.z, 0, -d.x))
            end = math.sin(math.pi * (i + 0.6) / (steps + 1.2)) ** 0.35
            jitter = 1 + 0.35 * noise.noise(Vector((x * 60, z * 60, 3)))
            row = []
            for side in (-1, 1):
                q = Vector((x, 0, z)) + across * side * width * 0.5 * end * jitter
                p, n = thorax_top(q.x, q.z)
                row.append(m.vert(p + n * lift, colour))
            if prev:
                m.quad(prev[0], prev[1], row[1], row[0])
            prev = row

    # The silver lyre: two thin middle lines, and a curved arm on each side that runs on to the back.
    for s in (1, -1):
        ribbon([(0, s * 0.028, 0.5), (0.5, s * 0.03, 0.2), (1, s * 0.035, -0.2)], 0.015, PALE)
        ribbon([(0, s * 0.105, 0.52), (0.14, s * 0.21, 0.45), (0.36, s * 0.235, 0.27), (0.56, s * 0.15, 0.09), (0.7, s * 0.098, -0.06), (1, s * 0.09, -0.46)], 0.048, SILVER)
        ribbon([(0, s * 0.2, 0.5), (1, s * 0.25, 0.36)], 0.035, SILVER)
    # white patches on the flanks
    for s in (1, -1):
        for z, y, size in ((0.3, -0.02, 0.085), (0.08, -0.2, 0.1), (-0.16, -0.05, 0.07), (0.45, -0.14, 0.055)):
            t = (z - TZ0) / (TZ1 - TZ0)
            for _ in range(34):
                zz = z + random.gauss(0, size * 0.25)
                t = (zz - TZ0) / (TZ1 - TZ0)
                top, bot = interp(t, TOP), interp(t, BOT)
                sy = max(-1, min(1, (y + random.gauss(0, size * 0.2) - (top + bot) / 2) / ((top - bot) / 2)))
                a = math.asin(sy)
                if s < 0:
                    a = math.pi - a
                p = thorax_point(t, a)
                m.fleck(p, (p.x, p.y * 0.3, 0), 0.0095, PALE)
    # scales and bristles
    for _ in range(420):
        x = random.uniform(-0.27, 0.27)
        z = random.uniform(-0.5, 0.5)
        p, n = thorax_top(x, z)
        m.fleck(p, n, 0.016, shade(BROWN, random.uniform(0.7, 1.7)))
    for _ in range(190):
        x = random.choice((-1, 1)) * random.choice((0.0, 0.06, 0.13, 0.27, 0.3)) + random.gauss(0, 0.02)
        z = random.uniform(-0.55, 0.45)
        p, n = thorax_top(x, z)
        m.hair(p, n + Vector((0, 0, -0.6)), random.uniform(0.1, 0.24), 0.0045, BRISTLE)
    for _ in range(40):
        a = random.uniform(-math.pi, 0)
        s = random.uniform(0.15, 0.85)
        p = thorax_point(s, a)
        m.hair(p, (p.x, p.y - 0.1, -0.1), random.uniform(0.05, 0.12), 0.003, BRISTLE)
    return m


# ------------------------------------------------------------ head

HEAD = Vector((0, -0.04, 0.82))


def build_head():
    """Origin at the neck, so the browser can turn it."""
    m = Mesh()
    m.tube([(0, 0.02, 0.56), (0, -0.01, 0.68)], [0.12, 0.13], DARK, 10)
    m.ball(HEAD, (0.22, 0.21, 0.22), lambda t, a: scale_colour(Vector((t, a, 0)), DARK), 10, 20)
    # two great compound eyes, each facet a slightly different green-black
    for s in (1, -1):
        c = HEAD + Vector((s * 0.135, 0.015, 0.05))

        def facet(t, a, s=s):
            return shade(EYE, 0.7 + 1.6 * abs(noise.noise(Vector((t * 9, a * 7, s)))))

        m.ball(c, (0.135, 0.19, 0.19), facet, 14, 24)
    # silver on the crown and behind the eyes, the white clypeus
    for _ in range(130):
        x = random.gauss(0, 0.035)
        t = random.uniform(-0.4, 1.0)
        p = HEAD + Vector((x, math.cos(t * 1.1) * 0.208, math.sin(t * 1.1) * 0.208))
        m.fleck(p, p - HEAD, 0.014, SILVER)
    for s in (1, -1):
        m.ball(HEAD + Vector((s * 0.045, -0.055, 0.215)), (0.032, 0.03, 0.028), lambda *_: SILVER, 5, 8)
    for _ in range(70):
        d = Vector((random.uniform(-1, 1), random.uniform(0.2, 1), random.uniform(-0.3, 1))).normalized()
        m.hair(HEAD + d * 0.2, d + Vector((0, 0.2, 0.6)), random.uniform(0.05, 0.12), 0.003, BRISTLE)
    # antennae: thirteen joints, each with a sparse whorl (the female's are hairy, not plumed)
    for s in (1, -1):
        pts = []
        for i in range(27):
            t = i / 26
            pts.append(HEAD + Vector((s * (0.075 + 0.55 * t ** 1.3), 0.08 + 0.55 * t - 0.33 * t * t, 0.2 + 1.55 * t)))
        radii = [(0.03 if i < 2 else 0.0135 - 0.007 * i / 26) * (1.25 if i % 2 == 0 and i else 1) for i in range(27)]
        m.tube(pts, radii, lambda i, a: PALE if i < 2 else (BROWN if i % 2 else DARK), 5)
        for i in range(2, 27, 2):
            d = (pts[min(26, i + 1)] - pts[i - 1]).normalized()
            x = d.cross(Vector((0, 1, 0))).normalized()
            y = d.cross(x)
            for k in range(7):
                a = k / 7 * TAU + i
                m.hair(pts[i], x * math.cos(a) + y * math.sin(a) + d * 0.9, random.uniform(0.11, 0.21), 0.0028, shade(BROWN, 1.3))
    # palps: short, with white tips
    for s in (1, -1):
        base = HEAD + Vector((s * 0.06, -0.12, 0.17))
        pts = [base + Vector((s * 0.05 * t, -0.13 * t, 0.5 * t)) for t in (0, 0.25, 0.5, 0.72, 0.72, 0.9, 1.0)]
        radii = [0.032, 0.034, 0.033, 0.033, 0.035, 0.032, 0.016]
        m.tube(pts, radii, lambda i, a: SILVER if i >= 4 else DARK, 8)
        for _ in range(36):
            t = random.random()
            p = base + Vector((s * 0.05 * t, -0.13 * t, 0.5 * t))
            d = Vector((random.uniform(-1, 1), random.uniform(-1, 1), 0.6)).normalized()
            m.hair(p + d * 0.03, d, 0.045, 0.0028, SILVER if t > 0.75 else BRISTLE)
    return m


# ------------------------------------------------------------ abdomen

ALEN = 2.7
AW = [(0, 0.17), (0.08, 0.235), (0.35, 0.285), (0.6, 0.255), (0.82, 0.175), (1, 0.035)]
AY = [(0, 0.0), (0.4, -0.04), (1, -0.02)]
SEG = [0, 0.1, 0.225, 0.365, 0.505, 0.645, 0.77, 0.885, 1.0]


def abdomen_point(u, a, fat=1.0):
    k = next(i for i in range(8) if u <= SEG[i + 1] + 1e-9)
    f = (u - SEG[k]) / (SEG[k + 1] - SEG[k])
    pinch = 1 - 0.11 * (smooth(0.8, 1.0, f) + smooth(0.14, 0.0, f) * 0.6)
    r = interp(u, AW) * pinch * fat
    y = interp(u, AY)
    return Vector((math.cos(a) * r, y + math.sin(a) * r * 0.9, -u * ALEN))


def build_abdomen():
    """Origin where it joins the thorax; it runs along -z."""
    m = Mesh()
    rings = []
    for k in range(8):
        lo, hi = SEG[k], SEG[k + 1]
        span = hi - lo
        # A repeated ring at the edge of the pale basal band gives it a crisp edge.
        for f, band in ((0.0, 1), (0.1, 1), (0.19, 1), (0.19, 0), (0.55, 0), (0.82, 0), (1.0, 0)):
            rings.append((lo + span * f, (k, band, lo + span * f)))

    def colour(side, a):
        k, band, u = side
        up = math.sin(a)
        p = abdomen_point(u, a)
        if up < -0.55:
            return scale_colour(p, BELLY, 0.5)
        ragged = noise.noise(Vector((a * 4, k * 3.7, 0)))
        if band and 1 <= k <= 6 and ragged > -0.55:
            return scale_colour(p, PALE, 0.25)
        if -0.45 < up < -0.05 and (u - SEG[k]) / (SEG[k + 1] - SEG[k]) < 0.45 and k >= 1:
            return scale_colour(p, SILVER, 0.15)
        return scale_colour(p, DARK if up > 0 else BROWN, 0.5)

    m.loft(rings, 28, abdomen_point, colour)
    for _ in range(500):
        u = random.uniform(0.03, 0.97)
        a = random.uniform(-0.2, math.pi + 0.2)
        p = abdomen_point(u, a)
        m.fleck(p, (p.x, p.y - interp(u, AY), 0.05), 0.017, shade(BROWN, random.uniform(0.6, 1.6)))
    for k in range(1, 8):
        for j in range(18):
            a = j / 18 * TAU + k
            p = abdomen_point(SEG[k] - 0.005, a)
            m.hair(p, (p.x * 2.2, (p.y - interp(SEG[k], AY)) * 2.2, -1), random.uniform(0.07, 0.13), 0.003, BRISTLE)
    for s in (1, -1):
        m.tube([(s * 0.022, -0.02, -ALEN + 0.02), (s * 0.045, -0.035, -ALEN - 0.1)], [0.016, 0.008], DARK, 5)
    return m


# ------------------------------------------------------------ wing

WLEN = 2.75


def wing_edge(u):
    """Leading (+x) and trailing (-x) edge of the wing at u along it."""
    lead = interp(u, [(0, 0.04), (0.2, 0.14), (0.55, 0.22), (0.82, 0.21), (0.95, 0.12), (1, -0.02)])
    trail = interp(u, [(0, -0.05), (0.15, -0.17), (0.35, -0.42), (0.55, -0.49), (0.75, -0.43), (0.92, -0.27), (1, -0.04)])
    return lead, trail


def wing_point(u, v, lift=0.0):
    """v from 0 (leading edge) to 1 (trailing edge). The wing lies flat, running along -z from its root."""
    lead, trail = wing_edge(u)
    return Vector((lerp(lead, trail, v), lift + 0.006 * math.sin(v * 11) * math.sin(u * 3.1), -u * WLEN))


def build_wing():
    m = Mesh()
    nu, nv = 24, 6
    rows = []
    for i in range(nu + 1):
        u = i / nu
        rows.append([m.vert(wing_point(u, j / nv), shade(MEMBRANE, 1 + 0.2 * noise.noise(Vector((i * 0.7, j * 1.3, 0))))) for j in range(nv + 1)])
    for r0, r1 in zip(rows, rows[1:]):
        for j in range(nv):
            m.quad(r0[j], r0[j + 1], r1[j + 1], r1[j])

    def vein(path, width):
        steps = 20
        prev = None
        for i in range(steps + 1):
            t = i / steps
            u = interp(t, [(q[0], q[1]) for q in path])
            v = interp(t, [(q[0], q[2]) for q in path])
            p = wing_point(u, v, 0.005)
            lead, trail = wing_edge(u)
            w = width * (1 - 0.55 * t) / max(0.05, lead - trail)
            a = m.vert(wing_point(u, max(0, v - w / 2), 0.005), VEIN)
            b = m.vert(wing_point(u, min(1, v + w / 2), 0.005), VEIN)
            if prev:
                m.quad(prev[0], prev[1], b, a)
            prev = (a, b)

    vein([(0, 0.0, 0.0), (0.5, 0.5, 0.01), (1, 0.99, 0.2)], 0.034)  # costa, round the front
    vein([(0, 0.02, 0.2), (1, 0.62, 0.02)], 0.02)  # subcosta
    vein([(0, 0.02, 0.3), (0.5, 0.5, 0.17), (1, 0.87, 0.07)], 0.024)  # R1
    vein([(0, 0.24, 0.3), (0.45, 0.55, 0.3), (1, 0.66, 0.29)], 0.017)  # Rs
    vein([(0, 0.66, 0.29), (0.5, 0.82, 0.22), (1, 0.95, 0.19)], 0.015)  # R2
    vein([(0, 0.66, 0.29), (0.5, 0.82, 0.36), (1, 0.985, 0.37)], 0.015)  # R3
    vein([(0, 0.42, 0.34), (0.5, 0.72, 0.47), (1, 0.99, 0.52)], 0.016)  # R4+5
    vein([(0, 0.02, 0.5), (0.4, 0.4, 0.56), (1, 0.7, 0.6)], 0.022)  # M
    vein([(0, 0.7, 0.6), (1, 0.97, 0.7)], 0.014)
    vein([(0, 0.7, 0.6), (0.6, 0.83, 0.78), (1, 0.9, 0.86)], 0.014)
    vein([(0, 0.03, 0.62), (0.5, 0.42, 0.74), (1, 0.66, 0.97)], 0.02)  # Cu
    vein([(0, 0.03, 0.78), (1, 0.45, 0.97)], 0.015)  # anal
    # fringe of scales along the back edge and the tip
    for i in range(150):
        u = 0.1 + 0.9 * i / 149
        p = wing_point(u, 0.995)
        m.hair(p, (-0.75, 0.02, -0.55 - 0.9 * smooth(0.85, 1, u)), random.uniform(0.07, 0.11), 0.006, (VEIN[0], VEIN[1], VEIN[2], 0.95))
    # scales sitting on the veins
    for _ in range(120):
        u = random.uniform(0.05, 0.95)
        v = random.choice((0.02, 0.07, 0.3, 0.5, 0.74))
        m.fleck(wing_point(u, v, 0.004), (0, 1, 0), 0.016, shade(VEIN, random.uniform(0.6, 1.8)))
    return m


# ------------------------------------------------------------ proboscis

PLEN = 1.9


def build_sheath():
    """The labium: the fleshy gutter that guides the needle and stays outside."""
    m = Mesh()
    n = 56
    pts = [(0, 0, PLEN * i / n) for i in range(n + 1)]
    radii = [lerp(0.05, 0.036, smooth(0.0, 0.25, i / n)) for i in range(n + 1)]
    radii[-4:] = [0.039, 0.043, 0.038, 0.02]
    m.tube(pts, radii, lambda i, a: scale_colour(Vector((i * 0.35, a, 0)), BROWN if i > n - 4 else DARK, 0.6), 10)
    for i in range(3, n - 4, 2):
        for k in range(3):
            a = random.random() * TAU
            d = Vector((math.cos(a), math.sin(a), 0))
            m.hair(Vector(pts[i]) + d * radii[i] * 0.9, d * 0.4 + Vector((0, 0, 1)), 0.05, 0.004, shade(DARK, 1.6))
    return m


def build_needle():
    """The fascicle: six blades held together, here one fine amber tube with a slanted tip."""
    m = Mesh()
    n = 56
    pts = [(0, 0, PLEN * i / n) for i in range(n + 1)]
    radii = [0.0175 if i < n - 4 else 0.0175 * (n - i) / 4.5 + 0.0012 for i in range(n + 1)]
    m.tube(pts, radii, srgb("#73441f"), 8)
    return m


# ------------------------------------------------------------ legs


def leg_segment(length, r0, r1, bands=(), base=DARK, stripe=None, knee=False):
    """Along +z from the joint. `bands` are (from, to) shares that are white. `stripe` whitens the upper front."""
    m = Mesh()
    cuts = {0.0, 0.04, 0.5, 0.96, 1.0}
    for a, b in bands:
        cuts.update((a, b))
    if knee:
        cuts.add(0.9)
    cuts = sorted(cuts)
    rings = []
    for a, b in zip(cuts, cuts[1:]):
        white = any(x <= a + 1e-6 and b <= y + 1e-6 for x, y in bands) or (knee and a >= 0.9 - 1e-6)
        rings.append((a, (a, white)))
        rings.append((b, (b, white)))

    def point(t, a):
        r = lerp(r0, r1, t) * (0.82 if t in (0.0, 1.0) else 1.0) * (1.0 + 0.12 * smooth(0.9, 0.97, t))
        return Vector((math.cos(a) * r, math.sin(a) * r, t * length))

    def colour(side, a):
        t, white = side
        if white or (stripe and 0.25 < a / math.pi < 0.62 and 0.05 < t < 0.95):
            return scale_colour(Vector((t * 9, a, 0)), SILVER, 0.2)
        return scale_colour(Vector((t * length * 2, a, 0)), base, 0.5)

    m.loft(rings, 7, point, colour)
    for i in range(int(length * 12)):
        t = random.uniform(0.04, 0.96)
        a = random.random() * TAU
        p = point(t, a)
        m.hair(p, (math.cos(a) * 0.6, math.sin(a) * 0.6, 1), random.uniform(0.045, 0.085), 0.0028, BRISTLE)
    return m


def build_legs():
    out = {}
    lengths = {
        "fore": (1.8, 1.9, (1.1, 0.5, 0.35, 0.2, 0.2)),
        "mid": (1.9, 2.0, (1.3, 0.6, 0.4, 0.25, 0.2)),
        "hind": (2.1, 2.3, (1.8, 0.8, 0.6, 0.4, 0.25)),
    }
    for pair, (femur, tibia, tarsi) in lengths.items():
        out[f"{pair}_coxa"] = leg_segment(0.35, 0.085, 0.06, bands=((0.3, 0.75),), base=BROWN)
        out[f"{pair}_trochanter"] = leg_segment(0.15, 0.055, 0.05, base=BROWN)
        out[f"{pair}_femur"] = leg_segment(femur, 0.056, 0.05, base=DARK, stripe=pair == "mid", knee=True)
        out[f"{pair}_tibia"] = leg_segment(tibia, 0.044, 0.035, bands=((0.0, 0.04),))
        for i, length in enumerate(tarsi):
            hind = pair == "hind"
            if hind and i == 4:
                bands = ((0.0, 1.0),)
            elif hind:
                bands = ((0.0, 0.3 if i < 3 else 0.45),)
            elif i < 2:
                bands = ((0.0, 0.2),)
            else:
                bands = ()
            r = 0.03 - i * 0.0022
            seg = leg_segment(length, r, r - 0.003, bands=bands)
            if i == 4:
                for s in (1, -1):
                    seg.tube([(0, 0, length), (s * 0.03, -0.01, length + 0.045), (s * 0.045, -0.045, length + 0.05)], [0.01, 0.007, 0.002], BRISTLE, 4)
            out[f"{pair}_tarsus{i + 1}"] = seg
    return out


# ------------------------------------------------------------ GLB


def normals(m):
    acc = [Vector() for _ in m.p]
    for a, b, c in m.f:
        n = (m.p[b] - m.p[a]).cross(m.p[c] - m.p[a])
        for i in (a, b, c):
            acc[i] += n
    return [n.normalized() if n.length > 1e-12 else Vector((0, 1, 0)) for n in acc]


def write_glb(path, parts):
    """parts: [(name, Mesh, origin)]. Vertices are stored relative to the origin, which becomes the node's translation."""
    blob = bytearray()
    views, accessors, meshes, nodes = [], [], [], []

    def view(data, target, stride=None):
        while len(blob) % 4:
            blob.append(0)
        v = {"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target}
        if stride:
            v["byteStride"] = stride
        blob.extend(data)
        views.append(v)
        return len(views) - 1

    def accessor(v, comp, count, kind, **extra):
        accessors.append({"bufferView": v, "componentType": comp, "count": count, "type": kind, **extra})
        return len(accessors) - 1

    for name, m, origin in parts:
        o = Vector(origin)
        ps = [p - o for p in m.p]
        ns = normals(m)
        pos = b"".join(struct.pack("<3f", *p) for p in ps)
        nor = b"".join(struct.pack("<3bx", *(int(round(max(-1, min(1, c)) * 127)) for c in n)) for n in ns)
        col = b"".join(struct.pack("<4H", *(int(round(max(0, min(1, c)) * 65535)) for c in q)) for q in m.c)
        assert len(ps) < 65536, name
        idx = b"".join(struct.pack("<3H", *f) for f in m.f)
        prim = {
            "attributes": {
                "POSITION": accessor(view(pos, 34962), 5126, len(ps), "VEC3", min=[min(p[i] for p in ps) for i in range(3)], max=[max(p[i] for p in ps) for i in range(3)]),
                "NORMAL": accessor(view(nor, 34962, 4), 5120, len(ps), "VEC3", normalized=True),
                "COLOR_0": accessor(view(col, 34962), 5123, len(ps), "VEC4", normalized=True),
            },
            "indices": accessor(view(idx, 34963), 5123, len(m.f) * 3, "SCALAR"),
        }
        meshes.append({"name": name, "primitives": [prim]})
        nodes.append({"name": name, "mesh": len(meshes) - 1, "translation": [o.x, o.y, o.z]})
    while len(blob) % 4:
        blob.append(0)
    head = {
        "asset": {"version": "2.0", "generator": "battle-cell mosquito.py"},
        "extensionsUsed": ["KHR_mesh_quantization"],
        "extensionsRequired": ["KHR_mesh_quantization"],
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": len(blob)}],
    }
    text = json.dumps(head, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    total = 12 + 8 + len(text) + 8 + len(blob)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<III", 0x46546C67, 2, total))
        fh.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
        fh.write(struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))


def main():
    args = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    out = args[0] if args else os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../public/models/mosquito.glb")
    zero = (0, 0, 0)
    parts = [
        ("thorax", build_thorax(), zero),
        ("head", build_head(), (0, 0.0, 0.62)),
        ("abdomen", build_abdomen(), zero),
        ("wing", build_wing(), zero),
        ("sheath", build_sheath(), zero),
        ("needle", build_needle(), zero),
    ]
    parts += [(name, mesh, zero) for name, mesh in build_legs().items()]
    write_glb(out, parts)
    tris = {name: len(m.f) for name, m, _ in parts}
    drawn = sum(tris.values()) + tris["wing"] + sum(v for k, v in tris.items() if k.split("_")[0] in ("fore", "mid", "hind"))
    print("MOSQUITO", {k: v for k, v in tris.items() if "_" not in k}, "in file", sum(tris.values()), "drawn", drawn, "bytes", os.path.getsize(out))


main()
