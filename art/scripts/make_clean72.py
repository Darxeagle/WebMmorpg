"""Fit a raw BiRefNet cutout into the canonical 72px-max-dimension token size,
with no baked-in outline: crop to the alpha bbox first (plus a small pad),
then scale so max(width, height) == 72.

Usage: python make_clean72.py <cutout.png> <out_clean72.png> [--token-size 72] [--pad 2]
"""
import argparse
import numpy as np
from PIL import Image


def trim(im, pad=2, alpha_thresh=5):
    a = np.array(im.split()[3])
    mask = a > alpha_thresh
    if not mask.any():
        return im
    rows = np.where(mask.any(axis=1))[0]
    cols = np.where(mask.any(axis=0))[0]
    l, t, r, b = int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1
    l, t = max(0, l - pad), max(0, t - pad)
    r, b = min(im.width, r + pad), min(im.height, b + pad)
    return im.crop((l, t, r, b))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cutout")
    ap.add_argument("out")
    ap.add_argument("--token-size", type=int, default=72)
    ap.add_argument("--pad", type=int, default=2)
    args = ap.parse_args()

    im = Image.open(args.cutout).convert("RGBA")
    im = trim(im, pad=args.pad)
    scale = args.token_size / max(im.width, im.height)
    new_w, new_h = max(1, round(im.width * scale)), max(1, round(im.height * scale))
    im = im.resize((new_w, new_h), Image.LANCZOS)
    im.save(args.out)
    print(f"saved {args.out} {im.size}")


if __name__ == "__main__":
    main()
