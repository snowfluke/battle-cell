"""The six playable diseases as an electron microscope would show them, plus the spore capsule and the threads that
hold a germ. Nose toward -z, up +y, centre at the origin; the wall ball is 0.95, the look reaches about 1.5.

Every mesh has a near and a `_far` version. The shaders move the parts by their kind:

  kind       _DATA
  SKIN       parasite: (around, along, 0). prion: (ribbon, along, 0)
  EYE        the middle of that eye
  HAIR       the root of the hair
  VIRION     the middle of that virion
  FLAGELLUM  (along, which one, 0). Built straight; the shader winds it into a corkscrew
  TAIL       (along, 0, 0)
  SATELLITE  the middle of that piece
  MEMBRANE   nothing
"""
import math
import random

from mathutils import Vector, noise

from shapes import TAU, Mesh, ball, ico, orb, scatter, spike, spline, sweep

SKIN, EYE, HAIR, VIRION, FLAGELLUM, TAIL, SATELLITE, MEMBRANE = range(8)


def nz(p, scale, seed=0.0):
    return noise.noise(Vector((p[0] * scale + seed, p[1] * scale + seed * 1.7, p[2] * scale - seed)))


def eyes(m, centres, size, far):
    """A pair of narrow glowing slits looking forward, inner ends low, which is all it takes to say "villain"."""
    for c in centres:
        c = Vector(c)
        side = -1 if c.x < 0 else 1
        verts, faces = ico(0 if far else 1)
        out = []
        for v in verts:
            x, y = v.x * size * 1.15, v.y * size * 0.37
            a = 0.32 * side
            out.append(c + Vector((x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a), v.z * size * 0.4 + abs(v.x) * size * 0.25)))
        m.add(out, faces, (1.0, 0.0, EYE), tuple(c))


# ---------- Virus: a stolen membrane bubble full of spiked virions ----------


def virion(m, centre, r, spikes, level, far, rnd):
    c = Vector(centre)
    verts, faces = ico(0)
    turn = rnd.uniform(0, TAU)
    m.add([c + v * r for v in verts], faces, (0.86, 0.0, VIRION), tuple(c), level)
    for d in scatter(spikes, turn):
        # The crown of each spike is wider than its stalk: a thorn turned point-first into the ball.
        tip = c + d * r * 1.62
        # Sunk a little into the body, and closed on top, so it never looks like a loose flake.
        v, f = spike(tip, -d, r * 0.95, r * (0.3 if not far else 0.42))
        m.add(v, f + [(2, 1, 0)], (0.55, 1.0, VIRION), tuple(c), level)


