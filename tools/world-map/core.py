"""World-map core: the world store, the three generation modes and the seam check. No HTTP here (server.py is the thin layer on top).

The world is an unbounded grid of identical square zones. Cell (gx, gy) covers world units x in [gx*SQUARE_UNITS, (gx+1)*SQUARE_UNITS), y likewise
(Hearthfield, x and y in -8800..8800, is the 2x2 block of cells -1..0). A cell has two picture layers: `plan` (a coarse crop of a 9x9 reference
picture) and `detail` (the zone square cut out of a zoomed picture of the square and half of each neighbour). All three modes work the same way: build ONE collage of what is already
known around the target, send it to the model as an image edit with a prompt, cut the answer into cells (see the README for the folder layout).

Reuses the art pipeline: OpenAIEditGenerator (retry, key scrubbing), budget.Budget (hard USD cap + ledger), budget.estimate_cost / cost_from_usage.
"""
import hashlib
import io
import json
import math
import re
import shutil
import sys
import threading
import time
from pathlib import Path

import numpy as np
from PIL import Image

TOOL_DIR = Path(__file__).resolve().parent
REPO_DIR = TOOL_DIR.parent.parent
sys.path.insert(0, str(REPO_DIR / 'art' / 'scripts'))
from sprite_pipeline import budget as pbudget                                        # noqa: E402
from sprite_pipeline.generators.base import (DEFAULT_MODEL, GenRequest, GenResult, GenerationError,   # noqa: E402
                                              Generator, Refused)
from sprite_pipeline.generators.openai_edit import OpenAIEditGenerator               # noqa: E402
from sprite_pipeline.util import png_bytes                                           # noqa: E402

WORLDS_DIR = TOOL_DIR / 'worlds'
SQUARE_UNITS = 8800
PLAN_N = 9                      # the plan / extend window is PLAN_N x PLAN_N cells
ZONE_N = 3                      # a zone collage is built from ZONE_N x ZONE_N cells ...
ZONE_VIEW = 2                   # ... and the middle ZONE_VIEW x ZONE_VIEW cells of it are sent: the square and HALF of each neighbour
PLAN_ORIGIN = -(PLAN_N // 2)    # the world plan covers cells -4..4
BLANK = (170, 170, 170)         # flat grey = "not known yet" in a collage
DEFAULT_SIZE = '2048x2048'          # plan / extend picture (2880 and 2048 were measured to work, 3072 is refused: pixel budget, see the README)
DEFAULT_ZONE_SIZE = '2880x2880'     # zone picture: its middle half becomes the stored square (1440 px)
MODES = ('plan', 'extend', 'zone')
SHARED_DIR = REPO_DIR / 'shared'
ART_DIR = SHARED_DIR / 'art-cache'                 # NPC / monster art tokens: the client draws them at 1 px = 1 world unit, feet at the bottom centre
PLAYER_SET_DIR = SHARED_DIR / 'sprites' / 'warlord'      # the player's look: one idle frame cut from its atlas
ART_NAME_RE = re.compile(r'^[A-Za-z0-9_-]+\.png$')
IMPORT_PREFIX = 'i'              # run ids: r0001 = a model call, i0001 = an import
ID_RE = re.compile(r'^[a-z][a-z0-9_-]{1,30}$')

DEFAULT_BRIEF = ('A temperate fantasy countryside for an RPG: rolling meadows and farmland, large forests, hills and a mountain range in the north, '
                 'a river system running to a sea in the south, a few walled towns and villages connected by dirt roads.')
DEFAULT_STYLE = ('Top-down (straight from above, orthographic) hand-painted fantasy game map, soft gouache, natural warm colours, painterly detail, '
                 'NO outlines, NO text, NO labels, NO icons, NO UI, NO border, NO frame, NO grid lines, NO compass, NO scale bar.')
DEFAULT_SETTINGS = {'model': DEFAULT_MODEL, 'quality': 'low', 'size': DEFAULT_SIZE, 'zoneSize': DEFAULT_ZONE_SIZE, 'budgetUsd': 2.0, 'useStyleRef': False, 'useMask': True, 'zoneRefDir': ''}


class WorldError(Exception):
    """A request the tool refuses: the message says what to change."""


# ---------------------------------------------------------------- store

def is_import(run):
    return run.startswith(IMPORT_PREFIX)


def key_of(x, y):
    return '%d,%d' % (x, y)


def parse_key(key):
    x, y = key.split(',')
    return int(x), int(y)


def check_id(world_id):
    if not isinstance(world_id, str) or not ID_RE.fullmatch(world_id):
        raise WorldError('a world id is 2-31 characters: a lowercase letter, then lowercase letters, digits, - or _')
    return world_id


def check_settings(s):
    out = dict(DEFAULT_SETTINGS)
    out.update({k: s[k] for k in DEFAULT_SETTINGS if k in s})
    for k in ('size', 'zoneSize'):
        m = re.fullmatch(r'(\d{3,4})x(\d{3,4})', str(out[k]))
        if not m or m.group(1) != m.group(2) or not 512 <= int(m.group(1)) <= 4096 or int(m.group(1)) % 16:
            raise WorldError('%s must be a square WxW, W a multiple of 16 between 512 and 4096 (1408, 2048 and 2880 work; the model refuses above ~8.3 megapixels)' % k)
    if out['quality'] not in ('low', 'medium', 'high'):
        raise WorldError('quality is low, medium or high')
    out['budgetUsd'] = float(out['budgetUsd'])
    if not 0 <= out['budgetUsd'] <= 100:
        raise WorldError('the budget cap is 0..100 USD')
    out['useStyleRef'] = bool(out['useStyleRef'])
    out['useMask'] = bool(out['useMask'])
    out['zoneRefDir'] = str(out['zoneRefDir']).strip().strip('"')
    if out['zoneRefDir'] and not Path(out['zoneRefDir']).is_dir():
        raise WorldError('the zone reference folder does not exist: %s' % out['zoneRefDir'])
    out['model'] = str(out['model'])
    return out


def write_json(path, data):
    """Atomic: a crash in the middle never leaves half a world.json."""
    path = Path(path)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding='utf-8')
    tmp.replace(path)


