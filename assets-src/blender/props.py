"""Organ scenery. Colours follow the stain a lab would use on that tissue: silver on amber for nerves,
trichrome red and blue for muscle and bone, magenta for liver, alcian blue for the gut's mucus cells.

Sizes must match the colliders in shared/human.ts.
"""
import math
import random

from kit import *  # noqa: F403

NUC, NUC_L = hexc("#4a1f8c"), hexc("#7d4cc4")


def neuron():
    """Golgi's silver stain: the whole cell in near-black, branches and all."""
    rnd = random.Random(5)
    parts = [ball((0, 0, 1.9), (1.65, 1.65, 1.75), 3)]
    ends = []
    for i in range(6):
        a = i / 6 * TAU + 0.3
        out = Vector((math.cos(a), math.sin(a), 0))
        parts.append(tube([out * 0.9 + Vector((0, 0, 1.0)), out * 1.7 + Vector((0, 0, 0.35)), out * 2.6 + Vector((0, 0, -0.3))], [0.62, 0.36, 0.2], 8))
    for i in range(5):
        a = i / 5 * TAU
        out = Vector((math.cos(a), math.sin(a), 0))
        p1, p2 = out * 0.7 + Vector((0, 0, 3.2)), out * 1.25 + Vector((0, 0, 4.4))
        parts.append(tube([out * 0.45 + Vector((0, 0, 2.7)), p1, p2], [0.5, 0.34, 0.24], 8))
        ends.append((p2, out))
    ob = melt(parts, 0.17, smooth=5, faces=1200)
    twigs = []
    for p, out in ends:
        for k in range(3):
            d = (out * rnd.uniform(0.2, 0.9) + Vector((rnd.uniform(-0.7, 0.7), rnd.uniform(-0.7, 0.7), 1))).normalized()
            mid = p + d * 1.0
            twigs.append(tube([p - Vector((0, 0, 0.2)), mid, mid + (d + Vector((rnd.uniform(-0.6, 0.6), rnd.uniform(-0.6, 0.6), 0.2))).normalized() * 1.1], [0.2, 0.12, 0.03], 5))
    ob = join([ob, *twigs], "n")
    dark, warm, glint = hexc("#23140f"), hexc("#5a3018"), hexc("#ffc84a")
    paint(ob, lambda p, no: mix(mix(dark, warm, step(-0.2, 0.9, no.z)), glint, 0.8 * step(4.9, 6.2, p.z)))
    return done(ob, "neuron", 0.5, 1.6, faces=1000)


def axon():
    """A nerve fibre in its insulation: fat sleeves with a thin gap between them."""
    parts = [paint(tube([(-7.6, 0, 0.8), (0, 0.1, 0.85), (7.6, 0, 0.8)], 0.42, 8), hexc("#ffd23f"))]
    for i in range(4):
        x = (i - 1.5) * 3.7
        sleeve = tube([(x - 1.65, 0, 0.82), (x - 1.45, 0, 0.82), (x, 0, 0.84), (x + 1.45, 0, 0.82), (x + 1.65, 0, 0.82)], [0.5, 0.86, 0.92, 0.86, 0.5], 14)
        parts.append(paint(sleeve, lambda p, no: mix(hexc("#6a3a1a"), hexc("#d89a4a"), step(-0.5, 0.8, no.z) + 0.15 * math.sin(p.x * 9))))
    return done(join(parts, "a"), "axon", 0.5, 1.4)


def synapse():
    knob = lathe([(2.6, -0.3), (2.5, 0.25), (2.1, 0.7), (1.5, 0.95), (1.2, 1.15), (0.7, 1.25), (0.05, 1.22)], 26, wobble=0.05)
    modify(knob, "SUBSURF", levels=1, render_levels=1)
    paint(knob, lambda p, no: mix(mix(hexc("#8a4a14"), hexc("#ffb52e"), step(0, 0.9, p.z)), hexc("#fff6a8"), step(1.4, 0.7, math.hypot(p.x, p.y))))
    dots = [paint(ball((math.cos(i * 2.4) * (0.5 + 0.2 * i ** 0.5 * 1.6), math.sin(i * 2.4) * (0.5 + 0.2 * i ** 0.5 * 1.6), 1.12 - i * 0.028), 0.15, 1), hexc("#2f7fe8")) for i in range(16)]
    return done(join([knob, *dots], "s"), "synapse", 0.45, 1.2, faces=900)


