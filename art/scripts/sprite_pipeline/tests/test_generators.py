"""Generators with a mock transport. No network anywhere: helpers.py makes any socket access fail, and requests.post is patched where it could be reached."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import helpers
from sprite_pipeline.generators import (ExternalFileGenerator, GenerationError, GenRequest, OpenAIEditGenerator, Refused)
from sprite_pipeline.generators import openai_edit

SECRET = 'sk-test-SECRET-0123456789abcdef'
PNG = helpers.png_of(helpers.make_turnaround(256))


def request(**kw):
    d = dict(label='turn_c1', prompt='a prompt', refs=[('ref_a.png', b'AAA'), ('ref_b.png', b'BBBB')], size='1408x1408', quality='low')
    d.update(kw)
    return GenRequest(**d)


def gen(answers, **kw):
    t = helpers.FakeTransport(answers)
    sleeps = []
    g = OpenAIEditGenerator(transport=t, sleep=sleeps.append, **kw)
    return g, t, sleeps


class OpenAIEditTest(unittest.TestCase):
    def setUp(self):
        self.env = mock.patch.dict(os.environ, {'OPENAI_API_KEY': SECRET})
        self.env.start()
        self.no_real_post = mock.patch('requests.post', side_effect=AssertionError('a real HTTP call was attempted'))
        self.no_real_post.start()

    def tearDown(self):
        self.no_real_post.stop()
        self.env.stop()

    def test_success_returns_the_png_usage_and_the_response_without_the_image(self):
        g, t, _ = gen([helpers.ok_response(PNG)])
        res = g.generate(request())
        self.assertEqual(res.png, PNG)
        self.assertEqual(res.usage['output_tokens'], 255)
        self.assertEqual(res.attempts, 1)
        self.assertNotIn('b64_json', str(res.response))
        self.assertEqual(res.response['data0_extra'], {'generation_id': 'g-1'})

    def test_request_shape(self):
        g, t, _ = gen([helpers.ok_response(PNG)])
        g.generate(request(model='gpt-image-2.5-flare', quality='low', size='1408x1408'))
        c = t.calls[0]
        self.assertTrue(c['url'].endswith('/v1/images/edits'))
        self.assertEqual(c['data'], {'model': 'gpt-image-2.5-flare', 'prompt': 'a prompt', 'size': '1408x1408', 'quality': 'low', 'n': '1'})
        self.assertEqual(c['files'], [('ref_a.png', 3), ('ref_b.png', 4)])
        self.assertEqual(c['headers'], {'Authorization': 'Bearer ' + SECRET})
        g2, t2, _ = gen([helpers.ok_response(PNG)])
        g2.generate(request(model='gpt-image-1'))
        self.assertEqual(t2.calls[0]['data']['input_fidelity'], 'high')

    def test_a_request_without_references_goes_to_the_text_only_endpoint(self):
        g, t, _ = gen([helpers.ok_response(PNG)])
        res = g.generate(request(refs=[]))
        self.assertEqual(res.png, PNG)
        c = t.calls[0]
        self.assertTrue(c['url'].endswith('/v1/images/generations'))
        self.assertEqual(c['data'], {'model': 'gpt-image-2.5-flare', 'prompt': 'a prompt', 'size': '1408x1408', 'quality': 'low', 'n': 1})
        self.assertEqual(c['files'], [])
        self.assertEqual(c['headers'], {'Authorization': 'Bearer ' + SECRET})

    def test_server_errors_are_retried_with_a_pause(self):
        g, t, sleeps = gen([helpers.FakeResponse(500, text='boom'), helpers.FakeResponse(503, text='busy'), helpers.ok_response(PNG)])
        res = g.generate(request())
        self.assertEqual((res.attempts, len(t.calls), sleeps), (3, 3, [8.0, 8.0]))

    def test_rate_limit_honours_the_try_again_hint(self):
        g, t, sleeps = gen([helpers.FakeResponse(429, text='Rate limit reached. Please try again in 2s.'), helpers.FakeResponse(429, text='try again in 500ms'), helpers.ok_response(PNG)])
        g.generate(request())
        self.assertEqual(sleeps, [3.5, 2.0])
        self.assertEqual(openai_edit.wait_time('no hint', 1), 24)                         # growing fallback pause
        self.assertEqual(openai_edit.wait_time('no hint', 9), 60)

    def test_a_refusal_is_not_retried_and_never_shows_the_key(self):
        g, t, sleeps = gen([helpers.FakeResponse(400, text='moderation_blocked for key %s in request' % SECRET)])
        with self.assertRaises(Refused) as cm:
            g.generate(request())
        self.assertEqual(len(t.calls), 1)
        self.assertNotIn(SECRET, str(cm.exception))
        self.assertIn('400', str(cm.exception))
        self.assertIn('***', str(cm.exception))

    def test_a_key_cut_by_the_truncation_cannot_leak(self):
        text = 'x' * 390 + SECRET                                                        # the key straddles the 400 character cut
        g, _, _ = gen([helpers.FakeResponse(400, text=text)])
        with self.assertRaises(Refused) as cm:
            g.generate(request())
        self.assertNotIn(SECRET[:10], str(cm.exception).replace('sk-***', ''))

    def test_network_errors_are_retried_then_reported_without_details(self):
        g, t, sleeps = gen([ConnectionError('could not reach https://api.openai.com with Bearer %s' % SECRET)], max_attempts=3)
        with self.assertRaises(GenerationError) as cm:
            g.generate(request())
        self.assertEqual(len(t.calls), 3)
        self.assertEqual(len(sleeps), 2)
        self.assertNotIn(SECRET, str(cm.exception))
        self.assertIn('ConnectionError', str(cm.exception))

    def test_server_errors_exhaust_the_attempts(self):
        g, t, _ = gen([helpers.FakeResponse(502, text='bad gateway')], max_attempts=2)
        with self.assertRaises(GenerationError) as cm:
            g.generate(request())
        self.assertIn('failed after 2 attempts', str(cm.exception))

    def test_missing_key_stops_before_any_call(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop('OPENAI_API_KEY', None)
            g, t, _ = gen([helpers.ok_response(PNG)])
            with self.assertRaises(GenerationError) as cm:
                g.generate(request())
        self.assertIn('OPENAI_API_KEY', str(cm.exception))
        self.assertEqual(t.calls, [])

    def test_a_garbled_answer_is_an_error_not_a_crash(self):
        g, _, _ = gen([helpers.FakeResponse(200, body={'data': []})])
        with self.assertRaises(GenerationError):
            g.generate(request())
        g, _, _ = gen([helpers.ok_response(b'this is not a png')])
        with self.assertRaises(GenerationError):
            g.generate(request())

    def test_the_default_transport_is_requests_and_is_blocked_in_tests(self):
        g = OpenAIEditGenerator(sleep=lambda s: None, max_attempts=1)
        with self.assertRaises(GenerationError) as cm:                                     # requests.post is patched to raise: no network is reachable
            g.generate(request())
        self.assertIn('AssertionError', str(cm.exception))

    def test_the_generator_object_does_not_keep_the_key(self):
        g, _, _ = gen([helpers.ok_response(PNG)])
        g.generate(request())
        self.assertNotIn(SECRET, repr(vars(g)))

    def test_it_reuses_the_repo_endpoint_constant(self):
        import gen_gptimage
        self.assertEqual(openai_edit.API_BASE, gen_gptimage.API_BASE)


class ExternalFileTest(unittest.TestCase):
    def test_a_png_made_elsewhere_enters_with_no_cost_and_no_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / 'figma_out.png'
            p.write_bytes(PNG)
            g = ExternalFileGenerator(p)
            res = g.generate(request())
        self.assertEqual(res.png, PNG)
        self.assertIsNone(res.usage)
        self.assertEqual(res.response['external_file'], 'figma_out.png')
        self.assertFalse(g.network)

    def test_bad_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(GenerationError):
                ExternalFileGenerator(Path(tmp) / 'missing.png').generate(request())
            bad = Path(tmp) / 'bad.png'
            bad.write_bytes(b'not an image')
            with self.assertRaises(GenerationError):
                ExternalFileGenerator(bad).generate(request())
            jpg = Path(tmp) / 'a.jpg'
            from PIL import Image
            Image.new('RGB', (8, 8)).save(jpg, 'JPEG')
            with self.assertRaises(GenerationError) as cm:
                ExternalFileGenerator(jpg).generate(request())
            self.assertIn('not a PNG', str(cm.exception))


if __name__ == '__main__':
    unittest.main()
