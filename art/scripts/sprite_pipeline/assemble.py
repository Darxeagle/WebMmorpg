"""Per-direction registered sheets (`work/<id>/<DIR>.png`) -> the MASTER: `art/sprites/masters/<id>/master.png` + `master.json`.

The master is the shipped schema at k x the resolution (cell = k x shipped cell, scale = 1/k, default k = 6: cell [768, 672], figure 432 px). Directions
may have been registered in cells of different size (a direction whose lunge made the cell grow): they are re-padded to the largest cell around the
pivot, nothing is rescaled. Rows are the stored directions (a character has ONE: E, facing right; W is its client-side mirror), columns the poses; a master is never edited by hand.

The poses of one direction may come from SEVERAL registered sheets (`<DIR>.png`, `<DIR>.<sheet>.png`): a pose spec (`parse_pose_spec`, the `--poses` of the
CLI) names the columns and says which sheet each cell is cut from, e.g. `idle=walk,contact_a=walk,windup,strike,hit` (windup / strike / hit from the main
sheet), `E:idle=turn` (one direction's idle from another sheet) and `N:contact_a=walk/contact_b` (one direction's column cut from ANOTHER cell of the sheet:
the generator drew that direction's two walk contacts with the legs the other way round from the other directions, so its cells swap names). Every sheet was registered on its OWN idle figure (head top to feet = figure height),
so cells of different sheets of one direction share one scale as long as the generator drew the same figure in both.

A source may end in `@flip` (`N:windup=@flip`, `pose=sheet/other@flip`): the cell is mirrored left-right about the pivot (pivot.x is the cell centre, so the feet stay put). Used when the generator
drew one pose with the weapon in the wrong hand for that view (a pose drawn with the weapon in the wrong hand); the unflipped cell stays in work/ and the record says `+flip`.
"""
import shutil
import statistics
from pathlib import Path

import numpy as np

from . import metrics, setformat
from .ingest import check_sheet, load_direction
from .register import RegisterConfig
from .util import MIRRORS_DEFAULT, POSE_ORDER, STORED_DEFAULT, SpriteError, drop_nones, rel, save_png, write_json


FLIP = '@flip'


def ordered_poses(common):
    """Canonical order first (idle, idle_b, step_a, step_b, contact_a ... passing_b, windup, strike, hit), unknown extras after, alphabetically."""
    return [p for p in POSE_ORDER if p in common] + sorted(p for p in common if p not in POSE_ORDER)


def parse_pose_spec(text, stored):
    """A pose spec -> (poses, pose_sheets). [param text] is a comma list of tokens, in column order:
        pose                  the pose from the direction's main sheet (work/<id>/<DIR>.png)
        pose=sheet            the pose from the further sheet <DIR>.<sheet>.png (every stored direction)
        pose=sheet/other      the column `pose` is cut from the cell named `other` of that sheet (`pose=/other`: of the main sheet): a relabel
        DIR:pose=sheet        an override for ONE stored direction (the pose must also be named by a plain token; `DIR:pose` alone = the main sheet)
    pose_sheets = {(direction, pose): 'sheet' or 'sheet/other'} for every stored direction and every pose ('' = the main sheet). Raises SpriteError for a repeated
    pose, an override of a pose or a direction that is not in the spec, or a bad sheet or pose name."""
    poses, sheets, overrides = [], {}, {}
    for tok in [t.strip() for t in (text or '').split(',') if t.strip()]:
        head, _, sheet = tok.partition('=')
        direction, colon, pose = head.rpartition(':')
        pose = pose.strip()
        if not pose:
            raise SpriteError('empty pose name in the pose spec token %r' % tok)
        sheet = sheet.strip()
        flip = sheet.endswith(FLIP)
        if flip:
            sheet = sheet[:-len(FLIP)]
        sheet, slash, other = sheet.partition('/')
        sheet = check_sheet(sheet)
        if slash:
            if not other.strip():
                raise SpriteError('empty cell name after "/" in the pose spec token %r' % tok)
            sheet = '%s/%s' % (sheet, other.strip())
        if flip:
            sheet += FLIP
        if colon:
            if direction not in stored:
                raise SpriteError('pose spec token %r names direction %r, which is not stored (%s)' % (tok, direction, ', '.join(stored)))
            overrides[(direction, pose)] = sheet
        else:
            if pose in sheets:
                raise SpriteError('pose %r appears twice in the pose spec' % pose)
            poses.append(pose)
            sheets[pose] = sheet
    for (d, p) in overrides:
        if p not in sheets:
            raise SpriteError('pose spec override %s:%s: %r is not one of the poses (%s)' % (d, p, p, ', '.join(poses)))
    return poses, {(d, p): overrides.get((d, p), sheets[p]) for d in stored for p in poses}


