"""Weapons and pickups. A held weapon's grip is at the origin and it points forward (+Y)."""
import math
import random

from cells import y_shape
from kit import *  # noqa: F403


def two(dark, light, k=1.0):
    a, b = hexc(dark), hexc(light)
    return lambda p, no: mix(a, b, step(-0.4, 0.8, no.z) * k)


def spike():
    """A spike protein on a pole: a twisted stalk and a crown of three."""
    parts = []
    for k in range(3):
        pts = [(math.cos(i * 0.7 + k * 2.094) * 0.07, -1.2 + i * 0.17, math.sin(i * 0.7 + k * 2.094) * 0.07) for i in range(20)]
        parts.append(paint(tube(pts, 0.065, 6), two("#5a1470", "#c86ae0")))
        a = k * 2.094
        o = Vector((math.cos(a) * 0.15, 0, math.sin(a) * 0.15))
        parts.append(paint(ball(Vector((0, 2.2, 0)) + o, (0.17, 0.26, 0.17), 2), two("#c4163e", "#ff7a8a")))
        parts.append(paint(tube([Vector((0, 2.35, 0)) + o * 1.1, Vector((0, 3.05, 0)) + o * 0.5], [0.1, 0.01], 6), hexc("#ffe0e4")))
    return done(join(parts, "x"), "spike", 0.5, 0.4, ground=False)


def whip():
    pts, rad = [], []
    for i in range(34):
        t = i / 33
        pts.append((0.05 + 0.24 * t * math.sin(t * 19), -0.35 + t * 3.0, 0.24 * t * math.cos(t * 19)))
        rad.append(0.095 * (1 - 0.8 * t))
    parts = [paint(tube(pts, rad, 7), lambda p, no: mix(hexc("#1f7a3a"), hexc("#c8f05a"), step(-0.2, 2.4, p.y)))]
    # The motor a real flagellum turns on.
    for y, r in ((-0.5, 0.2), (-0.36, 0.28), (-0.2, 0.17)):
        parts.append(paint(tube([(0, y, 0), (0, y + 0.1, 0)], r, 12), two("#a8641a", "#ffd070")))
    return done(join(parts, "x"), "whip", 0.4, 0.4, ground=False)


def hammer():
    head = melt([ball((0, 1.85, 0), (0.46, 0.4, 0.42), 3), *[tube([(0, 1.85, 0), (math.cos(a) * 0.5, 1.9, math.sin(a) * 0.5), (math.cos(a) * 0.82, 2.0 + 0.1 * math.sin(a * 3), math.sin(a) * 0.82)], [0.26, 0.16, 0.05], 7) for a in [i / 7 * TAU for i in range(7)]]], 0.055, smooth=3, faces=900)
    parts = [paint(head, lambda p, no: mix(mix(hexc("#2a1610"), hexc("#7a4420"), step(-0.4, 0.8, no.z)), hexc("#ffd23f"), step(0.55, 0.78, math.hypot(p.x, p.z))))]
    parts.append(paint(tube([(0, -0.4, 0), (0, 1.6, 0)], 0.075, 7), hexc("#ffd23f")))
    for i in range(3):
        parts.append(paint(tube([(0, -0.34 + i * 0.62, 0), (0, -0.28 + i * 0.62, 0), (0, 0.14 + i * 0.62, 0), (0, 0.2 + i * 0.62, 0)], [0.09, 0.16, 0.16, 0.09], 9), two("#8a5426", "#ecc080")))
    return done(join(parts, "x"), "hammer", 0.45, 0.5, ground=False)


def platelets():
    ob = lathe([(0.02, 0.08), (0.3, 0.1), (0.5, 0.07), (0.58, 0), (0.5, -0.07), (0.3, -0.1), (0.02, -0.08)], 16, wobble=0.12, seed=4)
    parts = [paint(ob, lambda p, no: mix(hexc("#a86ad0"), hexc("#f4e0ff"), step(0.55, 0.15, math.hypot(p.x, p.y))))]
    for i in range(7):
        a = i / 7 * TAU
        parts.append(paint(tube([(math.cos(a) * 0.5, math.sin(a) * 0.5, 0), (math.cos(a) * 0.8, math.sin(a) * 0.8, 0)], [0.05, 0.012], 5), hexc("#7a3ab0")))
    return done(join(parts, "x"), "platelets", 0.3, 0.3, ground=False)


