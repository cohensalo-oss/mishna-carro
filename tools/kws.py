"""Finds where the rabbi says the word "משנה" in a lesson, by sound (no transcription).

Templates (tools/mishna_word.npz) are MFCC+delta frames of the word "משנה" cut from lessons whose announcement
times are known. A lesson is scanned with each template (three speeds); the best-matching places are candidates,
which lesson_marks.py then checks with Whisper on a few seconds only.
"""
import os
import numpy as np

SR, HOP, WIN, NF = 16000, 160, 400, 512
HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATES = os.path.join(HERE, 'mishna_word.npz')

def _melbank(n=40, lo=100, hi=7000):
    m = lambda f: 2595 * np.log10(1 + f / 700)
    im = lambda x: 700 * (10 ** (x / 2595) - 1)
    bins = np.floor((NF + 1) * im(np.linspace(m(lo), m(hi), n + 2)) / SR).astype(int)
    fb = np.zeros((n, NF // 2 + 1))
    for i in range(n):
        a, b, c = bins[i], bins[i + 1], bins[i + 2]
        fb[i, a:b] = (np.arange(a, b) - a) / max(1, b - a)
        fb[i, b:c] = (c - np.arange(b, c)) / max(1, c - b)
    return fb

_FB = _melbank()
_DCT = np.cos(np.pi / 40 * (np.arange(40)[None, :] + 0.5) * np.arange(1, 14)[:, None])

def features(x):
    """100 frames/s, 26 dims (13 MFCC + deltas), normalized over 6 s around each frame, unit length."""
    x = np.append(x[0], x[1:] - 0.97 * x[:-1]).astype(np.float32)
    n = 1 + (len(x) - WIN) // HOP
    w = np.hamming(WIN).astype(np.float32)
    out = []
    for s in range(0, n, 20000):
        idx = np.arange(WIN)[None, :] + HOP * np.arange(s, min(n, s + 20000))[:, None]
        p = np.abs(np.fft.rfft(x[idx] * w, NF)) ** 2
        out.append(np.log(p @ _FB.T + 1e-8))
    c = np.concatenate(out) @ _DCT.T
    f = np.hstack([c, np.gradient(c, axis=0)])
    z = np.vstack([np.zeros((1, f.shape[1])), f])
    cs, cs2 = np.cumsum(z, 0), np.cumsum(z * z, 0)
    a = np.clip(np.arange(n) - 300, 0, n)
    b = np.clip(np.arange(n) + 300, 0, n)
    cnt = (b - a)[:, None]
    mu = (cs[b] - cs[a]) / cnt
    f = (f - mu) / np.sqrt((cs2[b] - cs2[a]) / cnt - mu * mu + 1e-6)
    return f / np.linalg.norm(f, axis=1, keepdims=True)

def save_templates(cuts, path=TEMPLATES):
    """cuts: list of 2-D feature arrays (one word each)."""
    np.savez_compressed(path, frames=np.concatenate(cuts).astype(np.float32), lens=np.array([len(c) for c in cuts]))

def load_templates(path=TEMPLATES):
    z = np.load(path)
    ends = np.cumsum(z['lens'])
    return [z['frames'][e - l:e] for e, l in zip(ends, z['lens'])]

def _resample(t, r):
    n = max(5, int(round(len(t) * r)))
    return t[np.round(np.linspace(0, len(t) - 1, n)).astype(int)]

def _scan(f, t):
    L = len(t)
    N = len(f) - L + 1
    if N <= 0:
        return np.full(len(f), -1.0)
    sim = f @ t.T
    s = np.zeros(N)
    for j in range(L):
        s += sim[j:j + N, j]
    return np.pad(s / L, (0, L - 1), constant_values=-1)

def candidates(audio, templates, k=24, best=5, skip=None):
    """Seconds where "משנה" probably starts, best first. skip(template index) -> True to leave a template out."""
    f = features(audio)
    rows = [np.max([_scan(f, _resample(t, r)) for r in (0.85, 1.0, 1.18)], 0)
            for i, t in enumerate(templates) if not (skip and skip(i))]
    score = np.sort(np.array(rows), 0)[-best:].mean(0)
    order, taken, got = np.argsort(-score), np.zeros(len(score), bool), []
    for i in order:
        if taken[i]:
            continue
        got.append(i / 100)
        taken[max(0, i - 150):i + 150] = True
        if len(got) >= k:
            break
    return got
