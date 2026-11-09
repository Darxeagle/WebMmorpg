"""The command line: import-heroes, generate (dry run and a mocked call), exit codes. Nothing here touches RpgGodot (except one read-only dry run when it exists) or the network."""
import hashlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

import helpers
from helpers import run
from sprite_pipeline import generate, heroes
from sprite_pipeline.generators import openai_edit
from sprite_pipeline.util import sha256_bytes

SECRET = 'sk-test-SECRET-0123456789abcdef'
BRIEF = str(helpers.EXAMPLE_BRIEF)
PNG = helpers.png_of(helpers.make_pose_sheet('E', ['idle', 'walk', 'windup', 'strike'], (2, 2), 256))


def all_bytes(folder):
    return b'\n'.join(p.read_bytes() for p in Path(folder).rglob('*') if p.is_file())


class HeroesTest(unittest.TestCase):
    def fake_source(self, tmp, skip=None):
        src = Path(tmp) / 'RpgGodot_heroes'
        src.mkdir()
        for i, row in enumerate(heroes.HEROES):
            if row[0] == skip:
                continue
            Image.new('RGBA', (8, 8), (i, 0, 0, 255)).save(src / heroes.sheet_file(row[0]))
        return src

    def test_the_table_is_the_audits_table_1_1(self):
        self.assertEqual(len(heroes.HEROES), 28)
        self.assertEqual(len({h[0] for h in heroes.HEROES}), 28)
        self.assertEqual(sum(h[4] for h in heroes.HEROES), 17860575)                  # the audit's total (17.03 MiB)
        self.assertEqual(sum(1 for h in heroes.HEROES if h[3]), 27)                  # 27 MergeBattler copies ...
        self.assertEqual([h[0] for h in heroes.HEROES if not h[3]], ['plague_doctor'])    # ... and the generated one

    def test_dry_run_lists_28_files_and_copies_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.fake_source(tmp)
            code, out, err = run(tmp, 'import-heroes', '--src', src, '--dry-run')
            self.assertEqual(code, 0, err)
            self.assertEqual(sum(1 for line in out.splitlines() if line.endswith('.png') or '_1.png' in line.split()[0]), 28)
            self.assertIn('28 files', out)
            self.assertIn('dry run', out)
            self.assertFalse((Path(tmp) / 'sources').exists())

    def test_copy_with_provenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.fake_source(tmp)
            res = heroes.import_heroes(src, Path(tmp) / 'dest', today='2026-10-17')
            self.assertEqual(res['copied'], 28)
            prov = json.loads((Path(tmp) / 'dest' / 'provenance.json').read_text(encoding='utf-8'))
            self.assertEqual(prov['date'], '2026-10-17')
            self.assertIn('mine and may be used directly', prov['rights'])
            self.assertEqual(len(prov['files']), 28)
            by = {f['file']: f for f in prov['files']}
            wl = by['human_warrior_1.png']
            self.assertEqual(wl['sha256'], hashlib.sha256((src / 'human_warrior_1.png').read_bytes()).hexdigest())
            self.assertEqual(wl['size'], (src / 'human_warrior_1.png').stat().st_size)
            self.assertEqual(wl['rpggodot_path'], 'art/heroes/human_warrior_1.png')
            self.assertEqual(wl['hero'], 'warlord')
            self.assertEqual(wl['mergebattler_source'], 'Human-Warrior/human_warrior_1')
            self.assertIn('byte-identical', wl['origin'])
            self.assertIn('generated', by['plague_doctor_1.png']['origin'])
            self.assertIsNone(by['plague_doctor_1.png']['mergebattler_source'])
            for f in prov['files']:                                                    # copies are byte-identical
                self.assertEqual((Path(tmp) / 'dest' / f['file']).read_bytes(), (src / f['file']).read_bytes())
            self.assertEqual(sum(1 for f in prov['files'] if f['mergebattler_source']), 27)

    def test_a_missing_sheet_is_an_error_and_nothing_is_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = self.fake_source(tmp, skip='moonhunter')
            code, out, err = run(tmp, 'import-heroes', '--src', src)
            self.assertEqual(code, 2)
            self.assertIn('moonhunter_1.png', err)
            self.assertFalse((Path(tmp) / 'sources').exists())

    @unittest.skipUnless(heroes.DEFAULT_SRC.is_dir(), 'RpgGodot is not on this machine')
    def test_the_real_source_dry_run_lists_28_files_of_the_audited_sizes(self):
        with tempfile.TemporaryDirectory() as tmp:
            code, out, err = run(tmp, 'import-heroes', '--dry-run')
            self.assertEqual(code, 0, err)
            self.assertIn('28 files', out)
            self.assertIn('17.9 MB', out)
            rows = heroes.plan()
            self.assertTrue(all(r['size'] == r['audit_size'] for r in rows))
            self.assertFalse((Path(tmp) / 'sources').exists())


class GenerateDryRunTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        helpers.make_pose_sheet('E', ['idle', 'walk', 'windup', 'strike'], (2, 2), 256).save(self.root / 'ref1.png')
        cut = Image.new('RGBA', (1500, 1200), (0, 0, 0, 0))
        cut.paste((10, 200, 30, 255), (100, 100, 700, 1000))
        cut.save(self.root / 'ref2_cutout.png')
        heroes_dir = self.root / 'sources' / 'heroes'
        heroes_dir.mkdir(parents=True)
        cut.save(heroes_dir / 'human_warrior_1.png')                                    # a stand-in archetype sheet (the real ones are 17 MB: not needed here)
        self.env = mock.patch.dict(os.environ, {}, clear=False)
        self.env.start()
        os.environ.pop('OPENAI_API_KEY', None)                                          # a dry run must not need (or read) the key
        self.transport = mock.patch.object(openai_edit, 'requests_transport', side_effect=AssertionError('the API was called'))
        self.transport.start()

    def tearDown(self):
        self.transport.stop()
        self.env.stop()
        self.tmp.cleanup()

    def test_sheet_dry_run_prints_prompt_refs_and_cost_and_calls_nothing(self):
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--ref', self.root / 'ref1.png', '--ref', self.root / 'ref2_cutout.png',
                             '--candidates', 3, '--dry-run')
        self.assertEqual(code, 0, err)
        self.assertIn('DRY RUN', out)
        self.assertIn('2D game character sprite sheet', out)                              # the prompt itself
        self.assertIn('estimated cost per call: $0.0', out)
        self.assertIn('estimated total: $0.', out)
        self.assertIn('model gpt-image-2.5-flare  quality low  size 1408x1408', out)
        self.assertIn('references (2)', out)
        self.assertIn('1. ref1.png', out)
        self.assertIn('2. ref2_cutout.png  1024x819', out)                              # a cut-out is flattened on the key and brought down to 1024 px
        self.assertIn('sheet_c1, sheet_c2, sheet_c3', out)
        self.assertIn('key colour cyan (#00FFFF)', out)
        self.assertIn('within budget', out)
        self.assertFalse((self.root / 'raw').exists())                                    # nothing was written

    def test_the_budget_verdict(self):
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--grid', '3x2', '--ref', self.root / 'ref1.png', '--budget-usd', 0.01, '--dry-run')
        self.assertEqual(code, 0, err)
        self.assertIn('sheet_c1', out)
        self.assertIn('3x2 grid', out)
        self.assertIn('would be REFUSED by the budget guard', out)

    def test_an_archetype_is_the_only_reference_picture(self):
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--archetype', 'human_warrior', '--dry-run')
        self.assertEqual(code, 0, err)
        self.assertIn('references (1)', out)
        self.assertIn('1. human_warrior_1.png  1024x819', out)
        self.assertIn('THE REFERENCE is a character of a similar archetype', out)
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--archetype', 'human_warrior', '--ref', self.root / 'ref1.png', '--dry-run')
        self.assertEqual(code, 2)
        self.assertIn('only reference picture', err)
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--archetype', 'dwarf_bard', '--dry-run')
        self.assertEqual(code, 2)
        self.assertIn('unknown archetype', err)

    def test_dry_run_counts_what_the_ledger_already_spent(self):
        log = self.root / 'raw' / 'example' / 'log.jsonl'
        log.parent.mkdir(parents=True)
        log.write_text(json.dumps({'label': 'sheet_c1', 'est_cost_usd': 1.99}) + '\n', encoding='utf-8')
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--dry-run')
        self.assertIn('spent so far in', out)
        self.assertIn('$1.9900', out)
        self.assertIn('REFUSED', out)

    def test_errors_exit_with_2(self):
        code, out, err = run(self.root, 'generate', '--id', 'someone_else', '--brief', BRIEF, '--dry-run')
        self.assertEqual(code, 2)
        self.assertIn('the brief says id', err)
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--candidates', 99, '--dry-run')
        self.assertEqual(code, 2)
        code, out, err = run(self.root, 'generate', '--id', 'Bad Id', '--brief', BRIEF, '--dry-run')
        self.assertEqual(code, 2)
        code, out, err = run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--grid', '4x4', '--dry-run')
        self.assertEqual(code, 2)

    def test_the_turnaround_and_mannequin_routes_are_gone(self):
        with self.assertRaises(SystemExit):
            run(self.root, 'generate', 'turnaround', '--id', 'example', '--brief', BRIEF, '--dry-run')
        with self.assertRaises(SystemExit):
            run(self.root, 'mannequin', '--id', 'example')

    def test_prepare_ref_flattens_cutouts_on_the_key_and_limits_the_size(self):
        png, size = generate.prepare_ref(self.root / 'ref2_cutout.png', 'magenta')
        im = Image.open(io.BytesIO(png))
        self.assertEqual(im.mode, 'RGB')
        self.assertEqual(max(im.size), 1024)
        self.assertEqual(im.getpixel((2, 2)), (255, 0, 255))
        png, size = generate.prepare_ref(self.root / 'ref1.png', 'magenta')
        self.assertEqual(size, (256, 256))                                               # small pictures keep their size


class GenerateCallTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        helpers.make_pose_sheet('E', ['idle', 'walk', 'windup', 'strike'], (2, 2), 256).save(self.root / 'ref1.png')
        self.env = mock.patch.dict(os.environ, {'OPENAI_API_KEY': SECRET})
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
        return run(self.root, 'generate', '--id', 'example', '--brief', BRIEF, '--ref', self.root / 'ref1.png', *extra)

    def test_a_call_saves_raw_response_prompt_refs_and_a_ledger_line(self):
        code, out, err = self.gen('--candidates', 2)
        self.assertEqual(code, 0, err + out)
        raw = self.root / 'raw' / 'example'
        for label in ('sheet_c1', 'sheet_c2'):
            self.assertEqual((raw / (label + '.png')).read_bytes(), PNG)
            self.assertIn('data0_extra', json.loads((raw / (label + '.response.json')).read_text(encoding='utf-8')))
            self.assertIn('2D game character sprite sheet', (raw / 'prompts' / (label + '.txt')).read_text(encoding='utf-8'))
        self.assertEqual(len(list((raw / 'refs').glob('*.png'))), 1)                    # one reference, stored once by content hash
        lines = [json.loads(l) for l in (raw / 'log.jsonl').read_text(encoding='utf-8').splitlines()]
        self.assertEqual(sorted(l['label'] for l in lines), ['sheet_c1', 'sheet_c2'])
        for l in lines:
            self.assertEqual((l['status'], l['est_cost_usd'], l['cost_basis'], l['generator'], l['quality'], l['model']),
                             ('ok', 0.0315, 'usage', 'openai_edit', 'low', 'gpt-image-2.5-flare'))
            self.assertEqual(l['kind'], 'sheet')
            self.assertEqual(l['out_sha256'], sha256_bytes(PNG))
            self.assertEqual(l['usage']['output_tokens'], 255)
            self.assertEqual(l['refs'][0]['name'], 'ref1.png')
        self.assertEqual(len(self.transport.calls), 2)
        self.assertIn('spent so far: $0.0630', out)
        self.assertNotIn(SECRET.encode(), all_bytes(self.root))                          # the key is written nowhere
        self.assertNotIn(SECRET, out + err)

    def test_numbering_continues_and_the_budget_guard_refuses_before_the_call(self):
        self.assertEqual(self.gen()[0], 0)
        self.assertEqual(self.gen()[0], 0)
        self.assertTrue((self.root / 'raw' / 'example' / 'sheet_c2.png').is_file())
        calls = len(self.transport.calls)
        before = (self.root / 'raw' / 'example' / 'log.jsonl').read_bytes()
        code, out, err = self.gen('--budget-usd', 0.07)                                  # 0.063 spent + ~0.03 would exceed 0.07
        self.assertEqual(code, 1)
        self.assertIn('refused', out)
        self.assertIn('over the cap', out)
        self.assertEqual(len(self.transport.calls), calls)                                # no API call
        self.assertEqual((self.root / 'raw' / 'example' / 'log.jsonl').read_bytes(), before)
        self.assertFalse((self.root / 'raw' / 'example' / 'sheet_c3.png').exists())

    def test_a_refused_request_is_logged_as_failed_with_zero_cost_and_no_key(self):
        self.transport.answers = [helpers.FakeResponse(400, text='moderation: key %s' % SECRET)]
        code, out, err = self.gen()
        self.assertEqual(code, 1)
        line = json.loads((self.root / 'raw' / 'example' / 'log.jsonl').read_text(encoding='utf-8').splitlines()[0])
        self.assertEqual((line['status'], line['est_cost_usd']), ('failed', 0.0))
        self.assertNotIn(SECRET.encode(), all_bytes(self.root))
        self.assertNotIn(SECRET, out + err)
        self.assertFalse((self.root / 'raw' / 'example' / 'sheet_c1.png').exists())

    def test_no_key_stops_before_the_ledger_and_the_network(self):
        os.environ.pop('OPENAI_API_KEY')
        code, out, err = self.gen()
        self.assertEqual(code, 2)
        self.assertIn('OPENAI_API_KEY is not set', err)
        self.assertEqual(self.transport.calls, [])
        self.assertFalse((self.root / 'raw').exists())

    def test_an_external_file_enters_without_a_key_and_without_the_network(self):
        os.environ.pop('OPENAI_API_KEY')
        ext = self.root / 'from_figma.png'
        ext.write_bytes(PNG)
        code, out, err = self.gen('--external-file', ext)
        self.assertEqual(code, 0, err + out)
        self.assertEqual(self.transport.calls, [])
        line = json.loads((self.root / 'raw' / 'example' / 'log.jsonl').read_text(encoding='utf-8').splitlines()[0])
        self.assertEqual((line['generator'], line['est_cost_usd'], line['cost_basis']), ('external_file', 0.0, 'none'))
        self.assertEqual((self.root / 'raw' / 'example' / 'sheet_c1.png').read_bytes(), PNG)

    def test_a_generated_raw_is_recognised_by_ingest_through_the_ledger(self):
        self.assertEqual(self.gen()[0], 0)
        raw = self.root / 'raw' / 'example' / 'sheet_c1.png'
        helpers.make_pose_sheet('E', ['idle', 'walk', 'windup', 'strike'], (2, 2), 704).save(raw)       # stand-in picture of the right layout, same file name
        log = self.root / 'raw' / 'example' / 'log.jsonl'
        entry = json.loads(log.read_text(encoding='utf-8').splitlines()[0])
        entry['out_sha256'] = sha256_bytes(raw.read_bytes())
        log.write_text(json.dumps(entry) + '\n', encoding='utf-8')
        code, out, err = run(self.root, 'ingest', raw, '--id', 'example', '--k', 2)
        self.assertEqual(code, 0, err + out)
        info = json.loads((self.root / 'work' / 'example' / 'E.json').read_text(encoding='utf-8'))
        self.assertEqual(info['generation']['label'], 'sheet_c1')
        self.assertEqual(info['generation']['quality'], 'low')
        self.assertEqual(info['pose_names'], ['idle', 'walk', 'windup', 'strike'])


if __name__ == '__main__':
    unittest.main()
