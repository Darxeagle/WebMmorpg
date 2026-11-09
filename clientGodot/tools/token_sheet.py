#!/usr/bin/env python
"""Labelled contact sheets of the gallery's token style shots (`gallery.tscn -- <dir> --only=tokens`, see tools/gallery.gd `_shots_tokens`).

  python clientGodot/tools/token_sheet.py <shots_dir> <out.png> [--styles=default,p1,p2,p3] [--spots=square,apron] [--kind=crop|full] [--scale=1.0]

Grid: one row per spot, one column per style, every cell the shot `tokens_<spot>_<style>_<kind>.png` under a caption. A missing shot leaves its
cell empty. Only Pillow is needed (the art tools' Python has it).
"""
import argparse
import os
import sys

from PIL import Image, ImageDraw, ImageFont

LABELS = {
    "default": "DEFAULT (today)",
    "tinted": "A  tinted",
    "cast": "C  cast shadow",
    "ink": "B  ink + A",
    "marker": "D  map token",
    "p1": "P1  A + C",
    "p2": "P2  A + B + C",
    "p3": "P3  D + ink",
}
SPOT_LABELS = {"square": "walled town square", "apron": "monastery gravel apron", "meadow": "monastery meadow"}
BACKGROUND = (30, 26, 20)
TEXT = (235, 224, 196)


def _font(size):
    for name in ("arial.ttf", "DejaVuSans.ttf", "segoeui.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("shots_dir")
    ap.add_argument("out")
    ap.add_argument("--styles", default="default,p1,p2,p3")
    ap.add_argument("--spots", default="square,apron")
    ap.add_argument("--kind", default="crop")
    ap.add_argument("--scale", type=float, default=1.0)
    ap.add_argument("--title", default="")
    args = ap.parse_args()
    styles = [s for s in args.styles.split(",") if s]
    spots = [s for s in args.spots.split(",") if s]
    cells = {}
    cell_w = cell_h = 0
    for spot in spots:
        for style in styles:
            path = os.path.join(args.shots_dir, "tokens_%s_%s_%s.png" % (spot, style, args.kind))
            if os.path.exists(path):
                img = Image.open(path).convert("RGB")
                if args.scale != 1.0:
                    img = img.resize((int(img.width * args.scale), int(img.height * args.scale)), Image.LANCZOS)
                cells[(spot, style)] = img
                cell_w, cell_h = max(cell_w, img.width), max(cell_h, img.height)
    if not cells:
        sys.exit("no shots found in %s" % args.shots_dir)
    pad, cap = 8, 30
    title_h = 36 if args.title else 0
    sheet = Image.new("RGB", (len(styles) * (cell_w + pad) + pad, title_h + len(spots) * (cell_h + cap + pad) + pad), BACKGROUND)
    draw = ImageDraw.Draw(sheet)
    font, small = _font(20), _font(14)
    if args.title:
        draw.text((pad, 6), args.title, fill=TEXT, font=font)
    for row, spot in enumerate(spots):
        for col, style in enumerate(styles):
            x = pad + col * (cell_w + pad)
            y = title_h + pad + row * (cell_h + cap + pad)
            label = LABELS.get(style, style) + ("   |   " + SPOT_LABELS.get(spot, spot) if col == 0 else "")
            draw.text((x, y + 4), label, fill=TEXT, font=font if col else small if False else font)
            img = cells.get((spot, style))
            if img is not None:
                sheet.paste(img, (x, y + cap))
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    sheet.save(args.out)
    print("wrote", args.out, sheet.size)


if __name__ == "__main__":
    main()
