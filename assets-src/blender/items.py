"""The real thing inside each item bubble. Each is built facing +z (the viewer), fits a ball of radius 1.2 and is made
of a few chunky parts, because it has to be told apart at 30 pixels. _PAINT is its colour."""
import math
import random

from mathutils import Vector

from kit import hexc
from shapes import TAU, Mesh, ball, ico, orb, spike, spline, sweep


def add_ball(m, centre, radius, colour, sub=1):
    v, f = ball(centre, radius, sub)
    m.add(v, f, tuple(hexc(colour)))


def add_orb(m, centre, radius, colour, around=10, rings=7):
    v, f = orb(centre, radius, around, rings)
    m.add(v, f, tuple(hexc(colour)))


def add_tube(m, path, radius, colour, sides=5, cap=True):
    v, f, _ = sweep(path, radius, sides, cap)
    m.add(v, f, tuple(hexc(colour)))


def sickle():
    """A red blood cell bent into a crescent: dished in the middle, drawn out to two points."""
    m = Mesh()
    along, around, reach = 26, 16, 1.95
    radius, lean = 0.86, math.radians(38)
    points, faces = [], []
    for i in range(along + 1):
        a = (i / along * 2 - 1) * reach
        fat = max(0.0, math.cos(a / reach * math.pi / 2)) ** 0.62
        for k in range(around):
            b = k / around * TAU
            r = radius + math.cos(b) * 0.46 * fat
            x, y = math.sin(a) * r, math.cos(a) * r - radius * 0.42
            z = math.sin(b) * 0.36 * fat * (0.4 + 0.95 * math.cos(b) ** 2)
            points.append(Vector((x * math.cos(lean) - y * math.sin(lean), x * math.sin(lean) + y * math.cos(lean), z)))
    for i in range(along):
        for k in range(around):
            p, q = i * around + k, i * around + (k + 1) % around
            faces.append((p, q, q + around, p + around))
    # The hollow is darker: that is what makes it a red cell and not a banana.
    m.add(points, faces, lambda i, p: tuple(hexc("#8c0d22" if abs(math.cos((i % around) / around * TAU)) < 0.5 else "#e02c3c")))
    return m


def acid():
    """A falling drop with two small ones."""
    m = Mesh()
    v, f = orb((0, 0, 0), 1.0, 22, 16)

    def drop(p):
        t = (p.y + 1) / 2
        k = 0.78 * (1 - max(0.0, t - 0.42) ** 1.5 * 1.95)
        return Vector((p.x * k, (p.y * 0.78 if p.y < 0 else p.y * 1.3) - 0.2, p.z * k))

    m.add([drop(p) for p in v], f, lambda i, p: tuple(hexc("#ff6a00").lerp(hexc("#ffb21e"), min(1.0, max(0.0, (p.y + 0.9) / 1.6)))))
    add_orb(m, (0.82, -0.48, 0.2), 0.24, "#ff8a12")
    add_orb(m, (-0.8, 0.18, 0.1), 0.18, "#ff8a12")
    # Bubbles boiling off.
    for p, r in (((-0.22, -0.42, 0.72), 0.17), ((0.16, -0.14, 0.72), 0.1), ((-0.02, -0.68, 0.66), 0.08)):
        add_ball(m, p, r, "#fff3b0", 1)
    return m


def phage(m, at, scale, lean):
    """A T4: a faceted head, a ringed tail, a base plate and bent legs."""
    at = Vector(at)
    c, s = math.cos(lean), math.sin(lean)

    def put(x, y, z):
        return at + Vector((x * c - y * s, x * s + y * c, z)) * scale

    # The head is an icosahedron drawn out along the tail; each face flat.
    v, f = ico(0)
    turn = math.atan(0.618)
    head = []
    for p in v:
        x, y = p.x * math.cos(turn) - p.y * math.sin(turn), p.x * math.sin(turn) + p.y * math.cos(turn)
        head.append((x * 0.42, y * 0.52 + 0.52, p.z * 0.42))
    for k, face in enumerate(f):
        n = sum((v[i] for i in face), Vector()) / 3
        colour = "#c79bff" if n.y > 0.3 else "#9a62ee" if n.x < 0 else "#7b46cf"
        m.add([put(*head[i]) for i in face], [(0, 1, 2)], tuple(hexc(colour)))
    # Contractile sheath: stacked rings.
    for i in range(4):
        y = -0.02 - i * 0.14
        add_tube(m, [put(0, y, 0), put(0, y - 0.09, 0)], 0.13 * scale, "#f1ecff", 7)
    add_tube(m, [put(0, 0.08, 0), put(0, -0.6, 0)], 0.06 * scale, "#8a6ad0", 5)
    add_tube(m, [put(0, -0.56, 0), put(0, -0.66, 0)], 0.21 * scale, "#c79bff", 6)
    for k in range(4):
        side = (-1.0, -0.55, 0.55, 1.0)[k]
        z = 0.24 if k in (1, 2) else -0.12
        add_tube(m, [put(side * 0.12, -0.6, z * 0.3), put(side * 0.56, -0.42, z), put(side * 0.62, -0.98, z * 1.2)], 0.038 * scale, "#d9c4ff", 4)


