"""Generate raw item-icon paintings for a batch of items using the shared
item-icon style (separate from the NPC character pipeline in
gen_npc_batch.py, but same overall shape: STYLE_PREFIX + per-item subject,
and matched to the same painted-concept-art rendering style).

This only produces the raw painted generation in art/images/. Run
finalize_item_asset.py afterward (per slug, or --all) to cut out the
background (skipped automatically if already transparent, e.g. via the
OpenAI API path), trim/scale to icon size, derive the outline sprite, and
drop the three final files into art/assets/items/.

Edit BATCH below for each new batch, then run:
    C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe art\\scripts\\gen_item_batch.py
"""
import random
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

STYLE_PREFIX = ("digital painting, fantasy game item concept art, semi-realistic painted shading, "
                "even flat studio lighting, no glow, no light haze, no rim light, no aura, "
                "visible brushwork, painterly texture, clean linework, saturated colors, "
                "isolated object on transparent background, no border, no frame, no text")
STYLE_SUFFIX = "painted illustration, video game concept art, single object centered"
BASE_NEG = ("3D render, CGI, octane render, unreal engine, ray tracing, subsurface scattering, "
            "Pixar, photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, "
            "woodcut, engraving, cross-hatching, comic panel, border, text, watermark, "
            "low quality, bad anatomy, glow, halo, rim light, outer glow, aura, backlight, "
            "vignette, character, person, human, hands, body, creature, multiple objects, "
            "background scenery, props")


# Every currently-reachable Item (TemplateId 1-16 -- the starter_village-active roster; the rest of the
# Items table is archived-location leftovers, see the orphan-items investigation).
BATCH = [
    ("healthpotion", 1,
     "a corked glass vial filled with murky deep-red liquid, faint herbal wisps of steam, "
     "worn cork stopper, three-quarter angled view"),
    ("shortsword", 2,
     "a simple plain infantry shortsword, unadorned straight blade, basic leather-wrapped grip, "
     "laid at a three-quarter diagonal angle"),
    ("leatherarmor", 3,
     "a worn tanned-leather chest piece armor, reinforced stitched seams, buckled straps, "
     "displayed at a three-quarter angle"),
    ("rustydagger", 4,
     "a small rusted dagger with reddish rust patches on the blade, worn wooden handle, "
     "three-quarter angled view"),
    ("ironsword", 5,
     "a plain unadorned iron sword, straight double-edged blade, leather-wrapped hilt, simple "
     "crossguard, laid at a three-quarter diagonal angle"),
    ("battleaxe", 6,
     "a two-handed battle axe with a broad crescent blade, sturdy wooden haft, "
     "laid at a three-quarter diagonal angle"),
    ("woodenbow", 7,
     "a flexible wooden longbow wrapped with sinew, strung and ready, angled diagonally"),
    ("steelspear", 8,
     "a long steel-tipped spear with a wooden shaft, laid at a three-quarter diagonal angle"),
    ("clothrobe", 9,
     "a light hooded cloth mage robe, simple fabric folds, displayed at a three-quarter angle"),
    ("chainmail", 10,
     "a woven steel chainmail shirt, interlocking metal rings, displayed at a three-quarter angle"),
    ("platearmor", 11,
     "a full heavy steel plate armor chestpiece, sturdy and unornamented, displayed at a "
     "three-quarter angle"),
    ("woodenshield", 12,
     "a round wooden shield with an iron rim border, front-facing three-quarter angle"),
    ("ironhelmet", 13,
     "a sturdy iron helmet with a narrow eye slit, three-quarter angled view"),
    ("woodlog", 14,
     "a freshly cut wooden log with visible bark texture, laid at a three-quarter diagonal angle"),
    ("ironore", 15,
     "a heavy chunk of dark iron ore with rusty mineral veins, three-quarter angled view"),
    ("coal", 16,
     "a cluster of black coal chunks, three-quarter angled view"),
]


def raw_path(slug):
    return fr"art\images\item_{slug}_v1.png"


def main():
    for slug, tid, subject in BATCH:
        pos = f"{STYLE_PREFIX}, {subject}, {STYLE_SUFFIX}"
        seed = random.randint(0, 2**31 - 1)
        out = raw_path(slug)
        print(f"=== {slug} (template {tid}, seed {seed}) -> {out} ===", flush=True)
        result = subprocess.run(
            [GEN, SCRIPT, pos, "--negative", BASE_NEG, "--seed", str(seed), "--cfg", "1.6",
             "--timeout", "1800", "--out", out],
            capture_output=True, text=True,
        )
        print(result.stdout)
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)
            sys.exit(1)


if __name__ == "__main__":
    main()
