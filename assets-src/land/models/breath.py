"""The lungs: clusters of open air sacs with their nets of capillaries, and the last branches of the airways."""
import math
import random

import numpy as np

from lib import PAVING, VESSELS, TAU, Field, ball, bake, ico, join, mixc, rgb, smooth01, spline, thin, tube, vnoise

# Sacs of the three clusters: x, y, z, radius, open. All of them stay in the dome that stops a runner, 7.6 wide and 10.5 high.
SACS = [
    [(0.2, 4.4, 0.3, 4.1, 1), (4.3, 2.8, 0.9, 3.1, 1), (-3.7, 2.8, 2.4, 3.4, 1), (0.8, 2.6, -4.2, 3.2, 1), (-3.5, 2.6, -2.7, 2.9, 0), (2.2, 2.4, 4.2, 2.9, 1), (-0.6, 7.8, -0.9, 2.5, 1)],
    [(-1.9, 4.2, -0.6, 4.0, 1), (3.0, 3.8, -1.8, 3.6, 1), (1.4, 2.6, 3.6, 3.5, 1), (-3.8, 2.2, 3.0, 2.8, 1), (4.6, 2.0, 2.4, 2.4, 1), (-2.6, 2.2, -4.4, 2.6, 0), (0.8, 7.4, 0.6, 2.8, 1)],
    [(2.0, 4.8, 1.0, 3.9, 1), (-3.0, 3.6, 0.2, 3.9, 1), (0.0, 2.2, -4.0, 3.0, 1), (-0.6, 2.4, 4.0, 3.2, 1), (4.6, 2.0, -2.0, 2.6, 1), (0.6, 8.2, 0.2, 2.2, 0)],
]


def alveoli(v):
    """Thin walls round open rooms, as a section through a lung shows them, and the capillaries lie on the walls."""
    sacs = SACS[v]
    heart = np.array([0, 2.6, 0])
    field = Field((-8.6, -1.2, -8.6), (8.6, 11.4, 8.6), 0.36)
    for x, y, z, r, _ in sacs:
        field.add(field.sphere((x, y, z), r), 0.7)
    inner = field.blank()
    for x, y, z, r, _ in sacs:
        inner.add(inner.sphere((x, y, z), r - 0.62), 0.25)
    field.cut(inner.d)
    rnd = random.Random(5 + v)
    mouths = []
    for x, y, z, r, is_open in sacs:
        if not is_open:
            continue
        d = np.array([x, y, z]) - heart
        d = d / (np.linalg.norm(d) or 1) + np.array([rnd.uniform(-0.25, 0.25), 0.55, rnd.uniform(-0.25, 0.25)])
        d /= np.linalg.norm(d)
        c = np.array([x, y, z]) + d * r
        mouths.append((c, r * 0.66))
        field.cut(field.sphere(c, r * 0.66), 0.45)
    raw = field.surface()

    def depth(p):
        """How far inside a room each point is: 0 on the outer wall, 1 on the inner one."""
        least = np.full(len(p), 1e3)
        for x, y, z, r, _ in sacs:
            least = np.minimum(least, np.linalg.norm(p - (x, y, z), axis=1) - r)
        return smooth01(-0.15, -0.55, least)

    def paint(m):
        inside = depth(m.v)
        col = mixc(rgb("#d6a39b"), rgb("#c38b88"), 0.5 + 0.6 * vnoise(m.v, 0.33, v))
        col = mixc(col, rgb("#bd7f80"), inside * 0.85)
        rim = np.zeros(m.n)
        for c, r in mouths:
            rim = np.maximum(rim, 1 - smooth01(0.0, 0.75, np.abs(np.linalg.norm(m.v - c, axis=1) - r)))
        col = mixc(col, rgb("#e6c3b6"), rim * (1 - inside) * 0.75)
        m.paint(col=col, tile="lung", fx=VESSELS, amt=0.85 - 0.45 * inside)
        m.shade = 1 - 0.1 * inside
        return m

    out = []
    for lod, tris in enumerate([1700, 500]):
        m = paint(thin(raw, tris))
        out.append(bake(m, 4.5, 0.6, rays=22 if lod == 0 else 14, foot=4.0, foot_shade=0.45))
    # Far off: one lumpy ball with dark spots where the mouths are.
    m = ico(1 if v else 1)
    dirs = m.v.copy()
    radii = np.zeros(m.n)
    for i, d in enumerate(dirs):
        for x, y, z, r, _ in sacs:
            o = np.array([x, y, z]) - heart
            b = float(d @ o)
            h = b * b - float(o @ o) + r * r
            if h > 0:
                radii[i] = max(radii[i], b + math.sqrt(h))
    m.v = heart + dirs * radii[:, None]
    col = np.tile(rgb("#cb948f"), (m.n, 1))
    for c, r in mouths:
        col = mixc(col, rgb("#9c5c62"), 1 - smooth01(r * 0.6, r * 1.5, np.linalg.norm(m.v - c, axis=1)))
    m.paint(col=col, tile="lung")
    out.append(bake(m, 4.5, 0.4, rays=10, foot=5.0, foot_shade=0.5))
    return out