def fibre():
    """Muscle: long red bundles with the bands that make it striped."""
    parts = []
    for y, z, r in ((-0.55, 0.62, 0.68), (0.55, 0.62, 0.68), (0, 1.5, 0.74)):
        n = 27
        pts = [((i / (n - 1) - 0.5) * 10.8, y + 0.05 * math.sin(i), z) for i in range(n)]
        t = tube(pts, [r * min(1, 0.35 + 1.6 * min(i, n - 1 - i) / 6) for i in range(n)], 9)
        parts.append(paint(t, lambda p, no: mix(mix(hexc("#a81430"), hexc("#ff6a62"), step(-0.5, 0.8, no.z)), hexc("#7a0a22"), 0.55 * step(0.2, 0.9, math.sin(p.x * 7.6)))))
    for x, y in ((-3, -0.9), (1.4, 0.95), (3.6, -0.8)):
        parts.append(paint(ball((x, y, 1.15), (0.55, 0.2, 0.26), 2), NUC))
    parts.append(paint(tube([(-5.2, -0.1, 0.1), (0, 0, 0.12), (5.2, 0.1, 0.1)], 0.3, 6), hexc("#3f7fd6")))
    return done(join(parts, "f"), "fibre", 0.55, 1.2, faces=860)


def air(p, no, top):
    c = mix(hexc("#e88aa8"), hexc("#fff2f6"), step(-0.2, top, p.z))
    return mix(c, hexc("#c8325a"), 0.75 * step(0.075, 0.0, abs(nz(p, 0.75, 4))))


def alveoli():
    rnd = random.Random(3)
    sacs = [ball((0, 0, 2.5), 1.9, 3)]
    for i in range(9):
        a = i * 2.4
        z = 0.9 + (i % 3) * 1.25
        r = 1.9 - 0.25 * (i % 3)
        sacs.append(ball((math.cos(a) * r, math.sin(a) * r, z), rnd.uniform(1.0, 1.35), 2))
    ob = melt(sacs, 0.2, smooth=2, faces=1500)
    return done(paint(ob, lambda p, no: air(p, no, 4.2)), "alveoli", 0.75, 1.8, faces=900)


def alveolus():
    ob = lathe([(2.4, -0.3), (2.85, 0.6), (2.95, 1.6), (2.6, 2.4), (1.9, 2.75), (1.2, 2.6), (0.05, 2.45)], 28, wobble=0.04)
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    return done(paint(ob, lambda p, no: mix(air(p, no, 2.6), hexc("#8fe0ff"), 0.8 * step(2.0, 0.6, math.hypot(p.x, p.y)) * step(2.0, 2.5, p.z))), "alveolus", 0.5, 1.5, faces=1000)


def hepatocyte():
    ob = lathe([(2.45, -0.5), (2.5, 0), (2.5, 3.7), (2.36, 4.05), (2.05, 4.2), (0.05, 4.2)], 6)
    modify(ob, "BEVEL", width=0.16, segments=2, limit_method="ANGLE")
    modify(ob, "SUBSURF", levels=3, render_levels=3, subdivision_type="SIMPLE")

    def tone(p, no):
        r = math.hypot(p.x, p.y)
        c = mix(hexc("#7a2448"), hexc("#d8527e"), step(0, 4.2, p.z))
        c = mix(c, hexc("#ffb0a0"), 0.6 * step(0.1, 0.45, nz(p, 1.3, 7)))
        if no.z > 0.6:
            c = mix(c, hexc("#ffd8d8"), step(1.75, 2.2, r))
            c = mix(NUC, c, step(0.72, 0.9, r)) if r > 0.3 else NUC_L
        return c

    return done(paint(ob, tone), "hepatocyte", 0.5, 1.6, faces=460)


