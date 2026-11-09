"""Unit tests of the decor art pipeline (no GPU, no ComfyUI): synthetic sprites for the ground-patch measure, the trimmer, the validator, the pivot scan, and the table / public registry against the real files.

    cd art/scripts && python -B -m unittest test_decor -v
"""
import io
import json
import os
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import decor_lib as dl  # noqa: E402
import decor_registry as dr  # noqa: E402
import decor_validate as dv  # noqa: E402

BROWN = (150, 110, 60)


def need_decor_library():
    """The decor library (art/images/decor) is not part of the public copy of the repository: the classes that read it skip there."""
    if not os.path.isdir(dl.DECOR):
        raise unittest.SkipTest('art/images/decor is not here: the decor library is not part of the public copy of the repository')


def shape_alpha(kind, W=160, H=130):
    """Synthetic silhouettes on an HxW alpha canvas, feet on the last row of the shape. Returns float alpha."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float64)
    a = np.zeros((H, W))
    cx = W / 2
    if kind == "box":
        a[20:H - 10, 30:W - 30] = 1
    elif kind == "dome":                                   # half ellipse, flat foot
        a[((xx - cx) / 60) ** 2 + ((yy - (H - 10)) / 90) ** 2 <= 1] = 1
        a[H - 10:] = 0
    elif kind == "cone":                                   # a triangle standing on its base
        top, bot = 15, H - 10
        half = (yy - top) / (bot - top) * 60
        a[(yy >= top) & (yy < bot) & (np.abs(xx - cx) <= half)] = 1
    elif kind == "bush":                                   # a full ellipse (round foot)
        a[((xx - cx) / 62) ** 2 + ((yy - 65) / 50) ** 2 <= 1] = 1
    elif kind == "dome_skirt":                             # the dome plus a thin wide lens of loose straw under it
        a = shape_alpha("dome", W, H)
        lens = (((xx - cx) / 78) ** 2 + ((yy - (H - 14)) / 6) ** 2) <= 1
        a[lens] = 1
    elif kind == "post_mound":                             # a thin post on a flat wide soil mound
        a[10:H - 10, int(cx) - 5:int(cx) + 5] = 1
        a[(((xx - cx) / 50) ** 2 + ((yy - (H - 12)) / 6) ** 2) <= 1] = 1
    else:
        raise ValueError(kind)
    return a


def rgba_from_alpha(a, colour=BROWN):
    arr = np.zeros(a.shape + (4,), np.uint8)
    arr[..., :3] = colour
    arr[..., 3] = (a * 255).astype(np.uint8)
    return Image.fromarray(arr, "RGBA")


class GroundPatchTests(unittest.TestCase):
    def flare(self, kind):
        return dl.flare_of_image(rgba_from_alpha(shape_alpha(kind)))["rate"]

    def test_clean_shapes_pass(self):
        for kind in ("box", "dome", "cone", "bush"):
            with self.subTest(kind=kind):
                self.assertLess(self.flare(kind), dv.RATE_WARN, kind)

    def test_patches_fail(self):
        for kind in ("dome_skirt", "post_mound"):
            with self.subTest(kind=kind):
                self.assertGreater(self.flare(kind), dv.RATE_FAIL, kind)

    def test_thresholds_sit_between_the_calibration_groups(self):
        # the measured gap of the 44 stage-1 rolls: clean <= 0.91 (a perfect cone is 1.0), baked patches >= 3.44 (decor_validate docstring)
        self.assertGreater(dv.RATE_WARN, 1.0)
        self.assertLess(dv.RATE_FAIL, 3.4)
        self.assertLess(dv.RATE_WARN, dv.RATE_FAIL)

    def test_scale_free(self):
        big = rgba_from_alpha(shape_alpha("dome_skirt", 640, 520))
        small = rgba_from_alpha(shape_alpha("dome_skirt")).resize((80, 65), Image.LANCZOS)
        self.assertGreater(dl.flare_of_image(big)["rate"], dv.RATE_FAIL)
        self.assertGreater(dl.flare_of_image(small)["rate"], dv.RATE_FAIL)

    def test_trim_clean_sprite_is_identity(self):
        arr = np.asarray(rgba_from_alpha(shape_alpha("dome")), dtype=np.float64) / 255
        out, info = dl.trim_ground_patch(arr)
        self.assertFalse(info["trimmed"])
        self.assertIs(out, arr)

    def test_trim_removes_the_skirt_and_keeps_the_body(self):
        for kind in ("dome_skirt", "post_mound"):
            with self.subTest(kind=kind):
                a = shape_alpha(kind, 640, 520)
                arr = np.asarray(rgba_from_alpha(a), dtype=np.float64) / 255
                ys, xs = np.where(arr[..., 3] > 0.03)
                arr = arr[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
                out, info = dl.trim_ground_patch(arr)
                self.assertTrue(info["trimmed"])
                self.assertLess(dl.base_flare(out[..., 3])["rate"], dv.RATE_WARN)
                self.assertLess(out.shape[1], arr.shape[1])                # the wings of the skirt / mound are gone
                if kind == "dome_skirt":
                    full = (a > 0.5)[: int(0.7 * 520)].any(0).sum()
                    self.assertGreater(out.shape[1], 0.85 * full)          # the dome keeps its width


class SpriteFunctionTests(unittest.TestCase):
    def test_base_colour_rule(self):
        img = Image.new("RGBA", (4, 1), (0, 0, 0, 0))
        img.putpixel((0, 0), (2, 2, 2, 255))
        img.putpixel((1, 0), (3, 3, 3, 128))       # alpha 128 counts (>= 0.5)
        img.putpixel((2, 0), (200, 200, 200, 127)) # alpha 127 does not
        self.assertEqual(dl.base_colour_hex(Image.new("RGBA", (6, 6), (10, 20, 30, 255))), "#0a141e")
        many = Image.new("RGBA", (8, 4), (2, 2, 2, 255))
        for x in range(4, 8):
            for y in range(4):
                many.putpixel((x, y), (3, 3, 3, 255))
        self.assertEqual(dl.base_colour_hex(many), "#030303")     # a mean of 2.5 rounds half UP, like decor_lib.image_mean_hex
        self.assertIsNone(dl.base_colour_hex(img))                 # fewer than 16 opaque pixels

    def test_drop_specks_and_soft_foot(self):
        a = np.zeros((40, 40, 4), np.uint8)
        a[..., :3] = 100
        a[5:30, 5:30, 3] = 255
        a[35:37, 35:37, 3] = 255                                   # a 4 px speck
        a[30, 5:30, 3] = 90                                        # a faint wisp row under the body
        sp, n = dl.drop_specks(Image.fromarray(a, "RGBA"))
        self.assertEqual(n, 1)
        sp, rows = dl.trim_soft_foot(sp)
        self.assertGreaterEqual(rows, 0)
        out = np.asarray(sp)
        self.assertEqual(int(out[35:37, 35:37, 3].max()), 0)

    def small(self, kind, w=72):
        a = rgba_from_alpha(shape_alpha(kind))
        return a.resize((w, round(a.height * w / a.width)), Image.LANCZOS)

    def test_validator_catches_defects(self):
        clean = self.small("bush")
        v = dv.validate_sprite(clean, dict(box=list(clean.size), id="t"))
        self.assertEqual(v["verdict"], "PASS", dv.summary_line(v))
        skirt = self.small("dome_skirt", 88)
        v = dv.validate_sprite(skirt, dict(box=list(skirt.size), id="t"))
        self.assertEqual(v["verdict"], "FAIL")
        self.assertEqual({c["check"]: c["status"] for c in v["checks"]}["ground_patch"], "FAIL")
        # a detached piece
        arr = np.asarray(clean).copy()
        arr[2:8, 2:8] = (150, 110, 60, 255)
        v = dv.validate_sprite(Image.fromarray(arr, "RGBA"), dict(box=list(clean.size), id="t"))
        self.assertEqual({c["check"]: c["status"] for c in v["checks"]}["one_component"], "FAIL")
        # a pale baked shadow disc under a brown object
        box = self.small("box")
        arr = np.asarray(box).copy()
        h = arr.shape[0]
        arr[h - 8:h - 2, 8:64, :3] = (225, 225, 220)
        arr[h - 8:h - 2, 8:64, 3] = 200
        v = dv.validate_sprite(Image.fromarray(arr, "RGBA"), dict(box=list(box.size), id="t"))
        self.assertIn({c["check"]: c["status"] for c in v["checks"]}["pale_shadow"], ("WARN", "FAIL"))

    def test_find_pivot_scans_the_weight_from_the_bottom_up(self):
        """The user's pivot algorithm (decor_lib.find_pivot): a flat foot or a trunk -> the bottom; a round base seen from above -> the widest row of the base."""
        def ell(h, w, cy, cx, ry, rx):
            y, x = np.mgrid[0:h, 0:w]
            return (((y - cy) / ry) ** 2 + ((x - cx) / rx) ** 2) <= 1
        rect = np.zeros((300, 200), bool)
        rect[40:280, 60:140] = True
        p = dl.find_pivot(rect.astype(float))
        self.assertAlmostEqual(p["x"], 100.0, delta=1.0)
        self.assertLessEqual(p["base_depth"], 3.0, "a flat foot: the pivot is the bottom")
        trunk = np.zeros((300, 200), bool)
        trunk[200:280, 92:108] = True
        trunk |= ell(300, 200, 110, 100, 100, 80)                                          # a wide crown far above must not count
        self.assertLessEqual(dl.find_pivot(trunk.astype(float))["base_depth"], 3.0)
        base = np.zeros((300, 200), bool)
        base[60:260, 50:150] = True
        base |= ell(300, 200, 260, 100, 25, 50)                                            # a column on a round base: its middle is row 260, its lowest row 284
        p = dl.find_pivot(base.astype(float))
        self.assertTrue(8.0 <= p["base_depth"] <= 24.0, p)                                # the 45 degree point of the base outline: between its middle (24 above the bottom) and the front edge
        self.assertTrue(260.0 <= p["y"] <= 276.0, p)
        self.assertAlmostEqual(p["x"], 100.0, delta=1.0)
        self.assertEqual(dl.find_pivot(np.zeros((10, 10)))["width"], 0.0)


class TableTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        need_decor_library()
        cls.data = dl.load_types()

    def test_table_is_valid(self):
        self.assertEqual(dr.validate_table(self.data), [])

    def test_contract_section_7(self):
        types = {t["id"]: t for _g, t in dl.public_rows(self.data)}
        for must in ("bush", "haystack", "hay_bales", "signpost", "signboard", "woodpile", "log_pile"):
            self.assertIn(must, types)
        self.assertEqual({g["id"] for g in self.data["groups"]}, {"bush", "farm", "sign", "firewood", "tree", "forest"})   # tree: the first OpenAI type; forest: client-only (2026-10-21)
        for g in self.data["groups"]:
            if g["id"] != "forest":
                self.assertIn(len(g["types"]), (1, 2, 3), g["id"])
        self.assertEqual([v["id"] for v in types["bush"]["variations"]], ["bush_dry"])
        self.assertTrue(types["bush"]["passable"] and types["bush"]["shootThrough"])
        for tid, t in types.items():
            if tid != "bush" and tid != "bush_low":
                self.assertFalse(t["passable"], tid)
        for tid in ("signpost", "signboard", "tree"):
            self.assertTrue(types[tid]["shootThrough"])
        for tid in ("haystack", "hay_bales", "woodpile", "log_pile", "great_oak"):
            self.assertFalse(types[tid]["shootThrough"])
        self.assertEqual(sum(len(t.get("variations", [])) for t in types.values()), 1)
        self.assertEqual([t["id"] for t in next(g for g in self.data["groups"] if g["id"] == "tree")["types"]], ["tree", "great_oak"])

    def test_validator_rejects_a_broken_table(self):
        bad = json.loads(json.dumps(self.data))
        bad["groups"][0]["types"][0]["description"] = "x" * 121
        self.assertTrue(any("description" in p for p in dr.validate_table(bad)))
        bad = json.loads(json.dumps(self.data))
        bad["groups"][0]["types"][0]["description"] = "Round bush with a dry variation."
        self.assertTrue(any("variations" in p for p in dr.validate_table(bad)))
        bad = json.loads(json.dumps(self.data))
        bad["groups"][0]["types"][0]["footprint"] = {"shape": "rect", "rx": 3}
        self.assertTrue(any("footprint" in p for p in dr.validate_table(bad)))

    def test_derived_files_parse_back(self):
        cols = {t["id"]: "#112233" for _g, t in dl.public_rows(self.data)}
        reg = json.loads(dr.format_registry(self.data, cols))
        self.assertEqual(reg["version"], 1)
        for g in reg["groups"]:
            for t in g["types"]:
                self.assertEqual(set(t), {"id", "label", "description", "color", "passable", "shootThrough", "footprint"})

    def test_shipped_files_are_current(self):
        tcol, missing = dr.derive(self.data)
        if missing:
            self.skipTest("library not shipped yet: " + ",".join(missing))
        with open(dl.SHARED_REGISTRY, encoding="utf-8") as f:                          # text mode: a checkout with core.autocrlf has CRLF in these files
            self.assertEqual(f.read(), dr.format_registry(self.data, tcol))

    def test_table_holds_the_accepted_wording(self):
        """The prompt of every accepted sprite in manifest.json is exactly what the table builds: the table is the source, not a copy."""
        if not os.path.isfile(dl.MANIFEST):
            self.skipTest("no manifest yet")
        with open(dl.MANIFEST, encoding="utf-8") as f:
            manifest = json.load(f)["sprites"]
        specs = dl.sprite_specs(self.data)
        tpl = dl.load_template()
        for sid, entry in manifest.items():
            if specs[sid]["source"] != "openai":                              # an OpenAI sprite's prompt is decor_openai.py's, not the ComfyUI template's
                _wf, text = dl.build_workflow(tpl, specs[sid]["subject"], specs[sid]["base"], 0)
                self.assertEqual(text, entry["prompt"], sid)
            self.assertEqual(entry["box"], specs[sid]["box"], sid)

    def test_manifest_files_exist_and_match(self):
        if not os.path.isfile(dl.MANIFEST):
            self.skipTest("no manifest yet")
        with open(dl.MANIFEST, encoding="utf-8") as f:
            manifest = json.load(f)["sprites"]
        for sid, entry in manifest.items():
            for key in ("master", "cutout", "sprite"):
                self.assertTrue(os.path.isfile(os.path.join(dl.ART, entry[key])), f"{sid} {key}")
            self.assertEqual(entry["sprite_sha"], dl.sha1_file(os.path.join(dl.SPRITES, sid + ".png")), sid)
            self.assertEqual(entry["base_colour"], dl.base_colour_hex(Image.open(os.path.join(dl.SPRITES, sid + ".png"))), sid)

    def test_shipped_sprites_pass_the_validator(self):
        specs = dl.sprite_specs(self.data)
        shipped = [s for s in specs if os.path.isfile(os.path.join(dl.SPRITES, s + ".png"))]
        if not shipped:
            self.skipTest("library not shipped yet")
        for sid in shipped:
            v = dv.validate_sprite(Image.open(os.path.join(dl.SPRITES, sid + ".png")), specs[sid])
            self.assertNotEqual(v["verdict"], "FAIL", f"{sid}: {dv.summary_line(v)}")


