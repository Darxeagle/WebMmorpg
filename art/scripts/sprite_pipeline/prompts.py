"""Prompt of the character sheet: ONE sheet of animation frames facing RIGHT (2x2 = idle, walk / windup, strike; a 3x2 grid is still possible).

A character is a single row of frames and the client mirrors it for left (owner's decision 2026-10-25), so there is one view and one prompt. The template is the
Hero Forge's (RpgGodot tools/sheet_gen/gen_sheet.py TEMPLATE, the recipe that produced the Plague Doctor): the layout, hands-and-props and background clauses are
its words. New here: the art style is a plain brief field (`style`); without one the sheet copies the look of the reference sheets (STYLE, today's). With an
ARCHETYPE (one of the nine reference sheets, art/sprites/archetypes.json) the sheet is the only reference picture and the prompt says what it is a guide to.

Pure functions of (brief, grid, key, ref notes): the same input always gives the same text (tests/fixtures/prompts holds a snapshot).
"""
from .brief import brief_key
from .keyer import key_hex
from .util import GRID_POSES, SpriteError

STYLE = ("BOLD THICK clean black outlines, vivid saturated colours with strong contrast and bright highlights, comic-book cel shading with smooth "
         "soft gradients, clean surfaces without grunge, dirt, scratches or noise textures, realistic heroic proportions, detailed costume")

AVOID = {'magenta': 'pink, purple or magenta', 'green': 'bright green', 'cyan': 'cyan or turquoise'}
PRONOUNS = {'he': ('he', 'his'), 'she': ('she', 'her'), 'they': ('they', 'their'), 'it': ('it', 'its')}      # the brief's optional `pronoun`: the template text speaks of the character with it


def style_clause(brief):
    """The art-style part of a prompt. By default the generator copies the reference sheet's look (STYLE); a brief with its own `style` text restyles
    the character instead: the reference then counts for the layout / poses / identity only, never for the look."""
    own = (brief.get('style') or '').strip()
    if own:
        return ("in exactly this art style (it replaces the art style of any reference picture, which counts ONLY for layout, poses and the character's design): "
                + own.rstrip('.') + ". Layout: ")
    return "in exactly the same art style, line weight, shading, colour richness and layout as the reference sheet: " + STYLE + ". "


DEFAULT_POSES = {
    'idle': "standing in a calm ready combat stance, feet apart, weapon held ready in front of the body",
    'walk': "one step of a walk forward: mid-stride, one foot lifted, clothing trailing behind, weapon carried low",
    'step_a': "one step of a walk forward: mid-stride, one foot lifted, clothing trailing behind, weapon carried low",
    'step_b': "the other step of the walk forward: mid-stride with the OTHER foot lifted (the legs mirror the first step), same carry of the weapon",
    'windup': "attack frame 1, the wind-up: knees bent, weight on the back leg, torso twisted, weapon drawn back, ready to strike",
    'strike': "attack frame 2, the strike: a deep lunge forward, weapon swung or thrust far out in front, clothing flaring behind",
    'hit': "recoiling from a hit: torso bent back, head turned away, weapon held loosely, knees buckling, pain in the pose (no impact effects)",
    'idle_b': "the same calm standing stance as the first cell, with the weight on the other foot (a small shift of the hips and shoulders, nothing else changes)",
    'contact_a': "a walk cycle CONTACT pose: a wide stride, the leading heel on the ground and the trailing foot pushing off on its toes, the arms swinging opposite to the legs",
    'passing_a': "a walk cycle PASSING pose: the legs close together, one knee lifted forward past the standing leg, the body a little higher, the arms close to the body",
    'contact_b': "the OTHER walk cycle CONTACT pose: a wide stride with the legs and the arms swapped (the foot that trailed in the first contact now leads)",
    'passing_b': "the OTHER walk cycle PASSING pose: the legs close together, the other knee lifted forward past the standing leg, the body a little higher",
}

# A four-legged creature (brief `body: "quadruped"`, a wolf): no archetype fits it, so the sheet has no reference picture and these phrases replace the humanoid ones.
QUADRUPED_POSES = {
    'idle': "standing alert on all four legs in strict side view, head held level, ears up, tail hanging low, the weight evenly on the four paws",
    'walk': "one step of a prowling walk forward: mid-stride, one front paw and the opposite hind paw lifted, head low, tail trailing behind",
    'windup': "attack frame 1, the wind-up: crouched low and coiled, front legs bent, haunches gathered under the body, head lowered with the lips drawn back from the fangs, ready to spring",
    'strike': "attack frame 2, the strike: a long leap forward, the body stretched out, the front legs reaching far to the right, the jaws wide open to bite, the hind paws still touching the feet line",
}

CELL_WORDS = {(2, 2): ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
              (3, 2): ['top-left', 'top-centre', 'top-right', 'bottom-left', 'bottom-centre', 'bottom-right']}


def pronouns(brief):
    """(subject, possessive) the template text uses for the character: the brief's `pronoun` (he | she | they), default he."""
    return PRONOUNS[(brief or {}).get('pronoun') or ('it' if is_quadruped(brief) else 'he')]


def background_clause(key):
    name = key if isinstance(key, str) else 'custom'
    h = key_hex(key)
    return ("BACKGROUND: one perfectly flat solid pure %s (%s) background over the whole image, no gradient, no floor, no cast shadow, no glow, no grid lines, no frames, "
            "no text, no labels, no arrows, no motion lines, no effects (no sparks, no impact bursts, no light beams or speed lines; a weapon may simply glow); "
            "%s must not appear anywhere on the character." % (name, h, name))


