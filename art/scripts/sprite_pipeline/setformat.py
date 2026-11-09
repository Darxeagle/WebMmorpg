"""Sprite set format 1: build set.json and VALIDATE it. The one place that knows the contract in README.md ("The format rules R1-R10") and clientGodot/docs/sprites.md
(also used by `validate`). The client enforces the same rules in its own parser (GDScript SpriteSetDef); a change here needs the lead's approval.

`validate_set(data, kind)` checks the JSON alone against the rule list R1-R10 of the contract (the ERRORS are exactly those rules, each message starts with its
rule id: `R4: pivot.x must be ...`; the warnings are pipeline advisories with F codes), `validate_files(data, base, kind)` the PNG files it names, `load_set(path)`
gives the cut-up cells for the pixel checks of validate.py. kind = 'shipped' (shared/sprites/<id>/set.json) or 'master' (art/sprites/masters/<id>/master.json:
same schema at k x the resolution, scale = 1/k, no hash in the file name, and the only exception to the rules: the 2048 px sheet limit of R7 does not apply,
the client never loads a master).

Both validators run the shared cases in tests/fixtures/set_cases.json (see README): a change of a rule here is a change of that file and of the client.
"""
import math
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

from . import PIPELINE, FORMAT, metrics
from .util import DIRS8, WALK4, SpriteError, drop_nones, read_json, sha256_bytes, valid_id

KNOWN_CLIPS = ['idle', 'walk', 'run', 'attack', 'cast', 'hit', 'gather', 'death']
TOP_KEYS = {'format', 'id', 'scale', 'cell', 'pivot', 'pick', 'plate_height', 'footprint', 'face', 'sheets', 'clips', 'skills', 'motion', 'meta'}
CELL_MULTIPLE = 16                                  # R3: both cell sides
SHEET_MAX, SHEET_PREFER = 2048, 1024                # R7 (shipped sets); the preferred side is only a warning
DEFAULT_MOTION = {'idle_bob_px': 1.0, 'idle_bob_hz': 0.7, 'walk_bob_px': 3.0}
HASH_NAME = '^%s\\.[0-9a-f]{8}\\.png$'


# ----------------------------------------------------------------------------------------------------------------------------------- issues
def issue(level, code, message, where='set', **extra):
    d = {'level': level, 'code': code, 'where': where, 'message': message}
    d.update(extra)
    return d


def describe(i):
    """An issue as one line of text: the message, with its code in front unless the message already starts with it ('R4: ...')."""
    return i['message'] if i['message'].startswith(i['code'] + ':') else '%s %s' % (i['code'], i['message'])


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def is_intlike(v):
    """A JSON integer; an integral float is accepted too (the Godot client reads every JSON number as a float and does int())."""
    return is_num(v) and float(v).is_integer()


def _find_nulls(v, path='$'):
    if v is None:
        yield path
    elif isinstance(v, dict):
        for k, x in v.items():
            yield from _find_nulls(x, '%s.%s' % (path, k))
    elif isinstance(v, list):
        for i, x in enumerate(v):
            yield from _find_nulls(x, '%s[%d]' % (path, i))


# ----------------------------------------------------------------------------------------------------------------------------------- build
def default_clips(poses):
    """The clips a set with these poses can play (walk = contact_a, passing_a, contact_b, passing_b when the four walk poses exist, else step_a, idle, step_b,
    idle; else ONE drawn frame named `walk` (fps 1.2: the client adds the hop and the rock); attack = windup, strike; hit)."""
    clips = {'idle': {'frames': ['idle'], 'fps': 1, 'loop': True}}
    if all(p in poses for p in WALK4):
        clips['walk'] = {'frames': list(WALK4), 'fps': 8, 'loop': True, 'ref_speed': 55}
    elif 'step_a' in poses:
        frames = ['step_a', 'idle', 'step_b', 'idle'] if 'step_b' in poses else ['step_a', 'idle']
        clips['walk'] = {'frames': frames, 'fps': 8, 'loop': True, 'ref_speed': 55}
    elif 'walk' in poses:
        clips['walk'] = {'frames': ['walk'], 'fps': 1.2, 'loop': True, 'ref_speed': 55}
    if 'windup' in poses and 'strike' in poses:
        clips['attack'] = {'frames': ['windup', 'strike'], 'fps': 10, 'loop': False, 'strike': 1}
    if 'hit' in poses:
        clips['hit'] = {'frames': ['hit'], 'fps': 6, 'loop': False}
    return clips


