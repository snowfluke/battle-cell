"""What holds the body together and fills it: globes of fat, bundles of collagen, the net of reticular fibres, fibres of muscle and lymph nodes."""
import math
import random

import numpy as np

from lib import BANDS, GLOSS, VESSELS, TAU, Field, bake, ico, join, mixc, rgb, smooth01, spline, thin, tube, vnoise


def fat(v):
    """
    A fat cell: one drop of oil that fills it to the skin, taut and glossy, in a basket of capillaries. All of it stays in the dome, 8 wide and 9.6
    high, that germs bounce on.
    """
    globes = [
        [((0, 0.6, 0), (7.85, 8.9, 7.85))],
        [((-0.5, 1.2, -0.3), (7.0, 8.2, 7.0)), ((4.6, 0.6, 2.6), (3.2, 3.6, 3.2)), ((-1.2, 0.2, 5.6), (2.4, 2.9, 2.4))],
        [((0.3, 0.2, 0), (7.9, 8.3, 7.4)), ((-4.4, 3.4, -2.4), (3.4, 3.9, 3.4))],
    ][v]
    out = []
    for lod, sub in enumerate([3, 2, 1]):
        rnd = random.Random(80 + v)
        parts = []
        for i, (centre, radii) in enumerate(globes):
            m = ico(sub if i == 0 else max(0, sub - 1))
            d = m.v.copy()
            m.v = np.array(centre) + d * np.array(radii) * (1 + 0.016 * vnoise(d, 1.9, v + i))[:, None]
            col = mixc(rgb("#a98d66"), rgb("#bfa982"), 0.5 + 0.8 * vnoise(d, 1.2, 3 * v + i))
            col = mixc(col, rgb("#9c7462"), smooth01(2.5, -1.0, m.v[:, 1]) * 0.6)
            m.paint(col=col, tile="smooth", fx=VESSELS, amt=0.62)
            parts.append(m)
        if lod < 2:
            centre, radii = np.array(globes[0][0]), np.array(globes[0][1])
            for k in range(3 if lod == 0 else 2):
                axis = np.array([rnd.uniform(-1, 1), rnd.uniform(0.1, 1), rnd.uniform(-1, 1)])
                axis /= np.linalg.norm(axis)
                u = np.cross(axis, [0.2, 0.1, 0.95])
                u /= np.linalg.norm(u)
                w = np.cross(axis, u)
                start = rnd.uniform(0, TAU)
                off = rnd.uniform(-0.35, 0.35)
                pts = []
                for j in range(13):
                    a = start + j / 12 * 4.7
                    d = u * math.cos(a) + w * math.sin(a) + axis * (off + 0.2 * math.sin(a * 3 + k))
                    d /= np.linalg.norm(d)
                    pts.append(centre + d * radii * 1.008)
                t = tube(spline(pts, 24 if lod == 0 else 12), lambda s: 0.24 - 0.13 * s, 3, cap=(False, False))
                t.paint(col=rgb("#ad7a66"), tile="smooth", fx=GLOSS, amt=0.3)
                parts.append(t)
        out.append(bake(join(*parts), 3.0, 0.5, rays=18 if lod == 0 else 10, foot=4.0, foot_shade=0.55))
    return out


def bundle(path, fibrils, sides, rows, thick, splay, twist, seed, tones):
    """Fibrils that run together along a path, wound a little round each other and fanned out where they enter the ground."""
    rnd = random.Random(seed)
    base = spline(path, rows)
    parts = []
    for i in range(fibrils):
        a0 = i / fibrils * TAU
        core = i == 0 and fibrils > 4
        jitter = rnd.uniform(0.8, 1.25)
        pts = []
        for k, p in enumerate(base):
            t = k / rows
            d = base[min(k + 1, rows)] - base[max(k - 1, 0)]
            side = np.cross(d, [0, 0, 1.0])
            side /= np.linalg.norm(side) or 1
            r = 0 if core else (splay[1] + (splay[0] - splay[1]) * abs(2 * t - 1) ** 3) * jitter
            a = a0 + twist * t
            pts.append(p + side * math.cos(a) * r + np.array([0, 0, 1.0]) * math.sin(a) * r)
        m = tube(pts, thick * rnd.uniform(0.85, 1.15), sides, cap=(False, False))
        tone = mixc(rgb(tones[0]), rgb(tones[1]), rnd.random())
        m.paint(col=tone, tile="smooth", fx=BANDS, amt=0.45, along=m.t * m.len * 8 + rnd.uniform(0, 30))
        parts.append(m)
    return parts


