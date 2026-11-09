"""Retarget the proportions of scale-normalised pose sheets to the reference character's skeleton (a thin-plate-spline "puppet warp" driven by OpenPose joints).

    python -B pose_scale/retarget.py WORK_DIR REF_SHEET.png SHEET [SHEET ...]

A uniform scale cannot make a redrawn view match the original when the generator draws other proportions (a bigger head, longer legs). Reads
WORK_DIR/norm/<SHEET>_norm.png and the keypoints of THAT picture (pose_norm/<SHEET>_norm_r<R>c<C>.json: run the openpose tool on norm/ first), writes
WORK_DIR/retarget/<SHEET>_rt.png and retarget/report.json.

Canonical bone lengths = the reference sheet's mean over its four poses (head = neck keypoint -> hair top, torso, thigh, shin). For every figure the bones are
moved along the kinematic chain from the mid-hip (kept in place): neck by the torso factor, the head points about the neck by the head factor, each knee / ankle / sole by
the leg's own thigh / shin factor; arms and the sword follow their shoulder / hand by translation (not stretched). A factor outside ACCEPT (a bone pointing at the
camera looks short) is not applied. Then the figure is put back on the feet line of the reference cell.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.interpolate import RBFInterpolator

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measure import POSES, CELLS, bone_lengths, load_keypoints, measure_sheet, feet_y      # noqa: E402

ACCEPT = (0.80, 1.10)                                   # a bone factor outside this range is left alone (foreshortened or mis-detected)
SMOOTH = 2.0                                            # px^2 of slack of the spline: absorbs the keypoints' own noise
STEEL = dict(s_max=0.25, v_min=0.45)                    # blade pixels: grey, bright


def canonical(ref_rows):
    keys = ('head', 'torso', 'thigh', 'shin')
    return {k: float(np.mean([ref_rows[p][k] for p in POSES if k in ref_rows[p]])) for k in keys}


def factor(canon, obs):
    if obs is None or obs <= 0:
        return 1.0
    f = canon / obs
    return f if ACCEPT[0] <= f <= ACCEPT[1] else 1.0


def blade_tip(cell, wrists):
    """Farthest steel-coloured pixel from the middle of the wrists (the sword tip), or None."""
    if not wrists:
        return None
    a = cell[..., :3].astype(np.float32) / 255.0
    mx, mn = a.max(axis=2), a.min(axis=2)
    steel = (cell[..., 3] > 200) & (mx > STEEL['v_min']) & ((mx - mn) / np.maximum(mx, 1e-6) < STEEL['s_max'])
    ys, xs = np.nonzero(steel)
    if len(ys) == 0:
        return None
    c = np.mean(wrists, axis=0)
    i = int(np.argmax((xs - c[0]) ** 2 + (ys - c[1]) ** 2))
    return [float(xs[i]), float(ys[i])]


def plan(cell, k, head_top_y, canon):
    """(src anchors, dst anchors, factors) in cell pixels, or None when the figure cannot be retargeted (no torso)."""
    hips = [k.get('r_hip'), k.get('l_hip')]
    if k.get('neck') is None or None in hips:
        return None
    P = np.array([(hips[0][0] + hips[1][0]) / 2, (hips[0][1] + hips[1][1]) / 2])
    neck = np.array(k['neck'][:2])
    b = bone_lengths(k, head_top_y)
    f_t, f_h = factor(canon['torso'], b.get('torso')), factor(canon['head'], b.get('head'))
    src, dst = [], []

    def add(s, d):
        src.append(np.asarray(s, float))
        dst.append(np.asarray(d, float))

    neck2 = P + (neck - P) * f_t
    add(P, P)
    add(neck, neck2)
    # head: keypoints and the hair top
    hx = np.mean([k[n][0] for n in ('nose', 'r_eye', 'l_eye') if k.get(n)] or [neck[0]])
    head_pts = [np.array(k[n][:2]) for n in ('nose', 'r_eye', 'l_eye', 'r_ear', 'l_ear') if k.get(n)]
    if head_top_y is not None:
        head_pts.append(np.array([hx, head_top_y]))
    for p in head_pts:
        add(p, neck2 + (p - neck) * f_h)
    # shoulders follow the torso, elbows / wrists follow their shoulder
    wrist_disp = []
    for s in 'rl':
        sho = k.get(s + '_shoulder')
        if sho is None:
            continue
        sho = np.array(sho[:2])
        sho2 = neck2 + (sho - neck) * f_t
        add(sho, sho2)
        for j in ('elbow', 'wrist'):
            if k.get(s + '_' + j):
                p = np.array(k[s + '_' + j][:2])
                add(p, p + (sho2 - sho))
                if j == 'wrist':
                    wrist_disp.append(sho2 - sho)
    # legs
    leg = {}
    for s in 'rl':
        hip, knee, ank = (k.get(s + '_' + j) for j in ('hip', 'knee', 'ankle'))
        if hip is None:
            continue
        hip = np.array(hip[:2])
        add(hip, hip)
        if knee is None:
            continue
        knee = np.array(knee[:2])
        f_th = factor(canon['thigh'], b.get('thigh_' + s))
        knee2 = hip + (knee - hip) * f_th
        add(knee, knee2)
        if ank is None:
            continue
        ank = np.array(ank[:2])
        f_sh = factor(canon['shin'], b.get('shin_' + s))
        ank2 = knee2 + (ank - knee) * f_sh
        add(ank, ank2)
        sole_y = feet_y(cell, {s + '_ankle': k.get(s + '_ankle'), s + '_knee': k.get(s + '_knee')})
        if sole_y is not None:
            sole = np.array([ank[0], sole_y])
            add(sole, ank2 + (sole - ank) * f_sh)
        leg[s] = (f_th, f_sh)
    # the sword is rigid: its tip travels with the hands
    wrists = [k[s + '_wrist'][:2] for s in 'rl' if k.get(s + '_wrist')]
    tip = blade_tip(cell, wrists)
    if tip is not None and wrist_disp:
        d = np.mean(wrist_disp, axis=0)
        mid = (np.mean(wrists, axis=0) + np.array(tip)) / 2
        add(tip, np.array(tip) + d)
        add(mid, mid + d)
    # far field stays put
    H, W = cell.shape[:2]
    for x in np.linspace(0, W - 1, 6):
        for y in (0, H - 1):
            add([x, y], [x, y])
    for y in np.linspace(0, H - 1, 6)[1:-1]:
        for x in (0, W - 1):
            add([x, y], [x, y])
    return np.array(src), np.array(dst), {'torso': f_t, 'head': f_h, 'legs': leg}


def warp(cell, src, dst):
    """Resample the RGBA cell so that the source anchors land on the destination anchors (premultiplied alpha)."""
    H, W = cell.shape[:2]
    rbf = RBFInterpolator(dst, src - dst, kernel='thin_plate_spline', smoothing=SMOOTH)
    gy, gx = np.mgrid[0:H:2, 0:W:2]
    q = np.stack([gx.ravel(), gy.ravel()], axis=1).astype(float)
    d = rbf(q).reshape(gy.shape + (2,))
    dx = ndimage.zoom(d[..., 0], 2, order=1)[:H, :W]
    dy = ndimage.zoom(d[..., 1], 2, order=1)[:H, :W]
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    sx, sy = xx + dx, yy + dy
    a = cell.astype(np.float32)
    pm = a.copy()
    pm[..., :3] *= a[..., 3:4] / 255.0
    out = np.dstack([ndimage.map_coordinates(pm[..., c], [sy, sx], order=1, mode='constant', cval=0.0) for c in range(4)])
    al = out[..., 3:4]
    rgb = np.where(al > 0.5, out[..., :3] / np.maximum(al / 255.0, 1e-6), 0)
    return np.clip(np.dstack([rgb, al]), 0, 255).astype(np.uint8), (sx, sy)


def main():
    work, ref_png, names = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:]
    out = work / 'retarget'
    out.mkdir(exist_ok=True)
    ref = measure_sheet(ref_png, work / 'pose', ref_png.stem)
    ref_kp = load_keypoints(work / 'pose', ref_png.stem)
    canon = canonical({p: bone_lengths(ref_kp[p]['keypoints'], ref[p]['head_top']) for p in POSES})
    ref_img = Image.open(ref_png)
    cw, ch = ref_img.width // 2, ref_img.height // 2
    report = {'canonical': {k: round(v, 1) for k, v in canon.items()}, 'sheets': {}}
    print('canonical bones (px):', ' '.join('%s %.0f' % kv for kv in canon.items()))
    for name in names:
        png = work / 'norm' / (name + '_norm.png')
        sheet = np.asarray(Image.open(png).convert('RGBA'))
        rows = measure_sheet(png, work / 'pose_norm', name + '_norm')
        kps = load_keypoints(work / 'pose_norm', name + '_norm')
        res = Image.new('RGBA', (cw * 2, ch * 2), (0, 0, 0, 0))
        rep = {}
        for pose, (r, c) in zip(POSES, CELLS):
            cell = sheet[r * ch:(r + 1) * ch, c * cw:(c + 1) * cw].copy()
            k = kps[pose]['keypoints']
            # the keypoints are in sheet coordinates: bring them to the cell
            kc = {n: (None if v is None else [v[0] - c * cw, v[1] - r * ch, v[2]]) for n, v in k.items()}
            ht = None if rows[pose]['head_top'] is None else rows[pose]['head_top'] - r * ch
            pl = plan(cell, kc, ht, canon)
            if pl is None:
                res.paste(Image.fromarray(cell, 'RGBA'), (c * cw, r * ch))
                rep[pose] = {'retargeted': False}
                continue
            src, dst, f = pl
            new, _ = warp(cell, src, dst)
            # back onto the reference cell's feet line (the legs changed length)
            old_feet = rows[pose]['feet_y'] - r * ch
            ys = np.nonzero(new[..., 3] > 200)[0]
            soles = [d_[1] for s_, d_ in zip(src, dst) if abs(s_[1] - old_feet) < 3 and abs(d_[1] - s_[1]) > 1e-6] or [old_feet]
            dy = int(round(old_feet - max(soles))) if soles else 0
            if dy:
                new = np.roll(new, dy, axis=0)
                if dy > 0:
                    new[:dy] = 0
                else:
                    new[dy:] = 0
            res.paste(Image.fromarray(new, 'RGBA'), (c * cw, r * ch))
            rep[pose] = {'retargeted': True, 'torso': round(f['torso'], 3), 'head': round(f['head'], 3),
                         'legs': {s: [round(v, 3) for v in fv] for s, fv in f['legs'].items()}, 'feet_shift': dy}
        res.save(out / (name + '_rt.png'))
        report['sheets'][name] = rep
        print(name, {p: (v['torso'], v['head'], v['legs'], v['feet_shift']) if v['retargeted'] else 'skipped' for p, v in rep.items()})
    (out / 'report.json').write_text(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
