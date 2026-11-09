"""Build the shipped 4-way player set from three pose sheets: E = the original sheet, S and N = generated sheets already scaled to the original (twopoint.py).

    python -B pose_scale/build_set.py WORK_DIR REF_SHEET.png FRONT_SHEET.png BACK_SHEET.png OUT_DIR [BUNDLE_DIR]

Rows S, E, N (W is E mirrored), poses idle, walk, windup, strike (no hit drawing: the client then plays nothing on a hit). Cells of the four sheets are 2x2 (idle, step -> walk, windup, strike) in the reference scale
(figure about 410 px head to feet); they are scaled to the pipeline's master scale (idle figure 432 px, k = 6), placed on the master cell [768, 672] (feet on
pivot.y = 624, mid-hip on pivot.x = 384, moved only as far as needed to stay inside the cell) and then shrunk by the pipeline's own downscale_cell to the shipped cell
[128, 112] (figure 72 px, pivot [64, 104]).
Writes OUT_DIR/warlord/set.json + warlord.<sha8>.png, validates with the pipeline's setformat and copies both files to BUNDLE_DIR.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
from measure import POSES, CELLS, load_keypoints, measure_sheet       # noqa: E402
from normalize import scale_rgba, split_figures                         # noqa: E402
from sprite_pipeline import setformat                                   # noqa: E402
from sprite_pipeline.export import downscale_cell                       # noqa: E402
from sprite_pipeline.util import png_bytes, sha256_bytes, write_json    # noqa: E402

K = 6
MCELL = (768, 672)
MPIVOT = (384, 624)
FIGURE = 432                                  # idle figure height at master scale (72 px shipped)
MARGIN = 36                                   # master px kept clear at the cell border (6 px shipped)
SET_POSES = ['idle', 'walk', 'windup', 'strike']
CLIPS = {'idle': {'frames': ['idle'], 'fps': 1, 'loop': True},
         'walk': {'frames': ['walk'], 'fps': 1.2, 'loop': True, 'ref_speed': 55},
         'attack': {'frames': ['windup', 'strike'], 'fps': 10, 'loop': False, 'strike': 1}}
MOTION = {'idle_bob_px': 1.0, 'idle_bob_hz': 0.7, 'walk_bob_px': 3.0, 'walk_sway_deg': 5.0}


def master_cells(sheet_png, pose_dir, stem, m):
    """{pose: uint8 RGBA master cell [672, 768]} of one 2x2 sheet; m = master px per sheet px."""
    rgba = np.asarray(Image.open(sheet_png).convert('RGBA'))
    figs = split_figures(rgba)
    rows = measure_sheet(sheet_png, pose_dir, stem)
    out, notes = {}, {}
    for pose, cell in zip(POSES, CELLS):
        fig = figs[cell]
        ys, xs = np.nonzero(fig[..., 3] > 8)
        x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
        low = int(np.nonzero((fig[..., 3] > 127).any(axis=1))[0].max())
        crop = scale_rgba(Image.fromarray(fig[y0:y1, x0:x1], 'RGBA'), m)
        hip_x = rows[pose]['mid_hip'][0] if rows[pose]['mid_hip'] else (x0 + x1) / 2
        X = int(round(MPIVOT[0] - (hip_x - x0) * m))
        Y = int(round(MPIVOT[1] - 1 - (low - y0) * m))
        lo, hi = MARGIN, MCELL[0] - MARGIN - crop.width
        moved = not (lo <= X <= hi)
        X = int(min(max(X, lo), hi)) if lo <= hi else X
        cellimg = Image.new('RGBA', MCELL, (0, 0, 0, 0))
        cellimg.paste(crop, (X, Y))
        out[pose] = np.asarray(cellimg).copy()
        a = out[pose][..., 3]
        notes[pose] = {'moved_x': bool(moved), 'top_row': int(np.nonzero((a > 127).any(axis=1))[0].min()),
                       'inside_y': bool(Y >= 0 and Y + crop.height <= MCELL[1])}
    return out, notes


def main():
    work, ref_png, front_png, back_png, out_dir = (Path(a) for a in sys.argv[1:6])
    bundle = Path(sys.argv[6]) if len(sys.argv) > 6 else None
    ref_rows = measure_sheet(ref_png, work / 'pose', ref_png.stem)
    m = FIGURE / ref_rows['idle']['height']                               # one factor for every direction: S and N were already matched to the original
    srcs = {'E': (ref_png, work / 'pose', ref_png.stem),
            'S': (front_png, work / 'pose_two', front_png.stem),
            'N': (back_png, work / 'pose_two', back_png.stem)}
    rows, idle_small, notes = [], {}, {}
    for d in ('S', 'E', 'N'):
        cells, notes[d] = master_cells(srcs[d][0], srcs[d][1], srcs[d][2], m)
        small = {p: downscale_cell(cells[p], K) for p in POSES}
        row = [small['idle'], small['step'], small['windup'], small['strike']]     # the sheet's step cell is the set's walk pose
        idle_small[d] = small['idle']
        rows.append(np.concatenate(row, axis=1))
    atlas = np.concatenate(rows, axis=0)
    png = png_bytes(atlas)
    fname = 'warlord.%s.png' % sha256_bytes(png)[:8]
    cell, pivot = (MCELL[0] // K, MCELL[1] // K), (MPIVOT[0] // K, MPIVOT[1] // K)
    geometry = setformat.compute_geometry(idle_small, pivot, 1.0)
    meta = {'generator': 'gpt-image-2.5-flare', 'quality': 'low',
            'source': 'E = the original sheet human_warrior_1; S = front_c2, N = back_c1 scaled by twopoint.py'}
    data = setformat.build_set('warlord', 1.0, cell, pivot, geometry, ['S', 'E', 'N'], {'W': 'E'}, fname, SET_POSES, sheet_size=[atlas.shape[1], atlas.shape[0]],
                               clips=CLIPS, motion=MOTION, meta=meta)
    out = out_dir / 'warlord'
    out.mkdir(parents=True, exist_ok=True)
    (out / fname).write_bytes(png)
    write_json(out / 'set.json', data)
    issues = setformat.validate_set(data, 'shipped') + setformat.validate_files(data, out, 'shipped')
    for i in issues:
        print(i['level'].upper(), setformat.describe(i))
    errors = [i for i in issues if i['level'] == 'error']
    print('atlas %s  %dx%d  cell %s pivot %s  pick %s plate %s footprint %s  errors %d warnings %d' % (fname, atlas.shape[1], atlas.shape[0], list(cell), list(pivot), data['pick'],
                                                                                                    data['plate_height'], data['footprint'], len(errors), len(issues) - len(errors)))
    for d, n in notes.items():
        for p, v in n.items():
            if v['moved_x'] or not v['inside_y']:
                print('  %s %s: moved_x=%s inside_y=%s' % (d, p, v['moved_x'], v['inside_y']))
    if bundle and not errors:
        bundle.mkdir(parents=True, exist_ok=True)
        for name in (fname, 'set.json'):
            (bundle / name).write_bytes((out / name).read_bytes())
        print('bundled into', bundle)
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
