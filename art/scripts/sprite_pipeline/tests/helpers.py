"""Test doubles: synthetic raw sheets (coloured stick-ish figures on a flat key colour), a fake transport, and a guard that makes any network access fail.

The synthetic figures are built so a reader of a contact sheet can tell what is what: the torso colour is per DIRECTION, a white "nose" triangle on the head
points where the figure faces, and the number of white dots on the torso is the POSE index + 1. Idea from RpgGodot backend/tests/helpers.make_raw_sheet.
"""
import base64
import contextlib
import io
import json
import socket
import sys
from pathlib import Path

from PIL import Image, ImageDraw

SCRIPTS = Path(__file__).resolve().parents[2]
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

from sprite_pipeline import cli                                         # noqa: E402  (after the sys.path line above)
from sprite_pipeline.util import DIRS8, POSES6                          # noqa: E402

KEY = (246, 5, 247)                 # what the API really returns (not exactly FF00FF)
FIXTURES = Path(__file__).resolve().parent / 'fixtures'
EXAMPLE_BRIEF = FIXTURES / 'example_brief.json'                         # a valid brief with an archetype, a palette, a weapon and two pose phrases
STORED5 = ['S', 'SE', 'E', 'NE', 'N']                                    # the synthetic multi-row sets of the format tests (the format still allows 1..8 rows; real characters have one: E)
MIRRORS3 = {'SW': 'SE', 'W': 'E', 'NW': 'NE'}

# --------------------------------------------------------------------------------------------------------------------------- no network, ever
_real_connect = socket.socket.connect


def _no_net(*a, **k):
    raise RuntimeError('network access attempted in a test')


socket.socket.connect = _no_net
socket.create_connection = _no_net
socket.getaddrinfo = _no_net

# --------------------------------------------------------------------------------------------------------------------------- synthetic figures
TORSO = {'S': (30, 90, 160), 'SE': (30, 150, 80), 'E': (210, 130, 30), 'NE': (20, 150, 150), 'N': (150, 30, 30), 'NW': (130, 140, 40), 'W': (120, 80, 50), 'SW': (70, 90, 120)}
NOSE = {'S': (0, 1), 'SE': (0.7, 0.7), 'E': (1, 0), 'NE': (0.7, -0.7), 'N': (0, -1), 'NW': (-0.7, -0.7), 'W': (-1, 0), 'SW': (-0.7, 0.7)}
# pose -> (back leg dx, front leg dx, weapon end dx, weapon end height, lean), all in units of H
POSE = {
    'idle': (-0.07, 0.07, 0.12, 0.62, 0.0),
    'step_a': (-0.12, 0.10, 0.08, 0.45, 0.02),
    'step_b': (-0.04, 0.14, 0.08, 0.45, 0.03),
    'windup': (-0.14, 0.05, -0.18, 0.78, -0.03),
    'strike': (-0.18, 0.12, 0.42, 0.34, 0.05),
    'hit': (-0.05, 0.05, 0.00, 0.22, -0.06),
    # the walk sheet (after the six above: the dots = index + 1 keep their meaning for those)
    'contact_a': (-0.16, 0.14, 0.08, 0.45, 0.02),       # wide stride
    'passing_a': (-0.02, 0.03, 0.08, 0.52, 0.00),       # legs together
    'contact_b': (-0.13, 0.17, 0.08, 0.45, 0.03),
    'passing_b': (-0.03, 0.02, 0.08, 0.52, 0.01),
    'idle_b': (-0.06, 0.08, 0.12, 0.62, 0.0),
    'walk': (-0.12, 0.10, 0.08, 0.45, 0.02),            # the one drawn walk frame of a character (= step_a); last, so the dots of the older poses keep their number
}
POSE_NAMES = list(POSE)
WALK_SHEET = ['idle', 'contact_a', 'passing_a', 'contact_b', 'passing_b', 'idle_b']     # row-major cells of a 3x2 walk sheet


