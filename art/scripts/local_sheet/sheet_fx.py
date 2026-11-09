"""The code-made look of a character sheet (owner's choice 2026-10-25, accepted on the local Qwen sheets 2026-11-03): nothing here is generated.

Works on an `ingest` master sheet (4 cells in a row, RGBA, k = 6 master px per game px) and bakes TWO layers:
  body   black glow + outline + sprite, one RGBA sheet
           outline       1 game px outside the body, ONE colour for every character (OUTLINE, black; owner's decision 2026-11-03: not the sprite's own edge colour)
           black glow    gaussian sigma 1.6 game px, gain 4.0 (a strong tight halo)
  glow   the soft wide glow as a separate mask (gaussian sigma 5 game px, gain 2.6): white RGBA, only the alpha carries it,
         so its colour is applied by code afterwards (`tint`) and can change at any time
Layer order, bottom to top: tinted glow, body.
Owner's decision 2026-11-03: outline and glows are made AFTER the scale (the monster's draw scale), per size, so their width in game px does not change with the size of the monster
(`fx_sheet(sheet, scale=...)`); the colours (brightness / contrast / hue, see sprite_look.py) are graded BEFORE, and the outline is not graded at all.
Outline and glows are built from the BODY only (thin parts such as whiskers and hair strands are dropped by an opening first): the dilation would merge them into a black wedge.
Every cell grows by PAD master px on each side so the wide glow is not cut.

  python -B local_sheet/sheet_fx.py E.png out_prefix      writes <prefix>_body.png and <prefix>_glow.png (both RGBA sheets of the padded cells)
"""
import argparse
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

K = 6                    # master px per game px
PAD = 120                # room for the wide glow around a cell
BLACK = (1.6, 4.0)       # sigma in game px, gain
WIDE = (5.0, 2.6)
BODY_OPEN = 4            # opening iterations: drops anything thinner than about 8 master px
OUTLINE = (0, 0, 0)       # the outline colour, the same for every character
GROUND = (118, 128, 72, 255)     # the olive Hearthfield ground, for previews


def _over(dst, rgb_src, a_src):
    da, sa = dst[..., 3:4], a_src[..., None]
    oa = sa + da * (1 - sa)
    return np.concatenate([(rgb_src * sa + dst[..., :3] * da * (1 - sa)) / np.maximum(oa, 1e-6), oa], axis=-1)


def _padded(cell, scale):
    if abs(scale - 1.0) > 1e-9:
        cell = cell.convert('RGBA').resize((max(1, round(cell.width * scale)), max(1, round(cell.height * scale))), Image.LANCZOS)
    return np.pad(np.asarray(cell.convert('RGBA')).astype(float), ((PAD, PAD), (PAD, PAD), (0, 0)))


def fx_cell(cell, black=BLACK, wide=WIDE, scale=1.0, outline=OUTLINE):
    """One RGBA cell -> (body, glow): two RGBA images PAD px larger on every side; glow is white with the glow as alpha.
    [param scale] is the monster's draw scale: the figure is scaled FIRST and the outline and glows are made at that size, so they keep the same width in game px at every size."""
    arr = _padded(cell, scale)
    rgb, a = arr[..., :3], arr[..., 3] / 255.0
    oc = np.array(outline, float)
    body = ndimage.binary_opening(a > 0.5, structure=np.ones((3, 3)), iterations=BODY_OPEN).astype(float)
    ring = ndimage.binary_dilation(body > 0, iterations=K)
    outline_a = np.clip(ndimage.gaussian_filter(np.where(ring, 1.0, 0.0) * (1 - a), 0.8), 0, 1)
    base = np.clip(body + outline_a, 0, 1)
    g_black = np.clip(ndimage.gaussian_filter(base, black[0] * K) * black[1], 0, 1)
    g_wide = np.clip(ndimage.gaussian_filter(base, wide[0] * K) * wide[1], 0, 1)
    out = np.zeros((arr.shape[0], arr.shape[1], 4))
    out = _over(out, np.zeros_like(rgb), g_black)
    out = _over(out, np.broadcast_to(oc, rgb.shape), outline_a)
    out = _over(out, rgb, a)
    out[..., 3] *= 255.0
    glow = np.zeros_like(out)
    glow[..., :3] = 255.0
    glow[..., 3] = g_wide * 255.0
    to_img = lambda x: Image.fromarray(np.clip(x, 0, 255).astype(np.uint8), 'RGBA')
    return to_img(out), to_img(glow)


def fx_sheet(sheet, cells=4, scale=1.0, outline=OUTLINE):
    """A whole master sheet (cells in a row) -> (body sheet, glow sheet); both hold the padded cells in a row. With [param scale] != 1 the cells come out scaled (see fx_cell)."""
    cw = sheet.width // cells
    done = [fx_cell(sheet.crop((i * cw, 0, (i + 1) * cw, sheet.height)), scale=scale, outline=outline) for i in range(cells)]
    w, h = done[0][0].size
    body = Image.new('RGBA', (w * cells, h), (0, 0, 0, 0))
    glow = Image.new('RGBA', (w * cells, h), (0, 0, 0, 0))
    for i, d in enumerate(done):
        body.paste(d[0], (i * w, 0))
        glow.paste(d[1], (i * w, 0))
    return body, glow


def tint(glow, colour):
    """The glow mask in a colour (R, G, B 0..255): the same alpha, every pixel the colour. Runs at any time, nothing is regenerated."""
    out = Image.new('RGBA', glow.size, tuple(int(round(c)) for c in colour) + (0,))
    out.putalpha(glow.getchannel('A'))
    return out


def compose(body, glow, colour):
    """Tinted glow under the body: the finished sheet."""
    out = tint(glow, colour)
    out.alpha_composite(body)
    return out


def game_preview(sheet, magnify=3, ground=GROUND):
    """The sheet at game size (1/K) on the ground colour, magnified with nearest neighbour."""
    small = sheet.convert('RGBA').resize((max(1, sheet.width // K), max(1, sheet.height // K)), Image.LANCZOS)
    bg = Image.new('RGBA', small.size, ground)
    bg.alpha_composite(small)
    return bg.convert('RGB').resize((small.width * magnify, small.height * magnify), Image.NEAREST)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('sheet')
    ap.add_argument('prefix')
    a = ap.parse_args(argv)
    body, glow = fx_sheet(Image.open(a.sheet).convert('RGBA'))
    body.save(a.prefix + '_body.png')
    glow.save(a.prefix + '_glow.png')
    return 0


if __name__ == '__main__':
    sys.exit(main())
