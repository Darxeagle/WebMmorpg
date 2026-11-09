"""The shared helpers the modules used to copy: ids, the JSONL ledger reader, mirror pairs, the lower-body anchor of a silhouette."""
import tempfile
import unittest
from pathlib import Path

import helpers  # noqa: F401  (imported for its side effects: no network, sys.path)
from sprite_pipeline import budget, ingest
from sprite_pipeline.util import DEFAULT_K, DIRS8, GRID_POSES, MIRRORS_DEFAULT, POSES4, STORED_DEFAULT, read_jsonl, sha256_bytes, valid_id


class IdTest(unittest.TestCase):
    def test_valid_ids(self):
        for v in ('abc', 'warlord', 'hero_2_b', 'a' + 'b' * 40):
            self.assertTrue(valid_id(v), v)

    def test_invalid_ids_including_a_trailing_newline_and_non_strings(self):
        for v in ('ab', 'Warlord', '1abc', '_abc', 'war-lord', 'a' + 'b' * 41, '', 'abc\n', ' abc', None, 5, ['abc']):
            self.assertFalse(valid_id(v), repr(v))


class LedgerTest(unittest.TestCase):
    def test_read_jsonl_skips_blank_lines_and_a_missing_file_is_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(read_jsonl(Path(tmp) / 'nope.jsonl'), [])
            p = Path(tmp) / 'log.jsonl'
            p.write_text('{"a": 1}\n\n  \n{"b": [2]}\n', encoding='utf-8')
            self.assertEqual(read_jsonl(p), [{'a': 1}, {'b': [2]}])

    def test_the_budget_and_the_ingest_read_the_same_ledger_through_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp) / 'raw.png'
            raw.write_bytes(b'png bytes')
            log = Path(tmp) / 'log.jsonl'
            log.write_text('{"label": "turn_c1", "est_cost_usd": 0.5, "out_sha256": "%s", "quality": "low"}\n\n{"label": "turn_c2", "est_cost_usd": 0.25}\n' % sha256_bytes(b'png bytes'),
                           encoding='utf-8')
            self.assertEqual(budget.Budget(log, 2.0).spent(), 0.75)
            self.assertEqual(ingest.generation_of(raw, tmp), {'label': 'turn_c1', 'quality': 'low', 'est_cost_usd': 0.5})
            self.assertIsNone(ingest.generation_of(raw, Path(tmp) / 'elsewhere'))


class CompassTest(unittest.TestCase):
    def test_a_character_is_one_row_facing_right_mirrored_for_left(self):
        self.assertEqual(STORED_DEFAULT, ['E'])
        self.assertEqual(MIRRORS_DEFAULT, {'W': 'E'})
        self.assertTrue(set(STORED_DEFAULT) | set(MIRRORS_DEFAULT) <= set(DIRS8))
        self.assertEqual(POSES4, ['idle', 'walk', 'windup', 'strike'])
        self.assertEqual(GRID_POSES[(2, 2)], POSES4)
        self.assertEqual(DEFAULT_K, 6)


if __name__ == '__main__':
    unittest.main()
