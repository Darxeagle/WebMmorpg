"""Vision-model quality control of a candidate sheet (OFF unless asked: `forge --qa`; every call costs money and goes into the budget ledger).

Ported from RpgGodot backend/hero_forge/visuals.py (`QA_SCHEMA`, `qa_sheet`, `qa_passes`, `qa_feedback`, `rank_sheets`): a strict questionnaire about ONE
candidate (same character in the four cells, the poses read as a stand / a walk step / a wind-up / a strike, facing right, anatomy, one weapon, items held,
no baked effects, how close the style is) and a side-by-side ranking of the candidates that pass. The failed answers become text feedback for the next round.
Not ported: the check of the cut-out sheet (`qa_final`; `ingest` already warns about clipped figures and key spill) and everything about icons.

The client is `requests` over chat completions with a strict JSON schema, with an injectable transport (tests never touch the network) and the key handling of
the image generator: read from the environment at call time, never stored, printed or logged, every error text scrubbed.
"""
import base64
import json
import os
import time

from .generators.base import GenerationError
from .generators.openai_edit import API_BASE, post_with_retry, scrub
from .prompts import CELL_WORDS, DEFAULT_POSES
from .util import POSES4, SpriteError

URL = API_BASE + '/chat/completions'
DEFAULT_MODEL = 'gpt-5.5'                      # RpgGodot's qa_model
QA_CALL_USD = 0.05                             # GUESS per call (a few high-detail images + the questionnaire; gpt-5.5 prices are not in this repo): the budget ledger books this
MIN_SCORE = 7                                  # the vision check gives 0..10 (RpgGodot qa_min_score)


def _obj(props):
    return {'type': 'object', 'additionalProperties': False, 'properties': props, 'required': list(props)}


_BOOL = {'type': 'boolean'}
POSES = POSES4
QA_SCHEMA = _obj({
    'same_character': _BOOL,
    'poses_ok': _obj({p: _BOOL for p in POSES}),
    'facing_right': _BOOL,
    'clean_background': _BOOL,
    'cells': {'type': 'array', 'items': _obj({'pose': {'type': 'string', 'enum': POSES}, 'arms_visible': {'type': 'integer'}, 'hands_hold': {'type': 'string'},
                                              'item_floating': _BOOL, 'face_hidden': _BOOL})},
    'anatomy_ok': _BOOL,
    'weapon_consistent': _BOOL,
    'items_attached': _BOOL,
    'baked_effects': _BOOL,
    'same_items_same_hands': _BOOL,
    'face_readable': _BOOL,
    'artifacts': {'type': 'array', 'items': {'type': 'string'}},
    'style_score': {'type': 'integer'},
    'overall': {'type': 'integer'},
    'fix_hint': {'type': 'string'},
})
RANK_SCHEMA = _obj({'candidates': {'type': 'array', 'items': _obj({'index': {'type': 'integer'}, 'defects': {'type': 'array', 'items': {'type': 'string'}},
                                                                 'score': {'type': 'integer'}})}, 'best': {'type': 'integer'}})


