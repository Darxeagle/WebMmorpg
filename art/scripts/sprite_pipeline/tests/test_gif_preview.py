"""Stream B part 6: `review --gif` (animated previews of a clip the way the client plays it: frames at fps x rate, the walking hop and rock, a scrolling ground line),
and `assemble --motion`. A character is one row E (W is the client's flipped mirror of it): the previews show E; the synthetic set here has three rows S, E, N + W
so that the picture code is also tried on rows that are not E."""
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image, ImageSequence

import helpers
from helpers import run
from sprite_pipeline import assemble, review, setformat
from sprite_pipeline.util import SpriteError, WALK4, read_json
from test_walk_sheets import SID, SPEC, STORED3, ingest_walk_sheets


class ClientFormulasTest(unittest.TestCase):
    """The same numbers as ActorAnimator (clientGodot/src/logic/actor_animator.gd): a 0.5 px hop step, a 0.002 rad rock step, snappedf rounding."""

    def test_snap_is_godots_snappedf_not_bankers_rounding(self):
        self.assertEqual(review.snap(0.25, 0.5), 0.5)            # floor(0.25 / 0.5 + 0.5) = 1 ; Python's round(0.5) would be 0
        self.assertEqual(review.snap(0.75, 0.5), 1.0)
        self.assertEqual(review.snap(0.7, 0.5), 0.5)
        self.assertAlmostEqual(review.snap(0.00309, 0.002), 0.004)

    def test_the_hop_is_zero_at_the_start_and_full_half_way_and_snapped(self):
        self.assertEqual(review.bob_at(2.0, 0.0), 0.0)
        self.assertEqual(review.bob_at(2.0, 0.5), 2.0)
        self.assertEqual(review.bob_at(2.0, 1.0), 0.0)
        for c in np.linspace(0, 1, 41):
            v = review.bob_at(3.0, float(c))
            self.assertTrue(0.0 <= v <= 3.0 and abs(v / 0.5 - round(v / 0.5)) < 1e-9, (c, v))

    def test_the_rock_swings_each_way_once_per_period(self):
        amp = math.radians(3.0)
        self.assertEqual(review.sway_at(amp, 0.0), 0.0)
        self.assertAlmostEqual(review.sway_at(amp, 0.25), amp, delta=0.002)
        self.assertAlmostEqual(review.sway_at(amp, 0.75), -amp, delta=0.002)
        self.assertAlmostEqual(review.sway_at(amp, 0.5), 0.0, delta=0.002)


