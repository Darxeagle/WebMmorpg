"""decor_openai.py - decor sprites through OpenAI with a PIVOT GUIDE (the user's brief of 2026-10-20, an EXPERIMENT on a tree and a hay rick).

The user's rules: (1) a decor sprite is never wider than it is tall, (2) the player is 72 px tall and everything is drawn in proportion to that,
(3) the sprites are generated through OpenAI, (4) the pivot (the zero point, where the object stands) is decided by a guide picture that is sent with the prompt:
the guide marks the zero point, the prompt says the object's pivot is on it, and the SIZE of the sprite is not asked from the model: it is fitted afterwards.

WHAT THE EXPERIMENTS SHOWED (tree + hay rick, gpt-image-2.5-flare, quality low, ~$0.02 a call, 50 rolls; sheets in candidates/openai/):
  * a pivot MARKER in the guide does NOT control where the model puts the object. Whatever the marker was (3 rays like a 3D editor's origin, 2 rays, one dot, a ground line,
    a ground ellipse, a frame, a 72 px person) the tree stood with its bottom at 88-95 % of the picture's height and its top at 5-10 %, centred: with the dot at 55 % the foot
    was 43 % of the tree's height BELOW it, at 80 % 10-14 % below, at 92 % on it. It also ignores a frame's size (draws 1.3x (tree) to 2.5x (rick) the frame). A grey
    blockout silhouette of the object pulls it only half way.
  * what WORKS (kind `self`): send a blank magenta canvas and ask the model to paint ONE small pure-cyan dot exactly on the pivot of ITS OWN object ("the exact centre of the
    bottom of the trunk"). It put the dot at the measured foot within 0.2 px in 6 of 6 rolls (3 trees, 3 hay ricks). The dot is read (its centroid = the pivot), painted out
    (nearest object colour, a flat foot stays flat) and the object is cut out and FITTED to the type's height. For an object whose pivot is elsewhere the prompt names that point.

How it works (reuses the 8-way pipeline's generator, budget guard and key-colour cutter, art/scripts/sprite_pipeline: OpenAIEditGenerator = /v1/images/edits with
the guide as `image[]`, Budget = the hard USD cap over a ledger, keyer = the flat-colour cut-out; the key is the env var OPENAI_API_KEY, never printed or stored):
  guide    a 1408 x 1408 picture on the flat MAGENTA key colour (the characters' cut-out). Kind `self` (the working one) is blank; the other kinds (GUIDES) put a marker at the
           zero point 20 % of the picture's height above its bottom edge, and are kept to repeat the experiment.
  roll     the guide + the prompt -> one raw PNG per call (low quality), every raw / prompt / response / cost is kept, the budget caps the total.
  process  key out magenta, read the pivot marker (kind `self`) or take the guide's zero point, measure (width <= height, the foot against the pivot, leaked marks, the
           ground-patch rate); the sprite = the object cropped and FITTED to the type's target height (game px, player 72), the pivot relative to the crop.
  sheet    guide | raw | cut-out | the sprite beside the 72 px player on the meadow (red dot = the pivot, yellow = the measured foot), 1x and 2x.
  accept   the roll becomes THE sprite of a type whose sprite.source is "openai" (the pivot goes to manifest.json and the atlas data).

  python decor_openai.py roll --sprite haystack --kind self --n 3 [--dry-run] [--quality low] [--budget-usd 1.5]
  python decor_openai.py process --sprite haystack
  python decor_openai.py sheet --sprite haystack --out sheet.png
  python decor_openai.py accept --label haystack_E2_r1 [--as haystack] --note "why"     (the type's sprite.source must be "openai" in types.json)
"""
import argparse
import io
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import decor_lib as dl  # noqa: E402
import decor_sheet as ds  # noqa: E402

