"""Makes every sound in the game from noise, sines and filters. Output: public/audio/*.mp3 and loops.json.

Everything happens under water, inside a living body: muffled, wet, close, with the patient's heart always somewhere.
The land of a match is wide and open, so its sounds have room around them, and whoever runs over it hears their own small wet feet.
Phone speakers have nothing below 200 Hz, so every cue that matters also has a body between 400 Hz and 4 kHz.

The mix is baked into the files: each sound has a target loudness, so the client plays everything at gain 1.

Run: bun run assets:audio   (needs uv and ffmpeg). Name sounds after the command to remake only those.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, lfilter, sosfilt

SR = 44100
TAU = 2 * np.pi
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "public", "audio")
CLIENT = os.path.join(HERE, "..", "..", "client", "audio.ts")
CUE_SHEET = os.path.join(HERE, "..", "..", "client", "intro", "cues.ts")
MAX_BYTES = 2_500_000
CEILING = 0.84  # -1.5 dBFS, so the encoder's overshoot still fits under full scale.
SHORTEST = 0.12  # Seconds, for a one-shot.

rng = np.random.default_rng(0)


# ---------- Basics ----------


def T(d):
    return np.arange(int(round(d * SR))) / SR


def noise(d):
    return rng.standard_normal(int(round(d * SR))) * 0.33


def filt(x, kind, f, order=2):
    return sosfilt(butter(order, np.array(f) / (SR / 2), kind, output="sos"), x)


def lp(x, f, o=2):
    return filt(x, "low", f, o)


def hp(x, f, o=2):
    return filt(x, "high", f, o)


def bp(x, a, b, o=2):
    return filt(x, "band", [a, b], o)


def reson(x, f, q):
    """One ringing resonance with unit gain at f."""
    w = TAU * f / SR
    alpha = np.sin(w) / (2 * q)
    return lfilter([alpha, 0, -alpha], [1 + alpha, -2 * np.cos(w), 1 - alpha], x)


def moving(x, centres, q=3.0, kind="band"):
    """A filter whose frequency moves along `centres`, in short blocks that hand their state on."""
    n, step = len(x), 96
    f = np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(centres)), centres)
    out, zi = np.empty(n), np.zeros(2)
    for i in range(0, n, step):
        w = TAU * min(f[i], SR * 0.45) / SR
        alpha, c = np.sin(w) / (2 * q), np.cos(w)
        b = [alpha, 0, -alpha] if kind == "band" else [(1 - c) / 2, 1 - c, (1 - c) / 2]
        a0 = 1 + alpha
        out[i : i + step], zi = lfilter(np.array(b) / a0, [1, -2 * c / a0, (1 - alpha) / a0], x[i : i + step], zi=zi)
    return out


def env(d, a=0.003, tau=None):
    """Quick attack, exponential fall, silent at d."""
    t = T(d)
    e = np.exp(-t / (tau or d / 5)) * np.clip((d - t) / (d * 0.15), 0, 1)
    return e * np.clip(t / a, 0, 1)


def seg(d, *points):
    """A line through (seconds, value) points."""
    xs, ys = zip(*points)
    return np.interp(T(d), xs, ys)


def swell(d, peak=0.5, p=2.0):
    t = np.linspace(0, 1, int(round(d * SR)))
    return np.where(t < peak, (t / peak) ** p, np.maximum(0, (1 - t) / (1 - peak)) ** p)


def osc(f):
    """A sine that follows a frequency given per sample."""
    return np.sin(TAU * np.cumsum(f) / SR)


def gliss(d, f0, f1, curve=1.0):
    return osc(f0 * (f1 / f0) ** (np.linspace(0, 1, int(round(d * SR))) ** curve))


def drive(x, k=2.0):
    """Soft clipping. Also gives deep sounds the overtones a phone speaker can play."""
    m = np.max(np.abs(x)) + 1e-9
    return np.tanh(x / m * k) / np.tanh(k)


def mix(*parts):
    """(signal, start seconds, gain) triples."""
    n = max(int(s * SR) + len(x) for x, s, _ in parts)
    out = np.zeros(n)
    for x, s, g in parts:
        i = int(s * SR)
        out[i : i + len(x)] += x * g
    return out


def unit(x):
    return x / (np.max(np.abs(x)) + 1e-9)


# ---------- Water, flesh and membrane ----------


def bubble(f, rise=0.12, size=1.0):
    """A ringing air bubble (van den Doel): small ones are high and short, and the pitch climbs as they die."""
    damp = (0.043 * f + 0.0014 * f**1.5) / size
    t = T(min(0.4, 6 / damp))
    x = osc(f * (1 + 0.5 * rise * damp * t)) * np.exp(-damp * t)
    k = min(len(x), 40)
    x[:k] *= np.linspace(0, 1, k)
    return x


def bubbles(d, count, lo, hi, shape=None, rise=0.12, size=1.0):
    """Many bubbles. `shape` (per sample, 0..1) says when they are thick."""
    out = np.zeros(int(round(d * SR)))
    weight = None if shape is None else np.maximum(shape, 0) / np.sum(np.maximum(shape, 0))
    for _ in range(count):
        i = int(rng.choice(len(out), p=weight)) if weight is not None else int(rng.integers(0, len(out)))
        b = bubble(lo * (hi / lo) ** rng.random(), rise * rng.uniform(0.5, 1.6), size)[: len(out) - i]
        out[i : i + len(b)] += b * rng.uniform(0.25, 1)
    return out


def grains(d, count, lo, hi, long=0.012, fade=True):
    """Tiny separate breaks: crunch, tearing fibres, fizz."""
    out = np.zeros(int(round(d * SR)))
    for _ in range(count):
        s = rng.uniform(0, max(0.001, d - long))
        g = rng.uniform(long * 0.3, long)
        f = lo * (hi / lo) ** rng.random()
        x = bp(noise(g + 0.01), f * 0.7, min(f * 1.5, 18000))[: int(round(g * SR))] * env(g, 0.0004, g / 4)
        i = int(s * SR)
        n = min(len(x), len(out) - i)
        out[i : i + n] += x[:n] * rng.uniform(0.3, 1) * ((1 - s / d) if fade else 1)
    return out


def squelch(d=0.2, lo=350, hi=1600, q=5.0, wet=1.0):
    """Two resonances sliding past each other through noise, with bubbles: something moist giving way."""
    n = noise(d) * env(d, 0.004, d / 3)
    a = moving(n, [lo, hi, lo * 1.3], q)
    b = moving(n, [hi * 1.4, lo * 1.3, hi * 0.8], q * 0.8)
    out = unit(a + 0.7 * b)
    if wet:
        out += unit(bubbles(d, int(3 + d * 40 * wet), lo * 1.2, hi * 1.3)) * 0.45 * env(d, 0.002, d / 2)
    return out


def creak(d, rate, tones, jitter=0.25, q=14.0):
    """Stick and slip: a train of uneven clicks ringing a few resonances. Stretched membranes and fibres."""
    n = int(round(d * SR))
    r = np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(rate)), rate)
    clicks, at = np.zeros(n), 0.0
    while at < n:
        i = int(at)
        clicks[i] = rng.uniform(0.5, 1)
        at += SR / r[i] * (1 + rng.uniform(-jitter, jitter))
    return unit(sum(reson(clicks, f, q) for f in tones))


def thump(d=0.18, f0=130, f1=45, tau=None):
    return gliss(d, f0, f1, 0.5) * env(d, 0.003, tau or d / 4)


def knock(f, d=0.12, ratios=(1, 1.59, 2.14, 2.92), tau=0.02):
    """A struck soft body: a few inharmonic modes."""
    t = T(d)
    x = sum(np.sin(TAU * f * r * t + rng.uniform(0, 1)) * np.exp(-t / (tau / r**0.5)) / (i + 1) for i, r in enumerate(ratios))
    return x * np.clip(t / 0.002, 0, 1) * np.clip((d - t) / (d * 0.2), 0, 1)


def whoosh(d, a, b, c, q=1.8, peak=0.45):
    """Water pushed past: noise through a moving resonance."""
    return unit(moving(noise(d), [a, b, c], q) * swell(d, peak, 1.6))


def bell(f, d=0.6, ratios=(1, 2.01, 3.03, 4.2), tau=0.25, a=0.004):
    """A round glassy note, like a tuned glass struck under water."""
    t = T(d)
    x = sum(np.sin(TAU * f * r * t) * np.exp(-t / (tau / r**0.8)) * 0.55**i for i, r in enumerate(ratios))
    return x * np.clip(t / a, 0, 1) * np.clip((d - t) / (d * 0.2), 0, 1)


def wobble(x, depth=0.0012, rate=4.3):
    """Water between the source and the ear: the path length swims, so the pitch does too."""
    n = np.arange(len(x))
    delay = depth * SR * (1 + np.sin(TAU * rate * n / SR + rng.uniform(0, TAU)))
    return np.interp(n - delay, n, x, left=0)


def verb(x, d=0.35, wet=0.3, dark=2600):
    """A small soft-walled room."""
    ir = lp(noise(d), dark) * np.exp(-6 * T(d) / d)
    ir[: int(0.004 * SR)] = 0
    ir /= np.sqrt(np.sum(ir**2)) + 1e-9
    tail = fftconvolve(x, ir)
    tail[: len(x)] += x / max(wet, 1e-9)
    return tail * wet


# ---------- The patient's voice ----------


def glottis(f0, breath=0.05):
    """Vocal folds: a soft pulse per cycle, never quite regular."""
    n = len(f0)
    drift = lp(rng.standard_normal(n), 18)
    drift /= np.max(np.abs(drift)) + 1e-9
    ph = np.cumsum(f0 * (1 + 0.025 * drift) / SR) % 1
    g = np.where(ph < 0.42, 0.5 - 0.5 * np.cos(np.pi * ph / 0.42), np.where(ph < 0.58, np.cos(np.pi / 2 * (ph - 0.42) / 0.16), 0))
    return unit(np.diff(g, prepend=0)) + rng.standard_normal(n) * breath * g


def mouth(x, formants):
    """(frequency, q, gain) for each resonance of throat and mouth."""
    return sum(reson(x, f, q) * g for f, q, g in formants)


def chest(x):
    """Heard from inside the chest: the top is gone, the ribs ring, and the water around moves."""
    y = hp(lp(x, 2200, 2), 150, 1) + reson(x, 210, 3) * 0.12 + reson(x, 620, 3) * 0.6
    return wobble(verb(y, 0.3, 0.25, 1200), 0.0005, 3)


# ---------- Registry ----------

SOUNDS = {}
LOOPS = {}


def sound(level):
    """A one-shot. `level` is its loudest fifth of a second, in LUFS: this table of numbers is the mix."""

    def wrap(fn):
        SOUNDS[fn.__name__] = (fn, level)
        return fn

    return wrap


def loop(seconds, level, rate="56k"):
    """A loop. `level` is its loudness over the whole turn."""

    def wrap(fn):
        LOOPS[fn.__name__] = (fn, seconds, level, rate)
        return fn

    return wrap


# ---------- Interface and match ----------


@sound(-24)
def ui():
    return verb(mix((bubble(720, 0.3, 2.2), 0, 1), (knock(1500, 0.03, tau=0.006), 0, 0.25)), 0.12, 0.2, 4000)


@sound(-25)
def ui_back():
    return verb(mix((bubble(470, -0.12, 2.2), 0, 1), (knock(900, 0.03, tau=0.006), 0, 0.2)), 0.12, 0.2, 3000)


@sound(-20)
def tick():
    return verb(mix((knock(880, 0.07, (1, 2.3), 0.016), 0, 1), (bubble(1300, 0.2), 0, 0.35)), 0.15, 0.18, 3500)


@sound(-15)
def start():
    notes = [(bell(f, 1.1, tau=0.35), 0.1 * i, 0.55) for i, f in enumerate((294, 440, 587, 880))]
    return verb(mix((drive(thump(0.6, 150, 50, 0.2), 2.5), 0, 0.8), (squelch(0.3, 300, 1500), 0, 0.4), (bubbles(0.9, 40, 500, 2500, swell(0.9, 0.35)), 0.05, 0.3), *notes), 0.7, 0.3, 3500)


@sound(-14)
def win():
    tune = [(392, 0), (494, 0.13), (587, 0.26), (784, 0.39), (659, 0.6), (784, 0.73), (988, 0.86)]
    parts = [(bell(f, 0.8, tau=0.3), s, 0.55) for f, s in tune]
    parts += [(bell(f, 1.7, tau=0.7, a=0.03), 1.05, 0.35) for f in (392, 587, 784, 988, 1175)]
    return verb(mix((drive(thump(0.5, 130, 55, 0.18), 2), 1.05, 0.6), (bubbles(2.4, 90, 700, 3200, swell(2.4, 0.5, 1)), 0.1, 0.18), *parts), 0.9, 0.3, 4500)


@sound(-16)
def lose():
    parts = [(bell(f, 1.0, tau=0.35, a=0.02), s, 0.6) for f, s in ((440, 0), (415, 0.32), (349, 0.64), (294, 1.0))]
    parts += [(bell(f, 1.6, tau=0.8, a=0.08), 1.0, 0.35) for f in (220, 311)]
    slow = [(mix((thump(0.2, 110, 50), 0, 1), (knock(240, 0.1), 0, 0.5)), s, g) for s, g in ((0.15, 0.6), (0.95, 0.45), (2.0, 0.3))]
    return verb(wobble(mix(*parts, *slow), 0.0018, 2.2), 0.8, 0.3, 2400)


def lubdub():
    """Two valves closing. The knock above the thud is what a phone can play."""
    lub = mix((drive(thump(0.17, 95, 48, 0.045), 2.4), 0, 1), (knock(185, 0.11, (1, 2.3, 3.4, 4.9), 0.028), 0.002, 0.8), (knock(460, 0.09, (1, 1.52, 2.21), 0.022), 0.004, 1.1), (bp(noise(0.07), 450, 1300) * env(0.07, 0.004, 0.018), 0, 1.3))
    dub = mix((drive(thump(0.13, 110, 58, 0.03), 2.2), 0, 1), (knock(250, 0.09, (1, 2.2, 3.1, 4.5), 0.022), 0.002, 0.8), (knock(610, 0.08, (1, 1.48, 2.3), 0.018), 0.003, 1.0), (bp(noise(0.055), 600, 1600) * env(0.055, 0.003, 0.014), 0, 1.2))
    return mix((lub, 0, 1), (dub, 0.19, 0.72))


@sound(-18)
def heart():
    return lp(verb(lubdub(), 0.18, 0.18, 1400), 2400)


# ---------- Moving ----------


def cross(out):
    """Squeezing through a wall in the time the crossing takes: the membrane stretches, then lets you go."""
    d = 0.34
    stretch = creak(0.27, [70, 190] if out else [190, 80], (520, 870, 1350) if out else (430, 720, 1100), 0.3, 11) * seg(0.27, (0, 0.25), (0.23, 1), (0.27, 0))
    release = mix((squelch(0.14, 500, 1900) if out else squelch(0.16, 300, 1100), 0, 0.8), (bubble(430 if out else 620, 0.3 if out else -0.14, 1.5), 0.01, 0.9))
    squeeze = gliss(d, 180, 520) if out else gliss(d, 480, 170)
    return verb(mix((stretch, 0, 0.6), (release, 0.23, 1), (squeeze * swell(d, 0.7, 2), 0, 0.25)), 0.09, 0.2, 2800 if out else 1800)


@sound(-20)
def cross_out():
    return cross(True)


@sound(-20)
def cross_in():
    return cross(False)


@sound(-22)
def dash():
    d = 0.34
    return mix((whoosh(d, 450, 2100, 500, 1.6, 0.25), 0, 1), (bubbles(d, 26, 700, 2600, env(d, 0.02, 0.1)), 0, 0.45), (thump(0.1, 160, 70), 0, 0.3))


def patter(lo, hi, f):
    """Soft ground: a small wet foot pats down and peels off."""
    return lp(mix((squelch(0.085, lo, hi, 4.5, 0), 0, 1), (thump(0.05, 190, 90), 0, 0.35), (bubble(f, 0.12, 0.7), 0.028, 0.18)), 1500)


def tap(f):
    """Bone and cartilage: the same foot on something hard. A small hollow tick."""
    click = bp(noise(0.012), 1400, 3800) * env(0.012, 0.0005, 0.004)
    return mix((knock(f, 0.05, (1, 2.3, 3.7), 0.009), 0, 1), (click, 0, 0.5), (squelch(0.05, 500, 1400, 4, 0), 0.006, 0.3))


def slosh(lo, hi):
    """Wading: the foot goes in and takes a little with it."""
    push = unit(bp(noise(0.14), lo, hi * 1.3)) * env(0.14, 0.014, 0.04)
    drops = unit(bubbles(0.18, 7, lo, hi, env(0.18, 0.01, 0.05), 0.2))
    return mix((push, 0, 0.55), (drops, 0.012, 0.7), (squelch(0.1, lo * 0.6, hi * 0.5, 4, 0), 0, 0.5))


# Steps come several times a second, so each ground has a few of them and all are very quiet.
for _i, _a in enumerate([(320, 760, 460), (290, 690, 540), (360, 850, 420), (310, 730, 600)]):
    SOUNDS[f"step_soft{_i}"] = (lambda a=_a: patter(*a), -36)
for _i, _f in enumerate([620, 740, 540]):
    SOUNDS[f"step_bone{_i}"] = (lambda f=_f: tap(f), -36)
for _i, _a in enumerate([(800, 2600), (700, 2300), (920, 2900), (760, 2450)]):
    SOUNDS[f"wade{_i}"] = (lambda a=_a: slosh(*a), -30)


@sound(-28)
def jump():
    """A push off the ground and a little spring upwards."""
    d = 0.2
    spring = gliss(d, 240, 560, 0.7) * env(d, 0.012, 0.05)
    return mix((squelch(0.09, 320, 900, 5, 0.3), 0, 0.8), (spring, 0.01, 0.55), (bubble(700, 0.4, 2), 0.04, 0.35))


@sound(-25)
def land():
    """Down again, softly. The client plays it louder after a fall."""
    wet = bubbles(0.2, 7, 500, 1500, env(0.2, 0.005, 0.05))
    return lp(mix((thump(0.18, 150, 55, 0.05), 0, 0.9), (squelch(0.15, 240, 850, 5, 0.6), 0, 0.8), (knock(520, 0.07, tau=0.012), 0, 0.7), (wet, 0.02, 0.35)), 3000)


@sound(-19)
def bounce():
    """Thrown up by a globe of fat: a round, rubbery boing that wobbles as it goes."""
    d = 0.6
    t = T(d)
    f = seg(d, (0, 150), (0.09, 330), (d, 470)) * (1 + 0.16 * np.sin(TAU * 13 * t) * np.exp(-t / 0.16))
    boing = (osc(f) + 0.7 * osc(2 * f) + 0.4 * osc(3 * f)) * env(d, 0.006, 0.17)
    return verb(mix((drive(boing, 2), 0, 0.9), (bubble(330, 0.5, 5), 0, 0.7), (squelch(0.1, 300, 800, 5, 0), 0, 0.35)), 0.12, 0.18, 2500)


@sound(-21)
def splash():
    """Into a river: the slap, the rush, the bubbles that come up, a few drops after."""
    d = 0.7
    slap = bp(noise(0.08), 600, 4000) * env(0.08, 0.002, 0.02)
    under = unit(bubbles(d, 50, 300, 1600, env(d, 0.02, 0.18), 0.14, 1.3))
    drops = unit(bubbles(0.45, 9, 900, 2600, seg(0.45, (0, 1), (0.45, 0.2)), 0.25, 1.6))
    return verb(mix((thump(0.2, 140, 50), 0, 0.6), (slap, 0, 0.8), (whoosh(0.4, 2200, 1100, 500, 1.1, 0.1), 0, 0.6), (under, 0.02, 0.7), (drops, 0.25, 0.25)), 0.25, 0.18, 3000)


# ---------- Fighting ----------

for _i, (_lo, _hi, _f) in enumerate([(600, 2300, 940), (700, 2700, 1080), (540, 2000, 830)]):

    def _hit(lo=_lo, hi=_hi, f=_f):
        return drive(mix((bp(noise(0.03), 1200, 4500) * env(0.03, 0.0008, 0.008), 0, 0.9), (squelch(0.13, lo, hi, 5, 0.6), 0.004, 0.8), (knock(f, 0.08), 0, 0.6), (thump(0.09, 210, 80), 0, 0.5)), 1.6)

    SOUNDS[f"hit{_i}"] = (_hit, -17)

for _i, (_f, _g) in enumerate([(150, 470), (132, 420)]):

    def _hurt(f=_f, g=_g):
        # Lower, longer and dirtier than a hit you give: this one is your own wall.
        x = mix((thump(0.26, f, 45, 0.07), 0, 1), (knock(g, 0.16, tau=0.045), 0, 0.8), (grains(0.14, 24, 700, 2600), 0.005, 1.6), (squelch(0.24, 260, 950, 6), 0.02, 0.7), (gliss(0.22, g * 1.5, g * 0.7) * env(0.22, 0.01, 0.07), 0.01, 0.35))
        return lp(drive(x, 2.6), 3600)

    SOUNDS[f"hurt{_i}"] = (_hurt, -14)


@sound(-20)
def hit_cell():
    """A big rubbery cell, hollow and dull."""
    return mix((knock(410, 0.18, (1, 1.48, 2.3), 0.05), 0, 1), (gliss(0.14, 620, 330) * env(0.14, 0.004, 0.04), 0, 0.5), (squelch(0.1, 350, 1100, 5, 0.3), 0, 0.45), (thump(0.09, 140, 70), 0, 0.4))


@sound(-13)
def kill():
    pop_ = mix((bubble(400, 0.25, 2), 0, 1), (bp(noise(0.05), 800, 4000) * env(0.05, 0.001, 0.012), 0, 1))
    reward = mix((bell(784, 0.35, tau=0.12), 0, 0.6), (bell(1175, 0.5, tau=0.16), 0.08, 0.6))
    return verb(mix((drive(pop_, 2), 0, 1), (squelch(0.3, 350, 1800), 0.01, 0.6), (drive(thump(0.25, 160, 45), 2), 0, 0.7), (grains(0.18, 20, 1200, 4000), 0.01, 1.1), (reward, 0.1, 0.55)), 0.3, 0.2)


@sound(-13)
def death():
    d = 1.15
    fall = wobble(gliss(d, 620, 110, 0.7) * env(d, 0.01, 0.4), 0.002, 9)
    tail = bubbles(d, 80, 180, 1400, seg(d, (0, 0.3), (0.2, 1), (d, 0)), 0.08, 1.6)
    return verb(mix((squelch(0.55, 220, 1700, 5, 2), 0, 1), (drive(thump(0.5, 140, 34, 0.14), 2.5), 0, 0.8), (grains(0.25, 30, 700, 3500), 0, 1.3), (fall, 0.04, 0.5), (unit(tail), 0.1, 0.55)), 0.45, 0.25, 2000)


@sound(-10)
def lysis():
    """A cell bursts: the wall tears, everything gushes out, the floor drops. The best sound in the game."""
    tear = mix((creak(0.16, [90, 420], (900, 1500, 2600), 0.45, 8) * seg(0.16, (0, 0.15), (0.14, 1), (0.16, 0)), 0, 0.7), (grains(0.18, 55, 1500, 6000, 0.008, False) * seg(0.18, (0, 0.2), (0.15, 1), (0.18, 0.3)), 0, 2.2))
    crack = mix((bp(noise(0.06), 500, 6000) * env(0.06, 0.0005, 0.014), 0, 1.4), (bubble(260, 0.4, 5), 0, 1))
    gush = mix((whoosh(0.75, 2600, 1100, 320, 1.1, 0.08), 0, 1), (squelch(0.5, 320, 2400, 4, 2), 0, 0.9), (unit(bubbles(0.9, 130, 300, 2600, env(0.9, 0.005, 0.22), 0.14, 1.3)), 0, 0.85))
    drop = drive(gliss(0.9, 170, 31, 0.35) * env(0.9, 0.004, 0.32), 3)
    drops = unit(bubbles(0.8, 22, 900, 3000, seg(0.8, (0, 1), (0.8, 0.1)), 0.2, 1.5))
    x = mix((tear, 0, 0.9), (crack, 0.15, 1.2), (gush, 0.155, 1.35), (drop, 0.15, 0.85), (bell(523, 0.8, tau=0.25), 0.17, 0.16), (bell(784, 0.8, tau=0.25), 0.21, 0.14), (drops, 0.45, 0.22))
    return verb(drive(x, 1.5), 0.55, 0.22, 3000)


@sound(-15)
def level_up():
    parts = [(mix((bell(f, 0.55, tau=0.2), 0, 1), (bubble(f * 1.5, 0.25, 3), 0, 0.3)), 0.075 * i, 0.6) for i, f in enumerate((523, 659, 784, 1047, 1319))]
    return verb(mix((whoosh(0.55, 500, 1800, 3500, 2, 0.7), 0, 0.3), *parts), 0.6, 0.3, 5000)


# ---------- Things found ----------


@sound(-20)
def take():
    return verb(mix((bubble(640, 0.35, 2.5), 0, 1), (bubble(960, 0.3, 2.5), 0.06, 0.9), (squelch(0.08, 600, 1800, 5, 0.2), 0, 0.3)), 0.15, 0.2, 4000)


@sound(-17)
def take_weapon():
    return verb(mix((squelch(0.14, 400, 1400), 0, 0.5), (knock(520, 0.14, (1, 2.76, 4.1), 0.045), 0.03, 0.9), (knock(780, 0.16, (1, 2.76, 4.1), 0.06), 0.14, 1), (bell(1046, 0.3, tau=0.1), 0.14, 0.3)), 0.2, 0.2, 4000)


@sound(-18)
def heal():
    d = 0.8
    warm = sum(np.sin(TAU * f * T(d) + 0.6 * np.sin(TAU * 6 * T(d))) for f in (392, 494, 587)) * swell(d, 0.35, 1.3)
    return verb(mix((unit(warm), 0, 0.6), (unit(bubbles(d, 34, 600, 2200, swell(d, 0.5))), 0, 0.35), (bell(1175, 0.5, tau=0.18), 0.3, 0.3)), 0.5, 0.3, 3500)


@sound(-19)
def membrane():
    """A new skin snapping around you."""
    d = 0.4
    stretch = creak(0.18, [220, 90], (610, 980), 0.2, 16) * swell(0.18, 0.7, 1.4)
    return verb(mix((stretch, 0, 0.5), (knock(360, 0.26, (1, 1.5, 2.02, 3.1), 0.09), 0.15, 1), (wobble(gliss(d, 300, 450) * swell(d, 0.4), 0.0015, 14), 0, 0.3)), 0.25, 0.22, 2600)


@sound(-21)
def empty():
    click = mix((knock(1250, 0.04, tau=0.008), 0, 1), (bp(noise(0.02), 1500, 5000) * env(0.02, 0.001, 0.005), 0, 0.5))
    return mix((click, 0, 1), (click, 0.11, 0.7), (lp(whoosh(0.22, 1600, 900, 350, 2, 0.15), 3000), 0.13, 0.35), (bubble(330, -0.1, 1.1), 0.28, 0.25))


# ---------- Germ attacks ----------


@sound(-22)
def virion():
    parts = [(mix((bubble(f, 0.45, 1.8), 0, 1), (bp(noise(0.03), 2000, 5000) * env(0.03, 0.002, 0.008), 0, 0.8)), 0.04 * i, 1 - 0.15 * i) for i, f in enumerate((1150, 1400, 1700))]
    return mix((whoosh(0.16, 900, 2800, 1700, 2.5, 0.2), 0, 0.35), *parts)


@sound(-23)
def toxin():
    return mix((bp(noise(0.05), 1800, 5200) * env(0.05, 0.001, 0.012), 0, 1), (gliss(0.08, 1300, 520) * env(0.08, 0.002, 0.025), 0, 0.7), (bubble(820, 0.3, 1.5), 0.012, 0.5))


@sound(-21)
def spores():
    d = 0.42
    puff = bp(noise(d), 500, 2600) * env(d, 0.03, 0.11)
    return verb(mix((unit(puff), 0, 0.8), (grains(d, 60, 2200, 6500, 0.006), 0.01, 1.3), (thump(0.1, 150, 80), 0, 0.3)), 0.2, 0.2, 4000)


@sound(-18)
def lash():
    crack = mix((bp(noise(0.025), 1400, 5500) * env(0.025, 0.0005, 0.006), 0, 1), (squelch(0.14, 450, 1700, 5, 0.5), 0, 0.7), (knock(600, 0.08), 0, 0.5))
    return mix((whoosh(0.2, 350, 1100, 2600, 2.5, 0.85), 0, 0.7), (crack, 0.16, 1))


@sound(-19)
def drill():
    d = 0.3
    t = T(d)
    teeth = (0.55 + 0.45 * np.sign(np.sin(TAU * 62 * t))) * swell(d, 0.6, 0.8)
    whine = drive(osc(seg(d, (0, 420), (d, 760))) + 0.5 * osc(seg(d, (0, 1260), (d, 2280))), 2)
    return mix((whine * teeth, 0, 0.55), (unit(bp(noise(d), 900, 3200) * teeth), 0, 0.55), (squelch(0.12, 500, 1600, 5, 0.4), 0.17, 0.7))


def spin(d, f0, f1, rate0, rate1, shape):
    """Something flat tumbling: the whirr beats once a turn."""
    t = T(d)
    turn = 0.5 - 0.5 * np.cos(TAU * np.cumsum(seg(d, (0, rate0), (d, rate1))) / SR)
    body = unit(moving(noise(d), [f0, f1], 5)) + 0.5 * osc(seg(d, (0, f0 * 0.5), (d, f1 * 0.5)) * (1 + 0.04 * np.sin(TAU * 7 * t)))
    return body * (0.15 + 0.85 * turn**2) * shape


@sound(-20)
def sickle():
    d = 0.5
    return mix((spin(d, 900, 1900, 30, 20, seg(d, (0, 0), (0.03, 1), (d, 0.1))), 0, 1), (knock(700, 0.06), 0, 0.35))


@sound(-21)
def sickle_back():
    d = 0.42
    return mix((spin(d, 1800, 900, 18, 32, swell(d, 0.82, 1.3)), 0, 1), (knock(980, 0.07, (1, 2.4), 0.02), 0.36, 0.7), (bubble(520, 0.3, 2), 0.37, 0.4))


def sizzle(d, shape, count, lo=2000, hi=7000):
    return unit(grains(d, count, lo, hi, 0.007, False) * shape + 0.25 * grains(d, count // 3, 900, 2200, 0.012, False) * shape)


@sound(-20)
def acid():
    d = 0.45
    blob = mix((bubble(430, 0.3, 2), 0, 0.8), (bubble(590, 0.25, 2), 0.05, 0.6), (squelch(0.18, 500, 1600, 6), 0, 1))
    return mix((blob, 0, 1), (sizzle(d, seg(d, (0, 0.2), (0.15, 1), (d, 0)), 90), 0.03, 0.8))


@sound(-15)
def acid_burst():
    d = 1.15
    splash = mix((squelch(0.35, 300, 2200, 4, 1.6), 0, 1), (drive(thump(0.25, 150, 55), 2), 0, 0.6), (bp(noise(0.1), 700, 5000) * env(0.1, 0.001, 0.025), 0, 0.8))
    burn_ = sizzle(d, seg(d, (0, 1), (0.3, 0.6), (d, 0)), 280)
    return verb(mix((splash, 0, 1), (burn_, 0.02, 0.7), (unit(bubbles(d, 45, 400, 1800, env(d, 0.05, 0.4))), 0.05, 0.4)), 0.3, 0.2, 4000)


@sound(-21)
def phages():
    """Many little legs."""
    d = 0.6
    legs = [(knock(rng.uniform(1400, 3400), 0.025, (1, 2.2), 0.005), s, rng.uniform(0.3, 1)) for s in np.sort(rng.uniform(0, 0.45, 40))]
    chirps = [(gliss(0.04, f, f * 1.6) * env(0.04, 0.003, 0.012), s, 0.35) for f, s in zip(rng.uniform(900, 2000, 8), rng.uniform(0, 0.45, 8))]
    x = mix(*legs, *chirps)
    return verb(x * seg(len(x) / SR, (0, 0.5), (0.12, 1), (d, 0.2)), 0.2, 0.22, 4500)


@sound(-18)
def clot():
    d = 0.5
    glue = creak(0.34, [160, 45], (480, 760, 1250), 0.35, 9) * env(0.34, 0.02, 0.14)
    return verb(mix((squelch(0.3, 220, 900, 7), 0, 1), (glue, 0.06, 0.8), (drive(thump(0.2, 170, 60), 2), 0, 0.6), (gliss(d, 520, 190) * env(d, 0.01, 0.14), 0, 0.3)), 0.25, 0.2, 2200)


@sound(-16)
def nerve():
    d = 0.5
    t = T(d)
    buzz = np.sign(np.sin(TAU * 185 * t + 3 * np.sin(TAU * 43 * t))) * (np.repeat(rng.random(len(t) // 220 + 1), 220)[: len(t)] > 0.4)
    arc = bp(buzz, 600, 5200) * seg(d, (0, 1), (0.08, 0.8), (0.12, 0.2), (0.16, 0.9), (d, 0))
    return verb(mix((unit(arc), 0, 0.7), (grains(d, 40, 2000, 7000, 0.006), 0, 2), (knock(1500, 0.1, (1, 1.7, 2.6), 0.03), 0, 0.5)), 0.3, 0.25, 5000)


# ---------- Traits ----------


@sound(-16)
def trait_virus():
    """Inject: a rush, a stab, and a long drink."""
    d = 0.42
    drink = moving(noise(d), [380, 1500], 9) * (0.55 + 0.45 * np.sin(TAU * 17 * T(d))) * swell(d, 0.6, 1.2)
    stab = mix((bp(noise(0.03), 1500, 5000) * env(0.03, 0.0005, 0.007), 0, 1), (knock(880, 0.08), 0, 0.7), (squelch(0.1, 500, 1700, 5, 0.4), 0, 0.5))
    return verb(mix((whoosh(0.2, 700, 2600, 1400, 2.5, 0.8), 0, 0.6), (stab, 0.17, 1), (unit(drink), 0.22, 0.8)), 0.2, 0.2)


@sound(-16)
def trait_bacterium():
    """Divide: one stretches and becomes two."""
    stretch = creak(0.34, [60, 210], (430, 700, 1150), 0.25, 13) * swell(0.34, 0.85, 1.3)
    rise = gliss(0.36, 260, 620, 1.5) * swell(0.36, 0.85, 1.5)
    return verb(mix((stretch, 0, 0.6), (rise, 0, 0.35), (squelch(0.2, 400, 1600), 0.3, 0.8), (bubble(520, 0.3, 3.5), 0.33, 1), (bubble(700, 0.3, 3.5), 0.43, 1)), 0.25, 0.2)


@sound(-16)
def trait_fungus():
    """Sprout: threads crackling out in every direction."""
    d = 0.75
    grow = grains(d, 130, 800, 3800, 0.009, False) * seg(d, (0, 0.2), (0.4, 1), (d, 0))
    threads = creak(0.55, [40, 260, 120], (640, 1100, 1900), 0.5, 12) * swell(0.55, 0.6, 1.3)
    return verb(drive(mix((unit(grow), 0, 0.9), (threads, 0.05, 0.6), (drive(thump(0.3, 140, 50), 2), 0.28, 0.6), (gliss(d, 170, 480, 1.3) * swell(d, 0.45), 0, 0.3)), 1.4), 0.35, 0.22, 3000)


@sound(-16)
def trait_amoeba():
    """Engulf: one enormous slurp that closes."""
    d = 0.75
    slurp = moving(noise(d), [260, 700, 1500, 350], 8) * swell(d, 0.65, 1.2)
    x = mix((unit(slurp), 0, 0.9), (squelch(0.45, 200, 900, 6, 2), 0.05, 0.7), (wobble(gliss(d, 520, 150) * swell(d, 0.4), 0.002, 7), 0, 0.4), (bubble(230, 0.4, 5), 0.55, 0.9), (drive(thump(0.25, 110, 45), 2), 0.55, 0.7))
    return verb(x, 0.25, 0.2, 2200)


@sound(-16)
def trait_parasite():
    """New coat: you shimmer and are gone."""
    d = 0.9
    shimmer = sum(wobble(gliss(d, f, f * 1.45), 0.0012, rng.uniform(7, 13)) for f in (660, 990, 1480, 2210))
    return verb(mix((unit(shimmer) * swell(d, 0.25, 1.2), 0, 0.6), (whoosh(0.7, 3800, 1500, 500, 2, 0.2), 0, 0.55), (unit(bubbles(d, 40, 1000, 3600, seg(d, (0, 1), (d, 0)))), 0, 0.25)), 0.7, 0.35, 5000)


@sound(-16)
def trait_prion():
    """Convert: a right note folded wrong."""
    d = 0.85
    t = T(d)
    wrong = np.sin(TAU * 466 * t + seg(d, (0, 0), (0.5, 5), (d, 2)) * np.sin(TAU * 659 * t)) * swell(d, 0.55, 1.1)
    back = bell(622, 0.55, (1, 1.41, 2.83), 0.3)[::-1]
    return verb(mix((back, 0, 0.6), (wrong, 0.1, 0.55), (creak(0.3, [300, 80], (1300, 2100), 0.4, 14), 0.45, 0.3), (bell(440, 0.4, (1, 1.41, 2.83), 0.15), 0.55, 0.6)), 0.5, 0.3, 3500)


@sound(-21)
def trait_ready():
    return verb(mix((bell(880, 0.3, tau=0.1), 0, 0.8), (bell(1319, 0.45, tau=0.15), 0.09, 1), (bubble(1760, 0.2, 2), 0.09, 0.3)), 0.3, 0.25, 5000)


# ---------- The immune system ----------


def horn(f, d, shape, bright=1400):
    """A blown, buzzing note heard through water."""
    t = T(d)
    x = sum(np.sin(TAU * f * k * t * (1 + 0.002 * np.sin(TAU * 5 * t))) / k for k in range(1, 9))
    return lp(x, bright) * shape


@sound(-14)
def hunted():
    """It is coming for you: three hard stabs, a tritone apart."""
    stab = lambda f: horn(f, 0.17, env(0.17, 0.006, 0.07), 2600) + 0.7 * horn(f * 1.414, 0.17, env(0.17, 0.006, 0.06), 2600)
    x = mix((stab(466), 0, 1), (stab(466), 0.17, 0.85), (stab(440), 0.34, 1), (drive(thump(0.2, 130, 55), 2), 0, 0.6), (drive(thump(0.2, 130, 55), 2), 0.34, 0.6))
    return verb(drive(x, 1.5), 0.35, 0.25, 3000)


@sound(-18)
def neutrophil_strike():
    return mix((bp(noise(0.025), 1100, 4200) * env(0.025, 0.0005, 0.007), 0, 1), (knock(680, 0.1, tau=0.025), 0, 0.8), (squelch(0.15, 420, 1500, 6, 0.6), 0.008, 0.7), (thump(0.1, 190, 75), 0, 0.5))


@sound(-18)
def macrophage_windup():
    """0.75 s, the same as the rule: a great bulk drawing back, loudest just before it falls."""
    d = 0.78
    rise = seg(d, (0, 0.08), (0.73, 1), (d, 0))
    groan = mouth(glottis(seg(d, (0, 62), (0.73, 118), (d, 118)), 0.2), [(320, 5, 1), (610, 6, 0.8), (1150, 7, 0.3)])
    stretch = creak(d, [35, 150], (450, 740, 1200), 0.3, 10)
    return verb(mix((unit(groan) * rise, 0, 0.8), (stretch * rise, 0, 0.45), (unit(bubbles(d, 50, 250, 1100, rise)), 0, 0.3)), 0.2, 0.2, 2000)


@sound(-13)
def macrophage_strike():
    slam = drive(thump(0.45, 135, 36, 0.13), 3)
    return verb(mix((slam, 0, 0.75), (knock(470, 0.24, (1, 1.55, 2.4, 3.6), 0.07), 0, 1.1), (bp(noise(0.1), 500, 3200) * env(0.1, 0.001, 0.028), 0, 2), (squelch(0.4, 320, 1800, 5, 2), 0.02, 1.2), (grains(0.2, 24, 800, 3200), 0.02, 1.8)), 0.4, 0.22, 3000)


@sound(-17)
def tcell_strike():
    """Holes punched in your wall, then the leak."""
    punch = mix((knock(1500, 0.06, (1, 1.83, 2.7), 0.014), 0, 1), (bp(noise(0.012), 2000, 6500) * env(0.012, 0.0003, 0.004), 0, 1))
    d = 0.3
    leak = bp(noise(d), 1800, 4800) * env(d, 0.02, 0.08)
    return mix((punch, 0, 1), (punch, 0.055, 0.85), (punch, 0.11, 0.7), (unit(leak), 0.11, 0.45), (thump(0.12, 170, 60), 0, 0.5), (bubble(560, 0.3, 2), 0.14, 0.4))


@sound(-16)
def immune_die():
    d = 0.8
    sag = wobble(gliss(d, 480, 130, 0.6) * env(d, 0.01, 0.25), 0.002, 11)
    return verb(mix((bubble(300, 0.35, 5), 0, 1), (squelch(0.45, 250, 1500, 5, 1.6), 0.01, 0.9), (sag, 0.02, 0.4), (unit(bubbles(d, 60, 300, 1800, env(d, 0.02, 0.22))), 0.05, 0.5), (grains(0.15, 16, 900, 3500), 0, 1)), 0.3, 0.2, 2600)


# ---------- The fever and the dead ----------


@sound(-16)
def circle_closes():
    """The fever begins to close in. All hear it, five times a match, so it is round and warm: two notes upwards over a drum, and a breath of fire."""
    def call(f, d):
        shape = seg(d, (0, 0), (0.07, 1), (d * 0.6, 0.7), (d, 0))
        return horn(f, d, shape, 1700) + 0.6 * horn(f * 1.5, d, shape, 1500)

    drum = mix((drive(thump(0.35, 120, 48), 2), 0, 1), (knock(430, 0.14, tau=0.035), 0, 0.5))
    flare = (unit(bp(noise(1.2), 900, 3200)) * 0.5 + grains(1.2, 40, 1500, 4500, 0.008, False) * 2) * swell(1.2, 0.7, 2)
    x = mix((call(294, 0.55), 0, 0.8), (call(392, 1.15), 0.42, 1), (bell(587, 0.8, tau=0.3), 0, 0.45), (bell(784, 1.2, tau=0.45), 0.42, 0.55), (drum, 0, 0.6), (drum, 0.42, 0.75), (flare, 0.45, 0.14))
    return verb(x, 0.6, 0.25, 2800)


@sound(-17)
def circle_closed():
    """It has arrived: one deep soft stroke, two low glass notes going down, embers."""
    embers = sizzle(0.8, seg(0.8, (0, 1), (0.8, 0)), 80, 1500, 4000)
    x = mix((drive(thump(0.5, 105, 36, 0.16), 2.5), 0, 0.5), (knock(440, 0.45, (1, 1.5, 2.01, 3.0), 0.14), 0, 1.3), (bell(294, 0.9, tau=0.3, a=0.01), 0.03, 0.55), (bell(196, 1.0, tau=0.4, a=0.02), 0.24, 0.5), (embers, 0.05, 0.12))
    return verb(x, 0.6, 0.25, 2200)


@sound(-17)
def spore():
    """Curling up into a hard little shell."""
    d = 0.7
    shrink = creak(0.35, [70, 320], (700, 1180, 2000), 0.3, 12) * swell(0.35, 0.7)
    return verb(mix((shrink, 0, 0.6), (gliss(d, 700, 240) * env(d, 0.01, 0.14), 0, 0.14), (knock(930, 0.2, (1, 2.71, 4.4), 0.06), 0.32, 0.9), (grains(0.3, 30, 2500, 6000, 0.006), 0.32, 0.9)), 0.35, 0.25, 3500)


@sound(-15)
def revive():
    d = 1.0
    bloom = unit(sum(wobble(gliss(d, f * 0.75, f, 0.3), 0.001, 6) for f in (392, 587, 784))) * swell(d, 0.55, 1.4)
    return verb(mix((bloom, 0, 0.6), (unit(bubbles(d, 60, 500, 2600, seg(d, (0, 0.2), (0.55, 1), (d, 0)))), 0, 0.4), (lubdub(), 0.05, 0.5), (bell(1175, 0.7, tau=0.25), 0.55, 0.45), (bell(1568, 0.7, tau=0.25), 0.66, 0.35)), 0.6, 0.3, 4000)


# ---------- The bite ----------


def whine(f0, shape, bright):
    """A mosquito's wings: a few hundred beats a second, never quite steady."""
    d = len(shape) / SR
    t = T(d)
    wander = lp(rng.standard_normal(len(t)), 7)
    wander /= np.max(np.abs(wander)) + 1e-9
    f = f0 * (1 + 0.035 * wander + 0.012 * np.sin(TAU * 8.5 * t))
    ph = TAU * np.cumsum(f) / SR
    x = sum(np.sin(k * ph + k) * a for k, a in ((1, 1), (2, 0.75), (3, 0.5), (4, 0.22), (5, 0.16), (6, 0.08)))
    far = lp(x, 900)
    return (far * (1 - bright) + x * bright) * shape * (0.82 + 0.18 * np.sin(TAU * 31 * t + 5 * wander))


