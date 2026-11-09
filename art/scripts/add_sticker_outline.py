"""
Turn a character generated on a solid chroma-key background into a clean
RGBA cutout with an algorithmic "cardboard cutout sticker" outline.

Why: generating the outline directly in the diffusion prompt made it part of
the pixels (often near-white), which then got eaten by naive background
chroma-keying. Instead we generate the character with NO outline on a solid
magenta backdrop, key that out cleanly, and add a controlled-thickness,
smooth-edged outline in code.

Usage:
    python add_sticker_outline.py <input.png> <output.png> [--outline-px 16] [--color 0,0,0]

Requires: Pillow, numpy (both present in ComfyUI's venv:
C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe)
"""

import argparse
import numpy as np
from PIL import Image, ImageEnhance, ImageFilter
from scipy import ndimage

KEY_COLOR = (255, 0, 255)  # nominal magenta chroma-key background requested in the prompt


def sample_bg_key(arr: np.ndarray, border=6) -> np.ndarray:
    """AI generations rarely land on a pure key color, so sample the actual
    background color from the image's own border pixels instead of assuming
    `KEY_COLOR` exactly."""
    h, w, _ = arr.shape
    strips = np.concatenate([
        arr[:border, :, :].reshape(-1, 3),
        arr[-border:, :, :].reshape(-1, 3),
        arr[:, :border, :].reshape(-1, 3),
        arr[:, -border:, :].reshape(-1, 3),
    ])
    return np.median(strips, axis=0)


def chroma_key_alpha(im: Image.Image, low=35, high=85) -> Image.Image:
    """Distance-from-sampled-background-color alpha matte. `low`/`high` are
    RGB distance thresholds: below `low` = background (alpha 0), above
    `high` = foreground (alpha 255), linear ramp between for a soft edge."""
    arr = np.array(im.convert("RGB")).astype(float)
    key_arr = sample_bg_key(arr)
    dist = np.sqrt(((arr - key_arr) ** 2).sum(axis=2))
    alpha = np.clip((dist - low) / (high - low) * 255, 0, 255).astype("uint8")
    rgba = np.dstack([np.array(im.convert("RGB")), alpha])
    return Image.fromarray(rgba, mode="RGBA")


def punch_interior_bg_holes(raw_rgb: Image.Image, cutout_rgba: Image.Image, low=35, high=85) -> Image.Image:
    """Fix background-removal models (BiRefNet included) not always cutting
    out ENCLOSED background-colored regions inside the silhouette - e.g. the
    negative space inside a bow-and-string loop, a hand-on-hip gap, or a
    ring handle. BiRefNet segments "the character blob" and often leaves
    these interior holes filled in solid.

    Works from the RAW pre-background-removal image (must be pixel-aligned
    with `cutout_rgba`, i.e. the direct model output before BiRefNet - same
    width/height): find all pixels matching the background color, connected-
    component label them, and treat any component that does NOT touch the
    image border as an interior hole - punch it to alpha=0. The true
    exterior background (whatever's left after BiRefNet) always touches the
    border, so it's never mistaken for a hole.
    """
    raw_arr = np.array(raw_rgb.convert("RGB")).astype(float)
    key = sample_bg_key(raw_arr)
    dist = np.sqrt(((raw_arr - key) ** 2).sum(axis=2))
    bg_mask = dist < ((low + high) / 2)

    labels, n = ndimage.label(bg_mask, structure=np.ones((3, 3)))
    if n == 0:
        return cutout_rgba

    border_labels = set(labels[0, :]) | set(labels[-1, :]) | set(labels[:, 0]) | set(labels[:, -1])
    border_labels.discard(0)

    hole_mask = np.zeros_like(bg_mask)
    for lbl in range(1, n + 1):
        if lbl not in border_labels:
            hole_mask |= (labels == lbl)

    if not hole_mask.any():
        return cutout_rgba

    out = cutout_rgba.convert("RGBA")
    arr = np.array(out)
    arr[hole_mask, 3] = 0
    return Image.fromarray(arr, mode="RGBA")


def alpha_bbox(im: Image.Image, min_alpha=25):
    """Like Image.getbbox(), but ignores near-zero alpha noise. A "flat"
    chroma-key background from a pencil/sketch-style generation isn't
    perfectly uniform (visible hatching texture bleeds into it), so a few
    stray pixels end up with alpha=1-10 instead of exactly 0. Plain
    getbbox() treats ANY nonzero alpha as content, so a single noisy pixel
    on any edge silently disables cropping on that whole side."""
    a = np.array(im.split()[3])
    mask = a > min_alpha
    if not mask.any():
        return None
    rows = np.where(mask.any(axis=1))[0]
    cols = np.where(mask.any(axis=0))[0]
    return (int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1)