def antibody():
    return done(join(y_shape(0.95, two("#a81454", "#ff5a94"), two("#d86a1a", "#ffc05a")), "x"), "antibody", 0.35, 0.4, ground=False)


def tag():
    return done(join(y_shape(0.5, two("#5a2aa8", "#b088f0"), two("#d8306a", "#ff9ac0")), "x"), "tag", 0.3, 0.3, ground=False)


def acid():
    ob = lathe([(0.05, -0.42), (0.36, -0.34), (0.48, -0.05), (0.4, 0.22), (0.2, 0.4), (0.17, 0.52), (0.25, 0.6), (0.05, 0.56)], 18, wobble=0.07)
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    paint(ob, lambda p, no: mix(mix(hexc("#5a9a0a"), hexc("#d8ff3a"), step(-0.4, 0.2, p.z)), hexc("#ff9ab0"), step(0.28, 0.4, p.z)))
    drops = [paint(ball((x, y, z), r, 1), hexc("#f4ffb0")) for x, y, z, r in ((0.2, 0.28, 0.05, 0.09), (-0.12, 0.42, -0.1, 0.06), (0.3, 0.2, -0.2, 0.05))]
    return done(move(join([ob, *drops], "x"), (0, 0.3, 0), (-0.5, 0, 0)), "acid", 0.35, 0.4, ground=False, faces=600)


def phage_body():
    """A bacteriophage. It really does look like this."""
    parts = []
    head = ball((0, 0, 1.0), (0.3, 0.3, 0.38), 1)
    parts.append(paint(head, two("#1a7ab8", "#8ae4ff")))
    parts.append(paint(tube([(0, 0, 0.66), (0, 0, 0.6)], 0.17, 8), hexc("#ffd23f")))
    for i in range(5):
        parts.append(paint(tube([(0, 0, 0.6 - i * 0.075), (0, 0, 0.55 - i * 0.075)], 0.115, 8), two("#8a96b0", "#f0f6ff")))
    parts.append(paint(tube([(0, 0, 0.6), (0, 0, 0.16)], 0.07, 6), hexc("#4a5670")))
    parts.append(paint(tube([(0, 0, 0.24), (0, 0, 0.17)], 0.19, 6), hexc("#ffd23f")))
    for i in range(6):
        a = i / 6 * TAU + 0.5
        c, s = math.cos(a), math.sin(a)
        parts.append(paint(tube([(c * 0.15, s * 0.15, 0.22), (c * 0.45, s * 0.45, 0.56), (c * 0.72, s * 0.72, 0.0)], [0.035, 0.032, 0.02], 5), two("#1a7ab8", "#8ae4ff")))
    return parts


def phages():
    return done(join(phage_body(), "x"), "phages", 0.35, 0.3, ground=False)


def phage_trio():
    parts = []
    for i, (x, y) in enumerate(((-0.34, 0.5), (0.02, 0.95), (0.36, 0.5))):
        for q in phage_body():
            parts.append(move(q, (x, y, -0.35), (0, 0, i), 0.62))
    parts.append(paint(ball((0, 0.12, -0.18), (0.42, 0.42, 0.13), 2), two("#7a3ab0", "#d8a8ff")))
    return done(join(parts, "x"), "phage_trio", 0.3, 0.3, ground=False)


def histamine():
    """A mast cell about to go off."""
    ob = ball((0, 0, 0), 0.42, 3)
    parts = [paint(ob, two("#c8461a", "#ffa040"))]
    rnd = random.Random(3)
    for i in range(26):
        z = 1 - 2 * (i + 0.5) / 26
        a = i * 2.39996
        d = Vector((math.sqrt(1 - z * z) * math.cos(a), math.sqrt(1 - z * z) * math.sin(a), z))
        parts.append(paint(ball(d * 0.42, rnd.uniform(0.06, 0.11), 1), hexc("#8a1040" if i % 3 else "#ffe04a")))
    return done(join(parts, "x"), "histamine", 0.35, 0.3, ground=False)


