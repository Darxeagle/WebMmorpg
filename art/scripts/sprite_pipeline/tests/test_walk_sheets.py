"""Poses of one direction from SEVERAL registered sheets (stream B part 3: a walk sheet next to the main pose sheet): the pose spec, `ingest --sheet`, `assemble --poses`
(cells cut from named sheets, relabelled cells, per-direction overrides, clips), `generate --grid 3x2 --poses --label-prefix`, `review --clip`.
The format and the pipeline still allow a multi-frame walk and several rows; a character is made of ONE row of four frames (owner's decision 2026-10-25), see test_e2e."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image, ImageDraw

import helpers
from helpers import run
from sprite_pipeline import assemble, ingest, prompts, review, setformat, validate
from sprite_pipeline.cli import Layout
from sprite_pipeline.generators import openai_edit
from sprite_pipeline.register import RegisterConfig
from sprite_pipeline.util import SpriteError, WALK4, read_json

SID = 'synth_hero'
STORED3 = ['S', 'E', 'N']
SPEC = 'idle=walk,contact_a=walk,passing_a=walk,contact_b=walk,passing_b=walk,windup,strike,hit'
POSES8 = ['idle', 'contact_a', 'passing_a', 'contact_b', 'passing_b', 'windup', 'strike', 'hit']
HEIGHTS = {'S': 1.0, 'E': 0.98, 'N': 0.96}


def ingest_walk_sheets(lay, k=2, sheet='walk', heights=None):
    """The synthetic walk sheet of S, E and N registered as work/<id>/<DIR>.<sheet>.png (the main sheets come from helpers.build_master)."""
    cfg = RegisterConfig(k=k)
    for d in STORED3:
        img = helpers.make_pose_sheet(d, helpers.WALK_SHEET, (3, 2), 704, helpers.KEY, (heights or HEIGHTS)[d])
        ImageDraw.Draw(img).rectangle([86, 170, 110, 195], fill=(0, 255, 0))               # a green patch on the walk sheet's idle torso: tells it from the main sheet's idle
        cells, info = ingest.ingest_poses(img, d, (3, 2), helpers.WALK_SHEET, cfg)
        ingest.write_direction(lay.work(SID), d, cells, info, sheet)


class PoseSpecTest(unittest.TestCase):
    def test_plain_names_come_from_the_main_sheet(self):
        poses, sheets = assemble.parse_pose_spec('idle,windup', STORED3)
        self.assertEqual(poses, ['idle', 'windup'])
        self.assertEqual(sheets, {(d, p): '' for d in STORED3 for p in poses})

    def test_a_sheet_a_relabel_and_a_per_direction_override(self):
        poses, sheets = assemble.parse_pose_spec('idle=walk, contact_a=walk, windup, E:idle=turn, N:contact_a=walk/contact_b, S:windup', STORED3)
        self.assertEqual(poses, ['idle', 'contact_a', 'windup'])                     # the order of the plain tokens is the column order
        self.assertEqual(sheets[('S', 'idle')], 'walk')
        self.assertEqual(sheets[('E', 'idle')], 'turn')
        self.assertEqual(sheets[('N', 'idle')], 'walk')
        self.assertEqual(sheets[('N', 'contact_a')], 'walk/contact_b')
        self.assertEqual(sheets[('S', 'contact_a')], 'walk')
        self.assertEqual(sheets[('S', 'windup')], '')                                  # `DIR:pose` alone = the main sheet
        self.assertEqual(len(sheets), len(STORED3) * len(poses))

    def test_a_relabel_inside_the_main_sheet(self):
        _, sheets = assemble.parse_pose_spec('step_a=/step_b,step_b=/step_a', STORED3)
        self.assertEqual(assemble.split_source(sheets[('S', 'step_a')], 'step_a'), ('', 'step_b'))
        self.assertEqual(assemble.split_source('walk', 'idle'), ('walk', 'idle'))
        self.assertEqual(assemble.split_source('', 'idle'), ('', 'idle'))

    def test_a_flip_suffix_marks_a_mirrored_cell(self):
        poses, sheets = assemble.parse_pose_spec('idle,windup=@flip,strike=walk/other@flip,N:windup', STORED3)
        self.assertEqual(sheets[('S', 'windup')], '@flip')                             # the main sheet, mirrored
        self.assertEqual(sheets[('N', 'windup')], '')                                  # a per-direction override without the suffix cancels it for that direction
        self.assertEqual(sheets[('E', 'strike')], 'walk/other@flip')
        self.assertEqual(sheets[('S', 'idle')], '')
        self.assertTrue(assemble.is_flipped(sheets[('S', 'windup')]))
        self.assertTrue(assemble.is_flipped('walk/other@flip'))
        self.assertFalse(assemble.is_flipped('walk/other'))
        self.assertFalse(assemble.is_flipped(''))
        self.assertEqual(assemble.split_source('walk/other@flip', 'strike'), ('walk', 'other'))     # the source is the same with or without the flip
        self.assertEqual(assemble.split_source('@flip', 'windup'), ('', 'windup'))
        poses, sheets = assemble.parse_pose_spec('idle,windup,N:windup=@flip', STORED3)
        self.assertEqual((sheets[('N', 'windup')], sheets[('S', 'windup')]), ('@flip', ''))        # a flip for ONE direction

    def test_bad_specs_are_refused_with_a_reason(self):
        for text, why in [('idle,idle', 'twice'), ('E:idle=walk', 'not one of the poses'), ('idle,W:idle=walk', 'not stored'), ('idle=Bad Name', 'sheet name'),
                          ('idle=../x', 'sheet name'), ('idle=walk/', 'empty cell name'), ('idle=walk/@flip', 'empty cell name'), ('idle=walk@flop', 'sheet name'), (',,idle,=walk', 'empty pose name'), ('idle,N:=walk', 'empty pose name')]:
            with self.assertRaises(SpriteError, msg=text) as cm:
                assemble.parse_pose_spec(text, STORED3)
            self.assertIn(why, str(cm.exception), text)

    def test_one_drawn_walk_frame_makes_a_one_frame_walk_clip(self):
        clips = setformat.default_clips(['idle', 'walk', 'windup', 'strike'])
        self.assertEqual(clips['walk'], {'frames': ['walk'], 'fps': 1.2, 'loop': True, 'ref_speed': 55})
        self.assertEqual(clips['attack']['frames'], ['windup', 'strike'])
        self.assertEqual(sorted(clips), ['attack', 'idle', 'walk'])
        self.assertEqual(setformat.default_clips(['idle', 'walk', 'step_a'])['walk']['frames'], ['step_a', 'idle'])         # the older step / walk-cycle rules win

    def test_the_canonical_order_knows_the_walk_poses(self):
        got = assemble.ordered_poses({'hit', 'passing_b', 'contact_a', 'idle', 'idle_b', 'step_a', 'dance', 'strike', 'windup', 'contact_b', 'passing_a'})
        self.assertEqual(got, ['idle', 'idle_b', 'step_a', 'contact_a', 'passing_a', 'contact_b', 'passing_b', 'windup', 'strike', 'hit', 'dance'])


class DefaultClipsTest(unittest.TestCase):
    def test_the_four_walk_poses_make_the_walk_clip(self):
        clips = setformat.default_clips(POSES8)
        self.assertEqual(clips['walk'], {'frames': WALK4, 'fps': 8, 'loop': True, 'ref_speed': 55})
        self.assertEqual(clips['idle']['frames'], ['idle'])
        self.assertEqual(clips['attack']['frames'], ['windup', 'strike'])
        self.assertEqual(clips['hit']['frames'], ['hit'])

    def test_step_poses_still_make_the_old_walk_and_an_incomplete_walk_set_does_not_win(self):
        self.assertEqual(setformat.default_clips(['idle', 'step_a', 'step_b'])['walk']['frames'], ['step_a', 'idle', 'step_b', 'idle'])
        self.assertEqual(setformat.default_clips(['idle', 'step_a'])['walk']['frames'], ['step_a', 'idle'])
        self.assertNotIn('walk', setformat.default_clips(['idle', 'contact_a', 'passing_a', 'contact_b']))
        self.assertEqual(setformat.default_clips(['idle', 'step_a', 'contact_a', 'passing_a', 'contact_b', 'passing_b'])['walk']['frames'], WALK4)


class MultiSheetAssembleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.lay, _, _ = helpers.build_master(cls.root, k=2, directions=STORED3, sid=SID)         # the main 6-pose sheets + a turnaround
        ingest_walk_sheets(cls.lay)
        cls.work = cls.lay.work(SID)
        cls.walk = {d: ingest.load_direction(cls.work, d, 'walk') for d in STORED3}
        cls.main = {d: ingest.load_direction(cls.work, d) for d in STORED3}
        cls.poses, cls.sheets = assemble.parse_pose_spec(SPEC + ',N:contact_a=walk/contact_b,N:passing_a=walk/passing_b,N:contact_b=walk/contact_a,N:passing_b=walk/passing_a', STORED3)
        cls.out = cls.root / 'multi'
        cls.report = assemble.assemble(cls.work, SID, cls.out, STORED3, cls.poses, {'W': 'E'}, pose_sheets=cls.sheets)
        cls.ls = setformat.load_set(cls.out / 'master.json')

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def cell(self, d, p):
        return self.ls.cells[(d, p)]

    def test_the_master_has_the_spec_poses_the_three_rows_and_the_flipped_west(self):
        d = read_json(self.out / 'master.json')
        self.assertEqual(d['sheets'][0]['poses'], POSES8)
        self.assertEqual(d['sheets'][0]['size'], [8 * 256, 3 * 224])
        self.assertEqual(d['face'], {'stored': STORED3, 'mirror': {'W': 'E'}})
        self.assertEqual(setformat.validate_set(d, 'master'), [])
        rep = validate.validate_loaded(self.ls)
        self.assertEqual(rep['summary']['errors'], 0, [i for _, i in validate.all_issues(rep) if i['level'] == 'error'])
        self.assertEqual(rep['summary']['cells'], 24)

    def test_every_cell_is_cut_from_the_sheet_the_spec_names(self):
        for d in STORED3:
            for p in ('idle', 'contact_a', 'passing_a', 'contact_b', 'passing_b') if d != 'N' else ('idle',):
                self.assertTrue(np.array_equal(self.cell(d, p), self.walk[d][0][p]), (d, p, 'walk sheet'))
            for p in ('windup', 'strike', 'hit'):
                self.assertTrue(np.array_equal(self.cell(d, p), self.main[d][0][p]), (d, p, 'main sheet'))
        self.assertFalse(np.array_equal(self.cell('S', 'idle'), self.main['S'][0]['idle']))          # the idle is the WALK sheet's, not the main one's

    def test_a_relabelled_column_takes_the_other_cell_of_the_sheet(self):
        self.assertTrue(np.array_equal(self.cell('N', 'contact_a'), self.walk['N'][0]['contact_b']))
        self.assertTrue(np.array_equal(self.cell('N', 'contact_b'), self.walk['N'][0]['contact_a']))
        self.assertTrue(np.array_equal(self.cell('N', 'passing_a'), self.walk['N'][0]['passing_b']))
        self.assertTrue(np.array_equal(self.cell('N', 'passing_b'), self.walk['N'][0]['passing_a']))
        self.assertFalse(np.array_equal(self.cell('N', 'contact_a'), self.cell('N', 'contact_b')))
        self.assertTrue(np.array_equal(self.cell('S', 'contact_a'), self.walk['S'][0]['contact_a']))     # the other directions are not relabelled

    def test_cells_of_both_sheets_share_one_scale_and_the_feet_line(self):
        rep = validate.validate_loaded(self.ls)
        for d in STORED3:
            for p in POSES8:
                m = rep['cells']['%s/%s' % (d, p)]['metrics']
                self.assertLessEqual(abs(m['bottom'] - self.ls.pivot[1]), 1, (d, p))
            self.assertAlmostEqual(rep['cells']['%s/idle' % d]['metrics']['height'], 144, delta=1)
        self.assertEqual(rep['summary']['errors'], 0)

    def test_the_walk_passing_pose_is_narrower_than_the_contact_pose(self):
        widths = {}
        for p in ('idle', 'contact_a', 'passing_a', 'contact_b', 'passing_b'):
            xs = np.nonzero((self.cell('E', p)[..., 3] > 127).any(axis=0))[0]
            widths[p] = xs.max() - xs.min()
        self.assertGreater(widths['contact_a'], 1.2 * widths['passing_a'])
        self.assertGreater(widths['contact_b'], 1.2 * widths['passing_b'])

    def test_the_default_clips_are_the_four_frame_walk_and_the_attack(self):
        clips = read_json(self.out / 'master.json')['clips']
        self.assertEqual(clips['walk']['frames'], WALK4)
        self.assertEqual(clips['attack']['frames'], ['windup', 'strike'])
        self.assertEqual(sorted(clips), ['attack', 'hit', 'idle', 'walk'])

    def test_the_registration_record_says_where_each_cell_came_from(self):
        reg = read_json(self.out / 'master.json')['meta']['registration']
        self.assertEqual(reg['S']['pose_sheets']['idle'], 'walk/idle')
        self.assertEqual(reg['S']['pose_sheets']['windup'], 'main/windup')
        self.assertEqual(reg['N']['pose_sheets']['contact_a'], 'walk/contact_b')
        self.assertEqual(sorted(reg['E']['sheets']), ['main', 'walk'])
        self.assertIn('idle_h_raw', reg['E']['sheets']['walk'])

    def test_a_flipped_cell_is_the_mirror_of_the_unflipped_one_about_the_pivot(self):
        poses, sheets = assemble.parse_pose_spec(SPEC + ',N:windup=@flip,E:strike=/strike@flip', STORED3)
        out = self.root / 'flip'
        assemble.assemble(self.work, SID, out, STORED3, poses, {'W': 'E'}, pose_sheets=sheets)
        ls = setformat.load_set(out / 'master.json')
        base = self.ls.cells
        self.assertTrue(np.array_equal(ls.cells[('N', 'windup')], base[('N', 'windup')][:, ::-1]))
        self.assertTrue(np.array_equal(ls.cells[('E', 'strike')], base[('E', 'strike')][:, ::-1]))
        self.assertFalse(np.array_equal(ls.cells[('N', 'windup')], base[('N', 'windup')]))
        for d, p in (('S', 'windup'), ('N', 'strike'), ('E', 'windup'), ('N', 'idle')):                        # nothing else changes
            self.assertTrue(np.array_equal(ls.cells[(d, p)], base[(d, p)]), (d, p))
        top = lambda c: int(np.nonzero((c[..., 3] > 127).any(axis=1))[0].min())                                 # the feet row (bottom) and the pivot are kept by the flip
        self.assertEqual(ls.pivot, self.ls.pivot)
        rep = validate.validate_loaded(ls)
        self.assertEqual(rep['summary']['errors'], 0, [i for _, i in validate.all_issues(rep) if i['level'] == 'error'])
        reg = read_json(out / 'master.json')['meta']['registration']
        self.assertEqual(reg['N']['pose_sheets']['windup'], 'main/windup+flip')
        self.assertEqual(reg['N']['pose_sheets']['strike'], 'main/strike')
        self.assertEqual(reg['E']['pose_sheets']['strike'], 'main/strike+flip')
        self.assertEqual(top(ls.cells[('N', 'windup')]), top(base[('N', 'windup')]))

    def test_a_relabel_or_flip_inside_the_main_sheet_is_recorded_without_a_further_sheet(self):
        poses, sheets = assemble.parse_pose_spec('idle,windup=/strike,strike=/windup@flip', STORED3)
        out = self.root / 'mainonly'
        assemble.assemble(self.work, SID, out, STORED3, poses, {'W': 'E'}, pose_sheets=sheets)
        reg = read_json(out / 'master.json')['meta']['registration']
        self.assertEqual(reg['S']['pose_sheets'], {'idle': 'main/idle', 'windup': 'main/strike', 'strike': 'main/windup+flip'})
        self.assertNotIn('sheets', reg['S'])

    def test_a_clips_override_replaces_a_clip_by_name_and_keeps_the_others(self):
        out = self.root / 'clips'
        two = {'idle': {'frames': ['idle', 'idle_b'], 'fps': 1, 'loop': True}}
        spec = SPEC + ',idle_b=walk'
        poses, sheets = assemble.parse_pose_spec(spec, STORED3)
        assemble.assemble(self.work, SID, out, STORED3, poses, {'W': 'E'}, pose_sheets=sheets, clips=two)
        clips = read_json(out / 'master.json')['clips']
        self.assertEqual(clips['idle']['frames'], ['idle', 'idle_b'])
        self.assertEqual(clips['walk']['frames'], WALK4)
        self.assertEqual(setformat.validate_set(read_json(out / 'master.json'), 'master'), [])

    def test_a_per_direction_override_takes_one_directions_cell_from_another_sheet(self):
        ingest_walk_sheets(self.lay, sheet='alt', heights={'S': 1.0, 'E': 0.98, 'N': 0.96})
        poses, sheets = assemble.parse_pose_spec(SPEC + ',E:contact_a=alt', STORED3)
        out = self.root / 'override'
        assemble.assemble(self.work, SID, out, STORED3, poses, {'W': 'E'}, pose_sheets=sheets)
        ls = setformat.load_set(out / 'master.json')
        alt = ingest.load_direction(self.work, 'E', 'alt')[0]['contact_a']
        self.assertTrue(np.array_equal(ls.cells[('E', 'contact_a')], alt))
        self.assertEqual(sorted(read_json(out / 'master.json')['meta']['registration']['E']['sheets']), ['alt', 'main', 'walk'])
        self.assertEqual(sorted(read_json(out / 'master.json')['meta']['registration']['S']['sheets']), ['main', 'walk'])

    def test_missing_cells_and_sheets_are_refused_naming_the_sheet(self):
        poses, sheets = assemble.parse_pose_spec('idle=walk,dance=walk', STORED3)
        with self.assertRaises(SpriteError) as cm:
            assemble.assemble(self.work, SID, self.root / 'x', STORED3, poses, pose_sheets=sheets)
        self.assertIn('missing poses', str(cm.exception))
        self.assertIn('S/dance (sheet walk)', str(cm.exception))
        poses, sheets = assemble.parse_pose_spec('idle=walk,contact_a=walk/nothing', STORED3)
        with self.assertRaises(SpriteError) as cm:
            assemble.assemble(self.work, SID, self.root / 'x', STORED3, poses, pose_sheets=sheets)
        self.assertIn('S/nothing (sheet walk)', str(cm.exception))
        poses, sheets = assemble.parse_pose_spec('idle=nosuchsheet', STORED3)
        with self.assertRaises(SpriteError) as cm:
            assemble.assemble(self.work, SID, self.root / 'x', STORED3, poses, pose_sheets=sheets)
        self.assertIn('sheet nosuchsheet is not ingested', str(cm.exception))
        self.assertIn('--sheet nosuchsheet', str(cm.exception))

    def test_without_a_pose_spec_the_main_sheets_are_assembled_as_before(self):
        rep = assemble.assemble(self.work, SID, self.root / 'plain', STORED3)
        self.assertEqual(rep['poses'], ['idle', 'step_a', 'step_b', 'windup', 'strike', 'hit'])
        self.assertEqual(rep['set']['clips']['walk']['frames'], ['step_a', 'idle', 'step_b', 'idle'])
        self.assertNotIn('pose_sheets', rep['set']['meta']['registration']['S'])

    def test_sheets_registered_with_another_config_cannot_be_mixed(self):
        cfg = RegisterConfig(k=2, shipped_figure=64)
        img = helpers.make_pose_sheet('S', helpers.WALK_SHEET, (3, 2), 704, helpers.KEY)
        cells, info = ingest.ingest_poses(img, 'S', (3, 2), helpers.WALK_SHEET, cfg)
        ingest.write_direction(self.work, 'S', cells, info, 'small')
        for d in ('E', 'N'):
            ingest.write_direction(self.work, d, *ingest.ingest_poses(helpers.make_pose_sheet(d, helpers.WALK_SHEET, (3, 2), 704, helpers.KEY), d, (3, 2), helpers.WALK_SHEET, cfg), 'small')
        poses, sheets = assemble.parse_pose_spec('idle=small,windup', STORED3)
        with self.assertRaises(SpriteError) as cm:
            assemble.assemble(self.work, SID, self.root / 'x', STORED3, poses, pose_sheets=sheets)
        self.assertIn('another config', str(cm.exception))


class SheetFilesTest(unittest.TestCase):
    def test_work_paths_and_the_sheet_name_rule(self):
        png, js = ingest.work_paths('w', 'E')
        self.assertEqual((png.name, js.name), ('E.png', 'E.json'))
        png, js = ingest.work_paths('w', 'E', 'walk')
        self.assertEqual((png.name, js.name), ('E.walk.png', 'E.walk.json'))
        for bad in ('Walk', '1walk', 'a b', 'a/b', '..', 'a.b', 'x' * 40):
            with self.assertRaises(SpriteError, msg=bad):
                ingest.work_paths('w', 'E', bad)

    def test_the_sheet_name_is_recorded_in_the_json_of_a_further_sheet_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            lay = Layout(tmp)
            ingest_walk_sheets(lay)
            self.assertEqual(read_json(lay.work(SID) / 'E.walk.json')['sheet'], 'walk')
            self.assertEqual(read_json(lay.work(SID) / 'E.walk.json')['pose_names'], helpers.WALK_SHEET)
            cells, info = ingest.ingest_poses(helpers.make_pose_sheet('E', helpers.WALK_SHEET, (3, 2), 704, helpers.KEY), 'E', (3, 2), helpers.WALK_SHEET, RegisterConfig(k=2))
            ingest.write_direction(lay.work(SID), 'E', cells, info)
            self.assertNotIn('sheet', read_json(lay.work(SID) / 'E.json'))


class CliWalkTest(unittest.TestCase):
    """ingest --sheet, assemble --poses / --clips and review --clip through the command line (k = 2 keeps it fast)."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.raws = cls.root / 'raws'
        cls.raws.mkdir()
        for d in STORED3:
            helpers.make_pose_sheet(d, helpers.POSES6, (3, 2), 704, helpers.KEY, HEIGHTS[d]).save(cls.raws / ('main_%s.png' % d))
            helpers.make_pose_sheet(d, helpers.WALK_SHEET, (3, 2), 704, helpers.KEY, HEIGHTS[d]).save(cls.raws / ('walk_%s.png' % d))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def ingest_all(self, root):
        for d in STORED3:
            code, out, err = run(root, 'ingest', self.raws / ('main_%s.png' % d), '--id', SID, '--direction', d, '--k', 2, '--grid', '3x2')
            self.assertEqual(code, 0, err + out)
            code, out, err = run(root, 'ingest', self.raws / ('walk_%s.png' % d), '--id', SID, '--direction', d, '--k', 2, '--grid', '3x2', '--poses', ','.join(helpers.WALK_SHEET),
                                 '--sheet', 'walk')
            self.assertEqual(code, 0, err + out)

    def test_ingest_sheet_then_assemble_poses_review_clip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.ingest_all(root)
            self.assertTrue((root / 'work' / SID / 'E.png').is_file())
            self.assertTrue((root / 'work' / SID / 'E.walk.png').is_file())
            code, out, err = run(root, 'assemble', '--id', SID, '--directions', 'S,E,N', '--mirror', 'W:E', '--poses', SPEC, '--no-provenance')
            self.assertEqual(code, 0, err + out)
            self.assertIn('3 directions x 8 poses', out)
            d = read_json(root / 'masters' / SID / 'master.json')
            self.assertEqual(d['sheets'][0]['poses'], POSES8)
            self.assertEqual(d['clips']['walk']['frames'], WALK4)
            self.assertEqual(d['face']['mirror'], {'W': 'E'})
            # the shipped set keeps the contract: poses name the columns, rows = stored, the clips survive the export
            code, out, err = run(root, 'export', '--id', SID, '--out', root / 'shared')
            self.assertEqual(code, 0, err + out)
            shipped = read_json(root / 'shared' / SID / 'set.json')
            self.assertEqual(shipped['sheets'][0]['poses'], POSES8)
            self.assertEqual(shipped['sheets'][0]['size'], [8 * 128, 3 * 112])
            self.assertEqual(shipped['clips'], d['clips'])
            self.assertEqual(setformat.validate_set(shipped), [])
            # C7: one strip per direction the set can draw, 4 frames wide
            code, out, err = run(root, 'review', root / 'shared' / SID / 'set.json', '--clip', 'walk', '--out', root / 'strips', '--mag', 3)
            self.assertEqual(code, 0, err + out)
            names = sorted(p.name for p in (root / 'strips').iterdir())
            self.assertEqual(names, ['c7_walk_E.png', 'c7_walk_N.png', 'c7_walk_S.png', 'c7_walk_W.png'])
            for n in names:
                with Image.open(root / 'strips' / n) as im:
                    self.assertEqual(im.width % (4 * 3), 0, n)                       # 4 frames, magnified 3x
                    self.assertGreater(im.height, 100)
            w_strip, e_strip = np.asarray(Image.open(root / 'strips' / 'c7_walk_W.png')), np.asarray(Image.open(root / 'strips' / 'c7_walk_E.png'))
            self.assertEqual(w_strip.shape, e_strip.shape)
            self.assertFalse(np.array_equal(w_strip, e_strip))                       # W is the flipped E
            code, out, err = run(root, 'review', root / 'shared' / SID / 'set.json', '--clip', 'walk', '--direction', 'E', '--out', root / 'one')
            self.assertEqual(code, 0, err + out)
            self.assertEqual([p.name for p in (root / 'one').iterdir()], ['c7_walk_E.png'])
            code, out, err = run(root, 'review', root / 'shared' / SID / 'set.json', '--clip', 'dance', '--out', root / 'x')
            self.assertEqual(code, 2)
            self.assertIn("no clip 'dance'", err)
            code, out, err = run(root, 'review', root / 'shared' / SID / 'set.json', '--clip', 'walk', '--direction', 'NE', '--out', root / 'x')
            self.assertEqual(code, 2)
            self.assertIn('cannot draw direction', err)

    def test_assemble_clips_file_and_bad_arguments(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.ingest_all(root)
            clips = root / 'clips.json'
            clips.write_text(json.dumps({'idle': {'frames': ['idle', 'idle_b'], 'fps': 1, 'loop': True}}), encoding='utf-8')
            code, out, err = run(root, 'assemble', '--id', SID, '--directions', 'S,E,N', '--mirror', 'W:E', '--poses', SPEC + ',idle_b=walk', '--clips', clips, '--no-provenance')
            self.assertEqual(code, 0, err + out)
            d = read_json(root / 'masters' / SID / 'master.json')
            self.assertEqual(d['clips']['idle']['frames'], ['idle', 'idle_b'])
            self.assertEqual(d['clips']['walk']['frames'], WALK4)
            for spec, why in [('idle=walk,idle', 'twice'), ('idle=nosuch', 'not ingested'), ('idle=walk,dance=walk', 'missing poses')]:
                code, out, err = run(root, 'assemble', '--id', SID, '--directions', 'S,E,N', '--mirror', 'W:E', '--poses', spec)
                self.assertEqual(code, 2, spec)
                self.assertIn(why, err, spec)
            code, out, err = run(root, 'ingest', self.raws / 'walk_E.png', '--id', SID, '--direction', 'E', '--k', 2, '--sheet', 'Bad Name')
            self.assertEqual(code, 2)
            self.assertIn('sheet name', err)


PNG = helpers.png_of(helpers.make_turnaround(256))
BRIEF = str(helpers.EXAMPLE_BRIEF)


class GenerateWalkTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        helpers.make_turnaround(256).save(self.root / 'ref1.png')
        self.env = mock.patch.dict(os.environ, {'OPENAI_API_KEY': 'sk-test-SECRET-0123456789abcdef'})
        self.env.start()
        self.transport = helpers.FakeTransport([helpers.ok_response(PNG)])
        self.patch = mock.patch.object(openai_edit, 'requests_transport', self.transport)
        self.patch.start()
        self.no_real = mock.patch('requests.post', side_effect=AssertionError('a real HTTP call was attempted'))
        self.no_real.start()

    def tearDown(self):
        self.no_real.stop()
        self.patch.stop()
        self.env.stop()
        self.tmp.cleanup()

    def gen(self, *extra):
        return run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--grid', '3x2', '--ref', self.root / 'ref1.png',
                   '--poses', ','.join(helpers.WALK_SHEET), '--label-prefix', 'walk', *extra)

    def test_dry_run_names_the_cells_and_the_labels(self):
        code, out, err = self.gen('--candidates', 2, '--dry-run')
        self.assertEqual(code, 0, err)
        self.assertIn('walk_c1, walk_c2', out)
        for cell, pose in zip(prompts.CELL_WORDS[(3, 2)], helpers.WALK_SHEET):
            self.assertIn('- %s: %s' % (cell, prompts.DEFAULT_POSES[pose].rstrip('.')), out)
        self.assertNotIn('CONTACT pose 1', out)                                  # the example brief has no walk phrases of its own: the defaults are used
        self.assertIn('a walk cycle CONTACT pose', out)

    def test_a_call_with_a_prefix_saves_walk_files_and_logs_the_poses(self):
        code, out, err = self.gen()
        self.assertEqual(code, 0, err + out)
        raw = self.root / 'raw' / 'example'
        self.assertTrue((raw / 'walk_c1.png').is_file())
        self.assertFalse((raw / 'sheet_c1.png').exists())
        self.assertIn('a walk cycle CONTACT pose', (raw / 'prompts' / 'walk_c1.txt').read_text(encoding='utf-8'))
        line = json.loads((raw / 'log.jsonl').read_text(encoding='utf-8').splitlines()[0])
        self.assertEqual((line['label'], line['kind'], line['poses']), ('walk_c1', 'sheet', helpers.WALK_SHEET))
        code, out, err = self.gen()                                               # numbering continues inside the prefix, the sheet_* series is untouched
        self.assertEqual(code, 0, err + out)
        self.assertTrue((raw / 'walk_c2.png').is_file())

    def test_a_pose_without_a_phrase_is_a_clean_error_not_a_key_error(self):
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--grid', '3x2', '--poses', 'idle,dance,a,b,c,d', '--dry-run')
        self.assertEqual(code, 2)
        self.assertIn('no phrase for pose(s) dance', err)
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--grid', '3x2', '--poses', 'idle,contact_a', '--dry-run')
        self.assertEqual(code, 2)                                                 # two names for a 3x2 grid
        self.assertIn('no layout', err)


class ClipStripTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.lay, cls.master_json, _ = helpers.build_master(cls.root, k=2, sid=SID)
        cls.ls = setformat.load_set(cls.master_json)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_a_strip_has_one_tile_per_frame_in_clip_order_at_the_in_game_size(self):
        img = review.c7_clip_strip(self.ls, 'S', 'walk', mag=3)
        frames = self.ls.data['clips']['walk']['frames']
        self.assertEqual(frames, ['step_a', 'idle', 'step_b', 'idle'])
        self.assertEqual(img.width % (len(frames) * 3), 0)
        tile_w = img.width // len(frames)
        arr = np.asarray(img)
        first, second, fourth = arr[:, :tile_w], arr[:, tile_w:2 * tile_w], arr[:, 3 * tile_w:]
        self.assertFalse(np.array_equal(first, second))                          # step_a is not idle
        self.assertTrue(np.array_equal(second[20:], fourth[20:]))                # frames 2 and 4 are both idle (below the label line)

    def test_the_feet_line_is_drawn_at_the_same_row_in_every_tile(self):
        img = np.asarray(review.c7_clip_strip(self.ls, 'S', 'walk', mag=3)).astype(int)
        yellow = np.all(img == review.YELLOW, axis=2)
        rows = np.nonzero(yellow.sum(axis=1) > img.shape[1] // 2)[0]
        self.assertEqual(len(rows), 1)
        tile_w = img.shape[1] // 4
        for i in range(4):
            self.assertTrue(yellow[rows[0], i * tile_w + 2:(i + 1) * tile_w - 2].all())

    def test_a_mirrored_direction_is_the_flipped_stored_one(self):
        ls = setformat.load_set(self.master_json)
        self.assertIn('W', ls.mirror)
        w = review.c7_clip_strip(ls, 'W', 'walk', mag=2)
        e = review.c7_clip_strip(ls, 'E', 'walk', mag=2)
        self.assertEqual(w.size, e.size)

    def test_an_unknown_clip_or_direction_is_a_pipeline_error(self):
        with self.assertRaises(SpriteError):
            review.c7_clip_strip(self.ls, 'S', 'dance')
        with tempfile.TemporaryDirectory() as out:
            with self.assertRaises(SpriteError):
                review.make_clip_strips(self.ls, out, 'walk', 'XX')


if __name__ == '__main__':
    unittest.main()
