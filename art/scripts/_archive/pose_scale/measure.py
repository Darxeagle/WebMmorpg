"""Measure the figures of 2x2 pose sheets: OpenPose keypoints (from D:/Projects/Claude/tools/openpose/openpose_cli.py) + the cut-out silhouette.

For every figure (cells in sheet order: idle, step, windup, strike) it gives
  stature   neck -> mid-hip -> knee -> ankle summed along the bones, the longer leg (a pose-independent body size: a crouch or a lunge does not shorten it,
            a bone that points at the camera does, which is why the longer leg is taken)
  head_top  topmost pixel of the orange hair near the nose keypoint
  feet_y    lowest opaque pixel around the ankles (the boot soles; the sword is ignored)
  height    feet_y - head_top: the figure height the game uses (only meaningful for an upright pose)
Pure numpy / PIL / scipy: it runs in any Python, the keypoints come from the JSON files the openpose tool wrote.
"""
import colorsys
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

POSES = ['idle', 'step', 'windup', 'strike']
CELLS = [(0, 0), (0, 1), (1, 0), (1, 1)]              # (row, col) of the four poses in the sheet


def dist(a, b):
    return None if (a is None or b is None) else math.hypot(a[0] - b[0], a[1] - b[1])


def load_keypoints(pose_dir, stem):
    """{pose: keypoints dict} for the four cells of a sheet written as <stem>_r<R>c<C>.json."""
    out = {}
    for pose, (r, c) in zip(POSES, CELLS):
        d = json.loads((Path(pose_dir) / ('%s_r%dc%d.json' % (stem, r, c))).read_text())
        out[pose] = {'keypoints': d['people'][0]['keypoints'], 'cell': d['cell']}
    return out


def stature(k):
    """Neck -> mid-hip -> knee -> ankle along the bones; the longer of the two legs. None when the torso or both legs are incomplete."""
    hips = [k.get('r_hip'), k.get('l_hip')]
    if k.get('neck') is None or None in hips:
        return None
    mid = [(hips[0][0] + hips[1][0]) / 2, (hips[0][1] + hips[1][1]) / 2]
    torso = dist(k['neck'], mid)
    legs = []
    for s in 'rl':
        t, sh = dist(k.get(s + '_hip'), k.get(s + '_knee')), dist(k.get(s + '_knee'), k.get(s + '_ankle'))
        if t is not None and sh is not None:
            legs.append(t + sh)
    return None if not legs else torso + max(legs)


def torso_len(k):
    """Neck -> mid-hip."""
    hips = [k.get('r_hip'), k.get('l_hip')]
    if k.get('neck') is None or None in hips:
        return None
    return dist(k['neck'], [(hips[0][0] + hips[1][0]) / 2, (hips[0][1] + hips[1][1]) / 2])


def bone_lengths(k, head_top_y=None):
    """The bones the retargeting looks at, in px: head (neck keypoint -> hair top, vertical), torso, thigh / shin of each leg ('thigh_r', 'shin_l' ...) and the longer of each."""
    out = {}
    t = torso_len(k)
    if t is not None:
        out['torso'] = t
    if head_top_y is not None and k.get('neck') is not None:
        out['head'] = k['neck'][1] - head_top_y
    for s in 'rl':
        th, sh = dist(k.get(s + '_hip'), k.get(s + '_knee')), dist(k.get(s + '_knee'), k.get(s + '_ankle'))
        if th is not None:
            out['thigh_' + s] = th
        if sh is not None:
            out['shin_' + s] = sh
    for b in ('thigh', 'shin'):
        v = [out[b + '_' + s] for s in 'rl' if b + '_' + s in out]
        if v:
            out[b] = max(v)
    return out