def _repad(cell, old_pivot_y, new_size, new_pivot_y):
    nw, nh = new_size
    h, w = cell.shape[:2]
    if (nw - w) % 2:
        raise SpriteError('cell widths %d and %d differ by an odd number: they cannot share a pivot' % (w, nw))
    ox, oy = (nw - w) // 2, new_pivot_y - old_pivot_y
    out = np.zeros((nh, nw, 4), np.uint8)
    out[oy:oy + h, ox:ox + w] = cell
    return out


def split_source(value, pose):
    """'sheet' -> (sheet, pose); 'sheet/other' -> (sheet, other): which registered sheet a column is cut from and under which name it is stored there (a trailing '@flip' is ignored here)."""
    sheet, _, other = (value or '').removesuffix(FLIP).partition('/')
    return sheet, other or pose


def is_flipped(value):
    """True when a pose-spec source ends in '@flip': the cell is mirrored left-right when it is assembled."""
    return (value or '').endswith(FLIP)


def _sheet_label(key):
    return '%s%s' % (key[0], ' sheet %s' % key[1] if key[1] else '')


def assemble(work_dir, set_id, out_dir, stored=None, poses=None, mirror=None, provenance_from=None, generator=None, quality=None, pose_sheets=None, clips=None, motion=None, source=None, archetype=None):
    """Build master.png / master.json in [param out_dir]. Returns the report dict (also holds the master.json data under 'set').
    [param pose_sheets] {(direction, pose): sheet name} says which registered sheet a cell is cut from ('' or missing = the main sheet `<DIR>.png`; see
    parse_pose_spec); [param clips] {name: clip} overrides the default clips of the set (setformat.default_clips) by name; [param motion] the set's `motion` dict (default
    setformat.DEFAULT_MOTION: the idle bob and the walking hop; add walk_sway_deg for the walking rock); [param source] a sentence for `meta.source` (where the art came from),
    [param archetype] the id of the archetype the character was drawn from (`meta.archetype`). Defaults: one stored row E, W mirrored from it (a character is one row of
    frames facing right; the client mirrors it for left)."""
    stored = list(stored or STORED_DEFAULT)
    mirror = dict(MIRRORS_DEFAULT if mirror is None else mirror)

    def source_of(d, p):
        return split_source((pose_sheets or {}).get((d, p), ''), p)

    def sheet_of(d, p):
        return source_of(d, p)[0]

    def flipped(d, p):
        return is_flipped((pose_sheets or {}).get((d, p), ''))

    needed = {d: sorted({sheet_of(d, p) for p in poses}) if poses else [''] for d in stored}
    loaded = {(d, sh): load_direction(work_dir, d, sh) for d in stored for sh in needed[d]}
    cfgs = {key: RegisterConfig.from_json(info['config']) for key, (_, info) in loaded.items()}
    first = (stored[0], needed[stored[0]][0])
    ref = cfgs[first]
    for key, c in cfgs.items():
        if (c.k, c.height, tuple(c.shipped_cell), c.shipped_pad) != (ref.k, ref.height, tuple(ref.shipped_cell), ref.shipped_pad):
            raise SpriteError('%s was registered with another config (k=%d figure=%d cell=%s) than %s (k=%d figure=%d cell=%s): re-ingest it' %
                              (_sheet_label(key), c.k, c.height, c.shipped_cell, _sheet_label(first), ref.k, ref.height, ref.shipped_cell))
    warnings = []
    if poses:
        missing = [(d, source_of(d, p)) for d in stored for p in poses if source_of(d, p)[1] not in loaded[(d, sheet_of(d, p))][0]]
        if missing:
            raise SpriteError('missing poses: %s' % ', '.join('%s/%s%s' % (d, src, ' (sheet %s)' % sh if sh else '') for d, (sh, src) in missing))
        poses = list(poses)
    else:
        common = set.intersection(*[set(loaded[(d, '')][0]) for d in stored])
        poses = ordered_poses(common)
        dropped = sorted(set().union(*[set(loaded[(d, '')][0]) for d in stored]) - common)
        if dropped:
            warnings.append('poses not present in every direction were left out: %s' % ', '.join(dropped))
    if 'idle' not in poses:
        raise SpriteError('the idle pose is required (poses: %s)' % poses)

    k = ref.k
    used = {key: loaded[key] for d in stored for key in ((d, sh) for sh in needed[d])}
    pads = {key: info['cell'][1] - info['pivot'][1] for key, (_, info) in used.items()}
    pad = max(pads.values())
    top = max(info['pivot'][1] for _, info in used.values())
    cw = max(info['cell'][0] for _, info in used.values())
    ch = -(-(top + pad) // ref.quantum) * ref.quantum
    cell, pivot = (cw, ch), (cw // 2, ch - pad)
    if cell != tuple(ref.cell):
        warnings.append('the master cell is %dx%d, not the default %dx%d: a direction needed more room (the shipped cell becomes %dx%d)' %
                        (cw, ch, ref.cell[0], ref.cell[1], cw // k, ch // k))

    rows, idle_cells = [], {}
    for d in stored:
        row = []
        for p in poses:
            cells, info = loaded[(d, sheet_of(d, p))]
            c = _repad(cells[source_of(d, p)[1]], info['pivot'][1], cell, pivot[1])
            row.append(np.ascontiguousarray(c[:, ::-1]) if flipped(d, p) else c)            # pivot.x is the cell centre: a left-right flip keeps the feet where they are
        rows.append(np.concatenate(row, axis=1))
        idle_cells[d] = row[poses.index('idle')]
    atlas = np.concatenate(rows, axis=0)

    # per-direction correction: how big the generator drew the idle figure (fraction of its cell) relative to the other directions
    idle_info = {d: loaded[(d, sheet_of(d, 'idle'))][1] for d in stored}
    rel_size = {d: info['idle_h_raw'] / info['raw_cell_h'] for d, info in idle_info.items()}
    med = statistics.median(rel_size.values())
    registration = {}
    for d, info in idle_info.items():
        corr = med / rel_size[d]
        registration[d] = {'scale': info['scale'], 'idle_h_raw': info['idle_h_raw'], 'correction': round(corr, 4), 'grown': info['grown'],
                           'source': info.get('source'), 'generation': info.get('generation'), 'warnings': info.get('warnings', [])}
        if needed[d] != [''] or any((pose_sheets or {}).get((d, p), '') for p in poses):          # cells cut from further sheets, relabelled or flipped: say where each one came from
            registration[d]['pose_sheets'] = {p: '%s/%s%s' % (sheet_of(d, p) or 'main', source_of(d, p)[1], '+flip' if flipped(d, p) else '') for p in poses}
        if needed[d] != ['']:
            registration[d]['sheets'] = {(sh or 'main'): {'scale': loaded[(d, sh)][1]['scale'], 'idle_h_raw': loaded[(d, sh)][1]['idle_h_raw'],
                                                          'source': loaded[(d, sh)][1].get('source'), 'generation': loaded[(d, sh)][1].get('generation'),
                                                          'warnings': loaded[(d, sh)][1].get('warnings', [])} for sh in needed[d]}
        if abs(corr - 1) > 0.05:
            warnings.append('direction %s was drawn %+.0f%% off the median figure size and was rescaled by that much to equalise the idle height' % (d, 100 * (corr - 1)))
    heights = {d: metrics.figure_metrics(idle_cells[d][..., 3] / 255.0, metrics.rule_k(ch))['height'] for d in stored}

    geometry = setformat.compute_geometry(idle_cells, pivot, 1.0 / k)
    gens = sorted({(i.get('generation') or {}).get('model') for _, i in used.values()} - {None})
    quals = sorted({(i.get('generation') or {}).get('quality') for _, i in used.values()} - {None})
    keys = [info['key'] for _, info in used.values() if info.get('key')]
    meta = {'k': k, 'figure_height': ref.height, 'generator': generator or ('+'.join(gens) if gens else 'external'),
            'quality': quality or ('+'.join(quals) if quals else 'unknown'), 'registration': drop_nones(registration)}
    if keys:
        meta['key'] = keys[0]
    if source:
        meta['source'] = source
    if archetype:
        meta['archetype'] = archetype
    out_dir = Path(out_dir)
    png = save_png(out_dir / 'master.png', atlas)
    data = setformat.build_set(set_id, 1.0 / k, cell, pivot, geometry, stored, {s: t for s, t in mirror.items() if t in stored}, 'master.png', poses,
                               sheet_size=[atlas.shape[1], atlas.shape[0]], clips=dict(setformat.default_clips(poses), **(clips or {})), motion=motion, meta=meta)
    write_json(out_dir / 'master.json', data)
    if provenance_from and Path(provenance_from).is_dir():
        _copy_provenance(provenance_from, out_dir / 'gen')
    return {'id': set_id, 'master': rel(out_dir / 'master.json'), 'cell': list(cell), 'pivot': list(pivot), 'k': k, 'poses': poses, 'stored': stored,
            'idle_heights': heights, 'png_bytes': len(png), 'warnings': warnings, 'set': data}


def _copy_provenance(raw_dir, dest):
    """The generation log and the prompts (small text, tracked next to the master); the raw PNGs and responses stay out of git."""
    raw_dir = Path(raw_dir)
    dest = Path(dest)
    if (raw_dir / 'log.jsonl').is_file():
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(raw_dir / 'log.jsonl', dest / 'log.jsonl')
    if (raw_dir / 'prompts').is_dir():
        (dest / 'prompts').mkdir(parents=True, exist_ok=True)
        for p in sorted((raw_dir / 'prompts').glob('*.txt')):
            shutil.copyfile(p, dest / 'prompts' / p.name)
