"""The shared cases of the set format (tests/fixtures/set_cases.json): every case is a list of mutations of tests/fixtures/sprite_set_fixture/set.json plus the
verdict of the contract (README.md, "The format rules R1-R10"). The Godot suite (SpriteSetDef) runs the very same file, so this file
and `setformat` are the two ends of one contract: a rule that is changed on one side shows up as a failing case on the other.

A case:  {"name": str, "rule": "R5", "mutate": [{"op": "set"|"delete", "path": ["pivot", 0], "value": ...}], "valid": bool}   (+ "python_only": true on R10)
  set     replaces the value at the path (an array index must exist; an object key that is missing is added)
  delete  removes the object key / array element at the path
  rule    the rule the case is about: for an invalid case the verdict must contain an error whose message starts with "<rule>:"; for a valid case it is the rule
          whose boundary the case probes
  R10 cases are python_only: the client strips nulls before it validates, so for it the mutated document is valid.
"""
import copy
import json
import unittest

import helpers
from sprite_pipeline import setformat
from sprite_pipeline.util import read_json

BASE = helpers.FIXTURES / 'sprite_set_fixture' / 'set.json'
CASES = helpers.FIXTURES / 'set_cases.json'
RULES = ['R%d' % i for i in range(1, 11)]


def apply_mutations(doc, ops):
    """A deep copy of [param doc] with the mutations of a case applied (see the module doc for the two operations)."""
    doc = copy.deepcopy(doc)
    for op in ops:
        target = doc
        for step in op['path'][:-1]:
            target = target[step]
        last = op['path'][-1]
        if op['op'] == 'set':
            target[last] = copy.deepcopy(op['value'])
        elif op['op'] == 'delete':
            del target[last]
        else:
            raise ValueError('unknown operation %r' % op['op'])
    return doc


def errors_of(doc):
    return [i for i in setformat.validate_set(doc, 'shipped') if i['level'] == 'error']


class SetCasesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = read_json(BASE)
        cls.cases = read_json(CASES)

    def test_the_base_fixture_is_a_valid_set(self):
        self.assertEqual(errors_of(self.base), [])

    def test_the_case_file_is_well_formed_and_language_neutral(self):
        self.assertIsInstance(self.cases, list)
        names = set()
        for c in self.cases:
            with self.subTest(case=c.get('name')):
                self.assertEqual(set(c) - {'python_only'}, {'name', 'rule', 'mutate', 'valid'})
                self.assertTrue(isinstance(c['name'], str) and c['name'] and c['name'] not in names)
                names.add(c['name'])
                self.assertIn(c['rule'], RULES)
                self.assertIsInstance(c['valid'], bool)
                self.assertEqual(c.get('python_only', c['rule'] == 'R10'), c['rule'] == 'R10')       # R10 cases (and only those) are python-only
                for op in c['mutate']:
                    self.assertIn(op['op'], ('set', 'delete'))
                    self.assertTrue(op['path'] and all(isinstance(p, (str, int)) and not isinstance(p, bool) for p in op['path']), op)
                    self.assertEqual('value' in op, op['op'] == 'set')
                    self.assertEqual(set(op) - {'value'}, {'op', 'path'})
        json.dumps(self.cases, allow_nan=False)                                                         # no NaN / Infinity: plain JSON every parser reads

    def test_every_rule_has_failing_cases_and_the_valid_cases_cover_the_optional_shapes(self):
        for rule in RULES:
            n = sum(1 for c in self.cases if c['rule'] == rule and not c['valid'])
            self.assertGreaterEqual(n, 3 if rule != 'R10' else 1, '%s has %d failing cases' % (rule, n))
        valid = [c['name'] for c in self.cases if c['valid']]
        self.assertGreaterEqual(len(valid), 30)
        for needle in ('removed', '8 stored directions without mirror', 'two sheets', 'integral float'):
            self.assertTrue(any(needle in n for n in valid), 'no valid case about %r' % needle)

    def test_every_case_is_accepted_or_rejected_as_the_contract_says(self):
        for c in self.cases:
            with self.subTest(case=c['name']):
                errs = errors_of(apply_mutations(self.base, c['mutate']))
                if c['valid']:
                    self.assertEqual(errs, [])
                else:
                    self.assertTrue(any(e['message'].startswith(c['rule'] + ': ') for e in errs), '%s: errors were %s' % (c['rule'], [e['message'] for e in errs]))

    def test_every_error_the_validator_gives_is_a_rule_and_says_so(self):
        for c in self.cases:
            with self.subTest(case=c['name']):
                for e in errors_of(apply_mutations(self.base, c['mutate'])):
                    self.assertRegex(e['message'], r'^R(10|[1-9]): ')
                    self.assertEqual(e['code'], e['message'].split(':')[0])
                    self.assertIn(e['code'], RULES)

    def test_a_failing_case_trips_its_own_rule_and_no_rule_of_another_number(self):
        # the cases are single faults (with the compensating mutations where one field depends on another), so a validator that gets one rule wrong shows up in
        # that rule's cases only. The one inherent overlap: a sheet or pose list that is broken leaves the clips pointing at poses that no longer exist (R8).
        for c in self.cases:
            if c['valid'] or c['rule'] == 'R10':
                continue
            with self.subTest(case=c['name']):
                got = {e['code'] for e in errors_of(apply_mutations(self.base, c['mutate']))}
                self.assertLessEqual(got, {c['rule']} | ({'R8'} if c['rule'] == 'R7' else set()))


if __name__ == '__main__':
    unittest.main()
