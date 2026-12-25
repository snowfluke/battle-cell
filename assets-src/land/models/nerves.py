"""Nerves: the branching tree of a nerve cell, a stretch of sheathed axon, and the onion-like touch body of the skin."""
import math
import random

import numpy as np

from lib import BANDS, PAVING, SIGNAL, TAU, Mesh, ball, bake, join, lathe, mixc, rgb, smooth01, spline, tube, vnoise

BODY, TWIG, END = rgb("#9b84a3"), rgb("#bda8c0"), rgb("#cdb4bd")


def nerve(v):
    """
    The tree of a pyramidal nerve cell: a swollen body at the foot with roots that creep over the ground, one stem, a crown that forks twice, spines
    along the branches and a button at the end of each. Signals run from the foot to the buttons.
    """
    out = []
    for lod, (trunk_sides, sides, twig_sides, step) in enumerate([(10, 5, 4, 1), (6, 4, 3, 2), (4, 3, 3, 4)]):
        rnd = random.Random(9 + v * 13)
        parts, spines, buttons = [], [], []

        def branch(pts, r0, r1, s, start, col=(BODY, TWIG), flare=True):
            r = (lambda t: (r0 + (r1 - r0) * t) * (1 + (0.45 * max(0, 1 - t * 7) if flare else 0)))
            m = tube(pts, r, s, cap=(False, lod == 0))
            m.paint(col=mixc(col[0], col[1], m.t), tile="brain", fx=SIGNAL, amt=0.9, along=start + m.t * m.len, sway=0.35 * smooth01(22, 46, m.v[:, 1]))
            parts.append(m)
            return start + m.len

        rows = max(2, 10 // step)
        stem = spline([(0, -1, 0), (rnd.uniform(-0.8, 0.8), 8, rnd.uniform(-0.8, 0.8)), (rnd.uniform(-0.6, 0.6), 15, rnd.uniform(-0.6, 0.6)), (0, 22, 0)], rows)
        r = lambda t: 2.2 - 1.0 * t + 0.35 * math.exp(-((t * 7 - 1.1) ** 2))
        m = tube(stem, r, trunk_sides, cap=(False, False))
        m.paint(col=mixc(BODY * 0.82, BODY, m.t), tile="brain", fx=SIGNAL, amt=0.5, along=m.t * m.len)
        parts.append(m)
        # Roots over the ground.
        if lod < 2:
            for i in range(5):
                a = i / 5 * TAU + rnd.uniform(-0.3, 0.3)
                c, s = math.cos(a), math.sin(a)
                long = rnd.uniform(6, 9)
                branch(spline([(c * 1.2, 1.6, s * 1.2), (c * 3.4, 0.55, s * 3.4), (c * long + rnd.uniform(-1, 1), 0.1, s * long + rnd.uniform(-1, 1))], 8 // step), 0.75, 0.16, twig_sides, 3, col=(BODY * 0.85, BODY))
        turn = rnd.uniform(0, TAU)
        for i in range(3):
            a = turn + i / 3 * TAU + rnd.uniform(-0.35, 0.35)
            base = stem[-1] - (0, 1.2 * i, 0)
            fork = base + (math.cos(a) * rnd.uniform(6, 8), rnd.uniform(7, 11), math.sin(a) * rnd.uniform(6, 8))
            pts = spline([base, base + (fork - base) * 0.5 + (math.cos(a) * 1.6, -0.6, math.sin(a) * 1.6), fork], max(2, 6 // step))
            l = branch(pts, 1.05, 0.62, sides, 22)
            spines.append((pts, 0.85))
            for k in range(2):
                b = a + (k - 0.5) * 1.7 + rnd.uniform(-0.3, 0.3)
                tip = fork + (math.cos(b) * rnd.uniform(4.5, 8), rnd.uniform(4, 13), math.sin(b) * rnd.uniform(4.5, 8))
                mid = (fork + tip) / 2 + (rnd.uniform(-1.5, 1.5), rnd.uniform(-1, 2), rnd.uniform(-1.5, 1.5))
                pts2 = spline([fork, mid, tip], max(2, 6 // step))
                end = branch(pts2, 0.6, 0.26, twig_sides, l)
                spines.append((pts2, 0.48))
                buttons.append((tip, end))
                if lod == 0:
                    half = pts2[len(pts2) // 2]
                    c = b + (1.4 if k else -1.4)
                    far = half + (math.cos(c) * rnd.uniform(2.5, 4), rnd.uniform(1.5, 4.5), math.sin(c) * rnd.uniform(2.5, 4))
                    e2 = branch(spline([half, (half + far) / 2 + (0, 1.0, 0), far], 4), 0.34, 0.16, 4, l + 5, flare=False)
                    buttons.append((far, e2))
        for y, a in ((12.5, turn + 1.0), (16.5, turn + 3.6)):
            base = np.array([0, y, 0])
            far = base + (math.cos(a) * 7.5, 5.5, math.sin(a) * 7.5)
            pts = spline([base, base + (far - base) * 0.45 + (0, -0.7, 0), far], max(2, 6 // step))
            end = branch(pts, 0.65, 0.22, twig_sides, y)
            spines.append((pts, 0.45))
            buttons.append((far, end))
        if lod < 2:
            for p, along in buttons:
                b = ball(p, rnd.uniform(0.62, 0.85), 1 if lod == 0 else 0)
                b.paint(col=END, tile="brain", fx=SIGNAL, amt=1.0, along=along, sway=0.35 * smooth01(22, 46, p[1]))
                parts.append(b)
        if lod == 0:
            for pts, thick in spines:
                length = 0.0
                for a, b in zip(pts, pts[1:]):
                    d = b - a
                    length += float(np.linalg.norm(d))
                    if length < 2.3:
                        continue
                    length = 0
                    side = np.cross(d, [rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)])
                    side /= np.linalg.norm(side) or 1
                    neck = a + side * thick * 0.8
                    head = a + side * (thick + rnd.uniform(0.45, 0.8))
                    k = tube([neck, head], 0.09, 3, cap=(False, False))
                    h = ball(head, 0.24, 0)
                    for part in (k, h):
                        part.paint(col=TWIG, tile="brain", sway=0.35 * smooth01(22, 46, a[1]))
                        parts.append(part)
        out.append(bake(join(*parts), 3.0, 0.45, rays=16 if lod == 0 else 8, foot=5.0, foot_shade=0.55))
    return out


def along_x(m):
    """A thing turned on the lathe, laid down along x."""
    m.v = m.v[:, [1, 0, 2]] * (1, -1, 1)
    m.v[:, 1] *= -1
    m.f = m.f[:, ::-1]
    return m


def myelin(v):
    """A sheathed axon that lies on the ground: fat white sleeves, and between them the narrow nodes that the signal jumps across."""
    out = []
    for lod, (segs, few) in enumerate([(16, False), (9, False), (7, True)]):
        parts = []
        bend = lambda x: (0.3 if v == 0 else -0.35) * math.sin(x * 0.27 + v * 2)
        xs = np.linspace(-13.5, 13.5, 8 if few else 22)
        axon = tube([(x, 1.15 - 2.0 * smooth01(9.5, 13.5, abs(x)), bend(x)) for x in xs], 1.1, max(4, segs // 2), cap=(False, False))
        axon.paint(col=rgb("#927596"), tile="smooth", fx=SIGNAL, amt=1.0, along=axon.t * axon.len)
        parts.append(axon)
        for k in (-1, 0, 1):
            centre = k * 7.5
            if few:
                profile = [(1.0, -3.4), (2.45, -2.4), (2.45, 2.4), (1.0, 3.4)]
            else:
                profile = [(1.05, -3.42), (1.9, -3.28), (2.1, -2.9), (1.98, -2.7), (2.38, -2.2), (2.52, -0.6), (2.5, 0.9), (2.38, 2.2), (1.98, 2.7), (2.1, 2.9), (1.9, 3.28), (1.05, 3.42)]
                if lod == 1:
                    profile = [profile[i] for i in (0, 2, 4, 7, 9, 11)]
            s = along_x(lathe(profile, segs, wobble=lambda y, a, k=k: 1 + 0.025 * math.sin(y * 1.7 + a * 2 + k)))
            s.v[:, 0] *= 0.93
            s.move((centre, 1.15, 0))
            s.v[:, 2] += [bend(x) for x in s.v[:, 0]]
            end = smooth01(2.0, 3.3, np.abs(s.v[:, 0] - centre))
            col = mixc(rgb("#b7a993"), rgb("#96807a"), end)
            col = mixc(col, rgb("#a8948a"), smooth01(-0.2, 0.7, vnoise(s.v, 0.6, v)) * 0.7)
            s.paint(col=col, tile="brain", fx=PAVING, amt=0.35)
            parts.append(s)
        if not few:
            # The nucleus of the cell that has wound itself round the axon.
            x = 1.0 if v == 0 else -6.6
            n = ball((x, 3.42, bend(x) + 0.5), (1.45, 0.55, 1.0), 2 if lod == 0 else 1)
            n.paint(col=rgb("#b39aa8"), tile="smooth")
            parts.append(n)
        out.append(bake(join(*parts), 2.2, 0.55, rays=18 if lod == 0 else 10, foot=2.4, foot_shade=0.45))
    return out


def shell(rx, ry, rz, y0, segs, rows, top, lean, turn):
    """
    A layer of an onion that is open at the top: it ends at the height angle `top`, lower on one side than on the other by `lean`, with a ragged edge.
    Seen from any side, the layers within show above it.
    """
    verts, faces = [], []
    for i in range(rows + 1):
        for k in range(segs):
            a = k / segs * TAU
            end = min(math.pi / 2, top + lean * math.sin(a - turn) + 0.09 * math.sin(a * 5 + top * 7) * (top < 1.5))
            u = -0.35 + (end + 0.35) * i / rows
            verts.append((math.cos(a) * math.cos(u) * rx, y0 + math.sin(u) * ry, math.sin(a) * math.cos(u) * rz))
    for i in range(rows):
        for k in range(segs):
            a, b = i * segs + k, i * segs + (k + 1) % segs
            faces += [(a, a + segs, b + segs), (a, b + segs, b)]
    return Mesh(verts, faces)


def corpuscle(v):
    """The touch body deep in the skin of hand and sole: one nerve end in layer upon layer of thin wrappers, as an onion has them."""
    out = []
    turn = 0.3 + v * 2.2
    for lod, (segs, rows, layers) in enumerate([(22, 8, 5), (11, 4, 3), (8, 3, 2)]):
        parts = []
        for k in range(layers):
            inner = k / max(1, layers - 1)
            s = 1 - inner * 0.5
            m = shell(4.75 * s, 6.3 * (1 - inner * 0.22), 4.55 * s, 0.7, segs, rows, 0.5 + inner * 1.1, 0.34 * (1 - inner), turn + k * 2.0)
            tone = mixc(rgb("#9d8b7a"), rgb("#86666d"), inner * 0.8)
            if k % 2:
                tone = tone * 0.84
            col = np.tile(tone, (m.n, 1))
            col[-segs:] = rgb("#c2b19a")
            m.paint(col=col, tile="smooth", fx=BANDS, amt=0.25, along=(m.v[:, 1] + 2) * 9)
            m.shade = np.full(m.n, 1.0 - inner * 0.2)
            parts.append(m)
        if lod < 2:
            c, s_ = math.cos(turn), math.sin(turn)
            fibre = tube(spline([(0, 0.8, 0), (c * 3.6, 0.9, s_ * 3.6), (c * 6.2, 0.2, s_ * 6.2), (c * 9, -0.8, s_ * 9)], 8), [0.95, 0.6], 6 if lod == 0 else 4)
            fibre.paint(col=rgb("#786580"), tile="brain", fx=SIGNAL, amt=0.8, along=(1 - fibre.t) * fibre.len)
            parts.append(fibre)
        out.append(bake(join(*parts), 2.0, 0.55, rays=16 if lod == 0 else 8, foot=2.5, foot_shade=0.55))
    return out
