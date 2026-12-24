"""Makes every sound in the game from noise, sines and filters. Output: public/audio/*.mp3 and loops.json.

Run: bun run assets:audio   (needs uv and ffmpeg)
"""
import json
import os
import subprocess
import sys
import tempfile
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

SR = 44100
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "public", "audio")
rng = np.random.default_rng(7)
TAU = 2 * np.pi


def T(d):
    return np.arange(int(d * SR)) / SR


def noise(d):
    return rng.uniform(-1, 1, int(d * SR))


def filt(x, kind, f, order=2):
    return sosfilt(butter(order, np.array(f) / (SR / 2), kind, output="sos"), x)


def lp(x, f, o=2):
    return filt(x, "low", f, o)


def hp(x, f, o=2):
    return filt(x, "high", f, o)


def bp(x, a, b, o=2):
    return filt(x, "band", [a, b], o)


def env(d, a=0.003, curve=5.0):
    """Quick attack, exponential fall that reaches silence at d."""
    t = T(d)
    e = np.exp(-curve * t / d) * (1 - t / d)
    n = max(1, int(a * SR))
    e[:n] *= np.linspace(0, 1, n)
    return e


def swell(d, peak=0.5, p=2.0):
    t = np.linspace(0, 1, int(d * SR))
    return np.where(t < peak, (t / peak) ** p, ((1 - t) / (1 - peak)) ** p)


def sweep(d, f0, f1, curve=1.0, wobble=0.0, rate=0.0):
    t = np.linspace(0, 1, int(d * SR))
    f = f0 * (f1 / f0) ** (t**curve)
    if wobble:
        f = f * (1 + wobble * np.sin(TAU * rate * t * d))
    return np.sin(TAU * np.cumsum(f) / SR)


def moving_bp(x, centres, q=3.0):
    """Band-pass whose centre moves, done as a state-variable filter."""
    f = np.interp(np.linspace(0, 1, len(x)), np.linspace(0, 1, len(centres)), centres)
    g = 2 * np.sin(np.pi * np.minimum(f, SR / 7) / SR)
    low = band = 0.0
    out = np.empty(len(x))
    damp = 1 / q
    for i in range(len(x)):
        low += g[i] * band
        high = x[i] - low - damp * band
        band += g[i] * high
        out[i] = band
    return out


def mix(*parts):
    """(signal, start seconds, gain) triples."""
    n = max(int(s * SR) + len(x) for x, s, _ in parts)
    out = np.zeros(n)
    for x, s, g in parts:
        i = int(s * SR)
        out[i : i + len(x)] += x * g
    return out


def room(x, d=0.35, wet=0.25, dark=2500):
    ir = lp(noise(d), dark) * np.exp(-6 * T(d) / d)
    ir /= np.sqrt(np.sum(ir**2))
    y = fftconvolve(x, ir)
    out = np.zeros(len(y))
    out[: len(x)] = x
    return out + y * wet


def drive(x, k=2.0):
    return np.tanh(x * k) / np.tanh(k)


