"""Turn one item's raw generation (from gen_item_batch.py) into the three
files that actually ship with the game, mirroring the NPC pipeline
(make_clean72.py + make_outline_sprites.py) but for item icons:

    art/assets/items/<slug>.png          the raw painted generation (copy)
    art/assets/items/<slug>_cropped.png  background removed (BiRefNet) + trimmed
                                          to the alpha bbox + scaled to --icon-size
    art/assets/items/<slug>_outline.png  a dilated-silhouette outline band,
                                          derived from the cropped sprite's own
                                          alpha (for hover/rarity/selection glow)

art/assets/ is a SEPARATE folder from art/images/ -- only the final in-game
files live there. art/images/ keeps the working intermediates (the raw
generation and the BiRefNet cutout) side by side, same as the NPC pipeline,
for reference/debugging.

Requires a running ComfyUI (for the BiRefNet cutout step) at COMFY_URL.

Usage:
    python finalize_item_asset.py <slug> [--icon-size 64] [--outline-px 3]
    python finalize_item_asset.py --all [--icon-size 64] [--outline-px 3]
"""
import argparse
import os
import shutil
import subprocess
import sys

import numpy as np
import requests
from PIL import Image, ImageFilter
from scipy import ndimage

import gen_item_batch

COMFY_URL = "http://127.0.0.1:8000"
GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
CUTOUT_SCRIPT = os.path.join(os.path.dirname(__file__), "cutout_bg.py")

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
IMAGES_DIR = os.path.join(REPO_ROOT, "art", "images")
ASSETS_DIR = os.path.join(REPO_ROOT, "art", "assets", "items")


def has_real_alpha(path, min_transparent_frac=0.05):
    """True if the source already carries a meaningful transparent region (e.g.
    generated directly with background=transparent via the OpenAI API) -- in
    that case skip the ComfyUI/BiRefNet cutout step entirely."""
    im = Image.open(path)
    if im.mode != "RGBA":
        return False
    alpha = np.array(im.split()[3])
    return (alpha < 10).mean() > min_transparent_frac


def upload_to_comfy(path):
    with open(path, "rb") as f:
        resp = requests.post(f"{COMFY_URL}/upload/image",
                              files={"image": (os.path.basename(path), f, "image/png")},
                              data={"overwrite": "true"}, timeout=30)
    resp.raise_for_status()
    return resp.json()["name"]


def run_cutout(comfy_filename, out_path):
    result = subprocess.run(
        [GEN, CUTOUT_SCRIPT, comfy_filename, out_path],
        capture_output=True, text=True,
    )
    print(result.stdout)
    if result.returncode != 0:
        print(result.stderr, file=sys.stderr)
        sys.exit(1)


def alpha_bbox(im, alpha_thresh=5):
    a = np.array(im.split()[3])
    mask = a > alpha_thresh
    if not mask.any():
        return None
    rows = np.where(mask.any(axis=1))[0]
    cols = np.where(mask.any(axis=0))[0]
    return int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1


def trim(im, pad=2, alpha_thresh=5):
    bbox = alpha_bbox(im, alpha_thresh)
    if bbox is None:
        return im
    l, t, r, b = bbox
    l, t = max(0, l - pad), max(0, t - pad)
    r, b = min(im.width, r + pad), min(im.height, b + pad)
    return im.crop((l, t, r, b))


def trim_and_scale(cutout_path, icon_size, pad=2):
    im = Image.open(cutout_path).convert("RGBA")
    im = trim(im, pad=pad)
    scale = icon_size / max(im.width, im.height)
    new_w, new_h = max(1, round(im.width * scale)), max(1, round(im.height * scale))
    return im.resize((new_w, new_h), Image.LANCZOS)


def disk(radius):
    y, x = np.ogrid[-radius:radius + 1, -radius:radius + 1]
    return (x * x + y * y) <= radius * radius + 0.5


def make_outline(cropped_im, outline_px=3, soft_blur=0.5, color=(255, 255, 255)):
    pad = outline_px + int(np.ceil(soft_blur)) + 2
    padded = Image.new("RGBA", (cropped_im.width + pad * 2, cropped_im.height + pad * 2), (0, 0, 0, 0))
    padded.paste(cropped_im, (pad, pad), cropped_im)

    alpha = np.array(padded.split()[3])
    base_mask = alpha > 127
    band_mask = ndimage.binary_dilation(base_mask, structure=disk(outline_px)) & ~base_mask

    alpha_arr = band_mask.astype(np.uint8) * 255
    if soft_blur > 0:
        alpha_arr = np.array(Image.fromarray(alpha_arr).filter(ImageFilter.GaussianBlur(soft_blur)))

    out = np.zeros((*band_mask.shape, 4), dtype=np.uint8)
    out[..., 0], out[..., 1], out[..., 2] = color
    out[..., 3] = alpha_arr
    return trim(Image.fromarray(out, mode="RGBA"))


def finalize(slug, icon_size, outline_px):
    os.makedirs(ASSETS_DIR, exist_ok=True)
    raw_path = os.path.join(REPO_ROOT, fr"art\images\item_{slug}_v1.png")
    if not os.path.exists(raw_path):
        print(f"ERROR: no raw generation at {raw_path} -- run gen_item_batch.py first", file=sys.stderr)
        sys.exit(1)

    print(f"=== {slug} ===", flush=True)
    if has_real_alpha(raw_path):
        # already a clean cutout (e.g. gpt-image-1 generated with
        # background=transparent) -- skip ComfyUI/BiRefNet entirely
        cutout_path = os.path.join(IMAGES_DIR, f"cutout_item_{slug}.png")
        shutil.copy2(raw_path, cutout_path)
        print(f"  already transparent, skipping BiRefNet cutout")
    else:
        comfy_name = upload_to_comfy(raw_path)
        cutout_path = os.path.join(IMAGES_DIR, f"cutout_item_{slug}.png")
        run_cutout(comfy_name, cutout_path)

    cropped = trim_and_scale(cutout_path, icon_size)
    outline = make_outline(cropped, outline_px=outline_px)

    shutil.copy2(raw_path, os.path.join(ASSETS_DIR, f"{slug}.png"))
    cropped.save(os.path.join(ASSETS_DIR, f"{slug}_cropped.png"))
    outline.save(os.path.join(ASSETS_DIR, f"{slug}_outline.png"))
    print(f"  {slug}.png (raw), {slug}_cropped.png {cropped.size}, {slug}_outline.png {outline.size}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("slug", nargs="?")
    ap.add_argument("--all", action="store_true", help="process every item in gen_item_batch.BATCH")
    ap.add_argument("--icon-size", type=int, default=64, help="max dimension of the cropped icon, px")
    ap.add_argument("--outline-px", type=int, default=3, help="outline band thickness, px")
    args = ap.parse_args()

    if not args.all and not args.slug:
        ap.error("pass a slug or --all")

    slugs = [s for s, _tid, _subj in gen_item_batch.BATCH] if args.all else [args.slug]
    for slug in slugs:
        finalize(slug, args.icon_size, args.outline_px)


if __name__ == "__main__":
    main()
