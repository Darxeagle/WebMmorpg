"""The nine ARCHETYPES (art/sprites/archetypes.json): human | elf | orc x warrior | ranger | mage.

An archetype is one of the owner's hero sheets (art/sprites/sources/heroes/<race>_<class>_1.png, 2x2, facing right: idle, step, windup, strike) used as the ONE
reference picture of a new character: it gives the shape, the pose staging, the size and (unless the brief has its own `style`) the line weight, never the face,
clothes, colours or weapon. The words describe what each sheet shows (ported from RpgGodot backend/hero_forge/references.json, read-only) so that a person, or
a model, can pick the archetype that fits a character, and so that the prompt can say what the reference is.
"""
from pathlib import Path

from .generate import prepare_ref
from .util import POSES4, SPRITES_DIR, SpriteError, read_json

FIELDS = ('id', 'sheet', 'race', 'class', 'summary', 'build', 'look', 'weapon', 'fighting_style', 'poses', 'reach', 'best_for', 'weapon_kinds', 'not_for')
POSE_KEYS = tuple(POSES4)


def load(root=None):
    """{archetype id: entry} from <sprites-root>/archetypes.json (a --sprites-root without one uses the repo's file); the file's order is kept."""
    path = Path(root) / 'archetypes.json' if root else SPRITES_DIR / 'archetypes.json'
    if not path.is_file():
        path = SPRITES_DIR / 'archetypes.json'
    out = {}
    for e in read_json(path)['archetypes']:
        missing = [f for f in FIELDS if f not in e]
        if missing or set(e['poses']) != set(POSE_KEYS):
            raise SpriteError('%s: archetype %r lacks %s' % (path, e.get('id'), ', '.join(missing) or 'a pose phrase'))
        out[e['id']] = e
    return out


def get(archetype_id, root=None):
    table = load(root)
    if archetype_id not in table:
        raise SpriteError('unknown archetype %r (one of: %s)' % (archetype_id, ', '.join(table)))
    return table[archetype_id]


def sheet_path(entry, heroes_dir):
    """The reference sheet of an archetype in [param heroes_dir] (sources/heroes); a missing file is an error that says how to get it."""
    p = Path(heroes_dir) / entry['sheet']
    if not p.is_file():
        raise SpriteError('the archetype sheet %s is missing (run: import-heroes, or put it in %s)' % (entry['sheet'], heroes_dir))
    return p


def reference(archetype_id, lay, key):
    """The ONLY reference picture of a sheet drawn from an archetype, ready for the generator: ([(sheet name, PNG bytes, (w, h))], the words that describe the sheet).
    [param lay] the Layout (`root` finds archetypes.json, `heroes` the sheets); [param key] the key colour the sheet is flattened on."""
    entry = get(archetype_id, lay.root)
    png, size = prepare_ref(sheet_path(entry, lay.heroes), key)
    return [(entry['sheet'], png, size)], reference_note(entry)


def reference_note(entry):
    """What the reference sheet shows, in one sentence for the image model and for the vision checker (RpgGodot Roster.reference_note)."""
    p = entry['poses']
    return '%s (%s; it holds %s; poses: stand = %s; step = %s; wind-up = %s; strike = %s)' % (entry['summary'], entry['build'], entry['weapon'], p['idle'], p['walk'], p['windup'], p['strike'])


def table_text(table):
    """The archetypes as text for a person (or a model) choosing one: id, summary, best for, not for."""
    lines = []
    for e in table.values():
        lines.append('%-14s %s\n               best for: %s\n               not for: %s' % (e['id'], e['summary'], '; '.join(e['best_for']), e['not_for']))
    return '\n'.join(lines)
