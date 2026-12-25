"""The skin: hairs with their cuticle of scales, flakes of dead skin, and the loops of capillaries that reach up under it."""
import math
import random

import numpy as np

from lib import PAVING, SCALES, VELVET, VESSELS, TAU, Mesh, bake, grid_faces, join, lathe, mixc, rgb, smooth01, spline, tube, vnoise

# The hair: how thick, how high, and how long one scale of its cuticle is. PROP_FRAG draws the same scales, so both use this wave.
THICK, HIGH, SCALE = 10.6, 420.0, 7.0


def wave(a):
    return 0.28 * math.sin(a * 3 + 1.7) + 0.17 * math.sin(a * 7)


def axis(y):
    """A hair is straight where one can run into it and leans away higher up."""
    k = float(smooth01(60, HIGH, y)) ** 1.6
    return np.array([30 * k, y, 8 * k])


def strand(rows, sides):
    """A hair made of rings. `rows`: for each, a function of the angle that gives height and radius."""
    verts = []
    for row in rows:
        for k in range(sides):
            a = k / sides * TAU
            y, r = row(a)
            x, _, z = axis(y)
            verts.append((x + math.cos(a) * r, y, z + math.sin(a) * r))
    faces = [(a, b, c) for a, b, c in grid_faces(len(rows), sides)]
    tip = len(verts)
    y, r = rows[-1](0)
    verts.append(tuple(axis(y + r * 1.4)))
    base = (len(rows) - 1) * sides
    faces += [(base + k, tip, base + (k + 1) % sides) for k in range(sides)]
    faces = [(a, c, b) for a, b, c in faces]
    return Mesh(verts, faces)


def thick(y):
    return THICK - 2.2 * float(smooth01(190, HIGH, y))


def hair(v):
    out = []
    for lod, (sides, scales, above) in enumerate([(28, 13, 13), (14, 0, 16), (7, 0, 6)]):
        rows = []
        for k in range(-1, scales):
            # Three rings for each scale: tucked in under the one below, along its back, and out at its free edge.
            for f, lift in ((0.07, 0.0), (0.55, 0.14), (0.96, 0.5)):
                rows.append(lambda a, k=k, f=f, lift=lift: ((y := SCALE * (k + f - wave(a))), thick(y) + lift))
        start = SCALE * (scales + 0.4) if scales else -10.0
        for i in range(above + 1):
            y = start + (HIGH - start) * (i / above) ** (1.0 if lod else 1.25)
            rows.append(lambda a, y=y: (y, thick(y)))
        m = strand(rows, sides)
        tone = vnoise(m.v * (1.0, 0.25, 1.0), 0.21, 3)
        col = mixc(rgb("#4f3529"), rgb("#7d5c48"), 0.5 + 0.8 * tone)
        m.paint(col=col, tile="smooth", fx=SCALES, amt=1.0)
        # The sheath of the root: the skin rises round the hair and clings to it.
        profile = [(14.6, -3.0), (13.3, 0.4), (12.2, 2.6), (11.45, 4.6), (11.0, 6.4), (10.5, 6.6)]
        if lod == 2:
            profile = [(14.2, -2.0), (11.4, 4.5), (10.4, 5.0)]
        collar = lathe(profile, sides if lod else 30, wobble=lambda y, a: 1 + (0.035 * math.sin(a * 11 + y) + 0.025 * math.sin(a * 17)) * (1 if y < 6 else 0))
        collar.paint(col=mixc(rgb("#ab7f72"), rgb("#caa595"), smooth01(1.5, 6.5, collar.v[:, 1])), tile="skin", fx=PAVING, amt=0.5)
        both = join(m, collar)
        out.append(bake(both, 7.0, 0.55, rays=18 if lod == 0 else 10, foot=18.0, foot_shade=0.55))
    return out


