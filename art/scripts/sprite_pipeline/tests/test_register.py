import unittest

import numpy as np

import helpers
from sprite_pipeline import metrics
from sprite_pipeline.register import RegisterConfig, register_direction
from sprite_pipeline.util import SpriteError

RAW_K = 0.5                 # permissive HeroSpriteSet thresholds for the small hand-made figures


def fig(height=100, width=40, bar=0, bar_y=0.4, margin=4, bottom_pad=4):
    """A hand-made figure crop (float RGBA, margin around it): a head, a body and optionally a horizontal bar (a lunging weapon) to the right."""
    w = width + bar + 2 * margin + 20
    arr = np.zeros((height + margin + bottom_pad, w, 4), np.float32)
    x0 = margin + 10
    arr[margin:margin + 20, x0 + 5:x0 + width - 5] = (230, 200, 160, 255)                         # head
    arr[margin + 20:margin + height, x0:x0 + width] = (60, 90, 200, 255)                          # body + legs
    if bar:
        y = margin + int(height * bar_y)
        arr[y:y + 6, x0 + width:x0 + width + bar] = (110, 80, 40, 255)
    return arr


def cfg(**kw):
    return RegisterConfig(k=2, **kw)


def bottom_of(cell):
    return metrics.measure(cell[..., 3] / 255.0, metrics.rule_k(cell.shape[0]))[1]