def peel_background_layers(im: Image.Image, low=35, high=85, max_passes=3, min_shrink=0.05) -> Image.Image:
    """The model sometimes draws NESTED background layers instead of one
    flat chroma-key fill (e.g. a white canvas margin around a magenta
    'card'). A single border-color sample would only catch the outermost
    layer and leave the inner one opaque. This repeatedly samples the
    current border color, keys it out, and crops to the surviving bbox.

    Stopping condition is based on how much the bbox actually SHRINKS, not
    on kept-pixel fraction: once cropping barely changes the size (<
    `min_shrink`), we've reached the real character silhouette (its own
    bbox is basically stable) rather than a genuine uniform background
    layer, so that pass is discarded (not applied) to avoid eating into
    the character's own edge-colored pixels."""
    current = im.convert("RGB")
    for _ in range(max_passes):
        keyed = chroma_key_alpha(current, low=low, high=high)
        bbox = keyed.getbbox()
        if not bbox:
            break
        bw, bh = bbox[2] - bbox[0], bbox[3] - bbox[1]
        cw, ch = current.size
        shrink_frac = 1 - (bw * bh) / (cw * ch)
        if shrink_frac < min_shrink:
            break  # negligible shrink -> this is the character, not another bg layer
        current = keyed.crop(bbox).convert("RGB")
    return chroma_key_alpha(current, low=low, high=high)


def trim_transparent(im: Image.Image, pad=12) -> Image.Image:
    bbox = im.getbbox()
    if not bbox:
        return im
    l, t, r, b = bbox
    l = max(0, l - pad)
    t = max(0, t - pad)
    r = min(im.width, r + pad)
    b = min(im.height, b + pad)
    return im.crop((l, t, r, b))


def add_outline(im: Image.Image, outline_px=16, color=(0, 0, 0), edge_band=18) -> Image.Image:
    """Dilate the alpha channel via Gaussian blur + threshold-ramp to get a
    rounded outline of ~outline_px thickness, then composite the original
    artwork back on top so the interior is untouched.

    `edge_band` is a small FIXED alpha-value width (not scaled by
    outline_px) for the solid->transparent transition. Keeping it small and
    constant is what makes the outline read as solid fill with only a
    hairline anti-aliased edge, rather than a visible gradient ring -
    scaling the band with outline_px (the old behavior) made the whole
    ring gradient the bigger the outline got."""
    alpha = np.array(im.split()[3]).astype(float)
    blurred = Image.fromarray(alpha.astype("uint8")).filter(
        ImageFilter.GaussianBlur(outline_px)
    )
    blurred_arr = np.array(blurred).astype(float)

    band_lo, band_hi = 10.0, 10.0 + edge_band
    outline_alpha = np.clip((blurred_arr - band_lo) / (band_hi - band_lo) * 255, 0, 255)

    outline_layer = Image.new("RGBA", im.size, color + (0,))
    outline_layer.putalpha(Image.fromarray(outline_alpha.astype("uint8")))

    result = outline_layer.copy()
    result.alpha_composite(im)
    return result


def shift_hue(im_rgb: Image.Image, degrees: float) -> Image.Image:
    """Rotate hue in HSV space by `degrees` (negative = toward red/orange,
    i.e. warmer) while leaving saturation/value alone - unlike blending
    toward a flat tint color, this doesn't wash out or desaturate anything,
    it just re-colors the existing hues warmer."""
    h, s, v = im_rgb.convert("HSV").split()
    shift = int(round(degrees / 360.0 * 255))
    h = h.point(lambda x, shift=shift: (x + shift) % 256)
    return Image.merge("HSV", (h, s, v)).convert("RGB")


def harmonize_to_parchment(im: Image.Image, sat_scale=0.95, warm_tint=(196, 158, 104),
                           tint_opacity=0.0, contrast_scale=1.08, hue_shift_deg=-4) -> Image.Image:
    """Grade the character's colors toward the map's warm parchment feel
    while staying punchy/contrasty (not washed out), so it reads as part of
    the same illustration instead of a flat bright modern sticker.

    Why algorithmic, not prompted: repeatedly asking the diffusion model
    for a specific palette/background failed (see the outline saga above);
    color grading in code is deterministic and doesn't fight the model.
    Only RGB is touched - alpha (the silhouette from BiRefNet/chroma-key)
    passes through untouched, and this runs BEFORE add_outline so the
    outline itself stays pure black/ink, matching the map's line art.

    - `hue_shift_deg`: rotates existing hues slightly warm (negative = toward
      red/orange). This is now the primary "make it match the parchment"
      lever - a hue rotation keeps contrast/saturation intact, unlike
      blending toward a flat tint color (the old default), which is why
      `tint_opacity` now defaults to 0 (kept as a knob, not removed).
    - `sat_scale`: saturation multiplier (near 1 = keep punchy/contrasty).
    - `contrast_scale`: >1 punches up contrast (was <1/flattening before -
      user asked for MORE contrast, not less).
    """
    rgb = im.convert("RGB")
    alpha = im.split()[3] if im.mode == "RGBA" else Image.new("L", im.size, 255)

    if hue_shift_deg:
        rgb = shift_hue(rgb, hue_shift_deg)
    rgb = ImageEnhance.Color(rgb).enhance(sat_scale)
    rgb = ImageEnhance.Contrast(rgb).enhance(contrast_scale)

    if tint_opacity > 0:
        tint_layer = Image.new("RGB", im.size, warm_tint)
        rgb = Image.blend(rgb, tint_layer, tint_opacity)

    out = rgb.convert("RGBA")
    out.putalpha(alpha)
    return out


