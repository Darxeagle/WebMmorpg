"""Contact sheets for Claude's eyes (PNG, <= ~1500 px on the long edge, neutral grey background).

A character is ONE row of frames facing right (E) and the client mirrors it for left (W), so the sheets show that row and, where it helps, its mirror.
C1 set sheet        the compass rows the set can draw (E, and W flipped) x poses, feet line (yellow), pivot cross (cyan), mirrored rows outlined in orange
C3 direction        one direction: reference | idle | every pose
C4 in-game strip    every stored cell at its real on-screen size (world px), magnified 3x nearest
C5 onion skin       all poses overlaid on the shared pivot (idle on top)
C6 palette strip    the idle cell and its dominant colours
C7 clip strip       the frames of a clip (walk ...) in order at the in-game size, magnified nearest, feet line drawn (`review --clip walk`)
GIF previews        `review --gif`: an animated GIF of the walk, the attack and the idle at the real game scale x4, the way the client plays them: the frames at fps x rate,
                    the walking hop (two per cycle) and rock (one swing per cycle, about the feet), the ground scrolling at the clip's ref_speed against the walking direction;
                    the C7 strips of the walk are the same frames as PNGs, for a reviewer who cannot watch a GIF
forge contact sheet `contact_sheet`: the candidates of `forge`, one numbered row each, the four registered poses at the same scale (the owner picks one)

The sheets show; they do not judge. Facing, handedness and anatomy are the reviewer's job (README checklist).
"""
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .util import DIRS8, SpriteError, save_png

GREY = (112, 112, 112)
PANEL = (40, 40, 40)
YELLOW, CYAN, ORANGE, RED, WHITE = (255, 220, 0), (0, 230, 230), (255, 140, 0), (255, 60, 60), (255, 255, 255)
MAX_EDGE = 1500


def font(size=14):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:                                   # old Pillow: fixed-size bitmap font
        return ImageFont.load_default()


def on_grey(cell, bg=GREY):
    img = Image.fromarray(np.ascontiguousarray(cell), 'RGBA')
    base = Image.new('RGBA', img.size, bg + (255,))
    base.alpha_composite(img)
    return base.convert('RGB')


def fit_scale(w, h, max_edge=MAX_EDGE):
    """The factor that brings a w x h picture inside max_edge: Lanczos down; small pixel art goes up by an integer (<= 3) with nearest."""
    s = min(max_edge / w, max_edge / h)
    return float(min(3, int(s))) if s >= 2 else (1.0 if s >= 1 else s)


def resize_to(img, scale):
    if scale == 1.0:
        return img
    size = (max(1, round(img.width * scale)), max(1, round(img.height * scale)))
    return img.resize(size, Image.NEAREST if scale > 1 else Image.LANCZOS)


def union_bbox(cells, margin=0.04):
    """(x0, y0, x1, y1) of the alpha > 8 content of all cells, grown by a margin (fraction of the size), as ints inside the cell."""
    x0 = y0 = 10 ** 9
    x1 = y1 = -1
    h, w = next(iter(cells)).shape[:2]
    for c in cells:
        ys, xs = np.nonzero(c[..., 3] > 8)
        if len(ys):
            x0, x1, y0, y1 = min(x0, xs.min()), max(x1, xs.max()), min(y0, ys.min()), max(y1, ys.max())
    if x1 < 0:
        return 0, 0, w, h
    mx, my = int((x1 - x0) * margin) + 2, int((y1 - y0) * margin) + 2
    return max(0, x0 - mx), max(0, y0 - my), min(w, x1 + 1 + mx), min(h, y1 + 1 + my)


def default_direction(ls):
    """The row a preview shows when none is asked for: E (a character faces right) if the set draws it, else its first stored row."""
    return 'E' if 'E' in ls.stored else ls.stored[0]


def _rows(ls):
    """[(direction, mirror_of or None)] for the 8 compass rows the set can draw."""
    out = []
    for d in DIRS8:
        if d in ls.stored:
            out.append((d, None))
        elif d in ls.mirror:
            out.append((d, ls.mirror[d]))
    return out


