"""Key-colour cut-out: a figure on a flat key colour -> straight-alpha RGBA with a clean edge.

`cut_key`, `key_channels` come from RpgGodot tools/sheet_gen/process_sheet.py (copied, read-only source; algorithm unchanged), `pick_key` from
RpgGodot backend/hero_forge/visuals.py. Changes: the key colour may be passed in, constants are module level, and the despill-everywhere switch
stays opt-in (it eats legitimately pink / purple pixels: callers must warn when they use it).

Conventions: RGB uint8 array in; float32 RGBA out with colour 0..255 and ALPHA 0..255 (so `rgba[..., 3] / 255` is the 0..1 alpha used everywhere else).
"""
import colorsys

import numpy as np
from PIL import Image
from scipy import ndimage

KEYS = {'magenta': (255, 0, 255), 'green': (0, 255, 0), 'cyan': (0, 255, 255)}      # the flat background colours a generation may be asked for
KEY_HUES = {'magenta': 300.0, 'green': 120.0, 'cyan': 180.0}
T_LO, T_HI = 40.0, 150.0            # colour distance to the key: fully transparent below T_LO, fully opaque above T_HI
MIN_SPECK = 40                      # solid islands smaller than this (px, at ~1400 px sheet size) are specks
SPILL_BAND = 4                      # px from the figure's edge where key-colour spill is removed
BORDER = 8                          # px of the image border that defines the key colour


def key_hex(name_or_rgb):
    rgb = KEYS[name_or_rgb] if isinstance(name_or_rgb, str) else tuple(int(v) for v in name_or_rgb)
    return '#%02X%02X%02X' % rgb


def key_channels(bg):
    """The channels in which the key colour is strong: magenta -> (0, 2), green -> (1,), cyan -> (1, 2) ..."""
    high = [c for c in range(3) if bg[c] >= 150]
    return high or [int(np.argmax(bg))]


# border_key / has_real_alpha partly re-do sample_bg_key / has_real_alpha of the flat art/scripts/add_sticker_outline.py: tolerated (the flat scripts are not to be touched or imported from here).
def border_key(rgb, band=BORDER):
    """(key colour = per-channel median of the image border, spread = max per-channel std of the border)."""
    a = rgb.astype(np.float32)
    border = np.concatenate([a[:band].reshape(-1, 3), a[-band:].reshape(-1, 3), a[:, :band].reshape(-1, 3), a[:, -band:].reshape(-1, 3)])
    return np.median(border, axis=0), float(border.std(axis=0).max())


def cut_key(rgb, despill_all=False, key=None):
    """RGB uint8 (h, w, 3) on a flat key colour -> (float RGBA with decontaminated colours, key colour, spread of the border).
    [param key] forces the key colour (default: the border median)."""
    a = rgb.astype(np.float32)
    bg, spread = border_key(rgb)
    if key is not None:
        bg = np.asarray(key, dtype=np.float32)
    d = np.linalg.norm(a - bg, axis=2)
    alpha = np.clip((d - T_LO) / (T_HI - T_LO), 0.0, 1.0)
    # specks: tiny solid islands
    solid = alpha > 0.5
    lab, n = ndimage.label(solid)
    if n:
        sizes = ndimage.sum(solid, lab, range(1, n + 1))
        small = np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s < MIN_SPECK])
        alpha[small] = 0.0
    # colours of the soft edge: the nearest solid pixel's
    inside = alpha >= 0.98
    if not inside.any():
        return np.dstack([a, alpha * 255.0]), bg, spread
    idx = ndimage.distance_transform_edt(~inside, return_distances=False, return_indices=True)
    col = a[idx[0], idx[1]]
    # key-colour spill: within a few px of the edge the key's channels may not exceed the others by more than the figure's own colours allow
    near = ndimage.distance_transform_edt(alpha >= 0.3) <= SPILL_BAND
    col = np.where(inside[..., None], a, col)
    high = key_channels(bg)
    low = [c for c in range(3) if c not in high]
    spill = np.maximum(0.0, np.min(col[..., high], axis=2) - (np.max(col[..., low], axis=2) if low else 0.0))
    spill = np.where(near | despill_all, spill, 0.0)        # despill_all: the figure has none of the key colour anywhere
    for c in high:
        col[..., c] -= spill
    return np.dstack([col, alpha * 255.0]).astype(np.float32), bg, spread


def has_real_alpha(img):
    """True for an RGBA picture whose border is transparent (an already cut-out sheet such as the RpgGodot heroes): no keying needed."""
    if img.mode != 'RGBA':
        return False
    al = np.asarray(img)[..., 3]
    b = BORDER
    edge = np.concatenate([al[:b].ravel(), al[-b:].ravel(), al[:, :b].ravel(), al[:, -b:].ravel()])
    return bool((edge == 0).mean() > 0.95)


def key_or_alpha(img, despill_all=False, key=None):
    """PIL image -> (float RGBA, key colour or None, spread, 'key' | 'alpha'): own alpha when the picture is a cut-out, else the key cut."""
    if has_real_alpha(img):
        arr = np.asarray(img).astype(np.float32)
        return arr, None, 0.0, 'alpha'
    rgba, bg, spread = cut_key(np.asarray(img.convert('RGB')), despill_all, key)
    return rgba, bg, spread, 'key'


def residual_key_px(rgba, bg, min_alpha=40):
    """Pixels left in the figures that still look like the key colour (alpha > min_alpha and the key's strong channels exceed the others by > 40)."""
    if bg is None:
        return 0
    high = key_channels(bg)
    low = [c for c in range(3) if c not in high]
    r = np.asarray(rgba).astype(int)
    key_like = (r[..., 3] > min_alpha) & (np.min(r[..., high], axis=2) - (np.max(r[..., low], axis=2) if low else 0) > 40)
    return int(key_like.sum())


def _hue(hexcol):
    r, g, b = (int(hexcol[i:i + 2], 16) / 255.0 for i in (1, 3, 5))
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    return h * 360.0, s, v


def pick_key(colours):
    """The flat background colour (a name of KEYS) furthest in hue from everything the character wears or glows with.
    [param colours] '#rrggbb' strings (costume palette, glow colours). Only saturated, not-too-dark colours count."""
    hues = [h for h, s, v in map(_hue, colours) if s > 0.22 and v > 0.18]
    best, best_d = 'magenta', -1.0
    for key, kh in KEY_HUES.items():
        d = min((min(abs(kh - h), 360 - abs(kh - h)) for h in hues), default=180.0)
        if d > best_d + 1e-9:
            best, best_d = key, d
    return best


def flatten_on_key(img, key='magenta'):
    """An RGBA (or RGB) PIL image composited onto the flat key colour -> RGB image (reference pictures for the generator)."""
    rgb = KEYS[key] if isinstance(key, str) else tuple(key)
    src = img.convert('RGBA')
    flat = Image.new('RGBA', src.size, tuple(rgb) + (255,))
    flat.alpha_composite(src)
    return flat.convert('RGB')
