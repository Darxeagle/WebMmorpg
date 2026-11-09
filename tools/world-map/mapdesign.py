"""Level design of one square: package a zone square with its eight neighbours for the level-designer, then collect the finished map.

One design run = ONE temporary map-agent map whose territory is the 3x3 block around the square (rect:26400x26400 at the block's centre, so every coordinate stays an
absolute world unit and the centre square is the middle ninth). `prepare` creates that map, applies a ground wash, REPLAYS the stored source batch of every
neighbour that already has a design (not compiled data: the source), and writes a brief with reference pictures. The level-designer (started by the owner or by
Claude in a session, never by this tool) applies its batch for the centre to that map and writes the batch to `source/centre.json`. `finish` then validates,
compiles and bakes the whole 3x3 map, stitches the middle square out of the bake into a picture (the `design` layer of the cell) and stores source + compiled
snapshot per square. See README.md ("Level design of a square") and .claude/design/world-map/DECISIONS.md D21-D28.
"""
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

from PIL import Image, ImageDraw

import core
from core import WorldError, write_json

MAP_AGENT_CMD = ['node', str(core.REPO_DIR / 'tools' / 'map-agent' / 'bin' / 'map-agent.mjs')]
BLOCK = 3                                    # the design map covers BLOCK x BLOCK squares
BAKE_MAX_SIDE = 4500                         # the bake level used for the stitch: the finest one whose middle square is at most this wide
RENDER_SIDE = 2200                           # stored picture of a designed square
DEFAULT_WASH = '#7a8a52'


class DesignError(WorldError):
    pass


def work_root():
    return Path(os.environ.get('MAP_AGENT_ROOT') or core.REPO_DIR / 'tools' / 'map-agent' / 'work')


def run_map_agent(args, cmd=None, timeout=900):
    """Run one map-agent command (cwd = repo root) and return its JSON envelope; raises DesignError when the process cannot be read. A failed command comes back as ok=false."""
    proc = subprocess.run((cmd or MAP_AGENT_CMD) + [str(a) for a in args], cwd=str(core.REPO_DIR), capture_output=True, text=True, timeout=timeout, encoding='utf-8')
    try:
        return json.loads(proc.stdout)
    except ValueError:
        raise DesignError('map-agent %s printed no JSON (exit %s): %s' % (args[0], proc.returncode, (proc.stderr or proc.stdout)[:300]))


def need_ok(env, what):
    if not env.get('ok'):
        errs = [d.get('message', '') for d in env.get('diagnostics', []) if d.get('level') == 'error'][:5]
        raise DesignError('map-agent %s failed: %s' % (what, '; '.join(errs) or env.get('command')))
    return env


# ---------------------------------------------------------------- geometry and names

def cell_prefix(x, y):
    """Tag / name prefix of a cell, e.g. x1y0 or xm1y0 (negatives written m): every `as`, name and label a cell's batch makes starts with it, because tags are global in a map."""
    return 'x%sy%s' % (('m%d' % -x) if x < 0 else x, ('m%d' % -y) if y < 0 else y)


def map_id(world, x, y, run):
    return ('wm_%s_%s_%s' % (world.root.name.replace('-', '_'), cell_prefix(x, y)[1:].replace('y', '_', 1), run)).lower()


