"""What grows out of the linings: villi of the gut, papillae of the tongue, the ciliated cells of the airways and the bacteria that live in the gut."""
import math
import random

import numpy as np

from lib import PAVING, VELVET, TAU, Mesh, bake, join, lathe, mixc, rgb, smooth01, spline, tube, vnoise


def join_tip(m, sides, rows, path):
    """Closes a finger with a round dome."""
    ring = m.v[rows * sides :]
    centre = path[-1]
    out = path[-1] - path[-2]
    out = out / np.linalg.norm(out)
    wide = float(np.linalg.norm(ring - centre, axis=1).mean())
    verts, faces = [m.v], [m.f]
    last = np.arange(rows * sides, (rows + 1) * sides)
    base = m.n
    for i, (shrink, rise) in enumerate([(0.8, 0.5), (0.45, 0.74)]):
        verts.append(centre + (ring - centre) * shrink + out * rise * wide)
        here = np.arange(base + i * sides, base + (i + 1) * sides)
        for k in range(sides):
            j = (k + 1) % sides
            faces.append(np.array([(last[k], here[k], here[j]), (last[k], here[j], last[j])]))
        last = here
    tip = base + 2 * sides
    verts.append((centre + out * 0.83 * wide)[None, :])
    for k in range(sides):
        faces.append(np.array([(last[k], tip, last[(k + 1) % sides])]))
    out_mesh = Mesh(np.concatenate(verts), np.concatenate(faces))
    more = out_mesh.n - m.n
    out_mesh.t = np.concatenate([m.t, np.ones(more)])
    out_mesh.a = np.concatenate([m.a, np.tile(np.arange(sides) / sides * TAU, 2), [0]])
    return out_mesh


def villus(v):
    """A finger of the gut: creases across it, the velvet of its brush border, goblet openings, and a hint of the vessels inside."""
    lean = [(0.15, 0.1), (-0.3, 0.25), (0.75, -0.2)][v]
    wide, flat = [(2.75, 1.0), (3.05, 0.66), (2.55, 1.0)][v]
    top = [16.4, 15.6, 16.0][v]
    out = []
    for lod, (sides, rows) in enumerate([(14, 30), (8, 8), (5, 4)]):
        path = spline([(0, -1.2, 0), (lean[0] * 0.1, 5, lean[1] * 0.1), (lean[0] * 0.55, 11, lean[1] * 0.5), (lean[0], top, lean[1])], rows)

        def radius(t):
            r = wide * (1.04 - 0.2 * smooth01(0.0, 0.25, t) + 0.09 * math.sin(max(0.0, t - 0.3) * 4.3))
            u = min(1.0, max(0.0, (t - 0.82) / 0.18))
            return r * max(0.5, math.sqrt(1 - 0.75 * u * u))

        def crease(t, a):
            if lod:
                return 0.0
            return -0.3 * max(0.0, math.sin(t * 31 + 1.4 * math.sin(a * 2 + v * 2.1) + v)) ** 8 * (1 - smooth01(0.8, 0.95, t))

        m = tube(path, radius, sides, cap=(False, False), flat=flat, wave=crease)
        m = join_tip(m, sides, rows, path)
        t = m.t
        if lod == 0:
            m.v += m.normals() * (vnoise(m.v, 1.3, v)[:, None] * 0.13)
        col = mixc(rgb("#b56f6c"), rgb("#d99c8e"), smooth01(0.05, 0.95, t))
        col = mixc(col, rgb("#e3b3a2"), smooth01(0.8, 1.0, t) * 0.6)
        groove = np.array([max(0.0, math.sin(s * 31 + 1.4 * math.sin(a * 2 + v * 2.1) + v)) ** 8 for s, a in zip(t, m.a)])
        col = mixc(col, rgb("#97555a"), groove * 0.45 * (1 - smooth01(0.8, 0.95, t)))
        # Goblet cells: a few dark openings between the others.
        col = mixc(col, rgb("#8d5560"), smooth01(0.42, 0.62, vnoise(m.v, 0.95, 7 + v)) * 0.55)
        m.paint(col=col, tile="gut", fx=VELVET, amt=0.75, sway=0.36 * t**2)
        out.append(bake(m, 4.0, 0.55, rays=20 if lod == 0 else 12, foot=7.0, foot_shade=0.42))
    return out