@sound(-18)
def mosquito_fly():
    """Follows the film: play at 2.0 s. It circles in, and lands 4.4 s later with six tiny steps."""
    d = 4.4
    shape = seg(d, (0, 0), (0.5, 0.06), (1.6, 0.14), (2.3, 0.45), (2.8, 0.28), (3.4, 1), (3.8, 0.55), (4.2, 0.95), (4.37, 0.75), (d, 0))
    buzz = whine(seg(d, (0, 520), (1.6, 545), (3.4, 610), (3.8, 530), (4.3, 575), (d, 430)), shape, seg(d, (0, 0), (1.5, 0.25), (3.4, 1), (d, 0.9)))
    feet = [(knock(f, 0.018, (1, 2.1), 0.003), d + 0.02 + s, g) for f, s, g in zip((2300, 1900, 2600, 2100, 2450, 1750), (0, 0.04, 0.09, 0.17, 0.2, 0.3), (0.7, 0.55, 0.62, 0.45, 0.5, 0.4))]
    return mix((buzz, 0, 0.8), *feet)


@sound(-28)
def mosquito_probe():
    """One dry, soft tap of the mouthparts."""
    return mix((knock(1400, 0.035, (1, 1.9, 3.1), 0.005), 0, 0.7), (bp(noise(0.03), 1500, 6000) * env(0.03, 0.001, 0.006), 0, 1.4), (knock(520, 0.04, tau=0.008), 0, 0.5))


