"""Fit generated pose sheets to the reference so that the HEIGHTS of the OpenPose joints agree as closely as possible (the reference sheet is the standard).

    python -B pose_scale/heightfit.py WORK_DIR REF_SHEET.png SHEET [SHEET ...]

A turn about the vertical axis keeps every joint height, so the heights are the one thing the three views of a pose must share. Per figure (same pose of the
reference, cell frame):
  A  similarity fit: one scale s and one vertical shift t minimise  sum w_j (s * y_j + t - y_ref_j)^2  over the joint heights (nose, neck, shoulders, elbows,
     wrists, hips, knees, ankles, hair top and the sole = the lowest pixel). The two limbs of a pair are matched by height (a left / right label means
     nothing in a mirrored view). Nothing is distorted.
  B  A, then a vertical piecewise-linear stretch whose knots are the joint groups (hair top, nose, neck, hips, knees, ankles, sole): they are moved onto the
     reference heights, the sole stays on the reference feet line and no segment is stretched or squeezed by more than STRETCH. Horizontals are untouched.
Reads the keypoints of the raw cut-outs (pose/<SHEET>_cut_r<R>c<C>.json). Writes WORK_DIR/fit/<SHEET>_A.png, <SHEET>_B.png and fit/report.json
(the residuals of the transformed joints). Re-run the openpose tool on fit/ to measure what OpenPose really finds in the result.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measure import POSES, CELLS, load_keypoints, measure_sheet      # noqa: E402
from normalize import scale_rgba, split_figures, MARGIN               # noqa: E402

STRETCH = 0.15
WEIGHT = {'headtop': 1.0, 'nose': 1.0, 'neck': 1.0, 'sho': 1.0, 'hip': 1.0, 'knee': 1.0, 'ank': 1.0, 'sole': 2.0, 'elb': 0.0, 'wri': 0.0}      # the arms hold the sword in another way in each view: reported, not fitted
PAIRS = {'sho': ('r_shoulder', 'l_shoulder'), 'elb': ('r_elbow', 'l_elbow'), 'wri': ('r_wrist', 'l_wrist'), 'hip': ('r_hip', 'l_hip'),
         'knee': ('r_knee', 'l_knee'), 'ank': ('r_ankle', 'l_ankle')}


def heights(k, head_top, sole):
    """{name: y} of one figure in its cell frame; a limb pair is {'knee0': upper, 'knee1': lower} when both are detected."""
    out = {}
    if head_top is not None:
        out['headtop'] = head_top
    out['sole'] = sole
    for n in ('nose', 'neck'):
        if k.get(n) is not None:
            out[n] = k[n][1]
    for n, (a, b) in PAIRS.items():
        ys = [k[j][1] for j in (a, b) if k.get(j) is not None]
        if len(ys) == 2:
            lo, hi = sorted(ys)
            out[n + '0'], out[n + '1'] = lo, hi
    return out


def common(g, r):
    names = [n for n in g if n in r]
    return names, np.array([g[n] for n in names]), np.array([r[n] for n in names]), np.array([WEIGHT[n.rstrip('01')] for n in names])


def fit_similarity(g, r):
    names, y, yr, w = common(g, r)
    A = np.stack([y, np.ones_like(y)], axis=1) * np.sqrt(w)[:, None]
    (s, t), *_ = np.linalg.lstsq(A, yr * np.sqrt(w), rcond=None)
    return float(s), float(t), len(names)


def rms(g, r, s=1.0, t=0.0):
    names, y, yr, w = common(g, r)
    d = s * y + t - yr
    return float(np.sqrt(np.sum(w * d * d) / np.sum(w))), {n: float(v) for n, v in zip(names, d)}


def arm_rms(g, r, s=1.0, t=0.0):
    """RMS of the elbow / wrist heights (not part of the fit), None when no pair is detected in both."""
    d = [s * g[n] + t - r[n] for n in g if n in r and n.rstrip('01') in ('elb', 'wri')]
    return None if not d else float(np.sqrt(np.mean(np.square(d))))


GROUPS = [('headtop', ['headtop']), ('nose', ['nose']), ('neck', ['neck']), ('hip', ['hip0', 'hip1']), ('knee', ['knee0', 'knee1']),
          ('ank', ['ank0', 'ank1']), ('sole', ['sole'])]


def knots(h):
    """Group heights (mean of the members) top to bottom."""
    out = []
    for name, members in GROUPS:
        v = [h[m] for m in members if m in h]
        if v:
            out.append((name, float(np.mean(v))))
    return out


def stretch_plan(g, r):
    """Source knot heights (generated, after the similarity fit) and their target heights, or None when the order of the knots disagrees."""
    kg, kr = dict(knots(g)), dict(knots(r))
    names = [n for n, _ in GROUPS if n in kg and n in kr]
    if len(names) < 3 or 'sole' not in names:
        return None
    src = [kg[n] for n in names]
    ref = [kr[n] for n in names]
    if any(b <= a for a, b in zip(src, src[1:])) or any(b <= a for a, b in zip(ref, ref[1:])):
        return None
    tgt = [0.0] * len(names)
    tgt[-1] = ref[-1]                                       # the sole stays on the reference feet line
    for i in range(len(names) - 2, -1, -1):
        f = (ref[i + 1] - ref[i]) / (src[i + 1] - src[i])
        f = min(max(f, 1 - STRETCH), 1 + STRETCH)
        tgt[i] = tgt[i + 1] - f * (src[i + 1] - src[i])
    return names, src, tgt


def vstretch(cell, src, tgt):
    """Resample the rows of an RGBA cell so that source row src[i] lands on tgt[i] (linear in between, slope 1 outside the knots)."""
    H = cell.shape[0]
    ys = np.arange(H, dtype=float)
    # inverse map: output row -> source row
    xp = np.array(tgt)
    fp = np.array(src)
    inv = np.interp(ys, xp, fp)
    inv = np.where(ys < xp[0], fp[0] + (ys - xp[0]), inv)
    inv = np.where(ys > xp[-1], fp[-1] + (ys - xp[-1]), inv)
    a = cell.astype(np.float32)
    pm = a.copy()
    pm[..., :3] *= a[..., 3:4] / 255.0
    i0 = np.clip(np.floor(inv).astype(int), 0, H - 1)
    i1 = np.clip(i0 + 1, 0, H - 1)
    f = (inv - np.floor(inv))[:, None, None].astype(np.float32)
    valid = ((inv >= 0) & (inv <= H - 1))[:, None, None]
    out = (pm[i0] * (1 - f) + pm[i1] * f) * valid
    al = out[..., 3:4]
    rgb = np.where(al > 0.5, out[..., :3] / np.maximum(al / 255.0, 1e-6), 0)
    return np.clip(np.dstack([rgb, al]), 0, 255).astype(np.uint8)


def main():
    work, ref_png, names = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:]
    out = work / 'fit'
    out.mkdir(exist_ok=True)
    W, H = Image.open(ref_png).size
    cw, ch = W // 2, H // 2
    ref_rows = measure_sheet(ref_png, work / 'pose', ref_png.stem)
    ref_kp = load_keypoints(work / 'pose', ref_png.stem)
    ref_fig = split_figures(np.asarray(Image.open(ref_png).convert('RGBA')))
    ref_h = {}
    for pose, (r, c) in zip(POSES, CELLS):
        low = int(np.nonzero((ref_fig[(r, c)][..., 3] > 127).any(axis=1))[0].max()) - r * ch
        k = {n: (None if v is None else [v[0], v[1] - r * ch, v[2]]) for n, v in ref_kp[pose]['keypoints'].items()}
        ref_h[pose] = heights(k, None if ref_rows[pose]['head_top'] is None else ref_rows[pose]['head_top'] - r * ch, low)
    report = {}
    for name in names:
        src_png = work / (name + '_cut.png')
        rows = measure_sheet(src_png, work / 'pose', name + '_cut')
        kp = load_keypoints(work / 'pose', name + '_cut')
        figs = split_figures(np.asarray(Image.open(src_png).convert('RGBA')))
        sheetA = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        sheetB = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        rep = {}
        for pose, (r, c) in zip(POSES, CELLS):
            fig = figs[(r, c)]
            ys, xs = np.nonzero(fig[..., 3] > 8)
            x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            low = int(np.nonzero((fig[..., 3] > 127).any(axis=1))[0].max()) - r * ch
            k = {n: (None if v is None else [v[0], v[1] - r * ch, v[2]]) for n, v in kp[pose]['keypoints'].items()}
            g = heights(k, None if rows[pose]['head_top'] is None else rows[pose]['head_top'] - r * ch, low)
            rr = ref_h[pose]
            before, _ = rms(g, rr)
            s, t, n_j = fit_similarity(g, rr)
            after_a, _ = rms(g, rr, s, t)
            crop = scale_rgba(Image.fromarray(fig[y0:y1, x0:x1], 'RGBA'), s)
            hip_x = (rows[pose]['mid_hip'][0] - x0) * s
            X = int(round(cw / 2 - hip_x))
            lo, hi = MARGIN, cw - MARGIN - crop.width
            clamped = not (lo <= X <= hi)
            X = int(min(max(X, lo), hi)) if lo <= hi else X
            Y = int(round(s * (y0 - r * ch) + t))
            cellA = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
            cellA.paste(crop, (X, Y))
            sheetA.alpha_composite(cellA, (c * cw, r * ch))
            # B: vertical stretch on top of A (knots measured on the transformed heights)
            gA = {n: s * v + t for n, v in g.items()}
            plan = stretch_plan(gA, rr)
            if plan is None:
                cellB, after_b, segs = cellA, after_a, None
            else:
                kn, ksrc, ktgt = plan
                cellB = Image.fromarray(vstretch(np.asarray(cellA), ksrc, ktgt), 'RGBA')
                tg = dict(zip(kn, ktgt))
                gB = dict(gA)
                for gname, members in GROUPS:
                    if gname in tg:
                        src_mean = dict(zip(kn, ksrc))[gname]
                        for m in members:
                            if m in gB:
                                gB[m] = np.interp(gB[m], ksrc, ktgt) if ksrc[0] <= gB[m] <= ksrc[-1] else gB[m] + (tg[gname] - src_mean)
                after_b, _ = rms(gB, rr)
                segs = [round((b - a) / (d - c_), 3) for (a, b), (c_, d) in zip(zip(ktgt, ktgt[1:]), zip(ksrc, ksrc[1:]))]
            sheetB.alpha_composite(cellB, (c * cw, r * ch))
            arms = arm_rms(g, rr, s, t)
            rep[pose] = {'joints': n_j, 'rms_before_px': round(before, 1), 'rms_A_px': round(after_a, 1), 'rms_B_px': round(after_b, 1), 'arms_A_px': None if arms is None else round(arms, 1),
                         'scale': round(s, 4), 'shift': round(t, 1), 'clamped_x': bool(clamped), 'segment_scales': segs}
        sheetA.save(out / (name + '_A.png'))
        sheetB.save(out / (name + '_B.png'))
        report[name] = rep
        print(name)
        for pose, v in rep.items():
            print('  %-7s joints %2d  rms px: raw %5.1f  A %5.1f  B %5.1f  arms(A) %s   scale %.3f  segments %s%s' % (pose, v['joints'], v['rms_before_px'], v['rms_A_px'], v['rms_B_px'],
                                                                                                                  v['arms_A_px'], v['scale'], v['segment_scales'], '  (x moved)' if v['clamped_x'] else ''))
    (out / 'report.json').write_text(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
