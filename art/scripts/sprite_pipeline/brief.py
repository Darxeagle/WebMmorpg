"""Character brief (art/sprites/briefs/<id>.json): the one input of the prompts.

    {
      "id": "warlord",                       # set id, ^[a-z][a-z0-9_]{2,40}$
      "name": "Warlord",                     # optional display name
      "character": "a paragraph ...",        # costume, build, face, gear: what the NEW character looks like (the archetype sheet only gives shape, poses and size)
      "archetype": "human_warrior",          # optional: the id of the reference sheet (art/sprites/archetypes.json); `forge` fills it from --archetype and records it in set.json meta
      "style": "soft hand-painted gouache",  # optional: the art style as words. Absent = the look of the archetype sheet (prompts.STYLE). No other default.
      "poses": {"idle": "...", "walk": "...", "windup": "...", "strike": "..."},    # optional per-pose phrases (default: prompts.DEFAULT_POSES)
      "palette": {"colours": {"coat": "#1f5fa0", ...}, "notes": "..."},      # colours (they go into the prompt, and pick the key colour)
      "key_colour": "magenta",               # optional hint: magenta | green | cyan (default: the hue furthest from the palette)
      "weapon": {"hand": "right", "kind": "two-handed sword", "note": "..."},
      "pronoun": "she",                      # optional: he (default) | she | they | it: how the template text speaks of the character
      "body": "quadruped",                   # optional: humanoid (default) | quadruped. A quadruped (a wolf) has no archetype and no reference picture: the sheet is drawn from the words alone
      "footwear": "sandals"                  # optional (default boots): the word for what is on the feet in the layout text
    }
"""
import re
from pathlib import Path

from .keyer import KEYS, pick_key
from .util import SpriteError, read_json, valid_id

BODIES = ('humanoid', 'quadruped')
HEX = re.compile(r'^#[0-9a-fA-F]{6}$')


def validate_brief(b):
    """List of problems (empty = fine)."""
    bad = []
    if not isinstance(b, dict):
        return ['the brief must be a JSON object']
    if not valid_id(b.get('id')):
        bad.append('id must match ^[a-z][a-z0-9_]{2,40}$')
    if not isinstance(b.get('character'), str) or len(b['character']) < 20:
        bad.append('character must be a paragraph (a string of at least 20 characters)')
    if 'poses' in b and not (isinstance(b['poses'], dict) and all(isinstance(v, str) and v for v in b['poses'].values())):
        bad.append('poses must be an object {pose name: phrase}')
    pal = b.get('palette')
    if pal is not None:
        if not isinstance(pal, dict):
            bad.append('palette must be an object {colours, notes}')
        else:
            cols = pal.get('colours', {})
            if not (isinstance(cols, dict) and all(isinstance(v, str) and HEX.match(v) for v in cols.values())):
                bad.append('palette.colours must map names to #rrggbb')
            if 'notes' in pal and not isinstance(pal['notes'], str):
                bad.append('palette.notes must be a string')
    if 'key_colour' in b and b['key_colour'] not in KEYS:
        bad.append('key_colour must be one of %s' % ', '.join(KEYS))
    w = b.get('weapon')
    if w is not None and not (isinstance(w, dict) and all(isinstance(v, str) for v in w.values())):
        bad.append('weapon must be an object of strings {hand, kind, note}')
    if 'pronoun' in b and b['pronoun'] not in ('he', 'she', 'they', 'it'):
        bad.append('pronoun must be he, she, they or it')
    if 'body' in b and b['body'] not in BODIES:
        bad.append('body must be one of %s' % ', '.join(BODIES))
    for k in ('name', 'style', 'footwear'):
        if k in b and not isinstance(b[k], str):
            bad.append('%s must be a string' % k)
    if 'archetype' in b and not (isinstance(b['archetype'], str) and valid_id(b['archetype'])):
        bad.append('archetype must be an archetype id (see art/sprites/archetypes.json)')
    return bad


def load_brief(path):
    if not Path(path).is_file():
        raise SpriteError('no brief at %s (write one: the schema is at the top of brief.py; `forge --character` makes one)' % path)
    b = read_json(path)
    bad = validate_brief(b)
    if bad:
        raise SpriteError('%s: %s' % (path, '; '.join(bad)))
    return b


def check_id(b, sid):
    """The brief must be the one of the character the command names."""
    if b['id'] != sid:
        raise SpriteError('the brief says id %r, the command says %r' % (b['id'], sid))
    return b


def load_for(path, sid):
    """The valid brief at [param path] for the character [param sid]."""
    return check_id(load_brief(path), sid)


def brief_key(b):
    """The key colour name for this character: the hint, else the hue furthest from the palette."""
    if b.get('key_colour') in KEYS:
        return b['key_colour']
    return pick_key(list((b.get('palette') or {}).get('colours', {}).values()))