@sound(-16)
def needle_in():
    """The skin breaks with a crisp crunch, then the needle saws down, pushing and pulling fifteen times a second."""
    d = 2.0
    t = T(d)
    crunch_ = mix((grains(0.16, 55, 1200, 6000, 0.008), 0, 2.4), (bp(noise(0.03), 900, 5000) * env(0.03, 0.0005, 0.008), 0.02, 1), (knock(640, 0.12, tau=0.03), 0.02, 0.7), (thump(0.2, 150, 55), 0.02, 0.8))
    saw = (0.5 - 0.5 * np.cos(TAU * 15 * t)) ** 3 * seg(d, (0, 0), (0.18, 0), (0.25, 1), (1.0, 0.7), (1.5, 0), (d, 0))
    grind = unit(bp(noise(d), 500, 2400)) + 0.5 * creak(d, [300, 220], (780, 1300), 0.3, 8) + 0.4 * np.sin(TAU * 150 * t)
    slide = whoosh(1.6, 1500, 800, 300, 3, 0.3)
    return verb(mix((crunch_, 0, 1), (grind * saw, 0, 0.55), (slide, 0.25, 0.25), (squelch(0.4, 250, 1000, 6), 1.35, 0.4)), 0.3, 0.18, 2500)


@loop(3, -22, "64k")
def needle_down():
    """Deep in: each push grinds through fibres."""
    d = 3.0
    parts = []
    for i in range(6):
        s = i * 0.5
        grind = creak(0.36, [rng.uniform(80, 130), rng.uniform(170, 240)], (rng.uniform(380, 520), rng.uniform(800, 1100), 1700), 0.35, 9) * swell(0.36, 0.55, 1.3)
        parts += [(grind, s, 0.6), (squelch(0.3, 250, 900, 6), s + 0.14, 0.45), (drive(thump(0.24, 90, 48), 2), s + 0.02, 0.5), (grains(0.25, 14, 900, 3200), s + 0.1, 0.8)]
    bed = cnoise(d, band(520, 0.8)) * (0.7 + 0.3 * np.cos(TAU * 2 * T(d)))
    return lay(d, parts) + bed * 0.6 + 0.035 * np.sin(TAU * 64 * T(d))


