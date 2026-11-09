import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

import helpers
from sprite_pipeline import export, review, setformat
from sprite_pipeline.util import POSES4


class ReviewTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        cls.lay, cls.master_json, _ = helpers.build_master(root, k=2, tail=False)
        cls.master = setformat.load_set(cls.master_json)
        cls.shipped_json = export.export_set(cls.master_json, root / 'shared')['set_json']
        cls.shipped = setformat.load_set(cls.shipped_json)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_all_five_sheets_are_made_and_fit_the_size_limit(self):
        for name, ls in (('master', self.master), ('shipped', self.shipped)):
            with tempfile.TemporaryDirectory() as out:
                made = review.make_all(ls, out)
                self.assertEqual(list(made), ['C1', 'C3', 'C4', 'C5', 'C6'], name)           # there is no rotation ring: a character has one row
                for key, path in made.items():
                    with Image.open(path) as im:
                        self.assertLessEqual(max(im.size), 1500, '%s %s %s' % (name, key, im.size))
                        self.assertGreater(min(im.size), 100)
                        self.assertEqual(im.mode, 'RGB')

    def test_a_subset_and_the_c3_direction(self):
        with tempfile.TemporaryDirectory() as out:
            made = review.make_all(self.shipped, out, direction='NE', which=['C1', 'C3'])
            self.assertEqual(sorted(made), ['C1', 'C3'])
            self.assertTrue(made['C3'].name.endswith('c3_direction_NE.png'))

    def test_c1_shows_the_compass_rows_the_set_can_draw_with_the_mirrored_ones_outlined(self):
        img = review.c1_set_sheet(self.shipped)
        cw, ch = self.shipped.cell
        rows = review._rows(self.shipped)
        self.assertEqual([d for d, _ in rows], ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'])
        self.assertEqual([m for _, m in rows if m], ['NE', 'E', 'SE'])
        scale = review.fit_scale(6 * cw, 8 * ch, review.MAX_EDGE - 56)
        tile_h = round(ch * scale)
        row_w = 56
        # the orange outline of a mirrored row (NW is row 5) is drawn along its left edge; a stored row (S) has the grey one
        px = img.getpixel((row_w, 22 + 5 * tile_h + 3))
        self.assertEqual(px, review.ORANGE)
        self.assertNotEqual(img.getpixel((row_w, 22 + 3)), review.ORANGE)

    def test_c1_mirrored_rows_are_the_flipped_stored_cells(self):
        d, p = 'E', 'strike'
        self.assertTrue((self.shipped.cell_for('W', p) == self.shipped.cells[(d, p)][:, ::-1]).all())

    def test_fit_scale(self):
        self.assertEqual(review.fit_scale(100, 100), 3.0)
        self.assertEqual(review.fit_scale(600, 600), 2.0)
        self.assertEqual(review.fit_scale(1200, 900), 1.0)
        self.assertAlmostEqual(review.fit_scale(3000, 1000), 0.5)

    def test_dominant_colours(self):
        cell = np.zeros((20, 20, 4), np.uint8)
        cell[:, :10] = (200, 30, 30, 255)
        cell[:, 10:16] = (30, 30, 200, 255)
        cols = review.dominant_colours(cell, 3)
        self.assertAlmostEqual(sum(s for _, s in cols), 1.0, places=5)
        self.assertEqual(len(cols), 2)
        self.assertGreater(cols[0][1], cols[1][1])
        self.assertEqual(review.dominant_colours(np.zeros((4, 4, 4), np.uint8)), [])

    def test_c4_is_magnified_nearest_neighbour_at_in_game_size(self):
        img = review.c4_ingame_strip(self.master)
        self.assertEqual(img.width % (6 * 3), 0)                                    # 6 poses, magnified 3x
        arr = np.asarray(img)
        tile = arr[:img.height // 5, :img.width // 6]                               # the first tile (S / idle)
        h3, w3 = tile.shape[:2]
        self.assertTrue((tile[24:h3 - 2:3] == tile[25:h3 - 1:3]).all())             # every source pixel is a 3 x 3 block (below the label)
        self.assertTrue((tile[24:h3 - 2:3] == tile[26:h3:3]).all())
        self.assertTrue((tile[24:, 0:w3 - 2:3] == tile[24:, 1:w3 - 1:3]).all())
        self.assertLessEqual(max(img.size), 1500)

    def test_the_forge_contact_sheet_has_one_numbered_row_per_candidate_at_one_scale(self):
        def cells(width):
            return {p: np.dstack([np.full((200, 160), c, np.uint8) for c in (200, 60, 60)] + [np.where(np.arange(160)[None, :] < width, 255, 0).astype(np.uint8) * np.ones((200, 1), np.uint8)])
                    for p in POSES4}
        img = review.contact_sheet([('c1', cells(80), 'QA 8 pass | BEST'), ('c2', cells(120), '')])
        self.assertEqual(img.mode, 'RGB')
        self.assertLessEqual(max(img.size), review.MAX_EDGE)
        one = review.contact_sheet([('c1', cells(80), '')])
        self.assertGreater(img.height, one.height)                                  # two rows are taller than one at the same scale

    def test_c3_with_an_explicit_reference(self):
        ref = np.zeros((300, 150, 4), np.uint8)
        ref[20:280, 40:110] = (255, 255, 255, 255)
        img = review.c3_direction(self.shipped, 'S', ref)
        without = review.c3_direction(self.shipped, 'S', None)
        self.assertGreater(img.width, without.width)


if __name__ == '__main__':
    unittest.main()
