"""Tell the figures of one generated sheet apart by their silhouettes, not by slicing.

Generalised from RpgGodot tools/sheet_gen/process_sheet.py `split_poses` (fixed 2x2 -> any cols x rows grid with an expected figure count).
Parts of the silhouette that touch (within a few px) belong together, so a coat tail or a lunging weapon may cross a cell border; each group
goes to the grid cell its centre of mass lies in, tiny bits (a spark, a loose strand) to the nearest big group.

New compared to the source: the sheet is checked against the EXPECTED figure count, and when two figures touch (one blob covers two cells) there
is a rescue: first a tighter merge distance, then a cut along the grid lines (reported as a warning, never silent).
"""
import numpy as np
from scipy import ndimage

from .util import SpriteError


class SplitError(SpriteError):
    """The sheet does not hold the expected figures (a missing figure, a cell with nothing in it ...)."""


def grid_names(cols, rows, names=None):
    names = list(names) if names else ['f%d' % i for i in range(cols * rows)]
    if len(names) != cols * rows:
        raise SplitError('%d names for a %dx%d grid' % (len(names), cols, rows))
    return names


OCCUPIED = 0.3                  # a cell holds a figure when its biggest part is at least this fraction of the median biggest part over the cells


def default_merge(h, w):
    """Dilation iterations that glue parts of one figure together: 6 px on a ~1400 px sheet (RpgGodot's value), scaled with the sheet."""
    return max(2, round(6 * max(h, w) / 1408))


def _components(alpha, solid, merge):
    lab, n = ndimage.label(ndimage.binary_dilation(solid, iterations=merge)) if merge > 0 else ndimage.label(solid)
    objs = ndimage.find_objects(lab)
    comps = []
    for i in range(1, n + 1):
        sl = objs[i - 1]
        if sl is None:
            continue
        sub = lab[sl] == i
        s = sub & solid[sl]
        area = int(s.sum())
        if area == 0:
            continue
        ys, xs = np.nonzero(s)
        comps.append({'id': i, 'sl': sl, 'area': area, 'cx': float(xs.mean() + sl[1].start), 'cy': float(ys.mean() + sl[0].start)})
    return lab, comps


def _cell_of(cx, cy, w, h, cols, rows):
    return min(rows - 1, max(0, int(cy * rows / h))) * cols + min(cols - 1, max(0, int(cx * cols / w)))


def _assign(alpha, solid, lab, comps, cols, rows, names, big_frac):
    """{name: [component dicts]} for the big components by centre of mass; small ones are returned separately."""
    h, w = alpha.shape
    big = max(c['area'] for c in comps)
    owned = {n: [] for n in names}
    small = []
    for c in comps:
        if c['area'] >= big_frac * big:
            owned[names[_cell_of(c['cx'], c['cy'], w, h, cols, rows)]].append(c)
        else:
            small.append(c)
    return owned, small


def _missing(owned, names, cut_areas=None):
    """Cells without a figure. A cell whose biggest part is a small fraction of the typical figure (a shattered head, a lone weapon tip) counts as empty:
    that is what a blob that swallowed its neighbour looks like."""
    best = {n: max([c['area'] for c in owned[n]] + [(cut_areas or {}).get(n, 0)]) for n in names}
    typical = float(np.median([v for v in best.values() if v > 0] or [0]))
    return [n for n in names if best[n] == 0 or best[n] < OCCUPIED * typical]


