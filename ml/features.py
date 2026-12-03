"""Colour features from a segmented conjunctiva image (RGBA, alpha = mask).

Mirrors the app's colour science (sRGB -> CIE L*a*b* D65, Pallor Index = 0.6*L - 1.1*a)
and adds robust statistics. No size/shape features, so image dimensions cannot leak labels.
"""
import numpy as np
from PIL import Image

FEATURE_NAMES = []


def srgb_to_lab(rgb):
    c = rgb / 255.0
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    m = np.array([[0.4124564, 0.3575761, 0.1804375],
                  [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]])
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], axis=1)


def _trim(x, lo=0.1, hi=0.9):
    a, b = np.quantile(x, [lo, hi])
    s = x[(x >= a) & (x <= b)]
    return s if s.size else x


def masked_pixels(path, min_pixels=30):
    im = np.array(Image.open(path).convert("RGBA"))
    keep = im[..., 3] > 127
    px = im[..., :3][keep].astype(float)
    return px if len(px) >= min_pixels else None


def extract(px):
    """px: (n,3) RGB pixels inside the mask. Returns dict of named features."""
    lab = srgb_to_lab(px)
    L, a, b = lab[:, 0], lab[:, 1], lab[:, 2]
    pi = 0.6 * L - 1.1 * a
    r, g, bl = px[:, 0], px[:, 1], px[:, 2]
    s = px.sum(axis=1) + 1e-6
    mx, mn = px.max(axis=1), px.min(axis=1)
    sat = (mx - mn) / (mx + 1e-6)
    f = {}
    for name, v in [("L", L), ("a", a), ("b", b), ("PI", pi), ("sat", sat),
                    ("rg", r / (g + 1)), ("rb", r / (bl + 1)), ("gb", g / (bl + 1)),
                    ("rn", r / s), ("gn", g / s)]:
        t = _trim(v)
        f[name + "_mean"] = t.mean()
        f[name + "_std"] = t.std()
    f["a_p25"], f["a_p75"] = np.quantile(a, [0.25, 0.75])
    f["L_p25"], f["L_p75"] = np.quantile(L, [0.25, 0.75])
    f["PI_median"] = np.median(pi)
    f["chroma_mean"] = _trim(np.hypot(a, b)).mean()
    f["hue_mean"] = _trim(np.degrees(np.arctan2(b, a))).mean()
    return f
