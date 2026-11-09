import unittest

import numpy as np
from PIL import Image

import helpers
from sprite_pipeline import keyer


def disk_image(size=200, key=helpers.KEY, colour=(30, 90, 160), r=60, ring=None, noise=0):
    yy, xx = np.mgrid[0:size, 0:size]
    d = np.hypot(xx - size / 2, yy - size / 2)
    img = np.zeros((size, size, 3), np.uint8)
    img[:] = key
    if noise:
        rng = np.random.RandomState(1)
        img = np.clip(img.astype(int) + rng.randint(-noise, noise + 1, img.shape), 0, 255).astype(np.uint8)
    if ring is not None:
        img[d <= r + 2] = ring
    img[d <= r] = colour
    return img


class KeyerTest(unittest.TestCase):
    def test_key_is_detected_from_the_border_not_assumed(self):
        rgba, bg, spread = keyer.cut_key(disk_image())
        self.assertEqual([int(round(v)) for v in bg], list(helpers.KEY))        # (246, 5, 247), not FF00FF
        self.assertLess(spread, 1)
        self.assertEqual(rgba[2, 2, 3], 0)                                       # background is transparent
        self.assertEqual(rgba[100, 100, 3], 255)                                 # figure is opaque
        self.assertEqual(rgba.dtype, np.float32)

    def test_noisy_background_still_keys_and_reports_the_spread(self):
        rgba, bg, spread = keyer.cut_key(disk_image(noise=4))
        self.assertGreater(spread, 1)
        self.assertLess(spread, 18)
        self.assertEqual(rgba[2, 2, 3], 0)

    def test_other_key_colours(self):
        for key in ((0, 255, 0), (0, 255, 255)):
            rgba, bg, _ = keyer.cut_key(disk_image(key=key, colour=(200, 60, 40)))
            self.assertEqual(tuple(int(v) for v in bg), key)
            self.assertEqual(rgba[100, 100, 3], 255)
            self.assertEqual(rgba[2, 2, 3], 0)

    def test_explicit_key_overrides_the_border(self):
        rgba, bg, _ = keyer.cut_key(disk_image(), key=(246, 5, 247))
        self.assertEqual(tuple(bg), (246, 5, 247))

    def test_specks_are_removed(self):
        img = disk_image()
        img[5:8, 5:8] = (200, 200, 20)                  # a 3x3 speck
        rgba, _, _ = keyer.cut_key(img)
        self.assertEqual(rgba[6, 6, 3], 0)
        self.assertEqual(rgba[100, 100, 3], 255)

    def test_key_coloured_rim_is_despilled_but_a_pink_interior_is_kept(self):
        img = disk_image(ring=(200, 50, 200))           # a magenta-ish rim around the figure (key spill)
        img[95:105, 95:105] = (255, 10, 90)            # a legitimately hot-pink vial in the middle
        before = keyer.residual_key_px(np.dstack([img.astype(np.float32), np.full(img.shape[:2], 255.0)]), np.array(helpers.KEY))
        rgba, bg, _ = keyer.cut_key(img)
        self.assertLess(keyer.residual_key_px(rgba, bg), before)
        self.assertEqual(tuple(int(v) for v in rgba[100, 100, :3]), (255, 10, 90))      # kept by default
        rgba_all, _, _ = keyer.cut_key(img, despill_all=True)
        self.assertNotEqual(tuple(int(v) for v in rgba_all[100, 100, :3]), (255, 10, 90))   # despill_all is destructive (opt-in, callers warn)

    def test_empty_picture_does_not_crash(self):
        rgba, _, _ = keyer.cut_key(np.zeros((64, 64, 3), np.uint8) + np.array(helpers.KEY, np.uint8))
        self.assertEqual(float(rgba[..., 3].max()), 0.0)

    def test_pick_key_takes_the_hue_furthest_from_the_palette(self):
        self.assertEqual(keyer.pick_key(['#0000ff']), 'green')                   # blue: green is the furthest of the three
        self.assertEqual(keyer.pick_key(['#00ff00']), 'magenta')
        self.assertEqual(keyer.pick_key(['#ff00ff', '#8000ff']), 'green')        # pink / purple costume: not magenta
        self.assertEqual(keyer.pick_key([]), 'magenta')
        self.assertEqual(keyer.pick_key(['#303030', '#ffffff']), 'magenta')       # unsaturated colours do not count

    def test_flatten_on_key(self):
        rgba = Image.new('RGBA', (4, 4), (0, 0, 0, 0))
        rgba.putpixel((1, 1), (10, 200, 30, 255))
        flat = keyer.flatten_on_key(rgba, 'magenta')
        self.assertEqual(flat.getpixel((0, 0)), (255, 0, 255))
        self.assertEqual(flat.getpixel((1, 1)), (10, 200, 30))
        self.assertEqual(flat.mode, 'RGB')

    def test_cutouts_use_their_own_alpha(self):
        rgba = Image.new('RGBA', (64, 64), (0, 0, 0, 0))
        rgba.paste((20, 120, 200, 255), (20, 20, 44, 44))
        arr, bg, spread, mode = keyer.key_or_alpha(rgba)
        self.assertEqual((mode, bg), ('alpha', None))
        self.assertEqual(arr[30, 30, 3], 255)
        keyed = Image.fromarray(disk_image())
        self.assertEqual(keyer.key_or_alpha(keyed)[3], 'key')

    def test_key_hex(self):
        self.assertEqual(keyer.key_hex('magenta'), '#FF00FF')
        self.assertEqual(keyer.key_hex((246, 5, 247)), '#F605F7')


if __name__ == '__main__':
    unittest.main()