@sound(-15)
def eject():
    """Out of the needle: a suck, a pop, and the open stream."""
    suck = moving(noise(0.3), [300, 1900], 9) * swell(0.3, 0.9, 2)
    out = mix((bubble(340, 0.35, 5), 0, 1), (squelch(0.25, 400, 1900), 0, 0.7), (whoosh(0.8, 2300, 1100, 450, 1.2, 0.15), 0.02, 0.8), (unit(bubbles(0.8, 70, 500, 2600, env(0.8, 0.01, 0.2))), 0.02, 0.6), (drive(thump(0.35, 140, 40), 2.5), 0, 0.8))
    return verb(mix((unit(suck), 0, 0.6), (out, 0.27, 1)), 0.35, 0.2, 2800)


@sound(-28)
def intro_garden():
    """Play at 0 s: an evening garden, gone in a rush of air as the view dives to the arm (3.6 s)."""
    d = 5.0
    t = T(d)
    cricket = np.sin(TAU * 4300 * t) * (np.sin(TAU * 31 * t) > 0) * (np.sin(TAU * 1.9 * t) > 0.35)
    other = np.sin(TAU * 3700 * t) * (np.sin(TAU * 24 * t) > 0) * (np.sin(TAU * 1.3 * t + 2) > 0.55)
    wind = unit(bp(noise(d), 250, 900)) * (0.6 + 0.4 * np.sin(TAU * 0.37 * t))
    road = unit(lp(noise(d), 180))
    garden = (lp(cricket, 6000) * 0.14 + lp(other, 5000) * 0.09 + wind * 0.25 + road * 0.12) * seg(d, (0, 0), (0.6, 1), (3.6, 1), (4.8, 0), (d, 0))
    return mix((garden, 0, 1), (whoosh(1.4, 300, 1800, 500, 1.3, 0.6), 3.4, 0.8))


