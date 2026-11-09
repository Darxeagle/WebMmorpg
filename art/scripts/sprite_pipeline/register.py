"""Registration: the cut-out figures of ONE direction -> cells where every pose shares one scale, one feet line and one pivot.

Generalised from RpgGodot tools/sheet_gen/process_sheet.py `build_sheet` (which hard-codes a right-facing 2x2 sheet of 704 px cells: FEET_Y, IDLE_CX,
OFFSETS, rear-foot anchoring). The rules here:

* ONE scale per direction sheet: the idle figure (head top to feet by HeroSpriteSet's rule, measured on the scaled figure) becomes `figure_height`
  master px tall; every other pose of that direction gets the same factor. Assembly equalises directions the same way (every direction's idle is
  `figure_height` tall) and reports how much each direction had to be corrected.
* feet on one line: the measured feet row of every pose lands on pivot.y.
* pivot.x = cell.x / 2 (mirror-safe); the idle torso centre sits on it; the other poses are placed by their torso centre with a per-pose offset
  (default 0, bounded by `max_offset` x figure height). The rear-foot rule of the source is NOT used: it assumes a right-facing figure.
* nothing is shrunk to fit: when a pose reaches beyond the cell (a long lunge, a raised weapon) the CELL GROWS (sideways symmetrically around the
  pivot, upwards), in steps that keep the shipped cell a multiple of 16, and the growth is reported. The only scale decision is `figure_height`.
* at least `border` transparent master px on all sides of every cell (the shipped set needs >= 4 px, 6 advised).
"""
from dataclasses import dataclass, field

import numpy as np
from PIL import Image

from . import metrics
from .util import DEFAULT_K, SpriteError


@dataclass
class RegisterConfig:
    k: int = DEFAULT_K                      # master px per shipped px
    shipped_cell: tuple = (128, 112)
    shipped_figure: int = 72                # idle head-top to feet on screen, px
    shipped_pad: int = 8                    # px between the feet line and the bottom edge of the cell
    shipped_border: int = 6                 # transparent border kept around every pose (>= 4 is validated, 6 advised)
    figure_height: int = None               # master px; default k * shipped_figure
    pose_offsets: dict = field(default_factory=dict)    # pose -> torso-centre offset from the pivot, as a fraction of the figure height
    max_offset: float = 0.15
    balance: bool = False                   # also shift the poses without an explicit offset sideways (within +-max_offset) to centre their silhouette on the pivot

    @property
    def cell(self):
        return self.k * self.shipped_cell[0], self.k * self.shipped_cell[1]

    @property
    def height(self):
        return int(self.figure_height or self.k * self.shipped_figure)

    @property
    def pad(self):
        return self.k * self.shipped_pad

    @property
    def border(self):
        return self.k * self.shipped_border

    @property
    def quantum(self):
        return 16 * self.k                  # master cell sides stay multiples of this so the shipped cell stays a multiple of 16

    def to_json(self):
        return {'k': self.k, 'shipped_cell': list(self.shipped_cell), 'shipped_figure': self.shipped_figure, 'shipped_pad': self.shipped_pad,
                'shipped_border': self.shipped_border, 'figure_height': self.height, 'pose_offsets': dict(self.pose_offsets), 'max_offset': self.max_offset, 'balance': self.balance}

    @classmethod
    def from_json(cls, d):
        return cls(k=int(d['k']), shipped_cell=tuple(d['shipped_cell']), shipped_figure=int(d['shipped_figure']), shipped_pad=int(d['shipped_pad']),
                   shipped_border=int(d['shipped_border']), figure_height=int(d['figure_height']), pose_offsets=dict(d.get('pose_offsets', {})),
                   max_offset=float(d.get('max_offset', 0.15)), balance=bool(d.get('balance', False)))


def _resize(fig, scale):
    img = Image.fromarray(np.clip(fig, 0, 255).astype(np.uint8), 'RGBA')       # Pillow resizes RGBA premultiplied (alpha-aware)
    return np.asarray(img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS))