class OpenAIVision:
    """chat completions with images and a strict JSON schema. [param transport] (url, json, headers, timeout) -> response with status_code / text / json()."""
    name = 'openai_vision'
    network = True

    def __init__(self, transport=None, sleep=time.sleep, max_attempts=4, timeout=300, key_env='OPENAI_API_KEY', model=DEFAULT_MODEL):
        self.transport = transport or _requests_transport
        self.sleep = sleep
        self.max_attempts = max_attempts
        self.timeout = timeout
        self.key_env = key_env
        self.model = model

    def ask(self, text, images, schema, name='verdict'):
        """[param images] [(PNG bytes, detail)], detail low | high | auto. Returns the parsed JSON answer; raises GenerationError."""
        key = os.environ.get(self.key_env, '')
        if not key:
            raise GenerationError('%s is not set in this process\'s environment' % self.key_env)
        content = [{'type': 'text', 'text': text}] + [{'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,' + base64.b64encode(png).decode('ascii'), 'detail': d}} for png, d in images]
        body = {'model': self.model, 'messages': [{'role': 'user', 'content': content}],
                'response_format': {'type': 'json_schema', 'json_schema': {'name': name, 'strict': True, 'schema': schema}}}
        r, _ = post_with_retry(lambda: self.transport(URL, json=body, headers={'Authorization': 'Bearer ' + key}, timeout=self.timeout), key, self.max_attempts, self.sleep)
        return self._parse(r, key)

    @staticmethod
    def _parse(r, key):
        try:
            msg = r.json()['choices'][0]['message']
        except Exception as e:                           # noqa
            raise GenerationError('unexpected response from the API (%s): %s' % (type(e).__name__, scrub(str(r.text), key)[:200]))
        if msg.get('refusal'):
            raise GenerationError('the model refused: ' + scrub(str(msg['refusal']), key)[:300])
        try:
            return json.loads(msg['content'])
        except (ValueError, TypeError) as e:
            raise GenerationError('the answer is not JSON: %s' % type(e).__name__)


def _requests_transport(url, json, headers, timeout):          # noqa: the parameter name is the transport's contract
    import requests
    return requests.post(url, json=json, headers=headers, timeout=timeout)


# ----------------------------------------------------------------------------------------------------------------------------------- the questions
def brief_text(brief):
    """The brief the sheet was drawn from, as the art director reads it."""
    ph = dict(DEFAULT_POSES, **(brief.get('poses') or {}))
    w = (brief.get('weapon') or {}).get('kind') or 'as described'
    cells = '\n'.join('- %s (%s): %s' % (cell, p, ph[p]) for cell, p in zip(CELL_WORDS[(2, 2)], POSES4))
    return 'THE BRIEF the sheet was drawn from:\nCharacter: %s\n%s\nWeapon: %s.' % (brief['character'].strip(), cells, w)


def sheet_question(brief, reference_note):
    """The questionnaire about one candidate. Image 1 is the archetype reference sheet (when [param reference_note] is given), the last image is the candidate."""
    if reference_note:
        intro = ('Image 1 is the game\'s own reference sheet (%s): it shows the rendering technique, the 2x2 layout and how the four poses are staged; the character to judge '
                 'is NOT that one. Image 2 is the NEW candidate' % reference_note)
    else:
        intro = 'Image 1 is the NEW candidate'
    return ('You are the art director checking a sprite sheet for a 2D game. ' + intro + ': a square image with a 2x2 grid of poses of ONE character on a flat single-colour '
            'background. Answer the questionnaire strictly about the candidate.\n\n' + brief_text(brief) + '\n\n'
            'FIRST fill `cells`, looking closely at each of the four figures in turn: arms_visible = how many arms you can actually see; hands_hold = what each visible '
            'hand holds; item_floating = a held item (a shield, a weapon, an orb) hangs in the air apart from the body with no arm, hand or strap reaching it; face_hidden = the face '
            'is mostly covered by a prop or a limb. THEN answer the rest consistently with what you described.\n'
            'same_character = the four cells show the same person (same face / mask, costume, colours, weapon). poses_ok = each cell reads as described (a real walking '
            'step, a real wind-up, a real lunge or cast). facing_right = the character faces right in all four cells. clean_background = one flat colour, no floor, shadow, '
            'frame, grid lines, text or labels, and no part of the figure cut off by the image or cell edges. anatomy_ok = no extra, missing or merged limbs, no broken hands '
            'or twisted joints, believable proportions. weapon_consistent = one weapon, the same design in every cell, held in a believable way. items_attached = in every cell every '
            'weapon, shield and prop is visibly gripped by a hand or strapped to an arm and carried close to the body, nothing floats or is detached. same_items_same_hands = the same '
            'item is carried by the same hand and at a similar distance from the body in all cells. face_readable = in no cell is the face hidden by a prop or limb. baked_effects = '
            'beams, light streaks, sparks, flashes, smoke or motion lines are drawn into the picture apart from the character and its weapon (the game adds all effects itself; a '
            'weapon that simply glows is fine). artifacts = list concrete defects (text, watermark, blur, smeared details, a prop that changes between cells); an empty list when '
            'none. style_score 0-10 = how close the rendering technique is to %s, ignoring subject, palette and size. overall 0-10 = would you ship this sheet. '
            'fix_hint = one or two sentences telling the illustrator what to change in the next try (empty if overall >= 8).' %
            ('image 1 (bold clean outlines, cel shading, saturated colours, detail level)' if reference_note else 'the art style the brief asked for'))