@sound(-16)
def intro_dive():
    """Play at 11.3 s: a rising rush into the skin, the world closes over (12.2 s), a warm swell (14.2 s)."""
    d = 3.8
    rush = moving(noise(d), [300, 800, 3200, 900, 400, 350], 1.4) * seg(d, (0, 0), (0.85, 1), (1.0, 0.35), (2.6, 0.12), (d, 0))
    plunge = mix((drive(thump(0.7, 140, 35, 0.2), 2.5), 0, 0.75), (squelch(0.45, 450, 2200, 5, 2), 0, 1.3), (unit(bubbles(1.6, 90, 300, 1800, env(1.6, 0.02, 0.45), 0.1, 1.5)), 0.02, 0.6))
    chord = sum(np.sin(TAU * f * T(1.4) + p) for p, f in enumerate((147, 220, 294, 441, 587)))
    warm = lp(unit(chord), 900) * swell(1.4, 0.65, 1.3)
    return verb(mix((unit(rush), 0, 0.9), (plunge, 0.9, 1), (warm, 2.4, 0.5), (lubdub(), 1.7, 0.5), (lubdub(), 2.53, 0.55)), 0.5, 0.2, 2000)


@sound(-24)
def intro_chatter():
    """Play at 13.2 s: the germs crowded in the needle, clicking."""
    d = 1.2
    parts = []
    for s in np.sort(rng.uniform(0, 1.0, 16)):
        f = rng.uniform(700, 2400)
        for k in range(int(rng.integers(1, 5))):
            parts.append((knock(f * (1 + 0.04 * k), 0.035, (1, 1.7), 0.007), s + k * rng.uniform(0.028, 0.05), rng.uniform(0.3, 0.9)))
        if rng.random() < 0.5:
            parts.append((bubble(f * 0.6, 0.3, 2), s, 0.5))
    x = mix(*parts)
    return verb(x * seg(len(x) / SR, (0, 0.6), (0.5, 1), (d, 0.2)), 0.25, 0.25, 3500)


# ---------- The patient ----------


@sound(-22)
def hum():
    """Humming to themselves, mouth shut."""
    notes = [(220, 0.0, 0.34), (247, 0.36, 0.3), (262, 0.68, 0.5), (220, 1.3, 0.28), (196, 1.62, 0.75)]
    parts = []
    for f, s, d in notes:
        t = T(d)
        v = glottis(f * (1 + 0.012 * np.sin(TAU * 5.2 * t)) * seg(d, (0, 0.96), (0.08, 1), (d, 1)), 0.02)
        parts.append((mouth(v, [(300, 5, 0.7), (850, 4, 1.6), (1250, 6, 1.0), (2300, 9, 0.3)]) * seg(d, (0, 0), (0.06, 1), (d - 0.08, 0.85), (d, 0)), s, 1))
    return chest(unit(mix(*parts)))


