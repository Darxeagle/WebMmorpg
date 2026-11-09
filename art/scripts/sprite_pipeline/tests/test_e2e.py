"""End to end through the command line on synthetic input: raw sheets -> ingest -> assemble -> export -> validate -> review, zero errors, no network.
A character is ONE row (E) of idle / walk / windup / strike, mirrored by the client for left; the multi-row path of the format (rows 1..8) still works and has its own test."""
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

import helpers
from helpers import STORED5, run
from sprite_pipeline import setformat
from sprite_pipeline.util import POSES4, read_json


class OneRowEndToEndTest(unittest.TestCase):
    def test_ingest_assemble_export_validate_review(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            root, shared, bundle = tmp / 'sprites', tmp / 'shared', tmp / 'bundle'
            raw = tmp / 'sheet.png'
            helpers.make_pose_sheet('E', POSES4, (2, 2), tail=False).save(raw)

            code, out, err = run(root, 'ingest', raw, '--id', 'synth_hero', '--k', 2)
            self.assertEqual(code, 0, err + out)
            self.assertNotIn('WARNING', out)
            info = read_json(root / 'work' / 'synth_hero' / 'E.json')
            self.assertEqual(info['direction'], 'E')
            self.assertEqual(info['pose_names'], POSES4)

            code, out, err = run(root, 'assemble', '--id', 'synth_hero', '--source', 'a test sheet', '--archetype', 'human_warrior')
            self.assertEqual(code, 0, err + out)
            master = root / 'masters' / 'synth_hero'
            self.assertTrue((master / 'master.png').is_file() and (master / 'master.json').is_file())
            m = read_json(master / 'master.json')
            self.assertEqual(m['face'], {'stored': ['E'], 'mirror': {'W': 'E'}})
            self.assertEqual((m['meta']['source'], m['meta']['archetype']), ('a test sheet', 'human_warrior'))
            rep_m = read_json(root / 'work' / 'synth_hero' / 'report_master.json')
            self.assertEqual(rep_m['summary']['errors'], 0, rep_m['set'])

            code, out, err = run(root, 'export', '--id', 'synth_hero', '--out', shared, '--bundle-to', bundle)
            self.assertEqual(code, 0, err + out)
            set_json = shared / 'synth_hero' / 'set.json'
            data = read_json(set_json)
            self.assertEqual(setformat.validate_set(data), [])
            self.assertEqual(data['face'], {'stored': ['E'], 'mirror': {'W': 'E'}})
            self.assertEqual(data['sheets'][0]['poses'], POSES4)
            self.assertEqual(data['sheets'][0]['size'], [512, 112])                    # four poses of 128 x 112, one row
            self.assertEqual(data['clips']['walk']['frames'], ['walk'])                # ONE drawn walk frame: the client adds the hop and the rock
            self.assertEqual(data['clips']['attack']['frames'], ['windup', 'strike'])
            self.assertEqual((data['meta']['source'], data['meta']['archetype']), ('a test sheet', 'human_warrior'))     # travels to the shipped set
            self.assertEqual((data['cell'], data['pivot']), ([128, 112], [64, 104]))
            self.assertEqual(sorted(p.name for p in bundle.iterdir()), sorted(['set.json', data['sheets'][0]['file']]))
            rep_s = read_json(root / 'work' / 'synth_hero' / 'report_shipped.json')
            self.assertEqual(rep_s['summary']['errors'], 0)

            code, out, err = run(root, 'validate', set_json, '--report', tmp / 'my_report.json')
            self.assertEqual(code, 0, err + out)
            self.assertEqual(json.loads((tmp / 'my_report.json').read_text(encoding='utf-8'))['summary']['errors'], 0)
            code, out, err = run(root, 'validate', 'synth_hero')                              # by id: the master first
            self.assertEqual(code, 0, err + out)
            self.assertIn('validate master synth_hero', out)

            code, out, err = run(root, 'review', set_json, '--out', tmp / 'review')
            self.assertEqual(code, 0, err + out)
            pngs = sorted(p.name for p in (tmp / 'review').glob('*.png'))
            self.assertEqual(len(pngs), 5, pngs)                                           # C1, C3, C4, C5, C6: there is no rotation ring of one row
            self.assertFalse(any('rotation' in p for p in pngs))
            for p in (tmp / 'review').glob('*.png'):
                with Image.open(p) as im:
                    self.assertLessEqual(max(im.size), 1500, p.name)

    def test_ingest_and_assemble_name_what_is_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            raw = tmp / 'sheet.png'
            helpers.make_pose_sheet('S', POSES4, (2, 2)).save(raw)
            self.assertEqual(run(tmp / 's', 'ingest', raw, '--id', 'synth_hero', '--direction', 'S', '--k', 2)[0], 0)
            code, out, err = run(tmp / 's', 'assemble', '--id', 'synth_hero')                 # the default row is E
            self.assertEqual(code, 2)
            self.assertIn('not ingested', err)
            with self.assertRaises(SystemExit):                                                  # argparse refuses a name that is not on the compass
                run(tmp / 's', 'ingest', raw, '--id', 'synth_hero', '--direction', 'UP')

    def test_a_cutout_sheet_with_its_own_alpha_is_ingested_without_keying(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            img = helpers.make_pose_sheet('E', POSES4, (2, 2), tail=False)
            rgba = img.convert('RGBA')
            px = rgba.load()
            for y in range(rgba.height):
                for x in range(rgba.width):
                    if px[x, y][:3] == helpers.KEY:
                        px[x, y] = (0, 0, 0, 0)
            rgba.save(tmp / 'cutout.png')
            code, out, err = run(tmp / 's', 'ingest', tmp / 'cutout.png', '--id', 'synth_hero', '--k', 2)
            self.assertEqual(code, 0, err + out)
            info = read_json(tmp / 's' / 'work' / 'synth_hero' / 'E.json')
            self.assertEqual((info['mode'], info['key']), ('alpha', None))

    def test_validate_exits_1_on_an_invalid_set(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            root = tmp / 'sprites'
            lay, master, _ = helpers.build_master(root, k=2)
            code, out, err = run(root, 'export', '--id', 'synth_hero', '--out', tmp / 'shared')
            self.assertEqual(code, 0, err + out)
            set_json = tmp / 'shared' / 'synth_hero' / 'set.json'
            data = read_json(set_json)
            data['pivot'] = [60, 104]                                                          # pivot.x != cell.x / 2
            set_json.write_text(json.dumps(data), encoding='utf-8')
            code, out, err = run(root, 'validate', set_json)
            self.assertEqual(code, 1)
            self.assertIn('R4: pivot.x must be cell.x / 2', out)
            data['pivot'] = [64, 104]
            data['id'] = 5                                                                     # not an id at all: the report still gets a place (work/unknown)
            set_json.write_text(json.dumps(data), encoding='utf-8')
            code, out, err = run(root, 'validate', set_json)
            self.assertEqual(code, 1)
            self.assertIn('R1: id must match', out)
            self.assertTrue((root / 'work' / 'unknown' / 'report_shipped.json').is_file())
            code, out, err = run(root, 'validate', tmp / 'nowhere.json')
            self.assertEqual(code, 2)


class MultiRowEndToEndTest(unittest.TestCase):
    """The format still allows rows 1..8 (rules R1-R10): five directions with the explicit --directions / --mirror of the old default."""

    def test_five_rows_and_three_mirrors_still_build_a_valid_set(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            root, raws, shared = tmp / 'sprites', tmp / 'raws', tmp / 'shared'
            files = helpers.write_raws(raws, tail=False)
            for d in STORED5:
                code, out, err = run(root, 'ingest', files[d], '--id', 'synth_hero', '--direction', d, '--grid', '3x2', '--k', 2)
                self.assertEqual(code, 0, err + out)
            self.assertEqual(run(root, 'assemble', '--id', 'synth_hero', '--directions', ','.join(STORED5), '--mirror', 'SW:SE,W:E,NW:NE')[0], 0)
            self.assertEqual(run(root, 'export', '--id', 'synth_hero', '--out', shared)[0], 0)
            data = read_json(shared / 'synth_hero' / 'set.json')
            self.assertEqual(data['face']['stored'], STORED5)
            self.assertEqual(data['sheets'][0]['size'], [768, 560])
            self.assertEqual(setformat.validate_set(data), [])
            code, out, err = run(root, 'review', 'synth_hero', '--out', tmp / 'review', '--which', 'C1,C3,C5')
            self.assertEqual(code, 0, err + out)
            self.assertEqual(len(list((tmp / 'review').glob('*.png'))), 3)


if __name__ == '__main__':
    unittest.main()