def clot():
    ob = melt([ball((0, 0, 0), (0.38, 0.36, 0.34)), ball((0.2, 0.1, 0.18), 0.2, 2), ball((-0.2, -0.05, 0.14), 0.2, 2), ball((0.05, -0.2, -0.1), 0.2, 2)], 0.05, smooth=2, faces=380)
    parts = [paint(ob, two("#5a0614", "#d8283a"))]
    for i in range(6):
        a, b = i * 1.05, i * 1.7 + 0.5
        parts.append(paint(tube([(math.cos(a) * 0.44, math.sin(a) * 0.44, -0.2), (math.cos((a + b) / 2) * 0.3, math.sin((a + b) / 2) * 0.3, 0.38), (math.cos(b) * 0.46, math.sin(b) * 0.46, 0.05)], 0.035, 5), hexc("#ffe8b0")))
    return done(join(parts, "x"), "clot", 0.45, 0.3, ground=False)


def sugar():
    """Glucose: a six-sided ring with its bits sticking out."""
    parts = [paint(tube([(math.cos(i / 6 * TAU) * 0.4, 0, math.sin(i / 6 * TAU) * 0.4) for i in range(7)], 0.07, 6), hexc("#f4f4f4"))]
    for i in range(6):
        a = i / 6 * TAU
        c, s = math.cos(a), math.sin(a)
        parts.append(paint(ball((c * 0.4, 0, s * 0.4), 0.17, 2), two("#d81a3a", "#ff6a7a") if i == 0 else two("#ff8a1a", "#ffd23f")))
        out = 0.66 if i % 2 else 0.6
        parts.append(paint(ball((c * out, 0.12 if i % 2 else -0.12, s * out), 0.105, 1), hexc("#ffffff")))
    return done(join(parts, "x"), "sugar", 0.3, 0.3, ground=False)


def membrane():
    """A stolen piece of cell membrane: two layers of heads with tails between."""
    parts = []
    head, tail = two("#1a8ad0", "#7ad8ff"), hexc("#ffe28a")
    for i in range(9):
        a = (i / 8 - 0.5) * 2.4
        for r, s in ((0.62, 1), (0.36, -1)):
            for y in (-0.18, 0, 0.18):
                parts.append(paint(ball((math.sin(a) * r, y, math.cos(a) * r - 0.4), 0.085, 1), head))
            parts.append(paint(tube([(math.sin(a) * r, 0, math.cos(a) * r - 0.4), (math.sin(a) * (r - 0.12 * s), 0, math.cos(a) * (r - 0.12 * s) - 0.4)], 0.05, 5, flat=3.4), tail))
    return done(join(parts, "x"), "membrane", 0.3, 0.3, ground=False)


def spore():
    """What a germ leaves behind when it has friends: a tough shell, waiting."""
    ob = lathe([(0.3, 0), (0.58, 0.16), (0.68, 0.6), (0.6, 1.05), (0.36, 1.36), (0.05, 1.46)], 18, wobble=0.04)
    modify(ob, "SUBSURF", levels=1, render_levels=1)
    parts = [paint(ob, lambda p, no: mix(hexc("#5a7a1a"), hexc("#e0f58a"), step(0, 1.4, p.z)))]
    for i in range(24):
        z = 1 - 1.7 * (i + 0.5) / 24
        a = i * 2.39996
        d = Vector((math.sqrt(1 - z * z) * math.cos(a), math.sqrt(1 - z * z) * math.sin(a), z))
        p = Vector((d.x * 0.62, d.y * 0.62, 0.7 + d.z * 0.72))
        parts.append(paint(tube([p, p + d * 0.2], [0.09, 0.01], 5), hexc("#3a5010")))
    return done(join(parts, "x"), "spore", 0.45, 0.6)


def pill():
    prof = [(0.05, -1.75)] + [(0.95 * math.cos(a), -0.85 + 0.95 * math.sin(a)) for a in (-1.2, -0.7, -0.2)] + [(0.95, -0.02), (1.02, 0.0), (1.02, 0.85)] + [(1.02 * math.cos(a), 0.85 + 1.02 * math.sin(a)) for a in (0.3, 0.8, 1.25)] + [(0.05, 1.88)]
    ob = move(lathe(prof, 22), (0, 0, 1.05), (0, math.pi / 2, 0.4))
    paint(ob, lambda p, no: mix(hexc("#fbfbf4"), hexc("#ff3a5a"), step(-0.05, 0.05, p.x * math.cos(0.4) + p.y * math.sin(0.4))))
    return done(ob, "pill", 0.35, 0.8)


def build():
    return [spike(), whip(), hammer(), platelets(), antibody(), tag(), acid(), phages(), phage_trio(), histamine(), clot(), sugar(), membrane(), spore(), pill()]
