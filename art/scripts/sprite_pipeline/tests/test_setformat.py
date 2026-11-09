"""Every rule of the format rules R1-R10 (README.md) has a failing case here (a mutation of a good set.json that must produce that rule's code)."""
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

import helpers  # noqa: F401  (imported for its side effects: no network, sys.path)
from sprite_pipeline import setformat
from helpers import MIRRORS3, STORED5
from sprite_pipeline.util import POSES6, png_bytes, sha256_bytes, write_json

GEOM = {'pick': [-20, 0, 40, 76], 'plate_height': 76, 'footprint': 18}


def good(kind='shipped'):
    if kind == 'master':
        return setformat.build_set('warlord', 1 / 6, (768, 672), (384, 624), GEOM, STORED5, MIRRORS3, 'master.png', POSES6)
    return setformat.build_set('warlord', 1.0, (128, 112), (64, 104), GEOM, STORED5, MIRRORS3, 'warlord.1a2b3c4d.png', POSES6)


def codes(data, kind='shipped'):
    return [(i['level'], i['code']) for i in setformat.validate_set(data, kind)]


class GoodSetTest(unittest.TestCase):
    def test_a_good_set_has_no_issues(self):
        self.assertEqual(setformat.validate_set(good()), [])
        self.assertEqual(setformat.validate_set(good('master'), 'master'), [])

    def test_the_example_of_the_contract_validates(self):
        data = {
            "format": 1, "id": "warlord", "scale": 1.0, "cell": [128, 112], "pivot": [64, 104], "pick": [-20, 0, 40, 76], "plate_height": 76, "footprint": 18,
            "face": {"stored": ["S", "SE", "E", "NE", "N"], "mirror": {"SW": "SE", "W": "E", "NW": "NE"}},
            "sheets": [{"file": "warlord.1a2b3c4d.png", "size": [768, 560], "poses": ["idle", "step_a", "step_b", "windup", "strike", "hit"]}],
            "clips": {"idle": {"frames": ["idle"], "fps": 1, "loop": True},
                      "walk": {"frames": ["step_a", "idle", "step_b", "idle"], "fps": 8, "loop": True, "ref_speed": 55},
                      "attack": {"frames": ["windup", "strike"], "fps": 10, "loop": False, "strike": 1},
                      "hit": {"frames": ["hit"], "fps": 6, "loop": False}},
            "skills": {"default": "attack", "class": {}, "skill": {}},
            "motion": {"idle_bob_px": 1.0, "idle_bob_hz": 0.7, "walk_bob_px": 3.0},
            "meta": {"pipeline": "sprite_pipeline 1", "master": "art/sprites/masters/warlord/master.json", "generator": "gpt-image-2.5-flare", "quality": "low"}}
        self.assertEqual(setformat.validate_set(data), [])

    def test_integral_floats_are_accepted_because_godot_reads_every_json_number_as_a_float(self):
        d = good()
        d['cell'] = [128.0, 112.0]
        d['pivot'] = [64.0, 104.0]
        d['sheets'][0]['size'] = [768.0, 560.0]
        self.assertEqual(setformat.validate_set(d), [])

    def test_a_four_direction_set_and_a_set_without_mirror_are_fine(self):
        d = good()
        d['face'] = {'stored': ['S', 'E', 'N', 'W']}
        d['sheets'][0]['size'] = [768, 448]
        self.assertEqual(setformat.validate_set(d), [])


