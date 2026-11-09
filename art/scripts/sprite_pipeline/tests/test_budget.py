import json
import tempfile
import threading
import unittest
from pathlib import Path

import helpers  # noqa: F401  (imported for its side effects: no network, sys.path)
from sprite_pipeline import budget

TRIAL_A_USAGE = {'input_tokens': 3542, 'input_tokens_details': {'image_tokens': 2048, 'text_tokens': 1494}, 'output_tokens': 255}


class CostTest(unittest.TestCase):
    def test_cost_from_usage_reproduces_trial_a(self):
        self.assertEqual(budget.cost_from_usage(TRIAL_A_USAGE), 0.0315)              # (1494 x 5 + 2048 x 8 + 255 x 30) / 1e6
        self.assertEqual(budget.cost_from_usage({'input_tokens': 1000, 'output_tokens': 100}), round((1000 * 5 + 100 * 30) / 1e6, 5))   # no detail: all text
        self.assertIsNone(budget.cost_from_usage(None))
        self.assertIsNone(budget.cost_from_usage({}))

    def test_estimate_matches_the_measured_call(self):
        est = budget.estimate_cost('x' * 5800, 2, 'low')                                # Trial A: ~5.8k characters, 2 references
        self.assertAlmostEqual(est['usd'], 0.0315, delta=0.003)
        self.assertEqual(est['output_tokens'], 255)
        self.assertTrue(est['measured'])
        self.assertFalse(budget.estimate_cost('x', 0, 'medium')['measured'])           # medium is a guess and says so
        self.assertGreater(budget.estimate_cost('x' * 100, 1, 'high')['usd'], budget.estimate_cost('x' * 100, 1, 'low')['usd'])

    def test_a_hero_at_low_quality_fits_the_two_dollar_cap(self):
        per_call = budget.estimate_cost('x' * 6000, 3, 'low')['usd']
        self.assertLess(11 * per_call, 2.0)                                              # report 06: ~$0.36 per hero at low


class BudgetTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.log = Path(self.tmp.name) / 'raw' / 'hero' / 'log.jsonl'

    def tearDown(self):
        self.tmp.cleanup()

    def test_running_total_comes_from_the_log(self):
        b = budget.Budget(self.log, 1.0)
        self.assertEqual(b.spent(), 0.0)
        r = b.reserve(0.3)
        b.settle(r, {'label': 'a', 'est_cost_usd': 0.31})
        r = b.reserve(0.3)
        b.settle(r, {'label': 'b', 'est_cost_usd': 0.29})
        self.assertAlmostEqual(b.spent(), 0.6)
        self.assertEqual([e['label'] for e in b.entries()], ['a', 'b'])
        self.assertAlmostEqual(budget.Budget(self.log, 1.0).spent(), 0.6)               # a fresh object reads the same ledger

    def test_a_call_that_would_exceed_the_cap_is_refused_before_it_is_made(self):
        b = budget.Budget(self.log, 0.5)
        b.settle(b.reserve(0.2), {'label': 'a', 'est_cost_usd': 0.45})
        with self.assertRaises(budget.BudgetExceeded) as cm:
            b.reserve(0.1)
        self.assertIn('over the cap of $0.50', str(cm.exception))
        self.assertAlmostEqual(b.spent(), 0.45)                                            # nothing was reserved or logged
        b.reserve(0.05)                                                                    # exactly within the cap is fine

    def test_parallel_candidates_cannot_jointly_overshoot(self):
        b = budget.Budget(self.log, 1.0)
        results = []

        def call():
            try:
                b.reserve(0.4)
                results.append('ok')
            except budget.BudgetExceeded:
                results.append('refused')
        ts = [threading.Thread(target=call) for _ in range(5)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(sorted(results), ['ok', 'ok', 'refused', 'refused', 'refused'])      # 2 x 0.4 fit under 1.0, a third would not

    def test_settling_without_a_log_line_releases_the_reservation(self):
        b = budget.Budget(self.log, 1.0)
        r = b.reserve(0.9)
        b.settle(r)
        b.reserve(0.9)                                                                    # the failed call's reservation is gone
        self.assertFalse(self.log.exists())

    def test_log_lines_are_plain_json_one_per_line(self):
        b = budget.Budget(self.log, 1.0)
        b.settle(b.reserve(0.1), {'label': 'a', 'est_cost_usd': 0.0315, 'usage': TRIAL_A_USAGE})
        lines = self.log.read_text(encoding='utf-8').splitlines()
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0])['usage']['output_tokens'], 255)


if __name__ == '__main__':
    unittest.main()
