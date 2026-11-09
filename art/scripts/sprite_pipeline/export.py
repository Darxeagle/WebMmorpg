"""MASTER -> shipped set: `shared/sprites/<id>/set.json` + `<id>.<sha8>.png` (content-hashed name).

The shipped atlas is a pure deterministic resize of the master: every cell is downscaled by k (alpha-aware Lanczos: Pillow resizes RGBA premultiplied),
the RGB under (almost) invisible pixels is re-bled from the nearest solid pixel (no dark fringe under mip-mapping), the outer ripple of the resize is
cleared so the transparent border really is transparent. Same master -> same bytes -> same hash.
"""
import re
from pathlib import Path

import numpy as np
from PIL import Image

from . import setformat
from .util import SpriteError, png_bytes, rel, sha256_bytes, write_json

BORDER_CLEAN = 4                # px of every shipped cell whose alpha ripple (<= RIPPLE) is zeroed
RIPPLE = 8


def downscale_cell(cell, k):
    """uint8 RGBA master cell -> uint8 RGBA shipped cell (Lanczos by k, RGB re-bled, border ripple cleared)."""
    h, w = cell.shape[:2]
    if h % k or w % k:
        raise SpriteError('master cell %dx%d is not divisible by k=%d' % (w, h, k))
    small = np.asarray(Image.fromarray(np.ascontiguousarray(cell), 'RGBA').resize((w // k, h // k), Image.LANCZOS)).copy()
    a = small[..., 3]
    ring = np.zeros(a.shape, bool)
    b = BORDER_CLEAN
    ring[:b], ring[-b:], ring[:, :b], ring[:, -b:] = True, True, True, True
    small[ring & (a <= RIPPLE)] = 0
    return setformat.bleed_rgb(small)


def export_set(master_json, out_dir, prune=False, bundle_to=None, master_ref=None):
    """Write the shipped set of a master into [param out_dir]/<id>/ (and copy the two files into [param bundle_to] if given). [param master_ref] overrides the master path recorded in meta. Returns a dict with
    the paths, the set.json data and the PNG hash. Raises SpriteError for a master that cannot be exported (k not an integer ...)."""
    ms = setformat.load_set(master_json, 'master')
    data = ms.data
    k = int(round(1.0 / ms.scale))
    if abs(1.0 / ms.scale - k) > 1e-6 or k < 1:
        raise SpriteError('the master scale %r is not 1/k' % ms.scale)
    cw, ch = ms.cell
    if cw % k or ch % k or (cw // k) % 16 or (ch // k) % 16:
        raise SpriteError('master cell %dx%d / k=%d gives a shipped cell %sx%s that is not a multiple of 16' % (cw, ch, k, cw / k, ch / k))
    cell = (cw // k, ch // k)
    pivot = (ms.pivot[0] // k, ms.pivot[1] // k)
    if ms.pivot[0] % k or ms.pivot[1] % k:
        raise SpriteError('master pivot %s is not a multiple of k=%d' % (list(ms.pivot), k))
    poses, stored = data['sheets'][0]['poses'], ms.stored
    rows = []
    small = {}
    for d in stored:
        row = [downscale_cell(ms.cells[(d, p)], k) for p in poses]
        small[d] = row
        rows.append(np.concatenate(row, axis=1))
    atlas = np.concatenate(rows, axis=0)
    png = png_bytes(atlas)
    sha8 = sha256_bytes(png)[:8]
    set_id = data['id']
    fname = '%s.%s.png' % (set_id, sha8)
    geometry = setformat.compute_geometry({d: small[d][poses.index('idle')] for d in stored}, pivot, 1.0)
    master_png = Path(master_json).parent / data['sheets'][0]['file']
    meta = {'master': master_ref or rel(master_json), 'master_sha256': sha256_bytes(master_png.read_bytes()), 'k': k,
            'generator': data['meta'].get('generator', 'unknown'), 'quality': data['meta'].get('quality', 'unknown')}
    for key in ('source', 'archetype'):                                                       # where the art came from travels to the shipped set
        if data['meta'].get(key):
            meta[key] = data['meta'][key]
    shipped = setformat.build_set(set_id, 1.0, cell, pivot, geometry, stored, ms.mirror, fname, poses, sheet_size=[atlas.shape[1], atlas.shape[0]],
                                  clips=data.get('clips'), skills=data.get('skills'), motion=data.get('motion'), meta=meta)
    out = Path(out_dir) / set_id
    out.mkdir(parents=True, exist_ok=True)
    (out / fname).write_bytes(png)
    write_json(out / 'set.json', shipped)
    if prune:
        for p in out.glob('*.png'):
            if p.name != fname and re.match(r'^%s\.[0-9a-f]{8}\.png$' % re.escape(set_id), p.name):
                p.unlink()
    bundled = []
    if bundle_to:
        b = Path(bundle_to)
        b.mkdir(parents=True, exist_ok=True)
        for name in (fname, 'set.json'):
            (b / name).write_bytes((out / name).read_bytes())
            bundled.append(str(b / name))
    return {'id': set_id, 'dir': out, 'set_json': out / 'set.json', 'atlas': out / fname, 'sha8': sha8, 'bytes': len(png), 'cell': list(cell),
            'pivot': list(pivot), 'set': shipped, 'bundled': bundled}
