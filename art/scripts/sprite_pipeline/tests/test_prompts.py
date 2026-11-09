"""Prompt snapshots (set UPDATE_SNAPSHOTS=1 to rewrite them after an intended change) and the content rules of the one sheet prompt."""
import os
import unittest

import helpers
from sprite_pipeline import archetypes, brief as brief_mod, prompts
from sprite_pipeline.util import SpriteError

SNAP = helpers.FIXTURES / 'prompts'


def brief():
    return brief_mod.load_brief(helpers.EXAMPLE_BRIEF)


def note():
    return archetypes.reference_note(archetypes.get('human_warrior'))


class SnapshotTest(unittest.TestCase):
    def check(self, name, text):
        path = SNAP / name
        if os.environ.get('UPDATE_SNAPSHOTS'):
            SNAP.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding='utf-8', newline='\n')
        self.assertTrue(path.is_file(), 'missing snapshot %s (run with UPDATE_SNAPSHOTS=1)' % name)
        self.assertEqual(text, path.read_text(encoding='utf-8'), 'prompt %s changed: review it, then UPDATE_SNAPSHOTS=1' % name)

    def test_sheet_from_an_archetype(self):
        self.check('sheet_2x2_archetype.txt', prompts.sheet_prompt(brief(), (2, 2), archetype_note=note()))

    def test_sheet_with_an_own_style_and_feedback(self):
        b = dict(brief(), style='soft hand-painted gouache with visible brush strokes and no black outlines')
        self.check('sheet_2x2_style_feedback.txt', prompts.sheet_prompt(b, (2, 2), archetype_note=note(), feedback='the face stays visible in every pose'))

    def test_sheet_3x2_with_plain_references(self):
        self.check('sheet_3x2_refs.txt', prompts.sheet_prompt(brief(), (3, 2), ref_notes=['his idle cell', 'his whole sheet']))

    def test_sheet_of_a_quadruped_has_no_reference_no_hands_and_its_own_poses(self):
        b = {'id': 'grey_wolf', 'character': 'a lean grey wolf with a pale belly, yellow eyes and a bushy tail', 'body': 'quadruped', 'style': 'soft hand-painted gouache'}
        text = prompts.sheet_prompt(b, (2, 2))
        self.check('sheet_2x2_quadruped.txt', text)
        self.assertIn('THERE IS NO REFERENCE PICTURE', text)
        self.assertNotIn('THE REFERENCE is', text)
        self.assertNotIn('HANDS AND PROPS', text)
        self.assertNotIn('boots', text)
        self.assertIn('strict side profile', text)
        self.assertIn('no weapon', text)
        self.assertIn('crouched low and coiled', text)                                  # the quadruped wind-up, not the humanoid one
        self.assertNotIn('weapon drawn back', text)
        self.assertIn('it faces', text)
        self.assertEqual(prompts.sheet_prompt(dict(b, body='humanoid'), (2, 2)), prompts.sheet_prompt({k: v for k, v in b.items() if k != 'body'}, (2, 2)))
        with_poses = prompts.sheet_prompt(dict(b, poses={'strike': 'snaps at the air'}), (2, 2))
        self.assertIn('snaps at the air', with_poses)                                   # the brief still overrides a pose phrase

    def test_the_same_input_always_gives_the_same_text(self):
        self.assertEqual(prompts.sheet_prompt(brief(), (2, 2), archetype_note=note()), prompts.sheet_prompt(brief(), (2, 2), archetype_note=note()))


