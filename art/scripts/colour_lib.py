"""colour_lib.py - the sRGB <-> linear <-> CIE Lab colour maths the decor tools use (numpy only).

All colours are float arrays in [0,1], sRGB-encoded (the engine writes colours as authored, sRGB end to end). Moved here from the old
ground-texture helper library when the ground tile pipeline was removed (a ground zone is a polygon and a colour now).
"""
import numpy as np


def srgb_to_lin(x):
    x = np.asarray(x, dtype=np.float32)
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4).astype(np.float32)


_M = np.array([[0.4124564, 0.3575761, 0.1804375],
               [0.2126729, 0.7151522, 0.0721750],
               [0.0193339, 0.1191920, 0.9503041]], dtype=np.float32)
_WHITE = np.array([0.95047, 1.0, 1.08883], dtype=np.float32)


def rgb_to_lab(rgb):
    lin = srgb_to_lin(rgb)
    xyz = lin @ _M.T / _WHITE
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    L = 116 * f[..., 1] - 16
    a = 500 * (f[..., 0] - f[..., 1])
    b = 200 * (f[..., 1] - f[..., 2])
    return np.stack([L, a, b], -1).astype(np.float32)


def rgb_to_hex(rgb):
    return "#%02x%02x%02x" % tuple(int(round(float(x) * 255)) for x in np.clip(np.asarray(rgb, dtype=np.float32).reshape(3), 0, 1))


def delta_e(rgb1, rgb2):
    """CIE76 between two sRGB colours (or mean colours)."""
    l1 = rgb_to_lab(np.asarray(rgb1, dtype=np.float32).reshape(1, 3))[0]
    l2 = rgb_to_lab(np.asarray(rgb2, dtype=np.float32).reshape(1, 3))[0]
    return float(np.linalg.norm(l1 - l2))
