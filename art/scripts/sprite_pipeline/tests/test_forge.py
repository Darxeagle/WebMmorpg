"""The archetype generator: archetypes.json, `forge` (dry run, candidates, ingest, contact sheet, budget guard, vision QA with a fake OpenAI), `adopt` (assemble + export).
No real API call, no key, no money: every network access is the FakeOpenAI of fake_openai.py (`requests.post` is replaced; helpers.py makes any socket access fail)."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

import helpers
from fake_openai import FakeOpenAI, qa_answer, rank_answer
from helpers import run
from sprite_pipeline import archetypes, brief as brief_mod, setformat
from sprite_pipeline.generate import prepare_ref
from sprite_pipeline.util import POSES4, SPRITES_DIR, read_json, read_jsonl, sha256_bytes

SECRET = 'sk-test-SECRET-0123456789abcdef'
BRIEF = str(helpers.EXAMPLE_BRIEF)
CHARACTER = 'a stocky dwarf guard in a green tabard with a round iron helm, a long grey beard and a heavy warhammer gripped in both hands'
IDS = ['human_warrior', 'human_ranger', 'human_mage', 'elf_warrior', 'elf_ranger', 'elf_mage', 'orc_warrior', 'orc_ranger', 'orc_mage']


def sheet_png(n):
    """The n-th candidate: a synthetic 2x2 sheet (idle, walk, windup, strike) facing right, a little different in height each time."""
    return helpers.png_of(helpers.make_pose_sheet('E', POSES4, (2, 2), 704, helpers.KEY, (1.0, 0.95, 1.05, 0.9)[n % 4], tail=False))


class ArchetypesTest(unittest.TestCase):
    def test_nine_archetypes_race_by_class_with_the_words_the_prompt_needs(self):
        table = archetypes.load()
        self.assertEqual(list(table), IDS)
        for aid, e in table.items():
            race, cls = aid.split('_')
            self.assertEqual((e['race'], e['class'], e['sheet']), (race, cls, '%s_1.png' % aid))
            for field in ('summary', 'build', 'weapon', 'fighting_style', 'not_for', 'look', 'reach'):
                self.assertTrue(e[field].strip(), (aid, field))
            self.assertTrue(e['best_for'], aid)
            self.assertEqual(sorted(e['poses']), sorted(POSES4))

    @unittest.skipUnless((SPRITES_DIR / 'sources' / 'heroes').is_dir(),
                         'art/sprites/sources/heroes is not here: the hero reference sheets are not part of the public copy of the repository')
    def test_every_sheet_is_in_the_repo_and_is_a_2x2_sheet(self):
        for aid in IDS:
            p = archetypes.sheet_path(archetypes.get(aid), SPRITES_DIR / 'sources' / 'heroes')
            with Image.open(p) as im:
                self.assertEqual(im.size[0], im.size[1], aid)

    def test_the_reference_note_describes_the_sheet(self):
        note = archetypes.reference_note(archetypes.get('orc_mage'))
        self.assertIn('spear', note)
        self.assertIn('wind-up =', note)

    def test_unknown_and_missing(self):
        with self.assertRaises(Exception) as cm:
            archetypes.get('dwarf_bard')
        self.assertIn('human_warrior', str(cm.exception))
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(Exception) as cm:
                archetypes.sheet_path(archetypes.get('elf_mage'), tmp)
            self.assertIn('import-heroes', str(cm.exception))

    def test_the_archetypes_command_lists_the_nine(self):
        code, out, err = run(Path(tempfile.gettempdir()) / 'nowhere_sprites', 'archetypes')
        self.assertEqual(code, 0, err)
        for aid in IDS:
            self.assertIn(aid, out)
        self.assertIn('best for:', out)


class ForgeBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'sprites'
        heroes = self.root / 'sources' / 'heroes'
        heroes.mkdir(parents=True)
        for aid in IDS:                                                                   # stand-in archetype sheets (the real ones are 17 MB together)
            helpers.make_pose_sheet('E', POSES4, (2, 2), 512, helpers.KEY).save(heroes / ('%s_1.png' % aid))
        self.shared = Path(self.tmp.name) / 'shared'
        self.env = mock.patch.dict(os.environ, {'OPENAI_API_KEY': SECRET})
        self.env.start()
        self.fake = FakeOpenAI(sheet_png, {'sheet_qa': lambda c: qa_answer(), 'sheet_rank': lambda c: rank_answer([7] * c['images'], 2)})
        self.patch = mock.patch('requests.post', self.fake.post)
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.env.stop()
        self.tmp.cleanup()

    def forge(self, *extra, sid='thorn_guard'):
        return run(self.root, 'forge', '--id', sid, '--archetype', 'human_warrior', '--character', CHARACTER, *extra)

    def raw(self, sid='thorn_guard'):
        return self.root / 'raw' / sid

    def forge_dir(self, sid='thorn_guard'):
        return self.root / 'work' / sid / 'forge'

    def which(self, call):
        """The number of the candidate a vision call looked at (its LAST picture): the calls come from parallel threads, so the order says nothing."""
        key = brief_mod.brief_key(read_json(self.root / 'briefs' / 'thorn_guard.json'))
        for p in self.raw().glob('sheet_c*.png'):
            if sha256_bytes(prepare_ref(p, key)[0]) == call['shas'][-1]:
                return int(p.stem.rsplit('_c', 1)[1])
        raise AssertionError('a vision call looked at a picture that is no candidate')

    def everything(self):
        return b'\n'.join(p.read_bytes() for p in Path(self.tmp.name).rglob('*') if p.is_file())


class ForgeDryRunTest(ForgeBase):
    def test_a_dry_run_prints_everything_and_calls_and_writes_nothing(self):
        os.environ.pop('OPENAI_API_KEY')                                                   # a dry run neither needs nor reads the key
        code, out, err = self.forge('--dry-run', '--candidates', 4, '--qa', '--palette', 'tabard=#2f6b3a,steel=#9aa4b0', '--weapon-kind', 'warhammer')
        self.assertEqual(code, 0, err)
        self.assertEqual(self.fake.calls, [])
        self.assertFalse(self.raw().exists() or (self.root / 'work').exists() or (self.root / 'briefs').exists())          # nothing written, not even the brief
        self.assertIn('DRY RUN', out)
        self.assertIn(CHARACTER, out)                                                      # the prompt itself
        self.assertIn('tabard #2f6b3a', out)
        self.assertIn('from the archetype human_warrior', out)
        self.assertIn('reference (the only one): human_warrior_1.png', out)
        self.assertIn('candidates 4 per round', out)
        self.assertIn('estimated cost per call: $0.0', out)
        self.assertIn('estimated drawing total: $0.', out)
        self.assertIn('vision QA ON', out)
        self.assertIn('4 + 1 ranking call(s)', out)
        self.assertIn('style: the look of the reference sheet', out)
        self.assertIn('within budget', out)

    def test_the_budget_verdict_counts_qa_and_the_ledger(self):
        code, out, err = self.forge('--dry-run', '--candidates', 3, '--budget-usd', 0.05)
        self.assertIn('would be REFUSED', out)
        self.raw().mkdir(parents=True)
        (self.raw() / 'log.jsonl').write_text(json.dumps({'label': 'sheet_c1', 'est_cost_usd': 1.95}) + '\n', encoding='utf-8')
        code, out, err = self.forge('--dry-run', '--candidates', 3)
        self.assertIn('$1.9500', out)
        self.assertIn('would be REFUSED', out)

    def test_the_style_is_a_plain_field_and_the_only_default_is_the_look_of_the_sheet(self):
        code, out, err = self.forge('--dry-run', '--style', 'soft hand-painted gouache, no outlines')
        self.assertIn('soft hand-painted gouache', out)
        self.assertNotIn('comic-book cel shading', out)
        self.assertIn('style: soft hand-painted gouache, no outlines', out)
        code, out, err = self.forge('--dry-run')
        self.assertIn('comic-book cel shading', out)

    def test_list_archetypes_and_the_errors(self):
        code, out, err = run(self.root, 'forge', '--list-archetypes')
        self.assertEqual(code, 0, err)
        self.assertIn('orc_ranger', out)
        for args, why in ((('--id', 'thorn_guard', '--character', CHARACTER, '--dry-run'), 'no archetype'),
                          (('--id', 'thorn_guard', '--archetype', 'dwarf_bard', '--character', CHARACTER, '--dry-run'), 'unknown archetype'),
                          (('--id', 'thorn_guard', '--archetype', 'orc_mage', '--dry-run'), 'no brief at'),
                          (('--id', 'thorn_guard', '--archetype', 'orc_mage', '--character', CHARACTER, '--rounds', 2, '--dry-run'), 'needs --qa'),
                          (('--id', 'thorn_guard', '--archetype', 'orc_mage', '--character', CHARACTER, '--candidates', 9, '--dry-run'), '--candidates must be'),
                          (('--archetype', 'orc_mage', '--character', CHARACTER, '--dry-run'), '--id is required'),
                          (('--id', 'Bad Id', '--archetype', 'orc_mage', '--character', CHARACTER, '--dry-run'), 'must match'),
                          (('--id', 'thorn_guard', '--archetype', 'orc_mage', '--character', 'short', '--dry-run'), 'character must be')):
            code, out, err = run(self.root, 'forge', *args)
            self.assertEqual(code, 2, (args, out))
            self.assertIn(why, err, args)
        self.assertEqual(self.fake.calls, [])

    def test_a_brief_file_is_used_and_flags_lay_over_it(self):
        code, out, err = run(self.root, 'forge', '--id', 'example', '--brief', BRIEF, '--dry-run')
        self.assertEqual(code, 0, err)
        self.assertIn('the archetype human_warrior', out)                                  # the brief's own archetype
        self.assertIn('the right hand holds the longsword', out)
        code, out, err = run(self.root, 'forge', '--id', 'example', '--brief', BRIEF, '--archetype', 'elf_ranger', '--dry-run')
        self.assertIn('the archetype elf_ranger', out)
        self.assertIn('reference (the only one): elf_ranger_1.png', out)


STYLE = 'soft hand-painted gouache, no outlines'
WOLF = 'a lean grey wolf with a pale belly, yellow eyes, a thick ruff and a bushy tail'


class QuadrupedTest(ForgeBase):
    """A creature no archetype fits (a wolf): `--body quadruped`, no reference picture, /images/generations, a lower figure."""

    def wolf(self, *extra, **kw):
        return run(self.root, 'forge', '--id', kw.get('sid', 'grey_wolf'), '--body', 'quadruped', '--character', WOLF, *extra)

    def test_a_dry_run_needs_no_archetype_and_says_there_is_no_reference(self):
        os.environ.pop('OPENAI_API_KEY')
        code, out, err = self.wolf('--dry-run', '--figure', 44)
        self.assertEqual(code, 2)
        self.assertIn('a quadruped needs a style', err)
        code, out, err = self.wolf('--dry-run', '--figure', 44, '--style', STYLE)
        self.assertEqual(code, 0, err)
        self.assertIn('the words alone (quadruped, no archetype)', out)
        self.assertIn('no reference picture: text only', out)
        self.assertIn('shipped idle figure height 44 px', out)
        self.assertIn('THERE IS NO REFERENCE PICTURE', out)
        self.assertNotIn('HANDS AND PROPS', out)
        self.assertFalse(self.raw('grey_wolf').exists())
        self.assertEqual(self.fake.calls, [])

    def test_an_archetype_and_a_quadruped_do_not_go_together(self):
        code, out, err = self.wolf('--archetype', 'orc_warrior', '--style', STYLE, '--dry-run')
        self.assertEqual(code, 2)
        self.assertIn('a quadruped has no archetype', err)

    def test_candidates_are_drawn_without_a_picture_and_registered_at_the_lower_figure(self):
        code, out, err = self.wolf('--candidates', 2, '--figure', 44, '--style', STYLE)
        self.assertEqual(code, 0, err + out)
        images = self.fake.of_kind('image')
        self.assertEqual([(c['images'], c['endpoint']) for c in images], [(0, 'generations')] * 2)
        self.assertIn(WOLF, images[0]['prompt'])
        info = read_json(self.forge_dir('grey_wolf') / 'c1' / 'E.json')
        self.assertEqual(info['figure_height'], 6 * 44)
        self.assertEqual(read_json(self.root / 'briefs' / 'grey_wolf.json')['body'], 'quadruped')
        self.assertNotIn('archetype', read_json(self.root / 'briefs' / 'grey_wolf.json'))
        code, out, err = run(self.root, 'adopt', '--id', 'grey_wolf', '--candidate', 1, '--out', self.shared)
        self.assertEqual(code, 0, err + out)
        data = read_json(self.shared / 'grey_wolf' / 'set.json')
        self.assertEqual(setformat.validate_set(data), [])
        self.assertNotIn('archetype', data['meta'])
        self.assertIn('without an archetype or a reference picture (quadruped)', data['meta']['source'])


class ForgeRunTest(ForgeBase):
    def test_candidates_are_drawn_ingested_and_put_on_a_contact_sheet(self):
        code, out, err = self.forge('--candidates', 3)
        self.assertEqual(code, 0, err + out)
        images = self.fake.of_kind('image')
        self.assertEqual(len(images), 3)
        for c in images:                                                                   # the archetype sheet is the only reference picture, in the prompt as in the call
            self.assertEqual((c['images'], c['model'], c['quality'], c['size'], c['has_key']), (1, 'gpt-image-2.5-flare', 'low', '1408x1408', True))
            self.assertIn('THE REFERENCE is a character of a similar archetype', c['prompt'])
            self.assertIn(CHARACTER, c['prompt'])
            self.assertIn('always facing RIGHT', c['prompt'])
        self.assertEqual(self.fake.of_kind('vision'), [])                                  # QA is off unless asked
        for n in (1, 2, 3):
            self.assertTrue((self.raw() / ('sheet_c%d.png' % n)).is_file())
            self.assertTrue((self.forge_dir() / ('c%d' % n) / 'E.png').is_file())
            info = read_json(self.forge_dir() / ('c%d' % n) / 'E.json')
            self.assertEqual((info['direction'], info['pose_names']), ('E', POSES4))
            self.assertEqual(info['generation']['label'], 'sheet_c%d' % n)
        summary = read_json(self.forge_dir() / 'summary.json')
        self.assertEqual([c['n'] for c in summary['candidates']], [1, 2, 3])
        self.assertTrue(all(c['ingested'] for c in summary['candidates']))
        self.assertIsNone(summary['best'])
        with Image.open(self.forge_dir() / 'contact.png') as im:
            self.assertLessEqual(max(im.size), 1500)
        self.assertIn('contact sheet:', out)
        self.assertIn('adopt --id thorn_guard --candidate', out)
        ledger = read_jsonl(self.raw() / 'log.jsonl')
        self.assertEqual(len(ledger), 3)
        self.assertTrue(all(l['kind'] == 'sheet' and l['archetype'] == 'human_warrior' and l['status'] == 'ok' for l in ledger))
        brief = read_json(self.root / 'briefs' / 'thorn_guard.json')                       # the brief records the archetype
        self.assertEqual((brief['archetype'], brief['character']), ('human_warrior', CHARACTER))
        self.assertNotIn(SECRET.encode(), self.everything())
        self.assertNotIn(SECRET, out + err)

    def test_a_second_run_adds_candidates_and_the_contact_sheet_shows_all(self):
        self.assertEqual(self.forge('--candidates', 2)[0], 0)
        self.assertEqual(self.forge('--candidates', 2)[0], 0)
        summary = read_json(self.forge_dir() / 'summary.json')
        self.assertEqual([c['n'] for c in summary['candidates']], [1, 2, 3, 4])
        self.assertTrue((self.raw() / 'sheet_c4.png').is_file())

    def test_the_budget_guard_refuses_a_candidate_before_the_call(self):
        code, out, err = self.forge('--candidates', 3, '--budget-usd', 0.05)             # ~0.02 each: two fit, the third would not
        self.assertEqual(code, 1)
        self.assertEqual(len(self.fake.of_kind('image')), 2)
        self.assertIn('refused', out)
        self.assertIn('over the cap', out)
        self.assertEqual(len(read_jsonl(self.raw() / 'log.jsonl')), 2)
        self.assertTrue((self.forge_dir() / 'contact.png').is_file())                      # what was drawn can still be chosen from

    def test_no_key_stops_before_anything(self):
        os.environ.pop('OPENAI_API_KEY')
        code, out, err = self.forge()
        self.assertEqual(code, 2)
        self.assertIn('OPENAI_API_KEY is not set', err)
        self.assertEqual(self.fake.calls, [])
        self.assertFalse(self.raw().exists() or (self.root / 'briefs').exists())
        code, out, err = self.forge('--qa')
        self.assertEqual(code, 2)

    def test_a_picture_that_cannot_be_ingested_is_reported_and_the_others_go_on(self):
        blank = helpers.png_of(Image.new('RGB', (704, 704), helpers.KEY))
        self.fake.images = lambda n: blank if n == 0 else sheet_png(n)
        code, out, err = self.forge('--candidates', 2)
        self.assertEqual(code, 0, err + out)
        self.assertIn('could not be ingested', out)
        summary = read_json(self.forge_dir() / 'summary.json')
        self.assertEqual([(c['n'], c['ingested']) for c in summary['candidates']], [(1, False), (2, True)])
        self.assertTrue((self.forge_dir() / 'contact.png').is_file())

    def test_nothing_ingestible_is_exit_1_without_a_contact_sheet(self):
        blank = helpers.png_of(Image.new('RGB', (704, 704), helpers.KEY))
        self.fake.images = lambda n: blank
        code, out, err = self.forge()
        self.assertEqual(code, 1)
        self.assertFalse((self.forge_dir() / 'contact.png').exists())


class ForgeQaTest(ForgeBase):
    def test_qa_checks_every_candidate_and_ranks_the_ones_that_pass(self):
        verdicts = {1: qa_answer(), 2: qa_answer(poses_ok={'idle': True, 'walk': False, 'windup': True, 'strike': True}, fix_hint='make the walk a real step'), 3: qa_answer(overall=8)}
        self.fake.vision['sheet_qa'] = lambda c: verdicts[self.which(c)]
        code, out, err = self.forge('--candidates', 3, '--qa')
        self.assertEqual(code, 0, err + out)
        qa_calls = [c for c in self.fake.of_kind('vision') if c['name'] == 'sheet_qa']
        rank_calls = [c for c in self.fake.of_kind('vision') if c['name'] == 'sheet_rank']
        self.assertEqual((len(qa_calls), len(rank_calls)), (3, 1))
        for c in qa_calls:                                                                  # image 1 is the archetype sheet, image 2 the candidate
            self.assertEqual((c['images'], c['model']), (2, 'gpt-5.5'))
            self.assertIn('NEW candidate', c['prompt'])
            self.assertIn('a sturdy human swordsman', c['prompt'])                           # the archetype's words in the questionnaire
        self.assertEqual(rank_calls[0]['images'], 2)                                        # the two that passed, side by side
        summary = read_json(self.forge_dir() / 'summary.json')
        by_n = {c['n']: c for c in summary['candidates']}
        self.assertEqual(sorted(n for n, c in by_n.items() if c['qa_passed']), [1, 3])
        self.assertFalse(by_n[2]['qa_passed'])
        self.assertTrue(summary['best'].startswith('sheet_c'))
        self.assertIn(summary['best'], ('sheet_c1', 'sheet_c3'))
        ledger = read_jsonl(self.raw() / 'log.jsonl')
        qa_lines = [l for l in ledger if l['kind'] == 'qa']
        self.assertEqual(len(qa_lines), 4)
        self.assertTrue(all(l['est_cost_usd'] == 0.05 and l['cost_basis'] == 'estimate' and l['model'] == 'gpt-5.5' for l in qa_lines))     # booked at the guessed price
        self.assertIn('QA picks', out)
        self.assertIn('rejected: the walk pose is wrong', out)
        self.assertNotIn(SECRET.encode(), self.everything())

    def test_the_models_pick_beats_a_higher_score(self):
        self.fake.vision['sheet_rank'] = lambda c: rank_answer([9, 5], 2)                    # candidate 2 is the model's choice although 1 scores higher
        code, out, err = self.forge('--candidates', 2, '--qa')
        self.assertEqual(code, 0, err + out)
        self.assertEqual(read_json(self.forge_dir() / 'summary.json')['best'], 'sheet_c2')

    def test_a_failed_round_feeds_its_problems_into_the_next_round(self):
        def qa(c):
            if self.which(c) <= 2:                                                            # the first round's two candidates both fail
                return qa_answer(overall=4, anatomy_ok=False, fix_hint='draw both hands on the grip')
            return qa_answer()
        self.fake.vision['sheet_qa'] = qa
        code, out, err = self.forge('--candidates', 2, '--qa', '--rounds', 3)
        self.assertEqual(code, 0, err + out)
        images = self.fake.of_kind('image')
        self.assertEqual(len(images), 4)                                                    # two rounds of two; the third was not needed
        self.assertNotIn('FIX THESE PROBLEMS', images[0]['prompt'])
        self.assertIn('FIX THESE PROBLEMS OF THE PREVIOUS ATTEMPT', images[2]['prompt'])
        self.assertIn('correct anatomy', images[2]['prompt'])
        self.assertIn('draw both hands on the grip', images[2]['prompt'])
        self.assertIn('no candidate passed: next round', out)
        summary = read_json(self.forge_dir() / 'summary.json')
        self.assertEqual(len(summary['candidates']), 4)
        self.assertIn(summary['best'], ('sheet_c3', 'sheet_c4'))

    def test_when_nothing_ever_passes_the_least_bad_is_named_as_such(self):
        self.fake.vision['sheet_qa'] = lambda c: qa_answer(overall=4 + self.which(c) % 2, anatomy_ok=False)
        code, out, err = self.forge('--candidates', 2, '--qa', '--rounds', 2)
        self.assertEqual(code, 0, err + out)
        self.assertEqual(len(self.fake.of_kind('image')), 4)
        self.assertIn('none passed the check', out)
        self.assertTrue(read_json(self.forge_dir() / 'summary.json')['best'])

    def test_qa_respects_the_budget_and_says_so(self):
        code, out, err = self.forge('--candidates', 2, '--qa', '--budget-usd', 0.06)       # two pictures (~0.04) fit, a 0.05 QA call does not
        self.assertEqual(code, 0, err + out)
        self.assertEqual(self.fake.of_kind('vision'), [])
        self.assertIn('QA not done', out)
        self.assertIn('over the cap', out)

    def test_a_refusing_vision_model_does_not_stop_the_forge(self):
        real_post = self.fake.post

        def post(url, **kw):
            if url.endswith('/chat/completions'):
                return helpers.FakeResponse(400, text='nope sk-test-SECRET-0123456789abcdef')
            return real_post(url, **kw)
        with mock.patch('requests.post', post):
            code, out, err = self.forge('--candidates', 2, '--qa')
        self.assertEqual(code, 0, err + out)
        self.assertIn('QA not done', out)
        self.assertNotIn(SECRET, out + err)
        self.assertTrue((self.forge_dir() / 'contact.png').is_file())
        self.assertEqual([l['status'] for l in read_jsonl(self.raw() / 'log.jsonl') if l['kind'] == 'qa'], ['failed', 'failed'])


class AdoptTest(ForgeBase):
    def test_the_chosen_candidate_becomes_a_one_row_set_that_remembers_where_it_came_from(self):
        self.assertEqual(self.forge('--candidates', 3)[0], 0)
        code, out, err = run(self.root, 'adopt', '--id', 'thorn_guard', '--candidate', 2, '--out', self.shared)
        self.assertEqual(code, 0, err + out)
        master = read_json(self.root / 'masters' / 'thorn_guard' / 'master.json')
        self.assertEqual(master['face'], {'stored': ['E'], 'mirror': {'W': 'E'}})
        data = read_json(self.shared / 'thorn_guard' / 'set.json')
        self.assertEqual(setformat.validate_set(data), [])
        self.assertEqual(data['face'], {'stored': ['E'], 'mirror': {'W': 'E'}})
        self.assertEqual(data['sheets'][0]['poses'], POSES4)
        self.assertEqual(data['sheets'][0]['size'][1], data['cell'][1])                    # one row
        self.assertEqual(data['clips']['walk']['frames'], ['walk'])
        self.assertEqual(data['motion']['walk_bob_px'], 3.0)
        self.assertEqual(data['meta']['archetype'], 'human_warrior')
        for part in ('candidate c2', 'archetype human_warrior', 'human_warrior_1.png', 'briefs/thorn_guard.json', 'look of the reference sheet'):
            self.assertIn(part, data['meta']['source'])
        self.assertEqual(data['meta']['generator'], 'gpt-image-2.5-flare')
        self.assertTrue((self.root / 'masters' / 'thorn_guard' / 'gen' / 'log.jsonl').is_file())           # the ledger and prompts travel with the master
        self.assertEqual(read_json(self.root / 'work' / 'thorn_guard' / 'report_shipped.json')['summary']['errors'], 0)
        self.assertNotIn(SECRET.encode(), self.everything())

    def test_the_style_is_recorded_in_the_source(self):
        self.assertEqual(self.forge('--candidates', 1, '--style', 'soft gouache')[0], 0)
        self.assertEqual(run(self.root, 'adopt', '--id', 'thorn_guard', '--candidate', 1, '--out', self.shared)[0], 0)
        self.assertIn('style: soft gouache', read_json(self.shared / 'thorn_guard' / 'set.json')['meta']['source'])

    def test_no_export_stops_at_the_master_and_bad_numbers_are_clear(self):
        self.assertEqual(self.forge('--candidates', 1)[0], 0)
        code, out, err = run(self.root, 'adopt', '--id', 'thorn_guard', '--candidate', 7, '--out', self.shared)
        self.assertEqual(code, 2)
        self.assertIn('no ingested candidate c7', err)
        self.assertIn('c1', err)
        code, out, err = run(self.root, 'adopt', '--id', 'thorn_guard', '--candidate', 1, '--out', self.shared, '--no-export')
        self.assertEqual(code, 0, err + out)
        self.assertTrue((self.root / 'masters' / 'thorn_guard' / 'master.json').is_file())
        self.assertFalse(self.shared.exists())
        code, out, err = run(self.root, 'adopt', '--id', 'nobody_here', '--candidate', 1)
        self.assertEqual(code, 2)


if __name__ == '__main__':
    unittest.main()