def c1_set_sheet(ls, max_edge=MAX_EDGE):
    cw, ch = ls.cell
    poses = ls.poses
    rows = _rows(ls)
    head, left = 22, 56
    s = fit_scale(len(poses) * cw, len(rows) * ch, max_edge - left)         # the label margins are not scaled: take them off the budget
    tw, th = max(1, round(cw * s)), max(1, round(ch * s))
    sheet = Image.new('RGB', (left + len(poses) * tw, head + len(rows) * th), PANEL)
    dr = ImageDraw.Draw(sheet)
    f = font(13)
    for j, p in enumerate(poses):
        dr.text((left + j * tw + 4, 4), p, fill=YELLOW, font=f)
    for i, (d, mirror_of) in enumerate(rows):
        y = head + i * th
        dr.text((4, y + 4), d, fill=WHITE, font=f)
        if mirror_of:
            dr.text((4, y + 20), 'flip %s' % mirror_of, fill=ORANGE, font=font(11))
        for j, p in enumerate(poses):
            x = left + j * tw
            sheet.paste(resize_to(on_grey(ls.cell_for(d, p)), s), (x, y))
            dr.rectangle([x, y, x + tw - 1, y + th - 1], outline=ORANGE if mirror_of else (70, 70, 70))
            py, px = y + ls.pivot[1] * s, x + ls.pivot[0] * s
            dr.line([(x, py), (x + tw, py)], fill=YELLOW)
            dr.line([(px - 6, py), (px + 6, py)], fill=CYAN)
            dr.line([(px, py - 6), (px, py + 6)], fill=CYAN)
    return sheet


def c3_direction(ls, direction, reference=None, max_edge=MAX_EDGE):
    """reference: uint8 RGBA picture (e.g. the archetype sheet's idle) shown first, scaled to the cell height."""
    poses = ls.poses
    cells = [ls.cell_for(direction, p) for p in poses]
    x0, y0, x1, y1 = union_bbox(cells)
    panels = []
    if reference is not None:
        ref = on_grey(reference)
        sc = (y1 - y0) / ref.height
        panels.append(('reference', ref.resize((max(1, round(ref.width * sc)), y1 - y0), Image.LANCZOS)))
    for p, c in zip(poses, cells):
        panels.append((p, on_grey(c[y0:y1, x0:x1])))
    total_w = sum(im.width for _, im in panels)
    s = fit_scale(total_w, (y1 - y0) + 24, max_edge)
    sheet = Image.new('RGB', (sum(round(im.width * s) for _, im in panels), round((y1 - y0) * s) + 22), PANEL)
    dr = ImageDraw.Draw(sheet)
    x = 0
    f = font(13)
    for name, im in panels:
        t = resize_to(im, s)
        sheet.paste(t, (x, 22))
        dr.text((x + 4, 3), '%s %s' % (direction, name) if name != 'reference' else 'reference', fill=YELLOW, font=f)
        x += t.width
    return sheet


def c4_ingame_strip(ls, max_edge=MAX_EDGE):
    """Every stored cell at its on-screen size (cell * scale world px), cropped to the content, magnified with nearest neighbour."""
    shrink = ls.scale
    cw, ch = ls.cell
    small = {}
    for key, cell in ls.cells.items():
        img = Image.fromarray(np.ascontiguousarray(cell), 'RGBA')
        if shrink != 1.0:
            img = img.resize((max(1, round(cw * shrink)), max(1, round(ch * shrink))), Image.LANCZOS)
        small[key] = np.asarray(img)
    x0, y0, x1, y1 = union_bbox(list(small.values()), margin=0.02)
    w, h = x1 - x0, y1 - y0
    stored, poses = ls.stored, ls.poses
    mag = 3
    while mag > 1 and (len(poses) * w * mag > max_edge or len(stored) * h * mag > max_edge):
        mag -= 1
    sheet = Image.new('RGB', (len(poses) * w * mag, len(stored) * h * mag), PANEL)
    dr = ImageDraw.Draw(sheet)
    f = font(11)
    for i, d in enumerate(stored):
        for j, p in enumerate(poses):
            t = on_grey(small[(d, p)][y0:y1, x0:x1]).resize((w * mag, h * mag), Image.NEAREST)
            sheet.paste(t, (j * w * mag, i * h * mag))
            dr.text((j * w * mag + 3, i * h * mag + 2), '%s %s' % (d, p), fill=YELLOW, font=f)
    return sheet


