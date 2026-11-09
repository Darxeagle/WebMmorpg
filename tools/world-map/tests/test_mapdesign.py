"""Level-design package tests: a fake map-agent (tests/fake_map_agent.py), no node, no Godot, no network. Run like the others:  python -B -m unittest discover -s tools/world-map/tests"""
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import core        # noqa: E402
import mapdesign   # noqa: E402
import server      # noqa: E402

FAKE = [sys.executable, str(Path(__file__).resolve().parent / 'fake_map_agent.py')]


class DesignTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.old_env = os.environ.get('MAP_AGENT_ROOT')
        os.environ['MAP_AGENT_ROOT'] = str(self.root / 'work')
        self.world = core.World.create(self.root / 'w1', settings={'size': '1408x1408', 'zoneSize': '1408x1408'})
        Image.new('RGB', (200, 200), (0, 120, 0)).save(self.root / 'pic.png')
        core.import_image(self.world, self.root / 'pic.png', 1, 0, 1, 1)         # (1,0) has a picture, so a design has something to follow

    def tearDown(self):
        if self.old_env is None:
            os.environ.pop('MAP_AGENT_ROOT', None)
        else:
            os.environ['MAP_AGENT_ROOT'] = self.old_env
        self.tmp.cleanup()

    def calls(self):
        return [json.loads(line) for line in (self.root / 'work' / 'calls.log').read_text().splitlines()]

    def designer_writes(self, rec, ops):
        """What the level-designer does: saves its batch where the brief says."""
        Path(rec['batch']).write_text(json.dumps({'version': 1, 'map': rec['mapId'], 'label': 'design', 'ops': ops}))

    def test_geometry_and_names(self):
        self.assertEqual(mapdesign.cell_prefix(1, 0), 'x1y0')
        self.assertEqual(mapdesign.cell_prefix(-2, 3), 'xm2y3')
        self.assertEqual(mapdesign.block_spec(self.world, 1, 0), 'rect:26400x26400@13200,4400')
        self.assertEqual(mapdesign.block_spec(self.world, -1, -1), 'rect:26400x26400@-4400,-4400')
        self.assertEqual(mapdesign.cell_rect(self.world, 1, 0), (8800, 0, 17600, 8800))
        self.assertEqual(mapdesign.cell_rect(self.world, 1, 0, 3), (0, -8800, 26400, 17600))
        self.assertEqual(mapdesign.map_id(self.world, -1, 2, 'd0007'), 'wm_w1_m1_2_d0007')

    def test_prepare_builds_the_context_map_and_the_package(self):
        rec = mapdesign.prepare(self.world, 1, 0, 'a river from the north', FAKE)
        self.assertEqual(rec['status'], 'prepared')
        calls = self.calls()
        self.assertEqual(calls[0][:4], ['init', rec['mapId'], '--territory', 'rect:26400x26400@13200,4400'])
        self.assertEqual([c[0] for c in calls], ['init', 'apply'])               # no neighbour has a design yet
        brief = Path(rec['brief']).read_text(encoding='utf-8')
        for must in (rec['mapId'], 'x 8800..17600, y 0..8800', 'Do NOT `init`, do NOT `publish`', 'x1y0-', 'a river from the north', 'rect:26400x26400@13200,4400'):
            self.assertIn(must, brief)
        self.assertIn('## Ground colours', brief)
        self.assertRegex(brief, r'- #[0-9a-f]{6} meadow: .*feather \d+, edge')      # the palette (with recommendations) comes from shared/maps/ground_palette.json
        for banned in (r'16', 'budget', 'limit', 'materials'):
            self.assertNotRegex(brief.lower(), banned)                     # the brief states no size limits and no material concept
        pkg = Path(rec['package'])
        self.assertTrue((pkg / 'refs' / 'centre.png').is_file())
        self.assertEqual(Image.open(pkg / 'refs' / 'context-3x3.png').size, (1800, 1800))
        self.assertEqual(self.world.cell(1, 0)['designPending'], rec['id'])
        self.assertEqual(sum(1 for n in rec['neighbours'] if n['state'] == 'empty'), 8)

    def test_finish_cuts_the_middle_square_and_stores_source_and_compiled(self):
        rec = mapdesign.prepare(self.world, 1, 0, cmd=FAKE)
        self.designer_writes(rec, [{'op': 'colorZone.add', 'as': 'x1y0-field', 'name': 'X1Y0 Field', 'shape': {'type': 'territory'}, 'color': '#aa8800'}])
        log = []
        done = mapdesign.finish(self.world, 1, 0, log.append, FAKE)
        self.assertEqual(done['status'], 'done')
        self.assertTrue(done['replayable'])
        self.assertEqual(log[0], 'validate --strict')
        self.assertEqual(self.world.state(1, 0), 'imported')                      # the picture layers are untouched
        self.assertEqual(self.world.active(1, 0, 'design'), rec['id'])
        pic = self.world.image(1, 0, 'design')
        self.assertEqual(pic.size[0], pic.size[1])
        # the bake tile under the centre point (13200, 4400): block x0 = 0, y0 = -8800, 5120 units per tile -> tile (2, 2) = (80, 80, 100)
        self.assertEqual(pic.getpixel((pic.width // 2, pic.height // 2)), (80, 80, 100))
        pkg = Path(rec['package'])
        for p in ('source/centre.json', 'source/map.json', 'compiled/block3x3.client.json', 'compiled/block3x3.server.geojson', 'run.json'):
            self.assertTrue((pkg / p).is_file(), p)
        self.assertNotIn('designPending', self.world.cell(1, 0))
        tiles = self.world.view()['cells']['1,0']['designTiles']                 # the page draws these at the game's resolution
        lod = tiles['lods'][0]
        self.assertEqual((lod['c0'], lod['c1'], lod['r0'], lod['r1']), (1, 3, 1, 3))      # 5120-unit tiles from the block corner (0, -8800): the square x 8800..17600 touches columns 1-3, y 0..8800 rows 1-3
        self.assertTrue((pkg / 'tiles' / 'lod0' / 't_2_1.webp').is_file())
        self.assertTrue(self.world.view()['cells']['1,0']['designed'])

    def test_revise_makes_a_new_version_from_the_edited_batch(self):
        rec = mapdesign.prepare(self.world, 1, 0, cmd=FAKE)
        self.designer_writes(rec, [{'op': 'colorZone.add', 'as': 'x1y0-a', 'name': 'X1Y0 A', 'shape': {'type': 'territory'}, 'color': '#aa8800'}])
        mapdesign.finish(self.world, 1, 0, cmd=FAKE)
        self.designer_writes(rec, [{'op': 'colorZone.add', 'as': 'x1y0-b', 'name': 'X1Y0 B', 'shape': {'type': 'territory'}, 'color': '#00aa88'}])      # the designer edits the SAME file
        rev = mapdesign.revise(self.world, 1, 0)
        self.assertNotEqual(rev['id'], rec['id'])
        self.assertEqual(rev['mapId'], rec['mapId'])
        self.assertEqual(rev['revisionOf'], rec['id'])
        self.assertEqual(json.loads(Path(rev['batch']).read_text())['ops'][0]['as'], 'x1y0-b')      # the new package carries the edited batch
        mapdesign.finish(self.world, 1, 0, cmd=FAKE)
        self.assertEqual(self.world.cell(1, 0)['design']['versions'], [rec['id'], rev['id']])
        self.assertEqual(self.world.active(1, 0, 'design'), rev['id'])
        with self.assertRaises(mapdesign.DesignError):
            mapdesign.revise(self.world, 5, 5)

    def test_a_failed_validate_stops_the_collect_and_keeps_the_pending_run(self):
        rec = mapdesign.prepare(self.world, 1, 0, cmd=FAKE)
        (self.root / 'work' / rec['mapId'] / 'FAIL').write_text('x')
        with self.assertRaises(mapdesign.DesignError) as cm:
            mapdesign.finish(self.world, 1, 0, cmd=FAKE)
        self.assertIn('fake error', str(cm.exception))
        self.assertEqual(self.world.cell(1, 0)['designPending'], rec['id'])
        self.assertIsNone(self.world.active(1, 0, 'design'))

    def test_collect_without_a_prepared_design_is_refused(self):
        with self.assertRaises(mapdesign.DesignError):
            mapdesign.finish(self.world, 1, 0, cmd=FAKE)

    def test_a_designed_neighbour_is_replayed_into_the_next_context_map(self):
        rec1 = mapdesign.prepare(self.world, 1, 0, cmd=FAKE)
        self.designer_writes(rec1, [{'op': 'colorZone.add', 'as': 'x1y0-field', 'name': 'X1Y0 Field', 'shape': {'type': 'territory'}, 'color': '#aa8800'}])
        mapdesign.finish(self.world, 1, 0, cmd=FAKE)
        rec2 = mapdesign.prepare(self.world, 2, 0, cmd=FAKE)
        table = {tuple(n['cell']): n['state'] for n in rec2['neighbours']}
        self.assertEqual(table[(1, 0)], 'design')
        self.assertEqual(table[(3, 0)], 'empty')
        applied = json.loads((self.root / 'work' / rec2['mapId'] / 'applied' / '1_0.json').read_text())
        self.assertEqual(applied['map'], rec2['mapId'])                          # the header was rewritten to the new map
        self.assertEqual(applied['ops'][0]['as'], 'x1y0-field')
        self.assertEqual(rec2['warnings'], [])
        self.assertIn('batch replayed', Path(rec2['brief']).read_text(encoding='utf-8'))

    def test_a_neighbour_batch_without_its_prefix_is_flagged(self):
        rec1 = mapdesign.prepare(self.world, 1, 0, cmd=FAKE)
        self.designer_writes(rec1, [{'op': 'colorZone.add', 'as': 'wash', 'name': 'Wash', 'shape': {'type': 'territory'}, 'color': '#aa8800'}])
        mapdesign.finish(self.world, 1, 0, cmd=FAKE)
        rec2 = mapdesign.prepare(self.world, 2, 0, cmd=FAKE)
        self.assertEqual(len(rec2['warnings']), 1)
        self.assertIn('prefix', rec2['warnings'][0])

    def test_stitch_picks_the_right_tiles(self):
        rec = mapdesign.prepare(self.world, 0, 0, cmd=FAKE)
        mapdesign.run_map_agent(['compile', rec['mapId']], FAKE)
        mapdesign.run_map_agent(['bake', rec['mapId']], FAKE)
        bake = self.root / 'work' / rec['mapId'] / 'out' / (rec['mapId'] + '.bake')
        img = mapdesign.stitch(bake, (-4400, -4400, 4400, 4400))                 # the centre square of cell (0,0)
        self.assertEqual(img.size, (880, 880))
        self.assertEqual(img.getpixel((0, 0)), (0, 0, 100))                      # (-4400,-4400): block starts at -8800, 4400 // 5120 = tile 0
        self.assertEqual(img.getpixel((879, 879)), (80, 80, 100))                # (4399, 4399): 13199 // 5120 = tile 2


class DesignApiTests(unittest.TestCase):
    """The same flow through the App methods the HTTP layer calls (prepare, collect in a thread, status)."""

    def test_prepare_then_collect_in_the_background(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = os.environ.get('MAP_AGENT_ROOT')
            os.environ['MAP_AGENT_ROOT'] = str(Path(tmp) / 'work')
            try:
                app = server.App(tmp, fake=True)
                app.map_agent_cmd = FAKE
                app.api_create({'id': 'w1'})
                rec = app.api_design_prepare({'id': 'w1', 'x': 0, 'y': 0})
                Path(rec['batch']).write_text(json.dumps({'version': 1, 'map': rec['mapId'], 'ops': []}))
                self.assertEqual(app.api_design_status({'id': 'w1'})['state'], 'idle')
                self.assertEqual(app.api_design_finish({'id': 'w1', 'x': 0, 'y': 0}), {'started': True})
                for _ in range(100):
                    if app.api_design_status({'id': 'w1'})['state'] != 'running':
                        break
                    time.sleep(0.1)
                st = app.api_design_status({'id': 'w1'})
                self.assertEqual(st['state'], 'done', st)
                self.assertTrue(app.api_world({'id': 'w1'})['cells']['0,0']['designed'])
                with self.assertRaises(core.WorldError):
                    mapdesign.finish(app.world('w1'), 5, 5, cmd=FAKE)         # no design was sent for this square
            finally:
                if old is None:
                    os.environ.pop('MAP_AGENT_ROOT', None)
                else:
                    os.environ['MAP_AGENT_ROOT'] = old


class RealBakeTests(unittest.TestCase):
    def test_stitch_reads_the_real_committed_hearthfield_bake_manifest(self):
        bake = core.REPO_DIR / 'shared' / 'maps' / 'hearthfield' / 'hearthfield.bake'
        if not bake.is_dir():
            self.skipTest('hearthfield.bake is not in this checkout')
        img = mapdesign.stitch(bake, (-8800, -8800, 0, 0), max_side=600)          # the town quadrant
        self.assertEqual(img.size, (600, 600))
        self.assertGreater(len({img.getpixel((x, y)) for x in range(0, 600, 60) for y in range(0, 600, 60)}), 20)      # real art, not a flat fill
