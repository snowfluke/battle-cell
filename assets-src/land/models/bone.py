"""What is hard: the ribs, the spongy bone of the marrow, the teeth and the cartilage of the joints."""
import math
import random

import numpy as np

from lib import BANDS, PAVING, VELVET, GLOSS, TAU, Field, ball, bake, ico, join, lathe, mixc, rgb, smooth01, spline, thin, tube, vnoise

# A rib from foot to foot, this wide. The page stretches each to its own span by moving its points along, so that its thickness stays.
SPAN = 200.0
ARCH = [(0, -8, 0), (0.02, 46, 0), (0.16, 104, 3), (0.45, 134, 5), (0.76, 116, 3), (0.96, 56, 0), (1, -8, 0)]


def rib(v):
    out = []
    for sides, rows in ((13, 60), (7, 24)):
        path = spline([(x * SPAN, y, z) for x, y, z in ARCH], rows)
        # Flat like a real rib, wide along the body, and thicker at both ends.
        radius = lambda t: 4.3 + 1.3 * (math.exp(-t * 11) + math.exp(-(1 - t) * 11))
        m = tube(path, radius, sides, cap=(False, False), flat=1.36, wave=lambda t, a: 0.35 * max(0.0, math.cos(a * 2)) ** 6)
        u = np.clip(m.v[:, 0] / SPAN, 0, 1)
        col = mixc(rgb("#d9cbab"), rgb("#c6b291"), smooth01(-0.3, 0.5, vnoise(m.v, 0.05, 2)))
        # Near the middle of the chest the rib is cartilage.
        col = mixc(col, rgb("#b3b0a4"), 1 - smooth01(0.1, 0.17, u))
        col = mixc(col, rgb("#a98d72"), smooth01(0.45, 0.7, vnoise(m.v, 0.28, 8)) * 0.5)
        # `along` is the place between the two feet here: see props.ts.
        m.paint(col=col, tile="bone", along=u * 255)
        out.append(bake(m, 8.0, 0.4, rays=12, ground=False, foot=30.0, foot_shade=0.6))
    return out


def arch(v):
    """Spongy bone: an arch of plates and struts with holes between them."""
    rnd = random.Random(70 + v)
    field = Field((-11.5, -2.4, -5.6), (11.5, 17.6, 5.6), 0.34)
    main = spline([(-7.4, -2, 0, 2.45), (-6.9, 6.5, 0.5 - v, 1.75), (-3.4, 12.6, 0.2, 1.45), (2.4, 13.6 - v, -0.4, 1.5), (6.4, 8.8, -0.2 + v, 1.7), (7.4, -2, 0, 2.45)], 18)
    second = spline([(-7.8, -2, 1.6, 1.3), (-4.4, 7.4 - v * 2, 2.2, 0.9), (0.8, 10.2 + v, 1.4, 0.75), (5.2, 6.4, -1.8, 0.9), (7.6, -2, -1.4, 1.3)], 16)
    for chain in (main, second):
        for a, b in zip(chain, chain[1:]):
            field.add(field.capsule(a[:3], b[:3], a[3], b[3]), 0.9)
    for i in range(13):
        a = main[rnd.randrange(1, len(main) - 1)]
        b = second[min(len(second) - 1, max(0, int((a[0] + 8) / 16 * 16) + rnd.randrange(-2, 3)))]
        field.add(field.capsule(a[:3], b[:3], rnd.uniform(0.45, 0.85), rnd.uniform(0.4, 0.7)), 0.8)
    for x in (-7.4, 7.4):
        field.add(field.ellipsoid((x, -0.4, 0), (2.9, 2.0, 2.8)), 1.2)
    # The hollows that osteoclasts leave: the bone looks eaten.
    for i in range(46):
        a = main[rnd.randrange(len(main))]
        d = np.array([rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)])
        d /= np.linalg.norm(d)
        field.cut(field.sphere(a[:3] + d * a[3] * 1.05, rnd.uniform(0.45, 0.95)), 0.35)
    raw = field.surface()
    out = []
    for lod, tris in enumerate([1500, 460]):
        m = thin(raw, tris)
        col = mixc(rgb("#d6c5a3"), rgb("#bfa583"), smooth01(-0.3, 0.5, vnoise(m.v, 0.35, v)))
        col = mixc(col, rgb("#e0d3b8"), smooth01(9, 15, m.v[:, 1]) * 0.5)
        m.paint(col=col, tile="bone", fx=PAVING, amt=0.45)
        out.append(bake(m, 3.2, 0.7, rays=22 if lod == 0 else 12, foot=4.0, foot_shade=0.5))
    far = join(tube(main[::3, :3], [2.3, 1.55, 1.6, 2.3], 5, cap=(False, False)), tube(second[::4, :3], 0.85, 3, cap=(False, False)))
    far.paint(col=rgb("#cdba99"), tile="bone")
    out.append(bake(far, 3.2, 0.4, rays=8, foot=4.0, foot_shade=0.5))
    return out