class World:
    """One world folder (see the README for the layout). Mutations go through the methods here and hold `lock`."""

    def __init__(self, root):
        self.root = Path(root).resolve()          # absolute: the brief of a design job names files, and the designer runs from another folder
        self.lock = threading.RLock()
        self.data = json.loads((self.root / 'world.json').read_text(encoding='utf-8'))
        self.data.setdefault('overlays', [])
        self.data.setdefault('tokens', [])
        self.data.setdefault('nextObj', 1)
        self.data['settings'] = {**DEFAULT_SETTINGS, **self.data.get('settings', {})}      # a world saved before a setting existed still opens

    # -- creation / persistence
    @classmethod
    def create(cls, root, brief=None, style=None, settings=None):
        root = Path(root)
        if (root / 'world.json').exists():
            raise WorldError('this world already exists')
        root.mkdir(parents=True, exist_ok=True)
        write_json(root / 'world.json', {
            'version': 1, 'id': root.name, 'squareUnits': SQUARE_UNITS, 'planSize': PLAN_N, 'zoneSize': ZONE_N,
            'brief': brief or DEFAULT_BRIEF, 'style': style or DEFAULT_STYLE, 'settings': check_settings(settings or {}),
            'nextRun': 1, 'cells': {}, 'overlays': [], 'tokens': [], 'nextObj': 1})
        return cls(root)

    def save(self):
        write_json(self.root / 'world.json', self.data)

    @property
    def settings(self):
        return self.data['settings']

    # -- cells
    def cell(self, x, y):
        return self.data['cells'].get(key_of(x, y))

    def active(self, x, y, layer):
        c = self.cell(x, y)
        return (c or {}).get(layer, {}).get('active')

    def state(self, x, y):
        run = self.active(x, y, 'detail')
        if run:
            return 'imported' if is_import(run) else 'generated'
        return 'planned' if self.active(x, y, 'plan') else 'empty'

    def design_dir(self, x, y, run):
        return self.root / 'designs' / ('%d_%d' % (x, y)) / run

    def layer_file(self, x, y, layer, run):
        return self.root / 'cells' / ('%d_%d' % (x, y)) / ('%s-%s.png' % (layer, run))

    def image(self, x, y, layer):
        run = self.active(x, y, layer)
        return Image.open(self.layer_file(x, y, layer, run)).convert('RGB') if run else None

    def known_image(self, x, y, plan_only=False):
        """The best picture of a cell for a collage: its detail, else its plan. `plan_only` (the cell about to be redrawn) prefers the plan."""
        order = ('plan', 'detail') if plan_only else ('detail', 'plan')
        for layer in order:
            im = self.image(x, y, layer)
            if im is not None:
                return im
        return None

    def add_version(self, x, y, layer, run, img):
        path = self.layer_file(x, y, layer, run)
        path.parent.mkdir(parents=True, exist_ok=True)
        img.convert('RGB').save(path)
        c = self.data['cells'].setdefault(key_of(x, y), {})
        entry = c.setdefault(layer, {'active': None, 'versions': []})
        entry['versions'].append(run)
        entry['active'] = run
        if layer == 'detail':
            entry['basedOnPlan'] = (c.get('plan') or {}).get('active')

    def set_active(self, x, y, layer, run):
        entry = (self.cell(x, y) or {}).get(layer)
        if layer not in ('plan', 'detail', 'design') or not entry or (run is not None and run not in entry['versions']):
            raise WorldError('no such version')
        entry['active'] = run

    def clear(self, cells, layer='both'):
        """layer: plan, detail, both, or auto = the Delete key: each cell loses its detail first, and its plan only when it has no detail."""
        for x, y in cells:
            if layer == 'auto':
                layers = ('detail',) if self.active(x, y, 'detail') else ('plan',)
            else:
                layers = ('plan', 'detail') if layer == 'both' else (layer,)
            for ly in layers:
                entry = (self.cell(x, y) or {}).get(ly)
                if entry:
                    entry['active'] = None

    # -- pasted pictures (overlays, under the tiles of every reference) and tokens (display only)
    def next_obj(self, prefix):
        n = self.data['nextObj']
        self.data['nextObj'] = n + 1
        return '%s%04d' % (prefix, n)

    def add_overlay(self, png, x, y):
        """Store a pasted picture (any format PIL reads, bounded to 4096 px) centred at world (x, y), one square wide."""
        img = Image.open(io.BytesIO(png))
        img.load()
        img = img.convert('RGBA')
        img.thumbnail((4096, 4096), Image.LANCZOS)
        oid = self.next_obj('o')
        path = self.root / 'overlays' / (oid + '.png')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(png_bytes(img))
        o = {'id': oid, 'file': 'overlays/%s.png' % oid, 'x': float(x), 'y': float(y), 'w': float(self.data['squareUnits']), 'rot': 0.0, 'nw': img.width, 'nh': img.height}
        self.data['overlays'].append(o)
        return o

    def overlay(self, oid):
        for o in self.data['overlays']:
            if o['id'] == oid:
                return o
        raise WorldError('no such picture: %s' % oid)

    def update_overlay(self, oid, fields):
        o = self.overlay(oid)
        for k in ('x', 'y', 'w', 'rot'):
            if k in fields:
                o[k] = float(fields[k])
        if o['w'] <= 0:
            raise WorldError('a picture needs a positive width')
        return o

    def delete_overlay(self, oid):
        self.data['overlays'].remove(self.overlay(oid))      # the file stays (nothing is ever lost)

    def move_overlay(self, oid, step):
        """step -1 = one place down (earlier = drawn first = lower), +1 = up."""
        lst = self.data['overlays']
        i = lst.index(self.overlay(oid))
        j = max(0, min(len(lst) - 1, i + step))
        lst.insert(j, lst.pop(i))

    def add_token(self, kind, name, x, y):
        if kind == 'player':
            name = 'player'
        elif kind != 'art' or not ART_NAME_RE.fullmatch(str(name)) or not (ART_DIR / name).is_file():
            raise WorldError('unknown token')
        t = {'id': self.next_obj('t'), 'kind': kind, 'name': name, 'x': float(x), 'y': float(y)}
        self.data['tokens'].append(t)
        return t

    def update_token(self, tid, x, y):
        for t in self.data['tokens']:
            if t['id'] == tid:
                t['x'], t['y'] = float(x), float(y)
                return t
        raise WorldError('no such token')

    def delete_token(self, tid):
        n = len(self.data['tokens'])
        self.data['tokens'] = [t for t in self.data['tokens'] if t['id'] != tid]
        if len(self.data['tokens']) == n:
            raise WorldError('no such token')

    def next_run(self, prefix='r'):
        n = self.data['nextRun']
        self.data['nextRun'] = n + 1
        return '%s%04d' % (prefix, n)

    # -- the ledger
    def budget(self):
        return pbudget.Budget(self.root / 'ledger.jsonl', self.settings['budgetUsd'])

    def view(self):
        """world.json plus what the page needs: per-cell state, stale flag (the plan changed after the detail was drawn), spent and cap."""
        d = json.loads(json.dumps(self.data))
        for key, c in d['cells'].items():
            x, y = parse_key(key)
            c['state'] = self.state(x, y)
            det, plan = c.get('detail'), c.get('plan')
            act = (c.get('design') or {}).get('active')
            c['designed'] = bool(act)
            c['designReplayable'] = bool(act) and (self.design_dir(x, y, act) / 'source' / 'centre.json').is_file()      # only these are replayed into a neighbour's context
            tj = self.design_dir(x, y, act) / 'tiles' / 'tiles.json' if act else None
            if tj and tj.is_file():
                c['designTiles'] = json.loads(tj.read_text(encoding='utf-8'))          # the bake tiles of the square: the page draws them at the game's resolution
            if c.get('designPending'):
                rj = self.design_dir(x, y, c['designPending']) / 'run.json'
                if rj.is_file():
                    r = json.loads(rj.read_text(encoding='utf-8'))
                    c['designPendingRun'] = {k: r.get(k) for k in ('brief', 'start', 'warnings', 'mapId')}
            c['stale'] = bool(det and det.get('active') and not is_import(det['active']) and det.get('basedOnPlan') != (plan or {}).get('active'))
        d['spentUsd'] = self.budget().spent()
        runs = []
        for p in sorted((self.root / 'runs').glob('*/run.json'), reverse=True)[:12]:
            r = json.loads(p.read_text(encoding='utf-8'))
            runs.append({k: r.get(k) for k in ('id', 'mode', 'status', 'costUsd', 'window', 'cells', 'error', 'createdAt')})
        d['runs'] = runs
        return d


