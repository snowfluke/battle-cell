"""The kidneys: the ball of capillaries in its cup, the winding tubule, the stones that form there and in the gall bladder, and the uric acid of gout."""
import math
import random

import numpy as np

from lib import PAVING, VELVET, GLOSS, TAU, Field, ball, bake, ico, join, lathe, mixc, rgb, smooth01, spline, thin, tube, vnoise

HUB = np.array([0.0, 9.3, 0.0])


def loops(seed, count):
    """The capillaries of a glomerulus: loops that run over a ball and through each other."""
    rnd = random.Random(seed)
    out = []
    golden = math.pi * (3 - 5**0.5)
    for i in range(count):
        y = 1 - 2 * (i + 0.5) / count
        axis = np.array([math.cos(i * golden) * math.sqrt(1 - y * y), y, math.sin(i * golden) * math.sqrt(1 - y * y)])
        u = np.cross(axis, [0.3, 0.9, 0.2])
        u /= np.linalg.norm(u)
        w = np.cross(axis, u)
        start, sweep = rnd.uniform(0, TAU), rnd.uniform(3.4, 5.4)
        pts = []
        for k in range(8):
            a = start + sweep * k / 7
            r = rnd.uniform(5.4, 7.4)
            lift = rnd.uniform(1.5, 4.4) * (1 if k % 2 else -0.3)
            d = u * math.cos(a) * r + w * math.sin(a) * r + axis * lift
            d *= min(1.0, 7.5 / np.linalg.norm(d))
            pts.append(HUB + d * (1.0, 0.98, 1.0))
        out.append(spline(pts, 26))
    return out


def glomerulus(v):
    paths = loops(3 + v, 11)
    field = Field((-9.6, -0.4, -9.6), (9.6, 18.6, 9.6), 0.38)
    for p in paths:
        for a, b in zip(p, p[1:]):
            field.add(field.capsule(a, b, 1.15), 0.35)
    field.add(field.sphere(HUB, 4.4), 0.6)
    raw = field.surface()

    def paint(m):
        r = np.linalg.norm(m.v - HUB, axis=1)
        col = mixc(rgb("#8c3d41"), rgb("#b86660"), smooth01(5.0, 8.2, r))
        col = mixc(col, rgb("#c98c7e"), smooth01(0.3, 0.6, vnoise(m.v, 0.8, v)) * 0.5)
        m.paint(col=col, tile="kidney", fx=PAVING, amt=0.55)
        m.shade = 0.45 + 0.55 * smooth01(4.2, 7.6, r)
        return m

    out = []
    for lod, tris in enumerate([2400, 760, 90]):
        if lod < 2:
            tuft = paint(thin(raw, tris))
        else:
            tuft = ico(1)
            tuft.v = HUB + tuft.v * (1 + 0.12 * vnoise(tuft.v, 2.0, v))[:, None] * (8.0, 7.9, 8.0)
            tuft.paint(col=rgb("#a14d4c"), tile="kidney")
        # Bowman's capsule, cut open so that one looks into it: a cup with a thick lip.
        segs, profile = [(36, None), (16, None), (8, None)][lod][0], [(2.6, -1.6), (6.4, -0.4), (8.7, 2.2), (9.55, 4.6), (9.75, 6.3), (9.35, 6.9), (8.75, 6.3), (8.1, 4.2), (6.4, 1.9), (3.4, 0.9), (0, 0.8)]
        if lod == 2:
            profile = [(4, -1.2), (9.0, 2.4), (9.7, 6.5), (8.4, 4.0), (0, 0.8)]
        cup = lathe(profile, segs, wobble=lambda y, a: 1 + (0.03 * math.sin(a * 3 + 1) + 0.02 * math.sin(a * 8)) * (1 if y > 3 else 0))
        inside = np.hypot(cup.v[:, 0], cup.v[:, 2]) < 8.9
        col = mixc(rgb("#c59684"), rgb("#dcbcab"), smooth01(4.5, 6.8, cup.v[:, 1]))
        col[inside & (cup.v[:, 1] < 5.5)] = rgb("#9c7066")
        cup.paint(col=col, tile="kidney", fx=PAVING, amt=0.35)
        parts = [tuft, cup]
        if lod < 2:
            # The small artery that feeds the tuft, and the one that leaves it.
            for k, tone in ((-1, "#9a4644"), (1, "#7d4650")):
                p = spline([(k * 1.8, 8.4, -4.6), (k * 2.8, 8.6, -7.4), (k * 4.0, 4.0, -8.3), (k * 4.6, -1.5, -8.0)], 8 if lod == 0 else 4)
                t = tube(p, [1.35, 1.25], 8 if lod == 0 else 5, cap=(False, False))
                t.paint(col=rgb(tone), tile="kidney", fx=VELVET, amt=0.2)
                parts.append(t)
        out.append(bake(join(*parts), 4.0, 0.6, rays=22 if lod == 0 else 10, foot=4.0, foot_shade=0.55))
    return out