# Crowns: half the width and the depth of the neck, and the height of the biting edge at (x, z).
def incisor(x, z):
    return 24.4 - 0.045 * x * x + 0.22 * np.cos(x * 1.45)


def canine(x, z):
    return 25.4 - 0.95 * np.abs(x) - 0.012 * np.abs(x) ** 3


def molar(x, z):
    top = 19.6 + 0 * x
    for cx, cz, h in ((-3.1, -2.3, 4.6), (3.0, -2.2, 4.0), (-2.9, 2.4, 3.8), (3.2, 2.3, 4.4)):
        top = top + h * np.exp(-(((x - cx) / 2.3) ** 2 + ((z - cz) / 2.0) ** 2))
    return top - 0.9 * np.exp(-((x / 0.55) ** 2)) - 0.9 * np.exp(-((z / 0.5) ** 2))


CROWNS = [
    # heights, half widths, half depths, the biting edge
    ((-3, 3, 9, 17, 27), (4.6, 4.9, 6.0, 6.5, 6.1), (4.2, 4.0, 3.6, 2.4, 1.2), incisor),
    ((-3, 3, 9, 17, 27), (4.3, 4.5, 5.6, 5.3, 4.2), (4.6, 4.5, 4.4, 3.2, 1.6), canine),
    ((-3, 3, 9, 17, 27), (6.3, 5.8, 6.8, 7.3, 7.0), (5.2, 4.7, 5.4, 5.8, 5.5), molar),
]