def list_worlds(root=None):
    root = Path(root or WORLDS_DIR)
    return sorted(p.parent.name for p in root.glob('*/world.json'))


# ---------------------------------------------------------------- collage and prompts

def bounds(i, n, size):
    """Pixel range [lo, hi) of cell i of n in a size-wide picture (rounded, so the n cells tile the picture exactly)."""
    return round(i * size / n), round((i + 1) * size / n)


def cut(img, i, j, n):
    (l, r), (t, b) = bounds(i, n, img.width), bounds(j, n, img.height)
    return img.crop((l, t, r, b))


def build_collage(world, x0, y0, n, size, redo=(), zone_centre=None):
    """The reference picture: the n x n cells from (x0, y0), each known cell pasted from its best picture, every other cell flat grey.
    Returns (image, known cells, unknown cells). `redo` cells are painted grey on purpose; `zone_centre` shows its plan, not its old detail."""
    img = Image.new('RGB', (size, size), BLANK)
    paste_overlays(world, img, x0, y0, n)
    known, unknown = [], []
    for j in range(n):
        for i in range(n):
            cx, cy = x0 + i, y0 + j
            im = None if (cx, cy) in redo else world.known_image(cx, cy, plan_only=(cx, cy) == zone_centre)
            if im is None:
                unknown.append((cx, cy))
                continue
            (l, r), (t, b) = bounds(i, n, size), bounds(j, n, size)
            img.paste(im.resize((r - l, b - t), Image.LANCZOS), (l, t))
            known.append((cx, cy))
    return img, known, unknown