@sound(-17)
def cough():
    def one(f, d):
        burst = mouth(noise(d) * env(d, 0.004, d / 5), [(520, 2.5, 1), (1150, 3, 0.8), (2400, 3, 0.4)])
        voice = mouth(glottis(seg(d, (0, f * 1.3), (d, f * 0.75)), 0.5), [(600, 4, 1), (1100, 5, 0.6)]) * env(d, 0.02, d / 3.5)
        return mix((unit(burst), 0, 1), (unit(voice), 0.02, 0.8), (drive(thump(0.16, 120, 55), 2), 0, 0.4), (unit(bubbles(d, 14, 250, 900, env(d, 0.01, d / 3))), 0.02, 0.25))

    return chest(mix((one(170, 0.3), 0, 1), (one(150, 0.34), 0.36, 0.85), (one(125, 0.4), 0.88, 0.45)))


@sound(-19)
def groan():
    d = 1.6
    t = T(d)
    f0 = seg(d, (0, 118), (0.3, 135), (d, 82)) * (1 + 0.018 * np.sin(TAU * 4.6 * t))
    v = glottis(f0, 0.12)
    # The vowel slides from "uh" towards "mm" as the mouth closes.
    open_ = seg(d, (0, 0.6), (0.3, 1), (0.9, 0.8), (d, 0.1))
    x = mouth(v, [(300, 5, 0.4)]) + mouth(v, [(620, 5, 1.4), (1050, 6, 1.2), (2350, 8, 0.35)]) * open_
    return chest(unit(x * seg(d, (0, 0), (0.18, 1), (1.0, 0.75), (d, 0))))


@sound(-17)
def heart_great():
    """The heart from beside it: every beat of the match, deep and close. The knocks and the rush are what a phone can play of it."""
    lub = mix((drive(thump(0.34, 78, 34, 0.11), 2.8), 0, 0.6), (knock(190, 0.2, (1, 1.9, 2.8, 4.1), 0.06), 0.004, 0.8), (knock(440, 0.14, (1, 1.52, 2.21), 0.035), 0.006, 1.3), (bp(noise(0.1), 420, 1200) * env(0.1, 0.006, 0.03), 0, 2.2))
    dub = mix((drive(thump(0.24, 96, 44, 0.07), 2.4), 0, 0.55), (knock(240, 0.14, (1, 2.1, 3.1), 0.04), 0.003, 0.7), (knock(580, 0.1, (1, 1.48, 2.3), 0.025), 0.004, 1.2), (bp(noise(0.07), 560, 1500) * env(0.07, 0.004, 0.02), 0, 1.9))
    surge = whoosh(0.55, 160, 560, 130, 1.2, 0.25)
    return lp(verb(mix((lub, 0, 1), (dub, 0.21, 0.65), (surge, 0.04, 0.35)), 0.35, 0.2, 1600), 2200)


# ---------- Loops. Each is exactly periodic ----------


def cnoise(d, shape):
    """Noise that repeats exactly, shaped by a gain over frequency, at unit loudness."""
    n = int(round(d * SR))
    f = np.fft.rfftfreq(n, 1 / SR)
    spec = np.exp(1j * rng.uniform(0, TAU, len(f))) * shape(np.maximum(f, 1))
    spec[0] = 0
    x = np.fft.irfft(spec, n)
    return x / (np.std(x) + 1e-12) * 0.25


def band(centre, octaves):
    return lambda f: np.exp(-0.5 * (np.log2(f / centre) / octaves) ** 2)


def turns(d, f):
    """The nearest frequency that fits a whole number of times into the loop."""
    return max(1, round(f * d)) / d


def lay(d, parts):
    """Places one-shots on a loop; tails wrap to the start."""
    n = int(round(d * SR))
    out = np.zeros(n)
    for x, s, g in parts:
        np.add.at(out, (int(s * SR) + np.arange(len(x))) % n, x * g)
    return out


def around(x, fn):
    """Runs a filter over a loop as if it had been playing forever."""
    return fn(np.concatenate([x, x]))[len(x) :]


def cverb(x, d=0.6, wet=0.35, dark=2200):
    ir = lp(noise(d), dark) * np.exp(-6 * T(d) / d)
    ir /= np.sqrt(np.sum(ir**2)) + 1e-9
    pad = np.zeros(len(x))
    pad[: len(ir)] = ir
    return x + np.fft.irfft(np.fft.rfft(x) * np.fft.rfft(pad), len(x)) * wet


def pulse(d, beats, sharp=3.0):
    """The push of each heartbeat along a vessel: quick rise, slow fall, `beats` times in the loop."""
    ph = (T(d) * beats / d) % 1
    return (np.clip(ph / 0.14, 0, 1) * np.exp(-np.maximum(0, ph - 0.14) * sharp)) * (1 - np.clip((ph - 0.9) / 0.1, 0, 1))


def slow(d, fastest):
    """A wandering value that repeats with the loop, around zero and seldom beyond a half."""
    return cnoise(d, lambda f: np.where(f < fastest, 1.0, 0.0))


@loop(10, -36)
def amb_land():
    """The open land inside a body: a wide soft air, and far off in it fibres that give, drops that fall, blood going by."""
    d = 10.0
    t = T(d)
    air = cnoise(d, band(250, 1.1)) * (0.8 + 0.2 * np.sin(TAU * turns(d, 0.2) * t))
    glint = cnoise(d, band(950, 0.7)) * (0.5 + 0.5 * np.sin(TAU * turns(d, 0.3) * t + 2)) * 0.08
    far = []
    for s in np.arange(6) * d / 6 + rng.uniform(-0.5, 0.5, 6):
        n, f = rng.uniform(0.5, 1.2), rng.uniform(250, 560)
        fibre = creak(n, [rng.uniform(25, 60), rng.uniform(40, 110), rng.uniform(18, 50)], (f, f * 1.6), 0.35, 22) * swell(n, 0.5, 1.5)
        far.append((fibre, s, rng.uniform(0.3, 0.7)))
    far += [(bubble(f, 0.25, 3), s, g) for f, s, g in zip(rng.uniform(500, 1300, 14), rng.uniform(0, d, 14), rng.uniform(0.1, 0.4, 14))]
    far += [(whoosh(n, 240, 720, 200, 2), s, 0.35) for n, s in zip(rng.uniform(1.4, 2.4, 3), (0.8, 4.3, 7.6))]
    return air * 0.7 + glint + cverb(lay(d, far), 2.2, 1.1, 2000) * 1.3


@loop(7.5, -30)
def river():
    """A river of blood close by: it rushes, surges a little with each beat, gurgles, and carries red cells past."""
    d = 7.5
    push = pulse(d, 9, 2.4)
    rush = cnoise(d, band(430, 1.0)) * (0.65 + 0.35 * push) + cnoise(d, band(1300, 0.6)) * (0.05 + 0.09 * push) + cnoise(d, band(140, 0.8)) * 0.25
    brush = []
    for s in np.arange(18) * d / 18 + rng.uniform(-0.15, 0.15, 18):
        n, f = rng.uniform(0.14, 0.34), rng.uniform(450, 1700)
        brush.append((whoosh(n, f * 0.6, f * 1.5, f * 0.5, 3.5), s, rng.uniform(0.35, 1)))
    gurgle = lay(d, [(bubble(f, 0.15, 2), s, 0.4) for f, s in zip(rng.uniform(300, 1200, 40), rng.uniform(0, d, 40))])
    return rush * 0.75 + cverb(lay(d, brush) * 0.95 + gurgle * 0.4, 0.3, 0.3)


@loop(4, -25, "64k")
def glide():
    """On the way down from the needle: the wind, and one's own soft wall fluttering in it."""
    d = 4.0
    t = T(d)
    gust = 0.8 + 0.2 * np.sin(TAU * turns(d, 0.5) * t) + 0.12 * np.sin(TAU * turns(d, 1.25) * t + 1)
    centres = 620 + 300 * np.sin(TAU * np.arange(64) / 32)
    wind = unit(around(cnoise(d, band(700, 1.6)), lambda x: moving(x, np.tile(centres, 2), 1.0)))
    flap = (0.5 + 0.5 * np.sin(TAU * turns(d, 13) * t + 1.5 * np.sin(TAU * turns(d, 0.75) * t))) ** 3
    skin = cnoise(d, band(480, 0.6)) * flap
    return (wind * 0.7 + cnoise(d, band(220, 0.9)) * 0.5 + cnoise(d, band(3200, 0.6)) * 0.07) * gust + skin * 1.2


@loop(6, -24, "64k")
def fire():
    """The wall of flames from outside it: a roar that billows, flames that flap, and single loud cracks."""
    d = 6.0
    roar = cnoise(d, band(150, 0.9)) * np.clip(1 + 1.6 * slow(d, 7), 0.2, None)
    flames = cnoise(d, band(520, 0.8)) * np.clip(1 + 2.2 * slow(d, 11), 0, None) ** 2
    cracks = [(bp(noise(0.03), f * 0.7, f * 1.5) * env(0.03, 0.0005, 0.006), s, rng.uniform(0.2, 1) ** 2) for f, s in zip(rng.uniform(900, 4000, 80), rng.uniform(0, d, 80))]
    wood = [(knock(f, 0.04, (1, 1.7, 2.9), 0.006), s, rng.uniform(0.2, 1)) for f, s in zip(rng.uniform(500, 1100, 16), rng.uniform(0, d, 16))]
    gusts = [(whoosh(0.9, 200, 950, 160, 1.4), s, 1) for s in (0.4, 2.3, 4.1)]
    return roar * 0.65 + flames * 0.4 + unit(lay(d, cracks)) * 1.3 + lay(d, wood) * 0.3 + lay(d, gusts) * 0.35


@loop(10, -31)
def amb_cell():
    """Inside a cell: a warm hum, little motors walking their tracks, the membrane creaking around you."""
    d = 10.0
    t = T(d)
    hum_ = sum(np.sin(TAU * turns(d, f) * t + p) * a * (0.8 + 0.2 * np.sin(TAU * turns(d, r) * t + p)) for f, a, p, r in ((98, 0.5, 0, 0.2), (147, 0.35, 1, 0.3), (196, 0.25, 2, 0.5), (294, 0.14, 3, 0.4), (440, 0.07, 4, 0.7), (588, 0.035, 5, 0.3)))
    motors = []
    for s in rng.uniform(0, d, 11):
        f, step = rng.uniform(1100, 2600), rng.uniform(0.055, 0.11)
        steps = int(rng.integers(5, 18))
        g = rng.uniform(0.12, 0.45)
        motors += [(knock(f * (1.06 if k % 2 else 1), 0.025, (1, 2.3), 0.004), s + k * step, g * np.sin(np.pi * (k + 0.5) / steps)) for k in range(steps)]
    walls = [(creak(n, [rng.uniform(30, 90), rng.uniform(60, 120)], (f, f * 1.5), 0.25, 24) * swell(n, 0.5, 1.5), s, 0.28) for n, f, s in zip(rng.uniform(0.5, 1.1, 4), rng.uniform(330, 620, 4), rng.uniform(0, d, 4))]
    thick = cnoise(d, band(380, 0.9)) * (0.12 + 0.05 * np.sin(TAU * turns(d, 0.3) * t))
    return hum_ * 0.13 + thick + cverb(lay(d, motors) * 0.8 + lay(d, walls), 0.25, 0.35, 3000) * 1.1