def virus(far):
    m, skin = Mesh(), Mesh()
    rnd = random.Random(7)
    # Studding the skin, clear of the eyes in front.
    outer = [d for d in scatter(13 if not far else 9, 0.4) if not (d.z < -0.55 and abs(d.x) < 0.75 and -0.3 < d.y < 0.75)]
    for d in outer:
        virion(m, d * rnd.uniform(1.1, 1.18), 0.2 if not far else 0.24, 10 if not far else 6, 0, far, rnd)
    inner = []
    while len(inner) < (20 if not far else 6):
        p = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))) * 0.86
        if p.length < 0.86 and all((p - q).length > (0.42 if not far else 0.55) for q in inner):
            inner.append(p)
    for p in inner:
        virion(m, p, 0.175 if not far else 0.26, 8 if not far else 4, 0, far, rnd)
    # Each strain level: more of them pushing out through the skin.
    extra = [d for d in scatter(22, 2.1) if not (d.z < -0.45 and abs(d.y) < 0.8)]
    rnd.shuffle(extra)
    for i, d in enumerate(extra[: 10 if not far else 5]):
        virion(m, d * 1.34, 0.17 if not far else 0.22, 7 if not far else 4, i // (2 if not far else 1) + 1, far, rnd)
    eyes(m, [(-0.33, 0.2, -1.2), (0.33, 0.2, -1.2)], 0.17, far)

    verts, faces = orb((0, 0, 0), 1.0, *((28, 18) if not far else (10, 7)))
    skin.add([v * (1.13 + 0.045 * nz(v, 1.9, 3.0)) for v in verts], faces, (0.8, 0.0, MEMBRANE))
    return m, skin


# ---------- Bacterium: a rough hairy rod with a bundle of corkscrew flagella ----------

ROD_R, ROD_FRONT, ROD_BACK = 0.6, -0.8, 0.62


def rod_point(a, s):
    """s runs 0..1 from the front pole to the back pole, a is the angle around."""
    arc = math.pi / 2 * ROD_R
    total = arc * 2 + (ROD_BACK - ROD_FRONT)
    d = s * total
    if d < arc:
        t = d / ROD_R
        r, z, n = ROD_R * math.sin(t), ROD_FRONT - ROD_R * math.cos(t), (math.sin(t), -math.cos(t))
    elif d > total - arc:
        t = (total - d) / ROD_R
        r, z, n = ROD_R * math.sin(t), ROD_BACK + ROD_R * math.cos(t), (math.sin(t), math.cos(t))
    else:
        r, z, n = ROD_R, ROD_FRONT + d - arc, (1.0, 0.0)
    return Vector((math.cos(a) * r, math.sin(a) * r, z)), Vector((math.cos(a) * n[0], math.sin(a) * n[0], n[1]))


def bacterium(far):
    m = Mesh()
    rnd = random.Random(11)
    sides, rings = (22, 24) if not far else (9, 7)
    verts, faces = [rod_point(0, 0)[0]], []
    for j in range(1, rings):
        for i in range(sides):
            p, n = rod_point(i / sides * TAU, j / rings)
            # Wrinkled like a dried sausage skin, with a waist where it is about to divide.
            waist = 1 - 0.05 * math.exp(-((p.z - 0.05) / 0.16) ** 2)
            p = Vector((p.x * waist, p.y * waist, p.z))
            verts.append(p + n * (0.045 * nz(p, 4.2, 1.0) + 0.02 * nz(p, 9.0, 4.0)))
    verts.append(rod_point(0, 1)[0])
    end = len(verts) - 1
    for i in range(sides):
        j = (i + 1) % sides
        faces.append((0, 1 + j, 1 + i))
        faces.append((end, end - sides + i, end - sides + j))
    for r in range(rings - 2):
        for i in range(sides):
            a, b = 1 + r * sides + i, 1 + r * sides + (i + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    m.add(verts, faces, lambda i, p: (0.82 + 0.2 * nz(p, 5.0, 2.0), max(0.0, nz(p, 2.3, 6.0)), SKIN))

    if not far:
        for level, count in enumerate((60, 12, 12, 12, 12, 12)):
            for _ in range(count):
                root, n = rod_point(rnd.uniform(0, TAU), rnd.uniform(0.1, 0.9))
                n = (n + Vector((rnd.uniform(-0.4, 0.4), rnd.uniform(-0.4, 0.4), rnd.uniform(-0.2, 0.6)))).normalized()
                v, f = spike(root, n, rnd.uniform(0.2, 0.38), 0.022)
                m.add(v, f, (1.0, 0.0, HAIR), tuple(root), level)

    # Three flagella from the start, a fourth and fifth as the strain grows.
    for k, (angle, level) in enumerate(((math.pi / 2, 0), (math.pi * 1.17, 0), (math.pi * 1.83, 0), (0.0, 2), (math.pi, 4))):
        out = Vector((math.cos(angle), math.sin(angle), 0))
        base = out * 0.3 + Vector((0, 0, 1.06))
        axis = (out * 0.3 + Vector((0, 0, 1))).normalized()
        length = 3.1 if level == 0 else 2.6
        steps = 32 if not far else 14
        path = [base + axis * (length * i / steps) for i in range(steps + 1)]
        v, f, info = sweep(path, lambda t: 0.078 - 0.045 * t, 5 if not far else 3, cap=False)
        m.add(v, f, (0.95, 0.3, FLAGELLUM), lambda i, p, info=info, k=k: (info[i][0], k, 0.0), level)
    eyes(m, [(-0.23, 0.16, -1.34), (0.23, 0.16, -1.34)], 0.145, far)
    return m


# ---------- Fungus: a rough mould spore with buds and a germ tube ----------


def dome(m, centre, out, r, h, sides, paint):
    """One wart of the rough coat."""
    a = out.orthogonal().normalized()
    b = out.cross(a)
    verts, faces = [], []
    for ring, (rr, hh) in enumerate(((1.0, -0.25), (0.62, 0.72))):
        for k in range(sides):
            t = k / sides * TAU + ring * 0.3
            verts.append(centre + (a * math.cos(t) + b * math.sin(t)) * r * rr + out * h * hh)
    verts.append(centre + out * h)
    for k in range(sides):
        j = (k + 1) % sides
        faces.append((k, j, sides + j, sides + k))
        faces.append((sides + k, sides + j, sides * 2))
    m.add(verts, faces, paint)


def fungus(far):
    m = Mesh()
    rnd = random.Random(5)
    core = ico(2 if not far else 1)
    m.add([v * (0.95 + 0.04 * nz(v, 2.0, 9.0)) for v in core[0]], core[1], (0.66, 0.0, SKIN))
    for d in scatter(82 if not far else 26, 0.3):
        if d.z < -0.82 and abs(d.y) < 0.4:
            continue
        big = rnd.uniform(0.8, 1.25) * (1.0 if not far else 1.8)
        dome(m, d * 0.93, d, 0.125 * big, 0.17 * big, 5 if not far else 3, (1.0, rnd.uniform(0, 0.5), SKIN))
    for centre, r in (((0.7, 0.76, 0.2), 0.46), ((-0.98, 0.24, 0.3), 0.37), ((0.28, -0.98, 0.4), 0.29)):
        v, f = ico(2 if not far else 0)
        c = Vector(centre)
        m.add([c + p * r * (1 + 0.13 * nz(p, 3.5, r * 9) + 0.07 * nz(p, 8.0, r)) for p in v], f, lambda i, p: (0.8 + 0.35 * nz(p, 6.0), 0.25, SKIN))
    # The germ tube: a hypha growing out behind.
    steps, sides = (22, 11) if not far else (7, 5)
    path = spline([(0.05, -0.1, 0.75), (0.02, -0.14, 1.5), (-0.16, 0.02, 2.2), (-0.06, 0.2, 2.85)], steps)
    v, f, info = sweep(path, lambda t: 0.3 - 0.07 * t if t < 0.93 else 0.235 * max(0.25, 1 - ((t - 0.93) / 0.07) ** 2) ** 0.5, sides)
    m.add(v, f, lambda i, p: (0.95 - 0.25 * info[i][0], 0.3 + 0.6 * info[i][0], TAIL), lambda i, p: (info[i][0], 0.0, 0.0))
    # A chain of conidia for every strain level, the way a mould head carries them.
    for level, d in enumerate(((-0.42, 0.9, 0.1), (0.95, -0.15, 0.3), (-0.72, -0.68, 0.15), (0.12, 0.86, 0.5), (-0.86, 0.4, -0.3)), start=1):
        d = Vector(d).normalized()
        for k in range(4 if not far else 2):
            c = d * (1.14 + k * (0.19 if not far else 0.36)) + Vector((0, 0, k * k * 0.025))
            v, f = ball(c, (0.11 if not far else 0.18) * (1 - k * 0.08), 0)
            m.add(v, f, (1.0, 0.85, SATELLITE), tuple(c), level)
    eyes(m, [(-0.3, 0.12, -1.12), (0.3, 0.12, -1.12)], 0.17, far)
    return m


# ---------- Amoeba: one soft bag; the shader makes it flow and shows what is inside ----------

AMOEBA = Vector((0.98, 0.78, 1.12))


def amoeba(far):
    m = Mesh()
    v, f = ico(3 if not far else 2)
    m.add([Vector((p.x * AMOEBA.x, p.y * AMOEBA.y, p.z * AMOEBA.z)) for p in v], f, (1.0, 0.0, SKIN))
    for level in range(1, 6):
        a = level * 2.51
        c = Vector((math.cos(a) * 1.12, math.sin(a) * 0.82, 0.45 + 0.16 * level))
        v, f = ball(c, 0.13 + 0.01 * level, 1 if not far else 0)
        m.add(v, f, (1.0, 1.0, SATELLITE), tuple(c), level)
    d = Vector((0.33, 0.34, -0.88)).normalized()
    at = Vector((d.x * AMOEBA.x, d.y * AMOEBA.y, d.z * AMOEBA.z)) * 1.05
    eyes(m, [(-at.x, at.y, at.z), (at.x, at.y, at.z)], 0.17, far)
    return m


# ---------- Parasite: a malaria sporozoite, a slim twisted crescent ----------


def spine(t):
    """The middle line, front (t = 0) to back. It curves and twists, so it reads as a hook from behind too."""
    bend = math.sin(math.pi * t) * 1.22
    turn = 0.05 + 3.04 * t
    return Vector((math.cos(turn) * bend, math.sin(turn) * bend - 0.66, -2.15 + 4.3 * t))


def girth(t):
    if t < 0.4:
        return 0.055 + 0.315 * math.sin(t / 0.4 * math.pi / 2) ** 0.85
    return 0.37 - 0.29 * ((t - 0.4) / 0.6) ** 1.7


def parasite(far):
    m = Mesh()
    steps, sides = (50, 18) if not far else (16, 7)
    path = [spine(i / steps) for i in range(steps + 1)]
    v, f, info = sweep(path, girth, sides)
    m.add(v, f, lambda i, p: (1.0, math.exp(-((info[i][0] - 0.56) / 0.08) ** 2), SKIN), lambda i, p: (info[i][1], info[i][0], 0.0))
    if not far:
        # The apical rings it drills with.
        for t, r in ((0.045, 0.14), (0.085, 0.205)):
            c, d = spine(t), (spine(t + 0.02) - spine(t - 0.02)).normalized()
            a = d.orthogonal().normalized()
            ring = [c + (a * math.cos(k / 14 * TAU) + d.cross(a) * math.sin(k / 14 * TAU)) * r for k in range(15)]
            v, f, _ = sweep(ring, 0.028, 4, cap=False)
            m.add(v, f, (1.0, 1.0, SKIN), (0.0, t, 0.0))
    # A trailing thread that grows with the strain level.
    end, d = spine(1.0), (spine(1.0) - spine(0.93)).normalized()
    steps = 20 if not far else 8
    path = [end + d * (2.0 * i / steps) for i in range(steps + 1)]
    v, f, info = sweep(path, lambda t: 0.085 * (1 - t) + 0.014, 5 if not far else 3)
    m.add(v, f, (0.9, 0.7, TAIL), lambda i, p: (info[i][0], 0.0, 0.0), 1)
    for level in range(1, 6):
        a = level * 2.4
        c = spine(0.42 + level * 0.11) + Vector((math.cos(a) * 0.62, math.sin(a) * 0.62, 0.0))
        v, f = ball(c, (0.11, 0.11, 0.2), 1 if not far else 0)
        m.add(v, f, (0.95, 0.5, SATELLITE), tuple(c), level)
    head = spine(0.13)
    r = girth(0.13)
    eyes(m, [(head.x - r * 0.8, head.y + r * 0.6, head.z - 0.06), (head.x + r * 0.8, head.y + r * 0.6, head.z - 0.06)], 0.13, far)
    return m


# ---------- Prion: a tangle of twisted ribbons that should not exist ----------


def ribbon(m, path, width, thick, twist, index, level, light):
    """A flat diamond in section, each face its own strip, so the creases stay sharp. Its two edges are marked."""
    n = len(path)
    pts = [Vector(p) for p in path]
    up = Vector((0.2, 0.9, 0.3)).normalized()
    rings = []
    for i, p in enumerate(pts):
        t = i / (n - 1)
        d = (pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]).normalized()
        side = d.cross(up).normalized()
        up = side.cross(d).normalized()
        a = twist * t
        s, u = side * math.cos(a) + up * math.sin(a), up * math.cos(a) - side * math.sin(a)
        taper = max(0.02, min(1.0, min(t, 1 - t) * 4.2))
        rings.append((p + s * width * taper, p + u * thick * taper, p - s * width * taper, p - u * thick * taper, t))
    for a, b in ((0, 1), (1, 2), (2, 3), (3, 0)):
        verts, faces, along, edge = [], [], [], []
        for ring in rings:
            for corner in (a, b):
                verts.append(ring[corner])
                along.append(ring[4])
                edge.append(1.0 if corner in (0, 2) else 0.0)
        for i in range(n - 1):
            k = i * 2
            faces.append((k, k + 2, k + 3, k + 1))
        m.add(verts, faces, lambda i, p: (light, edge[i], SKIN), lambda i, p: (index, along[i], 0.0), level)


def prion(far):
    m = Mesh()
    rnd = random.Random(23)

    def point(r):
        while True:
            p = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1)))
            if 0.35 < p.length < 1:
                return p.normalized() * r

    def clear(path):
        # Nothing in front of the eyes.
        return all(not (p.z < -0.62 and abs(p.x) < 0.66 and abs(p.y - 0.1) < 0.45) for p in path)

    base, grown = 10 if not far else 8, 5
    index = 0
    while index < base + grown:
        level = max(0, index - base + 1)
        ends = [point(rnd.uniform(1.25, 1.55) + level * 0.07) for _ in range(2)]
        mids = [point(rnd.uniform(0.35, 0.95)) for _ in range(2)]
        path = spline([ends[0], *mids, ends[1]], 24 if not far else 8)
        if not clear(path):
            continue
        ribbon(m, path, rnd.uniform(0.13, 0.2) * (1.0 if not far else 1.3), 0.045, rnd.uniform(4.0, 8.5) * rnd.choice((-1, 1)), index, level, rnd.uniform(0.6, 1.05))
        index += 1
    # A knot at the heart of it, so it has a body to hit.
    v, f = ico(2 if not far else 1)
    m.add([p * (0.48 + 0.22 * nz(p, 2.6, 8.0)) for p in v], f, (0.3, 0.0, SKIN), (31.0, 0.5, 0.0))
    eyes(m, [(-0.27, 0.12, -1.02), (0.27, 0.12, -1.02)], 0.15, far)
    return m