class RuleTest(unittest.TestCase):
    """The per-rule failing cases live in the shared fixtures/set_cases.json (test_set_cases.py); these are the points of the format that need a Python-side check."""

    def errors(self, data, kind='shipped'):
        return [i for i in setformat.validate_set(data, kind) if i['level'] == 'error']

    def test_every_error_is_a_rule_of_the_contract_and_its_message_starts_with_the_rule_id(self):
        d = good()
        d['pivot'] = [60, 104]
        d['scale'] = 0
        d['clips']['idle']['fps'] = 0
        errs = self.errors(d)
        self.assertEqual(sorted(i['code'] for i in errs), ['R2', 'R4', 'R8'])
        for i in errs:
            self.assertTrue(i['message'].startswith(i['code'] + ': '), i)
        self.assertEqual(setformat.describe(errs[0]), errs[0]['message'])                       # no second copy of the code in front
        self.assertEqual(setformat.describe(setformat.issue('error', 'V01', 'the cell is empty')), 'V01 the cell is empty')

    def test_a_document_that_is_not_an_object_is_r1(self):
        self.assertEqual([(i['level'], i['code']) for i in setformat.validate_set([1, 2])], [('error', 'R1')])
        self.assertEqual([(i['level'], i['code']) for i in setformat.validate_set('set')], [('error', 'R1')])

    def test_a_required_field_that_is_missing_is_an_error_of_its_rule(self):
        rule_of = {'format': 'R1', 'id': 'R1', 'scale': 'R2', 'cell': 'R3', 'pivot': 'R4', 'pick': 'R5', 'face': 'R6', 'sheets': 'R7', 'clips': 'R8'}
        for key, rule in rule_of.items():
            with self.subTest(key=key):
                d = good()
                del d[key]
                self.assertIn(rule, [i['code'] for i in self.errors(d)])
        for key in ('plate_height', 'footprint', 'skills', 'motion', 'meta'):                  # optional: no issue at all
            with self.subTest(key=key):
                d = good()
                del d[key]
                self.assertEqual(setformat.validate_set(d), [])

    def test_a_null_costs_one_r10_error_and_is_no_other_fault_by_itself(self):
        # the client strips nulls before it validates; the pipeline refuses to write them (R10) and judges the rest of the document the way the client sees it
        for path in (['meta', 'x'], ['plate_height'], ['clips', 'attack', 'strike'], ['skills'], ['motion', 'sway']):
            with self.subTest(path=path):
                d = good()
                t = d
                for p in path[:-1]:
                    t = t[p]
                t[path[-1]] = None
                self.assertEqual([(i['level'], i['code']) for i in setformat.validate_set(d)], [('error', 'R10')])
        d = good()
        d['format'] = None
        self.assertEqual(sorted(i['code'] for i in self.errors(d)), ['R1', 'R10'])             # a required field that is null is a missing one as well
        d = good()
        d['clips']['walk']['frames'].insert(1, None)
        self.assertEqual([i['code'] for i in self.errors(d)], ['R10'])
        self.assertIn('$.clips.walk.frames[1]', self.errors(d)[0]['message'])

    def test_r4_pivot_y_zero_is_inside_the_cell_and_cell_y_is_outside(self):
        d = good()
        d['pivot'] = [64, 0]
        self.assertEqual(self.errors(d), [])
        d['pivot'] = [64, 111]
        self.assertEqual(self.errors(d), [])
        d['pivot'] = [64, 112]
        self.assertEqual([i['code'] for i in self.errors(d)], ['R4'])

    def test_r5_symmetry_is_exact(self):
        d = good()
        d['pick'] = [-20.0000001, 0, 40, 76]
        self.assertEqual([i['code'] for i in self.errors(d)], ['R5'])
        d['pick'] = [-20.5, 0, 41, 76]
        self.assertEqual(self.errors(d), [])

    def test_r1_the_id_is_matched_as_a_whole_string(self):
        d = good()
        d['id'] = 'warlord\n'                                                                    # the `$` of the pattern must not let a trailing newline through
        self.assertEqual([i['code'] for i in self.errors(d)], ['R1'])

    def test_r7_the_file_name_has_no_path_in_it(self):
        for name in ('a/b.png', 'a\\b.png', '../b.png', 'a..png', ''):
            with self.subTest(name=name):
                d = good()
                d['sheets'][0]['file'] = name
                self.assertEqual([i['code'] for i in self.errors(d)], ['R7'])

    def test_r9_every_motion_value_is_a_number_not_below_zero(self):
        d = good()
        d['motion']['sway'] = 2.5
        self.assertEqual(self.errors(d), [])
        d['motion']['sway'] = 'x'
        self.assertEqual([i['code'] for i in self.errors(d)], ['R9'])

    def test_the_advisories_are_warnings_the_client_does_not_mind(self):
        d = good()
        d['colour'] = 'red'                                                                      # F02
        d['clips']['dance'] = {'frames': ['idle'], 'fps': 2, 'loop': True}                       # F24
        d['skills'] = {'default': 'cast', 'class': {'mage': 'cast'}, 'skill': {}}                # F29 twice
        issues = setformat.validate_set(d)
        self.assertEqual([i for i in issues if i['level'] == 'error'], [])
        self.assertEqual(sorted(i['code'] for i in issues), ['F02', 'F24', 'F29', 'F29'])
        big = good()
        big['cell'], big['pivot'], big['sheets'][0]['size'] = [192, 112], [96, 104], [6 * 192, 5 * 112]       # 1152: above the preferred 1024, below the limit
        self.assertEqual([(i['level'], i['code']) for i in setformat.validate_set(big)], [('warning', 'F21')])

    def test_the_sheet_side_limit_of_2048_is_r7_for_a_shipped_set(self):
        d = good()
        d['cell'], d['pivot'], d['sheets'][0]['size'] = [384, 112], [192, 104], [2304, 560]
        self.assertEqual([i['code'] for i in self.errors(d)], ['R7'])
        d['sheets'][0]['size'] = [2304, 2560]
        self.assertIn('R7', [i['code'] for i in self.errors(d)])

    def test_a_master_follows_the_same_schema_with_one_exception(self):
        d = good('master')                                                                       # cell [768, 672]: the sheet is 4608 x 3360
        self.assertEqual(setformat.validate_set(d, 'master'), [])                               # the 2048 px limit does not apply: the client never loads a master
        self.assertEqual([i['code'] for i in self.errors(d, 'shipped')], ['R7'])                 # ... but it does for a shipped set
        d['scale'] = 0.3
        self.assertEqual([(i['level'], i['code']) for i in setformat.validate_set(d, 'master')], [('warning', 'F05')])
        d['scale'] = 0
        self.assertEqual([i['code'] for i in self.errors(d, 'master')], ['R2'])                  # every other rule holds for a master

    def test_two_sheets_share_one_pose_namespace(self):
        d = good()
        d['sheets'][0]['poses'] = ['idle', 'step_a', 'step_b']
        d['sheets'][0]['size'] = [384, 560]
        d['sheets'].append({'file': 'warlord.1a2b3c4e.png', 'size': [384, 560], 'poses': ['windup', 'idle', 'hit']})
        self.assertIn('R7', [i['code'] for i in self.errors(d)])


