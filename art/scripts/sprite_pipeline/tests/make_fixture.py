"""Regenerates tests/fixtures/sprite_set_fixture/ : a small SYNTHETIC set produced by the pipeline itself (synthetic raw sheets -> ingest -> assemble -> export),
for the lead to hand to the client stream as a contract check (clientGodot/tests/fixtures/sprite_set_fixture/set.json).

    cd art/scripts && python -B sprite_pipeline/tests/make_fixture.py

What is in it (so a contract test can tell cells apart): id synthetic_hero, format 1, cell [128, 112], pivot [64, 104], 6 poses (idle, step_a, step_b, windup, strike,
hit) x 5 stored directions (S, SE, E, NE, N), SW / W / NW mirrored from SE / E / NE. The torso colour is per DIRECTION (S blue, SE green, E orange, NE teal, N red),
a white nose triangle on the head points where the figure faces (S down, E right, N up ...), the number of white dots on the torso is the POSE index + 1, the
weapon (yellow ball on a stick) is in a different place in every pose. The figure is ~56 px tall (a small figure keeps the atlas under 100 KB).
"""
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import helpers                                              # noqa: E402  (also puts art/scripts on sys.path)
from sprite_pipeline import export                          # noqa: E402

FIXTURE_DIR = helpers.FIXTURES / 'sprite_set_fixture'
MASTER_REF = 'art/sprites/masters/synthetic_hero/master.json'


def build(out_dir=FIXTURE_DIR):
    """Write set.json + the hashed atlas of the synthetic set into [param out_dir] (emptied first); returns the export result."""
    out_dir = Path(out_dir)
    with tempfile.TemporaryDirectory() as tmp:
        lay, master, _ = helpers.build_master(tmp, k=2, tail=False, sid='synthetic_hero', figure=56, generator='synthetic', quality='none')
        stage = Path(tmp) / 'shared'
        res = export.export_set(master, stage, master_ref=MASTER_REF)
        if out_dir.exists():
            shutil.rmtree(out_dir)
        out_dir.mkdir(parents=True)
        for name in ('set.json', res['atlas'].name):
            shutil.copyfile(res['dir'] / name, out_dir / name)
    res['dir'] = out_dir
    res['set_json'] = out_dir / 'set.json'
    res['atlas'] = out_dir / res['atlas'].name
    return res


if __name__ == '__main__':
    r = build()
    print('wrote %s (%d bytes of atlas)' % (r['dir'], r['bytes']))