def norm(x, peak=0.85):
    x = x - np.mean(x)
    x = x / (np.max(np.abs(x)) + 1e-9) * peak
    n = min(len(x) // 4, 200)
    x[-n:] *= np.linspace(1, 0, n)
    return x


# ---------- Wet and crunchy building blocks ----------


def squelch(d=0.22, lo=350, hi=1600, wet=1.0):
    """Two filters sliding in opposite directions over noise: the sound of something moist giving way."""
    n = noise(d) * env(d, 0.004, 4)
    a = moving_bp(n, [lo, hi, lo * 1.4], 6)
    b = moving_bp(n, [hi * 1.5, lo * 1.2, hi], 5)
    bubbles = np.zeros(len(n))
    for _ in range(int(9 * wet)):
        s = rng.uniform(0, d * 0.7)
        f = rng.uniform(400, 1500)
        bd = rng.uniform(0.015, 0.04)
        b1 = sweep(bd, f, f * rng.uniform(1.4, 2.2)) * env(bd, 0.002, 3)
        i = int(s * SR)
        bubbles[i : i + len(b1)] += b1[: len(bubbles) - i] * rng.uniform(0.2, 0.6)
    return a + 0.7 * b + 0.5 * bubbles


def crunch(d=0.14, grains=16, f=(1800, 6500)):
    out = np.zeros(int(d * SR))
    for _ in range(grains):
        s = rng.uniform(0, d * 0.75)
        g = rng.uniform(0.004, 0.018)
        x = bp(noise(g + 0.004), f[0], f[1]) [: int(g * SR)] * env(g, 0.0005, 5)
        i = int(s * SR)
        n = min(len(x), len(out) - i)
        out[i : i + n] += x[:n] * rng.uniform(0.3, 1) * (1 - s / d)
    return out


def thump(d=0.18, f0=150, f1=45):
    return sweep(d, f0, f1, 0.5) * env(d, 0.002, 4)


def whoosh(d=0.25, a=500, b=2600, c=700, q=1.6):
    return moving_bp(noise(d) * swell(d, 0.45, 1.6), [a, b, c], q)


def pop(f=500, d=0.05):
    return sweep(d, f, f * 2.4, 0.6) * env(d, 0.001, 4)


def pluck(f, d=0.4, bright=3.0):
    t = T(d)
    m = np.sin(TAU * f * 2.0 * t) * bright * np.exp(-14 * t)
    return np.sin(TAU * f * t + m) * env(d, 0.002, 4)


SOUNDS = {}


def sound(fn):
    SOUNDS[fn.__name__] = fn
    return fn


for i, (lo, hi) in enumerate([(260, 900), (300, 1050), (230, 820)]):
    SOUNDS[f"step{i}"] = lambda lo=lo, hi=hi: mix((squelch(0.09, lo, hi, 0.4), 0, 0.7), (thump(0.06, 130, 70), 0, 0.5))
for i, (lo, hi) in enumerate([(300, 1500), (380, 1900), (260, 1300)]):
    SOUNDS[f"hit{i}"] = lambda lo=lo, hi=hi: drive(mix((squelch(0.2, lo, hi), 0, 1.1), (thump(0.13, 210, 60), 0, 1.0), (crunch(0.08, 8), 0, 0.6)), 1.8)


@sound
def jump():
    return mix((sweep(0.16, 190, 620, 0.7, 0.05, 28) * env(0.16, 0.004, 3), 0, 0.8), (whoosh(0.16, 400, 1500, 900), 0, 0.3))


@sound
def land():
    return mix((thump(0.16, 140, 48), 0, 1), (squelch(0.14, 220, 800, 0.6), 0.005, 0.5))


@sound
def dash():
    return mix((whoosh(0.3, 500, 3800, 600, 2.2), 0, 1), (sweep(0.2, 300, 900) * env(0.2, 0.01, 4), 0, 0.25))


@sound
def climb():
    return mix(*[(crunch(0.05, 5, (900, 3200)), i * 0.07, 0.8) for i in range(2)], (squelch(0.06, 500, 1100, 0.2), 0.02, 0.3))


@sound
def bounce():
    boing = sweep(0.55, 130, 420, 0.35, 0.22, 17) * env(0.55, 0.003, 3.4)
    return room(mix((boing, 0, 1), (sweep(0.4, 260, 840, 0.35, 0.22, 17) * env(0.4, 0.003, 5), 0, 0.35), (squelch(0.2, 300, 1100), 0, 0.6)), 0.2, 0.15)


@sound
def swing():
    return whoosh(0.2, 700, 3000, 900)


@sound
def swing_big():
    return mix((whoosh(0.38, 220, 1700, 260, 2), 0, 1), (thump(0.2, 90, 50), 0.1, 0.3))


@sound
def stab():
    return mix((whoosh(0.14, 1500, 5200, 2400, 3), 0, 0.9), (sweep(0.09, 1500, 500) * env(0.09, 0.001, 5), 0.02, 0.2))


@sound
def kick():
    return drive(mix((thump(0.24, 320, 55), 0, 1.2), (squelch(0.16, 500, 2200), 0, 0.7), (sweep(0.3, 500, 140, 0.6, 0.12, 24) * env(0.3, 0.003, 4), 0.02, 0.4)), 2)


@sound
def hurt():
    return drive(mix((thump(0.26, 170, 42), 0, 1.2), (crunch(0.14, 14, (700, 3200)), 0, 0.8), (squelch(0.2, 240, 900), 0.01, 0.6)), 2.2)


@sound
def zap():
    d = 0.5
    t = T(d)
    buzz = np.sign(np.sin(TAU * 118 * t + 3 * np.sin(TAU * 31 * t))) * (rng.uniform(0, 1, len(t)) > 0.35)
    crackle = np.zeros(len(t))
    for _ in range(40):
        i = rng.integers(0, len(t) - 400)
        crackle[i : i + 300] += noise(300 / SR + 1e-6)[:300] * np.linspace(1, 0, 300) ** 3
    return room(hp(buzz * env(d, 0.001, 6) * 0.5 + crackle * env(d, 0.001, 3), 900), 0.2, 0.2, 7000)


@sound
def disc():
    t = T(0.2)
    return whoosh(0.2, 1800, 5200, 2600, 3) * (0.65 + 0.35 * np.sin(TAU * 46 * t))


@sound
def disc_hit():
    return mix((crunch(0.16, 26, (2200, 9000)), 0, 1), (thump(0.05, 260, 120), 0, 0.4))


@sound
def nail():
    d = 0.6
    t = T(d)
    return whoosh(d, 900, 2600, 1300, 3) * (0.5 + 0.5 * np.sin(TAU * 21 * t)) + 0.12 * np.sin(TAU * 1900 * t) * env(d, 0.01, 5)





@sound
def squeeze():
    return mix((sweep(0.12, 240, 720, 1.6, 0.1, 40) * env(0.12, 0.02, 1.5), 0, 0.5), (pop(380, 0.07), 0.1, 1), (squelch(0.16, 400, 2100), 0.1, 0.8))


@sound
def splat():
    return room(drive(mix((squelch(0.42, 220, 1700, 2.4), 0, 1.2), (thump(0.2, 170, 45), 0, 1), (squelch(0.3, 700, 2600, 2), 0.05, 0.6)), 1.6), 0.25, 0.2)


@sound
def mites():
    parts = []
    for i in range(18):
        f = rng.uniform(1700, 3400)
        parts.append((sweep(0.03, f, f * rng.uniform(0.7, 1.5)) * env(0.03, 0.002, 3), i * 0.024 + rng.uniform(0, 0.01), 0.5))
        parts.append((crunch(0.02, 2, (3000, 9000)), i * 0.024, 0.5))
    return mix(*parts)


@sound
def powder():
    return mix((lp(noise(0.7), 3800) * env(0.7, 0.01, 6), 0, 0.9), (thump(0.15, 120, 50), 0, 0.7), (crunch(0.6, 60, (3000, 10000)), 0.05, 0.6))


@sound
def wax():
    return drive(mix((squelch(0.55, 130, 620, 3), 0, 1.4), (thump(0.3, 110, 38), 0, 1), (sweep(0.4, 220, 80, 1, 0.2, 9) * env(0.4, 0.01, 3), 0.03, 0.4)), 1.5)


@sound
def pickup():
    return mix((pop(520, 0.06), 0, 0.8), (pop(780, 0.07), 0.055, 0.8), (squelch(0.07, 600, 1800, 0.4), 0, 0.3))


@sound
def pickup_weapon():
    return room(mix((pluck(330, 0.22), 0, 0.7), (pluck(495, 0.3), 0.07, 0.8), (squelch(0.12, 400, 1500), 0, 0.5)), 0.2, 0.2)





@sound
def healed():
    return room(mix((pluck(392, 0.3, 1.5), 0, 0.6), (pluck(523, 0.3, 1.5), 0.09, 0.6), (pluck(659, 0.5, 1.5), 0.18, 0.7)), 0.4, 0.25)


@sound
def crack():
    return mix((crunch(0.2, 18, (1200, 6000)), 0, 1), (pop(900, 0.03), 0.02, 0.4))


@sound
def hatch():
    chirps = [(sweep(0.11, 900, 1900, 0.6, 0.06, 40) * env(0.11, 0.01, 2), 0.42 + i * 0.14, 0.6) for i in range(3)]
    return room(mix((crack(), 0, 1), (crack(), 0.2, 1), (squelch(0.2, 400, 1600), 0.36, 0.7), *chirps), 0.3, 0.2)


@sound
def death():
    squeal = sweep(0.5, 1250, 210, 1.2, 0.08, 26) * env(0.5, 0.01, 2.5)
    return room(drive(mix((squeal, 0, 0.6), (squelch(0.45, 200, 1500, 2.5), 0.06, 1.2), (thump(0.3, 180, 38), 0.06, 1)), 1.6), 0.3, 0.2)


@sound
def kill():
    return room(mix((pop(440, 0.09), 0, 0.9), (pluck(587, 0.3), 0.05, 0.6), (pluck(880, 0.45), 0.13, 0.7)), 0.3, 0.25)





@sound
def warn():
    """The host stirs: a groan felt through the floor."""
    d = 2.6
    t = T(d)
    rise = np.linspace(0, 1, len(t)) ** 1.6
    low = np.sin(TAU * np.cumsum(38 + 22 * rise) / SR) + 0.6 * np.sin(TAU * np.cumsum(57 + 33 * rise) / SR)
    voice = moving_bp(np.sign(np.sin(TAU * np.cumsum(82 + 16 * np.sin(TAU * 0.5 * t)) / SR)) * 0.6 + noise(d)[: len(t)] * 0.2, [260, 520, 380, 640], 4)
    return drive((low * 0.8 + voice * 0.5) * rise * (0.8 + 0.2 * np.sin(TAU * 11 * t)), 1.6)


@sound
def needle():
    """Steel through tissue, then the hiss of the medicine going in."""
    fall = whoosh(0.35, 2600, 600, 240, 2) * np.linspace(0.3, 1, int(0.35 * SR))
    hiss = bp(noise(1.1), 2500, 9000) * swell(1.1, 0.25, 1) * 0.5
    ring = sum(np.sin(TAU * f * T(0.7)) * env(0.7, 0.001, 5) for f in (1870, 2790, 4130)) * 0.16
    return room(drive(mix((fall, 0, 1), (thump(0.5, 140, 28), 0.32, 1.8), (squelch(0.35, 200, 1500, 2), 0.33, 1.1), (ring, 0.32, 1), (hiss, 0.5, 1)), 1.8), 0.5, 0.25)


@sound
def noticed():
    return room(mix(*[(pluck(f, 0.2, 2), i * 0.11, 0.7) for i, f in enumerate((466, 440, 466))]), 0.3, 0.3)


@sound
def tagged():
    return room(mix((pop(900, 0.06), 0, 0.8), (sweep(0.4, 1400, 700, 1, 0.06, 18) * env(0.4, 0.005, 2.5), 0.03, 0.6), (squelch(0.12, 700, 2400), 0, 0.6)), 0.3, 0.25)


@sound
def gulp():
    return drive(mix((sweep(0.32, 300, 70, 0.8, 0.1, 9) * env(0.32, 0.02, 1.8), 0, 1), (squelch(0.4, 130, 700, 3), 0.02, 1.3), (thump(0.25, 110, 36), 0.1, 1.2)), 1.8)


@sound
def cell_die():
    return room(mix((squelch(0.3, 300, 1700, 3), 0, 1.2), (pop(300, 0.1), 0.02, 1), (sweep(0.35, 700, 240, 1, 0.1, 20) * env(0.35, 0.01, 3), 0.02, 0.4)), 0.25, 0.2)


@sound
def trait_virus():
    return mix((whoosh(0.22, 900, 5200, 1600, 3), 0, 1), (sweep(0.18, 500, 1700, 0.8, 0.1, 40) * env(0.18, 0.005, 3), 0, 0.5), (squelch(0.14, 600, 2600), 0.12, 0.9))


@sound
def trait_bacterium():
    return room(mix((sweep(0.4, 160, 420, 1.4, 0.18, 14) * swell(0.4, 0.8, 1.2), 0, 0.8), (squelch(0.3, 300, 1500, 2), 0.18, 1), (pop(420, 0.09), 0.4, 1.2), (pop(520, 0.09), 0.47, 1)), 0.2, 0.2)


@sound
def trait_fungus():
    return drive(mix((crunch(0.55, 70, (500, 3200)), 0, 1.4), (sweep(0.5, 90, 240, 1.6) * swell(0.5, 0.8), 0, 0.8), (thump(0.3, 120, 40), 0.3, 1)), 1.6)


@sound
def trait_amoeba():
    return drive(mix((squelch(0.5, 140, 800, 4), 0, 1.4), (sweep(0.45, 220, 80, 1, 0.2, 7) * env(0.45, 0.03, 1.6), 0, 0.8)), 1.5)


@sound
def trait_parasite():
    d = 0.9
    shimmer = sum(sweep(d, f, f * 1.5, 1, 0.02, 9) for f in (880, 1320, 1870)) * swell(d, 0.3, 1) * 0.22
    return room(mix((shimmer, 0, 1), (whoosh(0.6, 3000, 700, 4200, 2), 0, 0.6)), 0.6, 0.35, 6000)


@sound
def trait_prion():
    d = 0.7
    t = T(d)
    wrong = np.sin(TAU * 311 * t + 4 * np.sin(TAU * 440 * t) * np.linspace(0, 1, len(t))) * env(d, 0.01, 2.6)
    return room(mix((wrong, 0, 0.9), (crunch(0.3, 20, (900, 4000)), 0.05, 0.7)), 0.5, 0.3)


@sound
def mosquito():
    d = 3.2
    t = T(d)
    f = 415 + 45 * np.sin(TAU * 0.6 * t) + 14 * np.sin(TAU * 5.3 * t)
    ph = TAU * np.cumsum(f) / SR
    return (np.sin(ph) + 0.6 * np.sin(2 * ph) + 0.4 * np.sin(3 * ph)) * swell(d, 0.35, 0.8) * (0.8 + 0.2 * np.sin(TAU * 27 * t))


@sound
def crate_fall():
    return sweep(1.2, 1500, 420, 1, 0.03, 9) * swell(1.2, 0.85, 0.8) * 0.8


@sound
def crate_land():
    return room(mix((thump(0.4, 120, 32), 0, 1.4), (crunch(0.35, 50, (700, 4200)), 0, 1.0), (squelch(0.3, 200, 900), 0.02, 0.6)), 0.4, 0.3)


@sound
def tick():
    return pop(620, 0.045)


@sound
def start():
    return room(mix((pluck(294, 0.25), 0, 0.7), (pluck(440, 0.25), 0.11, 0.7), (pluck(587, 0.6), 0.22, 0.9), (squelch(0.25, 300, 1600), 0.22, 0.6)), 0.4, 0.25)


@sound
def ui():
    return pop(430, 0.05) * 0.8


@sound
def win():
    notes = [294, 370, 440, 587, 440, 587, 740, 880]
    parts = [(pluck(f, 0.5, 2.4), i * 0.13, 0.7) for i, f in enumerate(notes)]
    parts += [(pluck(f, 1.6, 1.6), 1.06, 0.5) for f in (294, 440, 587, 740)]
    parts += [(pop(200 + i * 40, 0.08), i * 0.26, 0.6) for i in range(5)]
    return room(mix(*parts), 0.7, 0.3, 4000)


@sound
def lose():
    parts = [(pluck(f, 0.7, 1.4), i * 0.24, 0.7) for i, f in enumerate([392, 370, 330, 247])]
    return room(mix(*parts, (squelch(0.5, 160, 700, 2), 0.95, 0.8), (sweep(0.7, 200, 70, 1, 0.1, 7) * env(0.7, 0.02, 2), 0.9, 0.5)), 0.6, 0.3)


@sound
def heart():
    return mix((thump(0.2, 88, 40), 0, 1), (lp(noise(0.05), 300) * env(0.05), 0, 0.3), (thump(0.16, 74, 38), 0.21, 0.7))


# ---------- Loops. Each is exactly periodic, then padded so the encoder's gap falls outside the loop ----------

LOOPS = {}


def loop(seconds):
    def wrap(fn):
        LOOPS[fn.__name__] = (fn, seconds)
        return fn

    return wrap


def periodic_noise(d, shape):
    """Noise that repeats exactly, shaped by a gain over frequency."""
    n = int(d * SR)
    f = np.fft.rfftfreq(n, 1 / SR)
    spec = np.exp(1j * rng.uniform(0, TAU, len(f))) * shape(np.maximum(f, 1))
    x = np.fft.irfft(spec, n)
    return x / np.max(np.abs(x))


def lay(d, parts):
    """Places one-shots on a loop; tails wrap to the start."""
    n = int(d * SR)
    out = np.zeros(n)
    for x, s, g in parts:
        idx = (int(s * SR) + np.arange(len(x))) % n
        np.add.at(out, idx, x * g)
    return out


@loop(12)
def amb_blood():
    t = np.arange(int(12 * SR)) / SR
    air = periodic_noise(12, lambda f: np.exp(-(((np.log(f) - np.log(260)) / 0.9) ** 2)))
    rustle = periodic_noise(12, lambda f: np.exp(-(((np.log(f) - np.log(3200)) / 0.5) ** 2)))
    gust = 0.55 + 0.45 * np.sin(TAU * t / 12) * np.sin(TAU * t / 6 + 1)
    creaks = [(sweep(0.18, f, f * 0.8, 1, 0.1, 30) * env(0.18, 0.03, 2), s, 0.12) for f, s in zip(rng.uniform(300, 600, 5), rng.uniform(0, 12, 5))]
    # The heart is always somewhere: a slow push of fluid every second and a half.
    rush = 0.35 + 0.65 * np.maximum(0, np.sin(TAU * t / 1.5)) ** 3
    return air * gust * rush * 0.9 + rustle * gust**3 * 0.08 + lay(12, creaks) * 0.6 + 0.1 * np.sin(TAU * 46 * t) * rush


@loop(12)
def amb_lungs():
    t = np.arange(int(12 * SR)) / SR
    breath = periodic_noise(12, lambda f: np.exp(-(((np.log(f) - np.log(700)) / 0.7) ** 2)))
    cycle = np.maximum(0, np.sin(TAU * t / 4)) ** 1.5 + 0.6 * np.maximum(0, np.sin(TAU * t / 4 + np.pi)) ** 2
    drips = [(room(sweep(0.07, f, f * 2.2, 0.5) * env(0.07, 0.002, 3), 0.6, 0.6), s, 0.3) for f, s in zip(rng.uniform(500, 1300, 14), rng.uniform(0, 12, 14))]
    return breath * cycle * 0.6 + lay(12, drips) + 0.1 * np.sin(TAU * 55 * t)


@loop(12)
def amb_gut():
    t = np.arange(int(12 * SR)) / SR
    low = periodic_noise(12, lambda f: np.exp(-(((np.log(f) - np.log(90)) / 0.6) ** 2)))
    gurgles = []
    for s in rng.uniform(0, 12, 9):
        d = rng.uniform(0.4, 1.1)
        k = [rng.uniform(120, 300), rng.uniform(300, 700), rng.uniform(140, 400)]
        gurgles.append((moving_bp(noise(d) * swell(d, 0.5, 1), k, 10), s, 0.55))
        for _ in range(4):
            f = rng.uniform(140, 420)
            gurgles.append((sweep(0.08, f, f * 1.8) * env(0.08, 0.008, 2), (s + rng.uniform(0, d)) % 12, 0.3))
    return low * (0.7 + 0.3 * np.sin(TAU * t / 3)) + lay(12, gurgles) + 0.12 * np.sin(TAU * 41 * t + np.sin(TAU * t / 6))


@loop(12)
def amb_brain():
    t = np.arange(int(12 * SR)) / SR
    hum = sum(np.sin(TAU * f * t + p) * a for f, p, a in ((55, 0, 0.5), (110, 1, 0.25), (220, 2, 0.1), (330, 3, 0.05)))
    fizz = periodic_noise(12, lambda f: np.exp(-(((np.log(f) - np.log(5200)) / 0.4) ** 2)))
    clicks = []
    for s in rng.uniform(0, 12, 60):
        f = rng.uniform(1500, 4500)
        clicks.append((sweep(0.02, f, f * 0.6) * env(0.02, 0.0005, 5), s, rng.uniform(0.08, 0.3)))
        if rng.uniform() < 0.3:
            clicks += [(sweep(0.02, f, f * 0.6) * env(0.02, 0.0005, 5), (s + k * 0.045) % 12, 0.16) for k in range(1, 6)]
    return hum * 0.5 * (0.8 + 0.2 * np.sin(TAU * t / 4)) + fizz * 0.05 + lay(12, clicks)


@loop(6)
def foam():
    fizz = periodic_noise(6, lambda f: np.where(f > 1800, (f / 5000) ** -0.4, 0) * (f < 14000))
    pops = [(sweep(0.025, f, f * 2) * env(0.025, 0.001, 3), s, 0.5) for f, s in zip(rng.uniform(700, 3000, 130), rng.uniform(0, 6, 130))]
    return fizz * 0.35 + lay(6, pops)


@loop(3)
def feed():
    parts = [(moving_bp(noise(0.55) * swell(0.55, 0.6, 1.2), [420, 1300, 1900], 8), i * 0.75, 1) for i in range(4)]
    parts += [(sweep(0.1, 260, 120) * env(0.1, 0.01, 3), i * 0.75 + 0.58, 0.8) for i in range(4)]
    return lay(3, parts)


BEAT = 60 / 104
BAR = BEAT * 4
SONG = BAR * 8
D2 = 73.42
SCALE = {"d": 0, "f": 3, "g": 5, "ab": 6, "a": 7, "c": 10, "D": 12, "F": 15, "eb": 1}


def note(name):
    return D2 * 2 ** (SCALE[name] / 12)


def tongue(f):
    d = 0.035
    return room((bp(noise(d), f * 0.7, f * 1.4) + 0.7 * sweep(d, f, f * 0.5)) * env(d, 0.0005, 4.5), 0.12, 0.2)


def wet_snare():
    return mix((squelch(0.17, 500, 2600, 0.8), 0, 1), (thump(0.09, 230, 130), 0, 0.7), (bp(noise(0.12), 1500, 6000) * env(0.12, 0.001, 6), 0, 0.6))


def bassline():
    """Two-bar phrase that slinks around D with the flat fifth, played four times with one change."""
    a = [(0, "d", 0.9), (0.75, "d", 0.4), (1.5, "f", 0.6), (2.25, "g", 0.5), (2.75, "ab", 0.4), (3.25, "g", 0.5)]
    b = [(4, "d", 0.9), (4.75, "D", 0.35), (5.5, "c", 0.6), (6.25, "a", 0.5), (6.75, "ab", 0.4), (7.25, "f", 0.6)]
    c = [(4, "eb", 0.9), (4.75, "eb", 0.35), (5.5, "f", 0.6), (6.25, "ab", 0.5), (6.75, "g", 0.4), (7.25, "eb", 0.6)]
    out = []
    for rep in range(4):
        for beat, n, ln in a + (c if rep == 3 else b):
            d = ln * BEAT + 0.12
            f = note(n)
            tone = np.sin(TAU * f * T(d) + 2.2 * np.sin(TAU * f * T(d)) * np.exp(-9 * T(d))) + 0.35 * np.sin(TAU * 2 * f * T(d))
            out.append((drive(tone * env(d, 0.006, 2.6), 1.7), (rep * 8 + beat) * BEAT, 0.62))
    return out


@loop(SONG)
def music_lobby():
    parts = bassline()
    for bar in range(8):
        o = bar * 4
        for b in (0, 2.5):
            parts.append((thump(0.22, 120, 44), (o + b) * BEAT, 0.8))
        for b in (1, 3):
            parts.append((wet_snare(), (o + b) * BEAT, 0.5))
        for i in range(8):
            swing_ = 0.08 if i % 2 else 0
            parts.append((tongue([1500, 2300, 1900, 2700][(i + bar) % 4]), (o + i * 0.5 + swing_) * BEAT, 0.3 if i % 2 else 0.2))
    tune = {2: ["D", None, "F", None, "D", "c", "ab", None], 3: ["a", None, "ab", "g", None, "f", None, None], 6: ["D", "D", "F", None, "c", None, "ab", "g"], 7: ["f", None, "eb", None, "d", None, None, None]}
    for bar, row in tune.items():
        for i, n in enumerate(row):
            if n:
                parts.append((room(pluck(note(n) * 4, 0.35, 2.0), 0.3, 0.3), (bar * 4 + i * 0.5 + (0.08 if i % 2 else 0)) * BEAT, 0.2))
    return lay(SONG, parts)


@loop(SONG)
def music_tense():
    parts = []
    for bar in range(8):
        o = bar * 4
        for b in (0, 0.75, 1.5, 2, 2.75, 3.5):
            parts.append((drive(thump(0.2, 130, 42), 2), (o + b) * BEAT, 0.8 if b in (0, 2) else 0.5))
        for b in (1, 3):
            parts.append((wet_snare(), (o + b) * BEAT, 0.65))
        for i in range(16):
            parts.append((crunch(0.03, 4, (3500, 9000)), (o + i * 0.25) * BEAT, 0.5 if i % 4 == 2 else 0.25))
        root = note("d" if bar % 4 < 2 else "eb" if bar % 4 == 2 else "ab") / 1
        for i in range(8):
            d = 0.26
            tone = np.sign(np.sin(TAU * root * T(d))) * 0.5 + np.sin(TAU * root * T(d))
            parts.append((lp(drive(tone * env(d, 0.004, 3), 2), 700), (o + i * 0.5) * BEAT, 0.55))
    return lay(SONG, parts)


def write(name, x, rate="72k"):
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        wavfile.write(f.name, SR, (np.clip(x, -1, 1) * 32767).astype(np.int16))
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", f.name, "-ac", "1", "-b:a", rate, os.path.join(OUT, f"{name}.mp3")], check=True)
    os.unlink(f.name)


PAD = int(0.25 * SR)


def make(name):
    """Renders and encodes one sound. Seeded by name, so the result does not depend on order or worker."""
    global rng
    rng = np.random.default_rng(zlib.crc32(name.encode()))
    if name in SOUNDS:
        write(name, norm(SOUNDS[name]()))
        return name, None
    fn, _ = LOOPS[name]
    x = fn()
    x = x / np.max(np.abs(x)) * 0.8
    write(name, np.concatenate([x[-PAD:], x, x[:PAD]]), "96k" if name.startswith("music") else "64k")
    return name, len(x) / SR


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    names = sys.argv[1:] or [*LOOPS, *SOUNDS]
    with ProcessPoolExecutor(max_workers=4) as pool:
        made = dict(pool.map(make, names))
    index = os.path.join(OUT, "loops.json")
    lengths = json.load(open(index)) if sys.argv[1:] and os.path.exists(index) else {}
    lengths |= {n: d for n, d in made.items() if d}
    with open(index, "w") as f:
        json.dump(lengths, f, indent=1)
    print(len(made), "made")