def overlay_in_window(o, x0, y0, n, unit):
    """True when a pasted picture touches the window (its bounding circle against the window rectangle: cheap and a little generous)."""
    r = math.hypot(o['w'], o['w'] * o['nh'] / o['nw']) / 2
    return not (o['x'] + r < x0 * unit or o['x'] - r > (x0 + n) * unit or o['y'] + r < y0 * unit or o['y'] - r > (y0 + n) * unit)


def paste_overlays(world, img, x0, y0, n):
    """Draw the pasted pictures (position, width and rotation in world units, rotation clockwise like the page) into a collage, lowest first. One affine
    transform per picture straight to the collage's pixels, so a picture much bigger or smaller than the window costs no more than the collage."""
    unit = world.data['squareUnits']
    ppu = img.width / (n * unit)          # collage pixels per world unit
    for o in world.data['overlays']:
        if not overlay_in_window(o, x0, y0, n, unit):
            continue
        src = Image.open(world.root / o['file']).convert('RGBA')
        disp = o['w'] * ppu
        if disp * 2 < src.width:          # shrinking a lot: pre-shrink so the bicubic lookup does not alias
            src = src.resize((max(1, int(disp * 2)), max(1, int(disp * 2 * src.height / src.width))), Image.LANCZOS)
        k = src.width / o['w']            # source pixels per world unit
        h_units = o['w'] * src.height / src.width
        c, s_ = math.cos(math.radians(o['rot'])), math.sin(math.radians(o['rot']))
        dx0, dy0 = x0 * unit - o['x'], y0 * unit - o['y']
        coeffs = (c / ppu * k, s_ / ppu * k, (dx0 * c + dy0 * s_ + o['w'] / 2) * k,
                  -s_ / ppu * k, c / ppu * k, (-dx0 * s_ + dy0 * c + h_units / 2) * k)
        layer = src.transform(img.size, Image.AFFINE, coeffs, resample=Image.BICUBIC)
        img.paste(layer, (0, 0), layer)


def player_token():
    """(png bytes, anchor x, anchor y) of the player's token: the idle frame facing the viewer, cut from the bundled set; the anchor is the feet."""
    d = json.loads((PLAYER_SET_DIR / 'set.json').read_text(encoding='utf-8'))
    cw, ch = d['cell']
    sheet = Image.open(PLAYER_SET_DIR / d['sheets'][0]['file']).convert('RGBA')
    return png_bytes(sheet.crop((0, 0, cw, ch))), d['pivot'][0], d['pivot'][1]


def art_tokens():
    return sorted(p.name for p in ART_DIR.glob('*.png'))


def zone_crop_box(size):
    """The middle ZONE_VIEW cells of a ZONE_N-cell collage: the centre square plus half a square of every neighbour."""
    lo, hi = (ZONE_N - ZONE_VIEW) / 2 / ZONE_N, (ZONE_N + ZONE_VIEW) / 2 / ZONE_N
    return round(lo * size), round(lo * size), round(hi * size), round(hi * size)