def phages():
    m = Mesh()
    phage(m, (-0.02, 0.28, 0.25), 1.0, 0.05)
    phage(m, (-0.7, -0.32, -0.15), 0.72, 0.5)
    phage(m, (0.7, -0.28, -0.15), 0.72, -0.5)
    return m


def clot():
    """An activated platelet throwing out its arms, caught in strands of fibrin."""
    m = Mesh()
    v, f = ico(2)
    m.add([Vector((p.x * 0.62, p.y * 0.55, p.z * 0.36)) * (1 + 0.14 * math.sin(p.x * 7) * math.sin(p.y * 6)) for p in v], f, tuple(hexc("#b39c80")))
    for i in range(7):
        a = i / 7 * TAU + 0.3
        d = Vector((math.cos(a), math.sin(a), 0.1 * math.sin(a * 3)))
        add_tube(m, [d * 0.42, d * 0.8 + Vector((0, 0, 0.1)), d * (1.05 + 0.12 * (i % 2))], lambda t: 0.15 * (1 - t) + 0.035, "#e6d8c2", 5)
    rnd = random.Random(3)
    for a, b, lift in (((-1.1, -0.45), (1.05, 0.62), 0.42), ((-0.85, 0.8), (0.95, -0.7), 0.3), ((-0.25, -1.15), (0.2, 1.15), 0.24), ((-1.15, 0.2), (1.15, -0.05), 0.5)):
        mid = Vector(((a[0] + b[0]) / 2 + rnd.uniform(-0.2, 0.2), (a[1] + b[1]) / 2 + rnd.uniform(-0.2, 0.2), lift))
        path = spline([(a[0], a[1], 0.0), mid, (b[0], b[1], 0.05)], 16)
        for i, p in enumerate(path):
            p.x += 0.07 * math.sin(i * 1.3 + lift * 20) * math.sin(math.pi * i / 16)
            p.y += 0.07 * math.cos(i * 1.7 + lift * 30) * math.sin(math.pi * i / 16)
        add_tube(m, path, 0.033, "#ffe9a8", 3)
        # Fibrin branches into a net.
        add_tube(m, [path[5], path[5] + Vector((-path[5].y, path[5].x, 0)) * 0.5 + Vector((0, 0, -0.1))], 0.024, "#ffe9a8", 3)
        add_tube(m, [path[11], path[11] + Vector((path[11].y, -path[11].x, 0)) * 0.45 + Vector((0, 0, -0.1))], 0.024, "#ffe9a8", 3)
    for p in ((0.22, 0.12, 0.36), (-0.2, -0.14, 0.36), (-0.1, 0.24, 0.34)):
        add_ball(m, p, 0.12, "#6e1d55", 1)
    return m


