"""Validate a set (shipped set.json or master.json): the format rules (setformat: R1-R10 errors, F-code advisories) and the pixel checks V01-V20 (the table in README.md; thresholds marked "cal." were calibrated on the 28 RpgGodot sheets).

What this reports are NUMBERS and warnings; it does not judge facing, handedness, anatomy or whether a pose reads (those stay with the eyes: see the
README checklist). Thresholds marked cal. come from the calibration in report 02 (28 RpgGodot sheets) and 06 (Trial A); `cal: False` ones are guesses
and only ever produce warnings. Pixel thresholds that depend on resolution are given for a figure ~430 px tall (k = 6) and scaled by `res`.

Output: a dict (written as report.json by the CLI): {id, kind, set: {errors, warnings}, cells: {"S/idle": {metrics, errors, warnings}}, directions, summary,
thresholds}. Exit code of `validate` = 1 when summary.errors > 0.
"""
import numpy as np

from . import metrics, setformat
from .keyer import KEYS, residual_key_px
from .util import DEFAULT_K, read_json

# value, calibrated?  (res = texels per world px relative to a k=6 master: 1.0 for a master, 1/6 for a shipped atlas)
THRESHOLDS = {
    'border_error_px': (4.0, True),            # V02, world px of clear border (format rule)
    'border_warn_px': (6.0, True),             # V02 advised
    'feet_error_px': (3.0, True),              # V03, original sheets +-3 px typically
    'feet_warn_px': (1.5, False),
    'idle_height_warn': (0.05, True),          # V04
    'idle_height_error': (0.08, True),
    'strike_height_ratio': ((0.78, 1.05), True),   # V04 windup / strike vs own idle (cal. min .78 median .88 max 1.03)
    'step_height_ratio': ((0.88, 1.04), True),     # step vs idle (cal. run/idle .88-1.04)
    'other_height_ratio': ((0.70, 1.10), False),
    'area_ratio': ((0.6, 1.6), False),         # V05
    'pivot_error_px': (6.0, True),             # V06
    'pivot_warn_px': (3.0, False),
    'pose_offset_warn_frac': (0.15, False),    # V06, torso shift of a pose vs idle as a fraction of the figure height
    'residual_key_px_per_cell': (150, True),   # V09 (RpgGodot: 400 per 4-cell sheet), scaled by 1/(6*scale)^2
    'soft_ratio_warn': (0.2, True),            # V09 (cal. median .072 max .169), master resolution only
    'parts_warn': (1, True),                   # V10: more than one part after a 6 px dilation = a floating item
    'holes_warn': (11, True),
    'palette_pose_warn': (0.32, True),         # V11 same direction, pose vs idle (cal. p95 .315 max .452)
    'palette_pose_error': (0.46, True),
    'palette_dir_warn': (0.40, False),         # V11 idle vs the median over directions
    'outline_warn': (0.15, True),              # V13, deviation from the set median (cal. spread median .056 max .143), master resolution only
    'duplicate_iou': (0.97, True),             # V19
}
MIN_RES_FOR_PIXEL_STATS = 0.5       # soft-edge ratio / outline weight are only meaningful at roughly master resolution


def _T(name):
    return THRESHOLDS[name][0]


def _thresholds_json():
    return {k: {'value': v, 'calibrated': c} for k, (v, c) in THRESHOLDS.items()}


def _add(report, level, code, msg, cell=None, **extra):
    d = setformat.issue(level, code, msg, where=cell or 'set', **extra)
    target = report['cells'][cell] if cell else report['set']
    target['errors' if level == 'error' else 'warnings'].append(d)


def _bleed_bad(cell, k=3):
    """Fraction of the invisible pixels right next to the figure whose RGB differs a lot from the nearest solid pixel (not bled)."""
    from scipy import ndimage
    a = cell[..., 3]
    solid = a >= 128
    if not solid.any():
        return 0.0
    near = (a == 0) & ndimage.binary_dilation(solid, iterations=k)
    if not near.any():
        return 0.0
    idx = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    want = cell[idx[0][near], idx[1][near], :3].astype(int)
    got = cell[near][:, :3].astype(int)
    return float((np.abs(want - got).max(axis=1) > 24).mean())