def papilla(v):
    """On the tongue: a mushroom with its taste pore, or a tuft of horny points."""
    out = []
    for lod, (segs, few) in enumerate([(14, False), (8, False), (5, True)]):
        if v == 0:
            profile = [(1.35, -0.5), (1.05, 0.5), (0.95, 1.9), (1.45, 2.55), (1.78, 3.15), (1.62, 3.85), (1.0, 4.22), (0.42, 4.18), (0, 3.95)]
            if few:
                profile = [(1.2, -0.5), (0.95, 1.9), (1.75, 3.2), (0, 4.2)]
            m = lathe(profile, segs, wobble=lambda y, a: 1 + 0.07 * math.sin(a * 5 + y * 3))
            col = mixc(rgb("#a95f68"), rgb("#cd8b85"), smooth01(0.5, 3.6, m.v[:, 1]))
            pore = np.hypot(m.v[:, 0], m.v[:, 2]) < 0.5
            col[pore & (m.v[:, 1] > 3)] = rgb("#7c4350")
            m.paint(col=col, tile="tongue", fx=PAVING, amt=0.5)
        else:
            base = lathe([(1.6, -0.5), (1.15, 0.9), (0.8, 2.0), (0, 2.5)], segs)
            base.paint(col=mixc(rgb("#a86169"), rgb("#c58a86"), smooth01(0, 2.4, base.v[:, 1])), tile="tongue", fx=PAVING, amt=0.4)
            parts = [base]
            rnd = random.Random(8)
            for i in range(5 if not few else 2):
                a = i / 5 * TAU + rnd.uniform(-0.3, 0.3)
                c, s = math.cos(a), math.sin(a)
                pts = spline([(c * 0.5, 1.4, s * 0.5), (c * 0.9, 2.9, s * 0.9), (c * (1.0 + rnd.random() * 0.6), 3.9 + rnd.random() * 0.8, s * (1.0 + rnd.random() * 0.6))], 2 if few else 5)
                t = tube(pts, [0.45, 0.28, 0.05], 5 if lod == 0 else 3, cap=(False, False))
                t.paint(col=mixc(rgb("#b5777a"), rgb("#d8c3b2"), t.t), tile="tongue")
                parts.append(t)
            m = join(*parts)
        out.append(bake(m, 1.4, 0.55, rays=16, foot=2.2))
    return out


def flora(v):
    """The bacteria that live in the gut and do no harm: a turf of jointed threads with a few rods lying in it. Low, dull and still."""
    out = []
    for lod, (threads, sides, rows) in enumerate([(13, 3, 7), (8, 3, 3), (4, 3, 1)]):
        rnd = random.Random(31 + v)
        parts = []
        for i in range(threads):
            a, d = rnd.uniform(0, TAU), rnd.random() ** 0.6 * 1.4
            x, z = math.cos(a) * d, math.sin(a) * d
            h = rnd.uniform(1.1, 2.5) * (1.0 if v == 0 else 0.75)
            bx, bz = rnd.uniform(-0.8, 0.8), rnd.uniform(-0.8, 0.8)
            pts = spline([(x, -0.2, z), (x + bx * 0.25, h * 0.55, z + bz * 0.25), (x + bx, h, z + bz)], rows)
            thick = 0.17 if lod == 0 else 0.2 if lod == 1 else 0.3
            m = tube(pts, thick, sides, cap=(False, lod == 0), wave=(lambda t, _: 0.05 * math.sin(t * 24)) if lod == 0 else None)
            tone = mixc(rgb("#67684a"), rgb("#8b8662"), rnd.random())
            m.paint(col=mixc(tone * 0.8, tone, m.t), tile="smooth", sway=0.16 * m.t**2)
            parts.append(m)
        if lod == 0:
            for i in range(4):
                a, d = rnd.uniform(0, TAU), rnd.uniform(0.8, 1.6)
                x, z, turn = math.cos(a) * d, math.sin(a) * d, rnd.uniform(0, TAU)
                rod = tube([(x - math.cos(turn) * 0.45, 0.22, z - math.sin(turn) * 0.45), (x + math.cos(turn) * 0.45, 0.22, z + math.sin(turn) * 0.45)], 0.24, 5)
                rod.paint(col=rgb("#7d7760"), tile="smooth")
                parts.append(rod)
        out.append(bake(join(*parts), 1.2, 0.5, rays=12, foot=1.6, foot_shade=0.5))
    return out


def cilia(v):
    """A ciliated cell of the airways: a low cushion with a brush of hairs that all beat the same way."""
    out = []
    for lod, (hairs, rows, segs) in enumerate([(30, 5, 14), (14, 2, 8), (5, 1, 5)]):
        rnd = random.Random(17 + v)
        base = lathe([(2.7, -0.4), (2.5, 0.35), (1.8, 0.75), (0, 0.95)], segs)
        base.paint(col=rgb("#b98a86"), tile="smooth", fx=PAVING, amt=0.4)
        parts = [base]
        golden = math.pi * (3 - 5**0.5)
        for i in range(hairs):
            d = math.sqrt((i + 0.5) / hairs) * 2.2
            x, z = math.cos(i * golden) * d, math.sin(i * golden) * d
            h = rnd.uniform(2.3, 3.2)
            lean = rnd.uniform(0.7, 1.3)
            pts = spline([(x, 0.4, z), (x + lean * 0.2, h * 0.6 + 0.4, z), (x + lean, h + 0.2, z + rnd.uniform(-0.2, 0.2))], rows)
            m = tube(pts, [0.13, 0.08] if lod == 0 else [0.15, 0.1] if lod == 1 else [0.35, 0.2], 3, cap=(False, False))
            m.paint(col=mixc(rgb("#8a5f66"), rgb("#ab8a86"), m.t), tile="smooth", sway=0.3 * m.t**2)
            parts.append(m)
        out.append(bake(join(*parts), 1.1, 0.45, rays=12, foot=2.0, foot_shade=0.55))
    return out
