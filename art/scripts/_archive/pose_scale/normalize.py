"""Bring generated 2x2 pose sheets to the scale of a reference sheet (the original Warlord sheet), using OpenPose keypoints and the silhouettes.

    python -B pose_scale/normalize.py WORK_DIR REF_SHEET.png SHEET [SHEET ...]

WORK_DIR holds <SHEET>_cut.png (transparent sheets) and pose/<SHEET>_cut_r<R>c<C>.json (the openpose tool's keypoints; the reference's are
pose/<ref stem>_r<R>c<C>.json). Writes WORK_DIR/norm/<SHEET>_norm.png (same 2x2 layout and cell size as the reference), <SHEET>_ghost.png (the
reference as a red ghost under the normalised figures) and norm/report.json.

ONE scale per sheet (the game scales a direction's poses together, so the generator's relative pose sizes are kept). It is the median of three estimates
taken on the two upright poses, where both measures are trustworthy:
  idle height   reference idle height / this idle height (head top to boot soles on the silhouette)
  idle stature  reference mean stature / this idle stature
  step stature  reference mean stature / this step stature
(stature = neck -> hip -> knee -> ankle along the OpenPose bones, the longer leg; reference mean over its four poses.) The windup / strike ratios are only
reported: a lean or a bone pointing at the camera changes them without the figure being bigger.
Figures are separated from the neighbouring cells by connected components (a raised sword may cross a cell border).
Placement per cell: feet on the reference cell's feet line, mid-hip on the cell centre (moved only as far as needed to keep the figure inside the cell).
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measure import POSES, CELLS, measure_sheet        # noqa: E402

MARGIN = 4
MIN_PIECE = 60                                         # px: smaller solid islands are specks


def scale_rgba(img, s):
    """Premultiplied-alpha LANCZOS resize (no dark / magenta fringes from the transparent area)."""
    a = np.asarray(img.convert('RGBA')).astype(np.float32)
    pm = a.copy()
    pm[..., :3] *= (a[..., 3:4] / 255.0)
    w, h = max(1, round(img.width * s)), max(1, round(img.height * s))
    chans = [Image.fromarray(pm[..., i]).resize((w, h), Image.LANCZOS) for i in range(4)]
    out = np.dstack([np.asarray(c) for c in chans]).astype(np.float32)
    al = np.clip(out[..., 3:4], 0, 255)
    rgb = np.where(al > 0.5, out[..., :3] / np.maximum(al / 255.0, 1e-6), 0)
    return Image.fromarray(np.dstack([np.clip(rgb, 0, 255), al]).astype(np.uint8), 'RGBA')


def split_figures(rgba):
    """{(row, col): RGBA array of the whole sheet size with only that cell's figure} by connected components: a piece belongs to the cell that holds most of its pixels."""
    H, W = rgba.shape[:2]
    lab, n = ndimage.label(rgba[..., 3] > 8, structure=np.ones((3, 3)))
    owner = {}
    cell_of = (np.arange(H)[:, None] * 2 // H) * 2 + (np.arange(W)[None, :] * 2 // W)
    for i in range(1, n + 1):
        m = lab == i
        if m.sum() < MIN_PIECE:
            continue
        owner[i] = int(np.bincount(cell_of[m], minlength=4).argmax())
    out = {}
    for cell in range(4):
        keep = np.isin(lab, [i for i, o in owner.items() if o == cell])
        fig = rgba.copy()
        fig[~keep] = 0
        out[(cell // 2, cell % 2)] = fig
    return out


AGREE = 0.03                                           # torso and stature ratios of one figure must agree this closely to trust them
OWN_FACTOR = 0.04                                      # and differ this much from the sheet's scale for the figure to get its own


def estimates(ref, gen):
    ref_mean = float(np.mean([ref[p]['stature'] for p in POSES]))
    ref_torso = float(np.mean([ref[p]['torso'] for p in POSES]))
    bone = {p: ref_mean / gen[p]['stature'] for p in POSES}
    torso = {p: ref_torso / gen[p]['torso'] for p in POSES}
    idle_h = ref['idle']['height'] / gen['idle']['height']
    est = {'idle_height': idle_h, 'idle_stature': bone['idle'], 'step_stature': bone['step']}
    s = float(np.median(list(est.values())))
    own = {}
    for p in ('windup', 'strike'):                      # a generator that drew a lunge bigger than its idle shows it in the torso AND the legs
        both = (bone[p] + torso[p]) / 2
        if abs(bone[p] / torso[p] - 1) <= AGREE and abs(both / s - 1) > OWN_FACTOR:
            own[p] = both
    return s, est, bone, torso, own


def main():
    work = Path(sys.argv[1])
    ref_png = Path(sys.argv[2])
    names = sys.argv[3:]
    out = work / 'norm'
    out.mkdir(exist_ok=True)
    ref_img = Image.open(ref_png).convert('RGBA')
    W, H = ref_img.size
    cw, ch = W // 2, H // 2
    ref = measure_sheet(ref_png, work / 'pose', ref_png.stem)
    ghost0 = Image.new('RGBA', (W, H), (150, 150, 150, 255))
    rg = np.asarray(ref_img).copy()
    rg[..., :3] = np.array([255, 60, 60], dtype=np.uint8)
    rg[..., 3] = (rg[..., 3] * 0.55).astype(np.uint8)
    ghost0.alpha_composite(Image.fromarray(rg, 'RGBA'))
    report = {'reference': str(ref_png), 'cell': [cw, ch], 'reference_height': {p: round(ref[p]['height'], 1) for p in POSES}, 'sheets': {}}
    for name in names:
        src = work / (name + '_cut.png')
        gen = measure_sheet(src, work / 'pose', name + '_cut')
        s_sheet, est, bone, torso, own = estimates(ref, gen)
        full = np.asarray(Image.open(src).convert('RGBA'))
        figures = split_figures(full)
        sheet = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        figs = {}
        for pose, (r, c) in zip(POSES, CELLS):
            m = gen[pose]
            s = own.get(pose, s_sheet)
            fig = figures[(r, c)]
            ys, xs = np.nonzero(fig[..., 3] > 8)
            x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
            crop = scale_rgba(Image.fromarray(fig[y0:y1, x0:x1], 'RGBA'), s)
            ref_feet = ref[pose]['feet_y'] - r * ch                                 # feet line of the reference cell
            hip_x, feet = (m['mid_hip'][0] - x0) * s, (m['feet_y'] - y0) * s        # in crop pixels
            dx, dy = int(round(cw / 2 - hip_x)), int(round(ref_feet - feet))        # crop's top-left in the output cell
            lo, hi = MARGIN, cw - MARGIN - crop.width
            clamped = not (lo <= dx <= hi)
            dx = int(min(max(dx, lo), hi)) if lo <= hi else dx
            cell = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
            cell.alpha_composite(crop, (dx, dy)) if (dy >= 0 and dy + crop.height <= ch) else cell.paste(crop, (dx, dy))
            sheet.alpha_composite(cell, (c * cw, r * ch))
            figs[pose] = {'scale': round(s, 4), 'own_factor': pose in own, 'bone_ratio': round(bone[pose], 4), 'torso_ratio': round(torso[pose], 4), 'shift': [dx, dy], 'size': [crop.width, crop.height], 'clamped_x': bool(clamped),
                          'inside_y': bool(dy >= 0 and dy + crop.height <= ch)}
        sheet.save(out / (name + '_norm.png'))
        g2 = ghost0.copy()
        g2.alpha_composite(sheet)
        g2.convert('RGB').save(out / (name + '_ghost.png'))
        report['sheets'][name] = {'scale': round(s_sheet, 4), 'estimates': {k: round(v, 4) for k, v in est.items()}, 'figures': figs}
        print('%-9s scale %.3f  %s  stature ratios %s  torso ratios %s' % (name, s_sheet, ' '.join('%s %.3f' % (k, v) for k, v in est.items()),
                                                                           ' '.join('%.3f' % bone[p] for p in POSES), ' '.join('%.3f' % torso[p] for p in POSES)))
        for pose, f in figs.items():
            if f['clamped_x'] or not f['inside_y'] or f['own_factor']:
                print('   %-7s scale %.3f own_factor=%s clamped_x=%s inside_y=%s' % (pose, f['scale'], f['own_factor'], f['clamped_x'], f['inside_y']))
    (out / 'report.json').write_text(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