def validate_loaded(ls):
    """Pixel + format checks of a LoadedSet."""
    s = ls.scale
    res = 1.0 / (DEFAULT_K * s)
    cw, ch = ls.cell
    pivot = ls.pivot
    kk = metrics.rule_k(ch)
    report = {'id': ls.data['id'], 'kind': ls.kind, 'path': str(ls.path), 'scale': s, 'cell': [cw, ch], 'pivot': list(pivot), 'stored': ls.stored,
              'poses': ls.poses, 'set': {'errors': [], 'warnings': []}, 'cells': {}, 'directions': {}, 'thresholds': _thresholds_json()}
    for i in setformat.validate_set(ls.data, ls.kind) + setformat.validate_files(ls.data, ls.path.parent, ls.kind):
        report['set']['errors' if i['level'] == 'error' else 'warnings'].append(i)
    stored, poses = ls.stored, ls.poses
    key = (ls.data.get('meta') or {}).get('key')
    if not (isinstance(key, list) and len(key) == 3 and all(setformat.is_num(v) for v in key)):
        key = KEYS['magenta']                                             # the default key colour of the prompts

    # ------------------------------------------------------------------------------------------------ per cell numbers
    M = {}
    for d in stored:
        for p in poses:
            name = '%s/%s' % (d, p)
            report['cells'][name] = {'metrics': {}, 'errors': [], 'warnings': []}
            cell = ls.cells[(d, p)]
            a = cell[..., 3]
            fm = metrics.figure_metrics(a / 255.0, kk)
            if fm is None:
                _add(report, 'error', 'V01', 'the cell is empty (no figure)', name)
                continue
            M[(d, p)] = fm
            clear = metrics.clearance(a)
            fm['clearance_px'] = list(clear)
            report['cells'][name]['metrics'] = fm

    # ------------------------------------------------------------------------------------------------ V02 border, V03 feet, V06 pivot
    for (d, p), fm in M.items():
        name = '%s/%s' % (d, p)
        c = min(fm['clearance_px'])
        if c * s < _T('border_error_px') - 1e-6:
            _add(report, 'error', 'V02', 'content comes within %.1f px of the cell edge (needs >= %g clear px; %g advised): the figure is clipped or too close' %
                 (c * s, _T('border_error_px'), _T('border_warn_px')), name, value=round(c * s, 2))
        elif c * s < _T('border_warn_px') - 1e-6:
            _add(report, 'warning', 'V02', 'only %.1f px of clear border (%g advised)' % (c * s, _T('border_warn_px')), name, value=round(c * s, 2))
        off = abs(fm['bottom'] - pivot[1]) * s
        if off > _T('feet_error_px'):
            _add(report, 'error', 'V03', 'the feet are %.1f px off the pivot line (> %g)' % (off, _T('feet_error_px')), name, value=round(off, 2))
        elif off > _T('feet_warn_px'):
            _add(report, 'warning', 'V03', 'the feet are %.1f px off the pivot line (uncalibrated warn %g)' % (off, _T('feet_warn_px')), name, value=round(off, 2))
    idle = {d: M[(d, 'idle')] for d in stored if (d, 'idle') in M}
    for d, fm in idle.items():
        off = abs(fm['torso_x'] - pivot[0]) * s
        name = '%s/idle' % d
        if off > _T('pivot_error_px'):
            _add(report, 'error', 'V06', 'the idle torso centre is %.1f px from pivot.x (> %g)' % (off, _T('pivot_error_px')), name, value=round(off, 2))
        elif off > _T('pivot_warn_px'):
            _add(report, 'warning', 'V06', 'the idle torso centre is %.1f px from pivot.x' % off, name, value=round(off, 2))
    if idle:
        hmed = float(np.median([fm['height'] for fm in idle.values()]))
        bound = _T('pose_offset_warn_frac') * hmed * s
        for (d, p), fm in M.items():
            if p != 'idle' and d in idle:
                shift = abs(fm['torso_x'] - idle[d]['torso_x']) * s
                if shift > bound:
                    _add(report, 'warning', 'V06', 'the torso centre is %.1f px from the idle one (uncalibrated bound %.1f = %g of the figure height)' %
                         (shift, bound, _T('pose_offset_warn_frac')), '%s/%s' % (d, p), value=round(shift, 2))

    # ------------------------------------------------------------------------------------------------ V04 one scale, V05 areas
    if idle:
        for d, fm in idle.items():
            dev = (fm['height'] - hmed) / hmed
            report['directions'].setdefault(d, {})['idle_height'] = fm['height']
            if abs(dev) > _T('idle_height_error'):
                _add(report, 'error', 'V04', 'the idle figure is %+.1f%% from the median idle height of the set (> %g%%)' % (100 * dev, 100 * _T('idle_height_error')),
                     '%s/idle' % d, value=round(dev, 4))
            elif abs(dev) > _T('idle_height_warn'):
                _add(report, 'warning', 'V04', 'the idle figure is %+.1f%% from the median idle height of the set' % (100 * dev), '%s/idle' % d, value=round(dev, 4))
        for (d, p), fm in M.items():
            if p == 'idle' or d not in idle:
                continue
            ratio = fm['height'] / idle[d]['height']
            lo, hi = _T('strike_height_ratio') if p in ('windup', 'strike') else _T('step_height_ratio') if p.startswith('step') else _T('other_height_ratio')
            if not lo <= ratio <= hi:
                cal = THRESHOLDS['strike_height_ratio' if p in ('windup', 'strike') else 'step_height_ratio' if p.startswith('step') else 'other_height_ratio'][1]
                _add(report, 'warning', 'V04', '%s is %.2fx the idle height of its direction (%s range %.2f-%.2f)' % (p, ratio, 'calibrated' if cal else 'uncalibrated', lo, hi),
                     '%s/%s' % (d, p), value=round(ratio, 3))
    for p in poses:
        areas = {d: M[(d, p)]['area'] for d in stored if (d, p) in M}
        if len(areas) > 2:
            med = float(np.median(list(areas.values())))
            lo, hi = _T('area_ratio')
            for d, a in areas.items():
                if not lo <= a / med <= hi:
                    _add(report, 'warning', 'V05', 'the %s area is %.2fx the median of the directions (uncalibrated range %.1f-%.1f)' % (p, a / med, lo, hi),
                         '%s/%s' % (d, p), value=round(a / med, 3))
    reg = (ls.data.get('meta') or {}).get('registration') or {}
    for d, r in reg.items():
        report['directions'].setdefault(d, {}).update({'scale_correction': r.get('correction'), 'raw_scale': r.get('scale')})
        c = r.get('correction')
        if c and abs(c - 1) > _T('idle_height_warn'):
            _add(report, 'warning', 'V04', 'direction %s was rescaled by %+.1f%% to equalise the idle height (the generator drew it that much off the others)' % (d, 100 * (c - 1)),
                 '%s/idle' % d, value=round(c, 4))

    # ------------------------------------------------------------------------------------------------ V09 / V10 / V13 / V19 / V20 pixel statistics
    resid_thr = _T('residual_key_px_per_cell') / (DEFAULT_K * s) ** 2
    outlines = {}
    for (d, p), fm in M.items():
        name = '%s/%s' % (d, p)
        cell = ls.cells[(d, p)]
        a = cell[..., 3]
        resid = residual_key_px(cell, key)
        fm['residual_key_px'] = resid
        if resid > resid_thr:
            _add(report, 'warning', 'V09', '%d pixels look like the key colour (> %d at this resolution): spill or a pink/purple costume part' % (resid, resid_thr), name, value=resid)
        if res >= MIN_RES_FOR_PIXEL_STATS:
            sr = metrics.soft_ratio(a)
            fm['soft_ratio'] = round(sr, 4)
            if sr > _T('soft_ratio_warn'):
                _add(report, 'warning', 'V09', 'soft-edge pixels are %.2f of the solid ones (> %g): a blurry or haloed edge' % (sr, _T('soft_ratio_warn')), name, value=round(sr, 3))
        parts, islands, holes = metrics.parts_and_holes(a > 127, res)
        fm.update({'parts': parts, 'islands': islands, 'holes': holes})
        if parts > _T('parts_warn'):
            _add(report, 'warning', 'V10', 'the silhouette has %d separate parts (gaps of more than ~12 px at master resolution): a floating item?' % parts, name, value=parts)
        if holes > _T('holes_warn'):
            _add(report, 'warning', 'V10', '%d enclosed holes (> %d)' % (holes, _T('holes_warn')), name, value=holes)
        if islands:
            _add(report, 'warning', 'V10', '%d tiny islands (specks)' % islands, name, value=islands)
        bad = _bleed_bad(cell)
        fm['unbled_fraction'] = round(bad, 3)
        if bad > 0.5:
            _add(report, 'warning', 'V20', 'the RGB under alpha 0 is not bled from the figure (%.0f%% of the pixels next to it differ): dark fringes under mip-mapping' % (100 * bad), name, value=round(bad, 3))
        if res >= MIN_RES_FOR_PIXEL_STATS:
            of = metrics.outline_fraction(cell, res)
            if of is not None:
                outlines[(d, p)] = of
                fm['outline_fraction'] = round(of, 3)
    if outlines:
        med = float(np.median(list(outlines.values())))
        for (d, p), of in outlines.items():
            if abs(of - med) > _T('outline_warn'):
                _add(report, 'warning', 'V13', 'outline weight %.2f vs the set median %.2f (> %g apart): line weight differs' % (of, med, _T('outline_warn')), '%s/%s' % (d, p), value=round(of, 3))
    dirs = [d for d in stored if (d, 'idle') in M]
    for i, d1 in enumerate(dirs):
        for d2 in dirs[i + 1:]:
            m1, m2 = ls.cells[(d1, 'idle')][..., 3] > 127, ls.cells[(d2, 'idle')][..., 3] > 127
            iou = metrics.iou(m1, m2)
            if iou > _T('duplicate_iou'):
                both = m1 & m2
                diff = float(np.abs(ls.cells[(d1, 'idle')][both][:, :3].astype(int) - ls.cells[(d2, 'idle')][both][:, :3].astype(int)).mean()) if both.any() else 99.0
                if diff < 8.0:
                    _add(report, 'error', 'V19', 'the idle cells of %s and %s are the same picture (silhouette IoU %.3f, colour diff %.1f): the generator repeated a view' % (d1, d2, iou, diff), '%s/idle' % d2, value=round(iou, 4))
    for d in stored:
        for i, p1 in enumerate(poses):
            for p2 in poses[i + 1:]:
                if (d, p1) in M and (d, p2) in M:
                    m1, m2 = ls.cells[(d, p1)][..., 3] > 127, ls.cells[(d, p2)][..., 3] > 127
                    if metrics.iou(m1, m2) > 0.995 and p1 != p2:
                        _add(report, 'warning', 'V19', 'the %s and %s cells have an identical silhouette (IoU > 0.995): a copied pose?' % (p1, p2), '%s/%s' % (d, p2))

    # ------------------------------------------------------------------------------------------------ V11 palette
    hist = {k: metrics.lab_hist(ls.cells[k]) for k in M}
    for d in stored:
        if (d, 'idle') not in hist:
            continue
        for p in poses:
            if p == 'idle' or (d, p) not in hist:
                continue
            h = metrics.hellinger(hist[(d, p)], hist[(d, 'idle')])
            M[(d, p)]['hellinger_vs_idle'] = round(h, 3)
            if h > _T('palette_pose_error') and res >= MIN_RES_FOR_PIXEL_STATS:       # the error bound is calibrated at master resolution only
                _add(report, 'error', 'V11', 'palette drift %.2f from the idle cell of the same direction (> %g): another colouring' % (h, _T('palette_pose_error')), '%s/%s' % (d, p), value=round(h, 3))
            elif h > _T('palette_pose_warn'):
                _add(report, 'warning', 'V11', 'palette drift %.2f from the idle cell of the same direction (> %g)' % (h, _T('palette_pose_warn')), '%s/%s' % (d, p), value=round(h, 3))
    idle_hists = {d: hist[(d, 'idle')] for d in dirs}
    if len(idle_hists) > 2:
        mh = metrics.median_hist(list(idle_hists.values()))
        for d, h in idle_hists.items():
            v = metrics.hellinger(h, mh)
            M[(d, 'idle')]['hellinger_vs_set_median'] = round(v, 3)
            if v > _T('palette_dir_warn'):
                _add(report, 'warning', 'V11', 'the idle palette is %.2f from the median over directions (uncalibrated warn %g)' % (v, _T('palette_dir_warn')), '%s/idle' % d, value=round(v, 3))

    # ------------------------------------------------------------------------------------------------ the pick rectangle must cover the idle silhouettes
    if idle and not report['set']['errors']:
        px, py, pw, ph = ls.data['pick']
        for d in idle:
            ys, xs = np.nonzero(ls.cells[(d, 'idle')][..., 3] > 127)
            left, right, top = (pivot[0] - xs.min()) * s, (xs.max() + 1 - pivot[0]) * s, (pivot[1] - ys.min()) * s
            if max(left, right) > pw / 2 + 1.0 or top > ph + 1.0:
                _add(report, 'warning', 'F11', 'the idle silhouette (half width %.1f, height %.1f) leaves the pick rectangle (%g x %g)' % (max(left, right), top, pw, ph), '%s/idle' % d)

    n_err = sum(len(c['errors']) for c in report['cells'].values()) + len(report['set']['errors'])
    n_warn = sum(len(c['warnings']) for c in report['cells'].values()) + len(report['set']['warnings'])
    report['summary'] = {'errors': n_err, 'warnings': n_warn, 'cells': len(M)}
    return report


