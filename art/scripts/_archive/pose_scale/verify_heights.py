"""Re-measure the joint-height difference to the reference on sheets that OpenPose has been run on again (the honest check: what OpenPose really finds, not the transformed anchors).

    python -B pose_scale/verify_heights.py WORK_DIR REF_SHEET.png POSE_DIR NAME [NAME ...]

NAME is the stem of a sheet picture whose keypoints are POSE_DIR/<NAME>_r<R>c<C>.json and whose picture is WORK_DIR/<folder>/<NAME>.png, found in the
first of fit/, combo/, norm/ that has it. Prints, per pose, the RMS height difference of the body joints (hair top, nose, neck, shoulders, hips, knees, ankles, sole) and
of the arm joints in px at the reference scale, and the figure's height from hair top to sole.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measure import POSES, CELLS, load_keypoints, measure_sheet      # noqa: E402
from normalize import split_figures                                   # noqa: E402
from heightfit import heights, rms, arm_rms                           # noqa: E402


def sheet_heights(png, pdir, stem, ch):
    rows = measure_sheet(png, pdir, stem)
    kp = load_keypoints(pdir, stem)
    figs = split_figures(np.asarray(Image.open(png).convert('RGBA')))
    out = {}
    for pose, (r, c) in zip(POSES, CELLS):
        low = int(np.nonzero((figs[(r, c)][..., 3] > 127).any(axis=1))[0].max()) - r * ch
        k = {n: (None if v is None else [v[0], v[1] - r * ch, v[2]]) for n, v in kp[pose]['keypoints'].items()}
        ht = None if rows[pose]['head_top'] is None else rows[pose]['head_top'] - r * ch
        out[pose] = (heights(k, ht, low), None if ht is None else low - ht)
    return out


def main():
    work, ref_png, pdir, names = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4:]
    ch = Image.open(ref_png).height // 2
    ref = sheet_heights(ref_png, work / 'pose', ref_png.stem, ch)
    print('reference height (hair top to sole):', ' '.join('%s %.0f' % (p, ref[p][1]) for p in POSES))
    for name in names:
        png = next(work / d / (name + '.png') for d in ('two', 'fit', 'combo', 'norm') if (work / d / (name + '.png')).exists())
        got = sheet_heights(png, pdir, name, ch)
        print(name)
        for p in POSES:
            body, _ = rms(got[p][0], ref[p][0])
            arms = arm_rms(got[p][0], ref[p][0])
            print('  %-7s body rms %5.1f px   arms rms %s   height %s (%+.0f%%)' % (p, body, '-' if arms is None else '%5.1f' % arms,
                                                                           '-' if got[p][1] is None else '%.0f' % got[p][1], 100 * (got[p][1] / ref[p][1] - 1) if got[p][1] else 0))


if __name__ == '__main__':
    main()