OUT = os.path.join(dl.CANDS, "openai")
LEDGER = os.path.join(OUT, "log.jsonl")
CANVAS = 1408                       # the pipeline's default size (a square it is known to accept)
PLAYER_H = 72
MAGENTA = (255, 0, 255)
ORIGIN = (CANVAS // 2, int(CANVAS * 0.80))            # the zero point: the middle, 20 % of the height above the bottom edge
RAY_LEN, RAY_W = 190, 9
RAYS = {"x": ((1.0, 0.0), (235, 45, 45)), "y": ((0.0, -1.0), (45, 215, 60)), "z": ((-0.72, 0.69), (50, 90, 240))}     # screen directions of a 3/4 view, the editors' colours
GUIDE = "E"                                                                                                                # the guide kind of the labels (<sprite>_E_r<n>)

STYLE = ("soft gouache and watercolour painting with visible small dry-brush strokes, soft rounded painterly shapes, no outline and no ink lines at all, "
         "muted natural palette, low contrast, mid-tone value, seen from a slightly raised three-quarter front view, standing upright")
# the no-guide kind `plain` (the user, 2026-10-20: "regenerate the hay rick and the tree WITHOUT guides at all, 2.5D not a front view, on a transparent background"):
# a plain text prompt to /v1/images/generations with background "transparent"; the pivot is found by decor_lib.find_pivot (the weight scan)
STYLE25 = ("soft gouache and watercolour painting with visible small dry-brush strokes, soft rounded painterly shapes, no outline and no ink lines at all, "
           "muted natural palette, low contrast, mid-tone value, a 2.5D game asset seen from above at about 45 degrees (the top-down three-quarter view of an RPG: "
           "the ground contact is a round base, the upper surfaces are visible, NOT a flat front view), standing upright")


def plain_prompt(spec):
    return ("Hand-painted 2.5D game prop illustration of " + spec["subject"] + (", " + spec["shape"] if spec.get("shape") else "") + ", " + STYLE25 + ", one single isolated object centred in the picture "
            "with an empty margin all around it, flat even diffuse lighting. " + spec["base"] + ", no cast shadow, no ground, no text, no border. Transparent background.")


# the experiment's objects. target_h = the height of the sprite in GAME px (the player is 72): tall, not wide (rule 1); the model is told the shape, not the size
OBJECTS = {
    "haystack": dict(
        subject=("a hay rick: a tidy golden straw stack with a rounded body and a pointed thatched top"),
        shape="a fat rounded rick, clearly taller than it is wide, about three quarters as wide as it is tall",
        base="the straw ends in one clean straight flat bottom edge, no loose straw, no fallen straw, no mound",
        pivot_text="the exact centre of the bottom edge of the rick, where it touches the ground",
        target_h=112),
    "tree": dict(
        subject=("a single deciduous tree with a straight clean trunk and a tall oval dense green leafy crown"),
        shape="the whole tree clearly taller than it is wide, about half as wide as it is tall",
        base="the trunk ends in one clean flat base on the ground, no roots spreading out, no grass, no fallen leaves",
        pivot_text="the exact centre of the bottom of the trunk, where it touches the ground",
        target_h=240),
}


NATURAL = {                      # subject without a shape clause, target height in game px (player 72)
    "haystack": dict(subject="a hay rick: a tidy golden straw stack with a rounded body and a pointed thatched top", target_h=112),
    "hay_bales": dict(subject="a neat stack of rectangular straw bales tied with twine", target_h=60),
    "signpost": dict(subject="a wooden signpost: one straight wooden post with one blank wooden board nailed near its top", target_h=96),
    "signboard": dict(subject="a blank wooden signboard: a rectangular wooden board mounted on wooden posts", target_h=76),
    "notice_board": dict(subject="a roofed wooden notice board: a wooden frame with a small pitched roof and a blank pin board panel, on wooden posts", target_h=100),
    "woodpile": dict(subject="a tidy stack of split firewood logs, piled neatly with the cut ends of the logs facing the viewer", target_h=58),
    "log_pile": dict(subject="a pile of whole tree logs with their round cut ends facing the viewer", target_h=52),
}
_SHRUB_BASE = "the foliage reaches the ground in one clean rounded bottom edge, no trunk, no spreading branches, no fallen leaves, no grass"
_FLAT_BASE = "ends in one clean flat base on the ground, no grass, no mound, no fallen pieces"
OBJECTS.update({
    "bush": dict(subject="a rounded leafy garden bush: a dense mound of deep green and olive foliage",
                 shape="a tall rounded shrub, clearly taller than it is wide, about four fifths as wide as it is tall", base=_SHRUB_BASE,
                 pivot_text="", target_h=96),
    "bush_low": dict(subject="a small leafy shrub: a dense bundle of green foliage",
                     shape="a small upright shrub, clearly taller than it is wide, about three quarters as wide as it is tall", base=_SHRUB_BASE,
                     pivot_text="", target_h=56),
    "bush_dry": dict(subject="a dry dead shrub made of brown, rust and dull olive dry leaves",
                     shape="a tall rounded shrub, clearly taller than it is wide, about four fifths as wide as it is tall", base=_SHRUB_BASE,
                     pivot_text="", target_h=96),
    "hay_bales": dict(subject="a tall neat stack of three rectangular straw bales tied with twine, stacked on top of each other",
                      shape="a tall tidy stack, clearly taller than it is wide, about three quarters as wide as it is tall",
                      base="the lowest bale ends in one clean flat bottom edge, no loose straw, no fallen straw, no mound", pivot_text="", target_h=88),
    "signpost": dict(subject="a wooden signpost: one straight wooden post with one blank wooden board nailed near its top",
                     shape="tall and slim, much taller than wide", base="the post " + _FLAT_BASE + ", the board has no writing at all", pivot_text="", target_h=100),
    "signboard": dict(subject="a blank wooden signboard: a vertical rectangular wooden board mounted on one thick wooden post",
                      shape="a tall portrait board, clearly taller than it is wide", base="the post " + _FLAT_BASE + ", the board has no writing at all", pivot_text="", target_h=90),
    "notice_board": dict(subject="a roofed wooden notice board: a wooden frame with a small pitched roof and a blank pin board panel, on two wooden posts",
                         shape="tall, clearly taller than it is wide", base="the posts " + _FLAT_BASE + ", the board is blank, no writing, no papers", pivot_text="", target_h=104),
    "woodpile": dict(subject="a tidy stack of split firewood logs, piled neatly in a block with the cut ends of the logs facing the viewer",
                     shape="a tall block, clearly taller than it is wide, about four fifths as wide as it is tall",
                     base="the lowest logs end in one clean flat bottom edge, no loose logs, no bark pieces, no sawdust", pivot_text="", target_h=80),
    "log_pile": dict(subject="a pyramid pile of whole tree logs with their round cut ends facing the viewer",
                     shape="a tall pyramid, clearly taller than it is wide, about four fifths as wide as it is tall",
                     base="the lowest logs end in one clean flat bottom edge, no loose logs, no bark pieces, no sawdust", pivot_text="", target_h=76),
    "stump": dict(subject="a cut tree stump: a short thick tree trunk cut flat on top, showing its rings",
                  shape="a tall stump, taller than it is wide, about three quarters as wide as it is tall",
                  base="the stump " + _FLAT_BASE + ", no roots spreading out", pivot_text="", target_h=56),
})

for _k, _v in NATURAL.items():
    OBJECTS[_k] = dict(OBJECTS[_k], shape="", **_v)
for _k in ("signboard", "notice_board"):            # rolls 4 and 5 had round foot plates under the posts: say so for these two only
    OBJECTS[_k]["base"] = ("the wooden posts go straight into the ground and end in one clean flat cut, no base plates, no round discs, no feet, no stones at the posts, "
                           "no grass, no mound, the board has no writing and no papers")

# the forest sprites (client-only art of the "forest" map object, wave A of .claude/design/forest/DECISIONS.md D19): one OBJECTS entry per PROMPT, named <kind>_<A|B> (a
# kind's two prompts describe different crowns, three rolls of one prompt give one silhouette); same `plain` skeleton, no shape clause (D22), width only checked.
# target_h in game px (the player is 72, the shipped `tree` is 240).
_TREE_BASE = "the trunk ends in one clean flat base on the ground, no roots spreading out, no grass, no fallen leaves"
FOREST = {
    "oak_a": dict(subject="a single broadleaf oak forest tree with a short thick trunk and a wide, round, dense crown of green leaves that reaches low down",
                  base=_TREE_BASE, target_h=250),
    "oak_b": dict(subject=("a single broadleaf forest tree with a short thick trunk and a wide dense lopsided crown of green leaves, heavier on one side, "
                           "with one long low side branch reaching out sideways under a thick clump of leaves"),
                  base=_TREE_BASE, target_h=250),
    "fir_a": dict(subject=("a single spruce fir tree with a short trunk and layered tiers of drooping dark blue-green branches, "
                           "wide at the bottom and narrowing to a pointed top"),
                  base="the trunk ends in one clean flat base on the ground, no roots spreading out, no grass, no fallen needles", target_h=300),
    "fir_b": dict(subject=("a single tall narrow spruce tree with a short trunk, a slim column of layered tiers of drooping dark blue-green branches "
                           "and a broken, bare, jagged top"),
                  base="the trunk ends in one clean flat base on the ground, no roots spreading out, no grass, no fallen needles", target_h=300),
    "big_crown_a": dict(subject="an old broad tree with a thick gnarled trunk and a huge spreading dense crown of green leaves", base=_TREE_BASE, target_h=270),
    "big_crown_b": dict(subject=("an ancient tree with a very thick twisted trunk that forks low into heavy gnarled limbs, "
                                 "under a huge flat-topped umbrella-shaped dense crown of green leaves"),
                        base=_TREE_BASE, target_h=270),
    "great_oak": dict(subject=("a single huge ancient landmark broadleaf oak tree with a massive old gnarled trunk and a huge dense rounded crown of green leaves"),
                      base=_TREE_BASE, target_h=430),                 # the Great Oak of the Hearthfield map: about 6 heroes tall, one prompt
    # the owner rejected great_oak (A: "a scaled-up ordinary oak"): B and C ask for a sprawling old landmark with a low-splitting trunk and separate foliage masses
    "great_oak_b": dict(subject=("a single ancient massive oak tree, a landmark: a huge gnarled trunk that splits low into several thick twisting limbs, "
                                 "each limb holding a separate cloud-like mass of green leaves with gaps between the masses, "
                                 "an irregular asymmetric sprawling silhouette with some bare limbs visible"),
                        base=_TREE_BASE, target_h=430),
    "great_oak_c": dict(subject=("a single colossal ancient oak tree, a landmark: a gigantic knotted trunk with a hollow, splitting low into four or five heavy twisted limbs "
                                 "that reach out in different directions, some of them bare, others ending in separate round cloud-like clumps of dark green leaves "
                                 "with wide empty gaps between the clumps, a lopsided sprawling silhouette"),
                        base=_TREE_BASE, target_h=430),
    "forest_bush_a": dict(subject=("a wild thicket bush: a dense low tangled mass of dark green leaves and thin crossing branches, "
                                   "untrimmed, impenetrable undergrowth"),
                          base="the thicket reaches the ground in one clean ragged bottom edge, no trunk, no grass, no fallen leaves", target_h=85),
    "forest_bush_b": dict(subject=("a wild bramble thicket: a dense low tangled mass of dark green leaves and long thin arching thorny canes crossing each other, "
                                   "ragged and untrimmed, with a few dead twigs sticking out, impenetrable undergrowth"),
                          base="the thicket reaches the ground in one clean ragged bottom edge, no trunk, no grass, no fallen leaves", target_h=85),
    "fern": dict(subject="a clump of fern fronds fanning out from one point on the ground: long arching green fronds with many small leaflets",
                 base="all the fronds start from one single point at the bottom, no soil, no grass, no fallen leaves", target_h=50),
}
for _k, _v in FOREST.items():
    OBJECTS[_k] = dict(_v, shape="", pivot_text="")


# ----------------------------------------------------------------------------- the 8-way pipeline's parts
def pipeline():
    """(generators.base, generators.openai_edit, budget, keyer) of art/scripts/sprite_pipeline. It lives in the checkout that has the 8-way work; until
    the branches are merged the other worktrees find it through SPRITE_PIPELINE_SCRIPTS (the `art/scripts` dir that holds `sprite_pipeline/`)."""
    cands = [os.environ.get("SPRITE_PIPELINE_SCRIPTS"), HERE, r"C:\Projects\WebMmorpgGodot\art\scripts"]
    for c in cands:
        if c and os.path.exists(os.path.join(c, "sprite_pipeline", "__init__.py")):
            if c not in sys.path:
                sys.path.append(c)
            from sprite_pipeline import budget, keyer
            from sprite_pipeline.generators import base, openai_edit
            return base, openai_edit, budget, keyer
    raise SystemExit("sprite_pipeline not found: set SPRITE_PIPELINE_SCRIPTS to the art/scripts dir that holds it")


# ----------------------------------------------------------------------------- the no-guide generator
def generate_plain(prompt, size, quality, background="transparent"):
    """One /v1/images/generations call (no reference picture) with the pipeline's retry / key masking. -> GenResult. The key is read from OPENAI_API_KEY at call time and
    never stored, printed or logged."""
    import base64
    import time
    import requests
    base, oe, _bud, _keyer = pipeline()
    key = os.environ.get("OPENAI_API_KEY", "")
    if not key:
        raise base.GenerationError("OPENAI_API_KEY is not set in this process's environment")
    body = {"model": base.DEFAULT_MODEL, "prompt": prompt, "size": size, "quality": quality, "n": 1, "background": background, "output_format": "png"}
    url = oe.API_BASE + "/images/generations"
    t0, err = time.time(), ""
    for attempt in range(4):
        pause = 8.0
        try:
            r = requests.post(url, json=body, headers={"Authorization": "Bearer " + key}, timeout=600)
        except Exception as e:                                                     # noqa: only the type of a network error is kept
            err = type(e).__name__
        else:
            if r.status_code == 200:
                j = r.json()
                png = base64.b64decode(j["data"][0]["b64_json"])
                meta = {k: v for k, v in j.items() if k != "data"}
                return base.GenResult(png=png, response=meta, usage=j.get("usage"), seconds=round(time.time() - t0, 1), attempts=attempt + 1)
            err = "%d %s" % (r.status_code, oe.scrub(r.text, key)[:400].replace("\n", " "))
            if r.status_code not in oe.RETRY_STATUS:
                raise base.Refused(err)
            if r.status_code == 429:
                pause = oe.wait_time(r.text, attempt)
        if attempt < 3:
            time.sleep(pause)
    raise base.GenerationError("failed after 4 attempts: " + err)


# ----------------------------------------------------------------------------- the guide
# the guide kinds: what is drawn at the zero point and how the prompt names it. E = the 3 rays of a 3D editor's origin (the user's brief); the others isolate WHY the
# model puts the foot of the object below the point with E (the first rolls: 10-14 % of the object's height below): the blue ray toward the viewer, the rays at all,
# a ground line, a ground ellipse.
RAYS_XY = {"x": ((1.0, 0.0), (235, 45, 45)), "y": ((0.0, -1.0), (45, 215, 60))}
GUIDES = {
    "E": dict(rays=RAYS, ellipse=False, line=False,
              text="the origin gizmo of a 3D editor: three rays meeting at one point (red to the right, green straight up, blue toward the viewer) and a white dot where they meet"),
    "zback": dict(rays={**RAYS_XY, "z": ((0.62, -0.60), (50, 90, 240))}, ellipse=False, line=False,
                  text="the origin gizmo of a 3D editor: three rays meeting at one point (red to the right, green straight up, blue pointing away from the viewer, up and to the right) "
                       "and a white dot where they meet"),
    "xy": dict(rays=RAYS_XY, ellipse=False, line=False, text="two rays meeting at one point (red to the right, green straight up) and a white dot where they meet"),
    "dot": dict(rays={}, ellipse=False, line=False, text="one single white dot"),
    "line": dict(rays={}, ellipse=False, line=True,
                 text="a thin white horizontal ground line across the whole picture with a white dot on it"),
    "self": dict(rays={}, ellipse=False, line=False, blank=True,
                 text="a blank flat magenta canvas"),
    "block": dict(rays={}, ellipse=False, line=False, block=True,
                  text="a rough flat grey blockout silhouette of the object (its position, size and proportions) with a white dot at the very bottom centre of the silhouette"),
    "disc": dict(rays=RAYS, ellipse=True, line=False,
                 text="the origin gizmo of a 3D editor: three rays meeting at one point (red to the right, green straight up, blue toward the viewer) and a white dot where they meet, "
                      "inside a thin flat white ellipse lying on the ground around that point"),
}


BLOCKOUT_GREY = (150, 150, 150)


def draw_blockout(d, sprite, ox, oy):
    """A rough grey silhouette of the object standing with its bottom centre at (ox, oy): where it is, how big and how wide. Experiment kind `block`."""
    g = BLOCKOUT_GREY
    if sprite == "tree":
        d.rectangle((ox - 26, oy - 190, ox + 26, oy), fill=g)                       # the trunk
        d.ellipse((ox - 150, oy - 190 - 470, ox + 150, oy - 120), fill=g)             # the tall oval crown
    else:                                                                           # haystack: a dome with a pointed top
        d.ellipse((ox - 190, oy - 560, ox + 190, oy + 1), fill=g)
        d.polygon([(ox - 120, oy - 380), (ox, oy - 760), (ox + 120, oy - 380)], fill=g)
        d.rectangle((ox - 190, oy - 40, ox + 190, oy), fill=g)


def build_guide(kind="E", origin_y=0.80, sprite=None):
    """(PIL RGB guide, dict(pivot=(x, y) canvas px)): flat magenta + what GUIDES[kind] draws at the zero point (the middle, origin_y of the height from the top)."""
    g = GUIDES[kind]
    img = Image.new("RGB", (CANVAS, CANVAS), MAGENTA)
    d = ImageDraw.Draw(img)
    ox, oy = CANVAS // 2, int(CANVAS * origin_y)
    if g["line"]:
        d.line((0, oy, CANVAS, oy), fill=(255, 255, 255), width=6)
    if g["ellipse"]:
        d.ellipse((ox - 150, oy - 48, ox + 150, oy + 48), outline=(255, 255, 255), width=6)
    if g.get("block"):
        draw_blockout(d, sprite, ox, oy)
    for _name, ((dx, dy), colour) in g["rays"].items():
        ex, ey = ox + dx * RAY_LEN, oy + dy * RAY_LEN
        d.line((ox, oy, ex, ey), fill=colour, width=RAY_W)
        d.ellipse((ex - 14, ey - 14, ex + 14, ey + 14), fill=colour)             # the tip of the ray
    d.ellipse((ox - 13, oy - 13, ox + 13, oy + 13), fill=(255, 255, 255))         # the origin
    return img, dict(pivot=(ox, oy))


POINT = {
    1: ("That point is the PIVOT of the object: the object stands on the ground with the middle of its base exactly on that point, its vertical axis along the green "
        "ray, and nothing of the object hangs below that point. "),
    # wording 2 (after the first rolls put the foot 12-14 % of the object's height BELOW the point): the dot is the lowest point of the object, nothing is below it
    2: ("The white dot is the exact spot where the object touches the ground: the very LOWEST point of the whole object (the bottom of its trunk or the bottom edge of "
        "its base) is exactly at the dot, centred on it, and its vertical axis runs straight up from the dot. The whole object is ABOVE the dot: nothing of it is below "
        "the dot or in front of it. "),
}


def prompt_for(spec, wording=1, kind="E"):
    if GUIDES[kind].get("blank"):                                                   # the model marks the pivot ON ITS OWN drawing; we read the mark
        return (
            "Image 1 is a blank flat magenta canvas. Paint on it ONE hand-painted game prop illustration of " + spec["subject"] + ", " + spec["shape"] + ", " + STYLE +
            ", one single isolated object, centred, flat even diffuse lighting. " + spec["base"] + ", no cast shadow, no ground, no text, no border. "
            "Then mark the PIVOT of the object: draw ONE small solid pure cyan (0, 255, 255) dot, about 24 pixels wide, exactly on " + spec["pivot_text"] + ". "
            "The dot is the only cyan thing in the picture. Keep the background one flat magenta (255, 0, 255) everywhere.")
    if GUIDES[kind].get("block"):
        return (
            "Image 1 is a layout guide on a flat magenta background. It shows " + GUIDES[kind]["text"] + ". Paint over it: replace the grey blockout with ONE hand-painted "
            "game prop illustration of " + spec["subject"] + ", " + spec["shape"] + ", " + STYLE + ", one single isolated object, flat even diffuse lighting. " + spec["base"] +
            ", no cast shadow, no ground, no text, no border. The painted object takes exactly the place, the size and the proportions of the grey blockout: its very bottom is "
            "exactly at the white dot, its top where the blockout's top is, its width the blockout's width. Keep the background one flat magenta (255, 0, 255) everywhere. "
            "The result must contain no grey blockout and no white dot.")
    return (
        "Image 1 is a layout guide on a flat magenta background. It shows " + GUIDES[kind]["text"] + ". " + POINT[wording] + "The whole object fits inside the "
        "picture with a margin all around. "
        "Replace the guide with ONE hand-painted game prop illustration of " + spec["subject"] + ", " + spec["shape"] + ", " + STYLE + ", one single isolated object, "
        "flat even diffuse lighting. " + spec["base"] + ", no cast shadow, no ground, no text, no border. "
        "Keep the background one flat magenta (255, 0, 255) everywhere. The result must contain none of the guide marks: no rays, no dot, no line, no ellipse, "
        "no red, green, blue or white marks.")


# ----------------------------------------------------------------------------- roll
def kind_of(label):
    """`bush_low_plain_r2` -> plain (the guide kind), the label is <sprite id>_<kind>_r<n> and a sprite id may hold underscores."""
    return label.rsplit("_", 2)[1]


def sprite_of(label):
    """`bush_low_plain_r2` -> bush_low"""
    return label.rsplit("_", 2)[0]


def paths(sprite):
    d = os.path.join(OUT, sprite)
    return d, os.path.join(d, "cut"), os.path.join(d, "sprites")


def cmd_roll(a):
    spec = OBJECTS[a.sprite]
    base, openai_edit, bud, _keyer = pipeline()
    d, _cut, _sp = paths(a.sprite)
    os.makedirs(d, exist_ok=True)
    if a.kind == "plain":
        return roll_plain(a, spec, base, bud, d)
    guide, gi = build_guide(a.kind, a.origin_y, a.sprite)
    gbuf = io.BytesIO()
    guide.save(gbuf, "PNG")
    kind = (a.kind if a.wording == 1 else f"{a.kind}{a.wording}") + ("" if a.origin_y == 0.80 else f"y{round(a.origin_y * 100)}")             # the label kind: E = the 3 rays wording 1, E2 = wording 2, xy2 = two rays wording 2 ...
    guide_path = os.path.join(d, f"guide_{kind}.png")
    guide.save(guide_path)
    with open(os.path.join(d, f"guide_{kind}.json"), "w", encoding="utf-8") as f:
        json.dump(dict(pivot=gi["pivot"], canvas=CANVAS, sprite=a.sprite), f)
    prompt = prompt_for(spec, a.wording, a.kind)
    est = bud.estimate_cost(prompt, 1, a.quality)
    print(f"{a.sprite}: guide {guide_path}; zero point {gi['pivot']} canvas px; estimate ${est['usd']} per call x {a.n}")
    print("PROMPT:\n" + prompt)
    if a.dry_run:
        print("dry run: nothing was called")
        return
    budget = bud.Budget(LEDGER, a.budget_usd)
    gen = openai_edit.OpenAIEditGenerator()
    first = len([f for f in os.listdir(d) if f.startswith(f"{a.sprite}_{kind}_r") and f.endswith(".png")]) + 1
    for i in range(first, first + a.n):
        label = f"{a.sprite}_{kind}_r{i}"
        reserved = budget.reserve(est["usd"])
        try:
            res = gen.generate(base.GenRequest(label=label, prompt=prompt, refs=[(f"guide_{kind}.png", gbuf.getvalue())], size=f"{CANVAS}x{CANVAS}", quality=a.quality))
        except Exception:
            budget.settle(reserved)
            raise
        cost = bud.cost_from_usage(res.usage) or est["usd"]
        with open(os.path.join(d, label + ".png"), "wb") as f:
            f.write(res.png)
        with open(os.path.join(d, label + ".prompt.txt"), "w", encoding="utf-8") as f:
            f.write(prompt + "\n")
        with open(os.path.join(d, label + ".response.json"), "w", encoding="utf-8") as f:
            json.dump(dict(response=res.response, usage=res.usage, seconds=res.seconds, attempts=res.attempts), f, indent=1)
        budget.settle(reserved, dict(label=label, sprite=a.sprite, guide=kind, model=base.DEFAULT_MODEL, quality=a.quality, size=f"{CANVAS}x{CANVAS}",
                                     est_cost_usd=cost, seconds=res.seconds, usage=res.usage, time=dl.now()))
        print(f"{label}: ${cost} in {res.seconds}s (total spent ${budget.spent()} of ${a.budget_usd})")


def roll_plain(a, spec, base, bud, d):
    """kind plain: no guide, a transparent background, the prompt alone (see plain_prompt)."""
    prompt = plain_prompt(spec)
    est = bud.estimate_cost(prompt, 0, a.quality)
    print(f"{a.sprite} plain (no guide, transparent): estimate ${est['usd']} per call x {a.n}")
    print("PROMPT:\n" + prompt)
    if a.dry_run:
        print("dry run: nothing was called")
        return
    budget = bud.Budget(LEDGER, a.budget_usd)
    first = len([f for f in os.listdir(d) if f.startswith(f"{a.sprite}_plain_r") and f.endswith(".png")]) + 1
    for i in range(first, first + a.n):
        label = f"{a.sprite}_plain_r{i}"
        reserved = budget.reserve(est["usd"])
        try:
            res = generate_plain(prompt, f"{CANVAS}x{CANVAS}", a.quality)
        except Exception:
            budget.settle(reserved)
            raise
        cost = bud.cost_from_usage(res.usage) or est["usd"]
        with open(os.path.join(d, label + ".png"), "wb") as f:
            f.write(res.png)
        with open(os.path.join(d, label + ".prompt.txt"), "w", encoding="utf-8") as f:
            f.write(prompt + "\n")
        with open(os.path.join(d, label + ".response.json"), "w", encoding="utf-8") as f:
            json.dump(dict(response=res.response, usage=res.usage, seconds=res.seconds, attempts=res.attempts), f, indent=1)
        budget.settle(reserved, dict(label=label, sprite=a.sprite, guide="plain", model=base.DEFAULT_MODEL, quality=a.quality, size=f"{CANVAS}x{CANVAS}",
                                     est_cost_usd=cost, seconds=res.seconds, usage=res.usage, time=dl.now()))
        print(f"{label}: ${cost} in {res.seconds}s (total spent ${budget.spent()} of ${a.budget_usd})")


# ----------------------------------------------------------------------------- process
def labels_of(sprite, guide=None):
    d, _c, _s = paths(sprite)
    out = sorted(f[:-4] for f in os.listdir(d) if f.startswith(sprite + "_") and "_r" in f and f.endswith(".png") and "prompt" not in f)
    return [l for l in out if guide is None or kind_of(l) == guide]


def gizmo_leak(rgba):
    """Boolean mask of the pixels that look like a copied gizmo: pure-ish red / green / blue, and the old experiments' cyan."""
    r, g, b, al = (rgba[..., i].astype(float) for i in range(4))
    solid = al > 20
    red = (r > 200) & (g < 70) & (b < 70)
    green = (g > 190) & (r < 90) & (b < 110)
    blue = (b > 200) & (r < 100) & (g < 130)
    cyan = (g > 150) & (b > 150) & (r < 120)
    white = (r > 246) & (g > 246) & (b > 246)
    return solid & (red | green | blue | cyan | white)


def read_and_remove_marker(rgba):
    """The pivot the model marked on its own drawing: the biggest pure-cyan blob (its centroid is the pivot, raw px) and the picture with the dot painted out (colour of the
    nearest object pixel, alpha from the rows left and right of the dot: a flat foot stays flat). -> (rgba, (x, y)) or (rgba, None)."""
    r, g, b, al = (rgba[..., i] for i in range(4))
    cyan = (al > 100) & (g > 200) & (b > 200) & (r < 90)
    lab, n = ndimage.label(cyan)
    if n == 0:
        return rgba, None
    sizes = np.asarray(ndimage.sum(cyan, lab, range(1, n + 1)))
    if sizes.max() < 60:
        return rgba, None
    mask = lab == (int(np.argmax(sizes)) + 1)
    ys, xs = np.nonzero(mask)
    cx, cy = float(xs.mean()), float(ys.mean())
    m = ndimage.binary_dilation(mask, iterations=3)
    out = rgba.copy()
    src = (al > 200) & ~m & ~((g > 180) & (b > 180) & (r < 120))                  # object pixels that are not the dot
    idx = ndimage.distance_transform_edt(~src, return_distances=False, return_indices=True)
    for c in range(3):
        out[..., c] = np.where(m, rgba[..., c][idx[0], idx[1]], rgba[..., c])
    y0, y1, x0, x1 = ys.min() - 4, ys.max() + 5, xs.min() - 4, xs.max() + 5
    side = 9
    for y in range(max(0, y0), min(rgba.shape[0], y1)):
        left = rgba[y, max(0, x0 - side):max(1, x0 - 1), 3].mean() if x0 > 1 else 0
        right = rgba[y, min(rgba.shape[1] - 1, x1 + 1):min(rgba.shape[1], x1 + side), 3].mean()
        row_alpha = 255.0 if (left > 200 and right > 200) else 0.0
        out[y, max(0, x0):min(rgba.shape[1], x1), 3] = np.where(m[y, max(0, x0):min(rgba.shape[1], x1)], row_alpha, out[y, max(0, x0):min(rgba.shape[1], x1), 3])
    return out, (cx, cy)


def process_one(sprite, label):
    spec = OBJECTS[sprite]
    _base, _oe, _bud, keyer = pipeline()
    d, cut_dir, sp_dir = paths(sprite)
    os.makedirs(cut_dir, exist_ok=True)
    os.makedirs(sp_dir, exist_ok=True)
    plain = kind_of(label).startswith("plain")
    if plain:                                                                  # no guide: the picture has its own alpha, the pivot comes from the weight scan below
        raw = Image.open(os.path.join(d, label + ".png")).convert("RGBA")
        gj, ratio, px, py, spread = {}, 1.0, 0.0, 0.0, 0.0
        rgba = np.asarray(raw).astype(np.float32)
    else:
        gj = json.load(open(os.path.join(d, f"guide_{kind_of(label)}.json"), encoding="utf-8"))
        raw = Image.open(os.path.join(d, label + ".png")).convert("RGB")
        ratio = raw.width / gj.get("canvas", CANVAS)
        px, py = gj["pivot"][0] * ratio, gj["pivot"][1] * ratio                # the zero point in raw px
        rgba, _bg, spread = keyer.cut_key(np.asarray(raw), key=MAGENTA)
    marker = None
    if kind_of(label).startswith("self"):                                 # the model drew the pivot dot on its object: read it, then paint it out
        rgba, marker = read_and_remove_marker(rgba)
        if marker is None:
            return dict(label=label, verdict="FAIL", error="no cyan pivot marker found")
        px, py = marker
    leak_mask = gizmo_leak(rgba)
    leak = int(leak_mask.sum())
    rgba[leak_mask, 3] = 0
    a01 = rgba[..., 3] / 255.0
    lab, n = ndimage.label(a01 > 0.5)
    if n > 1:                                                                  # keep the main body and every piece that is at least 4 % of it
        sizes = np.asarray(ndimage.sum(a01 > 0.5, lab, range(1, n + 1)))
        keep = [i + 1 for i, s in enumerate(sizes) if s >= 0.04 * sizes.max()]
        rgba[~np.isin(lab, keep), 3] = 0
        a01 = rgba[..., 3] / 255.0
    ys, xs = np.nonzero(a01 > 0.5)
    if len(xs) == 0:
        return dict(label=label, verdict="FAIL", error="nothing left after the key cut")
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
    target_h = spec["target_h"]
    k = (y1 - y0) / target_h                                                   # raw px per game px: the object is FITTED to the type's height
    obj_w, obj_h = (x1 - x0) / k, float(target_h)
    band = max(6, int((y1 - y0) * 0.04))
    foot = np.nonzero(a01[y1 - band:y1] > 0.5)
    foot_x = float(foot[1].mean())
    foot_dx, foot_dy = float((foot_x - px) / k), float((y1 - py) / k)          # the measured foot (bottom of the object) against the zero point, game px
    margins = (x0 / raw.width, y0 / raw.height, 1 - x1 / raw.width, 1 - y1 / raw.height)
    cut_img = Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), "RGBA")
    cut_img.save(os.path.join(cut_dir, label + ".png"))
    crop = cut_img.crop((x0, y0, x1, y1))
    sprite = dl.downscale(crop, (max(1, round(obj_w)), max(1, round(obj_h))))
    sprite = dl.bleed_transparent(sprite)
    sx, sy = sprite.width / max(1e-6, obj_w), sprite.height / max(1e-6, obj_h)  # the rounding of the reduced size
    pivot = (float((px - x0) / k * sx), float((py - y0) / k * sy))             # the zero point in sprite px from its top-left: THE pivot
    foot_pivot = (float((foot_x - x0) / k * sx), float(sprite.height))         # the measured foot (bottom centre of the foot band), for comparison
    if plain:                                                                  # the weight scan on the SHIPPED sprite (game px: the 45 degrees and the 10 px are meant in them)
        scan = dl.find_pivot(np.asarray(sprite)[..., 3] / 255.0)
        pivot = (scan["x"], scan["y"])
        low = np.nonzero(np.asarray(sprite)[-3:, :, 3] > 127)[1]
        foot_pivot = (float(low.mean()) if len(low) else sprite.width / 2.0, float(sprite.height))
        foot_dx, foot_dy = float(scan["x"] - foot_pivot[0]), float(sprite.height - scan["y"])
    sprite.save(os.path.join(sp_dir, label + ".png"))
    gp = dl.base_flare(np.asarray(sprite)[..., 3] / 255.0)
    checks = []

    def chk(name, value, ok, warn=None):
        checks.append(dict(check=name, value=value, status="PASS" if ok else ("WARN" if warn else "FAIL")))

    chk("width_le_120pct_of_height", f"{obj_w:.0f} x {obj_h:.0f} (w/h {obj_w / obj_h:.2f})", obj_w <= 1.2 * obj_h)
    if plain:                                                                  # the pivot IS the scan's: report how far above the lowest pixel it sits (the base's half depth)
        chk("pivot_above_bottom", f"{foot_dy:.1f} px = {foot_dy / obj_w:.0%} of the width (the base's half depth)", 0 <= foot_dy <= 0.6 * obj_w, warn=foot_dy <= 0.8 * obj_w)
    else:
        chk("foot_on_zero_dx", f"{foot_dx:+.1f} px = {abs(foot_dx) / obj_w:.1%} of the width", abs(foot_dx) <= 0.04 * obj_w, warn=abs(foot_dx) <= 0.10 * obj_w)
        chk("foot_on_zero_dy", f"{foot_dy:+.1f} px = {abs(foot_dy) / obj_h:.1%} of the height", abs(foot_dy) <= 0.02 * obj_h, warn=abs(foot_dy) <= 0.05 * obj_h)
    chk("inside_picture", f"margins L{margins[0]:.0%} T{margins[1]:.0%} R{margins[2]:.0%} B{margins[3]:.0%}", min(margins) >= 0.02)
    chk("gizmo_leak", f"{leak} px", leak <= 50, warn=leak <= 400)
    chk("ground_patch", f"{gp['rate']:.2f}", gp["rate"] <= 1.8, warn=gp["rate"] <= 2.5)
    verdict = "FAIL" if any(c["status"] == "FAIL" for c in checks) else ("WARN" if any(c["status"] == "WARN" for c in checks) else "PASS")
    meta = dict(label=label, verdict=verdict, size=list(sprite.size), pivot=[round(pivot[0], 1), round(pivot[1], 1)], foot_pivot=[round(foot_pivot[0], 1), round(foot_pivot[1], 1)],
                obj_game=[round(obj_w, 1), round(obj_h, 1)], in_players=round(obj_h / PLAYER_H, 2), foot_offset_game=[round(foot_dx, 1), round(foot_dy, 1)],
                drawn_h_of_picture=round((y1 - y0) / raw.height, 2), leak_px=leak, key_spread=round(spread, 1), checks=checks)
    with open(os.path.join(sp_dir, label + ".json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    return meta


def cmd_process(a):
    for label in labels_of(a.sprite, a.guide):
        m = process_one(a.sprite, label)
        print(f"{label:16s} {m['verdict']}  size {m.get('size')} pivot {m.get('pivot')}  {m.get('in_players')} players tall  foot offset {m.get('foot_offset_game')}  " +
              ", ".join(f"{c['check']}={c['value']} {c['status']}" for c in m.get("checks", []) if c["status"] != "PASS"))


# ----------------------------------------------------------------------------- the sheet
def scene_pivot(items, ground, size, origin=(200, 160)):
    """A ground window; items = [(PIL RGBA, pivot x in the sprite, pivot y in the sprite, window x of the pivot, foot x in the sprite or None)] on ONE foot line.
    The first item is the player (no dots); the others get a red dot on their pivot and a yellow one on their measured foot."""
    W, H = size
    canvas = ds.ground_world(ground).crop((origin[0], origin[1], origin[0] + W, origin[1] + H)).convert("RGBA")
    foot = H - 16
    for im, pvx, pvy, wx, _fx in items:
        ds.blob_shadow(canvas, wx, foot, im.width)
    for im, pvx, pvy, wx, _fx in items:
        canvas.alpha_composite(im.convert("RGBA"), (int(round(wx - pvx)), int(round(foot - pvy))))
    dr = ImageDraw.Draw(canvas)
    for im, pvx, pvy, wx, fx in items[1:]:
        if fx is not None:
            dr.ellipse((wx - pvx + fx - 2, foot - pvy + im.height - 2, wx - pvx + fx + 2, foot - pvy + im.height + 2), fill=(255, 220, 0, 255))
        dr.ellipse((wx - 2, foot - 2, wx + 2, foot + 2), fill=(255, 0, 0, 255))
    return canvas.convert("RGB")


def cmd_sheet(a):
    d, cut_dir, sp_dir = paths(a.sprite)
    pl = Image.open(ds.PLAYER).convert("RGBA")
    rows = []
    for label in labels_of(a.sprite, a.guide):
        mp = os.path.join(sp_dir, label + ".json")
        if not os.path.exists(mp):
            continue
        meta = json.load(open(mp, encoding="utf-8"))
        sp = Image.open(os.path.join(sp_dir, label + ".png")).convert("RGBA")
        gp_ = os.path.join(d, f"guide_{kind_of(label)}.png")
        guide = Image.open(gp_).convert("RGB").resize((300, 300), Image.LANCZOS) if os.path.exists(gp_) else Image.new("RGB", (300, 300), (50, 50, 56))
        rr = Image.open(os.path.join(d, label + ".png")).convert("RGBA")
        rb = Image.new("RGBA", rr.size, (190, 40, 170, 255))
        rb.alpha_composite(rr)
        raw = rb.convert("RGB").resize((300, 300), Image.LANCZOS)
        cut = Image.open(os.path.join(cut_dir, label + ".png")).convert("RGBA")
        bg = Image.new("RGBA", cut.size, (190, 40, 170, 255))
        bg.alpha_composite(cut)
        cutv = bg.convert("RGB").resize((300, 300), Image.LANCZOS)
        pvx, pvy = meta["pivot"]
        W = max(260, int(pl.width + sp.width + 150))
        H = max(120, int(sp.height + 40))
        items = [(pl, pl.width / 2, pl.height, 40 + pl.width / 2, None), (sp, pvx, pvy, 40 + pl.width + 40 + sp.width / 2, meta["foot_pivot"][0])]
        win = scene_pivot(items, "meadow", (W, H))
        bad = [f"{c['check']} {c['status']}" for c in meta["checks"] if c["status"] != "PASS"]
        rows.append([ds.labelled(guide, f"{label} guide"), ds.labelled(raw, f"{label} raw (OpenAI)"), ds.labelled(cutv, "cut-out on magenta"),
                     ds.labelled(win, f"1x, 72 px player; red = pivot (zero point), yellow = measured foot | {meta['verdict']} {meta['size']}"),
                     ds.labelled(ds.nearest(win, 2), "2x" + ("  [" + ", ".join(bad) + "]" if bad else ""))])
    ds.stack(rows, title=f"{a.sprite}: OpenAI + the 3-ray zero point").save(a.out)
    print("sheet", a.out)


# ----------------------------------------------------------------------------- accept
def cmd_accept(a):
    """Take a processed roll as THE sprite of a type of types.json (sprite.source "openai"): raw -> masters/, cut-out -> cutouts/, the sprite -> sprites/, and a
    manifest entry with the prompt, the cost and THE PIVOT (the zero point of the guide, px from the sprite's top-left)."""
    import hashlib
    import shutil
    import decor_validate as dv
    sprite_key = sprite_of(a.label)
    sid = a.as_id or sprite_key
    d, cut_dir, sp_dir = paths(sprite_key)
    spec = dl.sprite_specs(dl.load_types())[sid]
    if spec["source"] != "openai":
        raise SystemExit(f"{sid}: types.json says sprite.source {spec['source']!r}, not 'openai'")
    meta = json.load(open(os.path.join(sp_dir, a.label + ".json"), encoding="utf-8"))
    sp = Image.open(os.path.join(sp_dir, a.label + ".png")).convert("RGBA")
    if list(sp.size) != list(spec["box"]):
        raise SystemExit(f"{sid}: the sprite is {sp.size[0]}x{sp.size[1]} but types.json has box {spec['box']}: set the box to the sprite's size")
    raw_src = os.path.join(d, a.label + ".png")
    for dd in (dl.MASTERS, dl.CUTOUTS, dl.SPRITES):
        os.makedirs(dd, exist_ok=True)
    shutil.copyfile(raw_src, os.path.join(dl.MASTERS, sid + ".png"))
    shutil.copyfile(os.path.join(cut_dir, a.label + ".png"), os.path.join(dl.CUTOUTS, sid + ".png"))
    out_sprite = os.path.join(dl.SPRITES, sid + ".png")
    sp.save(out_sprite)
    v = dv.validate_sprite(sp, spec)
    prompt = open(os.path.join(d, a.label + ".prompt.txt"), encoding="utf-8").read().strip()
    ledger = [e for e in (json.loads(line) for line in open(LEDGER, encoding="utf-8") if line.strip()) if e.get("label") == a.label]
    manifest = json.load(open(dl.MANIFEST, encoding="utf-8"))
    hand = spec.get("pivot")                                                    # a hand-set pivot of the type's row (types.json sprite.pivot + pivot_note) wins over the scan's
    pivot = list(hand) if hand else meta["pivot"]
    entry = dict(
        type=spec["type"], kind=spec["kind"], source="openai", master=dl.rel(os.path.join(dl.MASTERS, sid + ".png")), cutout=dl.rel(os.path.join(dl.CUTOUTS, sid + ".png")),
        sprite=dl.rel(out_sprite), roll_id=a.label, model=ledger[-1]["model"] if ledger else None, quality=ledger[-1]["quality"] if ledger else None,
        cost_usd=ledger[-1]["est_cost_usd"] if ledger else None, prompt=prompt, prompt_sha=hashlib.sha1(prompt.encode("utf-8")).hexdigest()[:10],
        guide=("no guide, a transparent background; the pivot comes from the weight scan of the silhouette (decor_lib.find_pivot)" if kind_of(a.label).startswith("plain") else
               "the model draws a small pure cyan dot on the pivot of its own object (a blank magenta canvas is sent), the dot is read and painted out: pivot = the dot"
               if kind_of(a.label).startswith("self") else f"guide kind {kind_of(a.label)} of decor_openai.py: the pivot = the guide's zero point"),
        raw_sha=dl.sha1_file(raw_src), sprite_sha=dl.sha1_file(out_sprite), size=list(sp.size), box=list(spec["box"]), scale=spec["scale"], stretch=1,
        pivot=pivot, pivot_source="hand" if hand else "scan", foot_pivot=meta["foot_pivot"], foot_offset_game=meta["foot_offset_game"],
        base_colour=dl.base_colour_hex(sp), validator=dv.manifest_row(v), approval=a.note, approved_by=a.by, approved_on=dl.now()[:10])
    if hand:
        entry["pivot_scan"] = meta["pivot"]                                    # what the weight scan said, kept next to the hand-set value
        entry["pivot_note"] = spec.get("pivot_note")
    manifest["sprites"][sid] = entry
    with open(dl.MANIFEST, "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, indent=1, ensure_ascii=True)
        f.write("\n")
    print(f"accepted {a.label} as {sid}: {sp.size[0]}x{sp.size[1]} pivot {pivot}" + (f" (hand-set; the scan said {meta['pivot']})" if hand else "") +
          f" base {dl.base_colour_hex(sp)} validator {v['verdict']}" + "".join(f"\n  OVERRIDE {c}: {o['was']} {o['measured']} - {o['reason']}" for c, o in dv.manifest_row(v).get("overridden", {}).items()))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="mode", required=True)
    r = sub.add_parser("roll")
    r.add_argument("--sprite", required=True, choices=sorted(OBJECTS))
    r.add_argument("--n", type=int, default=1)
    r.add_argument("--kind", default="E", choices=sorted(GUIDES) + ["plain"], help="what is drawn at the zero point (E = the 3 rays of a 3D editor)")
    r.add_argument("--origin-y", type=float, default=0.80, help="the zero point's height from the TOP as a share of the picture (0.80 = 20 %% above the bottom edge)")
    r.add_argument("--wording", type=int, default=1, choices=sorted(POINT), help="how the prompt explains the zero point (1 = the pivot, 2 = the lowest point of the object)")
    r.add_argument("--quality", default="low")
    r.add_argument("--budget-usd", type=float, default=1.5)
    r.add_argument("--dry-run", action="store_true")
    p = sub.add_parser("process")
    p.add_argument("--sprite", required=True, choices=sorted(OBJECTS))
    p.add_argument("--guide", default=None, help="only the labels of this guide kind (E = the 3 rays); default: every roll incl. the first experiments")
    s = sub.add_parser("sheet")
    s.add_argument("--sprite", required=True, choices=sorted(OBJECTS))
    s.add_argument("--guide", default=None)
    s.add_argument("--out", required=True)
    c = sub.add_parser("accept")
    c.add_argument("--label", required=True, help="a processed roll, e.g. tree_E2_r1")
    c.add_argument("--as", dest="as_id", default=None, help="the type of types.json (default: the part of the label before the first _)")
    c.add_argument("--note", default="")
    c.add_argument("--by", default="lead pick (validator + eye); the user said to finish the OpenAI experiment as it is (D19)")
    a = ap.parse_args()
    {"roll": cmd_roll, "process": cmd_process, "sheet": cmd_sheet, "accept": cmd_accept}[a.mode](a)


if __name__ == "__main__":
    main()