def draw_figure(d, direction, pose, cx, base, H, reach=1.0, tail=False):
    """One figure standing with its soles on y = base, torso centred on cx; H is the nominal height (the figure is ~0.9 H tall)."""
    bl, fl, wx, wh, lean = POSE[pose]
    wx = wx * reach if wx > 0.3 else wx
    cx = cx + lean * H
    col = TORSO[direction]
    lw, lh = 0.09 * H, 0.32 * H
    outline = (10, 10, 10)
    d.rectangle([cx + min(bl, fl) * H - lw / 2, base - 0.36 * H, cx + max(bl, fl) * H + lw / 2, base - 0.28 * H], fill=(90, 55, 30), outline=outline, width=2)   # hips
    for dx in (bl, fl):                                                   # legs
        x = cx + dx * H
        d.rectangle([x - lw / 2, base - lh, x + lw / 2, base], fill=(90, 55, 30), outline=outline, width=2)
    if tail:
        d.polygon([(cx - 0.10 * H, base - 0.66 * H), (cx - 0.42 * H, base - 0.42 * H), (cx - 0.22 * H, base - 0.28 * H), (cx - 0.10 * H, base - 0.34 * H)],
                  fill=(20, 60, 100), outline=outline)
    d.rectangle([cx - 0.10 * H, base - 0.70 * H, cx + 0.10 * H, base - 0.30 * H], fill=col, outline=outline, width=2)      # torso
    hx, hy, hr = cx, base - 0.80 * H, 0.095 * H
    d.ellipse([hx - hr, hy - hr, hx + hr, hy + hr], fill=(225, 200, 165), outline=outline, width=2)                       # head
    nx, ny = NOSE[direction]
    d.polygon([(hx + nx * hr * 1.5, hy + ny * hr * 1.5), (hx + nx * hr * 0.4 - ny * hr * 0.5, hy + ny * hr * 0.4 + nx * hr * 0.5),
               (hx + nx * hr * 0.4 + ny * hr * 0.5, hy + ny * hr * 0.4 - nx * hr * 0.5)], fill=(250, 250, 250), outline=outline)
    wxp, wyp = cx + wx * H, base - wh * H
    d.line([cx + 0.08 * H, base - 0.52 * H, wxp, wyp], fill=(110, 80, 40), width=max(3, int(0.03 * H)))                   # weapon
    r = 0.035 * H
    d.ellipse([wxp - r, wyp - r, wxp + r, wyp + r], fill=(240, 220, 60), outline=outline, width=2)
    dot = max(2, int(0.022 * H))
    for i in range(POSE_NAMES.index(pose) + 1):                                                                           # pose index + 1 dots
        x = cx - 0.07 * H + (i % 3) * 0.07 * H
        y = base - 0.62 * H + (i // 3) * 0.07 * H
        d.ellipse([x - dot, y - dot, x + dot, y + dot], fill=(255, 255, 255))


def make_pose_sheet(direction, poses, grid, size=704, key=KEY, height=1.0, reach=1.0, tail=True, sink=None):
    """A raw pose sheet: the figures of [param poses] in row-major order of the [param grid] cells (cols, rows). [param height] scales the figures
    (to test the per-direction equalisation), [param reach] stretches the strike lunge (beyond the cell border when large), [param sink] drops the
    sole line by that many px for the poses named in it ({pose: px})."""
    img = Image.new('RGB', (size, size), key)
    d = ImageDraw.Draw(img)
    cols, rows = grid
    cw, ch = size // cols, size // rows
    H = 0.80 * ch * height
    for i, pose in enumerate(poses):
        ox, oy = (i % cols) * cw, (i // cols) * ch
        base = oy + 0.93 * ch + (sink or {}).get(pose, 0)
        draw_figure(d, direction, pose, ox + 0.42 * cw, base, H, reach, tail=(pose == 'strike' and tail))
    return img


def make_turnaround(size=704, key=KEY, heights=None):
    """The 4 x 2 turnaround: the idle pose in 8 directions (row 1 S SE E NE, row 2 N NW W SW) in portrait cells."""
    img = Image.new('RGB', (size, size), key)
    d = ImageDraw.Draw(img)
    cw, ch = size // 4, size // 2
    for i, n in enumerate(DIRS8):
        h = (heights or {}).get(n, 1.0)
        draw_figure(d, n, 'idle', (i % 4) * cw + 0.5 * cw, (i // 4) * ch + 0.93 * ch, 0.80 * ch * h)
    return img


def png_of(img):
    buf = io.BytesIO()
    img.save(buf, 'PNG')
    return buf.getvalue()


def write_raws(folder, size=704, key=KEY, grid=(3, 2), poses=None, tail=True):
    """The whole synthetic input of a multi-row test set: pose_<DIR>.png for the 5 stored directions. Heights differ a little per direction
    so the registration has something to equalise. Returns {name: Path}."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    poses = poses or {(3, 2): POSES6, (2, 2): ['idle', 'step_a', 'windup', 'strike']}[grid]
    heights = {'S': 1.0, 'SE': 1.04, 'E': 0.98, 'NE': 1.0, 'N': 0.96}
    out = {}
    for dname, h in heights.items():
        make_pose_sheet(dname, poses, grid, size, key, h, tail=tail).save(folder / ('pose_%s.png' % dname))
        out[dname] = folder / ('pose_%s.png' % dname)
    return out


# --------------------------------------------------------------------------------------------------------------------------- fake API
class FakeResponse:
    def __init__(self, status=200, body=None, text=None):
        self.status_code = status
        self._body = body
        self.text = text if text is not None else (json.dumps(body) if body is not None else '')

    def json(self):
        if self._body is None:
            raise ValueError('no json')
        return self._body


def ok_response(png, usage=None):
    return FakeResponse(200, {'created': 1, 'background': 'opaque', 'size': '1408x1408', 'quality': 'low',
                              'data': [{'b64_json': base64.b64encode(png).decode('ascii'), 'generation_id': 'g-1'}],
                              'usage': usage or {'input_tokens': 3542, 'input_tokens_details': {'image_tokens': 2048, 'text_tokens': 1494}, 'output_tokens': 255}})


class FakeTransport:
    """Scripted answers (a list of FakeResponse or exceptions); records every call (the key is in headers: tests assert it never leaks elsewhere)."""

    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []

    def __call__(self, url, data, files, headers, timeout):
        self.calls.append({'url': url, 'data': dict(data), 'n_files': len(files or []), 'files': [(f[1][0], len(f[1][1].getvalue())) for f in files or []], 'headers': dict(headers)})
        a = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(a, Exception):
            raise a
        return a


# --------------------------------------------------------------------------------------------------------------------------- whole-pipeline builders
def run(root, *args):
    """The command line on a sprites root: (exit code, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = cli.main(['--sprites-root', str(root)] + [str(a) for a in args])
    return code, out.getvalue(), err.getvalue()


def build_master(root, k=2, size=704, grid=(3, 2), directions=None, tail=True, heights=None, reach=None, balance=False, sid='synth_hero', cell=(128, 112), figure=72, generator=None, quality=None):
    """Synthetic raws -> ingest every direction -> assemble (the five rows of STORED5 unless [param directions] says otherwise). Returns (layout, master.json path, assemble report). [param reach] {direction: reach}
    stretches that direction's strike lunge; [param k] small keeps the tests fast (k=2: cell 256x224, figure 144 px)."""
    from sprite_pipeline import assemble, ingest
    from sprite_pipeline.cli import Layout
    from sprite_pipeline.register import RegisterConfig
    from sprite_pipeline.util import GRID_POSES
    lay = Layout(Path(root))
    poses = GRID_POSES[tuple(grid)]
    cfg = RegisterConfig(k=k, balance=balance, shipped_cell=cell, shipped_figure=figure)
    hs = heights or {'S': 1.0, 'SE': 1.04, 'E': 0.98, 'NE': 1.0, 'N': 0.96}
    for d in directions or STORED5:
        img = make_pose_sheet(d, poses, grid, size, KEY, hs.get(d, 1.0), (reach or {}).get(d, 1.0), tail=tail)
        cells, info = ingest.ingest_poses(img, d, grid, poses, cfg)
        ingest.write_direction(lay.work(sid), d, cells, info)
    report = assemble.assemble(lay.work(sid), sid, lay.master(sid), directions or STORED5, mirror=MIRRORS3, generator=generator, quality=quality)
    return lay, lay.master(sid) / 'master.json', report
