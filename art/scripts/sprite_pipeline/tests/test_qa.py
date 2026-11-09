"""The vision client and the verdict rules of qa.py: retries, key handling, refusals, the pass rule and the feedback text. A scripted transport: no network, no key."""
import json
import os
import unittest
from unittest import mock

import helpers
from fake_openai import qa_answer
from helpers import FakeResponse
from sprite_pipeline import qa
from sprite_pipeline.generators import GenerationError

SECRET = 'sk-test-SECRET-0123456789abcdef'


class Transport:
    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []

    def __call__(self, url, json, headers, timeout):          # noqa: the transport's contract
        self.calls.append({'url': url, 'body': json, 'headers': dict(headers), 'timeout': timeout})
        return self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]


def ok(answer):
    return FakeResponse(200, {'choices': [{'message': {'content': json.dumps(answer)}}]})


class ClientTest(unittest.TestCase):
    def setUp(self):
        self.env = mock.patch.dict(os.environ, {'OPENAI_API_KEY': SECRET})
        self.env.start()
        self.sleeps = []

    def tearDown(self):
        self.env.stop()

    def client(self, answers, **kw):
        self.transport = Transport(answers)
        return qa.OpenAIVision(self.transport, sleep=self.sleeps.append, **kw)

    def test_the_request_is_a_strict_json_schema_chat_with_images_and_the_key_in_the_header_only(self):
        c = self.client([ok({'a': 1})], model='gpt-test')
        self.assertEqual(c.ask('look', [(b'\x89PNGxx', 'high'), (b'\x89PNGyy', 'low')], qa.RANK_SCHEMA, 'sheet_rank'), {'a': 1})
        call = self.transport.calls[0]
        self.assertTrue(call['url'].endswith('/chat/completions'))
        self.assertEqual(call['headers'], {'Authorization': 'Bearer ' + SECRET})
        body = call['body']
        self.assertEqual((body['model'], body['response_format']['json_schema']['name'], body['response_format']['json_schema']['strict']), ('gpt-test', 'sheet_rank', True))
        content = body['messages'][0]['content']
        self.assertEqual([c['type'] for c in content], ['text', 'image_url', 'image_url'])
        self.assertEqual([c['image_url']['detail'] for c in content[1:]], ['high', 'low'])
        self.assertNotIn(SECRET, json.dumps(body))

    def test_no_key_means_no_call(self):
        os.environ.pop('OPENAI_API_KEY')
        c = self.client([ok({})])
        with self.assertRaises(GenerationError):
            c.ask('x', [], qa.RANK_SCHEMA)
        self.assertEqual(self.transport.calls, [])

    def test_a_rate_limit_is_retried_with_the_apis_own_hint_and_a_refusal_is_not(self):
        c = self.client([FakeResponse(429, text='Rate limit. Please try again in 2s.'), ok({'ok': True})])
        self.assertEqual(c.ask('x', [], qa.RANK_SCHEMA), {'ok': True})
        self.assertEqual(len(self.transport.calls), 2)
        self.assertEqual(self.sleeps, [3.5])
        c = self.client([FakeResponse(400, text='bad request with key %s inside' % SECRET)])
        with self.assertRaises(GenerationError) as cm:
            c.ask('x', [], qa.RANK_SCHEMA)
        self.assertEqual(len(self.transport.calls), 1)
        self.assertNotIn(SECRET, str(cm.exception))

    def test_a_server_that_keeps_failing_gives_up_without_the_key_in_the_message(self):
        c = self.client([FakeResponse(503, text='down %s' % SECRET)], max_attempts=3)
        with self.assertRaises(GenerationError) as cm:
            c.ask('x', [], qa.RANK_SCHEMA)
        self.assertIn('after 3 attempts', str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))
        self.assertEqual(len(self.transport.calls), 3)

    def test_a_network_error_keeps_only_its_type(self):
        def boom(url, json, headers, timeout):
            raise ConnectionError('host x with %s' % SECRET)
        c = qa.OpenAIVision(boom, sleep=lambda s: None, max_attempts=2)
        with self.assertRaises(GenerationError) as cm:
            c.ask('x', [], qa.RANK_SCHEMA)
        self.assertIn('ConnectionError', str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))

    def test_a_refusal_or_a_non_json_answer_is_an_error(self):
        refusal = FakeResponse(200, {'choices': [{'message': {'content': None, 'refusal': 'I cannot help with %s' % SECRET}}]})
        with self.assertRaises(GenerationError) as cm:
            self.client([refusal]).ask('x', [], qa.RANK_SCHEMA)
        self.assertIn('refused', str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))
        with self.assertRaises(GenerationError):
            self.client([FakeResponse(200, {'choices': [{'message': {'content': 'not json'}}]})]).ask('x', [], qa.RANK_SCHEMA)
        with self.assertRaises(GenerationError):
            self.client([FakeResponse(200, {'unexpected': 1})]).ask('x', [], qa.RANK_SCHEMA)


class VerdictTest(unittest.TestCase):
    def test_a_good_answer_passes_and_every_failed_item_blocks_it(self):
        self.assertTrue(qa.passes(qa_answer()))
        for change in ({'same_character': False}, {'facing_right': False}, {'clean_background': False}, {'anatomy_ok': False}, {'weapon_consistent': False},
                       {'items_attached': False}, {'same_items_same_hands': False}, {'face_readable': False}, {'baked_effects': True}, {'overall': 6},
                       {'artifacts': ['text', 'blur', 'watermark']}, {'poses_ok': {'idle': True, 'walk': True, 'windup': False, 'strike': True}}):
            self.assertFalse(qa.passes(qa_answer(**change)), change)
        floating = qa_answer()
        floating['cells'][2]['item_floating'] = True
        self.assertFalse(qa.passes(floating))
        self.assertTrue(qa.passes(qa_answer(overall=7)))
        self.assertFalse(qa.passes(qa_answer(overall=7), min_score=8))

    def test_the_feedback_names_what_to_fix_in_plain_words(self):
        q = qa_answer(poses_ok={'idle': True, 'walk': False, 'windup': True, 'strike': True}, anatomy_ok=False, baked_effects=True, artifacts=['a watermark'], fix_hint='stronger lunge')
        text = qa.feedback(q, ['the strike figure touches the edge'])
        for part in ('the walk pose is wrong', 'correct anatomy', 'no beams', 'avoid: a watermark', 'stronger lunge', 'touches the edge'):
            self.assertIn(part, text)
        self.assertLessEqual(len(qa.feedback(qa_answer(artifacts=['x' * 800], anatomy_ok=False), [])), 900)
        self.assertEqual(qa.feedback(qa_answer()), '')

    def test_the_questions_carry_the_brief_and_the_reference(self):
        from sprite_pipeline import brief as brief_mod
        b = brief_mod.load_brief(helpers.EXAMPLE_BRIEF)
        q = qa.sheet_question(b, 'a sturdy swordsman')
        self.assertIn(b['character'], q)
        self.assertIn('a sturdy swordsman', q)
        self.assertIn('Image 2 is the NEW candidate', q)
        self.assertIn('Image 1 is the NEW candidate', qa.sheet_question(b, None))
        self.assertIn('best of 3 candidate', qa.rank_question(b, 3))

    def test_a_short_answer_is_caught(self):
        with self.assertRaises(Exception):
            qa.check_answer({'overall': 9}, qa.QA_SCHEMA)
        self.assertEqual(qa.check_answer(qa_answer(), qa.QA_SCHEMA)['overall'], 9)


if __name__ == '__main__':
    unittest.main()
