"""Raw generation -> keyed, split, registered work files.

* `ingest_poses`: one pose sheet (2x2, facing right: idle, walk, windup, strike) -> a registered 1-row sheet at master resolution (`work/<id>/E.png` + `.json`; a further
  sheet of the same direction goes to `<DIR>.<sheet>.png` with `--sheet`, and `assemble --poses` takes the poses from the sheets it names).

It accepts a sheet on a flat key colour (keyed here) or an already cut-out RGBA sheet (e.g. the RpgGodot hero sheets: own alpha is used).
"""
import re
from pathlib import Path

import numpy as np
from PIL import Image

from . import metrics
from .keyer import key_or_alpha, residual_key_px
from .register import RegisterConfig, register_direction
from .split import figure_crop, split_figures
from .util import GRID_POSES, SpriteError, read_json, read_jsonl, read_rgba, save_png, sha256_file, write_json

SPREAD_WARN = 18.0              # border spread above which the background is "not flat" (RpgGodot)
RESIDUAL_WARN = 400             # key-coloured pixels left in a sheet (RpgGodot)
EDGE = 6                        # a figure this close to the sheet edge may be cropped


def _load(raw, min_size):
    img = raw if isinstance(raw, Image.Image) else Image.open(raw)
    if img.width < min_size or img.height < min_size:
        raise SpriteError('the raw image must be at least %d px on both sides (it is %dx%d)' % (min_size, img.width, img.height))
    return img


def _sheet_warnings(rgba, bg, spread, masks, mode):
    warnings = []
    if mode == 'key' and spread > SPREAD_WARN:
        warnings.append('the background is not flat (border spread %.1f)' % spread)
    h, w = rgba.shape[:2]
    for name, m in masks.items():
        ys, xs = np.nonzero(m)
        if xs.min() < EDGE or ys.min() < EDGE or xs.max() > w - 1 - EDGE or ys.max() > h - 1 - EDGE:
            warnings.append('the %s figure touches the edge of the sheet (it may be cropped)' % name)
    return warnings


def ingest_poses(raw, direction, grid=(3, 2), poses=None, cfg=None, despill_all=False, key=None, min_size=512):
    """One pose sheet -> (cells {pose: uint8 RGBA}, info). [param grid] (cols, rows); [param poses] names in row-major order (default by grid)."""
    cfg = cfg or RegisterConfig()
    img = _load(raw, min_size)
    poses = list(poses) if poses else GRID_POSES.get(tuple(grid))
    if not poses:
        raise SpriteError('no default pose names for a %dx%d grid: pass --poses' % tuple(grid))
    if len(poses) != grid[0] * grid[1]:
        raise SpriteError('%d pose names for a %dx%d grid' % (len(poses), grid[0], grid[1]))
    rgba, bg, spread, mode = key_or_alpha(img, despill_all, key)
    masks, split_warnings = split_figures(rgba[..., 3] / 255.0, grid[0], grid[1], poses)
    figs = {p: figure_crop(rgba, masks[p])[0] for p in poses}
    raw_k = metrics.rule_k(img.height / grid[1])
    cells, info = register_direction(figs, cfg, raw_k)
    warnings = _sheet_warnings(rgba, bg, spread, masks, mode) + split_warnings + info['warnings']
    resid = 0
    if bg is not None:
        resid = sum(residual_key_px(c, bg) for c in cells.values())
        if resid > RESIDUAL_WARN:
            warnings.append('%d pixels of the key colour are left in the figures (a pink / purple costume part, or key spill: look at the sheet)' % resid)
    if despill_all:
        warnings.append('despill-all was used: any legitimately key-coloured (pink / purple) pixel of the figure was removed')
    info.update({'direction': direction, 'pose_names': poses, 'grid': list(grid), 'mode': mode, 'key': [int(round(v)) for v in bg] if bg is not None else None,
                 'spread': round(spread, 2), 'raw_size': [img.width, img.height], 'raw_cell_h': img.height / grid[1], 'residual_key_px': int(resid),
                 'warnings': warnings})
    return cells, info


# ----------------------------------------------------------------------------------------------------------------------------------- work files
SHEET_RE = re.compile(r'^[a-z][a-z0-9_]{0,30}$')


def check_sheet(sheet):
    """A sheet name ('' = the direction's main sheet): lower-case letters, digits, underscore (it becomes part of a file name)."""
    if sheet and not SHEET_RE.fullmatch(sheet):
        raise SpriteError('sheet name %r must match ^[a-z][a-z0-9_]{0,30}$' % sheet)
    return sheet or ''


def work_paths(work_dir, direction, sheet=''):
    """(png, json) of a registered direction sheet: work/<id>/<DIR>.png for the main sheet, work/<id>/<DIR>.<sheet>.png for a further one
    (the poses of one direction may come from several raw sheets: `ingest poses --sheet walk`, `assemble --poses idle=walk,...`)."""
    d = Path(work_dir)
    stem = direction + ('.' + check_sheet(sheet) if sheet else '')
    return d / ('%s.png' % stem), d / ('%s.json' % stem)


def write_direction(work_dir, direction, cells, info, sheet=''):
    """Registered 1-row sheet: columns = poses in sheet order."""
    png, js = work_paths(work_dir, direction, sheet)
    names = info['pose_names']
    atlas = np.concatenate([cells[p] for p in names], axis=1)
    save_png(png, atlas)
    write_json(js, dict(info, sheet=sheet) if sheet else info)
    return png, js


def load_direction(work_dir, direction, sheet=''):
    """(cells {pose: uint8 RGBA}, info) of an ingested direction (or of its further sheet [param sheet])."""
    png, js = work_paths(work_dir, direction, sheet)
    if not js.is_file() or not png.is_file():
        raise SpriteError('direction %s%s is not ingested in %s (run: ingest poses --direction %s%s ...)' %
                          (direction, ' sheet %s' % sheet if sheet else '', work_dir, direction, ' --sheet %s' % sheet if sheet else ''))
    info = read_json(js)
    atlas = read_rgba(png)
    cw, ch = info['cell']
    names = info['pose_names']
    if atlas.shape[1] != cw * len(names) or atlas.shape[0] != ch:
        raise SpriteError('%s does not match its json (%s vs cell %s x %d poses)' % (png, atlas.shape[:2], info['cell'], len(names)))
    return {p: atlas[:, i * cw:(i + 1) * cw].copy() for i, p in enumerate(names)}, info


def generation_of(raw_path, raw_dir):
    """What the generation log knows about a raw file (matched by sha256): {label, model, quality, prompt_sha, cost}; None for a foreign file."""
    entries = read_jsonl(Path(raw_dir) / 'log.jsonl')
    if not entries:
        return None
    digest = sha256_file(raw_path)
    for e in entries:
        if e.get('out_sha256') == digest:
            return {k: e.get(k) for k in ('label', 'model', 'quality', 'prompt_sha', 'est_cost_usd', 'generator') if e.get(k) is not None}
    return None