def tubule(v):
    """A winding kidney tubule: a wall of cubes side by side, that climbs out of the ground, coils and goes back into it."""
    way = [
        [(-4, -2.4, 0), (-4.2, 4, 0.7), (-3.5, 8.6, -1.6), (-0.6, 9.6, 1.9), (-2.8, 12.4, 1.0), (-1.0, 14.0, -1.4), (1.6, 12.4, 1.2), (2.6, 14.0, -1.0), (4.6, 12.2, 0.6), (3.2, 9.4, -1.6), (4.3, 5, -0.4), (4, -2.4, 0)],
        [(-4, -2.4, 0), (-3.6, 4.5, -0.8), (-4.8, 8.8, 1.2), (-2.2, 11.4, -1.9), (0.8, 9.4, 0.2), (-0.4, 12.8, 1.9), (2.2, 14.2, 0.0), (1.0, 11.6, -1.7), (4.4, 11.4, 1.3), (4.6, 7.4, -0.6), (3.6, 3.6, 0.6), (4, -2.4, 0)],
    ][v]
    out = []
    for lod, (sides, rows) in enumerate([(13, 74), (7, 26), (4, 9)]):
        m = tube(spline(way, rows), 1.72, sides, cap=(False, False))
        # The cells of its wall bulge one by one.
        bumps = vnoise(m.v, 1.25, v)
        if lod == 0:
            m.v += m.normals() * (np.abs(bumps)[:, None] * 0.34 - 0.08)
        col = mixc(rgb("#a86f5f"), rgb("#c99a80"), 0.5 + 0.9 * vnoise(m.v, 0.42, 4 + v))
        col = mixc(col, rgb("#d5ac90"), smooth01(0.2, 0.6, bumps) * 0.6)
        m.paint(col=col, tile="kidney", fx=PAVING, amt=0.75)
        out.append(bake(m, 3.0, 0.65, rays=20 if lod == 0 else 10, foot=4.0, foot_shade=0.5))
    return out


