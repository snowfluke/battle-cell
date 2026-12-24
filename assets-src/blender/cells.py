"""The body's own cells: the immune system, the cells germs infect, and red blood cells.

White blood cells are drawn the way a stained slide shows them: pale, with a purple nucleus.
All face +Y.
"""
import math
import random

from germs import INK, MAW, TOOTH, WHITE, fingers
from kit import *  # noqa: F403

PALE, CREAM_, NUC, NUC_L = hexc("#e4dcf4"), hexc("#fbf6ff"), hexc("#4a1f8c"), hexc("#7d4cc4")


def stained(lobes, reach, base=PALE, light=CREAM_):
    """Pale cytoplasm, with the nucleus showing through wherever a lobe comes near the skin."""

    def tone(p, no):
        d = min((p - Vector(c)).length - r for c, r in lobes)
        c = mix(base, light, step(-0.5, 0.8, no.z))
        dots = step(0.3, 0.5, nz(p, 5, 3)) * 0.35
        c = mix(c, hexc("#c89ad8"), dots)
        return mix(mix(NUC, NUC_L, step(-0.2, 0.6, no.z)), c, step(0, reach, d))

    return tone


def stern(x, y, z, r, sx, glow="#120616"):
    """Officers of the body: narrow eyes under a flat brow."""
    c = Vector((sx * x, y, z))
    parts = [paint(ball(c, (r, r * 0.6, r * 0.62), 2), WHITE), paint(ball(c + Vector((0, r * 0.45, -r * 0.05)), (r * 0.42, r * 0.3, r * 0.42), 2), hexc(glow))]
    parts.append(paint(tube([(sx * (x - r * 1.1), y + r * 0.4, z + r * 0.35), (sx * (x + r * 1.15), y + r * 0.2, z + r * 0.75)], [r * 0.3, r * 0.26], 6), NUC))
    return parts


def neutrophil():
    rnd = random.Random(1)
    body = [ball((0, 0, 0.95), (0.88, 0.9, 0.82), 3)]
    for i in range(7):
        a = i / 7 * TAU
        body.append(ball((math.cos(a) * 0.62, math.sin(a) * 0.62, 0.35 + rnd.uniform(0, 0.15)), rnd.uniform(0.3, 0.42), 2))
    ob = melt(body, 0.09, smooth=7, faces=900)
    lobes = [((-0.42, -0.34, 1.42), 0.3), ((0.12, -0.5, 1.5), 0.3), ((0.5, -0.1, 1.4), 0.28)]
    push(ob, lambda p, no: 0.16 * max(step(0.45, 0, (p - Vector(c)).length - r) for c, r in lobes))
    paint(ob, stained(lobes, 0.24))
    face = [q for sx in (-1, 1) for q in stern(0.3, 0.8, 1.12, 0.17, sx)]
    return done(join([ob, *face, paint(tube([(-0.2, 0.92, 0.72), (0, 0.97, 0.76), (0.2, 0.92, 0.72)], [0.03, 0.045, 0.03], 6), MAW)], "x"), "neutrophil", 0.5, 0.8)


def macrophage():
    rnd = random.Random(9)
    body = [ball((0, -0.2, 1.8), (1.9, 1.8, 1.6), 3), ball((0, 0.9, 1.2), (1.4, 1.0, 0.9), 3)]
    for i in range(12):
        a = i / 12 * TAU
        body.append(ball((math.cos(a) * 1.7, math.sin(a) * 1.6 - 0.1, rnd.uniform(0.2, 0.5)), rnd.uniform(0.45, 0.7), 2))
    for i in range(12):
        a, e = rnd.uniform(0, TAU), rnd.uniform(0.2, 1.3)
        body.append(ball((math.cos(a) * math.cos(e) * 1.75, math.sin(a) * math.cos(e) * 1.65 - 0.2, 1.8 + math.sin(e) * 1.5), rnd.uniform(0.25, 0.45), 2))
    ob = melt(body, 0.17, smooth=5, faces=1900)

    def gape(p):
        # A wide open mouth in front: it eats by simply closing round things.
        d = math.hypot(p.x / 1.05, (p.z - 1.25) / 0.62)
        if p.y > 0.6:
            p.y -= 1.35 * step(1.0, 0.55, d)
        return p

    warp(ob, gape)
    lobes = [((-0.5, -1.3, 2.7), 0.62), ((0.45, -1.35, 2.65), 0.62)]
    base = stained(lobes, 0.5, hexc("#d8cdf0"))
    paint(ob, lambda p, no: mix(base(p, no), MAW, step(1.02, 0.72, math.hypot(p.x / 1.05, (p.z - 1.25) / 0.62)) if p.y > 0.0 and no.y > -0.4 else 0))
    face = [q for sx in (-1, 1) for q in stern(0.62, 1.45, 2.35, 0.3, sx)]
    # Leftovers: bits of germ still being digested.
    bits = [paint(ball((x, y, z), r, 2), hexc(c)) for x, y, z, r, c in ((-1.5, -0.5, 2.3, 0.22, "#7ab82a"), (1.55, 0.1, 1.9, 0.18, "#e8731f"), (1.2, -0.9, 2.7, 0.2, "#d1306a"))]
    for s in (-1, 1):
        arm = tube([(s * 1.5, 0.4, 1.2), (s * 1.9, 1.3, 1.1), (s * 1.5, 2.2, 1.0)], [0.5, 0.42, 0.28], 10)
        bits.append(paint(arm, lambda p, no: mix(PALE, CREAM_, step(-0.4, 0.8, no.z))))
        bits += fingers(Vector((s * 1.5, 2.15, 1.0)), s, 0.2, 3, 0.55, PALE)
    return done(join([ob, *face, *bits], "x"), "macrophage", 0.6, 1.4)


