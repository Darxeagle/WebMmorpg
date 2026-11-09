"""A FAKE OpenAI for the forge tests (the idea of RpgGodot's backend/tests fake client): one stand-in for `requests.post` that answers the two endpoints the pipeline
uses, scripted, records every call, and never touches the network.

    fake = FakeOpenAI(images=lambda n: png_bytes_of_the_n_th_picture, vision={'sheet_qa': callable_or_dict, 'sheet_rank': callable_or_dict})
    with mock.patch('requests.post', fake.post): ...

`/images/edits` (the image generator, multipart) and `/images/generations` (the same, text only, JSON; a creature sheet without a reference): the n-th call (counted from 0, thread safe) returns `images(n)` in the real response shape with a `usage`.
`/chat/completions` (the vision check, JSON): the answer for the schema name of the request (`sheet_qa`, `sheet_rank`), a dict, or a callable(call_info) -> dict.
`calls` holds {kind, n, model, prompt, images, quality, size, has_key} per call (a vision call also `shas`: the sha256 of each picture it was shown, in order): the tests assert on
what was sent (the prompt, how many references) and on the count.
"""
import base64
import hashlib
import json
import threading

from helpers import FakeResponse, ok_response

POSES = ['idle', 'walk', 'windup', 'strike']


def qa_answer(overall=9, **override):
    """A complete, passing questionnaire answer (RpgGodot visuals.QA_SCHEMA); [param override] replaces fields."""
    q = {'same_character': True, 'poses_ok': {p: True for p in POSES}, 'facing_right': True, 'clean_background': True,
         'cells': [{'pose': p, 'arms_visible': 2, 'hands_hold': 'sword', 'item_floating': False, 'face_hidden': False} for p in POSES],
         'anatomy_ok': True, 'weapon_consistent': True, 'items_attached': True, 'baked_effects': False, 'same_items_same_hands': True, 'face_readable': True,
         'artifacts': [], 'style_score': 8, 'overall': overall, 'fix_hint': ''}
    q.update(override)
    return q


def rank_answer(scores, best):
    """The ranking answer for len(scores) candidates (index from 1)."""
    return {'candidates': [{'index': i + 1, 'defects': ['d%d' % (i + 1)] if i + 1 != best else [], 'score': s} for i, s in enumerate(scores)], 'best': best}


class FakeOpenAI:
    def __init__(self, images, vision=None):
        self.images = images
        self.vision = vision or {}
        self.calls = []
        self._n = {'image': 0, 'vision': 0}
        self._lock = threading.Lock()

    def of_kind(self, kind):
        return [c for c in self.calls if c['kind'] == kind]

    def post(self, url, data=None, files=None, json=None, headers=None, timeout=None):        # noqa: the names are requests.post's
        with self._lock:
            kind = 'image' if url.endswith(('/images/edits', '/images/generations')) else 'vision'
            n = self._n[kind]
            self._n[kind] += 1
        has_key = bool((headers or {}).get('Authorization', '').startswith('Bearer sk-'))
        if kind == 'image':
            data = data if data is not None else json                                     # /images/generations sends its fields as JSON
            call = {'kind': 'image', 'n': n, 'model': data['model'], 'prompt': data['prompt'], 'quality': data['quality'], 'size': data['size'], 'images': len(files or []), 'has_key': has_key,
                    'endpoint': url.rsplit('/', 1)[1]}
            with self._lock:
                self.calls.append(call)
            return ok_response(self.images(n))
        content = json['messages'][0]['content']
        name = json['response_format']['json_schema']['name']
        shas = [hashlib.sha256(base64.b64decode(c['image_url']['url'].split(',', 1)[1])).hexdigest() for c in content[1:]]
        call = {'kind': 'vision', 'n': n, 'model': json['model'], 'name': name, 'prompt': content[0]['text'], 'images': len(shas), 'shas': shas, 'has_key': has_key}
        with self._lock:
            self.calls.append(call)
        answer = self.vision[name]
        if callable(answer):
            answer = answer(call)
        return FakeResponse(200, {'choices': [{'message': {'content': _dumps(answer)}}]})


def _dumps(obj):
    import json as _json
    return _json.dumps(obj)
