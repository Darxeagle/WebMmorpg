"""
Scatter one or more character tokens (already processed by
add_sticker_outline.py) across the reference map, with a drop shadow, for
mockups and final map exports.

Usage:
    python composite_on_map.py <map.png> <out.png> --tokens tok1.png [tok2.png ...] \
        [--map-width 2048] [--token-height 72] [--positions "0.2,0.72 0.62,0.68 ..."]

Defaults: 5 scatter positions used throughout the art/ mockups, and the
approved Full-HD reference size (see project_map_token_size_spec memory /
notes/log.md): 72px token height at a 2048px-wide map.

Requires: Pillow (present in ComfyUI's venv:
C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe)
"""

import argparse
import os
from PIL import Image, ImageFilter

DEFAULT_POSITIONS = [
    (0.20, 0.72),
    (0.62, 0.68),
    (0.38, 0.42),
    (0.72, 0.30),
    (0.15, 0.28),
]


def add_drop_shadow(im, offset=(3, 5), blur=5, opacity=110):
    w, h = im.size
    pad = blur * 3
    canvas = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    shadow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    alpha = im.split()[3]
    shadow_shape = Image.new("RGBA", im.size, (0, 0, 0, opacity))
    shadow_shape.putalpha(alpha.point(lambda p: min(p, opacity)))
    shadow.paste(shadow_shape, (pad + offset[0], pad + offset[1]), shadow_shape)
    shadow = shadow.filter(ImageFilter.GaussianBlur(blur))
    canvas.alpha_composite(shadow)
    canvas.alpha_composite(im, (pad, pad))
    return canvas


def composite(map_path, out_path, token_paths, map_width=2048, token_height=72,
              positions=None):
    positions = positions or DEFAULT_POSITIONS
    if len(token_paths) == 1:
        token_paths = token_paths * len(positions)  # same token at every position
    assert len(token_paths) == len(positions), (
        f"{len(token_paths)} tokens but {len(positions)} positions - pass one token "
        f"(repeated everywhere) or exactly one per position"
    )

    map_im = Image.open(map_path).convert("RGBA")
    scale = map_width / map_im.width
    map_im = map_im.resize((map_width, int(map_im.height * scale)), Image.LANCZOS)
    mw, mh = map_im.size

    canvas = map_im.copy()
    for tok_path, (fx, fy) in zip(token_paths, positions):
        tok = Image.open(tok_path)
        new_w = int(tok.width * (token_height / tok.height))
        tok_r = tok.resize((new_w, token_height), Image.LANCZOS)
        tok_r = add_drop_shadow(tok_r)
        cx, cy = int(mw * fx), int(mh * fy)
        canvas.alpha_composite(tok_r, (cx - tok_r.width // 2, cy - tok_r.height // 2))

    canvas.convert("RGB").save(out_path, quality=95)
    return canvas.size


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("map_path")
    ap.add_argument("out_path")
    ap.add_argument("--tokens", nargs="+", required=True,
                     help="one token path (repeated at every position) or one per position")
    ap.add_argument("--map-width", type=int, default=2048)
    ap.add_argument("--token-height", type=int, default=72,
                     help="approved Full-HD reference size is 72px at map-width=2048")
    ap.add_argument("--positions", type=str, default=None,
                     help='e.g. "0.2,0.72 0.62,0.68" (fx,fy fractions of map size)')
    args = ap.parse_args()

    positions = DEFAULT_POSITIONS
    if args.positions:
        positions = [tuple(float(v) for v in pair.split(",")) for pair in args.positions.split()]

    size = composite(args.map_path, args.out_path, args.tokens,
                      map_width=args.map_width, token_height=args.token_height,
                      positions=positions)
    print(f"saved {args.out_path} {size}")
