"""The giant things: the mosquito everyone arrives on, and the doctor's needle."""
import math

from kit import *  # noqa: F403


def mosquito():
    """Seen from its own back. The flat middle of the thorax and abdomen, at z = 0, is where the germs ride."""
    body, band, leg = two("#3a2a3a", "#8a6a72"), hexc("#f4ecdc"), hexc("#2a1c28")
    parts = []
    thorax = ball((0, 6.4, -2.6), (4.4, 5.0, 3.3), 3)
    abdomen = tube([(0, 3, -2.7), (0, -2, -2.8), (0, -8, -2.9), (0, -14, -3.4), (0, -19, -4.4)], [3.2, 4.3, 4.2, 3.2, 0.9], 18, flat=0.66)
    flat = lambda p: Vector((p.x, p.y, min(p.z, -0.12)))  # noqa: E731
    warp(thorax, flat)
    warp(abdomen, flat)
    parts.append(paint(thorax, body))
    # Full of somebody's blood, which is how you got here.
    parts.append(paint(abdomen, lambda p, no: mix(mix(hexc("#7a0a1c"), hexc("#ff4a52"), step(-0.8, 0.6, no.z)), band, step(0.55, 0.85, math.sin(p.y * 1.35)))))
    parts.append(paint(ball((0, 12.8, -3.2), (2.1, 2.0, 1.9), 3), body))
    for s in (-1, 1):
        parts.append(paint(ball((s * 1.5, 13.3, -2.7), (1.15, 1.2, 1.3), 3), two("#0a5a4a", "#3affc0")))
        parts.append(paint(tube([(s * 0.8, 14.4, -2.4), (s * 2.6, 17.5, -0.8), (s * 4.4, 19.6, -1.4)], [0.2, 0.14, 0.05], 5), leg))
        for i in range(5):
            y = 15 + i * 1.1
            parts.append(paint(tube([(s * (1.1 + i * 0.75), y, -2.0 + i * 0.25), (s * (2.6 + i * 0.75), y + 1.2, -1.2 + i * 0.2)], [0.08, 0.02], 4), leg))
        for k, (y0, y1) in enumerate(((9, 17), (6, 5), (3, -9))):
            parts.append(paint(tube([(s * 3, y0, -4), (s * 10, (y0 + y1) / 2, 1.5 - k), (s * 15, y1, -9), (s * 17, y1 - 2 + k, -19)], [0.55, 0.42, 0.3, 0.14], 6), lambda p, no: mix(leg, band, step(0.7, 0.9, math.sin(p.z * 1.4 + p.x)))))
        bm = bmesh.new()
        pts = [(s * 2, 7, 0.4), (s * 9, 7.5, 2.4), (s * 20, 3.5, 4.4), (s * 25, -1.5, 4.8), (s * 23, -5.5, 4.2), (s * 12, -5, 2.4), (s * 4, 1.0, 0.6)]
        bm.faces.new([bm.verts.new(p) for p in pts])
        wing = from_bm(bm, "wing")
        modify(wing, "SOLIDIFY", thickness=0.12)
        modify(wing, "SUBSURF", levels=3, render_levels=3, subdivision_type="SIMPLE")
        parts.append(paint(wing, lambda p, no: mix(hexc("#d8f0ff"), hexc("#8a7a9a"), step(0.12, 0.0, abs(math.sin(p.x * 0.42 + p.y * 0.5))) + step(0.1, 0, abs(math.sin(p.y * 0.9))))))
    parts.append(paint(tube([(0, 14.4, -3.6), (0, 20, -7), (0, 27, -13)], [0.55, 0.34, 0.08], 7), leg))
    return done(join(parts, "m"), "mosquito", 0.35, 3, ground=False)


def two(dark, light):
    a, b = hexc(dark), hexc(light)
    return lambda p, no: mix(a, b, step(-0.5, 0.8, no.z))


def needle():
    """Point at the origin, cut at a slant, with the syringe far above."""
    steel = lambda p, no: mix(mix(hexc("#56627e"), hexc("#f2f8ff"), 0.5 + 0.5 * math.sin(math.atan2(p.y, p.x) * 3 + 0.6)), hexc("#ffffff"), step(9, 2, p.z) * 0.4)  # noqa: E731
    shaft = tube([(0, 0, z) for z in (0, 1, 2, 3.5, 5, 7, 9, 12, 30, 62)], 3.1, 26)

    def cut(p):
        # The bevel: everything on the +Y side of a slanted plane is pulled up to it.
        low = 2.55 * (p.y + 3.1) if p.z < 14 else 0
        return Vector((p.x, p.y, max(p.z, min(low, 15.8))))

    warp(shaft, cut)
    parts = [paint(shaft, steel)]
    parts.append(paint(lathe([(3.1, 58), (4.6, 60), (4.6, 66), (9, 70), (9, 74)], 24), hexc("#ff8a1f")))
    parts.append(paint(lathe([(9.6, 73), (9.6, 118)], 28), lambda p, no: mix(hexc("#b8f0ff"), hexc("#fff06a"), step(74, 100, p.z))))
    drop = lathe([(0.02, -2.2), (0.8, -1.6), (1.0, -0.9), (0.6, 0.1), (0.05, 1.2)], 12)
    parts.append(paint(move(drop, (0, -2.6, 0)), hexc("#ffe84a")))
    return done(join(parts, "n"), "needle", 0.3, 3, ground=False)


def build():
    return [mosquito(), needle()]