FOREST_IDS = ["oak_1", "oak_2", "oak_3", "fir_1", "fir_2", "fir_3", "oldtree_1", "oldtree_2", "thicket_bush_1", "thicket_bush_2", "fern_1", "fern_2", "fern_3"]


class ForestGroupTests(unittest.TestCase):
    """The `forest` group: client-only sprites (the client used to lay a forest out of them; it draws no sprites now). They are in the table and the library, and nowhere public."""

    @classmethod
    def setUpClass(cls):
        need_decor_library()
        cls.data = dl.load_types()
        cls.rows = {t["id"]: t for g, t in dl.type_rows(cls.data) if g["id"] == "forest"}

    def test_the_group_is_exactly_the_picked_sprites_and_all_client_only(self):
        self.assertEqual(sorted(self.rows), sorted(FOREST_IDS))
        for tid, t in self.rows.items():
            self.assertTrue(dl.is_client_only(t), tid)
            for public_field in ("passable", "shootThrough", "footprint", "prompt", "variations"):
                self.assertNotIn(public_field, t, tid)
            self.assertEqual(t["sprite"]["source"], "openai", tid)
        self.assertEqual([t["id"] for _g, t in dl.public_rows(self.data) if t["id"] in self.rows], [])

    def test_no_forest_id_reaches_the_public_registry(self):
        cols = {t["id"]: "#112233" for _g, t in dl.public_rows(self.data)}
        public = dr.format_registry(self.data, cols)
        for tid in FOREST_IDS:
            self.assertNotIn('"%s"' % tid, public, tid)
        for path in (dl.SHARED_REGISTRY,):                                             # the shipped file too (this is what makes a map agent unable to place one)
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            for tid in FOREST_IDS:
                self.assertNotIn('"%s"' % tid, text, f"{tid} in {os.path.basename(path)}")
        agents = os.path.join(dl.REPO, ".claude", "agents")
        for name in os.listdir(agents) if os.path.isdir(agents) else []:               # hidden-variation rule: no art id in an agent prompt
            with open(os.path.join(agents, name), encoding="utf-8") as fh:
                text = fh.read()
            for tid in FOREST_IDS:
                self.assertNotIn(tid, text, f"{tid} in .claude/agents/{name}")

    def test_the_table_validator_keeps_the_forest_out_of_the_public_side(self):
        bad = json.loads(json.dumps(self.data))
        forest = next(g for g in bad["groups"] if g["id"] == "forest")
        forest["types"][0]["passable"] = True                                           # a public field on a client-only row
        self.assertTrue(any("public field" in p for p in dr.validate_table(bad)))
        bad = json.loads(json.dumps(self.data))
        next(g for g in bad["groups"] if g["id"] == "forest")["types"][0].pop("client_only")    # a public row in the forest group
        self.assertTrue(any("forest" in p for p in dr.validate_table(bad)))
        bad = json.loads(json.dumps(self.data))
        bad["groups"][0]["types"][0]["client_only"] = True                              # a client-only row in a public group
        self.assertTrue(any("must not share" in p or "exactly the client-only" in p for p in dr.validate_table(bad)))
        bad = json.loads(json.dumps(self.data))
        sp = next(g for g in bad["groups"] if g["id"] == "forest")["types"][0]["sprite"]
        sp["overrides"] = {"ground_patch": " "}
        sp["pivot"] = [1, 1]
        problems = dr.validate_table(bad)
        self.assertTrue(any("needs a reason" in p for p in problems) and any("pivot_note" in p for p in problems), problems)
        sp["overrides"] = {"gizmo_leak": "not allowed"}
        self.assertTrue(any("cannot be overridden" in p for p in dr.validate_table(bad)))

    def test_an_override_is_recorded_and_only_turns_the_named_check_into_a_pass(self):
        cone = rgba_from_alpha(shape_alpha("dome_skirt"))                               # a baked-skirt silhouette: ground_patch FAILs
        spec = {"box": list(cone.size)}
        plain = dv.validate_sprite(cone, spec)
        self.assertEqual(next(c for c in plain["checks"] if c["check"] == "ground_patch")["status"], "FAIL")
        self.assertEqual(plain["verdict"], "FAIL")
        spec["overrides"] = {"ground_patch": "stepped cone, clean by eye"}
        over = dv.validate_sprite(cone, spec)
        row = next(c for c in over["checks"] if c["check"] == "ground_patch")
        self.assertEqual((row["status"], row["was"], row["reason"]), ("OVERRIDE", "FAIL", "stepped cone, clean by eye"))
        self.assertNotEqual(over["verdict"], "FAIL")
        rec = dv.manifest_row(over)["overridden"]["ground_patch"]
        self.assertEqual((rec["was"], rec["reason"]), ("FAIL", "stepped cone, clean by eye"))
        self.assertEqual(rec["measured"], row["value"])
        self.assertNotIn("overridden", dv.manifest_row(plain))

    def test_the_manifest_records_overrides_and_hand_set_pivots(self):
        with open(dl.MANIFEST, encoding="utf-8") as fh:
            manifest = json.load(fh)["sprites"]
        for tid, t in self.rows.items():
            entry = manifest[tid]
            self.assertEqual(entry["source"], "openai", tid)
            sp = t["sprite"]
            want = sp.get("overrides", {})
            self.assertEqual(sorted(entry["validator"].get("overridden", {})), sorted(want), tid)
            for check, reason in want.items():
                self.assertEqual(entry["validator"]["overridden"][check]["reason"], reason, tid)
            if sp.get("pivot"):
                self.assertEqual((entry["pivot"], entry["pivot_source"], entry["pivot_note"]), (sp["pivot"], "hand", sp["pivot_note"]), tid)
                self.assertNotEqual(entry["pivot_scan"], sp["pivot"], tid)
            else:
                self.assertEqual(entry["pivot_source"], "scan", tid)
            self.assertNotEqual(entry["validator"]["verdict"], "FAIL", tid)

    def test_a_tree_pivot_stands_on_its_trunk_foot(self):
        """The weight scan once put the pivot of a lopsided oak 28 px off its trunk (a side clump): the pivot x of every trunk sprite is within 3.5 px of the
        middle of its lowest opaque row span."""
        with open(dl.MANIFEST, encoding="utf-8") as fh:
            manifest = json.load(fh)["sprites"]
        for tid in FOREST_IDS:
            if not tid.startswith(("oak", "fir", "oldtree")):
                continue
            a = np.asarray(Image.open(os.path.join(dl.SPRITES, tid + ".png")).convert("RGBA"))[..., 3] > 127
            xs = np.nonzero(a[-4])[0]
            self.assertLessEqual(abs(manifest[tid]["pivot"][0] - (xs.min() + xs.max()) / 2.0), 3.5, tid)
            self.assertGreater(manifest[tid]["pivot"][1], 0.9 * a.shape[0] - 40, tid)           # near the bottom, not mid-crown

