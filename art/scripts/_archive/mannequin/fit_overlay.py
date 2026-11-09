"""Overlay the mannequin's side render on reference cells to fit authored poses to existing art (plain Python, run from art/scripts).

    python -B mannequin/fit_overlay.py ID REF_DIR OUT.png [--poses idle,walk,windup,strike] [--cell 768x672] [--alpha 0.55]

REF_DIR holds E_<pose>.png (the reference cells, 768x672, ground at y=624, pivot x=384); the mannequin cells are read from art/sprites/work/ID/mannequin/cells/<pose>_E.png
(render them first: python -B -m sprite_pipeline mannequin --id ID --config mannequin/poses_warlord.json --dirs E --cell 768). The mannequin is drawn in blue with the given alpha over the
reference on grey, with a 50 px grid; the cells go side by side into OUT.png.
"""
import argparse
import sys
from pathlib import Path

from PIL import Image, ImageDraw

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
from sprite_pipeline.util import SPRITES_DIR       # noqa: E402


def tint(img, rgb):
    r, g, b, a = img.split()
    solid = Image.new('RGBA', img.size, rgb + (0,))
    solid.putalpha(a)
    return solid


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('id')
    ap.add_argument('ref_dir')
    ap.add_argument('out')
    ap.add_argument('--poses', default='idle,walk,windup,strike')
    ap.add_argument('--cell', default='768x672')
    ap.add_argument('--alpha', type=float, default=0.55)
    a = ap.parse_args()
    cw, ch = (int(x) for x in a.cell.split('x'))
    poses = [p for p in a.poses.split(',') if p]
    sheet = Image.new('RGBA', (cw * len(poses), ch), (110, 110, 110, 255))
    for i, p in enumerate(poses):
        ref = Image.open(Path(a.ref_dir) / ('E_%s.png' % p)).convert('RGBA')
        mq = Image.open(SPRITES_DIR / 'work' / a.id / 'mannequin' / 'cells' / ('%s_E.png' % p)).convert('RGBA').crop((0, 0, cw, ch))
        cell = Image.new('RGBA', (cw, ch), (110, 110, 110, 255))
        cell.alpha_composite(ref)
        blue = tint(mq, (40, 90, 255))
        al = blue.split()[3].point(lambda v: int(v * a.alpha))
        blue.putalpha(al)
        cell.alpha_composite(blue)
        dr = ImageDraw.Draw(cell)
        for x in range(0, cw, 50):
            dr.line((x, 0, x, ch), fill=(255, 255, 0, 60), width=1)
        for y in range(0, ch, 50):
            dr.line((0, y, cw, y), fill=(255, 255, 0, 60), width=1)
        dr.line((cw // 2, 0, cw // 2, ch), fill=(0, 255, 255, 120), width=1)
        dr.line((0, 624, cw, 624), fill=(255, 0, 0, 160), width=1)
        dr.text((6, 6), p, fill=(255, 255, 255, 255))
        sheet.alpha_composite(cell, (i * cw, 0))
    sheet.convert('RGB').save(a.out)
    print(a.out, sheet.size)


main()