def tcell():
    body = ball((0, 0, 1.12), (1.0, 1.0, 0.98), 4)
    push(body, lambda p, no: 0.05 * nz(p, 4, 2))
    thin(body, 900)
    lobes = [((0, -0.35, 1.3), 0.95)]
    paint(body, stained(lobes, 0.22, hexc("#c9e4f4"), hexc("#f2fbff")))
    parts = [body]
    c = Vector((0, 0, 1.12))
    for i in range(40):
        z = 1 - 2 * (i + 0.5) / 40
        a = i * 2.39996
        d = Vector((math.sqrt(1 - z * z) * math.cos(a), math.sqrt(1 - z * z) * math.sin(a), z))
        if d.y > 0.62 or d.z < -0.7:
            continue
        parts.append(paint(tube([c + d * 0.94, c + d * 1.2], [0.05, 0.035], 5), hexc("#1f9ad0")))
        parts.append(paint(ball(c + d * 1.22, 0.075, 1), hexc("#0f5f9a")))
    for sx in (-1, 1):
        parts += stern(0.32, 0.88, 1.28, 0.2, sx, "#e0102a")
    legs = [paint(ball((math.cos(a) * 0.55, math.sin(a) * 0.55, 0.2), (0.24, 0.24, 0.2), 2), hexc("#c9e4f4")) for a in (0.8, 2.3, 3.9, 5.5)]
    return done(join([*parts, *legs], "x"), "tcell", 0.45, 0.8)


def y_shape(size, tone, tone2):
    """An antibody: the stem and two arms, each ending in the part that recognises you."""
    parts = [paint(tube([(0, -0.9 * size, 0), (0, 0, 0)], 0.17 * size, 8, flat=0.7), tone)]
    for sx in (-1, 1):
        parts.append(paint(tube([(0, -0.02, 0), (sx * 0.62 * size, 0.62 * size, 0)], [0.17 * size, 0.16 * size], 8, flat=0.7), tone))
        parts.append(paint(tube([(sx * 0.56 * size, 0.56 * size, 0), (sx * 0.95 * size, 0.95 * size, 0)], [0.2 * size, 0.13 * size], 8, flat=0.8), tone2))
        parts.append(paint(tube([(sx * 0.42 * size, 0.2 * size, 0), (sx * 0.82 * size, 0.6 * size, 0)], [0.11 * size, 0.1 * size], 7, flat=0.8), tone2))
    return parts


def bcell():
    body = ball((0, 0, 1.5), (1.45, 1.45, 1.35), 4)
    push(body, lambda p, no: 0.05 * nz(p, 3, 7))
    thin(body, 900)
    paint(body, stained([((0.1, -0.3, 1.9), 1.15)], 0.3, hexc("#f4d8ec"), hexc("#fff4fb")))
    parts = [body, paint(lathe([(1.9, -0.3), (1.6, 0.15), (1.0, 0.45), (0.8, 0.7)], 18, wobble=0.2), hexc("#b99ae0"))]
    c = Vector((0, 0, 1.5))
    for i in range(13):
        z = 0.95 - 1.15 * (i + 0.5) / 13
        a = i * 2.39996 + 0.4
        d = Vector((math.sqrt(1 - z * z) * math.cos(a), math.sqrt(1 - z * z) * math.sin(a), z))
        if d.y > 0.6 and d.z < 0.6:
            continue
        for q in y_shape(0.42, hexc("#d8306a"), hexc("#ff8fb8")):
            q.data.transform(d.to_track_quat("Y", "Z").to_matrix().to_4x4())
            parts.append(move(q, c + d * 1.72))
    for sx in (-1, 1):
        parts += stern(0.42, 1.28, 1.75, 0.24, sx)
    return done(join(parts, "x"), "bcell", 0.45, 1)