def villus():
    ob = lathe([(1.5, -0.5), (1.2, 0.5), (1.0, 2.0), (0.92, 4.0), (0.98, 5.6), (0.9, 6.8), (0.55, 7.4), (0.05, 7.6)], 13, wobble=0.14, seed=5)
    warp(ob, lambda p: Vector((p.x + 0.25 * math.sin(p.z * 0.5), p.y + 0.18 * math.cos(p.z * 0.6), p.z)))
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    paint(ob, lambda p, no: mix(mix(hexc("#d8487e"), hexc("#ffb3cc"), step(0, 5.5, p.z)), hexc("#1fa8bc"), step(0.32, 0.42, nz(p, 1.5, 6))))
    return done(ob, "villus", 0.45, 1.2, faces=420)


def goblet():
    """The cell that makes mucus: a wineglass full of blue."""
    ob = lathe([(1.25, -0.4), (0.95, 0.2), (0.62, 0.9), (0.6, 1.5), (1.05, 2.3), (1.62, 3.2), (1.7, 4.0), (1.4, 4.5), (0.9, 4.25), (0.05, 4.1)], 20, wobble=0.05)
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    paint(ob, lambda p, no: mix(mix(hexc("#ff9ac0"), hexc("#1692b0"), step(1.2, 2.4, p.z)), hexc("#9af0f4"), step(3.9, 4.5, p.z) + 0.5 * step(0.1, 0.5, nz(p, 1.4, 2)) * step(2, 3, p.z)))
    nucleus = paint(ball((0, 0, 1.2), (0.78, 0.78, 0.45), 2), NUC)
    return done(join([ob, nucleus], "g"), "goblet", 0.5, 1.4, faces=800)


def strut():
    """Spongy bone: struts that branch and join, with holes for the marrow."""
    legs = []
    for a in (0.3, 2.4, 4.5):
        c, s = math.cos(a), math.sin(a)
        legs.append(tube([(c * 2.0, s * 2.0, -0.6), (c * 1.35, s * 1.35, 1.6), (c * 0.5, s * 0.5, 3.4)], [0.72, 0.5, 0.62], 9))
    legs.append(tube([(0, 0, 3.0), (0.1, -0.1, 4.8), (-0.05, 0.1, 6.4)], [0.86, 0.66, 0.8], 10))
    for a in (1.2, 3.6, 5.6):
        c, s = math.cos(a), math.sin(a)
        legs.append(tube([(0, 0, 6.0), (c * 0.8, s * 0.8, 7.3), (c * 1.25, s * 1.25, 8.5)], [0.6, 0.48, 0.55], 9))
    legs.append(tube([(math.cos(i / 12 * TAU) * 1.12, math.sin(i / 12 * TAU) * 1.12, 8.3) for i in range(13)], 0.42, 8))
    ob = melt(legs, 0.17, smooth=4, faces=900)
    paint(ob, lambda p, no: mix(mix(hexc("#2f6fc8"), hexc("#a8d4ff"), step(-0.6, 0.8, no.z)), hexc("#ffffff"), 0.5 * step(0.05, 0.4, nz(p, 0.9, 3))))
    return done(ob, "strut", 0.7, 1.4, faces=620)


def stem_cell():
    ob = ball((0, 0, 1.4), (1.62, 1.62, 1.55), 3)
    push(ob, lambda p, no: 0.06 * nz(p, 2, 3))
    paint(ob, lambda p, no: mix(mix(hexc("#5a2aa0"), hexc("#a47ae0"), step(-0.4, 0.8, no.z)), hexc("#e6d4ff"), 0.8 * step(0.2, 0.45, nz(p, 1.3, 8))))
    return done(ob, "stem_cell", 0.5, 1.4, faces=700)


