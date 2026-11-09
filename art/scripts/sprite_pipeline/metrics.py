"""Figure measurements and colour statistics (PIL / numpy / scipy only).

`measure` is RpgGodot process_sheet.measure (HeroSpriteSet's rule: head top / feet = first / last row holding enough solid pixels, torso centre = mean x of
the solid pixels in the middle half of the figure), kept as `figure_metrics` with the thresholds as parameters. The colour code (Lab histogram, Hellinger
distance) is the Trial A version that reproduced report 02's calibration. All alphas here are 0..1 floats unless a name says otherwise.
"""
import numpy as np
from scipy import ndimage

HEAD_MIN, FEET_MIN = 14, 10         # solid px a row needs to count as head / feet, per 256 px of cell height (HeroSpriteSet's thresholds)
SOLID = 0.5                         # alpha above this is "solid"


def rule_k(cell_h):
    """The scale factor of HeroSpriteSet's thresholds for a cell of this height (they are given per 256 px)."""
    return cell_h / 256.0


def measure(alpha, k, head_min=HEAD_MIN, feet_min=FEET_MIN):
    """(head top row, feet row (one past the last row), torso centre x) of one figure; None when nothing counts as a figure. [param k] = rule_k(cell height)."""
    solid = alpha > SOLID
    rows = solid.sum(1)
    head = np.nonzero(rows >= head_min * k)[0]
    feet = np.nonzero(rows >= feet_min * k)[0]
    if len(head) == 0 or len(feet) == 0:
        return None
    top, bot = int(head[0]), int(feet[-1]) + 1
    y0, y1 = top + (bot - top) // 4, bot - (bot - top) // 4
    xs = np.nonzero(solid[y0:y1])[1]
    if len(xs) == 0:
        return None
    return top, bot, float(xs.mean())


def figure_metrics(alpha, k):
    """Everything the validator and the registration need about one figure (a dict), or None for an empty cell.
    top / bottom / torso_x by `measure`; bbox = [x0, y0, x1, y1] of the solid pixels (inclusive); area = solid pixel count."""
    m = measure(alpha, k)
    if m is None:
        return None
    top, bot, tcx = m
    ys, xs = np.nonzero(alpha > SOLID)
    return {'top': top, 'bottom': bot, 'height': bot - top, 'torso_x': round(tcx, 2), 'area': int(len(ys)),
            'bbox': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())], 'width': int(xs.max() - xs.min() + 1)}


def clearance(alpha_u8, thr=8):
    """Clear texels between the content (alpha > thr) and each cell edge: (left, top, right, bottom); None for an empty cell."""
    ys, xs = np.nonzero(alpha_u8 > thr)
    if len(ys) == 0:
        return None
    h, w = alpha_u8.shape
    return int(xs.min()), int(ys.min()), int(w - 1 - xs.max()), int(h - 1 - ys.max())


def iou(a, b):
    return float((a & b).sum() / max((a | b).sum(), 1))


# ----------------------------------------------------------------------------------------------------------------------------------- colour
def rgb_to_lab(rgb):
    """float RGB 0..1, shape (n, 3) -> CIE Lab (D65), shape (n, 3)."""
    c = np.where(rgb > 0.04045, ((rgb + 0.055) / 1.055) ** 2.4, rgb / 12.92)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], axis=1)


def lab_hist(rgba, bins=8, min_alpha=0.5, ab=64.0):
    """Normalised bins^3 CIE-Lab histogram (a, b clipped to +-ab, L 0..100) of the opaque pixels of an RGBA array (alpha 0..255).
    This definition reproduces report 02's calibration (same hero p95 ~ .31, different heroes mean ~ .6)."""
    a = np.asarray(rgba)[..., 3] / 255.0
    m = a >= min_alpha
    if not m.any():
        return np.zeros(bins ** 3)
    rgb = np.clip(np.asarray(rgba)[..., :3][m].astype(np.float32), 0, 255) / 255.0
    lab = rgb_to_lab(rgb)
    L = np.clip((lab[:, 0] / 100.0 * bins).astype(int), 0, bins - 1)
    A = np.clip(((lab[:, 1] + ab) / (2 * ab) * bins).astype(int), 0, bins - 1)
    B = np.clip(((lab[:, 2] + ab) / (2 * ab) * bins).astype(int), 0, bins - 1)
    h = np.bincount(L * bins * bins + A * bins + B, minlength=bins ** 3).astype(float)
    return h / max(h.sum(), 1.0)


def hellinger(p, q):
    return float(np.sqrt(0.5 * np.sum((np.sqrt(p) - np.sqrt(q)) ** 2)))


def median_hist(hists):
    """Element-wise median of normalised histograms, renormalised (the 'set median' palette)."""
    m = np.median(np.stack(hists), axis=0)
    return m / max(m.sum(), 1e-12)


# ----------------------------------------------------------------------------------------------------------------------------------- shape
def parts_and_holes(solid, res=1.0, gap_px=6, min_island=40, min_hole=30):
    """(parts, islands, holes) of a cell silhouette. parts = connected components after dilating by gap_px*res (floating props show up as extra
    parts); islands = components (before dilation) smaller than min_island*res^2 px; holes = enclosed transparent regions larger than min_hole*res^2 px."""
    it = max(1, round(gap_px * res))
    lab, n = ndimage.label(ndimage.binary_dilation(solid, iterations=it))
    parts = n
    lab0, n0 = ndimage.label(solid)
    sizes = ndimage.sum(solid, lab0, range(1, n0 + 1)) if n0 else []
    islands = int(sum(1 for s in sizes if s < min_island * res * res))
    filled = ndimage.binary_fill_holes(solid)
    hl, hn = ndimage.label(filled & ~solid)
    hsizes = ndimage.sum(filled & ~solid, hl, range(1, hn + 1)) if hn else []
    holes = int(sum(1 for s in hsizes if s > min_hole * res * res))
    return parts, islands, holes


def outline_fraction(rgba, res=1.0, band_px=3, dark_l=25.0):
    """Fraction of dark (L < dark_l) pixels in the band_px*res px just inside the silhouette edge (the outline weight); None for an empty cell."""
    arr = np.asarray(rgba)
    solid = arr[..., 3] > 127
    if not solid.any():
        return None
    dist = ndimage.distance_transform_edt(solid)
    band = solid & (dist <= max(1, round(band_px * res)))
    if not band.any():
        return None
    lab = rgb_to_lab(np.clip(arr[..., :3][band].astype(np.float32), 0, 255) / 255.0)
    return float((lab[:, 0] < dark_l).mean())


def soft_ratio(alpha_u8):
    """Soft-edge pixels (0 < alpha < 250) per solid pixel (alpha >= 250)."""
    soft = ((alpha_u8 > 0) & (alpha_u8 < 250)).sum()
    solid = (alpha_u8 >= 250).sum()
    return float(soft / max(solid, 1))
