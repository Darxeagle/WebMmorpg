"""Per-figure scale from a combination of four measures, each taken against the SAME pose of the reference sheet.

    python -B pose_scale/combo.py WORK_DIR REF_SHEET.png SHEET [SHEET ...]

Measures of a figure (silhouette = the connected pieces that belong to its cell, sword included):
  openpose  reference mean stature / this stature   (neck -> hip -> knee -> ankle from the OpenPose joints; pose independent)
  height    reference height / this height          (hair top to the lowest pixel)
  mass      sqrt(reference opaque pixels / this opaque pixels)
  legs      sqrt(reference legs pixels / this legs pixels)   (opaque pixels in the bottom LEG_FRACTION of the height, counted from the lowest pixel)
A figure's scale = the geometric mean of the four, each first clamped to [CLAMP_LO, CLAMP_HI] x the openpose one (one odd measure cannot drag it away).
Writes WORK_DIR/combo/<SHEET>_combo.png (reference layout and cell size, feet on the reference cell's feet line, mid-hip on the cell centre) and combo/report.json.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measure import POSES, CELLS, measure_sheet            # noqa: E402
from normalize import scale_rgba, split_figures, MARGIN    # noqa: E402

LEG_FRACTION = 0.15
CLAMP_LO, CLAMP_HI = 0.8, 1.25


def figure_stats(fig, head_top_y):
    """Opaque pixels, height (hair top to lowest pixel) and the pixels in the bottom LEG_FRACTION of that height."""
    solid = fig[..., 3] > 127
    ys = np.nonzero(solid.any(axis=1))[0]
    low = int(ys.max())
    height = float(low - head_top_y)
    legs = int(solid[max(0, int(round(low - LEG_FRACTION * height))):low + 1].sum())
    return {'mass': int(solid.sum()), 'height': height, 'legs': legs, 'lowest': low}


def sheet_stats(png, pdir, stem):
    rgba = np.asarray(Image.open(png).convert('RGBA'))
    rows = measure_sheet(png, pdir, stem)
    figs = split_figures(rgba)
    out = {}
    for pose, cell in zip(POSES, CELLS):
        st = figure_stats(figs[cell], rows[pose]['head_top'])
        st['stature'] = rows[pose]['stature']
        st['mid_hip'] = rows[pose]['mid_hip']
        out[pose] = st
    return out, figs


def estimates(ref, gen, ref_mean_stature):
    op = ref_mean_stature / gen['stature']
    e = {'openpose': op, 'height': ref['height'] / gen['height'],
         'mass': (ref['mass'] / gen['mass']) ** 0.5, 'legs': (ref['legs'] / gen['legs']) ** 0.5}
    clamped = {k: min(max(v, op * CLAMP_LO), op * CLAMP_HI) for k, v in e.items()}
    return float(np.exp(np.mean(np.log(list(clamped.values()))))), e


def main():
    work, ref_png, names = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:]
    out = work / 'combo'
    out.mkdir(exist_ok=True)
    ref, _ = sheet_stats(ref_png, work / 'pose', ref_png.stem)
    ref_mean = float(np.mean([ref[p]['stature'] for p in POSES]))
    W, H = Image.open(ref_png).size
    cw, ch = W // 2, H // 2
    report = {'reference': {p: {k: round(v, 1) for k, v in ref[p].items() if k != 'mid_hip'} for p in POSES}, 'sheets': {}}
    for name in names:
        gen, figs = sheet_stats(work / (name + '_cut.png'), work / 'pose', name + '_cut')
        sheet = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        rep = {}
        for pose, (r, c) in zip(POSES, CELLS):
            s, e = estimates(ref[pose], gen[pose], ref_mean)
            fig = figs[(r, c)]
            ys, xs = np.nonzero(fig[..., 3] > 8)
            x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            crop = scale_rgba(Image.fromarray(fig[y0:y1, x0:x1], 'RGBA'), s)
            hip_x = (gen[pose]['mid_hip'][0] - x0) * s
            low = (gen[pose]['lowest'] - y0 + 1) * s
            ref_low = ref[pose]['lowest'] + 1 - r * ch
            dx, dy = int(round(cw / 2 - hip_x)), int(round(ref_low - low))
            lo, hi = MARGIN, cw - MARGIN - crop.width
            clamped = not (lo <= dx <= hi)
            dx = int(min(max(dx, lo), hi)) if lo <= hi else dx
            cell = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
            cell.paste(crop, (dx, dy))
            sheet.alpha_composite(cell, (c * cw, r * ch))
            rep[pose] = {'scale': round(s, 4), 'estimates': {k: round(v, 3) for k, v in e.items()}, 'clamped_x': bool(clamped), 'shift': [dx, dy]}
        sheet.save(out / (name + '_combo.png'))
        report['sheets'][name] = rep
        print(name)
        for pose, v in rep.items():
            print('  %-7s scale %.3f   %s%s' % (pose, v['scale'], '  '.join('%s %.3f' % kv for kv in v['estimates'].items()), '   (moved to stay in the cell)' if v['clamped_x'] else ''))
    (out / 'report.json').write_text(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