def has_real_alpha(im: Image.Image) -> bool:
    """True if the image already carries a meaningful (non-fully-opaque)
    alpha channel, e.g. from a proper background-removal model (BiRefNet)
    rather than a flat chroma-key backdrop still needing to be keyed out."""
    if im.mode != "RGBA":
        return False
    alpha = np.array(im.split()[3])
    return (alpha < 250).mean() > 0.01


def process(src_path, dst_path, outline_px=26, color=(0, 0, 0), harmonize=True,
            sat_scale=0.95, tint=(196, 158, 104), tint_opacity=0.0, contrast_scale=1.08,
            hue_shift_deg=-4, soft_blur=0.0, raw_source=None, edge_band=18):
    im = Image.open(src_path)
    if has_real_alpha(im):
        keyed = im.convert("RGBA")  # already a clean cutout (e.g. BiRefNet) - skip chroma-key entirely
    else:
        keyed = peel_background_layers(im)
    if raw_source:
        # BiRefNet only cuts the OUTER silhouette - enclosed background-colored
        # gaps (bow loops, arm-akimbo triangles, etc.) need the pre-cutout
        # image to detect, since the cutout itself no longer has that color
        # info once the surrounding area is already transparent/cropped.
        raw_im = Image.open(raw_source)
        keyed = punch_interior_bg_holes(raw_im, keyed)
    keyed = trim_transparent(keyed, pad=outline_px + 6)
    if harmonize:
        keyed = harmonize_to_parchment(keyed, sat_scale=sat_scale, warm_tint=tint,
                                        tint_opacity=tint_opacity, contrast_scale=contrast_scale,
                                        hue_shift_deg=hue_shift_deg)
    outlined = add_outline(keyed, outline_px=outline_px, color=color, edge_band=edge_band)
    if soft_blur > 0:
        # softens the crisp outline edge slightly so it reads as painted/inked
        # onto the paper rather than a die-cut vector sticker - alpha only,
        # RGB stays sharp so the artwork itself doesn't go blurry.
        alpha = outlined.split()[3].filter(ImageFilter.GaussianBlur(soft_blur))
        outlined.putalpha(alpha)
    outlined.save(dst_path)
    return outlined.size


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--outline-px", type=int, default=26)
    ap.add_argument("--color", type=str, default="0,0,0")
    ap.add_argument("--no-harmonize", dest="harmonize", action="store_false",
                     help="skip color grading toward the parchment map palette (on by default)")
    ap.set_defaults(harmonize=True)
    ap.add_argument("--sat", type=float, default=0.95, help="saturation scale (harmonize)")
    ap.add_argument("--tint", type=str, default="196,158,104", help="warm tint RGB (harmonize, off by default)")
    ap.add_argument("--tint-opacity", type=float, default=0.0)
    ap.add_argument("--contrast", type=float, default=1.08)
    ap.add_argument("--hue-shift", type=float, default=-4, help="degrees to rotate hue warm (negative=warmer)")
    ap.add_argument("--soft-blur", type=float, default=0.0, help="extra alpha-edge blur, softens the outline")
    ap.add_argument("--edge-band", type=float, default=18, help="width of the solid->transparent transition at the outline's own edge; lower = crisper/harder edge")
    ap.add_argument("--raw-source", type=str, default=None,
                     help="path to the pre-BiRefNet raw generation (same pixel dimensions as `input`), "
                          "used to punch out enclosed background-colored holes BiRefNet left filled in "
                          "(e.g. a bow's string loop)")
    args = ap.parse_args()
    color = tuple(int(c) for c in args.color.split(","))
    tint = tuple(int(c) for c in args.tint.split(","))
    size = process(args.input, args.output, outline_px=args.outline_px, color=color, harmonize=args.harmonize,
                    sat_scale=args.sat, tint=tint, tint_opacity=args.tint_opacity, hue_shift_deg=args.hue_shift,
                    contrast_scale=args.contrast, soft_blur=args.soft_blur, raw_source=args.raw_source,
                    edge_band=args.edge_band)
    print(f"saved {args.output} {size}")
