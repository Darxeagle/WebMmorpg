"""The validator: a good hand-made set passes, and every injected defect shows up with its code on the right cell."""
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

import helpers  # noqa: F401  (imported for its side effects: no network, sys.path)
from sprite_pipeline import setformat, validate
from sprite_pipeline.util import png_bytes, sha256_bytes, write_json

COLOURS = {'S': (60, 100, 200), 'E': (210, 130, 30), 'N': (150, 40, 40)}
POSES = ['idle', 'step_a', 'windup', 'strike']
HEIGHT = {'idle': 72, 'step_a': 70, 'windup': 66, 'strike': 58}


def figure(k, direction, pose, height=None, dx=0, outline=True, bar=None, colour=None, feet=104, body=13):
    """One cell of a hand-made set at k x the shipped size: head, body, legs, an optional bar (weapon) to the right; the torso on the pivot."""
    cw, ch = 128 * k, 112 * k
    im = Image.new('RGBA', (cw, ch), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    h = (height or HEIGHT[pose]) * k
    cx = cw // 2 + dx * k
    col = colour or COLOURS[direction]
    line = (15, 15, 15, 255) if outline else col + (255,)
    top, base = feet * k - h, feet * k
    d.rectangle([cx - 6 * k, top, cx + 6 * k, top + 14 * k], fill=(225, 200, 165, 255), outline=line, width=k)          # head
    d.rectangle([cx - body * k, top + 14 * k, cx + body * k, top + int(h * 0.6)], fill=col + (255,), outline=line, width=k)    # body
    d.rectangle([cx - 11 * k, top + int(h * 0.6), cx - 2 * k, base - 1], fill=(90, 55, 30, 255), outline=line, width=k)   # legs
    d.rectangle([cx + 2 * k, top + int(h * 0.6), cx + 11 * k, base - 1], fill=(90, 55, 30, 255), outline=line, width=k)
    if bar or pose == 'strike':
        d.rectangle([cx + 13 * k, top + 20 * k, cx + (13 + (bar or 22)) * k, top + 24 * k], fill=(120, 90, 50, 255), outline=line, width=1)
    return setformat.bleed_rgb(np.asarray(im).copy())


def base_cells(k=1):
    return {(d, p): figure(k, d, p) for d in COLOURS for p in POSES}


def make_set(tmp, cells, k=1, master=False, tamper=None):
    """Write atlas + json of a set of cells {(direction, pose): array}; returns the json path. Rows follow COLOURS' order, columns POSES."""
    stored = list(COLOURS)
    cw, ch = 128 * k, 112 * k
    atlas = np.concatenate([np.concatenate([cells[(d, p)] for p in POSES], axis=1) for d in stored], axis=0)
    data = png_bytes(atlas)
    pivot = (cw // 2, 104 * k)
    geom = setformat.compute_geometry({d: cells[(d, 'idle')] for d in stored}, pivot, 1.0 / k)
    fname = 'master.png' if master else 'hero_x.%s.png' % sha256_bytes(data)[:8]
    (Path(tmp) / fname).write_bytes(data)
    d = setformat.build_set('hero_x', 1.0 / k, (cw, ch), pivot, geom, stored, {'W': 'E'}, fname, POSES, sheet_size=[atlas.shape[1], atlas.shape[0]])
    if tamper:
        tamper(d)
    path = Path(tmp) / ('master.json' if master else 'set.json')
    write_json(path, d)
    return path


def found(report):
    return {(i['level'], i['code'], where) for where, i in validate.all_issues(report)}


class ValidateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cells = base_cells()
        with tempfile.TemporaryDirectory() as tmp:
            cls.base = validate.validate_path(make_set(tmp, cls.cells))
        cls.base_found = found(cls.base)

    def run_defect(self, mutate, k=1, master=False, **kw):
        cells = {key: c.copy() for key, c in (self.cells if k == 1 else base_cells(k)).items()}
        mutate(cells)
        with tempfile.TemporaryDirectory() as tmp:
            path = make_set(tmp, cells, k, master, kw.get('tamper'))
            return validate.validate_path(path)

    def new(self, report):
        return found(report) - self.base_found

    # ------------------------------------------------------------------------------------------------------------------ the good set
    def test_a_good_set_has_no_errors_and_a_complete_report(self):
        r = self.base
        self.assertEqual(r['summary']['errors'], 0, [i for _, i in validate.all_issues(r) if i['level'] == 'error'])
        self.assertEqual(r['summary']['cells'], 12)
        self.assertEqual(r['kind'], 'shipped')
        self.assertEqual(r['id'], 'hero_x')
        self.assertEqual(set(r['cells']), {'%s/%s' % (d, p) for d in COLOURS for p in POSES})
        self.assertEqual(set(r['cells']['S/idle']), {'metrics', 'errors', 'warnings'})
        self.assertEqual(set(r['set']), {'errors', 'warnings'})
        m = r['cells']['S/idle']['metrics']
        for key in ('top', 'bottom', 'height', 'torso_x', 'area', 'bbox', 'clearance_px', 'parts', 'holes', 'residual_key_px'):
            self.assertIn(key, m)
        self.assertEqual(m['bottom'], 104)
        self.assertAlmostEqual(m['height'], 72, delta=1)
        self.assertEqual(r['directions']['S']['idle_height'], m['height'])
        json.dumps(r)                                                         # the report is plain JSON

    def test_thresholds_are_published_and_the_guesses_are_marked(self):
        t = self.base['thresholds']
        self.assertTrue(t['feet_error_px']['calibrated'])
        self.assertFalse(t['area_ratio']['calibrated'])
        self.assertFalse(t['palette_dir_warn']['calibrated'])
        self.assertEqual(t['idle_height_error']['value'], 0.08)
        self.assertEqual(t['palette_pose_error']['value'], 0.46)

    # ------------------------------------------------------------------------------------------------------------------ V01 / V02
    def test_v01_empty_cell(self):
        r = self.run_defect(lambda c: c.update({('N', 'windup'): np.zeros_like(c[('N', 'windup')])}))
        self.assertIn(('error', 'V01', 'N/windup'), found(r))

    def test_v02_clipped_cell_is_an_error_and_a_thin_border_a_warning(self):
        def clip(c):
            c[('E', 'strike')][50:60, 0:5] = (255, 255, 255, 255)
            c[('N', 'step_a')][50:60, 5:9] = (255, 255, 255, 255)          # 5 clear px: >= 4 but < 6 advised
        r = self.run_defect(clip)
        self.assertIn(('error', 'V02', 'E/strike'), found(r))
        self.assertIn(('warning', 'V02', 'N/step_a'), found(r))
        self.assertNotIn(('error', 'V02', 'N/step_a'), found(r))

    # ------------------------------------------------------------------------------------------------------------------ V03 / V06
    def test_v03_feet_line(self):
        def move(c):
            c[('S', 'step_a')] = np.roll(c[('S', 'step_a')], 6, axis=0)
            c[('E', 'step_a')] = np.roll(c[('E', 'step_a')], 2, axis=0)
        r = self.run_defect(move)
        self.assertIn(('error', 'V03', 'S/step_a'), found(r))
        self.assertIn(('warning', 'V03', 'E/step_a'), found(r))

    def test_v06_idle_torso_off_the_pivot_and_a_pose_far_from_idle(self):
        def move(c):
            c[('S', 'idle')] = np.roll(c[('S', 'idle')], 8, axis=1)
            c[('E', 'idle')] = np.roll(c[('E', 'idle')], 4, axis=1)
            c[('N', 'windup')] = np.roll(c[('N', 'windup')], 16, axis=1)
        r = self.run_defect(move)
        f = found(r)
        self.assertIn(('error', 'V06', 'S/idle'), f)
        self.assertIn(('warning', 'V06', 'E/idle'), f)
        self.assertIn(('warning', 'V06', 'N/windup'), f)

    # ------------------------------------------------------------------------------------------------------------------ V04 / V05
    def test_v04_one_scale(self):
        r = self.run_defect(lambda c: c.update({('N', 'idle'): figure(1, 'N', 'idle', height=84)}))          # +16% of the median idle height
        self.assertIn(('error', 'V04', 'N/idle'), found(r))
        r = self.run_defect(lambda c: c.update({('E', 'idle'): figure(1, 'E', 'idle', height=76)}))          # +5.6%: a warning only
        self.assertIn(('warning', 'V04', 'E/idle'), found(r))
        self.assertNotIn(('error', 'V04', 'E/idle'), found(r))
        r = self.run_defect(lambda c: c.update({('S', 'strike'): figure(1, 'S', 'strike', height=36)}))      # 0.5 x its own idle
        self.assertIn(('warning', 'V04', 'S/strike'), found(r))

    def test_v04_reports_the_registration_correction_of_a_master(self):
        def tamper(d):
            d['meta']['registration'] = {'S': {'correction': 1.0}, 'E': {'correction': 1.12}, 'N': {'correction': 0.97}}
        r = self.run_defect(lambda c: None, tamper=tamper)
        self.assertIn(('warning', 'V04', 'E/idle'), found(r))
        self.assertEqual(r['directions']['E']['scale_correction'], 1.12)

    def test_v05_area_ratio(self):
        r = self.run_defect(lambda c: c.update({('E', 'strike'): figure(1, 'E', 'strike', bar=30, body=36)}))
        self.assertIn(('warning', 'V05', 'E/strike'), found(r))

    # ------------------------------------------------------------------------------------------------------------------ V09 / V10 / V20
    def test_v09_key_residue_and_v10_floating_parts_and_specks(self):
        def dirty(c):
            c[('N', 'idle')][40:55, 20:35] = (246, 5, 247, 255)             # a patch of the key colour inside the figure area
            c[('S', 'idle')][5:11, 100:106] = (255, 255, 255, 255)          # a detached block: a floating item
            c[('E', 'idle')][5:8, 5:8] = (255, 255, 255, 255)               # a 3x3 speck
        r = self.run_defect(dirty)
        f = found(r)
        self.assertIn(('warning', 'V09', 'N/idle'), f)
        self.assertIn(('warning', 'V10', 'S/idle'), f)
        self.assertIn(('warning', 'V10', 'E/idle'), f)

    def test_v20_unbled_rgb_under_alpha_zero(self):
        def unbleed(c):
            cell = figure(1, 'S', 'windup', outline=False)         # no dark outline: the nearest solid colour is the body colour, not black
            cell[cell[..., 3] == 0] = 0
            c[('S', 'windup')] = cell
        r = self.run_defect(unbleed)
        self.assertIn(('warning', 'V20', 'S/windup'), found(r))

    # ------------------------------------------------------------------------------------------------------------------ V11 / V13 / V19
    def test_v11_palette_drift_is_a_warning_at_shipped_resolution(self):
        r = self.run_defect(lambda c: c.update({('E', 'strike'): figure(1, 'E', 'strike', colour=(30, 200, 90))}))
        self.assertIn(('warning', 'V11', 'E/strike'), found(r))
        self.assertNotIn(('error', 'V11', 'E/strike'), found(r))               # the error bound is calibrated at master resolution only

    def test_v11_palette_drift_is_an_error_at_master_resolution_and_v13_outline_weight(self):
        def drift(c):
            c[('E', 'strike')] = figure(3, 'E', 'strike', colour=(30, 200, 90))
            c[('S', 'windup')] = figure(3, 'S', 'windup', outline=False)
        r = self.run_defect(drift, k=3, master=True)
        f = found(r)
        self.assertEqual(r['kind'], 'master')
        self.assertIn(('error', 'V11', 'E/strike'), f)
        self.assertIn(('warning', 'V13', 'S/windup'), f)

    def test_v19_a_repeated_view_is_an_error(self):
        r = self.run_defect(lambda c: c.update({('E', 'idle'): c[('S', 'idle')].copy()}))
        self.assertIn(('error', 'V19', 'E/idle'), found(r))

    # ------------------------------------------------------------------------------------------------------------------ format rules reach the report
    def test_the_pick_rectangle_must_cover_the_idle_silhouettes(self):
        r = self.run_defect(lambda c: None, tamper=lambda d: d.update({'pick': [-5, 0, 10, 20]}))
        self.assertTrue(any(i['code'] == 'F11' and i['level'] == 'warning' for _, i in validate.all_issues(r)))

    def test_a_structurally_invalid_set_reports_set_errors_only(self):
        r = self.run_defect(lambda c: None, tamper=lambda d: d.update({'format': 2}))
        self.assertIn(('error', 'R1', 'set'), found(r))
        self.assertEqual(r['cells'], {})
        self.assertGreaterEqual(r['summary']['errors'], 1)

    def test_a_missing_atlas_is_a_set_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = make_set(tmp, self.cells)
            for p in Path(tmp).glob('*.png'):
                p.unlink()
            r = validate.validate_path(path)
        self.assertIn(('error', 'F40', 'sheets[0]'), found(r))


if __name__ == '__main__':
    unittest.main()