class GifSetTest(unittest.TestCase):
    """A 3-row synthetic set with the real 4-frame walk, a shipped (scale 1.0) and a master (scale 1/k) version."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.lay, _, _ = helpers.build_master(cls.root, k=2, directions=STORED3, sid=SID)
        ingest_walk_sheets(cls.lay)
        poses, sheets = assemble.parse_pose_spec(SPEC, STORED3)
        motion = {'idle_bob_px': 1.0, 'idle_bob_hz': 0.7, 'walk_bob_px': 2.0, 'walk_sway_deg': 3.0}
        cls.out = cls.root / 'master'
        assemble.assemble(cls.lay.work(SID), SID, cls.out, STORED3, poses, {'W': 'E'}, pose_sheets=sheets, motion=motion)
        cls.master = setformat.load_set(cls.out / 'master.json')

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    # ---- the timeline
    def test_the_walk_timeline_is_one_loop_at_fps_with_two_hops_and_one_rock(self):
        tl = review.clip_timeline(self.master, 'walk')
        self.assertAlmostEqual(tl['period_s'], 0.5)                                  # 4 frames at 8 fps
        self.assertEqual(tl['ticks'], 25)                                            # 500 ms in 20 ms ticks
        self.assertEqual(tl['speed'], 55.0)
        poses = [p for p, _, _ in tl['frames']]
        self.assertEqual([k for i, k in enumerate(poses) if i == 0 or poses[i - 1] != k], WALK4)       # the four frames in order, each once per loop
        self.assertEqual(sorted(set(poses)), sorted(WALK4))
        bobs = [b for _, b, _ in tl['frames']]
        self.assertEqual(max(bobs), 2.0)
        self.assertEqual(bobs[0], 0.0)
        peaks = [i for i in range(1, len(bobs) - 1) if bobs[i] > bobs[i - 1] >= 0 and bobs[i] >= bobs[i + 1] and bobs[i] == 2.0]
        self.assertEqual(len([i for i in range(len(bobs)) if bobs[i] == 2.0 and (i == 0 or bobs[i - 1] != 2.0)]), 2, 'two hops per cycle (%s)' % peaks)
        sways = [s for _, _, s in tl['frames']]
        self.assertAlmostEqual(max(sways), math.radians(3.0), delta=0.002)
        self.assertAlmostEqual(min(sways), -math.radians(3.0), delta=0.002)
        self.assertEqual(sways[0], 0.0)
        crossings = sum(1 for i in range(len(sways)) if sways[i - 1] < 0 <= sways[i] and sways[i] > 0)
        self.assertLessEqual(crossings, 1, 'one swing per cycle')

    def test_the_rate_scales_the_cycle_like_the_client(self):
        slow, fast = review.clip_timeline(self.master, 'walk', 0.5), review.clip_timeline(self.master, 'walk', 2.0)
        self.assertAlmostEqual(slow['period_s'], 1.0)
        self.assertAlmostEqual(fast['period_s'], 0.25)
        self.assertEqual(slow['speed'], 27.5)

    def test_the_idle_timeline_is_one_bob_period_and_never_sways(self):
        tl = review.clip_timeline(self.master, 'idle')
        self.assertAlmostEqual(tl['period_s'], 1 / 0.7)
        self.assertEqual({p for p, _, _ in tl['frames']}, {'idle'})
        self.assertEqual({s for _, _, s in tl['frames']}, {0.0})
        self.assertEqual(max(b for _, b, _ in tl['frames']), 1.0)
        self.assertEqual(tl['speed'], 0.0)

    def test_a_missing_clip_is_a_clear_error(self):
        with self.assertRaises(SpriteError) as cm:
            review.clip_timeline(self.master, 'dance')
        self.assertIn("no clip 'dance'", str(cm.exception))

    # ---- the pictures
    def test_the_preview_shows_east_unless_asked_and_every_frame_has_the_same_canvas(self):
        per, delay = review.gif_frames(self.master, 'walk', mag=2)
        self.assertEqual(list(per), ['E'])
        self.assertEqual(review.default_direction(self.master), 'E')
        self.assertEqual(delay, 20)
        sizes = {im.size for frames in per.values() for im in frames}
        self.assertEqual(len(sizes), 1)
        self.assertTrue(all(len(f) == 25 for f in per.values()))
        self.assertTrue(all(im.mode == 'RGB' for f in per.values() for im in f))
        self.assertEqual(list(review.gif_frames(self.master, 'walk', 'W', mag=2)[0]), ['W'])

    def test_the_hop_lifts_the_picture_by_its_amplitude_in_canvas_px(self):
        r0, f0 = review._render(self.master, 'E', 'contact_a', 0.0, 0.0, 2)
        r2, f2 = review._render(self.master, 'E', 'contact_a', 2.0, 0.0, 2)
        y0, y2 = np.nonzero(np.asarray(r0)[..., 3] > 8)[0].min(), np.nonzero(np.asarray(r2)[..., 3] > 8)[0].min()
        self.assertEqual(y0 - y2, 4)                                                              # 2 px x mag 2 higher
        self.assertEqual(f0, f2)                                                                  # the feet point (the pivot) is where it was: only the picture moved

    def test_the_ground_ticks_scroll_against_the_walking_direction(self):
        from PIL import ImageDraw

        def ticks(direction, offset):
            im = Image.new('RGB', (200, 120), (0, 0, 0))
            review._ground(ImageDraw.Draw(im), (200, 120), (100, 60), 2, direction, offset, 40.0)
            return [int(v) for v in np.nonzero(np.asarray(im)[57, :, 0] == review.GIF_TICK[0])[0]]       # a tick spans fy +- 4 (rows 56..64)
        self.assertEqual(ticks('E', 0)[:2], [0, 40])
        self.assertEqual(ticks('E', 8)[0], 32, 'E: the ground moves left')
        self.assertEqual(ticks('W', 8)[0], 8, 'W: the ground moves right')
        self.assertEqual(ticks('S', 10), [], 'nobody draws S or N any more: the feet line only')

    def test_a_sway_tilts_about_the_feet_toward_screen_right(self):
        upright, _ = review._render(self.master, 'S', 'idle', 0.0, 0.0, 2)
        tilted, feet = review._render(self.master, 'S', 'idle', 0.0, math.radians(8.0), 2)
        ua, ta = np.asarray(upright)[..., 3] > 8, np.asarray(tilted)[..., 3] > 8
        ys = np.nonzero(ua.any(axis=1))[0]
        top, bottom = ys.min(), ys.max()
        h = bottom - top

        def cx(mask, y0, y1):
            return np.nonzero(mask[y0:y1])[1].mean()
        head_shift = cx(ta, top - 40, top + h // 8) - cx(ua, top, top + h // 8)
        foot_shift = cx(ta, bottom - h // 8, bottom + 1) - cx(ua, bottom - h // 8, bottom + 1)
        self.assertGreater(head_shift, 8, 'the head leans to the right')
        self.assertLess(abs(foot_shift), head_shift / 3, 'about the feet: they hardly move')

    def test_west_is_the_flipped_east_picture(self):
        e = np.asarray(review.gif_frames(self.master, 'walk', 'E', mag=2, scroll=False)[0]['E'][5].convert('RGBA'))
        w = np.asarray(review.gif_frames(self.master, 'walk', 'W', mag=2, scroll=False)[0]['W'][5].convert('RGBA'))
        self.assertEqual(e.shape[0], w.shape[0])                                    # each direction is cropped to its own box: the heights agree, the widths may not
        self.assertFalse(e.shape == w.shape and np.array_equal(e, w))

    def test_a_direction_the_set_cannot_draw_is_refused(self):
        with self.assertRaises(SpriteError):
            review.gif_frames(self.master, 'walk', 'NE')

    # ---- the files
    def test_make_gifs_writes_looping_gifs_with_the_right_duration(self):
        with tempfile.TemporaryDirectory() as out:
            made = review.make_gifs(self.master, out, mag=2)                                  # no clip named: the walk, the attack and the idle
            self.assertEqual(sorted(made), ['ATTACK_E', 'IDLE_E', 'WALK_E'])
            for key, path in made.items():
                with Image.open(path) as im:
                    self.assertEqual(im.format, 'GIF')
                    self.assertEqual(im.info.get('loop'), 0, key)                          # endless
                    total = 0
                    for fr in ImageSequence.Iterator(im):
                        total += fr.info['duration']
                    expect = {'WALK_E': 500, 'ATTACK_E': 800, 'IDLE_E': 1420}[key]         # the attack runs at a quarter of its fps so that the eye catches both frames
                    self.assertAlmostEqual(total, expect, delta=40, msg=key)

    def test_one_clip_and_the_mirror(self):
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(sorted(review.make_gifs(self.master, out, 'walk', mag=2)), ['WALK_E'])
            self.assertEqual(sorted(review.make_gifs(self.master, out, 'walk', direction='W', mag=2)), ['WALK_W'])
            self.assertEqual(sorted(review.make_gifs(self.master, out, 'idle', mag=2)), ['IDLE_E'])

    def test_save_gif_uses_one_palette_for_all_frames(self):
        with tempfile.TemporaryDirectory() as out:
            per, delay = review.gif_frames(self.master, 'walk', 'E', mag=2)
            path = review.save_gif(per['E'], Path(out) / 'x.gif', delay)
            with Image.open(path) as im:
                spots = {tuple(fr.convert('RGB').getpixel((3, 40))) for fr in ImageSequence.Iterator(im)}
                self.assertEqual(len(spots), 1, 'the background keeps one colour in every frame (no palette flicker)')
                self.assertLess(max(abs(a - b) for a, b in zip(next(iter(spots)), review.GIF_BG)), 6)

    # ---- the command line
    def test_cli_review_gif_writes_the_gifs_and_the_strips_and_motion_reaches_the_set(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            code, out, err = run(self.root, 'review', self.out / 'master.json', '--gif', '--mag', 2, '--out', root)
            self.assertEqual(code, 0, err + out)
            names = sorted(p.name for p in root.iterdir())
            self.assertEqual(names, ['attack_E.gif', 'c7_walk_E.png', 'idle_E.gif', 'walk_E.gif'])
            self.assertIn('25 frames', out)
            code, out, err = run(self.root, 'review', self.out / 'master.json', '--gif', '--clip', 'dance', '--out', root / 'x')
            self.assertEqual(code, 2)
            self.assertIn("no clip 'dance'", err)

    def test_the_shipped_set_has_the_same_clips_and_gifs_too(self):
        from sprite_pipeline import export
        res = export.export_set(self.out / 'master.json', self.root / 'shared')
        ls = setformat.load_set(res['set_json'])
        self.assertEqual(ls.scale, 1.0)
        tl = review.clip_timeline(ls, 'walk')
        self.assertEqual(tl['ticks'], 25)
        per, _ = review.gif_frames(ls, 'walk', mag=2)
        self.assertEqual(list(per), ['E'])


class AssembleMotionTest(unittest.TestCase):
    def test_assemble_motion_sets_the_motion_of_the_master_and_the_export_keeps_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lay, _, _ = helpers.build_master(root, k=2, directions=STORED3, sid=SID)
            ingest_walk_sheets(lay)
            code, out, err = run(root, 'assemble', '--id', SID, '--directions', 'S,E,N', '--mirror', 'W:E', '--poses', SPEC, '--no-provenance', '--motion', 'walk_bob_px=2,walk_sway_deg=3')
            self.assertEqual(code, 0, err + out)
            m = read_json(root / 'masters' / SID / 'master.json')
            self.assertEqual(m['motion'], {'idle_bob_px': 1.0, 'idle_bob_hz': 0.7, 'walk_bob_px': 2.0, 'walk_sway_deg': 3.0})
            code, out, err = run(root, 'export', '--id', SID, '--out', root / 'shared')
            self.assertEqual(code, 0, err + out)
            self.assertEqual(read_json(root / 'shared' / SID / 'set.json')['motion'], m['motion'])
            code, out, err = run(root, 'assemble', '--id', SID, '--directions', 'S,E,N', '--mirror', 'W:E', '--poses', SPEC, '--no-provenance')
            self.assertEqual(code, 0, err + out)
            self.assertEqual(read_json(root / 'masters' / SID / 'master.json')['motion'], setformat.DEFAULT_MOTION, 'without --motion: the defaults, as before')

    def test_bad_motion_arguments_are_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lay, _, _ = helpers.build_master(root, k=2, directions=STORED3, sid=SID)
            for bad in ('walk_bob_px', 'walk_bob_px=abc', 'walk_bob_px=-1'):
                code, out, err = run(root, 'assemble', '--id', SID, '--directions', 'S,E,N', '--motion', bad)
                self.assertEqual(code, 2, bad)
                self.assertIn('--motion expects', err, bad)


if __name__ == '__main__':
    unittest.main()
