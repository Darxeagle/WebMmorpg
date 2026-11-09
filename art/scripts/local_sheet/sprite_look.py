"""Variants of ONE sprite set, the way the data model makes them (owner's decision 2026-10-26): a monster's data holds the set plus Scale, Brightness, Contrast, Hue,
the picture is never redrawn. This is the Python PREVIEW of that: the real thing is clientJS `world/spriteLook.js` (the grading maths is the same: linear light, hue rotation
about the grey axis, then brightness, then contrast around 0.21) and the draw scale.

Order for a variant: grade the colours, scale the figure, THEN make outline and glows at that size (sheet_fx: owner's decision 2026-11-03), tint the glow.

  python -B local_sheet/sprite_look.py E.png E.json out.png --look "cub:0.6,1.15,0.9,0" --look "giant:1.7,0.7,1.4,0" [--glow-colour name=R,G,B ...] [--height-m 0.2]
  --look NAME:scale,brightness,contrast,hue      (neutral = 1,1,1,0)
  --height-m                                     the SOURCE set's speculative real-life height in metres; the label shows height * scale
`E.json` is the `ingest` record next to E.png (it holds the pivot).
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sheet_fx as fx  # noqa: E402

MID = 0.21               # mid grey of the contrast, in linear light


def to_linear(u8):
    c = u8 / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def to_srgb(lin):
    c = np.clip(lin, 0, 1)
    return np.round(255 * np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055))


DARK_FULL = 128.0        # a pixel whose mean colour is >= this takes brightness and contrast at 100 %


def grade(img, brightness=1.0, contrast=1.0, hue=0.0, protect_dark=True):
    """A graded copy of an RGBA picture (alpha untouched): hue about the grey axis, then brightness, then contrast around mid grey, in linear light (the maths of spriteLook.js
    gradePixels). With [param protect_dark] (owner's decision 2026-11-03; the clientJS port does not have it yet) the strength of brightness and contrast falls linearly from 100 % at a
    mean pixel colour of 128 (of 255) and above to 0 % at 0, so the black ink line stays black; the hue is not weakened."""
    a = np.asarray(img.convert('RGBA')).astype(float)
    if abs(brightness - 1) < 1e-9 and abs(contrast - 1) < 1e-9 and abs(hue) < 1e-9:
        return img.convert('RGBA')
    lin = to_linear(a[..., :3])
    ang = np.radians(hue)
    cos, sin = np.cos(ang), np.sin(ang)
    k = np.sqrt(1 / 3)
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
    dot = k * (r + g + b) * (1 - cos)
    rotated = np.stack([r * cos + k * (b - g) * sin + k * dot,
                        g * cos + k * (r - b) * sin + k * dot,
                        b * cos + k * (g - r) * sin + k * dot], axis=-1)
    full = (rotated * brightness - MID) * contrast + MID
    if protect_dark:
        w = np.clip(a[..., :3].mean(axis=-1) / DARK_FULL, 0.0, 1.0)[..., None]
        full = rotated + w * (full - rotated)
    return Image.fromarray(np.concatenate([to_srgb(full), a[..., 3:4]], axis=-1).astype(np.uint8), 'RGBA')


def parse_look(text):
    """'name:scale,brightness,contrast,hue' -> (name, scale, brightness, contrast, hue)."""
    name, nums = text.split(':', 1)
    vals = [float(v) for v in nums.split(',')]
    if len(vals) != 4:
        raise SystemExit('--look expects name:scale,brightness,contrast,hue, got %r' % text)
    return (name, *vals)


def variant(sheet, scale, brightness, contrast, hue, cells=4, protect_dark=True):
    """grade -> scale -> outline and glows. Returns (body sheet, glow mask sheet); both sheets hold the padded, already scaled cells."""
    graded = grade(sheet, brightness, contrast, hue, protect_dark)
    body, glow = fx.fx_sheet(graded, cells=cells, scale=scale)       # the outline is one fixed colour: the grade never touches it
    return body, glow


def real_height(set_height_m, scale):
    """A variant's real-life height: the set's speculative height times its draw scale."""
    return set_height_m * scale


def contact_sheet(sheet, pivot, looks, glows, height_m=None, cell=(520, 400), cols=3, magnify=2):
    """The idle frame of every look at game size (x[param magnify]), feet on a common line."""
    w = sheet.width // 4
    rows = (len(looks) + cols - 1) // cols
    img = Image.new('RGBA', (cols * cell[0], rows * cell[1]), fx.GROUND)
    d = ImageDraw.Draw(img)
    for i, (name, scale, b, c, h) in enumerate(looks):
        body, glow = variant(sheet, scale, b, c, h)
        colour = glows.get(name)
        full = fx.compose(body, glow, colour) if colour else body
        idle = full.crop((0, 0, full.width // 4, full.height))
        small = idle.resize((max(1, idle.width // fx.K * magnify), max(1, idle.height // fx.K * magnify)), Image.LANCZOS)
        py = (pivot[1] * scale + fx.PAD) / fx.K * magnify
        bbox = small.getchannel('A').point(lambda v: 255 if v > 8 else 0).getbbox()
        cx = (bbox[0] + bbox[2]) / 2
        ox, oy = (i % cols) * cell[0], (i // cols) * cell[1]
        img.alpha_composite(small, (round(ox + cell[0] / 2 - cx), round(oy + cell[1] - 60 - py)))
        label = '%s  scale %g  bright %g  contrast %g  hue %g' % (name, scale, b, c, h)
        if height_m:
            label += '  real height %.2f m' % real_height(height_m, scale)
        d.text((ox + 10, oy + 8), label, fill=(255, 255, 255, 255))
    return img.convert('RGB')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('sheet')
    ap.add_argument('record', help='the E.json next to the sheet (pivot)')
    ap.add_argument('out')
    ap.add_argument('--look', action='append', required=True)
    ap.add_argument('--glow-colour', action='append', default=[], help='name=R,G,B for a look (preview only; a look without one is shown with no colour glow)')
    ap.add_argument('--height-m', type=float, help="the set's speculative real-life height in metres")
    a = ap.parse_args(argv)
    glows = {n: tuple(int(v) for v in c.split(',')) for n, c in (g.split('=', 1) for g in a.glow_colour)}
    pivot = json.loads(Path(a.record).read_text(encoding='utf-8'))['pivot']
    contact_sheet(Image.open(a.sheet).convert('RGBA'), pivot, [parse_look(t) for t in a.look], glows, a.height_m).save(a.out)
    print('wrote', a.out)
    return 0


if __name__ == '__main__':
    sys.exit(main())