def rank_question(brief, n):
    return ('You are the lead artist choosing the best of %d candidate sprite sheets (images 1..%d, in this order) drawn from the SAME brief: %s. Each is a 2x2 grid '
            '(stand, walking step, attack wind-up, attack strike) of one character facing right. COMPARE them with each other and be harsh. For every candidate list its concrete '
            'defects: a held item (shield, weapon) that hovers apart from the body or whose holder you cannot see, a hand or weapon that changes between poses, a face covered by a '
            'prop, extra or merged limbs, a costume that changes between poses, a weak or unreadable pose, effects drawn into the picture (beams, sparks), blur, a weak match with '
            'the described look. Then give each a score 0-10 and name the best candidate (the one with the fewest and mildest defects); `index` and `best` count from 1.' %
            (n, n, brief['character'].strip()))


def passes(q, min_score=MIN_SCORE):
    return bool(q['same_character'] and all(q['poses_ok'].values()) and q['facing_right'] and q['clean_background'] and q['anatomy_ok'] and q['weapon_consistent']
                and q['items_attached'] and q['same_items_same_hands'] and q['face_readable'] and not q['baked_effects'] and not any(c['item_floating'] for c in q['cells'])
                and q['overall'] >= min_score and len(q['artifacts']) <= 2)


def feedback(q, warnings=()):
    """The failed answers of a verdict as one text for the next prompt (RpgGodot qa_feedback)."""
    bits = []
    if not q['same_character']:
        bits.append('keep exactly the same character, costume and weapon in all four cells')
    for name, ok in q['poses_ok'].items():
        if not ok:
            bits.append('the %s pose is wrong' % name)
    if not q['facing_right']:
        bits.append('the character must face right in every cell')
    if not q['clean_background']:
        bits.append('a perfectly flat single-colour background, nothing cut off by the edges')
    if not q['anatomy_ok']:
        bits.append('correct anatomy: the right number of limbs, natural hands and joints')
    if not q['weapon_consistent']:
        bits.append('one weapon with the same design in every cell')
    if not q['items_attached'] or any(c['item_floating'] for c in q['cells']):
        bits.append('every weapon and shield must be visibly gripped by a hand or strapped to a forearm and held close to the body: nothing floats in the air')
    if not q['same_items_same_hands']:
        bits.append('the same hand carries the same item in all four poses, at the same distance from the body')
    if not q['face_readable']:
        bits.append('the face stays visible in every pose: no shield or arm in front of it')
    if q['baked_effects']:
        bits.append('no beams, streaks, sparks or flashes drawn into the picture: only the character and its weapon')
    bits += ['avoid: ' + a for a in q['artifacts'][:3]]
    if q['fix_hint']:
        bits.append(q['fix_hint'])
    bits += list(warnings)[:2]
    return '; '.join(bits)[:900]


def check_answer(q, schema):
    """A minimal guard on a model's answer: every required key of the schema is present (the strict schema should guarantee it; a fake or a changed API might not)."""
    missing = [k for k in schema['required'] if k not in q]
    if missing:
        raise SpriteError('the vision answer lacks %s' % ', '.join(missing))
    return q