# ---------- Spore and threads ----------


def spore():
    """What a fallen germ leaves in a team: a small hard capsule with a seam."""
    m = Mesh()
    v, f = ico(3)

    def shape(p):
        z = p.z * 0.52 + (0.3 if p.z > 0.02 else -0.3 if p.z < -0.02 else p.z * 15)
        seam = 1 - 0.16 * math.exp(-(p.z / 0.12) ** 2)
        k = seam * (0.5 + 0.035 * nz(p, 5.0, 2.0))
        return Vector((p.x * k, p.y * k, z))

    m.add([shape(p) for p in v], f, lambda i, p: (0.95 - 0.4 * math.exp(-(p.z / 0.12) ** 2), 0.3 * max(0.0, nz(p, 3.0, 5.0)), SKIN))
    return m


def threads():
    """Hyphae wound round a germ that is being held."""
    m = Mesh()
    rnd = random.Random(31)
    for k in range(6):
        axis = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1))).normalized()
        a = axis.orthogonal().normalized()
        b = axis.cross(a)
        start, sweep_by = rnd.uniform(0, TAU), rnd.uniform(3.8, 5.6)
        path = []
        for i in range(33):
            t = i / 32
            angle = start + sweep_by * t
            r = 1.38 + 0.09 * math.sin(t * 19 + k)
            path.append((a * math.cos(angle) + b * math.sin(angle)) * r + axis * (math.sin(t * 7 + k * 2) * 0.22))
        v, f, info = sweep(path, lambda t: 0.012 + 0.052 * math.sin(math.pi * t) ** 0.5, 4, cap=False)
        m.add(v, f, (1.0, 0.0, SKIN), lambda i, p, info=info, k=k: (k, info[i][0], 0.0))
    return m


def build():
    out = {}
    for far in (False, True):
        tail = "_far" if far else ""
        v, skin = virus(far)
        out["virus" + tail], out["virus_skin" + tail] = v, skin
        for name, make in (("bacterium", bacterium), ("fungus", fungus), ("amoeba", amoeba), ("parasite", parasite), ("prion", prion)):
            out[name + tail] = make(far)
    out["spore"] = spore()
    out["threads"] = threads()
    return out
