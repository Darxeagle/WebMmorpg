"""One labelled contact sheet from many pictures, so a batch is looked at in ONE image read instead of N.

    python -B contact_sheet.py OUT.png IMG [IMG ...] [--cols 4] [--cell 360] [--bg 7a7a7a]

Each picture is scaled to fit a square cell (aspect kept, never enlarged past 2x), put on a flat background (transparent
sprites show on it) and labelled with its file name. The sheet is cols * cell wide: keep it under ~1600 px for a cheap look
(for example 4 columns of 360). Use it for gallery shots, candidate sprites and ground-tile sheets alike.
"""
import argparse
import sys
from pathlib import Path

from PIL import Image, ImageDraw


def build(paths, cols, cell, bg):
    label_h = 18
    rows = (len(paths) + cols - 1) // cols
    sheet = Image.new('RGB', (cols * cell, rows * (cell + label_h)), bg)
    draw = ImageDraw.Draw(sheet)
    for i, p in enumerate(paths):
        im = Image.open(p).convert('RGBA')
        scale = min(cell / im.width, cell / im.height, 2.0)
        im = im.resize((max(1, round(im.width * scale)), max(1, round(im.height * scale))), Image.LANCZOS)
        x0, y0 = (i % cols) * cell, (i // cols) * (cell + label_h)
        sheet.paste(im, (x0 + (cell - im.width) // 2, y0 + label_h + (cell - im.height) // 2), im)
        draw.text((x0 + 3, y0 + 3), Path(p).stem[:cell // 6], fill=(255, 255, 255))
    return sheet


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('out')
    ap.add_argument('images', nargs='+')
    ap.add_argument('--cols', type=int, default=4)
    ap.add_argument('--cell', type=int, default=360, help='cell size in px (square)')
    ap.add_argument('--bg', default='7a7a7a', help='hex background colour')
    a = ap.parse_args(argv)
    bg = tuple(int(a.bg[i:i + 2], 16) for i in (0, 2, 4))
    sheet = build(a.images, max(1, a.cols), a.cell, bg)
    sheet.save(a.out)
    print('%s: %d pictures, %dx%d' % (a.out, len(a.images), sheet.width, sheet.height))
    return 0


if __name__ == '__main__':
    sys.exit(main())