@loop(10, -34)
def amb_brain():
    """Nerves firing far away: crackling bursts that run down a line."""
    d = 10.0
    spikes = []
    for s in rng.uniform(0, d, 26):
        f, gap = rng.uniform(1100, 3200), rng.uniform(0.012, 0.045)
        g = rng.uniform(0.2, 1)
        for k in range(int(rng.integers(2, 12))):
            spikes.append((knock(f, 0.02, (1, 1.53, 2.7), 0.003), s + k * gap * (1 + 0.06 * k), g * 0.92**k))
    zaps = [(bp(noise(0.3), 900, 3800) * (np.sin(TAU * 90 * T(0.3)) > 0.3) * swell(0.3, 0.5), s, 0.18) for s in rng.uniform(0, d, 5)]
    air = cnoise(d, band(3000, 0.6)) * 0.02
    drone = sum(np.sin(TAU * turns(d, f) * T(d)) for f in (220, 330.6)) * 0.006
    return cverb(lay(d, spikes + zaps), 0.9, 0.8, 3000) * 0.6 + air + drone


@loop(10, -32)
def amb_lungs():
    """Two slow breaths through fluid, crackling as the little sacs pop open."""
    d = 10.0
    ph = (T(d) % 5) / 5
    inhale = np.where(ph < 0.42, np.sin(np.pi * np.clip(ph / 0.42, 0, 1)) ** 2, 0)
    exhale = np.where(ph > 0.5, np.sin(np.pi * np.clip((ph - 0.5) / 0.46, 0, 1)) ** 2, 0)
    air = cnoise(d, band(950, 0.8)) * inhale + cnoise(d, band(430, 0.8)) * exhale * 0.8
    crackle = lay(d, [(knock(rng.uniform(600, 1900), 0.02, (1, 1.6), 0.003), k * 5 + rng.triangular(0.5, 1.6, 2.1), rng.uniform(0.1, 0.55)) for k in range(2) for _ in range(34)])
    gurgle = bubbles(d, 80, 220, 900, 0.05 + exhale + 0.4 * inhale, 0.1, 2)
    return air * 0.7 + cverb(crackle + gurgle * 0.28, 0.4, 0.4) * 0.8


@loop(10, -33)
def amb_spleen():
    """A crowd of cells all muttering at once."""
    d = 10.0
    voices = []
    for s in rng.uniform(0, d, 130):
        n = rng.uniform(0.07, 0.24)
        f0 = rng.uniform(90, 260)
        f1, f2 = rng.uniform(300, 750), rng.uniform(800, 1700)
        v = mouth(glottis(seg(n, (0, f0), (n, f0 * rng.uniform(0.7, 1.45))), 0.15), [(f1, 6, 1), (f2, 8, 0.5)]) * swell(n, 0.4, 1.4)
        voices.append((unit(v), s, rng.uniform(0.15, 0.7)))
    wet = lay(d, [(bubble(f, 0.2, 2), s, 0.25) for f, s in zip(rng.uniform(250, 900, 40), rng.uniform(0, d, 40))])
    return cverb(around(lay(d, voices), lambda x: lp(x, 1900)) + wet, 0.6, 0.5, 1800) * 0.6 + cnoise(d, band(340, 1.0)) * 0.12


@loop(8, -33)
def amb_gut():
    """The gut at work: gas and pulp squeezed along, in long gurgling runs."""
    d = 8.0
    runs = []
    for s in np.arange(6) * d / 6 + rng.uniform(-0.4, 0.4, 6):
        n = rng.uniform(0.4, 1.1)
        f = rng.uniform(170, 320)
        stutter = (0.5 + 0.5 * np.sin(TAU * rng.uniform(9, 17) * T(n))) ** 2
        squeeze = moving(noise(n), [f, f * rng.uniform(1.6, 3), f * rng.uniform(0.7, 1.4)], 9) * stutter * swell(n, 0.5, 1.2)
        runs.append((unit(squeeze), s, rng.uniform(0.45, 0.9)))
        at = s + n * 0.3
        for _ in range(int(rng.integers(5, 13))):
            runs.append((bubble(rng.uniform(200, 650), 0.3, 3), at, rng.uniform(0.2, 0.6)))
            at += rng.uniform(0.035, 0.11)
    return cverb(lay(d, runs), 0.5, 0.4, 1600) * 0.8 + cnoise(d, band(130, 0.8)) * 0.1


@loop(8, -34)
def amb_stomach():
    """The lake of acid: it seethes all the time, and now and then a big slow bubble breaks."""
    d = 8.0
    fizz = [(bp(noise(0.012), f * 0.7, f * 1.4) * env(0.012, 0.0005, 0.003), s, rng.uniform(0.2, 1) ** 2) for f, s in zip(rng.uniform(1600, 5000, 500), rng.uniform(0, d, 500))]
    simmer = [(bubble(f, 0.2, 1.6), s, rng.uniform(0.15, 0.5)) for f, s in zip(rng.uniform(300, 1300, 110), rng.uniform(0, d, 110))]
    big = [(mix((bubble(f, 0.4, 5), 0, 1), (bp(noise(0.04), 900, 3500) * env(0.04, 0.001, 0.01), 0.09, 0.5)), s, 0.45) for f, s in zip(rng.uniform(140, 320, 7), np.arange(7) * d / 7 + rng.uniform(-0.3, 0.3, 7))]
    churn = cnoise(d, band(220, 0.8)) * (1 + 1.2 * slow(d, 1.5))
    seethe = lay(d, fizz)
    return seethe / np.std(seethe) * 0.07 + cverb(lay(d, simmer + big), 0.35, 0.3, 2400) * 0.55 + churn * 0.05


@loop(4, -24, "64k")
def infect():
    """A climb that never arrives: tones an octave apart slide up and hand over to each other (Shepard)."""
    d = 4.0
    t = T(d)
    out, phase = np.zeros(len(t)), 0.0
    f0, octaves = 90.0, 6
    for k in range(octaves):
        f = f0 * 2 ** (k + t / d)
        ph = phase + TAU * f0 * 2**k * d / np.log(2) * (2 ** (t / d) - 1)
        weight = np.sin(np.pi * (k + t / d) / octaves) ** 2
        out += (np.sin(ph) + 0.3 * np.sin(2 * ph)) * weight
        phase += TAU * f0 * 2**k * d / np.log(2)
    throb = 0.6 + 0.4 * (0.5 - 0.5 * np.cos(TAU * 6 * t)) ** 2
    boil = lay(d, [(bubble(f, 0.25, 1.6), s, 0.4) for f, s in zip(rng.uniform(400, 2200, 90), rng.uniform(0, d, 90))])
    return out / 3 * throb + cverb(boil, 0.3, 0.3) * 0.45 + cnoise(d, band(600, 0.8)) * 0.15


@loop(2, -21, "64k")
def beam():
    """The prion's ray: a tone that folds wrongly on itself, gritty with tiny crystals."""
    d = 2.0
    t = T(d)
    index = 2.2 + 1.3 * np.sin(TAU * 1.5 * t)
    tone = np.sin(TAU * 466 * t + index * np.sin(TAU * 659 * t)) + 0.6 * np.sin(TAU * 233 * t + 1.5 * np.sin(TAU * 329.5 * t))
    shiver = 0.7 + 0.3 * np.sin(TAU * 23 * t)
    grit = lay(d, [(knock(rng.uniform(1600, 3800), 0.018, (1, 1.41), 0.003), s, rng.uniform(0.2, 0.8)) for s in rng.uniform(0, d, 70)])
    return tone * shiver * 0.3 + grit * 0.55 + cnoise(d, band(1900, 0.5)) * 0.25 * shiver


@loop(4, -21, "64k")
def burn():
    """Standing in fever: frying, and a rising throb in your own ears."""
    d = 4.0
    t = T(d)
    fry = lay(d, [(bp(noise(0.01), f * 0.7, f * 1.4) * env(0.01, 0.0005, 0.003), s, rng.uniform(0.2, 1) ** 2) for f, s in zip(rng.uniform(1200, 5500, 420), rng.uniform(0, d, 420))])
    hiss = cnoise(d, band(2600, 0.9)) * (0.55 + 0.45 * np.sin(TAU * 0.75 * t))
    heat = sum(np.sin(TAU * f * t + 3 * np.sin(TAU * 1.0 * t)) for f in (523, 554)) * (0.5 - 0.5 * np.cos(TAU * 2.0 * t)) ** 2
    return unit(fry) * 0.6 + hiss * 0.5 + heat * 0.09 + cnoise(d, band(140, 0.6)) * 0.3


# ---------- Music. All three sit on the heart's 72, so the client can speed them up together ----------

BEAT = 60 / 72
D3 = 146.83


def hz(semitones):
    return D3 * 2 ** (semitones / 12)


def pad(semitones, d, bright=700):
    """Slow strings under water: detuned partials that fade in and out."""
    t = T(d)
    x = 0
    for st in semitones:
        for det in (0.997, 1.003):
            f = hz(st) * det
            x = x + sum(np.sin(TAU * f * k * t + rng.uniform(0, TAU)) / k**1.4 for k in range(1, 7))
    return hp(lp(x, bright * 1.5), 210, 1) * seg(d, (0, 0), (d * 0.3, 1), (d * 0.7, 0.85), (d, 0)) / len(semitones)


def pluck(semitones, d=0.5, tau=0.14, bright=2.0):
    """A soft mallet on something hollow."""
    t = T(d)
    f = hz(semitones)
    x = np.sin(TAU * f * t + bright * np.exp(-t / 0.04) * np.sin(TAU * 2 * f * t)) + 0.3 * np.sin(TAU * 3 * f * t) * np.exp(-t / 0.05)
    return x * env(d, 0.005, tau)


def drop(semitones):
    return bubble(hz(semitones) * 4, 0.12, 4)


