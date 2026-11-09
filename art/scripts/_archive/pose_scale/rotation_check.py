"""Does each pose of the front (S) and back (N) sheets look like the SAME 3D pose as the original (E) turned? A check from the OpenPose joints of the three views.

    python -B pose_scale/rotation_check.py WORK_DIR REF_SHEET.png FRONT_NAME[,FRONT_NAME] BACK_NAME[,BACK_NAME] [POSE_DIR=pose_combo [SUFFIX=_combo]]

Needs the keypoints of the scale-normalised candidates (POSE_DIR/<NAME><SUFFIX>_r<R>c<C>.json: run the openpose tool on combo/ or fit/ first) and of the reference (pose/).

A turn about the vertical axis keeps every height. A bone of 3D length L whose E view is (dx_E, dy) therefore has to show
    vertical    dy_S  = dy_E
    lateral     |dx_S| = sqrt(L^2 - dy^2 - dx_E^2)      (what the profile hides)
    depth       |dx_E| = sqrt(L^2 - dy^2 - dx_S^2)      (what the front view hides)
and S and N show the same (dx, dy) mirrored: |dx_N| = |dx_S|, dy_N = dy_S.
Per bone (the two thighs, the two shins, the torso; left / right are paired by their height, a label means nothing in a mirrored view) the error is
|difference| / L averaged over the three terms; L = the reference's mean bone length. Arms are reported apart: OpenPose finds them badly in a gloved sword grip.
"""
import itertools
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measure import POSES, load_keypoints                  # noqa: E402

LEG_TORSO = ['thigh', 'shin', 'torso']
ARMS = ['uarm', 'farm']
JOINTS = {'thigh': ('hip', 'knee'), 'shin': ('knee', 'ankle'), 'uarm': ('shoulder', 'elbow'), 'farm': ('elbow', 'wrist')}


def bones(k):
    """{'thigh': [(dx, dy), (dx, dy)], ..., 'torso': [(dx, dy)]}: vectors parent -> child (image y points down), only the detected ones."""
    out = {}
    for name, (a, b) in JOINTS.items():
        vs = []
        for s in 'rl':
            p, q = k.get(s + '_' + a), k.get(s + '_' + b)
            if p is not None and q is not None:
                vs.append((q[0] - p[0], q[1] - p[1]))
        out[name] = vs
    hips = [k.get('r_hip'), k.get('l_hip')]
    if k.get('neck') is not None and None not in hips:
        m = ((hips[0][0] + hips[1][0]) / 2, (hips[0][1] + hips[1][1]) / 2)
        out['torso'] = [(k['neck'][0] - m[0], k['neck'][1] - m[1])]
    else:
        out['torso'] = []
    return out


def lengths(ref_bones):
    return {n: float(np.mean([np.hypot(*v) for p in POSES for v in ref_bones[p][n]])) for n in LEG_TORSO + ARMS}


def pairings(a, b):
    """The assignment of a's vectors to b's that makes their heights (dy) agree best (a, b: lists of 1-2 vectors)."""
    n = min(len(a), len(b))
    best = None
    for ia in itertools.permutations(range(len(a)), n):
        for ib in itertools.permutations(range(len(b)), n):
            c = sum(abs(a[i][1] - b[j][1]) for i, j in zip(ia, ib))
            if best is None or c < best[0]:
                best = (c, list(zip(ia, ib)))
    return [] if best is None else [(a[i], b[j]) for i, j in best[1]]


def e_to_view(e, v, L):
    """Error of one bone pair, original (E) against a front / back view (v), in units of L: height, lateral, depth."""
    dyE, dxE, dyV, dxV = e[1], e[0], v[1], v[0]
    lat = np.sqrt(max(L * L - dyE * dyE - dxE * dxE, 0.0))
    dep = np.sqrt(max(L * L - dyV * dyV - dxV * dxV, 0.0))
    return (abs(dyE - dyV) + abs(abs(dxV) - lat) + abs(abs(dxE) - dep)) / (3 * L)


def view_to_view(s, n, L):
    return (abs(s[1] - n[1]) + abs(abs(s[0]) - abs(n[0]))) / (2 * L)


def score(names, e_b, s_b, n_b, L):
    """Mean errors (E-S, E-N, S-N) over the given bone kinds."""
    out = {'E-S': [], 'E-N': [], 'S-N': []}
    for nm in names:
        for e, s in pairings(e_b[nm], s_b[nm]):
            out['E-S'].append(e_to_view(e, s, L[nm]))
        for e, n in pairings(e_b[nm], n_b[nm]):
            out['E-N'].append(e_to_view(e, n, L[nm]))
        for s, n in pairings(s_b[nm], n_b[nm]):
            out['S-N'].append(view_to_view(s, n, L[nm]))
    return {k: (float(np.mean(v)) if v else float('nan')) for k, v in out.items()}


def main():
    work, ref_png = Path(sys.argv[1]), Path(sys.argv[2])
    fronts, backs = sys.argv[3].split(','), sys.argv[4].split(',')
    ref_kp = load_keypoints(work / 'pose', ref_png.stem)
    ref_b = {p: bones(ref_kp[p]['keypoints']) for p in POSES}
    L = lengths(ref_b)
    print('bone lengths of the reference (px):', ' '.join('%s %.0f' % kv for kv in L.items()))
    pdir = sys.argv[5] if len(sys.argv) > 5 else 'pose_combo'
    suffix = sys.argv[6] if len(sys.argv) > 6 else '_combo'
    cand = {n: load_keypoints(work / pdir, n + suffix) for n in fronts + backs}
    cb = {n: {p: bones(cand[n][p]['keypoints']) for p in POSES} for n in cand}
    rows = {}
    for p in POSES:
        print('\n%s   (error as %% of bone length: E-S, E-N, S-N; legs and torso | arms)' % p)
        for f in fronts:
            for b in backs:
                body = score(LEG_TORSO, ref_b[p], cb[f][p], cb[b][p], L)
                arms = score(ARMS, ref_b[p], cb[f][p], cb[b][p], L)
                tot = body['E-S'] + body['E-N'] + body['S-N']
                rows[(p, f, b)] = (tot, body, arms)
                print('  front %-8s back %-8s  %4.0f %4.0f %4.0f  total %4.0f   | %4.0f %4.0f %4.0f' % (f, b, body['E-S'] * 100, body['E-N'] * 100, body['S-N'] * 100, tot * 100,
                                                                                         arms['E-S'] * 100, arms['E-N'] * 100, arms['S-N'] * 100))
    print('\nbest front/back pair per pose (lowest total of the three errors):')
    for p in POSES:
        _, f, b = min(((rows[(p, f, b)][0], f, b) for f in fronts for b in backs), key=lambda t: t[0])
        print('  %-7s front %s  back %s' % (p, f, b))


if __name__ == '__main__':
    main()