def compute_geometry(idle_cells, pivot, scale):
    """pick / plate_height / footprint (world px) from the idle cells {direction: uint8 RGBA} of the stored directions.
    pick = union of the idle silhouettes, symmetric in x, y up from the feet; plate_height = highest head top (HeroSpriteSet rule, so a thin staff does
    not count); footprint = half the widest part of the figure just above the feet."""
    half = high = head = foot = 0.0
    for cell in idle_cells.values():
        a = np.asarray(cell)[..., 3]
        ys, xs = np.nonzero(a > 127)
        if len(ys) == 0:
            raise SpriteError('an idle cell is empty')
        half = max(half, pivot[0] - xs.min(), xs.max() + 1 - pivot[0])
        high = max(high, pivot[1] - ys.min())
        m = metrics.measure(a / 255.0, metrics.rule_k(a.shape[0]))
        head = max(head, pivot[1] - (m[0] if m else ys.min()))
        band = int(math.ceil(0.12 * (pivot[1] - ys.min())))
        by, bx = np.nonzero(a[max(0, pivot[1] - band):pivot[1] + 1] > 127)
        if len(bx):
            foot = max(foot, pivot[0] - bx.min(), bx.max() + 1 - pivot[0])
    w = 2 * int(math.ceil(half * scale))
    return {'pick': [-w // 2, 0, w, int(math.ceil(high * scale))], 'plate_height': int(round(head * scale)),
            'footprint': int(max(4, min(w // 2, math.ceil(foot * scale))))}


def build_set(set_id, scale, cell, pivot, geometry, stored, mirror, sheet_file, poses, sheet_size=None, clips=None, skills=None, motion=None, meta=None):
    """The set.json dict (plain Python values). [param geometry] = compute_geometry(...)."""
    size = list(sheet_size) if sheet_size else [len(poses) * cell[0], len(stored) * cell[1]]
    return {
        'format': FORMAT, 'id': set_id, 'scale': scale, 'cell': [int(cell[0]), int(cell[1])], 'pivot': [int(pivot[0]), int(pivot[1])],
        'pick': geometry['pick'], 'plate_height': geometry['plate_height'], 'footprint': geometry['footprint'],
        'face': {'stored': list(stored), 'mirror': dict(mirror)},
        'sheets': [{'file': sheet_file, 'size': [int(size[0]), int(size[1])], 'poses': list(poses)}],
        'clips': clips if clips is not None else default_clips(poses),
        'skills': skills if skills is not None else {'default': 'attack', 'class': {}, 'skill': {}},
        'motion': motion if motion is not None else dict(DEFAULT_MOTION),
        'meta': dict(meta or {}, pipeline=PIPELINE),
    }


# ----------------------------------------------------------------------------------------------------------------------------------- validate
def validate_set(data, kind='shipped'):
    """Issues (dicts: level error|warning, code, where, message) of a parsed set.json.

    Errors = exactly the rules R1-R10 of 20_set_format.md: code = the rule id, the message starts with it ('R4: pivot.x must be cell.x / 2 ...'). A missing
    required field is an error of the rule that covers it. Warnings = pipeline advisories the client does not care about (F02 unknown top-level key, F05 master
    scale not 1/k, F21 sheet side above the preferred 1024, F24 unknown clip name, F29 a skill names a clip the set lacks).
    R10 (no null anywhere) is judged on the document as parsed; every other rule on the document WITHOUT its nulls, which is what the client sees (it strips
    nulls before validating): a producer's null therefore costs one R10 error and is no further fault by itself."""
    out = []

    def err(rule, msg, **kw):
        out.append(issue('error', rule, '%s: %s' % (rule, msg), **kw))

    def warn(code, msg, **kw):
        out.append(issue('warning', code, msg, **kw))

    if not isinstance(data, dict):
        err('R1', 'a set is a JSON object with "format": %d (got %s)' % (FORMAT, type(data).__name__))
        return out
    for p in _find_nulls(data):
        err('R10', 'null at %s (a set contains no nulls; the client strips them, the pipeline refuses to write them)' % p)
    data = drop_nones(data)
    for k in data:
        if k not in TOP_KEYS:
            warn('F02', 'unknown top-level key %r (the client ignores it)' % k)

    # R1 format, id
    fmt = data.get('format')
    if not is_intlike(fmt) or int(fmt) != FORMAT:
        err('R1', 'format must be the integer %d (got %r)' % (FORMAT, fmt))
    if not valid_id(data.get('id')):
        err('R1', 'id must match ^[a-z][a-z0-9_]{2,40}$ (got %r)' % (data.get('id'),))

    # R2 scale
    scale = data.get('scale')
    if not is_num(scale) or scale <= 0:
        err('R2', 'scale must be a number > 0 (got %r)' % (scale,))
    elif kind == 'master' and abs(1.0 / scale - round(1.0 / scale)) > 1e-6:
        warn('F05', 'a master has scale = 1/k with k an integer (got %r)' % scale)

    # R3 cell
    cell = data.get('cell')
    cell_ok = isinstance(cell, list) and len(cell) == 2 and all(is_intlike(v) and v > 0 for v in cell)
    if not cell_ok:
        err('R3', 'cell must be [w, h] with integers > 0 (got %r)' % (cell,))
    else:
        for v, n in zip(cell, 'wh'):
            if int(v) % CELL_MULTIPLE:
                err('R3', 'cell %s = %d is not a multiple of %d' % (n, v, CELL_MULTIPLE))

    # R4 pivot
    pivot = data.get('pivot')
    if not (isinstance(pivot, list) and len(pivot) == 2 and all(is_intlike(v) for v in pivot)):
        err('R4', 'pivot must be [x, y] with integers (got %r)' % (pivot,))
    elif cell_ok:
        if float(pivot[0]) != cell[0] / 2:
            err('R4', 'pivot.x must be cell.x / 2 = %s (got %s): mirrored rows would jump' % (cell[0] / 2, pivot[0]))
        if not 0 <= pivot[1] < cell[1]:
            err('R4', 'pivot.y must satisfy 0 <= y < cell.y = %s (got %s)' % (cell[1], pivot[1]))

    # R5 pick
    pick = data.get('pick')
    if not (isinstance(pick, list) and len(pick) == 4 and all(is_num(v) for v in pick)):
        err('R5', 'pick must be [x, y, w, h] with numbers (got %r)' % (pick,))
    else:
        x, y, w, h = pick
        if w <= 0 or h <= 0:
            err('R5', 'pick w and h must be > 0 (got w=%s, h=%s)' % (w, h))
        if y != 0:
            err('R5', 'pick.y must be 0 (the feet): got %s' % y)
        if x != -w / 2:
            err('R5', 'pick must be symmetric in x: x = -w / 2 = %s (got x=%s)' % (-w / 2, x))

    # R6 face
    face = data.get('face')
    stored, named = [], set()
    if not isinstance(face, dict):
        err('R6', 'face must be an object {stored, mirror}')
    else:
        st = face.get('stored')
        if not (isinstance(st, list) and st):
            err('R6', 'face.stored must be a non-empty list of compass names')
        else:
            named = {s for s in st if isinstance(s, str) and s in DIRS8}
            bad = [s for s in st if not (isinstance(s, str) and s in DIRS8)]
            if bad:
                err('R6', 'unknown compass names in face.stored: %s (valid: %s)' % (bad, ' '.join(DIRS8)))
            elif len(named) != len(st):
                err('R6', 'face.stored lists a direction twice: %s' % st)
            else:
                stored = list(st)
        mi = face.get('mirror', {})
        if not isinstance(mi, dict):
            err('R6', 'face.mirror must be an object {sector: stored name}')
        else:
            for sector, target in mi.items():
                if sector not in DIRS8 or not (isinstance(target, str) and target in DIRS8):
                    err('R6', 'unknown compass name in face.mirror: %r -> %r' % (sector, target))
                elif sector in named:
                    err('R6', 'direction %s is both stored and mirrored' % sector)
                elif target not in named:
                    err('R6', 'face.mirror target %s (of %s) is not a stored direction' % (target, sector))

    # R7 sheets
    sheets = data.get('sheets')
    pose_where = {}
    if not (isinstance(sheets, list) and sheets):
        err('R7', 'sheets must be a non-empty list')
        sheets = []
    for i, sh in enumerate(sheets):
        w = 'sheets[%d]' % i
        if not isinstance(sh, dict):
            err('R7', '%s must be an object {file, size, poses}' % w, where=w)
            continue
        poses = sh.get('poses')
        if not (isinstance(poses, list) and poses and all(isinstance(p, str) for p in poses)):
            err('R7', '%s.poses must be a non-empty list of pose names (strings)' % w, where=w)
            poses = []
        for j, p in enumerate(poses):
            if p in pose_where:
                err('R7', 'pose name %r is used twice (sheet %d and %d): pose names are unique within the set' % (p, pose_where[p][0], i), where=w)
            else:
                pose_where[p] = (i, j)
        f = sh.get('file')
        if not isinstance(f, str) or not f or '/' in f or '\\' in f or '..' in f:
            err('R7', '%s.file must be a plain file name, without / \\ or .. (got %r)' % (w, f), where=w)
        size = sh.get('size')
        if not (isinstance(size, list) and len(size) == 2 and all(is_intlike(v) for v in size)):
            err('R7', '%s.size must be [w, h] with integers (got %r)' % (w, size), where=w)
            continue
        if cell_ok and poses and stored:
            want = [len(poses) * int(cell[0]), len(stored) * int(cell[1])]
            if [int(size[0]), int(size[1])] != want:
                err('R7', '%s.size %s must be [len(poses) * cell.x, len(stored) * cell.y] = %s' % (w, size, want), where=w)
        if kind == 'shipped' and max(size) > SHEET_MAX:
            err('R7', '%s.size %s: both sheet sides must be <= %d' % (w, size, SHEET_MAX), where=w)
        elif kind == 'shipped' and max(size) > SHEET_PREFER:
            warn('F21', '%s.size %s is above the preferred %d px side' % (w, size, SHEET_PREFER), where=w)

    # R8 clips
    clips = data.get('clips')
    if not isinstance(clips, dict):
        err('R8', 'clips must be an object that contains the idle clip')
    else:
        if 'idle' not in clips:
            err('R8', 'the idle clip is required')
        for name, c in clips.items():
            w = 'clips.%s' % name
            if name not in KNOWN_CLIPS:
                warn('F24', 'unknown clip name %r (known: %s)' % (name, ' '.join(KNOWN_CLIPS)), where=w)
            if not isinstance(c, dict):
                err('R8', '%s must be an object {frames, fps, loop}' % w, where=w)
                continue
            fr = c.get('frames')
            if not (isinstance(fr, list) and fr and all(isinstance(p, str) for p in fr)):
                err('R8', '%s.frames must be a non-empty list of pose names' % w, where=w)
                fr = []
            for p in fr:
                if p not in pose_where:
                    err('R8', '%s uses pose %r that is not in any sheet' % (w, p), where=w)
            if not (is_num(c.get('fps')) and c['fps'] > 0):
                err('R8', '%s.fps must be a number > 0 (got %r)' % (w, c.get('fps')), where=w)
            if not isinstance(c.get('loop'), bool):
                err('R8', '%s.loop must be true or false (got %r)' % (w, c.get('loop')), where=w)
            if 'strike' in c and fr and not (is_intlike(c['strike']) and 0 <= c['strike'] < len(fr)):
                err('R8', '%s.strike must be an integer index into frames (0..%d, got %r)' % (w, len(fr) - 1, c['strike']), where=w)
            if 'ref_speed' in c and not (is_num(c['ref_speed']) and c['ref_speed'] > 0):
                err('R8', '%s.ref_speed must be a number > 0 (got %r)' % (w, c['ref_speed']), where=w)

    # R9 optional fields
    for key in ('plate_height', 'footprint'):
        if key in data and not (is_num(data[key]) and data[key] > 0):
            err('R9', '%s must be a number > 0 when present (got %r)' % (key, data[key]))
    if 'skills' in data:
        skills = data['skills']
        if not isinstance(skills, dict):
            err('R9', 'skills must be an object {default, class, skill}')
        else:
            refs = []
            if 'default' in skills:
                refs.append(('skills.default', skills['default']))
            for part in ('class', 'skill'):
                if part in skills and not isinstance(skills[part], dict):
                    err('R9', 'skills.%s must be an object {name: clip name}' % part)
                elif part in skills:
                    refs += [('skills.%s.%s' % (part, k), v) for k, v in skills[part].items()]
            for where, v in refs:
                if not isinstance(v, str):
                    err('R9', '%s must be a clip name (a string)' % where, where=where)
                elif isinstance(clips, dict) and v not in clips:
                    warn('F29', '%s names clip %r that the set does not have (that state is skipped)' % (where, v), where=where)
    if 'motion' in data:
        if not isinstance(data['motion'], dict):
            err('R9', 'motion must be an object of numbers >= 0')
        else:
            for k, v in data['motion'].items():
                if not (is_num(v) and v >= 0):
                    err('R9', 'motion.%s must be a number >= 0 (got %r)' % (k, v))
    if 'meta' in data and not isinstance(data['meta'], dict):
        err('R9', 'meta must be an object when present')
    return out


def validate_files(data, base, kind='shipped'):
    """Issues about the PNG files a (structurally valid) set.json names: exists, decodes as RGBA-able, size, content-hashed name (a shipped atlas only: the
    client cache never revalidates art, so the name must change with the bytes; the client does not check it, so it is not one of R1-R10)."""
    out = []
    base = Path(base)
    for i, sh in enumerate(data.get('sheets', [])):
        w = 'sheets[%d]' % i
        hashed = kind == 'shipped' and re.match(HASH_NAME % re.escape(data['id']), sh['file'])
        if kind == 'shipped' and not hashed:
            out.append(issue('error', 'F41', 'atlas %s must be named <id>.<sha8>.png (content-hashed)' % sh['file'], where=w))
        path = base / sh['file']
        if not path.is_file():
            out.append(issue('error', 'F40', 'atlas file %s is missing' % sh['file'], where=w))
            continue
        raw = path.read_bytes()
        if hashed and sh['file'].split('.')[-2] != sha256_bytes(raw)[:8]:
            out.append(issue('error', 'F41', 'the hash in %s is not the first 8 hex of the sha256 of the file (%s)' % (sh['file'], sha256_bytes(raw)[:8]), where=w))
        try:
            with Image.open(path) as im:
                size = list(im.size)
                mode = im.mode
        except Exception as e:                       # noqa: a broken PNG is a validation result, not a crash
            out.append(issue('error', 'F42', 'atlas %s does not decode: %s' % (sh['file'], e), where=w))
            continue
        if size != list(sh['size']):
            out.append(issue('error', 'F43', 'atlas %s is %s px, set.json says %s' % (sh['file'], size, sh['size']), where=w))
        if mode != 'RGBA':
            out.append(issue('error', 'F44', 'atlas %s is %s, must be RGBA' % (sh['file'], mode), where=w))
    return out


# ----------------------------------------------------------------------------------------------------------------------------------- load
@dataclass
class LoadedSet:
    path: Path
    data: dict
    kind: str
    cells: dict = field(default_factory=dict)       # (direction, pose) -> uint8 RGBA (cell_h, cell_w, 4)

    @property
    def stored(self):
        return self.data['face']['stored']

    @property
    def mirror(self):
        return self.data['face'].get('mirror', {})

    @property
    def poses(self):
        return [p for sh in self.data['sheets'] for p in sh['poses']]

    @property
    def cell(self):
        return tuple(int(v) for v in self.data['cell'])

    @property
    def pivot(self):
        return tuple(int(v) for v in self.data['pivot'])

    @property
    def scale(self):
        return float(self.data['scale'])

    def cell_for(self, direction, pose):
        """The cell as drawn for any of the 8 directions: a mirrored sector returns the flipped stored cell."""
        if direction in self.stored:
            return self.cells[(direction, pose)]
        return np.ascontiguousarray(self.cells[(self.mirror[direction], pose)][:, ::-1])


def kind_of(path):
    return 'master' if Path(path).name.startswith('master') else 'shipped'


def load_set(path, kind=None):
    """set.json / master.json -> LoadedSet with every stored cell. Raises SpriteError when the set is structurally invalid or a file is unusable."""
    path = Path(path)
    kind = kind or kind_of(path)
    data = read_json(path)
    bad = [i for i in validate_set(data, kind) if i['level'] == 'error']
    if bad:
        raise SpriteError('%s is not a valid set: %s' % (path, '; '.join(describe(i) for i in bad[:5])))
    bad = [i for i in validate_files(data, path.parent, kind) if i['level'] == 'error']
    if bad:
        raise SpriteError('%s: %s' % (path, '; '.join(describe(i) for i in bad[:5])))
    ls = LoadedSet(path, data, kind)
    cw, ch = ls.cell
    for sh in data['sheets']:
        with Image.open(path.parent / sh['file']) as im:
            atlas = np.asarray(im.convert('RGBA'))
        for col, pose in enumerate(sh['poses']):
            for row, d in enumerate(data['face']['stored']):
                ls.cells[(d, pose)] = atlas[row * ch:(row + 1) * ch, col * cw:(col + 1) * cw].copy()
    return ls


def bleed_rgb(cell, solid_alpha=128, weak_alpha=24):
    """Cell (uint8 RGBA) with the RGB of every pixel that is (almost) invisible (alpha < weak_alpha) replaced by the colour of the nearest solid pixel
    (alpha >= solid_alpha): mip-mapping / bilinear filtering then never blends in black. Alpha is untouched. An empty cell is returned as is."""
    a = cell[..., 3]
    solid = a >= solid_alpha
    if not solid.any():
        return cell
    idx = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    out = cell.copy()
    weak = a < weak_alpha
    out[weak, :3] = cell[idx[0][weak], idx[1][weak], :3]
    return out