def _ceil_to(v, q):
    return int(-(-v // q) * q)


def register_direction(figs, cfg=None, raw_k=None):
    """[param figs] {pose: float RGBA crop of one figure on transparent (colours 0..255, alpha 0..255, only the figure's pixels)} in the order of the
    sheet; 'idle' is required. [param raw_k] = metrics.rule_k of the raw cell height (only for the report).
    Returns (cells {pose: uint8 RGBA (cell_h, cell_w, 4)}, info dict). Raises SpriteError for an unusable figure or an out-of-bounds pose offset."""
    cfg = cfg or RegisterConfig()
    if 'idle' not in figs:
        raise SpriteError('the idle pose is required (poses: %s)' % ', '.join(figs))
    H = cfg.height
    for pose, off in cfg.pose_offsets.items():
        if abs(off) > cfg.max_offset:
            raise SpriteError('pose offset %s=%.3f exceeds the bound +-%.2f of the figure height' % (pose, off, cfg.max_offset))
    warnings = []
    kk = metrics.rule_k(cfg.cell[1])

    # one scale from the idle figure (measured the way the validator measures it: on the scaled figure, with the master's thresholds)
    raw = metrics.measure(figs['idle'][..., 3] / 255.0, raw_k if raw_k else kk)
    if raw is None:
        raise SpriteError('the idle figure is empty')
    idle_h_raw = raw[1] - raw[0]
    scale = best = H / idle_h_raw
    best_err = None
    for _ in range(8):                                  # the measured height is a step function of the scale: aim for H, keep the closest
        m = metrics.measure(_resize(figs['idle'], scale)[..., 3] / 255.0, kk)
        if m is None:
            raise SpriteError('the idle figure vanished at scale %.3f' % scale)
        err = abs((m[1] - m[0]) - H)
        if best_err is None or err < best_err:
            best, best_err = scale, err
        if err == 0:
            break
        scale *= H / (m[1] - m[0])
    scale = best

    placed = {}
    for pose, fig in figs.items():
        arr = _resize(fig, scale)
        m = metrics.measure(arr[..., 3] / 255.0, kk)
        if m is None:
            raise SpriteError('the %s figure is empty' % pose)
        top, bot, tcx = m
        dx = int(round(cfg.pose_offsets.get(pose, 0.0) * H - tcx))                  # crop's left edge relative to pivot.x
        dy = -bot                                                                   # crop's top edge relative to the feet line (pivot.y)
        ys, xs = np.nonzero(arr[..., 3] > 8)
        placed[pose] = {'arr': arr, 'dx': dx, 'dy': dy, 'top': top, 'bottom': bot, 'torso_x': tcx, 'off': int(round(cfg.pose_offsets.get(pose, 0.0) * H)),
                        'left': int(xs.min()) + dx, 'right': int(xs.max()) + dx, 'above': -(int(ys.min()) + dy), 'below': int(ys.max()) + dy + 1}

    if cfg.balance:                                                                 # a lunge may centre its silhouette on the pivot, within the bound
        bound = int(cfg.max_offset * H)
        for pose, p in placed.items():
            if pose != 'idle' and pose not in cfg.pose_offsets:
                sh = max(-bound, min(bound, int(round(-(p['left'] + p['right']) / 2.0))))
                p['dx'] += sh
                p['left'] += sh
                p['right'] += sh
                p['off'] += sh

    # the cell: the default, grown (never shrunk figure) where a pose needs more room
    cw, ch = cfg.cell
    half = max(max(-p['left'], p['right'] + 1) for p in placed.values()) + cfg.border
    need_w = _ceil_to(2 * half, cfg.quantum)
    below = max(p['below'] for p in placed.values()) + cfg.border
    pad = cfg.pad if below <= cfg.pad else _ceil_to(below, cfg.k)
    need_h = _ceil_to(max(p['above'] for p in placed.values()) + cfg.border + pad, cfg.quantum)
    grown = None
    if need_w > cw or need_h > ch or pad > cfg.pad:
        grown = {'from': [cw, ch], 'to': [max(cw, need_w), max(ch, need_h)]}
        worst = max(placed, key=lambda n: max(-placed[n]['left'], placed[n]['right']))
        warnings.append('the cell had to grow from %dx%d to %dx%d master px (widest pose: %s, %d px from the pivot): the figure was NOT shrunk'
                        % (cw, ch, grown['to'][0], grown['to'][1], worst, max(-placed[worst]['left'], placed[worst]['right'] + 1)))
        cw, ch = grown['to']
    pivot = (cw // 2, ch - pad)

    cells = {}
    for pose, p in placed.items():
        canvas = np.zeros((ch, cw, 4), np.uint8)
        arr = p['arr']
        x0, y0 = pivot[0] + p['dx'], pivot[1] + p['dy']
        sx, sy = max(0, -x0), max(0, -y0)                                           # the crop's empty margin may poke out of the cell: clip it
        ex, ey = min(arr.shape[1], cw - x0), min(arr.shape[0], ch - y0)
        canvas[y0 + sy:y0 + ey, x0 + sx:x0 + ex] = arr[sy:ey, sx:ex]
        cells[pose] = canvas

    idle_area = int((cells['idle'][..., 3] > 127).sum())
    poses = {}
    for pose, p in placed.items():
        area = int((cells[pose][..., 3] > 127).sum())
        poses[pose] = {'head_top': int(pivot[1] + p['dy'] + p['top']), 'height': int(p['bottom'] - p['top']), 'feet': int(pivot[1]),
                       'torso_x': round(float(pivot[0] + p['dx'] + p['torso_x']), 1), 'offset_px': int(p['off']),
                       'left': int(p['left']), 'right': int(p['right']), 'above': int(p['above']), 'below': int(p['below']), 'area': area}
        r = area / max(idle_area, 1)
        if not 0.35 < r < 3.2:
            warnings.append('the %s figure is %.1fx the idle one by area: another character, or another scale?' % (pose, r))
        hr = (p['bottom'] - p['top']) / max(placed['idle']['bottom'] - placed['idle']['top'], 1)
        if pose != 'idle' and not 0.5 < hr < 1.3:
            warnings.append('the %s figure is %.2fx the idle one in height' % (pose, hr))
    info = {'scale': round(scale, 5), 'idle_h_raw': int(idle_h_raw), 'figure_height': H, 'cell': [cw, ch], 'pivot': list(pivot), 'grown': grown,
            'poses': poses, 'warnings': warnings, 'config': cfg.to_json()}
    return cells, info