def hair_mask(rgb):
    """Orange / red-brown hair: hue 8-32 deg, saturated and bright (the scarf is darker red, the gambeson and the boots are less saturated)."""
    a = rgb.astype(np.float32) / 255.0
    mx, mn = a.max(axis=2), a.min(axis=2)
    d = mx - mn
    s = np.where(mx > 0, d / np.maximum(mx, 1e-6), 0)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    h = np.zeros_like(mx)
    m = d > 1e-6
    h[m & (mx == r)] = (60 * ((g - b)[m & (mx == r)] / d[m & (mx == r)])) % 360
    return (h >= 8) & (h <= 32) & (s > 0.55) & (mx > 0.55) & (d > 0.3)


def head_top(rgba, k):
    """y of the topmost hair pixel above the neck keypoint (None if no hair is found). The window is sized by the torso, not by the face keypoints:
    a back view has no nose and OpenPose then puts the eyes anywhere."""
    neck = k.get('neck')
    hips = [k.get('r_hip'), k.get('l_hip')]
    if neck is None or None in hips:
        return None
    torso = dist(neck, [(hips[0][0] + hips[1][0]) / 2, (hips[0][1] + hips[1][1]) / 2])
    x0, x1 = int(neck[0] - torso * 0.55), int(neck[0] + torso * 0.55)
    y0, y1 = int(neck[1] - torso * 1.1), int(neck[1] + torso * 0.1)
    H, W = rgba.shape[:2]
    x0, x1, y0, y1 = max(0, x0), min(W, x1), max(0, y0), min(H, y1)
    win = rgba[y0:y1, x0:x1]
    m = hair_mask(win[..., :3]) & (win[..., 3] > 200)
    ys = np.nonzero(m.any(axis=1))[0]
    return None if len(ys) == 0 else float(y0 + ys.min())


def feet_y(rgba, k):
    """Lowest opaque pixel in a window around each ankle (a sword pointing down is outside the window)."""
    shin = max([dist(k.get(s + '_knee'), k.get(s + '_ankle')) or 0 for s in 'rl'] + [40.0])
    H, W = rgba.shape[:2]
    best = None
    for s in 'rl':
        p = k.get(s + '_ankle')
        if p is None:
            continue
        x0, x1 = max(0, int(p[0] - shin * 0.55)), min(W, int(p[0] + shin * 0.55))
        y0, y1 = max(0, int(p[1] - shin * 0.3)), min(H, int(p[1] + shin * 0.75))
        al = rgba[y0:y1, x0:x1, 3] > 200
        ys = np.nonzero(al.any(axis=1))[0]
        if len(ys):
            y = float(y0 + ys.max())
            best = y if best is None else max(best, y)
    return best


def measure_sheet(cut_png, pose_dir, stem):
    rgba = np.asarray(Image.open(cut_png).convert('RGBA'))
    rows = {}
    for pose, d in load_keypoints(pose_dir, stem).items():
        k = d['keypoints']
        ht, fy = head_top(rgba, k), feet_y(rgba, k)
        rows[pose] = {'stature': stature(k), 'torso': torso_len(k), 'head_top': ht, 'feet_y': fy, 'height': None if ht is None or fy is None else fy - ht,
                      'mid_hip': None if k.get('r_hip') is None or k.get('l_hip') is None else [(k['r_hip'][0] + k['l_hip'][0]) / 2, (k['r_hip'][1] + k['l_hip'][1]) / 2]}
    return rows


if __name__ == '__main__':
    import sys
    base = Path(sys.argv[1])                               # the folder that holds the sheets and pose/
    jobs = [('original', Path(sys.argv[2]), 'human_warrior_1')] + [(n, base / (n + '_cut.png'), n + '_cut') for n in sys.argv[3:]]
    for name, png, stem in jobs:
        rows = measure_sheet(png, base / 'pose', stem)
        print(name)
        for pose, r in rows.items():
            print('  %-7s stature %s  head_top %s  feet_y %s  height %s' % ((pose,) + tuple('-' if r[k] is None else '%.0f' % r[k] for k in ('stature', 'head_top', 'feet_y', 'height'))))