def fat():
    """A fat cell: one big drop of oil that has pushed everything else, nucleus included, to the edge."""
    ob = lathe([(2.3, -0.3), (2.85, 0.6), (2.9, 1.5), (2.5, 2.2), (1.7, 2.5), (0.05, 2.45)], 28, wobble=0.05)
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    paint(ob, lambda p, no: mix(mix(hexc("#e89a2a"), hexc("#fff0b8"), step(-0.1, 1.9, p.z)), hexc("#ffffff"), 0.7 * step(1.4, 0.3, (p - Vector((-0.8, 0.8, 2.6))).length)))
    nucleus = paint(ball((2.45, 0.8, 1.5), (0.38, 0.7, 0.34), 2), NUC)
    return done(join([ob, nucleus], "f"), "fat", 0.45, 1.5, faces=900)


def mushroom():
    stalk = [ball((0, 0, 0.2), (1.9, 1.9, 0.9), 2), ball((0, 0, 1.0), (1.2, 1.2, 1.1), 2), ball((0, 0, 2.2), (2.7, 2.7, 1.15), 3)]
    ob = melt(stalk, 0.2, smooth=6, faces=1100)
    paint(ob, lambda p, no: mix(mix(hexc("#e8d8b0"), hexc("#d86a2a"), step(1.2, 2.3, p.z)), hexc("#fff4d8"), step(0.25, 0.42, nz(p, 0.9, 2)) * step(1.8, 2.6, p.z)))
    return done(ob, "mushroom", 0.7, 1.5)


def fibrin():
    """The mesh of a blood clot: sticky threads with red cells caught in them."""
    rnd = random.Random(11)
    parts = []
    for _ in range(17):
        a, b = rnd.uniform(0, TAU), rnd.uniform(0, TAU)
        p, q = Vector((math.cos(a) * 1.7, math.sin(a) * 1.7, rnd.uniform(-0.4, 1.0))), Vector((math.cos(b) * 1.2, math.sin(b) * 1.2, rnd.uniform(2.4, 4.5)))
        mid = p.lerp(q, 0.5) + Vector((rnd.uniform(-0.4, 0.4), rnd.uniform(-0.4, 0.4), 0))
        parts.append(paint(tube([p, mid, q], [0.17, 0.12, 0.09], 5), lambda v, no: mix(hexc("#d8b46a"), hexc("#fff2c8"), step(-0.5, 0.7, no.z))))
    for i in range(9):
        a = i * 2.4
        disc = lathe([(0.02, 0.06), (0.4, 0.1), (0.66, 0.2), (0.78, 0), (0.66, -0.2), (0.4, -0.1), (0.02, -0.06)], 12)
        move(disc, (math.cos(a) * rnd.uniform(0.3, 1.1), math.sin(a) * rnd.uniform(0.3, 1.1), 0.5 + i * 0.42), (rnd.uniform(-1, 1), rnd.uniform(-1, 1), 0))
        parts.append(paint(disc, lambda v, no: mix(hexc("#8a0a1c"), hexc("#f04a48"), step(-0.4, 0.8, no.z))))
    return done(join(parts, "f"), "fibrin", 0.6, 1.4, faces=1000)


def plate(r, thick, seed, segs=22, rings=4, curl=0.4):
    bm = bmesh.new()
    top, bot = [], []
    rnd = random.Random(seed)
    spikes = [1 + rnd.uniform(-0.2, 0.12) for _ in range(segs)]
    for side, store in ((1, top), (-1, bot)):
        for k in range(1, rings + 1):
            t = k / rings
            ring = []
            for i in range(segs):
                a = i / segs * TAU
                edge = 0.92 + 0.12 * nz((math.cos(a) * 2, math.sin(a) * 2, 0), 1, seed) + (spikes[i] - 1) * t**4
                x, y = math.cos(a) * r * t * edge, math.sin(a) * r * t * edge
                lift = curl * t**4 * (0.55 + 0.9 * nz((math.cos(a), math.sin(a), 3), 1.2, seed))
                ring.append(bm.verts.new((x, y, lift + side * thick * 0.5 * (1 - 0.72 * t**5))))
            store.append(ring)
    ct, cb = bm.verts.new((0, 0, thick * 0.5)), bm.verts.new((0, 0, -thick * 0.5))
    for i in range(segs):
        j = (i + 1) % segs
        bm.faces.new((ct, top[0][i], top[0][j]))
        bm.faces.new((cb, bot[0][j], bot[0][i]))
        for k in range(rings - 1):
            bm.faces.new((top[k][i], top[k + 1][i], top[k + 1][j], top[k][j]))
            bm.faces.new((bot[k][j], bot[k + 1][j], bot[k + 1][i], bot[k][i]))
        bm.faces.new((top[-1][i], bot[-1][i], bot[-1][j], top[-1][j]))
    return paint(from_bm(bm, "plate"), lambda p, no: mix(mix(hexc("#f0a07a"), hexc("#ffe6cc"), step(-0.3, 0.8, no.z)), hexc("#c8644a"), 0.5 * step(0.05, 0.0, abs(nz(p, 0.6, seed)))))