def build_mask(x0, y0, n, size, paint):
    """PNG mask for the edit call: transparent over the cells to paint, opaque over everything else, so the known squares come back untouched.
    Measured (README, quality notes): without a mask the model redraws the neighbours too and the border to a neighbour is clearly visible."""
    mask = Image.new('RGBA', (size, size), (0, 0, 0, 255))
    for cx, cy in paint:
        (l, r), (t, b) = bounds(cx - x0, n, size), bounds(cy - y0, n, size)
        mask.paste(Image.new('RGBA', (r - l, b - t), (0, 0, 0, 0)), (l, t))
    return png_bytes(mask)


# Measured 2026-10-25 (quality low, one call each): output tokens by picture width, and 1521 image-input tokens per reference whatever its size.
# The pipeline's own estimate (255 output tokens, 1024 per reference) is right for 1408 only and under-reports 2880 by almost half.
LOW_OUT_TOKENS = ((1408, 255), (2048, 397), (2880, 659))
REF_TOKENS = 1521


def estimate_cost(prompt, n_refs, quality, px):
    """Estimated USD of one call: {usd, text_tokens, image_tokens, output_tokens}. Same prices as the art pipeline's Budget; measured token counts for low quality."""
    base = pbudget.estimate_cost(prompt, n_refs, quality)
    (x0, y0), (x1, y1) = (LOW_OUT_TOKENS[0], LOW_OUT_TOKENS[1]) if px < LOW_OUT_TOKENS[1][0] else (LOW_OUT_TOKENS[1], LOW_OUT_TOKENS[2])
    factor = max(0.5, (y0 + (px - x0) * (y1 - y0) / (x1 - x0)) / 255.0)          # linear in the picture width, extrapolated past the measured range
    out = int(base['output_tokens'] * factor)
    img = n_refs * REF_TOKENS
    usd = (base['text_tokens'] * pbudget.PRICE['text_in'] + img * pbudget.PRICE['image_in'] + out * pbudget.PRICE['image_out']) / 1e6
    return {'usd': round(usd, 5), 'text_tokens': base['text_tokens'], 'image_tokens': img, 'output_tokens': out}


def prompt_for(world, mode, n_known, extra='', n_overlays=0, zone_sheet=False):
    d = world.data
    style, brief = d['style'], d['brief']
    unit = d['squareUnits']
    scale = ('One square zone is %d game units wide: about the size of a big walled town together with the farmland and woods around it.' % unit)
    if mode == 'plan' or (mode == 'extend' and n_known == 0):
        text = ('The reference picture is an empty neutral canvas. Paint a general plan (an overview map) of a whole game world on it, filling the entire canvas. '
                'World: %s\n%s\nThe canvas is a %dx%d grid of equal square zones (not drawn). Give each zone one clear dominant character '
                '(forest, farmland, meadow, hills, mountains, lake, sea, marsh, settlement) so that every zone reads on its own, and let rivers, coasts, roads and '
                'forest edges run on across zone borders without breaks. Plan level of detail: large terrain masses and a few small settlement clusters, no single trees or people. '
                'Style: %s') % (brief, scale, PLAN_N, PLAN_N, style)
    elif mode == 'extend':
        text = ('The reference picture is a %dx%d grid of equal square zones of one continuous game world seen from above. The parts that are already painted are known; '
                'every flat grey area is not drawn yet. Complete the WHOLE picture: paint ONLY the flat grey areas, continuing terrain, rivers, coasts, roads and forest edges '
                'from the painted areas across the borders with no seam. Keep the painted areas exactly as they are (same place, scale, colours and level of detail), and give the '
                'new areas the same level of detail as the painted ones. No grey may remain.\nWorld: %s\n%s\nStyle: %s') % (PLAN_N, PLAN_N, brief, scale, style)
    else:
        text = ('The reference picture shows one square zone of a continuous game world seen from above: the CENTRE square is the zone to paint (the middle half of the picture in width and height), '
                'surrounded by a margin half a zone wide taken from its neighbouring zones. The centre shows only a rough, blurry plan of what it contains (or nothing yet). '
                'The margin is painted in detail, or only a rough plan, or flat grey (not known, invent something fitting). '
                'Paint the centre square in full game-map detail: individual trees, fields, buildings with visible roofs, paths and water edges that follow its plan. '
                'The neighbours must stay exactly as they are. The centre MUST join its neighbours seamlessly across all four edges and the four corners: roads, rivers, fences, forest edges, '
                'coasts and ground colours continue where the neighbours show them, at the same scale and level of detail. Draw no border or line between the squares.\n'
                'World: %s\n%s\nStyle: %s') % (brief, scale, style)
    if zone_sheet:
        text += '\n' + ZONE_REF_SENTENCE
    if n_overlays:
        text += ('\nParts of the reference picture hold rough sketches or pictures pasted in by the world designer (%d): treat them as guidance for what lies there '
                 '(position, shape, colours), and paint them in the map style.' % n_overlays)
    if extra.strip():
        text += '\nExtra instructions: ' + extra.strip()
    return text


