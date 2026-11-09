"""A stand-in for tools/map-agent/bin/map-agent.mjs for the tests: `python fake_map_agent.py <command> <map> [args]`; work root from MAP_AGENT_ROOT.
It keeps what it was asked in <root>/calls.log and writes just enough files (map.json, territory.json, out/*.client.json, a tiny bake) for mapdesign to run."""
import json
import math
import os
import re
import sys
from pathlib import Path

from PIL import Image

root = Path(os.environ['MAP_AGENT_ROOT'])
cmd, mid = sys.argv[1], sys.argv[2]
args = sys.argv[3:]
root.mkdir(parents=True, exist_ok=True)
with open(root / 'calls.log', 'a', encoding='utf-8') as f:
    f.write(json.dumps([cmd, mid] + args) + '\n')
work = root / mid


def reply(ok=True, result=None, diag=None):
    print(json.dumps({'ok': ok, 'command': cmd, 'map': mid, 'rev': 1, 'result': result or {}, 'diagnostics': diag or [], 'artifacts': []}))
    sys.exit(0 if ok else 1)


if cmd == 'init':
    spec = args[args.index('--territory') + 1]
    work.mkdir(parents=True)
    (work / 'map.json').write_text(json.dumps({'mapId': mid}))
    (work / 'territory.json').write_text(json.dumps({'spec': spec}))
    reply(result={'territory': spec})
elif cmd == 'apply':
    batch = json.loads(Path(args[0]).read_text(encoding='utf-8'))
    if batch.get('map') != mid:
        reply(False, diag=[{'level': 'error', 'message': 'header map %s is not %s' % (batch.get('map'), mid)}])
    (work / 'applied').mkdir(exist_ok=True)
    (work / 'applied' / Path(args[0]).name).write_text(json.dumps(batch))
    reply(result={'summary': {'ops': len(batch.get('ops', []))}})
elif cmd == 'validate':
    if (work / 'FAIL').exists():
        reply(False, diag=[{'level': 'error', 'message': 'VAL-999 fake error'}])
    reply(result={'summary': {'errors': 0, 'warnings': 1}})
elif cmd == 'compile':
    (work / 'out').mkdir(exist_ok=True)
    (work / 'out' / (mid + '.client.json')).write_text('{}')
    (work / 'out' / (mid + '.server.geojson')).write_text('{}')
    reply()
elif cmd == 'bake':
    spec = json.loads((work / 'territory.json').read_text())['spec']
    w, h, cx, cy = (float(v) for v in re.fullmatch(r'rect:(\d+)x(\d+)@(-?\d+),(-?\d+)', spec).groups())
    bake = work / 'out' / (mid + '.bake')
    (bake / 'lod0').mkdir(parents=True, exist_ok=True)
    ppu, span = 0.1, 5120.0                       # 512 px tiles at 0.1 px per unit
    x0, y0 = cx - w / 2, cy - h / 2
    cols, rows = math.ceil(w / span), math.ceil(h / span)
    tiles = []
    for c in range(cols):
        for r in range(rows):
            Image.new('RGB', (512, 512), (c * 40, r * 40, 100)).save(bake / 'lod0' / ('t_%d_%d.webp' % (c, r)), 'WEBP', lossless=True)
            tiles.append('lod0/t_%d_%d.webp' % (c, r))
    (bake / (mid + '.bake.json')).write_text(json.dumps({'tile': 512, 'outer_color': '#a8925f', 'lods': [{'cols': cols, 'rows': rows, 'px_per_unit': ppu, 'rect': [x0, y0, cols * span, rows * span], 'tiles': tiles}]}))
    reply()
else:
    reply(False, diag=[{'level': 'error', 'message': 'unknown command'}])