def nerve():
    """An axon ending in its synaptic knob, the receiving side across the gap, and the spark between them."""
    m = Mesh()
    add_tube(m, spline([(-1.12, -0.92, -0.1), (-0.8, -0.78, 0.0), (-0.66, -0.42, 0.0), (-0.42, -0.34, 0.0)], 12), 0.17, "#34c8d8", 7)
    for t in (0.0, 0.5):
        add_ball(m, (-0.98 + t * 0.52, -0.86 + t * 0.34, -0.04), (0.27, 0.22, 0.25), "#c9f6f4", 1)
    add_orb(m, (-0.34, -0.26, 0), (0.46, 0.43, 0.4), "#3fdbe6", 14, 10)
    for p in ((-0.46, -0.3, 0.38), (-0.22, -0.14, 0.39), (-0.24, -0.42, 0.37)):
        add_ball(m, p, 0.09, "#ffffff", 1)
    # The far side: a cupped dendrite.
    cup = [Vector((0.3 + math.cos(a) * 0.26, 0.3 + math.sin(a) * 0.26, 0)) for a in [math.pi * (-0.32 + i / 12 * 1.14) for i in range(13)]]
    cup = [Vector((0.72 - (p.x - 0.3) * 1.5, 0.72 - (p.y - 0.3) * 1.5, 0)) for p in cup]
    add_tube(m, cup, lambda t: 0.07 + 0.1 * math.sin(math.pi * t), "#2a96c8", 7)
    add_tube(m, [(0.82, 0.82, -0.05), (1.02, 1.02, 0)], 0.14, "#2a96c8", 6)
    for p in ((1.16, 0.72, 0), (0.74, 1.18, 0)):
        add_tube(m, [(0.98, 0.96, 0), p], lambda t: 0.09 * (1 - t) + 0.03, "#2a96c8", 5)
    # The spark.
    bolt = [(-0.02, 0.04, 0.3), (0.3, 0.1, 0.34), (0.12, 0.3, 0.36), (0.44, 0.44, 0.3)]
    add_tube(m, bolt, 0.075, "#fff66a", 4)
    for p, d in (((0.34, 0.06, 0.3), (1, -0.8, 0)), ((0.08, 0.34, 0.3), (-0.8, 1, 0))):
        v, f = spike(p, d, 0.34, 0.08)
        m.add(v, f, tuple(hexc("#fff66a")))
    return m


def sugar():
    """Glucose, as chemists draw it: a ring of five carbons and one oxygen, with its side arm."""
    m = Mesh()
    ring = [Vector((math.cos(i / 6 * TAU) * 0.72, math.sin(i / 6 * TAU) * 0.68 - 0.08, 0.18 if i % 2 else -0.08)) for i in range(6)]
    for i in range(6):
        add_tube(m, [ring[i], ring[(i + 1) % 6]], 0.095, "#cfd8e4", 6, False)
        add_orb(m, ring[i], 0.27, "#ff3b2e" if i == 1 else "#ffffff", 12, 8)
        if i == 1:
            continue
        out = Vector((ring[i].x, ring[i].y + 0.08, 0)).normalized()
        if i == 2:
            mid = ring[i] + out * 0.4 + Vector((0, 0.06, 0.1))
            end = mid + Vector((-0.34, 0.16, 0))
            add_tube(m, [ring[i], mid, end], 0.085, "#cfd8e4", 5, False)
            add_ball(m, mid, 0.18, "#ffffff", 1)
            add_ball(m, end, 0.18, "#ff3b2e", 1)
        else:
            end = ring[i] + out * 0.44
            add_tube(m, [ring[i], end], 0.07, "#cfd8e4", 5, False)
            add_ball(m, end, 0.16, "#ff3b2e", 1)
    return m


def membrane():
    """A bent piece of lipid bilayer cut across, the way every textbook draws it: heads, tails, tails, heads."""
    m = Mesh()
    cols = 7

    def at(x, lift, z):
        # Bent like a piece of a bubble.
        return Vector((x, lift - 0.3 * x * x + 0.2, z - 0.1 * lift))

    for row, z in enumerate((0.25, -0.3)):
        for i in range(cols):
            x = -0.99 + i * 0.33 + row * 0.08
            y = 0.12 * row
            for side, colour in ((1, "#2fe8c0"), (-1, "#12a892")):
                add_orb(m, at(x, side * 0.5 + y, z), 0.175, colour, 9, 6)
                for du in (-0.065, 0.065):
                    add_tube(m, [at(x + du, side * 0.38 + y, z), at(x + du * 1.9, side * 0.2 + y, z), at(x + du * 0.7, side * 0.04 + y, z)], 0.04, "#ffe08a", 3, False)
    return m


def build():
    return {"sickle": sickle(), "acid": acid(), "phages": phages(), "clot": clot(), "nerve": nerve(), "sugar": sugar(), "membrane": membrane()}