IMAGE_EXTS = ('.jpg', '.jpeg', '.png', '.webp')
REF_SHEET_SIDE = 2048
REF_SHEET_MAX = 64
ZONE_REF_SENTENCE = ('The second reference picture is a contact sheet of maps from other games. Use it ONLY as a guide to the wanted drawing style, scale and level of detail '
                     '(how roads, buildings, fields, trees and water are drawn); do not copy their layout or content.')


def contact_sheet(folder):
    """One picture holding every image of a folder (up to REF_SHEET_MAX), fitted into equal grid cells on grey: the API takes few reference pictures per call,
    so a whole folder goes as one. Returns png bytes, or None when the folder has no pictures. Cached under the folder's name until its files change."""
    files = sorted(p for p in Path(folder).iterdir() if p.suffix.lower() in IMAGE_EXTS)[:REF_SHEET_MAX]
    if not files:
        return None
    cols = math.ceil(math.sqrt(len(files)))
    rows = math.ceil(len(files) / cols)
    cw, ch = REF_SHEET_SIDE // cols, REF_SHEET_SIDE // rows
    sheet = Image.new('RGB', (REF_SHEET_SIDE, REF_SHEET_SIDE), (60, 60, 60))
    for i, p in enumerate(files):
        im = Image.open(p).convert('RGB')
        im.thumbnail((cw - 6, ch - 6), Image.LANCZOS)
        sheet.paste(im, ((i % cols) * cw + (cw - im.width) // 2, (i // cols) * ch + (ch - im.height) // 2))
    return png_bytes(sheet)


def extra_refs(world, mode):
    """[(file name in the draft, png bytes)] sent after the collage: the world's style picture (if switched on) and, for a zone call, the contact sheet of the reference folder."""
    refs = []
    if world.settings['useStyleRef']:
        for name in ('style.png', 'style.jpg'):
            p = world.root / name
            if p.is_file():
                refs.append(('style.png', png_bytes(Image.open(p).convert('RGB').resize((768, 768), Image.LANCZOS))))
                break
    if mode == 'zone' and world.settings['zoneRefDir']:
        folder = Path(world.settings['zoneRefDir'])
        key = hashlib.sha1(''.join('%s%d%d' % (p.name, p.stat().st_size, p.stat().st_mtime_ns) for p in sorted(folder.iterdir())).encode()).hexdigest()[:12]
        cache = world.root / 'refsheets' / (key + '.png')
        if not cache.is_file():
            png = contact_sheet(folder)
            if png:
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_bytes(png)
        if cache.is_file():
            refs.append(('sheet.png', cache.read_bytes()))
    return refs


# ---------------------------------------------------------------- prepare / send

def window_for(mode, x, y):
    """(x0, y0, n) of the picture a mode sends: the plan is fixed, extend is a 9x9 centred on the cell, zone the square plus half of each neighbour (2x2 cells centred on it)."""
    if mode == 'plan':
        return PLAN_ORIGIN, PLAN_ORIGIN, PLAN_N
    if mode == 'extend':
        return x - PLAN_N // 2, y - PLAN_N // 2, PLAN_N
    if mode == 'zone':
        return x - (ZONE_VIEW - 1) / 2, y - (ZONE_VIEW - 1) / 2, ZONE_VIEW          # the picture sent: the square and half of each neighbour
    raise WorldError('mode is one of: ' + ', '.join(MODES))


def prepare(world, mode, x=0, y=0, redo=(), extra=''):
    """Build the reference picture, the prompt and the estimate of one call. Spends nothing; the result is kept as the world's draft (runs/_draft/)."""
    with world.lock:
        x0, y0, n = window_for(mode, x, y)
        size_text = world.settings['zoneSize' if mode == 'zone' else 'size']
        size = int(size_text.split('x')[0])
        redo = {tuple(c) for c in redo if x0 <= c[0] < x0 + n and y0 <= c[1] < y0 + n}
        centre = (x, y) if mode == 'zone' else None
        if mode == 'zone':
            redo.discard((x, y))
        if mode == 'zone':          # build the full 3x3 at a size that leaves `size` px after the crop, then cut away the outer half of the neighbours
            full = round(size * ZONE_N / ZONE_VIEW)
            img, known, unknown = build_collage(world, x - 1, y - 1, ZONE_N, full, redo, centre)
            img = img.crop(zone_crop_box(full))
        else:
            img, known, unknown = build_collage(world, x0, y0, n, size, redo, centre)
        if mode == 'zone':
            unknown = [c for c in unknown if c != (x, y)]
        elif not unknown:
            raise WorldError('every square of this window is already known: select squares to redo, or move the window')
        refs = extra_refs(world, mode)
        n_over = sum(1 for o in world.data['overlays'] if overlay_in_window(o, x0, y0, n, world.data['squareUnits']))
        prompt = prompt_for(world, mode, len(known), extra, n_over, any(n == 'sheet.png' for n, _ in refs))
        est = estimate_cost(prompt, 1 + len(refs), world.settings['quality'], size)
        d = world.root / 'runs' / '_draft'
        d.mkdir(parents=True, exist_ok=True)
        (d / 'ref.png').write_bytes(png_bytes(img))
        for old in d.glob('ref_*.png'):
            old.unlink()
        for name, png in refs:
            (d / ('ref_' + name)).write_bytes(png)
        draft = {'mode': mode, 'x': x, 'y': y, 'window': {'x0': x0, 'y0': y0, 'n': n}, 'redo': sorted(redo), 'extra': extra,
                 'known': known, 'unknown': unknown, 'refs': [n for n, _ in refs], 'overlays': n_over, 'size': size_text, 'estimate': est, 'createdAt': time.strftime('%Y-%m-%d %H:%M:%S')}
        mask = None
        if world.settings['useMask'] and known:
            if mode == 'zone':
                mask = png_bytes(Image.open(io.BytesIO(build_mask(x - 1, y - 1, ZONE_N, full, set(unknown) | {(x, y)}))).crop(zone_crop_box(full)))
            else:
                mask = build_mask(x0, y0, n, size, set(unknown))
        if mask:
            (d / 'mask.png').write_bytes(mask)
        draft['mask'] = bool(mask)
        write_json(d / 'draft.json', draft)
        return dict(draft, prompt=prompt)


class FakeGenerator(Generator):
    """No network, no cost: paints procedural terrain over the grey of the reference. For tests and for trying the page."""
    name = 'fake'
    network = False

    def generate(self, request):
        """Grey (unknown) areas get smooth terrain; areas the mask opens (a zone's centre, whose reference is only a blurry plan) get the plan colours
        plus fine multi-scale texture and 'tree' dots, so that a zone call visibly adds detail like the real model does."""
        rng = np.random.default_rng(abs(hash(request.prompt)) % (2 ** 32))
        w = int(request.size.split('x')[0])
        ref = Image.open(io.BytesIO(request.refs[0][1])).convert('RGB').resize((w, w), Image.LANCZOS)
        a = np.asarray(ref).astype(float)

        def noise(cells):
            return np.asarray(Image.fromarray((rng.random((cells, cells)) * 255).astype('uint8')).resize((w, w), Image.BICUBIC)).astype(float) / 255

        field = noise(12)
        terrain = np.stack([60 + 90 * field, 110 + 80 * field, 50 + 40 * (1 - field)], axis=2)
        grey = (np.abs(a - np.array(BLANK)).sum(axis=2) < 30)[..., None]
        out = np.where(grey, terrain, a)
        if request.mask:
            hole = (np.asarray(Image.open(io.BytesIO(request.mask)).convert('RGBA').resize((w, w)))[..., 3] == 0)[..., None] & ~grey
            fine = (noise(w // 24) - 0.5) * 70 + (noise(w // 6) - 0.5) * 40 + (noise(w // 2) - 0.5) * 24
            trees = (noise(w // 10) > 0.78)[..., None] * np.array([-60.0, -40.0, -60.0])
            out = np.where(hole, out + fine[..., None] + trees, out)
        return GenResult(png=png_bytes(out.clip(0, 255).astype('uint8')), response={'fake': True}, usage=None, seconds=0.0)


def send(world, prompt, generator):
    """Send the draft: reserve budget, call the model, keep every file, write the cut cells. Returns the run record."""
    with world.lock:
        dd = world.root / 'runs' / '_draft'
        if not (dd / 'draft.json').is_file():
            raise WorldError('nothing prepared: press Prepare first')
        draft = json.loads((dd / 'draft.json').read_text(encoding='utf-8'))
        ref = (dd / 'ref.png').read_bytes()
        refs = [('reference.png', ref)]
        for name in draft['refs']:
            refs.append((name, (dd / ('ref_' + name)).read_bytes()))
        mask = (dd / 'mask.png').read_bytes() if draft.get('mask') and (dd / 'mask.png').is_file() else None
        s = world.settings
        run = world.next_run()
        rd = world.root / 'runs' / run
        rd.mkdir(parents=True, exist_ok=True)
        (rd / 'ref.png').write_bytes(ref)
        if mask:
            (rd / 'mask.png').write_bytes(mask)
        (rd / 'prompt.txt').write_text(prompt, encoding='utf-8')
        record = {'id': run, 'mode': draft['mode'], 'window': draft['window'], 'center': [draft['x'], draft['y']], 'redo': draft['redo'], 'extra': draft['extra'],
                  'model': s['model'], 'quality': s['quality'], 'size': draft['size'], 'refs': draft['refs'], 'mask': bool(mask), 'generator': generator.name,
                  'createdAt': time.strftime('%Y-%m-%d %H:%M:%S'), 'status': 'pending', 'cells': []}
        estimate = estimate_cost(prompt, len(refs), s['quality'], int(draft['size'].split('x')[0]))['usd'] if generator.network else 0.0
        try:
            reserved = world.budget().reserve(estimate)
        except pbudget.BudgetExceeded as e:
            raise WorldError(str(e))
        try:
            res = generator.generate(GenRequest(label=run, prompt=prompt, refs=refs, size=draft['size'], quality=s['quality'], model=s['model'], mask=mask))
        except (GenerationError, Refused) as e:
            world.budget().settle(reserved)
            record.update(status='failed', error=str(e)[:500])
            for name in ('ref.png', 'mask.png'):          # the draft still has them (Send can be pressed again); a failed run keeps only prompt + error
                (rd / name).unlink(missing_ok=True)
            write_json(rd / 'run.json', record)
            world.save()
            raise WorldError('the model call failed: %s' % record['error'])
        cost = (pbudget.cost_from_usage(res.usage) if generator.network else 0.0)
        cost = estimate if cost is None else cost
        world.budget().settle(reserved, {'run': run, 'mode': draft['mode'], 'model': s['model'], 'quality': s['quality'], 'size': draft['size'], 'est_cost_usd': cost,
                                         'usage': res.usage, 'ts': record['createdAt']})
        (rd / 'out.png').write_bytes(res.png)
        out = Image.open(io.BytesIO(res.png)).convert('RGB')
        x0, y0, n = (draft['window'][k] for k in ('x0', 'y0', 'n'))
        if draft['mode'] == 'zone':
            targets, layer = [(draft['x'], draft['y'])], 'detail'
        else:
            targets, layer = [tuple(c) for c in draft['unknown']], 'plan'
        for cx, cy in targets:
            world.add_version(cx, cy, layer, run, cut(out, cx - x0, cy - y0, n))
        record.update(status='done', costUsd=cost, usage=res.usage, seconds=res.seconds, attempts=res.attempts, layer=layer, cells=[list(c) for c in targets], outSize=list(out.size))
        write_json(rd / 'run.json', record)
        world.save()
        shutil.rmtree(dd, ignore_errors=True)          # the run folder has its own copy of the reference
        return record


# ---------------------------------------------------------------- import and seams

def import_image(world, path, x0, y0, cols=1, rows=1):
    """Split an existing picture into cols x rows cells and store them as `imported` detail squares (e.g. a rendered Hearthfield as the 2x2 block at -1,-1)."""
    with world.lock:
        img = Image.open(path).convert('RGB')
        run = world.next_run(IMPORT_PREFIX)
        rd = world.root / 'runs' / run
        rd.mkdir(parents=True, exist_ok=True)
        cells = []
        for j in range(rows):
            for i in range(cols):
                box = (round(i * img.width / cols), round(j * img.height / rows), round((i + 1) * img.width / cols), round((j + 1) * img.height / rows))
                world.add_version(x0 + i, y0 + j, 'detail', run, img.crop(box))
                cells.append([x0 + i, y0 + j])
        write_json(rd / 'run.json', {'id': run, 'mode': 'import', 'status': 'done', 'source': Path(path).name, 'cells': cells, 'layer': 'detail',
                                     'createdAt': time.strftime('%Y-%m-%d %H:%M:%S'), 'costUsd': 0.0})
        world.save()
        return cells


def seam_ratio(a, b, axis):
    """How visible the border between two detail squares is. a is left of b ('E') or above it ('S'). Returns (edge difference, interior difference):
    the mean colour step across the border versus the mean step between the two pixel rows next to it inside each square. Ratio ~1 = seamless, > 2 = visible."""
    b = b.convert('RGB')
    a = a.convert('RGB')
    if b.size != a.size:
        b = b.resize(a.size, Image.LANCZOS)
    a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    if axis == 'E':
        ea, eb, ia, ib = a[:, -1], b[:, 0], a[:, -2], b[:, 1]
    else:
        ea, eb, ia, ib = a[-1], b[0], a[-2], b[1]
    edge = float(np.abs(ea - eb).mean())
    inner = float((np.abs(ea - ia).mean() + np.abs(eb - ib).mean()) / 2)
    return edge, inner


def seams(world):
    """{"x,y,E": {...}, "x,y,S": {...}} for every pair of neighbouring cells that both have a detail picture."""
    out = {}
    for key in world.data['cells']:
        x, y = parse_key(key)
        a = world.image(x, y, 'detail')
        if a is None:
            continue
        for axis, (dx, dy) in (('E', (1, 0)), ('S', (0, 1))):
            b = world.image(x + dx, y + dy, 'detail')
            if b is not None:
                edge, inner = seam_ratio(a, b, axis)
                out['%d,%d,%s' % (x, y, axis)] = {'edge': round(edge, 2), 'inner': round(inner, 2), 'ratio': round(edge / max(inner, 1.0), 2)}
    return out
