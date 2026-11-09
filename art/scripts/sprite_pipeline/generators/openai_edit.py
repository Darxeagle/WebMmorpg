"""OpenAI image-edit generator (`/v1/images/edits`, multipart `image[]` references) over `requests`, with an injectable transport so tests never touch the network.

Reuse note: `art/scripts/gen_gptimage.py` keeps its HTTP call inside `main()` (no importable function, no retry, no usage, no key masking), so only its endpoint
base (API_BASE) is imported here. The request shape, the retry / backoff on 429 and 5xx (honouring the "try again in Xs" hint) and the key masking are
RpgGodot tools/sheet_gen/gen_sheet.py `generate` as Trial A copied it. The key is read from the environment at call time, never stored on the object, never
printed, logged or written; every error text is scrubbed of it.
"""
import base64
import io
import os
import re
import sys
import time

from ..util import SCRIPTS_DIR
from .base import GenerationError, Generator, GenResult, Refused

if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
from gen_gptimage import API_BASE      # noqa: E402  the repo's one definition of the OpenAI endpoint base

URL = API_BASE + '/images/edits'
URL_TEXT_ONLY = API_BASE + '/images/generations'        # a request without a reference picture (a creature no archetype fits): same model and parameters, JSON body
RETRY_STATUS = (429, 500, 502, 503, 504)
KEY_PATTERN = re.compile(r'sk-[A-Za-z0-9_\-]{8,}')


def wait_time(text, attempt):
    """Seconds to wait after a 429: the API's own hint if the body has one, else a growing pause."""
    m = re.search(r'try again in ([0-9.]+)(ms|s)', text)
    if m:
        return float(m.group(1)) / (1000.0 if m.group(2) == 'ms' else 1.0) + 1.5
    return min(60, 12 * (attempt + 1))


def scrub(text, key):
    """Remove the API key (and anything shaped like one) from a text."""
    if key:
        text = text.replace(key, '***')
    return KEY_PATTERN.sub('sk-***', text)


def post_with_retry(send, key, max_attempts, sleep):
    """Call [param send] (no arguments, returns a response with status_code / text) until it answers 200, retrying a network error, a 429 (after the API's own hint) and a 5xx.
    Returns (response, attempts). Raises Refused for any other status and GenerationError after [param max_attempts]; the texts are scrubbed of [param key], a network error keeps only
    its type. The image generator and the vision client share it."""
    err = ''
    for attempt in range(max_attempts):
        pause = 8.0
        try:
            r = send()
        except Exception as e:                       # noqa: a network error is retried; only its type is kept (its text could carry the URL / headers)
            err = type(e).__name__
        else:
            if r.status_code == 200:
                return r, attempt + 1
            err = '%d %s' % (r.status_code, scrub(r.text, key)[:400].replace('\n', ' '))        # scrub BEFORE truncating: a cut key would not match
            if r.status_code not in RETRY_STATUS:
                raise Refused(err)
            if r.status_code == 429:
                pause = wait_time(r.text, attempt)
        if attempt + 1 < max_attempts:
            sleep(pause)
    raise GenerationError('failed after %d attempts: %s' % (max_attempts, err))


def requests_transport(url, data, files, headers, timeout):
    import requests
    if files is None:                                # /images/generations takes JSON, /images/edits multipart
        return requests.post(url, json=data, headers=headers, timeout=timeout)
    return requests.post(url, data=data, files=files, headers=headers, timeout=timeout)


class OpenAIEditGenerator(Generator):
    name = 'openai_edit'
    network = True

    def __init__(self, transport=None, sleep=time.sleep, clock=time.time, max_attempts=4, timeout=600, key_env='OPENAI_API_KEY'):
        self.transport = transport or requests_transport
        self.sleep = sleep
        self.clock = clock
        self.max_attempts = max_attempts
        self.timeout = timeout
        self.key_env = key_env

    def generate(self, request):
        key = os.environ.get(self.key_env, '')
        if not key:
            raise GenerationError('%s is not set in this process\'s environment' % self.key_env)
        data = {'model': request.model, 'prompt': request.prompt, 'size': request.size, 'quality': request.quality, 'n': '1'}
        if request.model in ('gpt-image-1', 'gpt-image-1.5'):
            data['input_fidelity'] = 'high'
        t0 = self.clock()

        def send():
            if not request.refs:
                return self.transport(URL_TEXT_ONLY, data=dict(data, n=1), files=None, headers={'Authorization': 'Bearer ' + key}, timeout=self.timeout)
            files = [('image[]', (name, io.BytesIO(png), 'image/png')) for name, png in request.refs]       # fresh buffers for every attempt
            if request.mask:
                files.append(('mask', ('mask.png', io.BytesIO(request.mask), 'image/png')))
            return self.transport(URL, data=data, files=files, headers={'Authorization': 'Bearer ' + key}, timeout=self.timeout)
        r, attempts = post_with_retry(send, key, self.max_attempts, self.sleep)
        return self._result(r, key, round(self.clock() - t0, 1), attempts)

    @staticmethod
    def _result(r, key, seconds, attempts):
        try:
            j = r.json()
            png = base64.b64decode(j['data'][0]['b64_json'])
        except Exception as e:                           # noqa
            raise GenerationError('unexpected response from the API (%s): %s' % (type(e).__name__, scrub(str(r.text), key)[:200]))
        if not png.startswith(b'\x89PNG'):
            raise GenerationError('the API answered with something that is not a PNG (%d bytes)' % len(png))
        meta = {k: v for k, v in j.items() if k != 'data'}
        meta['data0_extra'] = {k: v for k, v in j['data'][0].items() if k != 'b64_json'}
        return GenResult(png=png, response=meta, usage=j.get('usage'), seconds=seconds, attempts=attempts)
