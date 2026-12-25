"""The heart and the blood: red cells that have left their vessel, the cords of a heart valve, and the flap of a valve itself."""
import math
import random

import numpy as np

from lib import GLOSS, PAVING, VELVET, VESSELS, TAU, Mesh, bake, join, lathe, mixc, rgb, smooth01, spline, tube, vnoise

WIDE = 3.15


def redcell(v):
    """A red blood cell: a disc with a hollow on both faces, 6 units across beside a germ of 2."""
    tilt, turn, lift = [(0.06, 0.0, 0.85), (0.42, 1.0, 1.45), (0.2, 2.6, 1.0)][v]
    out = []
    for lod, (segs, rings) in enumerate([(18, 7), (10, 4), (7, 2)]):

        def half(r):
            u = (r / WIDE) ** 2
            return 0.42 * math.sqrt(max(0.0, 1 - u)) * (0.81 + 7.83 * u - 4.39 * u * u) * 0.63

        radii = [WIDE * math.sin(i / rings * math.pi / 2) for i in range(1, rings + 1)]
        profile = [(0, -half(0))] + [(r, -half(r)) for r in radii[:-1]] + [(WIDE, 0)] + [(r, half(r)) for r in radii[-2::-1]] + [(0, half(0))]
        m = lathe(profile, segs)
        d = np.hypot(m.v[:, 0], m.v[:, 2]) / WIDE
        col = mixc(rgb("#6f2829"), rgb("#98413b"), smooth01(0.1, 0.8, d))
        m.paint(col=col, tile="smooth", fx=GLOSS, amt=0.35)
        m.turn(turn, tilt).move((0, lift, 0))
        out.append(bake(m, 1.6, 0.55, rays=14, foot=1.4, foot_shade=0.55))
    return out


def chorda(v):
    """In a heart chamber: the finger of muscle that stands up from the wall, and the white cords that go from its tip to the leaf of a valve."""
    out = []
    for lod, (segs, sides, rows, cords) in enumerate([(18, 6, 16, 9), (9, 4, 6, 7), (6, 3, 3, 5)]):
        rnd = random.Random(45 + v)
        muscle = lathe([(4.3, -1.5), (3.0, 0.8), (2.55, 4.0), (2.25, 7.4), (1.75, 9.4), (0.9, 10.4), (0, 10.7)], segs, wobble=lambda y, a: 1 + 0.13 * math.sin(a * 5 + y * 0.4 + v) + 0.06 * math.sin(a * 9 - y))
        muscle.paint(col=mixc(rgb("#8c4644"), rgb("#ab665c"), smooth01(0, 10, muscle.v[:, 1])), tile="heart", fx=VELVET, amt=0.3)
        parts = [muscle]
        ends = []
        for i in range(cords):
            a = i / cords * TAU * 0.8 - 1.0 + rnd.uniform(-0.15, 0.15)
            end = np.array([math.cos(a) * rnd.uniform(7, 10), 22 + rnd.uniform(-1, 1.5), math.sin(a) * rnd.uniform(7, 10)])
            start = np.array([math.cos(a) * 0.9, 9.6, math.sin(a) * 0.9])
            mid = start * 0.55 + end * 0.45 + (0, -1.6, 0)
            m = tube(spline([start, mid, end], rows), [0.55, 0.26, 0.4], sides, cap=(False, False))
            m.paint(col=mixc(rgb("#b39d8a"), rgb("#c5b4a0"), rnd.random()), tile="smooth", sway=0.25 * np.sin(m.t * math.pi))
            parts.append(m)
            ends.append((a, end))
        # The leaf of the valve that they hold: a scalloped fold.
        ends.sort(key=lambda e: e[0])
        verts, faces = [], []
        around = [3, 2, 1][lod]
        rim = []
        for (a, p), (b, q) in zip(ends, ends[1:]):
            for k in range(around):
                f = k / around
                rim.append(p * (1 - f) + q * f + (0, 1.5 * math.sin(f * math.pi), 0))
        rim.append(ends[-1][1])
        for p in rim:
            verts.append(p)
            verts.append(p * (0.72, 1, 0.72) + (0, 3.6, 0))
        for i in range(len(rim) - 1):
            a = i * 2
            faces += [(a, a + 1, a + 3), (a, a + 3, a + 2)]
        leaf = Mesh(verts, faces)
        leaf.paint(col=mixc(rgb("#c49d93"), rgb("#d9bcae"), smooth01(23, 26, leaf.v[:, 1])), tile="heart", fx=PAVING, amt=0.3)
        parts.append(leaf)
        out.append(bake(join(*parts), 3.0, 0.5, rays=14 if lod == 0 else 8, foot=5.0, foot_shade=0.5))
    return out


# The flap of a valve: how far round it goes to each side, and how far out it stands. Its feet are the posts in PROPS.
ROUND, OUT = 1.75, 4.7


def valve(v):
    """A flap of a valve: a half-moon pocket of thin tough tissue, open towards one side."""
    out = []
    for lod, (cols, rows) in enumerate([(26, 9), (12, 4), (7, 3)]):
        verts, faces, along = [], [], []
        sheets = []
        for side in (1, -1):
            base = len(verts)
            for j in range(rows + 1):
                h = j / rows
                for i in range(cols + 1):
                    u = i / cols * 2 - 1
                    a = u * ROUND
                    # High at its two corners, sagging in the middle.
                    top = 6.4 + 2.6 * abs(u) ** 2.2
                    r = OUT - 1.5 * (1 - math.sin(min(1.0, h * 1.25) * math.pi / 2)) + 0.45 * math.sin(h * math.pi) * math.cos(u * 1.3)
                    thick_ = 0.22 + 0.3 * smooth01(0.86, 1.0, h) + 0.45 * (1 - h) ** 2
                    r += side * float(thick_) + 0.12 * math.sin(a * 9 + h * 3 + v)
                    y = -1.2 + (top + 1.2) * h
                    # The pocket bellies towards -z and opens towards +z.
                    verts.append((math.sin(a) * r, y, -math.cos(a) * r))
                    along.append((u + 1) * 40 + h * 20)
            for j in range(rows):
                for i in range(cols):
                    p = base + j * (cols + 1) + i
                    q = p + cols + 1
                    f = [(p, q, q + 1), (p, q + 1, p + 1)]
                    faces += f if side < 0 else [t[::-1] for t in f]
            sheets.append(base)
        outer, inner = sheets
        top_o, top_i = outer + rows * (cols + 1), inner + rows * (cols + 1)
        for i in range(cols):
            faces += [(top_o + i, top_i + i, top_i + i + 1), (top_o + i, top_i + i + 1, top_o + i + 1)]
        for i in (0, cols):
            for j in range(rows):
                a, b = outer + j * (cols + 1) + i, inner + j * (cols + 1) + i
                f = [(a, b, b + cols + 1), (a, b + cols + 1, a + cols + 1)]
                faces += f if i == 0 else [t[::-1] for t in f]
        m = Mesh(verts, faces)
        h = smooth01(-1, 8, m.v[:, 1])
        col = mixc(rgb("#8f5754"), rgb("#ad7f74"), h)
        col = mixc(col, rgb("#bd998a"), smooth01(6.6, 9.0, m.v[:, 1]))
        col = mixc(col, rgb("#99625c"), smooth01(0.0, 0.6, vnoise(m.v, 0.7, v)) * 0.5)
        m.paint(col=col, tile="smooth", fx=VESSELS, amt=0.5)
        out.append(bake(m, 3.0, 0.55, rays=18 if lod == 0 else 10, foot=3.0, foot_shade=0.55))
    return out
