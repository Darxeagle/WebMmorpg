import unittest

import numpy as np

import helpers
from sprite_pipeline import keyer, split
from sprite_pipeline.util import DIRS8, GRID_POSES


def alpha_of(img):
    rgba, _, _ = keyer.cut_key(np.asarray(img))
    return rgba[..., 3] / 255.0


class SplitTest(unittest.TestCase):
    def check_cells(self, masks, grid, size=704):
        cols, rows = grid
        for i, (name, m) in enumerate(masks.items()):
            ys, xs = np.nonzero(m)
            cx, cy = xs.mean(), ys.mean()
            self.assertEqual((int(cx * cols / size), int(cy * rows / size)), (i % cols, i // cols), name)

    def test_2x2(self):
        poses = GRID_POSES[(2, 2)]
        masks, warnings = split.split_figures(alpha_of(helpers.make_pose_sheet('E', poses, (2, 2))), 2, 2, poses)
        self.assertEqual(list(masks), poses)
        self.assertEqual(warnings, [])
        self.check_cells(masks, (2, 2))

    def test_3x2(self):
        poses = GRID_POSES[(3, 2)]
        masks, warnings = split.split_figures(alpha_of(helpers.make_pose_sheet('SE', poses, (3, 2))), 3, 2, poses)
        self.assertEqual(len(masks), 6)
        self.assertEqual(warnings, [])
        self.check_cells(masks, (3, 2))
        total = sum(int(m.sum()) for m in masks.values())
        self.assertGreater(total, 0)
        for a in masks:                                       # figures never share a pixel
            for b in masks:
                if a < b:
                    self.assertFalse((masks[a] & masks[b]).any(), (a, b))

    def test_4x2_turnaround(self):
        masks, warnings = split.split_figures(alpha_of(helpers.make_turnaround()), 4, 2, DIRS8)
        self.assertEqual(list(masks), DIRS8)
        self.assertEqual(warnings, [])
        self.check_cells(masks, (4, 2))

    def test_a_figure_may_cross_its_cell_border(self):
        poses = GRID_POSES[(3, 2)]
        masks, warnings = split.split_figures(alpha_of(helpers.make_pose_sheet('E', poses, (3, 2), reach=1.2)), 3, 2, poses)
        cell_w = 704 // 3
        strike = masks['strike']
        self.assertTrue(strike[:, 2 * cell_w:].any(), 'the lunge reaches into the neighbouring cell')
        self.assertTrue(strike[:, cell_w:2 * cell_w].any())
        self.assertEqual(warnings, [])                        # not a "touching" case: the gap to the neighbour is wide

    def test_touching_figures_are_cut_along_the_grid_lines_and_reported(self):
        poses = GRID_POSES[(3, 2)]
        img = helpers.make_pose_sheet('E', poses, (3, 2), reach=1.8)        # the lunge now touches the next figure
        masks, warnings = split.split_figures(alpha_of(img), 3, 2, poses)
        self.assertEqual(len(masks), 6)
        self.assertTrue(all(m.any() for m in masks.values()))
        self.assertTrue(any('cut along the grid lines' in w for w in warnings), warnings)

    def test_figures_closer_than_the_merge_distance_are_separated_by_a_tighter_merge(self):
        alpha = np.zeros((704, 704), np.float32)
        alpha[100:300, 100:352] = 1.0
        alpha[100:300, 355:600] = 1.0                         # a 3 px gap: the default merge distance glues them
        masks, warnings = split.split_figures(alpha, 2, 1, ['a', 'b'])
        self.assertTrue(masks['a'].any() and masks['b'].any())
        self.assertFalse((masks['a'] & masks['b']).any())
        self.assertTrue(any('closer than' in w for w in warnings), warnings)

    def test_a_missing_figure_is_an_error_naming_the_cell(self):
        poses = GRID_POSES[(2, 2)]
        img = helpers.make_pose_sheet('E', poses, (2, 2))
        arr = np.asarray(img).copy()
        arr[352:, :352] = helpers.KEY                         # blank the bottom-left cell
        with self.assertRaises(split.SplitError) as cm:
            split.split_figures(alpha_of(arr), 2, 2, poses)
        self.assertIn('windup', str(cm.exception))
        with self.assertRaises(split.SplitError):
            split.split_figures(np.zeros((64, 64), np.float32), 2, 2)

    def test_small_bits_go_to_the_nearest_figure_not_to_the_cell_they_lie_in(self):
        alpha = np.zeros((704, 704), np.float32)
        alpha[100:300, 100:300] = 1.0                         # figure a (cell 0)
        alpha[100:300, 400:600] = 1.0                         # figure b (cell 1)
        alpha[150:156, 360:366] = 1.0                         # a spark in b's half, closer to b
        alpha[150:156, 310:316] = 1.0                         # a spark in a's half, closer to a
        masks, _ = split.split_figures(alpha, 2, 1, ['a', 'b'])
        self.assertTrue(masks['b'][152, 362])
        self.assertTrue(masks['a'][152, 312])

    def test_two_parts_in_one_cell_are_a_warning_not_an_error(self):
        alpha = np.zeros((704, 704), np.float32)
        alpha[100:300, 100:250] = 1.0
        alpha[100:300, 280:330] = 1.0                         # a detached part (a floating weapon) of the same figure, big enough to count
        alpha[100:300, 400:600] = 1.0
        masks, warnings = split.split_figures(alpha, 2, 1, ['a', 'b'])
        self.assertTrue(masks['a'][150, 300])
        self.assertTrue(any('separate parts' in w for w in warnings), warnings)

    def test_figure_crop_masks_the_neighbours_out(self):
        poses = GRID_POSES[(2, 2)]
        rgba, _, _ = keyer.cut_key(np.asarray(helpers.make_pose_sheet('E', poses, (2, 2))))
        masks, _ = split.split_figures(rgba[..., 3] / 255.0, 2, 2, poses)
        fig, (x0, y0) = split.figure_crop(rgba, masks['idle'])
        self.assertEqual(float(fig[..., 3].max()), 255.0)
        self.assertEqual(fig.shape[2], 4)
        self.assertGreaterEqual(x0, 0)

    def test_grid_names_must_match(self):
        with self.assertRaises(split.SplitError):
            split.grid_names(2, 2, ['a', 'b'])


if __name__ == '__main__':
    unittest.main()
