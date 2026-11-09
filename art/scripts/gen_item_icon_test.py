"""Throwaway style test for the item-icon art pipeline (separate from the NPC
character pipeline in gen_npc_batch.py). Same shared painted-concept-art style,
but framed as a single object icon instead of a character portrait.
Run: C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe art\\scripts\\gen_item_icon_test.py
"""
import random
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

STYLE_PREFIX = ("digital painting, fantasy game item icon, semi-realistic painted shading, "
                "soft volumetric lighting, clean linework, saturated colors, dark gray background, "
                "no border, no frame, no text")
STYLE_SUFFIX = "painted illustration, video game icon art, single object centered"
BASE_NEG = ("3D render, CGI, octane render, unreal engine, ray tracing, subsurface scattering, "
            "Pixar, photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, "
            "woodcut, engraving, cross-hatching, comic panel, border, text, watermark, "
            "low quality, bad anatomy, glow, halo, rim light, outer glow, aura, backlight, "
            "vignette, character, person, human, hands, body, creature, multiple objects, "
            "background scenery, props")

BATCH = [
    ("healthpotion", 1,
     "a corked glass vial filled with murky deep-red liquid, faint herbal wisps of steam, "
     "worn cork stopper, three-quarter angled view"),
    ("ironsword", 5,
     "a plain unadorned iron sword, straight double-edged blade, leather-wrapped hilt, simple "
     "crossguard, laid at a three-quarter diagonal angle"),
    ("leatherarmor", 3,
     "a worn tanned-leather chest piece armor, reinforced stitched seams, buckled straps, "
     "displayed at a three-quarter angle"),
]


def main():
    for slug, tid, subject in BATCH:
        pos = f"{STYLE_PREFIX}, {subject}, {STYLE_SUFFIX}"
        seed = random.randint(0, 2**31 - 1)
        out = fr"art\images\item_{slug}_v1.png"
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
