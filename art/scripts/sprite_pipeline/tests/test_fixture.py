"""The checked-in contract fixture (tests/fixtures/sprite_set_fixture) is a valid, small set made by the pipeline."""
import tempfile
import unittest
from pathlib import Path

import numpy as np

import helpers
import make_fixture
from sprite_pipeline import setformat, validate
from sprite_pipeline.util import read_json

FIXTURE = make_fixture.FIXTURE_DIR


class FixtureTest(unittest.TestCase):
    def test_the_checked_in_fixture_validates_with_zero_errors(self):
        self.assertTrue((FIXTURE / 'set.json').is_file(), 'run: python -B sprite_pipeline/tests/make_fixture.py')
        report = validate.validate_path(FIXTURE / 'set.json')
        errors = [i for _, i in validate.all_issues(report) if i['level'] == 'error']
        self.assertEqual(errors, [])
        self.assertEqual(report['summary']['cells'], 30)

    def test_it_is_small_and_follows_the_default_shipped_numbers(self):
        total = sum(p.stat().st_size for p in FIXTURE.iterdir())
        self.assertLess(total, 100 * 1024, 'the fixture must stay under 100 KB')
        d = read_json(FIXTURE / 'set.json')
        self.assertEqual((d['id'], d['format'], d['scale'], d['cell'], d['pivot']), ('synthetic_hero', 1, 1.0, [128, 112], [64, 104]))
        self.assertEqual(d['face'], {'stored': ['S', 'SE', 'E', 'NE', 'N'], 'mirror': {'SW': 'SE', 'W': 'E', 'NW': 'NE'}})
        self.assertEqual(d['sheets'][0]['poses'], ['idle', 'step_a', 'step_b', 'windup', 'strike', 'hit'])
        self.assertEqual(d['sheets'][0]['size'], [768, 560])
        self.assertEqual(sorted(d['clips']), ['attack', 'hit', 'idle', 'walk'])
        self.assertEqual(setformat.validate_set(d), [])

    def test_the_cells_can_be_told_apart_by_colour_and_dots(self):
        ls = setformat.load_set(FIXTURE / 'set.json')
        for d, want in helpers.TORSO.items():
            if d not in ls.stored:
                continue
            px = ls.cells[(d, 'idle')]
            solid = px[px[..., 3] == 255][:, :3].astype(int)
            near = (np.abs(solid - np.array(want)).max(axis=1) <= 6).sum()
            self.assertGreater(near, 100, d)                                      # the torso colour of that direction is the biggest flat area
        a = ls.cells[('S', 'idle')][..., 3].sum()
        b = ls.cells[('S', 'strike')][..., 3].sum()
        self.assertNotEqual(a, b)

    def test_regeneration_is_deterministic(self):
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            ra, rb = make_fixture.build(Path(a) / 'x'), make_fixture.build(Path(b) / 'x')
            self.assertEqual(ra['atlas'].name, rb['atlas'].name)
            self.assertEqual(ra['atlas'].read_bytes(), rb['atlas'].read_bytes())
            self.assertEqual(ra['set_json'].read_bytes(), rb['set_json'].read_bytes())


if __name__ == '__main__':
    unittest.main()