def stone(v):
    """Stones: a mulberry of knobs from the kidney, one with flat but rounded faces from the gall bladder, or gravel: several small round ones."""
    centre, radii = np.array([0.0, 1.1, 0.0]), np.array([4.4, 4.3, 4.4])
    rnd = random.Random(21 + v)

    def towards():
        d = np.array([rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)])
        return d / np.linalg.norm(d)

    out = []
    for lod, sub in enumerate([3, 2, 1]):
        rnd = random.Random(21 + v)
        if v == 0:
            knobs = [towards() for _ in range(34)]
            m = ico(sub)
            d = m.v.copy()
            knob = np.zeros(m.n)
            for k in knobs:
                knob = np.maximum(knob, np.clip(1 - np.linalg.norm(d - k, axis=1) / 0.56, 0, 1) ** 0.6)
            m.v = centre + d * (0.79 + 0.24 * knob)[:, None] * radii
            col = mixc(rgb("#4f3b2a"), rgb("#96754e"), knob)
            m.paint(col=col, tile="bone", fx=GLOSS, amt=0.2)
        elif v == 1:
            planes = [(towards(), rnd.uniform(0.74, 0.88)) for _ in range(13)] + [(np.array([0, 1.0, 0]), 0.86)]
            m = ico(sub)
            d = m.v.copy()
            # The nearest of the faces, taken softly: the edges between them are worn round, as they are where stones rub against each other.
            sharp = 22.0
            r = np.full(m.n, math.exp(-1.05 * sharp))
            for n, far in planes:
                dot = d @ n
                hit = np.where(dot > 0.05, far / np.where(dot > 0.05, dot, 1), 10)
                r += np.exp(-np.minimum(hit, 10) * sharp)
            m.v = centre + d * (-np.log(r) / sharp + 0.03)[:, None] * radii
            col = mixc(rgb("#7b6a42"), rgb("#9b8759"), 0.5 + vnoise(m.v, 0.3, 4))
            col = mixc(col, rgb("#b5a478"), smooth01(0.25, 0.6, vnoise(m.v, 0.9, 6)) * 0.5)
            m.paint(col=col, tile="bone", fx=GLOSS, amt=0.45)
        else:
            parts = []
            seats = [((0, 1.4, 0), 2.9), ((2.9, 0.5, 1.0), 1.9), ((-2.6, 0.4, 1.5), 2.1), ((-0.6, 0.4, -2.8), 2.0), ((1.1, 0.2, 2.9), 1.4), ((-0.5, 3.9, 0.6), 1.4)]
            for i, (at, size) in enumerate(seats if lod < 2 else seats[:3]):
                c = ico(2 if lod == 0 else 1 if lod == 1 else 0)
                c.v = np.array(at) + c.v * (size * (1 + 0.1 * vnoise(c.v, 1.3, i)))[:, None]
                c.paint(col=mixc(rgb("#7d6846"), rgb("#ab9772"), (i * 0.37) % 1), tile="bone", fx=GLOSS, amt=0.4)
                parts.append(c)
            m = join(*parts)
        out.append(bake(m, 2.4, 0.6, rays=18 if lod == 0 else 10, foot=2.6, foot_shade=0.5))
    return out


def crystal(v):
    """
    Gout in a joint: uric acid that has grown into a chalky lump under the lining, gritty with the blunt ends of the needles it is made of, and the
    flesh round its foot red and swollen.
    """
    knobs = [((0, 1.8, 0), 3.5), ((1.4, 4.5, -0.7), 2.4), ((-1.7, 3.7, 1.1), 2.2), ((-0.3, 6.4, 0.4), 1.9), ((1.0, 1.2, 2.3), 2.1), ((-2.2, 0.9, -1.8), 2.2), ((2.6, 0.7, 0.6), 1.8)]
    field = Field((-6.8, -1.8, -6.8), (6.8, 9.6, 6.8), 0.3)
    for c, r in knobs:
        field.add(field.sphere(c, r), 0.7)
    field.add(field.ellipsoid((0, -0.3, 0), (5.3, 1.8, 5.3)), 1.4)
    # The grit: small grains all over the chalk, melted into it, so that nothing can come off where the lens cuts into it.
    rnd = random.Random(12 + v)
    for _ in range(90):
        c, r = knobs[rnd.randrange(len(knobs) - 3)] if rnd.random() < 0.6 else knobs[rnd.randrange(len(knobs))]
        d = np.array([rnd.uniform(-1, 1), rnd.uniform(-0.2, 1), rnd.uniform(-1, 1)])
        d /= np.linalg.norm(d)
        field.add(field.capsule(np.array(c) + d * (r - 0.4), np.array(c) + d * (r + 0.45), 0.34, 0.14), 0.3)
    raw = field.surface()

    def colour(p):
        col = mixc(rgb("#9c8872"), rgb("#c9b79c"), 0.5 + 0.8 * vnoise(p, 0.8, v))
        col = mixc(col, rgb("#ad7c6c"), smooth01(0.15, 0.5, vnoise(p, 0.45, 5 + v)) * 0.8)
        return mixc(col, rgb("#8e4a49"), smooth01(3.2, 0.8, p[:, 1] + 0.7 * vnoise(p, 0.9, 9)))

    out = []
    for lod, tris in enumerate([1700, 460, 80]):
        m = thin(raw, tris)
        m.paint(col=colour(m.v), tile="bone", fx=GLOSS, amt=0.2)
        out.append(bake(m, 2.6, 0.75, rays=18 if lod == 0 else 10, foot=4.0, foot_shade=0.55))
    return out