class FilesTest(unittest.TestCase):
    def make(self, tmp, size=(768, 560), mode='RGBA', name=None, tamper=False):
        data = png_bytes(Image.new(mode, size, (0, 0, 0, 0) if mode == 'RGBA' else (0, 0, 0)))
        sha8 = sha256_bytes(data)[:8]
        fname = name or 'warlord.%s.png' % sha8
        (Path(tmp) / fname).write_bytes(data)
        d = good()
        d['sheets'][0]['file'] = fname
        return d

    def test_a_correct_atlas_has_no_issues(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = self.make(tmp)
            self.assertEqual(setformat.validate_files(d, tmp), [])

    def test_failing_cases(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = self.make(tmp)
            d['sheets'][0]['file'] = 'warlord.deadbeef.png'
            self.assertEqual([i['code'] for i in setformat.validate_files(d, tmp)], ['F40'])               # missing
            (Path(tmp) / 'warlord.deadbeef.png').write_bytes(png_bytes(Image.new('RGBA', (768, 560))))
            self.assertEqual([i['code'] for i in setformat.validate_files(d, tmp)], ['F41'])               # the hash is not the file's
            (Path(tmp) / 'warlord.cafef00d.png').write_bytes(b'not a png at all')
            d['sheets'][0]['file'] = 'warlord.cafef00d.png'
            self.assertIn('F42', [i['code'] for i in setformat.validate_files(d, tmp)])                    # does not decode
            d2 = self.make(tmp, size=(768, 448))
            self.assertIn('F43', [i['code'] for i in setformat.validate_files(d2, tmp)])                   # size != set.json
            d3 = self.make(tmp, mode='RGB')
            self.assertIn('F44', [i['code'] for i in setformat.validate_files(d3, tmp)])                   # not RGBA

    def test_a_shipped_atlas_must_be_named_after_its_content_but_a_master_need_not(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = self.make(tmp)
            (Path(tmp) / 'warlord.png').write_bytes((Path(tmp) / d['sheets'][0]['file']).read_bytes())
            d['sheets'][0]['file'] = 'warlord.png'
            self.assertEqual([i['code'] for i in setformat.validate_files(d, tmp)], ['F41'])               # not <id>.<sha8>.png (not one of R1-R10: the client does not check it)
            self.assertEqual(setformat.validate_set(d), [])
            self.assertEqual(setformat.validate_files(d, tmp, 'master'), [])


class BuildTest(unittest.TestCase):
    def test_geometry_of_a_known_figure(self):
        cell = np.zeros((112, 128, 4), np.uint8)
        cell[28:104, 44:84] = (200, 100, 50, 255)                           # 40 wide, 76 above the pivot
        geom = setformat.compute_geometry({'S': cell, 'E': cell}, (64, 104), 1.0)
        self.assertEqual(geom['pick'], [-20, 0, 40, 76])
        self.assertEqual(geom['plate_height'], 76)
        self.assertEqual(geom['footprint'], 20)
        small = setformat.compute_geometry({'S': cell}, (64, 104), 0.5)     # world px = texels * scale
        self.assertEqual(small['pick'][3], 38)

    def test_pick_is_the_union_of_the_idle_silhouettes_and_symmetric(self):
        a = np.zeros((112, 128, 4), np.uint8)
        a[30:104, 54:74] = 255
        b = np.zeros((112, 128, 4), np.uint8)
        b[20:104, 40:70] = 255                                              # wider on the left, taller
        geom = setformat.compute_geometry({'S': a, 'E': b}, (64, 104), 1.0)
        x, y, w, h = geom['pick']
        self.assertEqual((x, y), (-w // 2, 0))
        self.assertGreaterEqual(w / 2, 24)
        self.assertGreaterEqual(h, 84)

    def test_default_clips_follow_the_poses_the_set_has(self):
        full = setformat.default_clips(POSES6)
        self.assertEqual(full['walk']['frames'], ['step_a', 'idle', 'step_b', 'idle'])
        self.assertEqual(full['attack'], {'frames': ['windup', 'strike'], 'fps': 10, 'loop': False, 'strike': 1})
        self.assertIn('hit', full)
        two = setformat.default_clips(['idle', 'step_a', 'windup', 'strike'])
        self.assertEqual(two['walk']['frames'], ['step_a', 'idle'])
        self.assertNotIn('hit', two)
        self.assertEqual(list(setformat.default_clips(['idle'])), ['idle'])
        data = good()
        data['clips'] = two
        data['sheets'][0]['poses'] = ['idle', 'step_a', 'windup', 'strike']
        data['sheets'][0]['size'] = [512, 560]
        self.assertEqual(setformat.validate_set(data), [])

    def test_bleed_replaces_the_black_under_invisible_pixels_only(self):
        cell = np.zeros((20, 20, 4), np.uint8)
        cell[5:15, 5:15] = (200, 120, 40, 255)
        out = setformat.bleed_rgb(cell)
        self.assertEqual(tuple(out[2, 2, :3]), (200, 120, 40))
        self.assertEqual(out[2, 2, 3], 0)                                   # alpha untouched
        self.assertEqual(tuple(out[10, 10]), (200, 120, 40, 255))
        empty = np.zeros((8, 8, 4), np.uint8)
        self.assertTrue((setformat.bleed_rgb(empty) == empty).all())

    def test_write_and_load_a_set_with_a_mirrored_row(self):
        with tempfile.TemporaryDirectory() as tmp:
            cw, ch = 128, 112
            atlas = np.zeros((len(STORED5) * ch, len(POSES6) * cw, 4), np.uint8)
            atlas[5:20, 10:30, :] = (255, 0, 0, 255)                        # asymmetric mark in the first cell (S / idle)
            data = png_bytes(atlas)
            fname = 'warlord.%s.png' % sha256_bytes(data)[:8]
            (Path(tmp) / fname).write_bytes(data)
            d = good()
            d['sheets'][0]['file'] = fname
            write_json(Path(tmp) / 'set.json', d)
            ls = setformat.load_set(Path(tmp) / 'set.json')
            self.assertEqual(len(ls.cells), 30)
            self.assertEqual(ls.cells[('S', 'idle')].shape, (112, 128, 4))
            self.assertEqual(ls.kind, 'shipped')
            flipped = ls.cell_for('SW', 'idle')                             # SW is SE flipped; use E-row marks instead
            self.assertEqual(flipped.shape, (112, 128, 4))
            self.assertTrue((ls.cell_for('W', 'idle') == ls.cells[('E', 'idle')][:, ::-1]).all())
            self.assertIs(ls.cell_for('S', 'idle'), ls.cells[('S', 'idle')])


if __name__ == '__main__':
    unittest.main()