class RegisterTest(unittest.TestCase):
    def test_default_numbers_match_the_settled_decisions(self):
        c = RegisterConfig()
        self.assertEqual((c.k, c.cell, c.height, c.pad, c.border, c.quantum), (6, (768, 672), 432, 48, 36, 96))
        self.assertEqual((c.cell[0] // 2, c.cell[1] - c.pad), (384, 624))          # pivot of the master; shipped pivot [64, 104]

    def test_one_scale_for_every_pose(self):
        cells, info = register_direction({'idle': fig(100), 'tall': fig(200)}, cfg(figure_height=60), RAW_K)
        ratio = info['poses']['tall']['height'] / info['poses']['idle']['height']
        self.assertAlmostEqual(ratio, 2.0, delta=0.03)                              # no per-pose rescale: a pose twice as tall in the raw stays twice as tall
        self.assertAlmostEqual(info['poses']['idle']['height'], 60, delta=1)
        self.assertIsNone(info['grown'])

    def test_idle_is_exactly_the_figure_height_and_feet_stand_on_one_line(self):
        c = cfg()
        figs = {'idle': fig(100), 'step_a': fig(90, bottom_pad=10), 'windup': fig(80, bar=30, bottom_pad=20), 'strike': fig(70, bar=40)}
        cells, info = register_direction(figs, c, RAW_K)
        pivot = info['pivot']
        self.assertEqual(pivot, [128, 208])
        self.assertAlmostEqual(info['poses']['idle']['height'], 144, delta=1)
        for name, cell in cells.items():
            self.assertEqual(cell.shape, (224, 256, 4))
            self.assertEqual(cell.dtype, np.uint8)
            self.assertAlmostEqual(bottom_of(cell), pivot[1], delta=1, msg=name)

    def test_idle_torso_centre_is_the_pivot_and_the_others_follow_their_offsets(self):
        figs = {'idle': fig(100), 'strike': fig(100)}
        cells, info = register_direction(figs, cfg(pose_offsets={'strike': 0.1}), RAW_K)
        pivot_x = info['pivot'][0]
        self.assertEqual(pivot_x, info['cell'][0] // 2)
        kk = metrics.rule_k(224)
        self.assertAlmostEqual(metrics.measure(cells['idle'][..., 3] / 255.0, kk)[2], pivot_x, delta=1.0)
        self.assertAlmostEqual(metrics.measure(cells['strike'][..., 3] / 255.0, kk)[2], pivot_x + 0.1 * 144, delta=1.5)
        self.assertEqual(info['poses']['strike']['offset_px'], 14)

    def test_offsets_are_bounded(self):
        with self.assertRaises(SpriteError) as cm:
            register_direction({'idle': fig()}, cfg(pose_offsets={'strike': 0.2}), RAW_K)
        self.assertIn('exceeds', str(cm.exception))

    def test_the_cell_grows_instead_of_the_figure_shrinking(self):
        base = register_direction({'idle': fig(100), 'strike': fig(100)}, cfg(), RAW_K)
        cells, info = register_direction({'idle': fig(100), 'strike': fig(100, bar=700)}, cfg(), RAW_K)
        self.assertIsNotNone(info['grown'])
        self.assertTrue(any('grow' in w and 'NOT shrunk' in w for w in info['warnings']), info['warnings'])
        w, h = info['cell']
        self.assertGreater(w, 256)
        self.assertEqual(w % 32, 0)                                                 # the shipped cell stays a multiple of 16
        self.assertEqual(info['pivot'][0], w // 2)                                  # and the pivot stays mirror-safe
        self.assertEqual(info['scale'], base[1]['scale'])                           # same scale ...
        self.assertEqual(info['poses']['idle']['area'], base[1]['poses']['idle']['area'])   # ... same idle pixels
        for name, cell in cells.items():
            self.assertGreaterEqual(min(metrics.clearance(cell[..., 3])), cfg().border, name)   # the border survives the growth

    def test_a_tall_pose_grows_the_cell_upwards(self):
        cells, info = register_direction({'idle': fig(100), 'windup': fig(100, bar=10)}, cfg(figure_height=200), RAW_K)
        self.assertGreater(info['cell'][1], 224)
        self.assertEqual(info['cell'][1] % 32, 0)
        self.assertEqual(info['cell'][1] - info['pivot'][1], 16)                    # the pad below the feet is unchanged

    def test_balance_centres_a_lunge_within_the_bound(self):
        figs = {'idle': fig(100), 'strike': fig(100, bar=220)}
        _, plain = register_direction(figs, cfg(), RAW_K)
        _, bal = register_direction(figs, cfg(balance=True), RAW_K)
        p, b = plain['poses']['strike'], bal['poses']['strike']
        self.assertLess(abs(b['left'] + b['right']), abs(p['left'] + p['right']))
        self.assertLessEqual(abs(b['offset_px']), int(0.15 * 144))
        self.assertEqual(bal['poses']['idle']['offset_px'], 0)                      # the idle pose is never moved
        self.assertTrue(bal['config']['balance'])

    def test_the_border_is_kept_on_all_sides(self):
        cells, info = register_direction({'idle': fig(100), 'step_a': fig(100, bar=60)}, cfg(), RAW_K)
        for cell in cells.values():
            self.assertGreaterEqual(min(metrics.clearance(cell[..., 3])), cfg().border - 1)

    def test_idle_is_required_and_an_empty_figure_is_an_error(self):
        with self.assertRaises(SpriteError):
            register_direction({'strike': fig()}, cfg(), RAW_K)
        with self.assertRaises(SpriteError):
            register_direction({'idle': np.zeros((50, 50, 4), np.float32)}, cfg(), RAW_K)

    def test_config_round_trips_through_json(self):
        c = RegisterConfig(k=3, pose_offsets={'strike': -0.05}, balance=True)
        self.assertEqual(RegisterConfig.from_json(c.to_json()).to_json(), c.to_json())

    def test_synthetic_sheet_registers_end_to_end(self):
        from sprite_pipeline import ingest
        poses = ['idle', 'step_a', 'step_b', 'windup', 'strike', 'hit']
        img = helpers.make_pose_sheet('SE', poses, (3, 2))
        cells, info = ingest.ingest_poses(img, 'SE', (3, 2), poses, cfg())
        self.assertEqual(list(cells), poses)
        self.assertAlmostEqual(info['poses']['idle']['height'], 144, delta=1)
        self.assertEqual(info['mode'], 'key')
        self.assertEqual(info['key'], list(helpers.KEY))
        self.assertEqual(info['warnings'], [])


if __name__ == '__main__':
    unittest.main()