def block_spec(world, x, y):
    u = world.data['squareUnits']
    return 'rect:%dx%d@%d,%d' % (BLOCK * u, BLOCK * u, x * u + u // 2, y * u + u // 2)


def cell_rect(world, x, y, n=1):
    """(x0, y0, x1, y1) in world units of the n x n squares centred on cell (x, y)."""
    u, lo = world.data['squareUnits'], (n - 1) // 2
    return ((x - lo) * u, (y - lo) * u, (x - lo + n) * u, (y - lo + n) * u)


def neighbours(world, x, y):
    """The eight neighbours with what is known about each: design (a designed batch to replay), picture (only a generated picture), empty."""
    out = []
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx or dy:
                nx, ny = x + dx, y + dy
                src = design_source(world, nx, ny)
                out.append({'cell': [nx, ny], 'state': 'design' if src else ('picture' if world.known_image(nx, ny) is not None else 'empty'),
                            'bounds': list(cell_rect(world, nx, ny)), 'source': str(src) if src else None})
    return out


def design_source(world, x, y):
    """Path of the active design's replayable batch of a cell, or None (no design, or one that was only recorded as a map snapshot)."""
    run = world.active(x, y, 'design')
    p = world.design_dir(x, y, run) / 'source' / 'centre.json' if run else None
    return p if p and p.is_file() else None


def check_prefix(batch, prefix):
    """Warnings for ops of a neighbour's batch whose tag / name / label do not start with the cell's prefix (a replay would collide with other cells)."""
    bad = []
    p = prefix.lower()
    for op in batch.get('ops', []):
        for k in ('as', 'name'):
            v = op.get(k)
            if isinstance(v, str) and not re.sub(r'[^a-z0-9]', '', v.lower()).startswith(p):
                bad.append('%s=%r' % (k, v))
    return bad[:6]


def mean_colour(world, x, y):
    """Average colour of the known pictures of the 3x3 block (the context wash: ground, not paper, around the centre)."""
    px = []
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            im = world.known_image(x + dx, y + dy)
            if im is not None:
                px.append(im.resize((1, 1), Image.LANCZOS).getpixel((0, 0)))
    if not px:
        return DEFAULT_WASH
    return '#%02x%02x%02x' % tuple(round(sum(p[i] for p in px) / len(px)) for i in range(3))


# ---------------------------------------------------------------- prepare

def ground_palette():
    """The client's ground palette for the brief (shared/maps/ground_palette.json): what is roughly what colour, with the recommended `feather` (softness, px) and `edge` (pigment
    edge strength) and a shading hint per colour. Nothing about layers or limits."""
    p = core.REPO_DIR / 'shared' / 'maps' / 'ground_palette.json'
    if not p.is_file():
        return '(no palette file: use natural greens for grass, tans for earth and paving, blue-greens for water)'
    d = json.loads(p.read_text(encoding='utf-8'))
    out = []
    for c in d['colors']:
        out.append('- %s %s: %s (feather %s, edge %s). %s' % (c['color'], c['label'].lower(), c['note'], c.get('feather', '-'), c.get('edge', '-'), c.get('shade', '')))
    return '\n'.join(out)


BRIEF = """# World-map job: design the centre square {cell} of world `{world}` (map `{map_id}`)

This is a WORLD-MAP JOB, not a normal level-design task. Rules that override the usual workflow:
- Work only inside the existing map `{map_id}` (already created: territory `{spec}` = the 3x3 block, ground wash and Spawn exist). Do NOT `init`, do NOT `publish`,
  never pass `--force` or any `--allow-*`. Nothing is published; the world-map tool compiles and renders it afterwards.
- The map lives in the work root `{work_root}`. If your map tools do not know `{map_id}` you are in another checkout than the world-map tool: stop and tell the owner (do not create it again).
- Your result is ONE batch file for the centre square. Write it to `{batch_path}` and apply it to the map (`apply {map_id} {batch_path}`). Re-applying the same file replaces
  what it made (header `"prune": true`), so iterate by editing that file.

## Geometry (world units, y down; 1 unit is about 2.5 cm: a person is 72 units tall)
- The 3x3 block: x {bx0}..{bx1}, y {by0}..{by1}.
- THE CENTRE SQUARE you design: x {cx0}..{cx1}, y {cy0}..{cy1} ({side} x {side}). Everything you add belongs inside it, except road / river / forest edge ends that
  must run on across a border to meet the neighbour (go at most 800 units into the neighbour, never beyond).
- Do not use `{{"type":"territory"}}` shapes (they would cover all 9 squares); use explicit rects / polygons inside the centre.

## Naming (tags are global in a map; two cells using `wash` would replace each other)
- Every `as` tag starts with `{prefix}-` (e.g. `{prefix}-north-road`), every `name` with `{prefix_title} ` (e.g. "{prefix_title} North Road"), the header `label` is `{prefix} design`.
- Do NOT put a Spawn, camps or NPC homes in unless the owner asks below: the context batch already holds the one Spawn this map needs.

## Neighbours
{table}
Neighbours marked `design` are already IN the map (replayed from their source): read their roads, rivers and forest edges at the border with `query {map_id} list --rect ...`
(or by tag) and make yours meet them exactly. Neighbours marked `picture` have only a generated picture (see `refs/context-3x3.png`): match what the picture shows at the
border (roads, water, forest, ground colour) by eye; do not trace anything outside the centre. Empty neighbours: just make the border calm (open ground).

## Reference pictures (made by the world-map tool; look at them first)
- `{refs}/centre.png`: the generated picture of the centre square (follow it strongly: same layout of water, forest, hills, roads).
- `{refs}/context-3x3.png`: the 3x3 block, the centre outlined in the middle; it shows what the world around it looks like (generated pictures, and a big pasted map under the empty squares).
- `{refs}/gpt-zone-view.png` (when it exists): the picture the centre square was cut from: the square in its middle half and, around it, half of each neighbour as the image model imagined them. The best hint for what the borders should show.

## The world
{brief}
Style of the generated pictures: {style}

## Ground colours
Paint the ground with colour (`colorZone.add`, `paint.patches`, `paint.rings`, roads, with a `color`). Each zone may also set `feather` (softness of its edge in px), `edge` (strength of the\ndark pigment line at its border), `height` (above the ground when > 0: it casts a shadow shaped like the blob; below the ground when < 0: the shadow falls inside it) and `order` (default 0:\nzones are drawn by height, then order, then the order they were added; zones with identical colour, feather, edge, height and order merge into one blob). The palette below says what is roughly\nwhat colour and what feather, edge and shading to use; vary it freely, in patches and washes of close tones, as a painter would.
{palette}

Make the square rich and painterly: layered washes with watercolour edges, tonal variation everywhere, forests as many masses with clearings, fields with crop colours, roads of varying width,
buildings of different heights and roof colours, rocks, water edges.
{extra}
## Done looks like
`validate {map_id} --strict` has 0 errors; `compile {map_id}` is ok; you looked at `preview {map_id} --look parchment --crop=...` crops over the four borders of the centre
(+-800 units) and the seams are fine; the batch is saved at `{batch_path}`; your final report (what you made, what you could not match, warnings) is saved at `{report_path}`.
The owner then presses "Collect result" in the world-map page.
"""


def write_refs(world, x, y, pkg):
    """The reference pictures of a package: the centre's picture, the 3x3 mosaic (overlays under the squares) and the picture the square was cut from (the model's own
    view of the square and half of each neighbour: what it imagined around the square)."""
    refs = Path(pkg) / 'refs'
    refs.mkdir(parents=True, exist_ok=True)
    centre = world.known_image(x, y)
    if centre is not None:
        centre.save(refs / 'centre.png')
    mosaic(world, x, y).save(refs / 'context-3x3.png')
    run = world.active(x, y, 'detail')
    src = world.root / 'runs' / run / 'out.png' if run else None
    if src and src.is_file():
        with Image.open(src) as im:
            im.convert('RGB').resize((min(im.width, 2000), min(im.width, 2000)), Image.LANCZOS).save(refs / 'gpt-zone-view.png')


def prepare(world, x, y, extra='', cmd=None):
    """Create the 3x3 context map for the square, replay its designed neighbours, write the package. Returns the run record (paths, neighbour table, warnings, the line to start the designer with)."""
    with world.lock:
        run = world.next_run('d')
        pkg = world.design_dir(x, y, run)
        for sub in ('source', 'refs', 'neighbours'):
            (pkg / sub).mkdir(parents=True, exist_ok=True)
        mid, spec = map_id(world, x, y, run), block_spec(world, x, y)
        warnings = []
        need_ok(run_map_agent(['init', mid, '--territory', spec, '--name', 'WM %s %s,%s' % (world.root.name, x, y)], cmd), 'init')
        u = world.data['squareUnits']
        ctx = {'version': 1, 'map': mid, 'label': 'wm context', 'seed': 1, 'ops': [
            {'op': 'colorZone.add', 'as': 'ctx-wash', 'name': 'Context wash', 'shape': {'type': 'territory'}, 'color': mean_colour(world, x, y)},
            {'op': 'spawn.set', 'as': 'ctx-spawn', 'at': [x * u + u // 2, y * u + u // 2]}]}
        write_json(pkg / 'context.json', ctx)
        need_ok(run_map_agent(['apply', mid, pkg / 'context.json'], cmd), 'apply context')
        table = []
        for n in neighbours(world, x, y):
            nx, ny = n['cell']
            row = '- %s (%d,%d) x %d..%d, y %d..%d: **%s**' % (cell_prefix(nx, ny), nx, ny, *(n['bounds'][i] for i in (0, 2, 1, 3)), n['state'])
            if n['state'] == 'design':
                batch = json.loads(Path(n['source']).read_text(encoding='utf-8'))
                bad = check_prefix(batch, cell_prefix(nx, ny))
                if bad:
                    warnings.append('neighbour %s,%s: names without its prefix (%s): its tags may collide' % (nx, ny, ', '.join(bad)))
                batch['map'] = mid
                nb = pkg / 'neighbours' / ('%d_%d.json' % (nx, ny))
                write_json(nb, batch)
                env = run_map_agent(['apply', mid, nb], cmd)
                if not env.get('ok'):
                    warnings.append('neighbour %s,%s: its batch did not apply (%s)' % (nx, ny, '; '.join(d.get('message', '') for d in env.get('diagnostics', []) if d.get('level') == 'error')[:200]))
                    row += ' (REPLAY FAILED, treat as picture)'
                else:
                    row += ' (batch replayed into the map)'
            table.append(row)
        write_refs(world, x, y, pkg)
        bx0, by0, bx1, by1 = cell_rect(world, x, y, BLOCK)
        cx0, cy0, cx1, cy1 = cell_rect(world, x, y)
        batch_path, report_path = pkg / 'source' / 'centre.json', pkg / 'report.md'
        pre = cell_prefix(x, y)
        (pkg / 'brief.md').write_text(BRIEF.format(
            cell='%d,%d' % (x, y), world=world.root.name, work_root=work_root(), map_id=mid, spec=spec, batch_path=batch_path, report_path=report_path, bx0=bx0, bx1=bx1, by0=by0, by1=by1,
            cx0=cx0, cx1=cx1, cy0=cy0, cy1=cy1, side=cx1 - cx0, prefix=pre, prefix_title=pre.upper(), palette=ground_palette(), table='\n'.join(table), refs=pkg / 'refs', brief=world.data['brief'], style=world.data['style'],
            extra=('\n## Extra instructions from the owner\n%s\n' % extra.strip()) if extra.strip() else ''), encoding='utf-8')
        record = {'id': run, 'cell': [x, y], 'mapId': mid, 'territory': spec, 'status': 'prepared', 'createdAt': time.strftime('%Y-%m-%d %H:%M:%S'), 'warnings': warnings,
                  'neighbours': neighbours(world, x, y), 'package': str(pkg), 'brief': str(pkg / 'brief.md'), 'batch': str(batch_path),
                  'start': 'Use the level-designer agent. Its brief is %s . Follow it exactly (world-map job: no publish).' % (pkg / 'brief.md')}
        write_json(pkg / 'run.json', record)
        world.data['cells'].setdefault(core.key_of(x, y), {})['designPending'] = run
        world.save()
        return record


def revise(world, x, y):
    """The level-designer changed the map of an earlier design again (same map, same batch file): make a NEW run from it so that Collect adds a new version of the design
    layer instead of replacing the old one. The new package copies the brief, the references and the (edited) batch of the active design."""
    with world.lock:
        base = world.active(x, y, 'design')
        if not base:
            raise DesignError('this square has no design to revise: press "Send to level designer" first')
        old = world.design_dir(x, y, base)
        rec = json.loads((old / 'run.json').read_text(encoding='utf-8'))
        run = world.next_run('d')
        pkg = world.design_dir(x, y, run)
        shutil.copytree(old, pkg, ignore=shutil.ignore_patterns('compiled', 'run.json'))
        rec.update(id=run, status='prepared', revisionOf=base, package=str(pkg), brief=str(pkg / 'brief.md'), batch=str(pkg / 'source' / 'centre.json'),
                   createdAt=time.strftime('%Y-%m-%d %H:%M:%S'), warnings=[])
        rec.pop('finishedAt', None)
        write_json(pkg / 'run.json', rec)
        world.data['cells'][core.key_of(x, y)]['designPending'] = run
        world.save()
        return rec


def mosaic(world, x, y, side=1800):
    """The 3x3 block as one picture for the designer: pasted pictures under everything (a big map pasted under the world shows through the empty squares), then designed
    squares by their render, others by their best picture, the centre outlined."""
    img = Image.new('RGB', (side, side), core.BLANK)
    core.paste_overlays(world, img, x - 1, y - 1, BLOCK)
    for j in range(BLOCK):
        for i in range(BLOCK):
            cx, cy = x - 1 + i, y - 1 + j
            im = world.image(cx, cy, 'design') or world.known_image(cx, cy)
            if im is not None:
                (l, r), (t, b) = core.bounds(i, BLOCK, side), core.bounds(j, BLOCK, side)
                img.paste(im.resize((r - l, b - t), Image.LANCZOS), (l, t))
    d = ImageDraw.Draw(img)
    (l, r), (t, b) = core.bounds(1, BLOCK, side), core.bounds(1, BLOCK, side)
    d.rectangle((l, t, r, b), outline=(255, 160, 0), width=6)
    return img


# ---------------------------------------------------------------- finish

def stitch(bake_dir, rect, max_side=RENDER_SIDE):
    """Cut a world rectangle (x0, y0, x1, y1) out of a bake (`<id>.bake.json` + lodN/t_<col>_<row>.webp, 512 px tiles) as one picture. Uses the finest level whose
    cut is at most BAKE_MAX_SIDE wide, then scales down to max_side."""
    bake_dir = Path(bake_dir)
    man = json.loads((bake_dir / ('%s.bake.json' % bake_dir.name[:-len('.bake')])).read_text(encoding='utf-8')) if bake_dir.name.endswith('.bake') else None
    if man is None:
        raise DesignError('not a bake folder: %s' % bake_dir)
    x0, y0, x1, y1 = rect
    tile = man['tile']
    levels = sorted(man['lods'], key=lambda l: -l['px_per_unit'])
    lod = next((l for l in levels if (x1 - x0) * l['px_per_unit'] <= BAKE_MAX_SIDE), levels[-1])
    ppu = lod['px_per_unit']
    rx, ry = lod['rect'][0], lod['rect'][1]
    out = Image.new('RGB', (round((x1 - x0) * ppu), round((y1 - y0) * ppu)), man.get('outer_color', '#a8925f'))
    span = tile / ppu                                         # world units per tile
    for col in range(int((x0 - rx) // span), int((x1 - rx) // span) + 1):
        for row in range(int((y0 - ry) // span), int((y1 - ry) // span) + 1):
            if not (0 <= col < lod['cols'] and 0 <= row < lod['rows']):
                continue
            p = bake_dir / ('lod%d' % levels_index(man, lod)) / ('t_%d_%d.webp' % (col, row))
            if p.is_file():
                with Image.open(p) as t:
                    out.paste(t.convert('RGB'), (round((rx + col * span - x0) * ppu), round((ry + row * span - y0) * ppu)))
    if max(out.size) > max_side:
        out = out.resize((max_side, round(max_side * out.height / out.width)), Image.LANCZOS)
    return out


def export_tiles(bake_dir, rect, dest):
    """Copy the bake tiles that touch a world rectangle into `dest` (lodN/t_c_r.webp, same names as in the bake) and write `dest/tiles.json`, so the page can draw the square
    at the game's own resolution (lod0 = 1 px per unit) and pick the level by zoom, exactly like the client. Returns the manifest."""
    bake_dir, dest = Path(bake_dir), Path(dest)
    man = json.loads((bake_dir / ('%s.bake.json' % bake_dir.name[:-len('.bake')])).read_text(encoding='utf-8'))
    x0, y0, x1, y1 = rect
    out = {'tile': man['tile'], 'rect': list(rect), 'lods': []}
    for i, lod in enumerate(man['lods']):
        span = man['tile'] / lod['px_per_unit']
        rx, ry = lod['rect'][0], lod['rect'][1]
        c0, c1 = max(0, int((x0 - rx) // span)), min(lod['cols'] - 1, int((x1 - 1e-6 - rx) // span))
        r0, r1 = max(0, int((y0 - ry) // span)), min(lod['rows'] - 1, int((y1 - 1e-6 - ry) // span))
        (dest / ('lod%d' % i)).mkdir(parents=True, exist_ok=True)
        for c in range(c0, c1 + 1):
            for r in range(r0, r1 + 1):
                src = bake_dir / ('lod%d' % i) / ('t_%d_%d.webp' % (c, r))
                if src.is_file():
                    shutil.copy2(src, dest / ('lod%d' % i) / src.name)
        out['lods'].append({'index': i, 'ppu': lod['px_per_unit'], 'origin': [rx, ry], 'c0': c0, 'c1': c1, 'r0': r0, 'r1': r1})
    write_json(dest / 'tiles.json', out)
    return out


def levels_index(man, lod):
    return man['lods'].index(lod)


GODOT_DEFAULT = r'C:\Tools\Godot\Godot_v4.7.2-stable_win64_console.exe'


def godot_import_needed(client):
    """True when the client project's import cache is missing or older than its scripts: a checkout that never imported (no `ground_noise`, flat bakes, older versions of this
    tool) or whose scripts changed since (a merge brought a new `class_name` the cached class list does not know: the bake then fails with Parse Errors and draws flat colours)."""
    cache = client / '.godot' / 'global_script_class_cache.cfg'
    if not cache.is_file():
        return True
    newest = max((p.stat().st_mtime for p in (client / 'src').rglob('*.gd')), default=0)
    return newest > cache.stat().st_mtime


def ensure_godot_import(log, runner=subprocess.run):
    """Import the Godot client project headless when godot_import_needed (see there). Returns True when an import was run (the caller then forces the bake)."""
    client = core.REPO_DIR / 'clientGodot'
    if not client.is_dir() or not godot_import_needed(client):
        return False
    exe = os.environ.get('MAP_AGENT_GODOT') or os.environ.get('GODOT') or GODOT_DEFAULT
    if not Path(exe).is_file():
        raise DesignError('the Godot project in %s needs an import (the bake would draw flat colours) and Godot was not found: set MAP_AGENT_GODOT' % client)
    log('import the Godot project (scripts changed or never imported; a few minutes)')
    proc = runner([exe, '--headless', '--path', str(client), '--import'], cwd=str(client), capture_output=True, text=True, timeout=1800)
    if godot_import_needed(client):
        raise DesignError('the Godot import ran (exit %s) but the project cache is still older than its scripts' % proc.returncode)
    return True


def finish(world, x, y, log=lambda s: None, cmd=None):
    """Validate, compile and bake the context map of the pending design of (x, y), cut the middle square out, store source + compiled snapshot + picture, make it active."""
    with world.lock:
        run = (world.cell(x, y) or {}).get('designPending')
        if not run:
            raise DesignError('this square has no design in progress: press "Send to level designer" first')
        pkg = world.design_dir(x, y, run)
        record = json.loads((pkg / 'run.json').read_text(encoding='utf-8'))
    mid = record['mapId']
    log('validate --strict')
    env = run_map_agent(['validate', mid, '--strict'], cmd)
    summary = (env.get('result') or {}).get('summary') or {}
    if not env.get('ok'):
        raise DesignError('validate --strict found errors: %s' % '; '.join(d.get('message', '') for d in env.get('diagnostics', []) if d.get('level') == 'error')[:400])
    log('compile')
    need_ok(run_map_agent(['compile', mid], cmd), 'compile')
    imported = False
    if cmd is None:                      # a fake map-agent in the tests has no Godot behind it
        imported = ensure_godot_import(log)
    log('bake (a Godot window opens; about 4 minutes for a 3x3 map)')
    need_ok(run_map_agent(['bake', mid] + (['--force'] if imported else []), cmd, timeout=1800), 'bake')      # a bake made before the import is flat but 'fresh': force it
    out_dir = work_root() / mid / 'out'
    bake = out_dir / ('%s.bake' % mid)
    if not bake.is_dir():
        raise DesignError('the bake folder is missing: %s' % bake)
    log('cut the middle square out of the bake')
    picture = stitch(bake, cell_rect(world, x, y))
    log('copy the game-resolution tiles of the square')
    tiles = export_tiles(bake, cell_rect(world, x, y), world.design_dir(x, y, run) / 'tiles')
    with world.lock:
        comp = pkg / 'compiled'
        comp.mkdir(exist_ok=True)
        for name in ('%s.client.json' % mid, '%s.server.geojson' % mid):
            if (out_dir / name).is_file():
                shutil.copy2(out_dir / name, comp / name.replace(mid, 'block3x3'))
        for name in ('map.json', 'territory.json'):
            if (work_root() / mid / name).is_file():
                shutil.copy2(work_root() / mid / name, pkg / 'source' / name)
        record.update(status='done', tileLevels=len(tiles['lods']), replayable=(pkg / 'source' / 'centre.json').is_file(), validate=summary, finishedAt=time.strftime('%Y-%m-%d %H:%M:%S'))
        if not record['replayable']:
            record.setdefault('warnings', []).append('the designer did not save its batch at source/centre.json: only the map.json snapshot is stored; this square cannot be replayed into a neighbour\'s context')
        write_json(pkg / 'run.json', record)
        world.add_version(x, y, 'design', run, picture)
        world.data['cells'][core.key_of(x, y)].pop('designPending', None)
        world.save()
        return record