def c5_onion(ls, max_edge=MAX_EDGE):
    stored, poses = ls.stored, ls.poses
    cells = [ls.cells[(d, p)] for d in stored for p in poses]
    x0, y0, x1, y1 = union_bbox(cells)
    w, h = x1 - x0, y1 - y0
    cols = min(3, len(stored))
    nrows = -(-len(stored) // cols)
    s = fit_scale(cols * w, nrows * (h + 24), max_edge)
    pw, ph = max(1, round(w * s)), max(1, round(h * s))
    sheet = Image.new('RGB', (cols * pw, nrows * (ph + 20)), PANEL)
    dr = ImageDraw.Draw(sheet)
    f = font(13)
    for i, d in enumerate(stored):
        base = Image.new('RGBA', (w, h), GREY + (255,))
        for p in [q for q in poses if q != 'idle'] + ['idle']:
            layer = Image.fromarray(np.ascontiguousarray(ls.cells[(d, p)][y0:y1, x0:x1]), 'RGBA')
            op = 0.9 if p == 'idle' else 0.35
            layer.putalpha(layer.getchannel('A').point(lambda v, op=op: int(v * op)))
            base.alpha_composite(layer)
        t = resize_to(base.convert('RGB'), s)
        x, y = (i % cols) * pw, (i // cols) * (ph + 20)
        sheet.paste(t, (x, y + 20))
        dr.text((x + 4, y + 3), '%s: %s' % (d, ' '.join(poses)), fill=YELLOW, font=f)
        px, py = x + (ls.pivot[0] - x0) * s, y + 20 + (ls.pivot[1] - y0) * s
        dr.line([(x, py), (x + pw, py)], fill=YELLOW)
        dr.line([(px - 6, py), (px + 6, py)], fill=CYAN)
        dr.line([(px, py - 6), (px, py + 6)], fill=CYAN)
    return sheet


def dominant_colours(cell, n=6):
    """[(rgb, share)] of the opaque pixels, most frequent first (median-cut quantisation: deterministic)."""
    m = cell[..., 3] >= 128
    px = cell[m][:, :3]
    if len(px) == 0:
        return []
    q = Image.fromarray(px.reshape(-1, 1, 3).astype(np.uint8), 'RGB').quantize(colors=n, method=Image.Quantize.MEDIANCUT)
    pal = q.getpalette()[:3 * n]
    counts = np.bincount(np.asarray(q).ravel(), minlength=n)
    out = [((pal[3 * i], pal[3 * i + 1], pal[3 * i + 2]), float(counts[i]) / len(px)) for i in range(n) if counts[i]]
    return sorted(out, key=lambda t: -t[1])


def c6_palette(ls, max_edge=MAX_EDGE):
    stored = ls.stored
    cells = [ls.cells[(d, 'idle')] for d in stored]
    x0, y0, x1, y1 = union_bbox(cells)
    w, h = x1 - x0, y1 - y0
    sw = 22
    s = fit_scale(len(stored) * w, h + 6 * sw + 24, max_edge)
    tw, th = max(1, round(w * s)), max(1, round(h * s))
    sheet = Image.new('RGB', (len(stored) * tw, th + 6 * sw + 24), PANEL)
    dr = ImageDraw.Draw(sheet)
    f = font(12)
    for i, (d, c) in enumerate(zip(stored, cells)):
        sheet.paste(resize_to(on_grey(c[y0:y1, x0:x1]), s), (i * tw, 20))
        dr.text((i * tw + 4, 3), d, fill=YELLOW, font=f)
        for j, (rgb, share) in enumerate(dominant_colours(c)):
            y = 20 + th + j * sw
            dr.rectangle([i * tw, y, i * tw + tw - 1, y + sw - 2], fill=rgb)
            dr.text((i * tw + 4, y + 3), '#%02x%02x%02x %2d%%' % (rgb + (round(100 * share),)), fill=WHITE if sum(rgb) < 380 else (0, 0, 0), font=f)
    return sheet


def _ingame(ls, cell):
    """A cell at its on-screen size (cell * scale world px), uint8 RGBA."""
    if ls.scale == 1.0:
        return cell
    cw, ch = ls.cell
    img = Image.fromarray(np.ascontiguousarray(cell), 'RGBA').resize((max(1, round(cw * ls.scale)), max(1, round(ch * ls.scale))), Image.LANCZOS)
    return np.asarray(img)


def c7_clip_strip(ls, direction, clip='walk', mag=3):
    """The frames of [param clip] for one direction (any compass name the set can draw: a mirrored one is flipped) in clip order, side by side, at the real
    on-screen size (cell * scale world px) magnified [param mag] times with nearest neighbour, cropped to one box common to all frames so that the feet stay
    on one line (drawn in yellow) and the legs can be judged. Frame names and indexes are written above the tiles."""
    clips = ls.data.get('clips') or {}
    if clip not in clips:
        raise SpriteError('the set has no clip %r (clips: %s)' % (clip, ', '.join(clips) or 'none'))
    frames = clips[clip]['frames']
    small = [_ingame(ls, ls.cell_for(direction, p)) for p in frames]
    x0, y0, x1, y1 = union_bbox(small, margin=0.02)
    w, h = x1 - x0, y1 - y0
    head = 16
    sheet = Image.new('RGB', (len(frames) * w * mag, head + h * mag), PANEL)
    dr = ImageDraw.Draw(sheet)
    f = font(11)
    feet = head + (round(ls.pivot[1] * ls.scale) - y0) * mag
    for i, (p, c) in enumerate(zip(frames, small)):
        tile = on_grey(c[y0:y1, x0:x1]).resize((w * mag, h * mag), Image.NEAREST)
        sheet.paste(tile, (i * w * mag, head))
        dr.line([(i * w * mag, feet), ((i + 1) * w * mag - 1, feet)], fill=YELLOW)
        dr.text((i * w * mag + 3, 2), '%s %d %s' % (direction, i + 1, p), fill=YELLOW, font=f)
        if i:
            dr.line([(i * w * mag, head), (i * w * mag, head + h * mag)], fill=PANEL)
    return sheet


def make_clip_strips(ls, out_dir, clip='walk', direction=None, mag=3):
    """C7 files `c7_<clip>_<DIR>.png` in [param out_dir] for [param direction] or for every direction the set can draw (stored, then mirrored). Returns {'C7_<DIR>': path}."""
    out = {}
    dirs = [d for d, _ in _rows(ls)]
    if direction:
        if direction not in dirs:
            raise SpriteError('the set cannot draw direction %r (it draws %s)' % (direction, ' '.join(dirs)))
        dirs = [direction]
    for d in dirs:
        path = Path(out_dir) / ('c7_%s_%s.png' % (clip, d))
        save_png(path, c7_clip_strip(ls, d, clip, mag))
        out['C7_%s' % d] = path
    return out


def make_all(ls, out_dir, reference=None, direction=None, max_edge=MAX_EDGE, which=None):
    """Write the contact sheets into [param out_dir]; returns {name: path}. [param which] a subset like ['C1', 'C4']; default all (C3 for [param direction] or
    the first stored direction)."""
    out = {}
    out_dir = Path(out_dir)
    direction = direction or default_direction(ls)
    makers = {
        'C1': ('c1_set_sheet', lambda: c1_set_sheet(ls, max_edge)),
        'C3': ('c3_direction_%s' % direction, lambda: c3_direction(ls, direction, reference, max_edge)),
        'C4': ('c4_ingame_strip', lambda: c4_ingame_strip(ls, max_edge)),
        'C5': ('c5_onion_skin', lambda: c5_onion(ls, max_edge)),
        'C6': ('c6_palette_strip', lambda: c6_palette(ls, max_edge)),
    }
    for key, (name, fn) in makers.items():
        if which and key not in which:
            continue
        path = out_dir / ('%s.png' % name)
        save_png(path, fn())
        out[key] = path
    return out


def contact_sheet(rows, max_edge=MAX_EDGE):
    """The candidates of `forge` for the owner's choice: [param rows] = [(title, cells {pose: uint8 RGBA}, note)], one numbered row each, the poses side by side
    (idle, walk, windup, strike), every row at the SAME scale and cropped to one box that holds all of them. Returns a PIL image."""
    all_cells = [c for _, cells, _ in rows for c in cells.values()]
    x0, y0, x1, y1 = union_bbox(all_cells)
    w, h = x1 - x0, y1 - y0
    poses = list(rows[0][1])
    left, head = 52, 20
    s = fit_scale(len(poses) * w, len(rows) * h + head, max_edge - left)
    tw, th = max(1, round(w * s)), max(1, round(h * s))
    sheet = Image.new('RGB', (left + len(poses) * tw, head + len(rows) * th), PANEL)
    dr = ImageDraw.Draw(sheet)
    f = font(14)
    for j, p in enumerate(poses):
        dr.text((left + j * tw + 4, 3), p, fill=YELLOW, font=f)
    for i, (title, cells, note) in enumerate(rows):
        y = head + i * th
        dr.text((4, y + 4), title, fill=WHITE, font=font(22))
        for k, line in enumerate(note.split(' | ') if note else []):
            dr.text((4, y + 34 + 14 * k), line, fill=ORANGE, font=font(11))
        for j, p in enumerate(poses):
            sheet.paste(resize_to(on_grey(cells[p][y0:y1, x0:x1]), s), (left + j * tw, y))
            dr.rectangle([left + j * tw, y, left + (j + 1) * tw - 1, y + th - 1], outline=(70, 70, 70))
    return sheet


# ----------------------------------------------------------------------------------------------------------------------------------- GIF previews
# What the client does with a clip (ActorAnimator._try_locomotion / _idle, BillboardBody.set_bob / set_sway, billboard_token.gdshader): the frames advance at fps x rate
# (rate = leg speed / ref_speed, clamped 0.5 .. 2; 1.0 here = the speed the cycle was drawn for), the picture is raised by the hop (two per cycle, 0 .. walk_bob_px, snapped to
# BOB_STEP_PX) and tilted about the feet by the rock (one swing per cycle, +- walk_sway_deg, snapped to SWAY_STEP_RAD; positive = the top leans to screen right).
BOB_STEP_PX = 0.5                   # ActorAnimator.BOB_STEP_PX
SWAY_STEP_RAD = 0.002               # ActorAnimator.SWAY_STEP_RAD
GIF_TICK_MS = 20                    # one GIF frame = 20 ms: the finest delay every browser honours
GIF_BG = (104, 108, 112)
GIF_LINE = (160, 164, 168)             # the feet line
GIF_TICK = (44, 48, 52)                # the ground ticks
GIF_MARGIN = 6                      # in-game px kept around the union of all drawn frames
GIF_SCROLL_STEP = 12                # in-game px between the ground ticks (adjusted so that one cycle scrolls a whole number of them)
GIF_PAD = 16                        # in-game px of empty canvas around a cell while it is tilted and raised


def snap(value, step):
    """Godot's snappedf: floor(value / step + 0.5) * step (not Python's banker's round)."""
    return math.floor(value / step + 0.5) * step


def bob_at(amplitude_px, cycle):
    """ActorAnimator.bob_at: 0 at the start of the period, the full amplitude half-way, snapped to BOB_STEP_PX."""
    return snap(amplitude_px * 0.5 * (1.0 - math.cos(math.tau * cycle)), BOB_STEP_PX)


def sway_at(amplitude_rad, cycle):
    """ActorAnimator.sway_at: 0 at the start, a full swing each way over the period, snapped to SWAY_STEP_RAD."""
    return snap(amplitude_rad * math.sin(math.tau * cycle), SWAY_STEP_RAD)


def clip_timeline(ls, clip, rate=1.0):
    """What the client shows over exactly ONE loop of [param clip], one entry per GIF tick: {'ticks': n, 'period_s', 'speed', 'frames': [(pose, bob_px, sway_rad)]}.
    walk / run: frame = floor(phase) of the clip at fps x rate, hop = two per cycle, rock = one swing per cycle, the ground moves at ref_speed x rate (world px / s).
    Any other clip (idle ...): its frames at fps, the idle bob at motion.idle_bob_hz (the period is the bob's when the clip has one frame)."""
    clips = ls.data.get('clips') or {}
    if clip not in clips:
        raise SpriteError('the set has no clip %r (clips: %s)' % (clip, ', '.join(clips) or 'none'))
    c = clips[clip]
    motion = ls.data.get('motion') or {}
    frames, fps, n = c['frames'], float(c['fps']), len(c['frames'])
    locomotion = clip in ('walk', 'run')
    hz = 0.0
    if locomotion:
        period = n / (fps * rate)
        amp_bob, amp_sway = float(motion.get('walk_bob_px', 0.0)), math.radians(float(motion.get('walk_sway_deg', 0.0)))
    else:
        hz = float(motion.get('idle_bob_hz', 0.0))
        amp_bob, amp_sway = float(motion.get('idle_bob_px', 0.0)), 0.0
        period = 1.0 / hz if (n == 1 and amp_bob > 0.0 and hz > 0.0) else n / (fps * rate)
    ticks = max(1, round(period * 1000.0 / GIF_TICK_MS))
    out = []
    for i in range(ticks):
        t = period * i / ticks
        phase = t * fps * rate
        pose = frames[int(phase) % n]
        if locomotion:
            bob, sway = bob_at(amp_bob, (phase / n * 2.0) % 1.0), sway_at(amp_sway, (phase / n) % 1.0)
        else:
            bob, sway = (bob_at(amp_bob, (hz * t) % 1.0) if amp_bob > 0.0 and hz > 0.0 else 0.0), 0.0
        out.append((pose, bob, sway))
    return {'ticks': ticks, 'period_s': period, 'speed': float(c.get('ref_speed', 0.0)) * rate if locomotion else 0.0, 'frames': out}


def _render(ls, direction, pose, bob_px, sway_rad, mag):
    """One frame of a direction at the in-game size x mag on a transparent canvas with GIF_PAD in-game px around the cell: the cell tilted about the feet by [param sway_rad]
    and raised by [param bob_px]. Returns (RGBA image, (feet x, feet y) on that canvas in canvas px)."""
    cell = _ingame(ls, ls.cell_for(direction, pose))
    h, w = cell.shape[:2]
    big = Image.fromarray(np.ascontiguousarray(cell), 'RGBA').resize((w * mag, h * mag), Image.BICUBIC)
    canvas = Image.new('RGBA', ((w + 2 * GIF_PAD) * mag, (h + 2 * GIF_PAD) * mag), (0, 0, 0, 0))
    canvas.alpha_composite(big, (GIF_PAD * mag, GIF_PAD * mag))
    feet = ((ls.pivot[0] * ls.scale + GIF_PAD) * mag, (ls.pivot[1] * ls.scale + GIF_PAD) * mag)
    if sway_rad:
        canvas = canvas.rotate(-math.degrees(sway_rad), resample=Image.BICUBIC, center=feet)            # PIL turns counter-clockwise, the shader's positive tilt leans right
    if bob_px:
        raised = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
        raised.alpha_composite(canvas, (0, 0), (0, int(round(bob_px * mag))))
        canvas = raised
    return canvas, feet


def _ground(draw, size, feet, mag, direction, offset, spacing):
    """The ground line under the feet with ticks that scroll against the walking direction (E: left, W: right) by [param offset] canvas px: a foot that slides on the
    ground drifts against the ticks. Any other direction (nobody draws them any more) gets the line only."""
    w = size[0]
    fy = feet[1]
    tick = 2 * mag
    draw.line([(0, fy), (w, fy)], fill=GIF_LINE)
    if direction in ('E', 'W'):
        sign = -1 if direction == 'E' else 1
        x = (offset * sign) % spacing
        while x < w:
            draw.line([(x, fy - tick), (x, fy + tick)], fill=GIF_TICK)
            x += spacing


def gif_frames(ls, clip='walk', direction=None, mag=4, rate=1.0, scroll=True):
    """({direction: [RGB frames]}, delay_ms) of [param direction] (default: E; W is its flipped mirror) over one loop of [param clip], cropped to the union
    of everything drawn plus GIF_MARGIN, with the feet line and the scrolling ground."""
    dirs = [d for d, _ in _rows(ls)]
    direction = direction or default_direction(ls)
    if direction not in dirs:
        raise SpriteError('the set cannot draw direction %r (it draws %s)' % (direction, ' '.join(dirs)))
    dirs = [direction]
    tl = clip_timeline(ls, clip, rate)
    rendered = {d: [_render(ls, d, pose, bob, sway, mag) for pose, bob, sway in tl['frames']] for d in dirs}
    feet = next(iter(rendered.values()))[0][1]
    hits = [np.nonzero(np.asarray(im)[..., 3] > 8) for fr in rendered.values() for im, _ in fr]
    hits = [(ys, xs) for ys, xs in hits if len(xs)]
    if not hits:
        raise SpriteError('every frame of the clip %r is empty' % clip)
    m = GIF_MARGIN * mag
    full = next(iter(rendered.values()))[0][0].size
    box = (max(0, min(int(xs.min()) for ys, xs in hits) - m), max(0, min(int(ys.min()) for ys, xs in hits) - m),
           min(full[0], max(int(xs.max()) for ys, xs in hits) + 1 + m), min(full[1], max(int(ys.max()) for ys, xs in hits) + 1 + m))
    size = (box[2] - box[0], box[3] - box[1])
    cfeet = (feet[0] - box[0], feet[1] - box[1])
    dist = tl['speed'] * tl['period_s'] * mag                                       # canvas px the ground moves in one loop
    spacing = float(GIF_SCROLL_STEP * mag)
    if dist > 0:
        spacing = dist / max(1, round(dist / spacing))
    out = {}
    for d in dirs:
        frames = []
        for i, (img, _) in enumerate(rendered[d]):
            base = Image.new('RGB', size, GIF_BG)
            dr = ImageDraw.Draw(base)
            if scroll and tl['speed'] > 0:
                _ground(dr, size, cfeet, mag, d, dist * i / tl['ticks'], spacing)
            else:
                dr.line([(0, cfeet[1]), (size[0], cfeet[1])], fill=GIF_LINE)
            tile = img.crop(box)
            base.paste(tile, (0, 0), tile)
            dr.text((4, 3), '%s %s' % (d, clip), fill=YELLOW, font=font(max(11, 3 * mag)))
            frames.append(base)
        out[d] = frames
    return out, GIF_TICK_MS


def save_gif(frames, path, delay_ms=GIF_TICK_MS):
    """An endlessly looping GIF with ONE palette for all frames (no colour flicker between frames), no dithering. Returns the path."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    w, h = frames[0].size
    sample = Image.new('RGB', (w, h * min(len(frames), 6)))
    for i, f in enumerate(frames[:6]):
        sample.paste(f, (0, i * h))
    pal = sample.quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    qs = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
    qs[0].save(path, save_all=True, append_images=qs[1:], duration=delay_ms, loop=0, optimize=False, disposal=1)
    return path


GIF_CLIPS = {'walk': 1.0, 'attack': 0.25, 'idle': 1.0}          # the clips of a character GIF and the speed relative to their fps (the two-frame attack would blink by otherwise)


def make_gifs(ls, out_dir, clip=None, direction=None, mag=4, rate=1.0):
    """GIF previews into [param out_dir]: `<clip>_<DIR>.gif` of [param direction] (default: E; `--direction W` shows the client's mirror) for [param clip], or for the
    walk, the attack and the idle when it is None (a clip the set lacks is left out). [param rate] multiplies the speed of every clip. Returns {name: path}."""
    out_dir = Path(out_dir)
    made = {}
    clips = ls.data.get('clips') or {}
    for cl in ([clip] if clip else [c for c in GIF_CLIPS if c in clips]):
        per, delay = gif_frames(ls, cl, direction, mag, rate * GIF_CLIPS.get(cl, 1.0))
        for d, frames in per.items():
            made['%s_%s' % (cl.upper(), d)] = save_gif(frames, out_dir / ('%s_%s.gif' % (cl, d)), delay)
    return made
