"""Bake ONE variant of a source set to files: colours (brightness / contrast / hue), scale, then outline and glows at that size; the real-life height goes into the record.

Input is the `ingest` output of the source set (`work/<id>/E.png` + `E.json`). Output, in --out:
  <name>_body.png    black glow + outline + sprite, RGBA, the cells in a row (already scaled, padded by PAD master px on every side)
  <name>_glow.png    the wide glow as a white mask (only the alpha carries it): its colour is applied by code later, so it is NOT in the record
  <name>.json        the record: source (file, sha256), look (scale, brightness, contrast, hue, protect_dark), height_m (the variant's real-life height = set height * scale),
                     master px per game px (k), pad, cells, cell size and pivot of the baked sheets, the fx numbers, the outline colour
  <name>_preview.png (--preview) the sheet at game size x3 on the olive ground, the glow tinted with --preview-glow only for this picture

  python -B local_sheet/bake_variant.py <work>/E.png --name rat_giant --scale 1.7 --brightness 0.7 --contrast 1.4 --set-height-m 0.2 --out <dir> [--hue 0] [--no-protect-dark] [--preview --preview-glow 255,70,50]
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sheet_fx as fx  # noqa: E402
import sprite_look as sl  # noqa: E402


def bake(sheet_path, record_path, name, out_dir, scale=1.0, brightness=1.0, contrast=1.0, hue=0.0, set_height_m=None, protect_dark=True,
         preview=False, preview_glow=None):
    """Bake one variant; returns the record (also written to <out_dir>/<name>.json)."""
    sheet_path, out_dir = Path(sheet_path), Path(out_dir)
    src = json.loads(Path(record_path).read_text(encoding='utf-8'))
    cells = len(src['poses'])
    sheet = Image.open(sheet_path).convert('RGBA')
    body, glow = sl.variant(sheet, scale, brightness, contrast, hue, cells=cells, protect_dark=protect_dark)
    out_dir.mkdir(parents=True, exist_ok=True)
    body.save(out_dir / ('%s_body.png' % name))
    glow.save(out_dir / ('%s_glow.png' % name))
    cw, ch = body.width // cells, body.height
    record = {
        'name': name,
        'source': {'sheet': sheet_path.name, 'sha256': hashlib.sha256(sheet_path.read_bytes()).hexdigest(), 'cell': src['cell'], 'pivot': src['pivot'], 'poses': list(src['poses'])},
        'look': {'scale': scale, 'brightness': brightness, 'contrast': contrast, 'hue': hue, 'protect_dark': protect_dark},
        'set_height_m': set_height_m,
        'height_m': round(sl.real_height(set_height_m, scale), 4) if set_height_m else None,
        'k': fx.K,
        'pad': fx.PAD,
        'cells': cells,
        'cell': [cw, ch],
        'pivot': [round(src['pivot'][0] * scale + fx.PAD, 2), round(src['pivot'][1] * scale + fx.PAD, 2)],
        'fx': {'outline': list(fx.OUTLINE), 'black_glow': list(fx.BLACK), 'wide_glow': list(fx.WIDE), 'body_open': fx.BODY_OPEN},
    }
    (out_dir / ('%s.json' % name)).write_text(json.dumps(record, indent=2) + '\n', encoding='utf-8', newline='\n')
    if preview:
        colour = preview_glow or (255, 255, 255)
        fx.game_preview(fx.compose(body, glow, colour)).save(out_dir / ('%s_preview.png' % name))
    return record


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('sheet', help='work/<id>/E.png of the source set (E.json must sit next to it)')
    ap.add_argument('--record', help='the ingest record (default: the E.json next to the sheet)')
    ap.add_argument('--name', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--scale', type=float, default=1.0)
    ap.add_argument('--brightness', type=float, default=1.0)
    ap.add_argument('--contrast', type=float, default=1.0)
    ap.add_argument('--hue', type=float, default=0.0)
    ap.add_argument('--set-height-m', type=float, help="the SOURCE set's speculative real-life height in metres (the record stores height * scale)")
    ap.add_argument('--no-protect-dark', action='store_true', help='brightness and contrast at full strength on dark pixels too')
    ap.add_argument('--preview', action='store_true')
    ap.add_argument('--preview-glow', help='R,G,B of the glow in the preview picture only')
    a = ap.parse_args(argv)
    record = a.record or str(Path(a.sheet).with_suffix('.json'))
    glow = tuple(int(v) for v in a.preview_glow.split(',')) if a.preview_glow else None
    r = bake(a.sheet, record, a.name, a.out, a.scale, a.brightness, a.contrast, a.hue, a.set_height_m, not a.no_protect_dark, a.preview, glow)
    print('%s: cell %dx%d x%d, pivot %s, height %s m' % (a.name, r['cell'][0], r['cell'][1], r['cells'], r['pivot'], r['height_m']))
    return 0


if __name__ == '__main__':
    sys.exit(main())