def colour_clause(brief, key):
    pal = brief.get('palette') or {}
    cols = pal.get('colours') or {}
    parts = []
    if cols:
        parts.append("THE EXACT COLOURS (keep them, do not shift hue or saturation): %s." % ', '.join('%s %s' % (k, v) for k, v in cols.items()))
    if pal.get('notes'):
        parts.append(pal['notes'].rstrip('.') + '.')
    parts.append("Do not use %s anywhere on the character, and no semi-transparent cloth, glass or glow (the background is that colour)." % AVOID.get(key, 'the background colour'))
    return ' '.join(parts)


def hands_clause(brief):
    w = brief.get('weapon') or {}
    who = ''
    if w.get('hand') or w.get('kind'):
        who = " (the %s hand holds the %s)" % (w.get('hand', 'same'), w.get('kind', 'weapon'))
    note = (' ' + w['note'].rstrip('.') + '.') if w.get('note') else ''
    return ("HANDS AND PROPS: every weapon and shield is visibly gripped by a hand or strapped to a forearm and carried close to the body, nothing floats in the air; the "
            "same hand holds the same item in every cell%s.%s" % (who, note))


def is_quadruped(brief):
    return (brief or {}).get('body') == 'quadruped'


def creature_clause():
    return ("ATTACKS: the creature fights only with its teeth and claws; there is no weapon, no rider, no armour, no collar and no item of any kind. The head stays in clean profile "
            "with the eye, the ears and the muzzle visible (a paw or the tail never covers it).")


def archetype_sentence(note, brief):
    """The reference sentence of a sheet drawn from an archetype: [param note] describes the reference sheet in words (archetypes.reference_note)."""
    looks = "" if (brief.get('style') or '').strip() else ", the line weight"
    return ("THE REFERENCE is a character of a similar archetype from the same game: %s. Follow how it stands, steps, winds up and strikes (the stance, the weight, the reach "
            "of its strike) and the size%s of its drawing, adapted to the NEW character's own weapon and body; do NOT copy its face, hair, clothes, colours or weapon." % (note, looks))


def _ref_sentence(ref_notes, default):
    if not ref_notes:
        return default
    return "THE REFERENCE IMAGES (in this order): " + '; '.join('(%d) %s' % (i + 1, n) for i, n in enumerate(ref_notes)) + '.'


def sheet_prompt(brief, grid=(2, 2), key=None, ref_notes=None, poses=None, archetype_note=None, feedback=''):
    """The sheet prompt. [param grid] (2, 2) = idle, walk / windup, strike; (3, 2) = idle, step_a, step_b / windup, strike, hit. [param poses] names the cells in row-major
    order instead (any names the brief or DEFAULT_POSES has a phrase for). [param archetype_note] the words describing the archetype reference sheet (the only
    reference picture): its sentence replaces [param ref_notes]. [param feedback] problems of the previous attempt, appended at the end."""
    grid = tuple(grid)
    names = list(poses) if poses else GRID_POSES.get(grid)
    if not names or grid not in CELL_WORDS or len(names) != grid[0] * grid[1]:
        raise SpriteError('no layout for grid %s with poses %s' % (grid, names))
    key = key or brief_key(brief)
    he, his = pronouns(brief)
    quad = is_quadruped(brief)
    phrases = dict(DEFAULT_POSES)
    phrases.update(QUADRUPED_POSES if quad else {})
    phrases.update(brief.get('poses') or {})
    unknown = [p for p in names if p not in phrases]
    if unknown:
        raise SpriteError('no phrase for pose(s) %s: add them to the "poses" of the brief' % ', '.join(unknown))
    cells = '\n'.join('- %s: %s.' % (pos, phrases[p].rstrip('.')) for pos, p in zip(CELL_WORDS[grid], names))
    if archetype_note:
        refs = archetype_sentence(archetype_note, brief)
    elif quad and not ref_notes:
        refs = "THERE IS NO REFERENCE PICTURE: invent the creature from the words below."
    else:
        refs = _ref_sentence(ref_notes, "THE REFERENCE IMAGES show THIS SAME character: copy " + his + " costume and colours.")
    shoes = brief.get('footwear') or ('paws' if quad else 'boots')
    text = (
        "Create a 2D game character sprite sheet of a NEW character, " + style_clause(brief) + refs + "\n\n"
        "THE CHARACTER: " + brief['character'].strip() + "\n\n" + colour_clause(brief, key) + "\n\n"
        "LAYOUT: one square image divided into an invisible %dx%d grid. The SAME character, the same %s and the same colours in all %d cells, always facing RIGHT "
        "(%s), full body from %s " % (grid[0], grid[1], 'fur and markings' if quad else 'costume', len(names), 'strict side profile' if quad else 'three-quarter side view',
                                         'the nose to the tail tip and down to the' if quad else 'head to') + shoes + ", one figure per cell, every figure fully inside its own cell and not "
        "touching the cell edges. The " + ('' if quad else 'soles of the ') + shoes + " of all figures stand on the same horizontal line near the bottom of their cell, and the figures are drawn at the "
        "same scale. " + (creature_clause() if quad else hands_clause(brief) + " The face stays visible (a prop or an arm never covers it).") + " 'Forward' below means to the right, in the direction " + he + " faces.\n"
        + cells + "\n\n" + background_clause(key))
    if feedback:
        text += "\n\nFIX THESE PROBLEMS OF THE PREVIOUS ATTEMPT: " + feedback.strip()
    return text
