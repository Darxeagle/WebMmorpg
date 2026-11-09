"""Shared helpers: repo paths, deterministic PNG / JSON writing, hashing.

Determinism matters: the shipped atlas is named after the hash of its bytes, so the same input must give the same bytes
(fixed PNG compression settings, no metadata chunks, no timestamps).
"""
import hashlib
import io
import json
import re
from pathlib import Path

import numpy as np
from PIL import Image

PACKAGE_DIR = Path(__file__).resolve().parent
SCRIPTS_DIR = PACKAGE_DIR.parent
ART_DIR = SCRIPTS_DIR.parent
REPO_DIR = ART_DIR.parent
SPRITES_DIR = ART_DIR / 'sprites'
SHARED_SPRITES_DIR = REPO_DIR / 'shared' / 'sprites'

ID_RE = re.compile(r'^[a-z][a-z0-9_]{2,40}$')
DIRS8 = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW']      # screen-relative compass names, counter-clockwise on screen from the viewer (the set format knows all 8)
STORED_DEFAULT = ['E']                                             # a character is ONE row of frames facing right (owner's decision 2026-10-25) ...
MIRRORS_DEFAULT = {'W': 'E'}                                       # ... and the client mirrors it for left
DEFAULT_K = 6                                                      # master px per shipped px (a master is the shipped schema at k x the resolution)
POSES4 = ['idle', 'walk', 'windup', 'strike']                     # the frames of a character
POSES6 = ['idle', 'step_a', 'step_b', 'windup', 'strike', 'hit']
WALK4 = ['contact_a', 'passing_a', 'contact_b', 'passing_b']      # a 4-frame walk: wide stride, legs together, the other wide stride, legs together
POSE_ORDER = ['idle', 'idle_b', 'walk', 'step_a', 'step_b'] + WALK4 + ['windup', 'strike', 'hit']      # canonical column order when a set's poses are not named explicitly
GRID_POSES = {(2, 2): POSES4, (3, 2): POSES6}


class SpriteError(Exception):
    """Anything the pipeline refuses to do or cannot do: the message says what and why."""


def valid_id(value):
    """True for a set id (R1 of the format): a whole string matching ^[a-z][a-z0-9_]{2,40}$ (fullmatch: a trailing newline does not slip past the `$`)."""
    return isinstance(value, str) and ID_RE.fullmatch(value) is not None


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def to_image(arr):
    """uint8 (h, w, 4) -> PIL RGBA image; a PIL image is returned as is."""
    if isinstance(arr, Image.Image):
        return arr
    return Image.fromarray(np.ascontiguousarray(arr), 'RGBA' if arr.shape[2] == 4 else 'RGB')


def png_bytes(img):
    """Deterministic PNG bytes of a PIL image or a uint8 array (no metadata, fixed compression)."""
    buf = io.BytesIO()
    to_image(img).save(buf, 'PNG', compress_level=9, optimize=False)
    return buf.getvalue()


def save_png(path, img):
    """Write the deterministic PNG; returns its bytes."""
    data = png_bytes(img)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


def read_rgba(path):
    """PNG file -> uint8 (h, w, 4)."""
    with Image.open(path) as im:
        return np.asarray(im.convert('RGBA')).copy()


def read_json(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def read_jsonl(path):
    """The parsed lines of a JSON-lines file (blank lines skipped); [] when the file does not exist. The generation ledger (`log.jsonl`) is read through this."""
    path = Path(path)
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines() if line.strip()]


def drop_nones(obj):
    """A copy of a JSON-like structure without None values (a set may contain no nulls)."""
    if isinstance(obj, dict):
        return {k: drop_nones(v) for k, v in obj.items() if v is not None}
    if isinstance(obj, list):
        return [drop_nones(v) for v in obj if v is not None]
    return obj


def _fmt(v, depth=0):
    """Pretty JSON with arrays of plain values on one line ([128, 112]), like the examples in the format document. Deterministic."""
    pad = '  '
    if isinstance(v, dict):
        if not v:
            return '{}'
        body = ',\n'.join('%s%s: %s' % (pad * (depth + 1), json.dumps(k, ensure_ascii=True), _fmt(x, depth + 1)) for k, x in v.items())
        return '{\n' + body + '\n' + pad * depth + '}'
    if isinstance(v, list):
        if not v:
            return '[]'
        if not any(isinstance(x, (dict, list)) for x in v):
            return '[' + ', '.join(json.dumps(x, ensure_ascii=True) for x in v) + ']'
        body = ',\n'.join(pad * (depth + 1) + _fmt(x, depth + 1) for x in v)
        return '[\n' + body + '\n' + pad * depth + ']'
    return json.dumps(v, ensure_ascii=True)


def json_text(data):
    return _fmt(data) + '\n'


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json_text(data), encoding='utf-8', newline='\n')


def rel(path, base=None):
    """A path as text relative to the repo root (or [param base]) with forward slashes, for provenance records."""
    path = Path(path).resolve()
    try:
        return path.relative_to(Path(base).resolve() if base else REPO_DIR).as_posix()
    except ValueError:
        return path.as_posix()


def parse_pair(text, sep='x'):
    """'768x672' -> (768, 672)."""
    try:
        a, b = text.lower().split(sep)
        return int(a), int(b)
    except ValueError:
        raise SpriteError('expected two integers separated by %r, got %r' % (sep, text))