def keratin():
    layers = [move(plate(2.75 - i * 0.12, 0.44, 11 + i), (0.25 * math.sin(i * 2.4), 0.25 * math.cos(i * 1.9), 0.2 + i * 0.49), (0.09 * math.sin(i * 3), 0.09 * math.cos(i * 2), i * 1.1)) for i in range(6)]
    return done(join(layers, "k"), "keratin", 0.7, 1.4, faces=560)


def ink():
    """Tattoo pigment, clumped where a macrophage swallowed it and gave up."""
    rnd = random.Random(21)
    tones = [hexc(c) for c in ("#10182e", "#0f7a5a", "#d81e3a", "#1f4fd0", "#10182e")]
    parts = []
    for i in range(11):
        a = i * 2.4
        b = ball((math.cos(a) * rnd.uniform(0.1, 0.8), math.sin(a) * rnd.uniform(0.1, 0.8), rnd.uniform(0.3, 1.7)), rnd.uniform(0.35, 0.62), 1)
        push(b, lambda p, no: 0.1 * nz(p, 3, 4))
        parts.append(paint(b, lambda p, no, c=tones[i % 5]: mix(c, c * 2 + Vector((0.05,) * 3), step(0, 1, no.z))))
    return done(join(parts, "i"), "ink", 0.6, 1)


def collagen():
    """Rope that holds the body together: three strands wound round each other."""
    parts = []
    for k in range(3):
        pts = [(math.cos(i * 0.42 + k * 2.094) * (0.62 - i * 0.008), math.sin(i * 0.42 + k * 2.094) * (0.62 - i * 0.008), -0.5 + i * 0.31) for i in range(25)]
        parts.append(paint(tube(pts, 0.56, 8), lambda p, no, k=k: mix(hexc(("#2f8fb8", "#3fa8c8", "#2878a8")[k]), hexc("#d0f4ff"), step(-0.4, 0.9, no.z))))
    return done(join(parts, "c"), "collagen", 0.6, 1.2, faces=640)


def mitochondrion():
    ob = tube([(-0.62, 0, 0.3), (-0.5, 0, 0.32), (0, 0.05, 0.36), (0.5, 0, 0.32), (0.62, 0, 0.3)], [0.06, 0.26, 0.3, 0.26, 0.06], 8)
    return done(paint(ob, lambda p, no: mix(mix(hexc("#d8541a"), hexc("#ffb060"), step(-0.4, 0.8, no.z)), hexc("#8a2408"), 0.8 * step(0.4, 0.9, math.sin(p.x * 16)))), "mitochondrion", 0.4, 0.5)


def vesicle():
    return done(paint(ball((0, 0, 0.3), 0.36, 2), lambda p, no: mix(hexc("#2f9a8a"), hexc("#c8fff0"), step(-0.4, 0.8, no.z))), "vesicle", 0.4, 0.5)


def build():
    return [neuron(), axon(), synapse(), fibre(), alveoli(), alveolus(), hepatocyte(), villus(), goblet(), strut(), stem_cell(), fat(), mushroom(), fibrin(), keratin(), ink(), collagen(), mitochondrion(), vesicle()]