def collagen(v):
    """A bundle of banded fibres that arches out of the ground, its two feet seven units to either side."""
    paths = [
        [(-7, -2, 0), (-5.9, 4.8, 0.8), (-1.6, 9.0, 0.2), (2.6, 8.8, -0.4), (5.9, 5.0, -0.8), (7, -2, 0)],
        [(-7, -2, 0), (-6.4, 5.6, -0.6), (-3.4, 8.6, 0.6), (1.0, 7.0, 1.0), (4.8, 7.2, -0.2), (7, -2, 0)],
        [(-7, -2, 0), (-4.6, 4.2, 1.6), (0, 7.8, 0.4), (4.4, 5.4, -1.4), (7, -2, 0)],
    ]
    out = []
    for lod, (fibrils, sides, rows) in enumerate([(6, 5, 20), (4, 4, 9), (1, 4, 6)]):
        thick = [0.52, 0.7, 1.3][lod]
        parts = bundle(paths[v], fibrils, sides, rows, thick, (1.0, 0.66), 3.4, 6 + v, ("#ad8d84", "#c9b0a4"))
        if v == 1 and lod < 2:
            # A few fibrils that have come loose.
            parts += bundle([(-6.6, 1.5, 0.8), (-3.4, 4.6, 2.4), (0.6, 3.6, 2.0), (3.6, -1.6, 1.8)], 2, 4, rows, 0.28, (0.25, 0.4), 2.0, 31, ("#b89c92", "#c9b0a4"))
        if v == 2:
            parts = bundle(paths[2], max(1, fibrils - 2), sides, rows, thick, (0.9, 0.55), 2.6, 8, ("#ad8d84", "#c9b0a4"))
            parts += bundle([(-6.8, -2, 1.2), (-2.4, 4.6, -2.2), (2.8, 5.4, 1.4), (6.8, -2, -0.8)], max(1, fibrils - 4), sides, rows, thick * 0.9, (0.6, 0.35), 2.0, 9, ("#b4968a", "#ccb4a6"))
        out.append(bake(join(*parts), 2.0, 0.55, rays=16 if lod == 0 else 8, foot=3.5, foot_shade=0.5))
    return out


def reticulum(v):
    """The net of fine fibres that holds the cells of the spleen: a lacy mound that one can see and run through."""
    rnd = random.Random(90 + v)
    nodes = []
    for i in range(20):
        y = (i % 4) / 3
        a = i * 2.39996
        r = (1 - y * 0.55) * (4.6 if i % 3 else 2.6)
        nodes.append(np.array([math.cos(a) * r + rnd.uniform(-0.7, 0.7), 0.3 + y * 5.4 + rnd.uniform(-0.5, 0.7), math.sin(a) * r + rnd.uniform(-0.7, 0.7)]))
    edges = set()
    for i, p in enumerate(nodes):
        near = sorted(range(len(nodes)), key=lambda j: np.linalg.norm(nodes[j] - p))[1:4]
        edges.update((min(i, j), max(i, j)) for j in near)
    edges = sorted(edges)
    out = []
    for lod, (sides, rows, keep) in enumerate([(4, 5, 1), (3, 2, 1), (3, 1, 2)]):
        rnd = random.Random(91 + v)
        parts = []
        for i, j in edges[::keep]:
            a, b = nodes[i], nodes[j]
            mid = (a + b) / 2 + (rnd.uniform(-0.8, 0.8), rnd.uniform(-0.8, 0.5), rnd.uniform(-0.8, 0.8))
            thick = [0.27, 0.32, 0.46][lod]
            m = tube(spline([a, mid, b], rows), lambda t, k=thick: k * (1 + 1.1 * abs(2 * t - 1) ** 3), sides, cap=(False, False))
            m.paint(col=mixc(rgb("#86647e"), rgb("#a27c91"), rnd.random()), tile="smooth", fx=GLOSS, amt=0.25)
            parts.append(m)
        if lod < 2:
            for i in range(0, len(nodes), 4):
                foot = nodes[i] * (1.15, 0, 1.15) + (0, -0.6, 0)
                m = tube(spline([nodes[i], (nodes[i] + foot) / 2, foot], rows), [0.25, 0.42], sides, cap=(False, False))
                m.paint(col=rgb("#82627a"), tile="smooth")
                parts.append(m)
        out.append(bake(join(*parts), 1.8, 0.5, rays=12, foot=3.0, foot_shade=0.5))
    return out


