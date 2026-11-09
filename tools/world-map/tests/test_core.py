"""World-map tests: no network (a fake generator and a stub that pretends to be the paid one). Run:  python -B -m unittest discover -s tools/world-map/tests"""
import io
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import core      # noqa: E402
import server    # noqa: E402


class StubPaid(core.Generator):
    """Looks like the paid generator (network = True) and answers with a flat picture and a usage block."""
    name = 'stub'
    network = True

    def generate(self, request):
        w = int(request.size.split('x')[0])
        buf = io.BytesIO()
        Image.new('RGB', (w, w), (40, 120, 60)).save(buf, 'PNG')
        return core.GenResult(png=buf.getvalue(), usage={'input_tokens_details': {'text_tokens': 1000, 'image_tokens': 1000}, 'output_tokens': 255})


class WorldTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.world = core.World.create(self.root / 'w1', settings={'size': '1408x1408', 'zoneSize': '1408x1408'})
        self.fake = core.FakeGenerator()

    def tearDown(self):
        self.tmp.cleanup()

    def run_mode(self, mode, x=0, y=0, redo=(), gen=None):
        core.prepare(self.world, mode, x, y, redo)
        return core.send(self.world, 'test prompt', gen or self.fake)

    def test_plan_fills_the_whole_grid(self):
        r = self.run_mode('plan')
        self.assertEqual(len(r['cells']), 81)
        self.assertEqual(self.world.state(-4, -4), 'planned')
        self.assertEqual(self.world.state(4, 4), 'planned')
        self.assertEqual(self.world.state(5, 0), 'empty')
        self.assertEqual(self.world.image(0, 0, 'plan').size, (156, 156))        # 1408 / 9, rounded cell boxes

    def test_extend_fills_only_empty_squares_and_leaves_known_ones_alone(self):
        self.run_mode('plan')
        r = self.run_mode('extend', 4, 0)           # window x 0..8, y -4..4: x 0..4 known, x 5..8 new
        self.assertEqual(len(r['cells']), 4 * 9)
        self.assertEqual(self.world.cell(0, 0)['plan']['versions'], ['r0001'])
        self.assertEqual(self.world.cell(6, 0)['plan']['versions'], ['r0002'])
        self.assertEqual(self.world.state(8, 4), 'planned')

    def test_extend_with_nothing_to_fill_is_refused(self):
        self.run_mode('plan')
        with self.assertRaises(core.WorldError):
            core.prepare(self.world, 'extend', 0, 0)

    def test_redo_replaces_a_known_square_with_a_new_version(self):
        self.run_mode('plan')
        self.run_mode('extend', 0, 0, redo=[(1, 1)])
        self.assertEqual(self.world.cell(1, 1)['plan']['versions'], ['r0001', 'r0002'])
        self.assertEqual(self.world.cell(1, 1)['plan']['active'], 'r0002')
        self.world.set_active(1, 1, 'plan', 'r0001')
        self.assertEqual(self.world.active(1, 1, 'plan'), 'r0001')

    def test_zone_cuts_the_centre_half_and_marks_the_plan_stale_after_a_replan(self):
        self.run_mode('plan')
        r = self.run_mode('zone', 0, 0)
        self.assertEqual(r['cells'], [[0, 0]])
        self.assertEqual(self.world.state(0, 0), 'generated')
        self.assertEqual(self.world.image(0, 0, 'detail').size, (704, 704))      # the middle half of 1408: the square, the margin is half of each neighbour
        self.assertFalse(self.world.view()['cells']['0,0']['stale'])
        self.run_mode('extend', 0, 0, redo=[(0, 0)])
        self.assertTrue(self.world.view()['cells']['0,0']['stale'])

    def test_zone_without_a_plan_still_goes_out_with_what_there_is(self):
        self.world.add_overlay(self.png_of((255, 0, 0, 255)), 4400, 4400)
        d = core.prepare(self.world, 'zone', 0, 0)
        self.assertEqual((d['known'], d['overlays'], d['mask']), ([], 1, False))      # nothing known: no mask, the picture is the reference
        r = core.send(self.world, 'p', self.fake)
        self.assertEqual(self.world.state(0, 0), 'generated')

    def test_zone_tile_is_the_middle_half_of_the_answer(self):
        class Quadrants(core.Generator):
            name, network = 'quad', False

            def generate(self, request):
                w = int(request.size.split('x')[0])
                im = Image.new('RGB', (w, w), (255, 0, 0))
                im.paste(Image.new('RGB', (w // 2, w // 2), (0, 0, 255)), (w // 4, w // 4))      # blue exactly where the middle half is
                b = io.BytesIO()
                im.save(b, 'PNG')
                return core.GenResult(png=b.getvalue())
        self.run_mode('plan')
        core.prepare(self.world, 'zone', 2, 3)
        core.send(self.world, 'p', Quadrants())
        tile = self.world.image(2, 3, 'detail')
        self.assertEqual({tile.getpixel(p) for p in ((0, 0), (tile.width - 1, tile.height - 1), (tile.width // 2, 5))}, {(0, 0, 255)})

    def test_zone_collage_shows_the_neighbours_detail_and_the_centre_plan(self):
        self.run_mode('plan')
        self.run_mode('zone', 0, 0)
        img, known, unknown = core.build_collage(self.world, -1, -1, 3, 1408, (), zone_centre=(0, 0))
        self.assertEqual(len(known), 9)
        self.assertEqual(self.world.known_image(0, 0, plan_only=True).size, (156, 156))      # the centre is its plan, not the new detail

    def test_mask_is_transparent_only_over_the_squares_to_paint(self):
        self.run_mode('plan')
        d = core.prepare(self.world, 'zone', 0, 0)
        m = Image.open(self.world.root / 'runs' / '_draft' / 'mask.png')
        self.assertEqual(m.mode, 'RGBA')
        self.assertEqual(m.getpixel((700, 700))[3], 0)         # the centre square
        self.assertEqual(m.getpixel((100, 100))[3], 255)       # a neighbour
        self.assertTrue(d['mask'])
        d = core.prepare(self.world, 'extend', 4, 0)           # x 0..8: columns 0..4 known, 5..8 to paint
        m = Image.open(self.world.root / 'runs' / '_draft' / 'mask.png')
        self.assertEqual((m.getpixel((100, 700))[3], m.getpixel((1300, 700))[3]), (255, 0))
        self.world.data['settings']['useMask'] = False
        self.assertFalse(core.prepare(self.world, 'extend', 4, 0)['mask'])

    def test_a_plan_from_scratch_sends_no_mask(self):
        self.assertFalse(core.prepare(self.world, 'plan')['mask'])

    def test_collage_marks_unknown_squares_grey(self):
        img, known, unknown = core.build_collage(self.world, 0, 0, 9, 1408)
        self.assertEqual(len(unknown), 81)
        self.assertEqual(img.getpixel((700, 700)), core.BLANK)

    def test_budget_cap_refuses_a_paid_call_and_the_ledger_counts_real_cost(self):
        self.world.data['settings']['budgetUsd'] = 0.0
        core.prepare(self.world, 'plan')
        with self.assertRaises(core.WorldError):
            core.send(self.world, 'p', StubPaid())
        self.world.data['settings']['budgetUsd'] = 1.0
        r = core.send(self.world, 'p', StubPaid())
        self.assertAlmostEqual(r['costUsd'], (1000 * 5 + 1000 * 8 + 255 * 30) / 1e6, places=5)
        self.assertAlmostEqual(self.world.budget().spent(), r['costUsd'], places=5)

    def test_a_failed_call_is_recorded_and_spends_nothing(self):
        class Boom(core.Generator):
            name, network = 'boom', True

            def generate(self, request):
                raise core.GenerationError('down')
        core.prepare(self.world, 'plan')
        with self.assertRaises(core.WorldError):
            core.send(self.world, 'p', Boom())
        self.assertEqual(self.world.budget().spent(), 0)
        self.assertEqual(json.loads((self.world.root / 'runs' / 'r0001' / 'run.json').read_text())['status'], 'failed')

    def test_import_splits_a_picture_into_squares_and_seams_are_measured(self):
        src = self.root / 'src.png'
        left, right = Image.new('RGB', (100, 200), (200, 0, 0)), Image.new('RGB', (100, 200), (0, 0, 200))
        both = Image.new('RGB', (200, 200)); both.paste(left, (0, 0)); both.paste(right, (100, 0)); both.save(src)
        core.import_image(self.world, src, -1, -1, 2, 2)
        self.assertEqual(self.world.state(-1, -1), 'imported')
        s = core.seams(self.world)
        self.assertGreater(s['-1,-1,E']['ratio'], 50)          # red | blue: a hard seam
        self.assertEqual(s['-1,-1,S']['edge'], 0)              # red over red: none

    def test_estimate_follows_the_measured_costs(self):
        # real costs of the first session: 0.0214 (1408), 0.0257 (2048), 0.0336 (2880); the prompt of a zone call is about 330 text tokens
        prompt = 'x' * int(330 * 3.9)
        for px, real in ((1408, 0.0214), (2048, 0.0257), (2880, 0.0336)):
            self.assertAlmostEqual(core.estimate_cost(prompt, 1, 'low', px)['usd'], real, delta=real * 0.1)

    def png_of(self, color, size=(40, 20)):
        b = io.BytesIO()
        Image.new('RGBA', size, color).save(b, 'PNG')
        return b.getvalue()

    def test_pasted_pictures_go_under_the_tiles_at_the_right_place_and_rotation(self):
        unit = core.SQUARE_UNITS
        o = self.world.add_overlay(self.png_of((255, 0, 0, 255)), 0.5 * unit, 0.5 * unit)           # centre of cell (0,0)
        self.world.update_overlay(o['id'], {'w': unit})
        img, known, unknown = core.build_collage(self.world, -1, -1, 3, 300)
        self.assertEqual(img.getpixel((150, 150)), (255, 0, 0))              # the picture's centre is the centre of cell (0,0)
        self.assertEqual(img.getpixel((150, 150 - 24)), (255, 0, 0))         # 40 x 20 aspect: 100 px wide, 50 px tall, so 25 px above the centre
        self.assertEqual(img.getpixel((150, 150 - 30)), core.BLANK)          # above it: grey
        self.world.update_overlay(o['id'], {'rot': 90})
        img, _, _ = core.build_collage(self.world, -1, -1, 3, 300)
        self.assertEqual(img.getpixel((150, 150 - 40)), (255, 0, 0))         # turned a quarter: now tall (50 px each way), not wide
        self.assertEqual(img.getpixel((150 + 40, 150)), core.BLANK)
        # a known tile hides what is under it
        self.world.delete_overlay(o['id'])
        self.run_mode('plan')
        o = self.world.add_overlay(self.png_of((255, 0, 0, 255)), 0.5 * unit, 0.5 * unit)
        img, _, _ = core.build_collage(self.world, -1, -1, 3, 300)
        self.assertNotEqual(img.getpixel((150, 150)), (255, 0, 0))

    def test_pasted_pictures_are_counted_in_the_prompt_and_can_be_ordered_and_deleted(self):
        a = self.world.add_overlay(self.png_of((255, 0, 0, 255)), 0, 0)
        b = self.world.add_overlay(self.png_of((0, 0, 255, 255)), 0, 0)
        self.assertEqual(core.prepare(self.world, 'plan')['overlays'], 2)
        self.assertIn('pasted in by the world designer', core.prepare(self.world, 'plan')['prompt'])
        self.world.move_overlay(a['id'], 1)
        self.assertEqual([o['id'] for o in self.world.data['overlays']], [b['id'], a['id']])
        self.world.delete_overlay(a['id'])
        self.assertEqual(core.prepare(self.world, 'plan')['overlays'], 1)
        with self.assertRaises(core.WorldError):
            self.world.update_overlay('nope', {})

    def test_delete_key_clears_the_detail_first_then_the_plan(self):
        self.run_mode('plan')
        self.run_mode('zone', 0, 0)
        self.world.clear([(0, 0), (1, 1)], 'auto')
        self.assertEqual((self.world.state(0, 0), self.world.state(1, 1)), ('planned', 'empty'))
        self.world.clear([(0, 0)], 'auto')
        self.assertEqual(self.world.state(0, 0), 'empty')

    def test_tokens(self):
        t = self.world.add_token('player', None, 100, 200)
        self.assertEqual((t['kind'], t['name']), ('player', 'player'))
        self.world.update_token(t['id'], 5, 6)
        self.assertEqual(self.world.data['tokens'][0]['x'], 5.0)
        with self.assertRaises(core.WorldError):
            self.world.add_token('art', '../x.png', 0, 0)
        self.world.delete_token(t['id'])
        self.assertEqual(self.world.data['tokens'], [])
        png, ax, ay = core.player_token()
        self.assertEqual(Image.open(io.BytesIO(png)).size, (128, 112))

    def test_zone_calls_send_a_contact_sheet_of_the_reference_folder_as_one_extra_picture(self):
        folder = self.root / 'refs'
        folder.mkdir()
        for i, color in enumerate(((200, 0, 0), (0, 200, 0), (0, 0, 200))):
            Image.new('RGB', (300, 200), color).save(folder / ('m%d.jpg' % i))
        (folder / 'notes.txt').write_text('not a picture')
        self.world.data['settings'] = core.check_settings({**self.world.settings, 'zoneRefDir': str(folder)})
        d = core.prepare(self.world, 'zone', 0, 0)
        self.assertEqual(d['refs'], ['sheet.png'])
        self.assertIn('contact sheet', d['prompt'])
        with Image.open(self.world.root / 'runs' / '_draft' / 'ref_sheet.png') as sheet:
            self.assertEqual(sheet.size, (core.REF_SHEET_SIDE, core.REF_SHEET_SIDE))
        self.assertEqual(core.prepare(self.world, 'plan')['refs'], [])             # only zone calls get it
        self.assertEqual(core.prepare(self.world, 'zone', 0, 0)['estimate']['image_tokens'], 2 * core.REF_TOKENS)
        core.send(self.world, 'p', self.fake)
        self.assertEqual(json.loads((self.world.root / 'runs' / 'r0001' / 'run.json').read_text())['refs'], ['sheet.png'])
        with self.assertRaises(core.WorldError):
            core.check_settings({'zoneRefDir': str(self.root / 'nope')})

    def test_settings_are_validated(self):
        for bad in ({'size': '1408x1000'}, {'size': '99x99'}, {'zoneSize': '1000x1000'}, {'zoneSize': '5000x5000'}, {'quality': 'ultra'}, {'budgetUsd': 1000}):
            with self.assertRaises(core.WorldError):
                core.check_settings(bad)
        with self.assertRaises(core.WorldError):
            core.check_id('../x')


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.app = server.App(self.tmp.name, fake=True)
        self.srv = ThreadingHTTPServer(('127.0.0.1', 0), server.make_handler(self.app))
        self.base = 'http://127.0.0.1:%d' % self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.tmp.cleanup()

    def call(self, path, body=None, headers=None):
        h = dict(headers or {})
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h.setdefault('X-WorldMap', '1')
        try:
            with urllib.request.urlopen(urllib.request.Request(self.base + path, data=data, headers=h)) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def test_end_to_end_over_http_and_the_guards(self):
        self.assertEqual(self.call('/api/create', {'id': 'w1'}, headers={'X-WorldMap': ''})[0], 403)          # no header: refused
        self.assertEqual(self.call('/api/create', {'id': 'w1'})[0], 200)
        self.assertEqual(self.call('/api/prepare', {'id': 'w1', 'mode': 'plan'})[0], 200)
        code, body = self.call('/api/send', {'id': 'w1', 'prompt': 'hi'})
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(body)['status'], 'done')
        self.assertEqual(self.call('/files/w1/cells/0_0/plan-r0001.png')[0], 200)
        self.assertEqual(self.call('/files/w1/../w1/world.json')[0], 200)        # a ../ that stays inside the worlds folder is just a path
        self.assertEqual(self.call('/files/w1/..%2F..%2Fcore.py')[0], 404)        # one that leaves the world folder is not
        self.assertEqual(self.call('/static/..%2Fcore.py')[0], 404)
        self.assertEqual(self.call('/api/send')[0], 404)                          # state-changing calls are not GET
        self.assertEqual(self.call('/api/world?id=w1', headers={'Host': 'evil.example'})[0], 403)


if __name__ == '__main__':
    unittest.main()