def cluster(centre, r, lod, seed):
    """A bunch of air sacs at the end of a branch, drawn from one ball that bulges once for each sac. Further off: two small balls, or one."""
    rnd = random.Random(seed)
    if lod:
        parts = []
        for i in range(2 if lod == 1 else 1):
            off = np.array([0.9, 0.3, 0.4]) * r * 0.36 * (1 - 2 * i) if lod == 1 else 0
            b = ball(np.asarray(centre) + off, r * (0.82 if lod == 1 else 1.02), 1 if lod == 1 else 0)
            b.paint(col=mixc(rgb("#cf9c94"), rgb("#dcb3a7"), rnd.random()), tile="lung", fx=VESSELS, amt=0.7)
            parts.append(b)
        return join(*parts)
    lobes = []
    for _ in range(9):
        d = np.array([rnd.uniform(-1, 1), rnd.uniform(-0.8, 1), rnd.uniform(-1, 1)])
        d /= np.linalg.norm(d)
        lobes.append((d * r * 0.62, r * rnd.uniform(0.45, 0.58)))
    lobes.append((np.zeros(3), r * 0.7))
    m = ico(2)
    radii = np.zeros(m.n)
    deep = np.zeros(m.n)
    for i, d in enumerate(m.v):
        hits = []
        for o, s in lobes:
            b = float(d @ o)
            h = b * b - float(o @ o) + s * s
            hits.append(b + math.sqrt(h) if h > 0 else 0)
        radii[i] = max(hits)
        second = sorted(hits)[-2]
        deep[i] = smooth01(0.82, 1.0, second / radii[i])
    m.v = np.asarray(centre) + m.v * radii[:, None]
    m.paint(col=mixc(mixc(rgb("#d9a79e"), rgb("#e4bdb0"), rnd.random()), rgb("#8e545c"), deep * 0.75), tile="lung", fx=VESSELS, amt=0.7)
    return m


def bronchus(v):
    """The end of an airway: a trunk with its rings of cartilage that forks twice, and bunches of air sacs for a crown."""
    out = []
    for lod, (sides, rows, csides, crows) in enumerate([(11, 28, 6, 6), (7, 6, 5, 3), (4, 2, 3, 1)]):
        rnd = random.Random(40 + v)
        parts = []

        def limb(a, b, c, r0, r1, s, n, rings):
            pts = spline([a, b, c], n)
            wave = None
            if rings and lod == 0:
                # Rings that are open at the back, as in a real airway.
                wave = lambda t, ang: 0.3 * max(0.0, math.sin(t * rings)) ** 2 * (1.0 if math.sin(ang + 0.6) > -0.7 else 0.0)
            m = tube(pts, [r0, r1], s, cap=(False, False), wave=wave)
            ring = np.clip(np.sin(m.t * rings), 0, 1) ** 2 if rings else 0
            m.paint(col=mixc(rgb("#bb8b86"), rgb("#d9cabb"), ring * 0.8), tile="smooth", fx=PAVING, amt=0.3)
            parts.append(m)

        limb((0, -2, 0), (0.6, 9, -0.2), (0, 19.5, 0), 2.75, 2.0, sides, rows, 50)
        turn = rnd.uniform(0, TAU)
        tips = []
        for i in range(2):
            a = turn + i * math.pi + rnd.uniform(-0.3, 0.3)
            fork = np.array([math.cos(a) * 5.2, 29 + rnd.uniform(-1.5, 2), math.sin(a) * 5.2])
            limb((0, 18.6, 0), fork * (0.45, 0.85, 0.45), fork, 1.9, 1.25, csides, crows, 16)
            for k in range(2):
                b = a + (k - 0.5) * 2.0 + rnd.uniform(-0.3, 0.3)
                tip = fork + np.array([math.cos(b) * rnd.uniform(4.5, 7), rnd.uniform(6, 11) - k * 2, math.sin(b) * rnd.uniform(4.5, 7)])
                limb(fork, (fork + tip) / 2 + (0, 1.6, 0), tip, 1.1, 0.6, csides, max(2, crows - 2), 9)
                tips.append(tip)
        limb((0, 18.8, 0), (0.6, 31, 0.6), (0.2, 40, 0), 1.3, 0.7, csides, crows, 12)
        tips.append(np.array([0.2, 41.5, 0]))
        for i, tip in enumerate(tips):
            parts.append(cluster(tip + (0, 1.6, 0), 4.3 + (i % 3) * 0.6 - (0.6 if i == 4 else 0), lod, 60 + i + v * 9))
        out.append(bake(join(*parts), 6.0, 0.55, rays=20 if lod == 0 else 10, ground=True, foot=9.0, foot_shade=0.5))
    return out