def _cell_shares(lab, comp, solid, w, h, cols, rows):
    """{cell index: share of the component's solid pixels that lie in that grid cell}."""
    sl = comp['sl']
    ys, xs = np.nonzero((lab[sl] == comp['id']) & solid[sl])
    ys, xs = ys + sl[0].start, xs + sl[1].start
    cell = np.minimum(rows - 1, (ys * rows) // h) * cols + np.minimum(cols - 1, (xs * cols) // w)
    cnt = np.bincount(cell, minlength=cols * rows)
    return {int(i): float(c) / cnt.sum() for i, c in enumerate(cnt) if c}


def split_figures(alpha, cols, rows, names=None, *, merge=None, big_frac=0.08, rescue_share=0.25):
    """[param alpha] float 0..1 alpha of the whole sheet. Returns (masks, warnings): masks = {name: bool mask of that figure, soft edge included},
    names in row-major order of the grid. Raises SplitError when a cell ends up without a figure."""
    names = grid_names(cols, rows, names)
    h, w = alpha.shape
    solid = alpha > 0.5
    if not solid.any():
        raise SplitError('no figure at all')
    warnings = []
    merge = default_merge(h, w) if merge is None else merge
    lab, comps = _components(alpha, solid, merge)
    owned, small = _assign(alpha, solid, lab, comps, cols, rows, names, big_frac)
    missing = _missing(owned, names)
    cut_cells = {}              # name -> parts of a component cut along the grid lines
    if missing:
        # rescue 1: the figures were glued together by the merge distance -> tighter merge
        for tight in (1, 0):
            if tight >= merge:
                continue
            lab2, comps2 = _components(alpha, solid, tight)
            owned2, small2 = _assign(alpha, solid, lab2, comps2, cols, rows, names, big_frac)
            if not _missing(owned2, names):
                lab, comps, owned, small, missing = lab2, comps2, owned2, small2, []
                warnings.append('figures were closer than %d px: split with a merge distance of %d px' % (2 * merge, 2 * tight))
                break
    if missing:
        # rescue 2: one blob covers several cells -> cut it along the grid lines (every cell that holds a real share of it)
        biggest = max(x['area'] for x in comps)
        for c in list(comps):
            if c['area'] < big_frac * biggest:
                continue
            shares = _cell_shares(lab, c, solid, w, h, cols, rows)
            real = [i for i, s in shares.items() if s >= rescue_share]
            if len(real) >= 2:
                comp_mask = (lab == c['id']) & (alpha > 0)
                yy, xx = np.mgrid[0:h, 0:w]
                cell_idx = np.minimum(rows - 1, (yy * rows) // h) * cols + np.minimum(cols - 1, (xx * cols) // w)
                for i in shares:
                    part = comp_mask & (cell_idx == i)
                    if part.any():
                        cut_cells.setdefault(names[i], []).append(part)
                for n in names:
                    if n in cut_cells:
                        owned[n] = [x for x in owned[n] if x is not c]
                warnings.append('touching figures were cut along the grid lines (cells %s): check the contact sheet' % ', '.join(names[i] for i in real))
                comps = [x for x in comps if x is not c]
                small = [x for x in small if x is not c]
        missing = _missing(owned, names, {n: int(sum((p & solid).sum() for p in parts)) for n, parts in cut_cells.items()})
    if missing:
        found = cols * rows - len(missing)
        raise SplitError('expected %d figures, found %d: no figure in cell(s) %s' % (cols * rows, found, ', '.join(missing)))
    masks = {n: np.zeros((h, w), bool) for n in names}
    anchors = {n: np.zeros((h, w), bool) for n in names}
    soft = alpha > 0
    for n in names:
        if len(owned[n]) > 1:
            warnings.append('cell %s holds %d separate parts' % (n, len(owned[n])))
        for c in owned[n]:
            m = (lab[c['sl']] == c['id']) & soft[c['sl']]
            masks[n][c['sl']] |= m
            anchors[n][c['sl']] |= m & solid[c['sl']]
        for part in cut_cells.get(n, []):
            masks[n] |= part
            anchors[n] |= part & solid
    if small:
        any_anchor = np.zeros((h, w), bool)
        owner = np.zeros((h, w), np.int32)
        for i, n in enumerate(names):
            any_anchor |= anchors[n]
            owner[anchors[n]] = i + 1
        idx = ndimage.distance_transform_edt(~any_anchor, return_distances=False, return_indices=True)
        for c in small:
            o = int(owner[idx[0][int(c['cy']), int(c['cx'])], idx[1][int(c['cy']), int(c['cx'])]])
            if o:
                sl = c['sl']
                masks[names[o - 1]][sl] |= (lab[sl] == c['id']) & soft[sl]
    return masks, warnings


def figure_crop(rgba, mask, pad=4):
    """(crop of the figure with alpha masked to the figure, (x0, y0)) from a float RGBA sheet and the figure's boolean mask."""
    h, w = mask.shape
    ys, xs = np.nonzero(mask)
    x0, x1, y0, y1 = max(xs.min() - pad, 0), min(xs.max() + pad + 1, w), max(ys.min() - pad, 0), min(ys.max() + pad + 1, h)
    fig = rgba[y0:y1, x0:x1].copy()
    fig[:, :, 3] *= mask[y0:y1, x0:x1]
    return fig, (int(x0), int(y0))