def twin():
    a, b = Vector((0, -0.5, 0.62)), Vector((0, 0.42, 0.86))
    pts = [a.lerp(b, i / 10) for i in range(11)]
    body = tube([a + (a - b) * 0.16, *pts, b + (b - a) * 0.16], [0.03, *[0.36 * math.sqrt(max(0.03, 1 - abs(i / 5 - 1) ** 5)) for i in range(11)], 0.03], 14)
    parts = [paint(body, lambda p, no: mix(hexc("#5f9a2a"), hexc("#c8f05a"), step(-0.4, 0.8, no.z)))]
    for i in range(14):
        w = i * 2.4
        p = a.lerp(b, (i + 0.5) / 14)
        d = Vector((math.cos(w), 0, math.sin(w)))
        parts.append(paint(tube([p + d * 0.32, p + d * 0.52], [0.025, 0.006], 4), hexc("#3a5f1a")))
    parts.append(paint(tube([(0.12 * math.sin(i * 0.9), -0.6 - i * 0.12, 0.6) for i in range(8)], [0.045 - i * 0.005 for i in range(8)], 5), hexc("#3a5f1a")))
    for sx in (-1, 1):
        parts.append(paint(ball((sx * 0.15, 0.68, 0.96), 0.12, 2), WHITE))
        parts.append(paint(ball((sx * 0.15, 0.78, 0.95), 0.055, 1), INK))
        for y in (-0.25, 0.25):
            parts.append(paint(tube([(sx * 0.25, y, 0.5), (sx * 0.42, y, 0.05)], [0.09, 0.07], 6), hexc("#5f9a2a")))
    parts.append(paint(tube([(-0.12, 0.76, 0.74), (0.12, 0.76, 0.74)], 0.03, 6), TOOTH))
    return done(join(parts, "x"), "twin", 0.4, 0.5)


def healthy():
    """A body cell worth breaking into: plump, pink, with its nucleus on show."""
    ob = lathe([(1.9, -0.4), (1.86, 0.5), (1.72, 1.5), (1.4, 2.4), (0.9, 2.95), (0.05, 3.15)], 26, wobble=0.09, seed=4)
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    pink, light = hexc("#ff9ac0"), hexc("#ffe2ee")

    def tone(p, no):
        c = mix(pink, light, step(-0.2, 0.9, no.z) * 0.7 + 0.3 * step(0.0, 0.5, nz(p, 1.3, 3)))
        c = mix(c, hexc("#ff7a3a"), 0.8 * step(0.34, 0.46, nz(p, 1.7, 9)))
        d = (p - Vector((0.25, 0.2, 2.7))).length
        return mix(mix(NUC, NUC_L, step(0.3, 0.9, no.z)), c, step(0.95, 1.12, d))

    paint(ob, tone)
    return done(ob, "cell_healthy", 0.5, 1.5, faces=620)


def husk():
    ob = lathe([(2.0, -0.4), (1.95, 0.4), (1.9, 1.3), (1.75, 2.2), (1.5, 2.9), (1.2, 2.5), (1.0, 1.2), (0.05, 0.9)], 26, wobble=0.22, seed=8)
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    push(ob, lambda p, no: 0.3 * nz(p, 1.1, 2) * step(0.8, 2.4, p.z))
    paint(ob, lambda p, no: mix(mix(hexc("#4f6a1a"), hexc("#a8c23a"), step(-0.3, 0.8, no.z)), hexc("#2a1a2a"), 0.9 * step(1.4, 0.7, math.hypot(p.x, p.y)) * step(0.5, 1.2, p.z) + 0.8 * step(0.25, 0.45, nz(p, 1.2, 5))))
    return done(ob, "cell_husk", 0.6, 1.5, faces=620)


def rbc():
    ob = lathe([(0.02, 0.1), (0.35, 0.14), (0.62, 0.26), (0.85, 0.24), (0.98, 0.0), (0.85, -0.24), (0.62, -0.26), (0.35, -0.14), (0.02, -0.1)], 20)
    paint(ob, lambda p, no: mix(hexc("#a80f22"), hexc("#ff5a4f"), step(0.2, 0.75, math.hypot(p.x, p.y))))
    return done(ob, "rbc", 0.2, 0.4, ground=False, faces=200)


def build():
    return [neutrophil(), macrophage(), tcell(), bcell(), twin(), healthy(), husk(), rbc()]