def tooth(v):
    """A tooth as it stands in the gum: the enamel of its crown, and the collar of flesh round its neck."""
    ys, wide, deep, top = CROWNS[v]
    field = Field((-9, -3, -7.4), (9, 27.6, 7.4), 0.42)
    wx = np.interp(field.y, ys, wide)
    wz = np.interp(field.y, ys, deep)
    round_ = 2.6 if v == 2 else 2.2
    q = (np.abs(field.x / wx) ** round_ + np.abs(field.z / wz) ** round_) ** (1 / round_)
    side = (q - 1) * np.minimum(wx, wz)
    over = field.y - top(field.x, field.z)
    # The edge between side and biting surface is rounded.
    r = 1.3 if v < 2 else 1.7
    a, b = side + r, over + r
    field.d = np.minimum(np.maximum(a, b), 0) + np.sqrt(np.maximum(a, 0) ** 2 + np.maximum(b, 0) ** 2) - r
    raw = field.surface()
    out = []
    for lod, tris in enumerate([950, 320, 90]):
        m = thin(raw, tris)
        y = m.v[:, 1]
        col = mixc(rgb("#b6a07c"), rgb("#c9bea4"), smooth01(4, 13, y))
        col = mixc(col, rgb("#bbb7a8"), smooth01(19, 25, y) * 0.55)
        if v == 2:
            fissure = np.maximum(np.exp(-((m.v[:, 0] / 0.8) ** 2)), np.exp(-((m.v[:, 2] / 0.75) ** 2)))
            col = mixc(col, rgb("#9a8260"), fissure * smooth01(17, 20, y) * 0.75)
        col = mixc(col, rgb("#c7b695"), smooth01(0.2, 0.6, vnoise(m.v * (1, 3, 1), 0.3, v)) * 0.35)
        m.paint(col=col, tile="smooth", fx=BANDS, amt=0.07, along=np.clip((y + 4) * 7 + 9 * vnoise(m.v, 0.22, v), 0, 255))
        rx, rz = wide[1] + 1.05, deep[1] + 1.15
        profile = [(1.22, -2.5), (1.2, 1.4), (1.09, 3.5), (0.98, 4.6), (0.9, 4.4)]
        segs = (28, 14, 7)[lod]
        gum = lathe(profile if lod < 2 else [profile[0], profile[2], profile[4]], segs)
        a = gum.a
        # Between two teeth the gum rises in a point.
        rise = np.where(gum.v[:, 1] > 1, 2.2 * np.abs(np.cos(a)) ** 5, 0)
        gum.v = gum.v * (rx, 1, rz) + np.stack([0 * a, rise, 0 * a], axis=1)
        gum.paint(col=mixc(rgb("#94545a"), rgb("#b97875"), smooth01(0, 5, gum.v[:, 1])), tile="smooth", fx=VELVET, amt=0.35)
        out.append(bake(join(m, gum), 4.0, 0.55, rays=20 if lod == 0 else 10, foot=6.0, foot_shade=0.6))
    return out


def cartilage(v):
    """A mound of smooth cartilage with the little rooms in it where its cells sit, two by two."""
    rnd = random.Random(55 + v)
    pits = []
    golden = math.pi * (3 - 5**0.5)
    for i in range(10):
        y = 0.93 - i * 0.082
        a = i * golden + v
        d = np.array([math.cos(a) * math.sqrt(1 - y * y), y, math.sin(a) * math.sqrt(1 - y * y)])
        pits.append((d, rnd.uniform(0.3, 0.4), rnd.uniform(0, TAU)))
    out = []
    for lod, sub in enumerate([3, 2, 1]):
        m = ico(sub)
        dirs = m.v.copy()
        hollow = np.zeros(m.n)
        lip = np.zeros(m.n)
        for d, size, _ in pits:
            far = np.linalg.norm(dirs - d, axis=1) / size
            hollow = np.maximum(hollow, 1 - smooth01(0.55, 1.0, far))
            lip = np.maximum(lip, np.exp(-(((far - 1.05) / 0.28) ** 2)))
        swell = 1 + 0.07 * vnoise(dirs, 2.2, v) - 0.2 * hollow + 0.04 * lip
        m.v = dirs * swell[:, None] * (6.7, 5.9, 6.7)
        col = mixc(rgb("#776a80"), rgb("#958292"), 0.5 + 0.6 * vnoise(dirs, 2.0, v))
        col = mixc(col, rgb("#7d6674"), hollow * 0.8)
        col = mixc(col, rgb("#a2909c"), lip * 0.6)
        m.paint(col=col, tile="smooth", fx=GLOSS, amt=0.35)
        parts = [m]
        if lod < 2:
            for d, size, turn in pits[: 10 if lod == 0 else 6]:
                side = np.cross(d, [0.3, 0.2, 0.9])
                side /= np.linalg.norm(side)
                other = np.cross(d, side)
                way = side * math.cos(turn) + other * math.sin(turn)
                for k in (-1, 1):
                    p = (d * 0.86 + way * k * size * 0.3) * (6.7, 5.9, 6.7)
                    c = ball(p, size * 1.75, 1 if lod == 0 else 0)
                    c.paint(col=rgb("#8d6a80"), tile="smooth", fx=GLOSS, amt=0.3)
                    parts.append(c)
        out.append(bake(join(*parts), 3.0, 0.6, rays=18 if lod == 0 else 10, foot=3.0, foot_shade=0.55))
    return out
