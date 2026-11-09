"""Unit tests of the local character sheet tools (no ComfyUI, no network): python -B -m unittest discover -s local_sheet/tests   (from art/scripts)."""
import sys
import unittest
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import qwen_sheet  # noqa: E402
import bake_variant  # noqa: E402
import sheet_fx  # noqa: E402
import sprite_look  # noqa: E402


def disc_cell(radius=120, size=(640, 520), whisker=False):
    """A grey disc with a dark rim on a transparent cell; optionally a 2 px whisker pointing away from it."""
    img = Image.new('RGBA', size, (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx, cy = size[0] // 2 - 60, size[1] // 2
    d.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=(30, 30, 30, 255))
    d.ellipse([cx - radius + 10, cy - radius + 10, cx + radius - 10, cy + radius - 10], fill=(190, 190, 190, 255))
    if whisker:
        d.line([cx + radius - 5, cy, cx + radius + 150, cy], fill=(20, 20, 20, 255), width=2)
    return img, cx, cy


def opaque_width(img, row, level=200):
    a = np.asarray(img.getchannel('A'))[row]
    xs = np.nonzero(a > level)[0]
    return int(xs[-1] - xs[0] + 1)


class FxTests(unittest.TestCase):
    def test_layers_are_padded_and_the_glow_is_white(self):
        cell, cx, cy = disc_cell()
        body, glow = sheet_fx.fx_cell(cell)
        self.assertEqual(body.size, (cell.width + 2 * sheet_fx.PAD, cell.height + 2 * sheet_fx.PAD))
        self.assertEqual(glow.size, body.size)
        g = np.asarray(glow)
        self.assertTrue((g[..., :3] == 255).all(), 'the baked glow carries no colour')
        self.assertGreater(g[..., 3].max(), 200)
        self.assertLess(g[0, 0, 3], 5)

    def test_outline_sits_outside_the_figure(self):
        cell, cx, cy = disc_cell()
        body, _ = sheet_fx.fx_cell(cell)
        a = np.asarray(body.getchannel('A'))
        edge_x = cx + sheet_fx.PAD + 120
        self.assertGreater(a[cy + sheet_fx.PAD, edge_x + sheet_fx.K // 2], 200)     # inside the 1 game px outline
        self.assertLess(a[cy + sheet_fx.PAD, edge_x + 6 * sheet_fx.K], 255)         # soft glow further out, not a solid band

    def test_outline_colour_is_the_same_for_every_sprite(self):
        light = Image.new('RGBA', (400, 300), (0, 0, 0, 0))
        ImageDraw.Draw(light).ellipse([100, 60, 300, 240], fill=(240, 220, 90, 255))
        dark, cx, cy = disc_cell(size=(400, 300))
        for cell in (light, dark):
            body, _ = sheet_fx.fx_cell(cell, black=(0.0001, 0.0))                  # no black glow: only the outline is left outside the figure
            a = np.asarray(body)
            ys, xs = np.nonzero(a[..., 3] > 250)
            right = xs.max()
            px = a[ys[xs == right][0], right]
            self.assertEqual(tuple(px[:3]), sheet_fx.OUTLINE)

    def test_whiskers_do_not_become_a_black_wedge(self):
        cell, cx, cy = disc_cell(whisker=True)
        body, _ = sheet_fx.fx_cell(cell)
        a = np.asarray(body.getchannel('A'))
        x = cx + sheet_fx.PAD + 120 + 100                       # 100 px along the whisker, 12 px to the side of it
        self.assertLess(a[cy + sheet_fx.PAD + 12, x], 10)

    def test_width_in_game_px_does_not_depend_on_the_scale(self):
        extra = {}
        for scale in (1.0, 2.0):
            cell, cx, cy = disc_cell()
            body, _ = sheet_fx.fx_cell(cell, scale=scale)
            row = int((cy * scale)) + sheet_fx.PAD
            extra[scale] = opaque_width(body, row) - 240 * scale
        self.assertLess(abs(extra[1.0] - extra[2.0]), 4, extra)

    def test_tint_keeps_the_alpha_and_sets_the_colour(self):
        cell, _, _ = disc_cell()
        _, glow = sheet_fx.fx_cell(cell)
        t = np.asarray(sheet_fx.tint(glow, (255, 0, 0)))
        self.assertTrue((t[..., 0] == 255).all() and (t[..., 1] == 0).all())
        self.assertTrue((t[..., 3] == np.asarray(glow)[..., 3]).all())

    def test_sheet_of_four_cells(self):
        cell, _, _ = disc_cell(size=(320, 260))
        sheet = Image.new('RGBA', (320 * 4, 260))
        for i in range(4):
            sheet.paste(cell, (i * 320, 0))
        body, glow = sheet_fx.fx_sheet(sheet)
        self.assertEqual(body.width, (320 + 2 * sheet_fx.PAD) * 4)
        self.assertEqual(glow.size, body.size)


class LookTests(unittest.TestCase):
    def setUp(self):
        self.img = Image.new('RGBA', (4, 4), (200, 40, 40, 180))

    def test_neutral_grade_changes_nothing(self):
        self.assertEqual(sprite_look.grade(self.img).tobytes(), self.img.tobytes())

    def test_hue_turns_red_toward_green(self):
        px = sprite_look.grade(self.img, hue=120).getpixel((0, 0))
        self.assertGreater(px[1], px[0])
        self.assertEqual(px[3], 180)

    def test_brightness_and_alpha(self):
        px = sprite_look.grade(self.img, brightness=0.5).getpixel((0, 0))
        self.assertLess(sum(px[:3]), 200 + 40 + 40)
        self.assertEqual(px[3], 180)

    def test_dark_pixels_keep_their_colour_under_brightness_and_contrast(self):
        img = Image.new('RGBA', (2, 1))
        img.putpixel((0, 0), (10, 10, 10, 255))          # an ink line
        img.putpixel((1, 0), (200, 180, 160, 255))       # a light pixel: mean >= 128
        for b, c in ((1.7, 0.6), (0.55, 1.2)):
            plain = sprite_look.grade(img, b, c, 0, protect_dark=False)
            held = sprite_look.grade(img, b, c, 0)
            moved_held, moved_plain = abs(held.getpixel((0, 0))[0] - 10), abs(plain.getpixel((0, 0))[0] - 10)
            self.assertLessEqual(moved_held, moved_plain, (b, c))
            if b > 1:
                self.assertLess(moved_held * 3, moved_plain, (moved_held, moved_plain))          # lifted blacks: a third as far or less
            self.assertEqual(held.getpixel((1, 0)), plain.getpixel((1, 0)))                        # at 128 and above the change is full

    def test_hue_is_not_weakened_on_dark_pixels(self):
        img = Image.new('RGBA', (1, 1), (60, 10, 10, 255))
        self.assertEqual(sprite_look.grade(img, hue=120).getpixel((0, 0)), sprite_look.grade(img, hue=120, protect_dark=False).getpixel((0, 0)))

    def test_parse_look_and_real_height(self):
        self.assertEqual(sprite_look.parse_look('cub:0.6,1.15,0.9,0'), ('cub', 0.6, 1.15, 0.9, 0.0))
        with self.assertRaises(SystemExit):
            sprite_look.parse_look('cub:0.6,1')
        self.assertAlmostEqual(sprite_look.real_height(0.2, 1.7), 0.34)


class BakeVariantTests(unittest.TestCase):
    def test_bake_writes_layers_and_a_record(self):
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            cell, _, _ = disc_cell(size=(320, 260))
            sheet = Image.new('RGBA', (320 * 4, 260))
            for i in range(4):
                sheet.paste(cell, (i * 320, 0))
            sheet.save(tmp / 'E.png')
            (tmp / 'E.json').write_text(json.dumps({'cell': [320, 260], 'pivot': [160, 230], 'poses': {'idle': {}, 'walk': {}, 'windup': {}, 'strike': {}}}), encoding='utf-8')
            r = bake_variant.bake(tmp / 'E.png', tmp / 'E.json', 'giant', tmp / 'out', scale=2.0, brightness=0.7, contrast=1.4, hue=10, set_height_m=0.2, preview=True, preview_glow=(255, 70, 50))
            for suffix in ('_body.png', '_glow.png', '_preview.png', '.json'):
                self.assertTrue((tmp / 'out' / ('giant' + suffix)).exists(), suffix)
            rec = json.loads((tmp / 'out' / 'giant.json').read_text(encoding='utf-8'))
            self.assertEqual(rec, json.loads(json.dumps(r)))
            self.assertAlmostEqual(rec['height_m'], 0.4)
            self.assertEqual(rec['cells'], 4)
            self.assertEqual(rec['cell'], [640 + 2 * sheet_fx.PAD, 520 + 2 * sheet_fx.PAD])
            self.assertEqual(rec['pivot'], [320 + sheet_fx.PAD, 460 + sheet_fx.PAD])
            self.assertEqual(rec['look']['protect_dark'], True)
            self.assertNotIn('glow_colour', json.dumps(rec), 'the glow colour is applied by code, never recorded')
            with Image.open(tmp / 'out' / 'giant_body.png') as body:
                self.assertEqual(body.size, (rec['cell'][0] * 4, rec['cell'][1]))


class QwenSheetTests(unittest.TestCase):
    def test_prompt_names_the_character_and_the_key(self):
        p = qwen_sheet.sheet_prompt('a stocky dwarf in a rust-red tabard')
        self.assertIn('a stocky dwarf in a rust-red tabard', p)
        self.assertIn('#00FFFF', p)

    def test_workflow_graph(self):
        w = qwen_sheet.workflow('ref.png', 'hello', 7)
        self.assertEqual(w['11']['inputs']['seed'], 7)
        self.assertEqual(w['11']['inputs']['steps'], 4)
        self.assertEqual(w['5']['inputs']['image'], 'ref.png')
        self.assertEqual(w['6']['inputs']['prompt'], 'hello')
        self.assertEqual(w['1']['inputs']['unet_name'], qwen_sheet.UNET)

    def test_references(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            with Image.open(qwen_sheet.reference_png(None, True, Path(tmp) / 'b.png')) as blank:
                self.assertEqual(blank.size, (1024, 1024))
                self.assertEqual(blank.getpixel((5, 5)), qwen_sheet.KEY)
            with self.assertRaises(SystemExit):
                qwen_sheet.reference_png('no_such_archetype', False, Path(tmp) / 'x.png')
            if not (qwen_sheet.REPO / 'art' / 'sprites' / 'sources' / 'heroes').is_dir():     # last on purpose: the checks above need no input
                self.skipTest('art/sprites/sources/heroes is not here: the hero reference sheets are not part of the public copy of the repository')
            with Image.open(qwen_sheet.reference_png('human_warrior', False, Path(tmp) / 'h.png')) as ref:
                self.assertLessEqual(max(ref.size), 1024)


if __name__ == '__main__':
    unittest.main()