def validate_path(path, kind=None):
    """set.json / master.json -> report. A structurally invalid set (or a missing / broken atlas) gives a report with set errors only."""
    from pathlib import Path
    path = Path(path)
    kind = kind or setformat.kind_of(path)
    data = read_json(path)
    issues = setformat.validate_set(data, kind)
    if not any(i['level'] == 'error' for i in issues):
        issues += setformat.validate_files(data, path.parent, kind)
    if any(i['level'] == 'error' for i in issues):
        report = {'id': data.get('id') if isinstance(data, dict) else None, 'kind': kind, 'path': str(path), 'set': {'errors': [], 'warnings': []}, 'cells': {},
                  'thresholds': _thresholds_json()}
        for i in issues:
            report['set']['errors' if i['level'] == 'error' else 'warnings'].append(i)
        report['summary'] = {'errors': len(report['set']['errors']), 'warnings': len(report['set']['warnings']), 'cells': 0}
        return report
    return validate_loaded(setformat.load_set(path, kind))


def all_issues(report):
    """Every issue of a report as (where, issue), errors first."""
    out = [(i['where'], i) for i in report['set']['errors']]
    out += [(n, i) for n, c in report['cells'].items() for i in c['errors']]
    out += [(i['where'], i) for i in report['set']['warnings']]
    out += [(n, i) for n, c in report['cells'].items() for i in c['warnings']]
    return out