def plate(corners, size, segs, rings, curl, lift, seed, thick_=0.55):
    """A dead cell of the skin: flat, many-sided, ragged, and curled up at one side."""
    rnd = random.Random(seed)
    radii = [size * rnd.uniform(0.78, 1.0) for _ in range(corners)]
    way = rnd.uniform(0, TAU)

    def rim(a):
        # A rounded outline with lobes: the corners are worn off.
        u = a / TAU * corners
        i = int(u)
        f = (1 - math.cos((u - i) * math.pi)) / 2
        r = radii[i % corners] * (1 - f) + radii[(i + 1) % corners] * f
        r *= 1 + 0.05 * math.sin(a * 11 + seed)
        return np.array([math.cos(a), math.sin(a)]) * r

    def height(rho, a):
        return lift + curl * rho**3 * max(0.0, math.cos(a - way)) ** 2 + 0.3 * rho**2 * math.sin(a * 3 + seed) + 0.25 * math.sin(a * 2 + rho * 4 + seed) + 0.14 * rho * math.sin(a * 5 + rho * 9)

    sheets = []
    for down in (0.0, thick_):
        verts = [(0, height(0, 0) - down, 0)]
        for j in range(1, rings + 1):
            rho = j / rings
            for k in range(segs):
                a = k / segs * TAU
                x, z = rim(a) * rho
                x += rnd.uniform(-0.25, 0.25) * (j == rings)
                verts.append((x, height(rho, a) - down * (1 - 0.6 * (j == rings)), z))
        sheets.append(verts)
    n = len(sheets[0])
    faces = []
    for side, base in ((0, 0), (1, n)):
        for k in range(segs):
            j = (k + 1) % segs
            f = [(base, base + 1 + j, base + 1 + k)]
            for r in range(rings - 1):
                a, b = base + 1 + r * segs, base + 1 + (r + 1) * segs
                f += [(a + k, a + j, b + j), (a + k, b + j, b + k)]
            faces += [t[::-1] for t in f] if side else f
    last = 1 + (rings - 1) * segs
    for k in range(segs):
        j = (k + 1) % segs
        faces += [(last + k, last + j, n + last + j), (last + k, n + last + j, n + last + k)]
    return Mesh(sheets[0] + sheets[1], faces)


def flake(v):
    out = []
    for lod, (segs, rings) in enumerate([(28, 5), (14, 2), (7, 1)]):
        big = plate(7, 7.5, segs, rings, 0.8, 0.3, 4 + v)
        big.paint(col=mixc(rgb("#8b6655"), rgb("#ad8a75"), 0.5 + vnoise(big.v, 0.3, v)), tile="skin", fx=PAVING, amt=0.8)
        parts = [big]
        if lod < 2:
            small = plate(6, 4.4, max(8, segs // 2), max(1, rings - 2), 0.9, 0.55, 11 + v, 0.22).turn(1.7).move((1.8, 0.0, -1.3))
            small.paint(col=rgb("#b3917d"), tile="skin", fx=PAVING, amt=0.8)
            parts.append(small)
        out.append(bake(join(*parts), 2.5, 0.5, rays=16 if lod == 0 else 8, foot=2.0, foot_shade=0.55))
    return out


def loop(v):
    """Papillae of the dermis: a soft hummock, and in it the hairpins of capillaries that climb out of it and come down again."""
    out = []
    for lod, (segs, rows, sides) in enumerate([(18, 24, 6), (10, 10, 4), (7, 4, 3)]):
        hill = lathe([(5.2, -1.2), (4.3, 0.5), (3.0, 2.2), (1.7, 3.1), (0, 3.4)], segs, wobble=lambda y, a: 1 + 0.12 * math.sin(a * 3 + y + v) + 0.06 * math.sin(a * 7 - y))
        hill.paint(col=mixc(rgb("#a3736c"), rgb("#bd9488"), smooth01(0, 3.2, hill.v[:, 1])), tile="skin", fx=VESSELS, amt=0.75)
        parts = [hill]
        # One tall hairpin and, near the lens, two lower ones beside it.
        for i, (at, turn, tall) in enumerate([((0, 0), 0.6, 1.0), ((1.7, 0.9), 2.4, 0.66), ((-1.3, -1.6), 4.1, 0.72)][: 3 if lod < 2 else 1]):
            c, s = math.cos(turn), math.sin(turn)
            path = []
            for x, y, z in ((-1.3, -0.5, 0.2), (-1.1, 2.8, -0.4), (-0.6, 4.6, 0.5), (-0.95, 6.1, -0.2), (0, 7.2, 0.1), (1.0, 6.0, 0.3), (0.6, 4.4, -0.6), (1.2, 2.8, 0.4), (1.3, -0.5, -0.2)):
                path.append((at[0] + (x * c - z * s) * (0.7 + 0.3 * tall), y * tall + (1 - tall) * 1.6, at[1] + (x * s + z * c) * (0.7 + 0.3 * tall)))
            m = tube(spline(path, rows), 0.5 * (0.7 + 0.3 * tall), sides, cap=(False, False), wave=(lambda t, a: 0.06 * math.sin(t * 90)) if lod == 0 else None)
            # Fresh blood goes up, used blood comes down.
            m.paint(col=mixc(rgb("#99403c"), rgb("#6b4258"), smooth01(0.35, 0.65, m.t)), tile="smooth", fx=VELVET, amt=0.25)
            parts.append(m)
        out.append(bake(join(*parts), 2.0, 0.5, rays=16 if lod == 0 else 8, foot=2.5, foot_shade=0.55))
    return out
