import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

import helpers
from sprite_pipeline import export, metrics, setformat
from helpers import STORED5
from sprite_pipeline.util import POSES6, read_json, sha256_file


class AssembleExportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.lay, cls.master_json, cls.report = helpers.build_master(cls.root, k=2)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_master_layout_follows_the_set_format_at_k_times_the_resolution(self):
        d = read_json(self.master_json)
        self.assertEqual(d['scale'], 0.5)
        self.assertEqual(d['cell'], [256, 224])
        self.assertEqual(d['pivot'], [128, 208])
        self.assertEqual(d['face']['stored'], STORED5)
        self.assertEqual(d['face']['mirror'], {'SW': 'SE', 'W': 'E', 'NW': 'NE'})
        self.assertEqual(d['sheets'][0]['poses'], POSES6)
        self.assertEqual(d['sheets'][0]['size'], [6 * 256, 5 * 224])
        with Image.open(self.master_json.parent / 'master.png') as im:
            self.assertEqual(im.size, (1536, 1120))
            self.assertEqual(im.mode, 'RGBA')
        self.assertEqual(setformat.validate_set(d, 'master'), [])
        self.assertEqual(d['meta']['k'], 2)
        self.assertEqual(d['meta']['generator'], 'external')                 # no generation log: honest, not invented

    def test_every_direction_has_the_same_idle_height_and_the_correction_is_reported(self):
        for h in self.report['idle_heights'].values():
            self.assertAlmostEqual(h, 144, delta=1)
        reg = read_json(self.master_json)['meta']['registration']
        self.assertEqual(set(reg), set(STORED5))
        # SE was drawn 4% taller than S and N 4% smaller: the corrections are the inverse
        self.assertLess(reg['SE']['correction'], 1.0)
        self.assertGreater(reg['N']['correction'], 1.0)
        self.assertAlmostEqual(reg['S']['correction'] * 1.0, 1.0, delta=0.03)

    def test_master_validates_clean(self):
        ls = setformat.load_set(self.master_json)
        from sprite_pipeline import validate
        rep = validate.validate_loaded(ls)
        self.assertEqual(rep['summary']['errors'], 0, [i for _, i in validate.all_issues(rep) if i['level'] == 'error'])

    def test_export_round_trip(self):
        with tempfile.TemporaryDirectory() as out:
            res = export.export_set(self.master_json, out)
            d = read_json(res['set_json'])
            self.assertEqual(d['scale'], 1.0)
            self.assertEqual(d['cell'], [128, 112])
            self.assertEqual(d['pivot'], [64, 104])
            self.assertEqual(d['pivot'][0], d['cell'][0] / 2)                    # mirror-safe
            self.assertEqual(d['sheets'][0]['size'], [768, 560])
            self.assertEqual(setformat.validate_set(d), [])
            atlas = res['atlas']
            self.assertEqual(atlas.name, '%s.%s.png' % (d['id'], sha256_file(atlas)[:8]))     # content-hashed name
            self.assertEqual(d['sheets'][0]['file'], atlas.name)
            self.assertEqual(setformat.validate_files(d, atlas.parent), [])
            with Image.open(atlas) as im:
                self.assertEqual(im.size, (768, 560))
                self.assertEqual(im.mode, 'RGBA')
            self.assertEqual(d['meta']['k'], 2)
            self.assertEqual(d['meta']['master_sha256'], sha256_file(self.master_json.parent / 'master.png'))
            self.assertEqual(d['clips'], read_json(self.master_json)['clips'])
            ls = setformat.load_set(res['set_json'])
            self.assertEqual(len(ls.cells), 30)

    def test_export_is_deterministic_same_input_same_bytes(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            ra, rb = export.export_set(self.master_json, a), export.export_set(self.master_json, b)
            self.assertEqual(ra['atlas'].name, rb['atlas'].name)
            self.assertEqual(ra['atlas'].read_bytes(), rb['atlas'].read_bytes())
            self.assertEqual(ra['set_json'].read_bytes(), rb['set_json'].read_bytes())

    def test_the_figures_keep_their_feet_on_the_pivot_after_the_resize(self):
        with tempfile.TemporaryDirectory() as out:
            ls = setformat.load_set(export.export_set(self.master_json, out)['set_json'])
            for (d, p), cell in ls.cells.items():
                m = metrics.figure_metrics(cell[..., 3] / 255.0, metrics.rule_k(112))
                self.assertLessEqual(abs(m['bottom'] - 104), 1, (d, p))
            idle = metrics.figure_metrics(ls.cells[('S', 'idle')][..., 3] / 255.0, metrics.rule_k(112))
            self.assertAlmostEqual(idle['height'], 72, delta=1.5)
            self.assertAlmostEqual(idle['torso_x'], 64, delta=1.0)

    def test_rgb_under_alpha_zero_is_bled_not_black(self):
        cell = np.zeros((224, 256, 4), np.uint8)
        cell[40:200, 90:170] = (210, 130, 30, 255)                                # an orange block, RGB under alpha 0 is (0, 0, 0)
        small = export.downscale_cell(cell, 2)
        ring = np.zeros(small.shape[:2], bool)
        ring[17:20, 45:85] = True                                                 # the rows right above the block (it starts at row 20 after the resize)
        plain = np.asarray(Image.fromarray(cell, 'RGBA').resize((128, 112), Image.LANCZOS))
        black = ring & (plain[..., 3] == 0)
        self.assertTrue(black.any())
        self.assertTrue((plain[black][:, :3] == 0).all(), 'a plain resize leaves black under alpha 0 (the fringe the export must remove)')
        sel = ring & (small[..., 3] < 24)
        self.assertTrue(sel.any())
        self.assertTrue((np.abs(small[sel][:, :3].astype(int) - (210, 130, 30)) <= 3).all())

    def test_the_resize_ripple_of_the_border_is_cleared(self):
        cell = np.zeros((224, 256, 4), np.uint8)
        cell[30:200, 60:200] = (50, 80, 200, 255)
        cell[0:3, :, 3] = 6                                                       # faint noise on the master's edge
        small = export.downscale_cell(cell, 2)
        self.assertEqual(int(small[:4, :, 3].max()), 0)
        self.assertEqual(int(small[:, :4, 3].max()), 0)

    def test_bundle_to_copies_the_two_files_and_prune_removes_old_atlases(self):
        with tempfile.TemporaryDirectory() as out, tempfile.TemporaryDirectory() as bundle:
            stale = Path(out) / 'synth_hero' / 'synth_hero.00000000.png'
            stale.parent.mkdir(parents=True)
            stale.write_bytes(b'old')
            other = Path(out) / 'synth_hero' / 'notes.txt'
            other.write_text('keep')
            res = export.export_set(self.master_json, out, prune=True, bundle_to=bundle)
            self.assertEqual(sorted(p.name for p in Path(bundle).iterdir()), sorted([res['atlas'].name, 'set.json']))
            self.assertTrue((Path(bundle) / 'set.json').read_bytes() == res['set_json'].read_bytes())
            self.assertFalse(stale.exists())
            self.assertTrue(other.exists())
            self.assertTrue(res['atlas'].exists())

    def test_assemble_refuses_what_it_cannot_build(self):
        from sprite_pipeline import assemble
        from sprite_pipeline.util import SpriteError
        with tempfile.TemporaryDirectory() as out:
            with self.assertRaises(SpriteError) as cm:
                assemble.assemble(self.lay.work('synth_hero'), 'synth_hero', out, STORED5 + ['W'])
            self.assertIn('not ingested', str(cm.exception))
            with self.assertRaises(SpriteError):
                assemble.assemble(self.lay.work('synth_hero'), 'synth_hero', out, STORED5, ['idle', 'dance'])


class GrowthTest(unittest.TestCase):
    def test_a_direction_with_a_long_lunge_grows_the_common_cell_and_the_others_are_repadded(self):
        with tempfile.TemporaryDirectory() as tmp:
            lay, master, rep = helpers.build_master(tmp, k=2, cell=(96, 112), reach={'E': 1.25})     # a narrow cell and one long lunge
            d = read_json(master)
            self.assertGreater(d['cell'][0], 192)
            self.assertEqual(d['cell'][0] % 32, 0)
            self.assertEqual(d['pivot'][0] * 2, d['cell'][0])
            self.assertTrue(any('grow' in w or 'cell is' in w for w in rep['warnings']), rep['warnings'])
            ls = setformat.load_set(master)
            for k, cell in ls.cells.items():                                      # every figure still stands on the pivot after the re-padding
                m = metrics.figure_metrics(cell[..., 3] / 255.0, metrics.rule_k(ls.cell[1]))
                self.assertLessEqual(abs(m['bottom'] - ls.pivot[1]), 1, k)
            with tempfile.TemporaryDirectory() as out:
                shipped = read_json(export.export_set(master, out)['set_json'])
                self.assertEqual(shipped['cell'][0] % 16, 0)
                self.assertEqual(shipped['pivot'][0], shipped['cell'][0] / 2)
                self.assertEqual(setformat.validate_set(shipped), [])

    def test_default_k_gives_the_settled_master_numbers(self):
        with tempfile.TemporaryDirectory() as tmp:
            lay, master, rep = helpers.build_master(tmp, k=6, directions=['S', 'E', 'N'])
            d = read_json(master)
            self.assertEqual((d['cell'], d['pivot'], d['scale']), ([768, 672], [384, 624], 1 / 6))
            for h in rep['idle_heights'].values():
                self.assertAlmostEqual(h, 432, delta=1)
            with tempfile.TemporaryDirectory() as out:
                shipped = read_json(export.export_set(master, out)['set_json'])
                self.assertEqual((shipped['cell'], shipped['pivot'], shipped['sheets'][0]['size']), ([128, 112], [64, 104], [768, 336]))


if __name__ == '__main__':
    unittest.main()