def fibre(v):
    """A torn muscle fibre that lies on the ground: a log of striped fibrils with ragged ends."""
    out = []
    spots = [(0, 0)] + [(math.cos(i / 6 * TAU + 0.3), math.sin(i / 6 * TAU + 0.3)) for i in range(6)]
    for lod, (sides, rows) in enumerate([(7, 10), (5, 4), (8, 2)]):
        rnd = random.Random(15 + v)
        parts = []
        for i, (z, y) in enumerate(spots if lod < 2 else spots[:1]):
            thick = 1.14 if lod < 2 else 2.75
            a, b = -8.8 + rnd.uniform(-0.9, 1.4), 8.8 + rnd.uniform(-1.4, 0.9)
            bend = 0.35 if v == 0 else -0.4
            pts = [(x, 2.1 + y * 1.78, z * 1.78 + bend * math.sin(x * 0.3 + v)) for x in np.linspace(a, b, rows + 1)]
            m = tube(pts, thick, sides, cap=(lod < 2, lod < 2), wave=(lambda t, ang: 0.07 * math.sin(t * 76)) if lod == 0 else None)
            tone = mixc(rgb("#8f4a47"), rgb("#ab6459"), rnd.random())
            col = mixc(tone, rgb("#c89a88"), np.where((m.t < 0.02) | (m.t > 0.98), 0.8, 0))
            m.paint(col=col, tile="muscle", fx=BANDS, amt=0.8, along=m.v[:, 0] * 7 + 90)
            parts.append(m)
        out.append(bake(join(*parts), 2.0, 0.55, rays=16 if lod == 0 else 8, foot=3.0, foot_shade=0.5))
    return out


def node(v):
    """
    A lymph node: a bean-shaped filter of the body in the loose tissue. A tough capsule over the knots of white cells inside it, and at the notch the
    vessels that come and go. All of it stays in the dome, 5 wide and 5.6 high, that stops whoever runs into it.
    """
    lean = [0.0, 0.5][v]
    field = Field((-7, -1.8, -6), (7, 7.6, 6), 0.3)
    field.add(field.ellipsoid((0, 1.7, 0), (4.9, 3.8, 3.8)))
    field.add(field.ellipsoid((2.2 - lean * 4, 2.2, -0.6), (2.9, 2.9, 2.9)), 1.2)
    field.cut(field.sphere((0, 2.2 + lean, 5.6), 2.7), 1.4)
    raw = field.surface()

    out = []
    for lod, tris in enumerate([900, 340, 80]):
        m = thin(raw, tris)
        # The knots under the capsule show as low, pale swellings.
        knot = smooth01(-0.05, 0.45, vnoise(m.v, 0.7, 3 + v))
        m.v = m.v + m.normals() * (knot * 0.3 - 0.08)[:, None]
        col = mixc(rgb("#8f5f66"), rgb("#c4998c"), knot)
        col = mixc(col, rgb("#a5767a"), smooth01(0.1, 0.5, vnoise(m.v, 0.25, 11 + v)))
        m.paint(col=col, tile="spleen", fx=VESSELS, amt=0.6)
        parts = [m]
        if lod < 2:
            for side, tone, thick in ((-0.7, "#93484a", 0.42), (0.7, "#6d4560", 0.52), (0.1, "#c2a596", 0.34)):
                pts = [(side * 0.5, 2.2 + lean, 2.6), (side * 1.6, 2.6 + lean, 4.2), (side * 3.0, 1.2, 4.9), (side * 3.8, -1.4, 5.0)]
                t = tube(spline(pts, 10 if lod == 0 else 5), thick, 6 if lod == 0 else 4, cap=(False, False))
                t.paint(col=rgb(tone), tile="smooth", fx=GLOSS, amt=0.25)
                parts.append(t)
        out.append(bake(join(*parts), 3.0, 0.55, rays=18 if lod == 0 else 10, foot=3.5, foot_shade=0.5))
    return out