class ContentTest(unittest.TestCase):
    def test_the_example_brief_is_valid_and_names_its_archetype(self):
        self.assertTrue(helpers.EXAMPLE_BRIEF.is_file())
        b = brief_mod.read_json(helpers.EXAMPLE_BRIEF)
        self.assertEqual(brief_mod.validate_brief(b), [])
        self.assertIn(b['archetype'], archetypes.load())

    def test_the_character_faces_right_in_one_view_and_there_is_no_other_view(self):
        t = prompts.sheet_prompt(brief(), (2, 2), archetype_note=note())
        self.assertIn('always facing RIGHT', t)
        self.assertIn("'Forward' below means to the right", t)
        for word in ('turnaround', 'EIGHT views', 'from behind', 'AWAY from the viewer', 'mannequin'):
            self.assertNotIn(word, t)

    def test_the_archetype_sheet_is_a_guide_not_a_model_to_copy(self):
        t = prompts.sheet_prompt(brief(), (2, 2), archetype_note=note())
        self.assertIn('THE REFERENCE is a character of a similar archetype', t)
        self.assertIn(archetypes.get('human_warrior')['summary'], t)
        self.assertIn('do NOT copy its face, hair, clothes, colours or weapon', t)
        self.assertIn('the line weight of its drawing', t)                                  # no own style: the look of the sheet counts

    def test_colours_are_given_and_pink_purple_or_see_through_is_forbidden(self):
        b = brief()
        t = prompts.sheet_prompt(b, (2, 2))
        for hexcol in b['palette']['colours'].values():
            self.assertIn(hexcol, t)
        self.assertIn('Do not use pink, purple or magenta', prompts.sheet_prompt(dict(b, key_colour='magenta'), (2, 2)))
        self.assertIn('semi-transparent', t)

    def test_background_clause_follows_the_key_colour(self):
        for key, hexcode in (('magenta', '#FF00FF'), ('green', '#00FF00'), ('cyan', '#00FFFF')):
            t = prompts.sheet_prompt(dict(brief(), key_colour=key), (2, 2))
            self.assertIn('pure %s (%s)' % (key, hexcode), t)
            self.assertIn('%s must not appear anywhere on the character' % key, t)
        self.assertIn('no sparks', prompts.sheet_prompt(brief(), (2, 2)))        # model-baked VFX is the #1 rejection cause

    def test_the_default_key_is_picked_from_the_palette_when_there_is_no_hint(self):
        b = brief()
        del b['key_colour']
        self.assertEqual(brief_mod.brief_key(b), 'cyan')
        b['palette']['colours'] = {'x': '#00ffff'}
        self.assertNotEqual(brief_mod.brief_key(b), 'cyan')

    def test_grids_and_poses(self):
        t32 = prompts.sheet_prompt(brief(), (3, 2))
        for cell in ('top-left', 'top-centre', 'top-right', 'bottom-left', 'bottom-centre', 'bottom-right'):
            self.assertIn('- %s: ' % cell, t32)
        self.assertIn('3x2 grid', t32)
        t22 = prompts.sheet_prompt(brief(), (2, 2))
        self.assertIn('2x2 grid', t22)
        self.assertNotIn('top-centre', t22)
        self.assertIn('- top-right: one step of a walk forward', t22)                # the 2x2 cells are idle, walk, windup, strike
        self.assertIn('- bottom-right: attack frame 2, the strike', t22)              # the brief's own strike phrase wins over the default
        self.assertIn('the sword arm thrust far out in front', t22)
        self.assertIn('standing in a calm ready combat stance', t22)                  # a pose the brief does not define falls back to the default
        with self.assertRaises(SpriteError):
            prompts.sheet_prompt(brief(), (4, 4))

    def test_hands_and_props_and_the_weapon_hand_note(self):
        t = prompts.sheet_prompt(brief(), (2, 2))
        self.assertIn('HANDS AND PROPS', t)
        self.assertIn('the right hand holds the longsword', t)
        self.assertIn('LEFT forearm', t)

    def test_brief_validation(self):
        good = brief()
        self.assertEqual(brief_mod.validate_brief(good), [])
        for key, value in (('id', 'Bad Id'), ('character', 'short'), ('poses', {'idle': 5}), ('palette', {'colours': {'a': 'red'}}), ('key_colour', 'orange'),
                           ('weapon', {'hand': 3}), ('style', 5), ('archetype', 'Not An Id'), ('pronoun', 'xe')):
            self.assertTrue(brief_mod.validate_brief(dict(good, **{key: value})), key)
        self.assertTrue(brief_mod.validate_brief([]))
        self.assertTrue(brief_mod.validate_brief({'id': 'abc'}))

    def test_a_brief_can_say_she_and_sandals_and_the_default_stays_he_and_boots(self):
        she = prompts.sheet_prompt(dict(brief(), pronoun='she', footwear='sandals'), (2, 2))
        self.assertIn('the direction she faces', she)
        self.assertIn('head to sandals', she)
        plain = prompts.sheet_prompt(brief(), (2, 2))
        self.assertIn('the direction he faces', plain)
        self.assertIn('head to boots', plain)

    def test_a_pose_without_a_phrase_is_a_clean_error(self):
        with self.assertRaises(SpriteError) as cm:
            prompts.sheet_prompt(brief(), (2, 2), poses=['idle', 'dance', 'windup', 'strike'])
        self.assertIn('dance', str(cm.exception))


class StyleOverrideTest(unittest.TestCase):
    """A brief with its own `style` restyles the character: the default cel-shaded STYLE text is gone, the reference counts for layout/poses only. No other default."""

    def painted(self):
        return dict(brief(), style='soft hand-painted gouache with visible brush strokes and no black outlines')

    def test_a_brief_style_replaces_the_default_look(self):
        for text in (prompts.sheet_prompt(self.painted(), (2, 2)), prompts.sheet_prompt(self.painted(), (2, 2), archetype_note=note())):
            self.assertIn('soft hand-painted gouache', text)
            self.assertNotIn('comic-book cel shading', text)
            self.assertIn('replaces the art style of any reference', text)
        self.assertNotIn('the line weight of its drawing', prompts.sheet_prompt(self.painted(), (2, 2), archetype_note=note()))      # the sheet no longer gives the line weight

    def test_without_a_brief_style_the_default_look_stays(self):
        self.assertIn('comic-book cel shading', prompts.sheet_prompt(brief(), (2, 2)))
        self.assertIn('comic-book cel shading', prompts.sheet_prompt(dict(brief(), style='   '), (2, 2)))


if __name__ == '__main__':
    unittest.main()