class GreatOakTests(unittest.TestCase):
    """`great_oak` (D22, D25): the ONE public type that carries a hand-set pivot and recorded overrides, so map agents can place the landmark oak with `decor.add`. Its row, its
    footprint against its own trunk, its pivot at the trunk foot, and the derived files."""

    @classmethod
    def setUpClass(cls):
        need_decor_library()
        cls.data = dl.load_types()
        cls.row = next(t for g, t in dl.public_rows(cls.data) if t["id"] == "great_oak")
        cls.img = Image.open(os.path.join(dl.SPRITES, "great_oak.png")).convert("RGBA")
        cls.alpha = np.asarray(cls.img)[..., 3] > 127
        with open(dl.MANIFEST, encoding="utf-8") as fh:
            cls.entry = json.load(fh)["sprites"]["great_oak"]

    def run_width(self, y, x):
        """Width of the opaque run through column x on row y (the trunk, not the limbs or foliage beside it)."""
        row = self.alpha[y]
        lo = hi = int(x)
        while lo > 0 and row[lo - 1]:
            lo -= 1
        while hi < len(row) - 1 and row[hi + 1]:
            hi += 1
        return hi - lo + 1

    def test_the_row_is_a_public_blocking_tree(self):
        t = self.row
        self.assertEqual((t["label"], t["passable"], t["shootThrough"]), ("Great oak", False, False))
        self.assertEqual(t["footprint"]["shape"], "ellipse")
        self.assertEqual(t["sprite"]["source"], "openai")
        self.assertEqual(list(self.img.size), t["sprite"]["box"])
        self.assertEqual(dr.validate_table(self.data), [])
        with open(dl.SHARED_REGISTRY, encoding="utf-8") as fh:
            reg = json.load(fh)
        tree_group = next(g for g in reg["groups"] if g["id"] == "tree")
        self.assertEqual([x["id"] for x in tree_group["types"]], ["tree", "great_oak"])

    def test_the_footprint_is_the_trunk_at_the_foot(self):
        """rx = half the trunk's width at the pivot row (just above the flare it is the same), ry about rx / 2: a player stops at the bark, the limbs are overhead."""
        px, py = self.entry["pivot"]
        waist = self.run_width(int(py), px)
        fp = self.row["footprint"]
        self.assertLessEqual(abs(waist - 2 * fp["rx"]), 3, f"trunk {waist} px wide at the pivot row vs a footprint {2 * fp['rx']} wide")
        self.assertLessEqual(abs(fp["ry"] - fp["rx"] / 2), 1.5)

    def test_the_pivot_is_the_trunk_foot_set_by_hand(self):
        sp = self.row["sprite"]
        self.assertEqual((self.entry["pivot"], self.entry["pivot_source"], self.entry["pivot_note"]), (sp["pivot"], "hand", sp["pivot_note"]))
        self.assertGreater(abs(self.entry["pivot_scan"][1] - sp["pivot"][1]), 20, "the weight scan stops mid-flare; the hand-set pivot must not be it")
        h = self.img.size[1]
        self.assertTrue(6 <= h - sp["pivot"][1] <= 20, "a little above the lowest pixel, like the other trees (6.5-16.5 px)")
        xs = np.nonzero(self.alpha[-4])[0]
        self.assertLessEqual(abs(sp["pivot"][0] - (xs.min() + xs.max()) / 2.0), 3.5)

    def test_the_overrides_are_recorded_with_their_reasons(self):
        want = self.row["sprite"]["overrides"]
        self.assertIn("ground_patch", want)                                              # the trunk's bell flare, judged by eye (D25)
        self.assertEqual(sorted(self.entry["validator"].get("overridden", {})), sorted(want))
        for check, reason in want.items():
            self.assertEqual(self.entry["validator"]["overridden"][check]["reason"], reason)
        self.assertNotEqual(self.entry["validator"]["verdict"], "FAIL")

    def test_a_public_row_gets_the_same_exception_rules_as_a_client_only_one(self):
        bad = json.loads(json.dumps(self.data))
        row = next(t for g in bad["groups"] for t in g["types"] if t["id"] == "great_oak")
        del row["sprite"]["pivot_note"]
        row["sprite"]["overrides"]["gizmo_leak"] = "not allowed"
        row["sprite"]["overrides"]["holes"] = " "
        problems = dr.validate_table(bad)
        self.assertTrue(any("pivot_note" in p for p in problems), problems)
        self.assertTrue(any("cannot be overridden" in p for p in problems), problems)
        self.assertTrue(any("needs a reason" in p for p in problems), problems)

if __name__ == "__main__":
    unittest.main()