@loop(32 * BEAT, -24, "64k")
def music_lobby():
    """Waiting and curious: four slow chords, a marimba-like tune, a relaxed heart."""
    d = 32 * BEAT
    chords = [(0, 7, 14, 15), (-4, 3, 7, 12), (-7, 0, 9, 16), (-2, 5, 10, 14)]
    parts = []
    for i, c in enumerate(chords):
        at = i * 8 * BEAT
        parts.append((pad(c, 9.5 * BEAT, 900), at - BEAT, 0.55))
        root = c[0] - 12 if c[0] > -5 else c[0]
        for b, g in ((0, 1), (2.5, 0.6), (4, 0.9), (6.5, 0.55)):
            parts.append((drive(pluck(root, 0.7, 0.22, 1.5), 1.6), at + b * BEAT, 0.3 * g))
            parts.append((pluck(root + 12, 0.5, 0.12, 2.5), at + b * BEAT, 0.2 * g))
        for k in range(16):
            st = c[[0, 2, 1, 3, 2, 1, 3, 2][k % 8]] + 12
            parts.append((pluck(st + 12, 0.4, 0.09, 1.2), at + k * 0.5 * BEAT, 0.2 if k % 2 else 0.3))
    tune = [(1, 19, 1), (2.5, 17, 0.7), (3.5, 15, 0.8), (6, 14, 1), (9, 15, 1), (10.5, 19, 0.8), (12, 24, 1), (14.5, 22, 0.6),
            (17, 21, 1), (18.5, 19, 0.7), (19.5, 16, 0.8), (22, 19, 0.9), (25, 17, 1), (26.5, 14, 0.7), (28, 10, 0.9), (30, 12, 0.6), (31, 14, 0.7)]
    for b, st, g in tune:
        parts.append((pluck(st, 1.1, 0.34, 2.4), b * BEAT, 0.6 * g))
        parts.append((pluck(st, 0.8, 0.2, 1), (b + 0.75) * BEAT, 0.16 * g))
    for b in range(0, 32, 2):
        parts.append((knock(230, 0.14, tau=0.035), b * BEAT, 0.22))
        parts.append((drop(int(rng.choice([7, 12, 14, 19]))), (b + 1.5) * BEAT, 0.07))
    return cverb(lay(d, parts), 1.1, 0.35, 2600)


@loop(32 * BEAT, -28, "64k")
def music_match():
    """Sparse and tense: a muted pulse on the beat, a drone that leans a half step, far-off glass."""
    d = 32 * BEAT
    parts = []
    for i, c in enumerate([(-12, -5, 0), (-12, -5, 0), (-11, -4, 1), (-12, -6, 0)]):
        parts.append((pad(c, 9.5 * BEAT, 620), i * 8 * BEAT - BEAT, 0.3))
        parts.append((pad([c[0] + 24, c[2] + 24], 9.5 * BEAT, 1400), i * 8 * BEAT - BEAT, 0.16))
    for b in range(64):
        low = -11 if 32 <= b < 48 else -12
        st = low if b % 8 != 7 else low + 6
        g = 1 if b % 2 == 0 else 0.4
        parts.append((drive(pluck(st + 12, 0.3, 0.07, 3), 1.8), b * 0.5 * BEAT, 0.34 * g))
        parts.append((drive(pluck(st + 24, 0.3, 0.06, 3.5), 2), b * 0.5 * BEAT, 0.55 * g))
    for b, st in ((6, 24), (6.75, 25), (14, 19), (22, 25), (22.75, 24), (29, 18), (30, 13)):
        parts.append((verb(pluck(st, 1.4, 0.4, 1.2), 0.9, 0.5, 3000), b * BEAT, 0.4))
    for b in range(2, 32, 4):
        parts.append((grains(0.05, 5, 2200, 4200), b * BEAT, 1.0))
        parts.append((knock(520, 0.1, tau=0.025), (b + 1.5) * BEAT, 0.3))
    return cverb(lay(d, parts), 1.2, 0.35, 2200)


@loop(32 * BEAT, -23, "64k")
def music_last():
    """The last circle: the same pulse doubled and doubled again, low drums, a rising line."""
    d = 32 * BEAT
    parts = []
    for i, c in enumerate([(-12, -5, 0, 3), (-11, -4, 1, 4), (-9, -2, 3, 6), (-11, -4, 1, 7)]):
        at = i * 8 * BEAT
        parts.append((pad(c, 9 * BEAT, 1100), at - 0.5 * BEAT, 0.55))
        for k in range(32):
            st = c[0] + 12 + (12 if k % 8 == 6 else 6 if k % 16 == 11 else 0)
            g = 1 if k % 4 == 0 else 0.55 if k % 2 == 0 else 0.33
            parts.append((drive(pluck(st, 0.22, 0.055, 3.5), 2.2), at + k * 0.25 * BEAT, 0.2 * g))
            parts.append((drive(pluck(st + 12, 0.2, 0.045, 3.5), 2), at + k * 0.25 * BEAT, 0.3 * g))
        for b in (0, 0.75, 2, 2.75, 4, 4.75, 6, 6.5, 7, 7.5):
            parts.append((mix((drive(thump(0.3, 120, 46), 2.5), 0, 1), (knock(430, 0.14, tau=0.035), 0, 0.9), (bp(noise(0.03), 700, 2500) * env(0.03, 0.001, 0.008), 0, 0.7)), at + b * BEAT, 0.55 if b % 2 == 0 else 0.36))
        for b in (1, 3, 5, 7):
            parts.append((mix((squelch(0.14, 600, 2400, 4, 0.3), 0, 1), (grains(0.07, 8, 1800, 4500), 0, 2)), at + b * BEAT, 0.34))
        for k, step in enumerate((0, 1, 3, 6, 7, 6)):
            parts.append((verb(horn(hz(c[0] + 36 + step), 1.1 * BEAT, swell(1.1 * BEAT, 0.3, 1.2), 2600), 0.5, 0.4), at + (k + 1.5) * BEAT, 0.3))
    return cverb(lay(d, parts), 0.7, 0.25, 2600)


# ---------- Loudness, safety and files ----------


def k_weight(x):
    """The ear's weighting from ITU-R BS.1770, worked out for this sample rate."""
    k, q, vh = np.tan(np.pi * 1681.974450955533 / SR), 0.7071752369554196, 10 ** (3.999843853973347 / 20)
    vb = vh**0.4996667741545416
    a0 = 1 + k / q + k * k
    x = lfilter([(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0], [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0], x)
    k, q = np.tan(np.pi * 38.13547087602444 / SR), 0.5003270373238773
    a0 = 1 + k / q + k * k
    return lfilter([1, -2, 1], [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0], x)


def lufs(x, momentary):
    """Over the whole sound, or its loudest 200 ms for a one-shot."""
    p = k_weight(x) ** 2
    if momentary:
        w = int(0.2 * SR)
        c = np.concatenate([[0], np.cumsum(np.concatenate([p, np.zeros(max(0, w - len(p)))]))])
        mean = np.max(c[w:] - c[:-w]) / w
    else:
        mean = np.mean(p)
    return -0.691 + 10 * np.log10(mean + 1e-15)


def limit(x, knee=0.55):
    """Rounds off only what would go over the ceiling."""
    over = np.abs(x) > knee
    room_ = CEILING - knee
    x = x.copy()
    x[over] = np.sign(x[over]) * (knee + room_ * np.tanh((np.abs(x[over]) - knee) / room_))
    return x


def level_to(x, target, momentary):
    gain = 10 ** ((target - lufs(x, momentary)) / 20)
    for _ in range(3):
        y = limit(x * gain)
        gain *= 10 ** ((target - lufs(y, momentary)) / 20)
    return limit(x * gain)


def finish_one(x, level):
    x = hp(x, 30)
    x = x / (np.max(np.abs(x)) + 1e-12)
    heard = np.nonzero(np.abs(x) > 10 ** (-52 / 20))[0]
    x = x[: heard[-1] + int(0.01 * SR)]
    n, m = int(0.0015 * SR), min(int(0.02 * SR), len(x) // 4)
    x[:n] *= np.linspace(0, 1, n)
    x[-m:] *= np.linspace(1, 0, m) ** 2
    # An mp3 of only a few frames is not always recognised as one by a decoder, so none is shorter than this.
    x = np.pad(x, (0, max(0, int(SHORTEST * SR) - len(x))))
    return level_to(x, level, True)


def finish_loop(x, level):
    spec = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    spec *= (f / 35) ** 4 / (1 + (f / 35) ** 4)  # Takes out DC and rumble without breaking the loop.
    return level_to(np.fft.irfft(spec, len(x)), level, False)


PAD = int(0.25 * SR)


def write(name, x, rate):
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        wavfile.write(f.name, SR, x.astype(np.float32))
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", f.name, "-ac", "1", "-b:a", rate, "-map_metadata", "-1", os.path.join(OUT, f"{name}.mp3")], check=True)
    os.unlink(f.name)


def render(name):
    """One sound as samples. Seeded by name, so the result does not depend on order or worker."""
    global rng
    rng = np.random.default_rng(zlib.crc32(name.encode()))
    if name in SOUNDS:
        fn, level = SOUNDS[name]
        return finish_one(fn(), level)
    fn, _, level, _ = LOOPS[name]
    return finish_loop(fn(), level)


def make(name):
    x = render(name)
    if name in SOUNDS:
        write(name, x, "64k")
        return name, None
    # Wrapped on both sides, so any window one loop long is seamless whatever delay the decoder adds.
    write(name, np.concatenate([x[-PAD:], x, x[:PAD]]), LOOPS[name][3])
    return name, len(x) / SR


def client_names():
    """The names the client asks for, so a renamed sound fails here and not in a match."""
    with open(CLIENT) as f:
        src = f.read()
    found = {}
    for key in ("ONE_SHOTS", "LOOPS"):
        block = re.search(rf"const {key} = \[(.*?)\] as const", src, re.S)
        assert block, f"client/audio.ts has no {key} list"
        found[key] = set(re.findall(r'"(\w+)"', block.group(1)))
    return found


def check():
    want = client_names()
    assert want["ONE_SHOTS"] == set(SOUNDS), f"one-shots differ from client/audio.ts: {want['ONE_SHOTS'] ^ set(SOUNDS)}"
    assert want["LOOPS"] == set(LOOPS), f"loops differ from client/audio.ts: {want['LOOPS'] ^ set(LOOPS)}"
    # Every line of the opening film's cue sheet must still be known to the client.
    with open(CLIENT) as f:
        starts = re.findall(r'^  \["([^"]+)", (?:"\w+"|null)\],$', f.read(), re.M)
    with open(CUE_SHEET) as f:
        cues = re.findall(r'what: "([^"]+)"', f.read())
    lost = [c for c in cues if not c.startswith(tuple(starts))]
    assert starts and cues and not lost, f"opening cues with no sound in client/audio.ts: {lost or 'none found'}"


if __name__ == "__main__":
    check()
    os.makedirs(OUT, exist_ok=True)
    everything = [*LOOPS, *SOUNDS]
    names = sys.argv[1:] or everything
    with ProcessPoolExecutor(max_workers=4) as pool:
        made = dict(pool.map(make, names))
    index = os.path.join(OUT, "loops.json")
    lengths = json.load(open(index)) if sys.argv[1:] and os.path.exists(index) else {}
    lengths |= {n: d for n, d in made.items() if d}
    with open(index, "w") as f:
        json.dump({n: d for n, d in lengths.items() if n in LOOPS}, f, indent=1)
    for old in os.listdir(OUT):
        if old.endswith(".mp3") and old[:-4] not in everything:
            os.unlink(os.path.join(OUT, old))
    size = sum(os.path.getsize(os.path.join(OUT, f)) for f in os.listdir(OUT))
    print(f"{len(made)} made, public/audio is {size / 1e6:.2f} MB")
    assert size <= MAX_BYTES, "public/audio is over budget"
