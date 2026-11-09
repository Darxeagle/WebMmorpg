"""Scale of every figure from TWO vertical points, against the same pose of the reference sheet.

    python -B pose_scale/twopoint.py WORK_DIR REF_SHEET.png SHEET [SHEET ...]

  head  mean height of the face keypoints (nose, both eyes, both ears)
  sole  the lowest opaque pixel under the lowest ankle keypoint
Scale s = (ref sole - ref head) / (this sole - this head); the figure is shifted so that its head point lands on the reference head point (so the sole lands on the
reference sole too). Mid-hip goes to the cell centre, moved only as far as needed to keep the figure inside the cell.
Reads pose/<SHEET>_cut_r<R>c<C>.json (openpose tool on the raw cut-outs), writes WORK_DIR/two/<SHEET>_2pt.png and two/report.json.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measure import POSES, CELLS, load_keypoints, feet_y      # noqa: E402
from normalize import scale_rgba, split_figures, MARGIN        # noqa: E402

FACE = ('nose', 'r_eye', 'l_eye', 'r_ear', 'l_ear')


def two_points(rgba, k):
    """(head y, sole y) of one figure in the frame of rgba, None parts when a point cannot be found."""
    ys = [k[n][1] for n in FACE if k.get(n) is not None]
    head = float(np.mean(ys)) if ys else None
    ank = [(k[s + '_ankle'][1], s) for s in 'rl' if k.get(s + '_ankle') is not None]
    sole = None
    if ank:
        _, s = max(ank)
        sole = feet_y(rgba, {s + '_ankle': k[s + '_ankle'], s + '_knee': k.get(s + '_knee')})
    return head, sole


def cell_frame(k, dy):
    return {n: (None if v is None else [v[0], v[1] - dy, v[2]]) for n, v in k.items()}


def main():
    work, ref_png, names = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:]
    out = work / 'two'
    out.mkdir(exist_ok=True)
    W, H = Image.open(ref_png).size
    cw, ch = W // 2, H // 2
    ref_rgba = np.asarray(Image.open(ref_png).convert('RGBA'))
    ref_kp = load_keypoints(work / 'pose', ref_png.stem)
    ref = {p: two_points(ref_rgba, ref_kp[p]['keypoints']) for p in POSES}
    report = {'reference': {p: {'head': round(v[0], 1), 'sole': round(v[1], 1)} for p, v in ref.items()}, 'sheets': {}}
    print('reference head / sole y:', ' '.join('%s %.0f/%.0f' % ((p,) + ref[p]) for p in POSES))
    for name in names:
        src_png = work / (name + '_cut.png')
        rgba = np.asarray(Image.open(src_png).convert('RGBA'))
        kp = load_keypoints(work / 'pose', name + '_cut')
        figs = split_figures(rgba)
        sheet = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        rep = {}
        for pose, (r, c) in zip(POSES, CELLS):
            k = kp[pose]['keypoints']
            head, sole = two_points(rgba, k)
            rh, rs = ref[pose]
            s = (rs - rh) / (sole - head)
            t = (rh - r * ch) - s * (head - r * ch)                  # cell frame: y' = s * y + t, the head point lands on the reference head point
            fig = figs[(r, c)]
            ys, xs = np.nonzero(fig[..., 3] > 8)
            x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            crop = scale_rgba(Image.fromarray(fig[y0:y1, x0:x1], 'RGBA'), s)
            hips = [k.get('r_hip'), k.get('l_hip')]
            hip_x = ((hips[0][0] + hips[1][0]) / 2 - x0) * s
            X = int(round(cw / 2 - hip_x))
            lo, hi = MARGIN, cw - MARGIN - crop.width
            clamped = not (lo <= X <= hi)
            X = int(min(max(X, lo), hi)) if lo <= hi else X
            Y = int(round(s * (y0 - r * ch) + t))
            cell = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
            cell.paste(crop, (X, Y))
            sheet.alpha_composite(cell, (c * cw, r * ch))
            rep[pose] = {'scale': round(s, 4), 'head': round(head, 1), 'sole': round(sole, 1), 'clamped_x': bool(clamped)}
        sheet.save(out / (name + '_2pt.png'))
        report['sheets'][name] = rep
        print(name, '  '.join('%s %.3f%s' % (p, v['scale'], '*' if v['clamped_x'] else '') for p, v in rep.items()))
    (out / 'report.json').write_text(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
