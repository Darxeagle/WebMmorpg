"""Generate portraits for a batch of NPCs using the finalized painted-concept-art
shared style (v2, replaces the earlier anime-clean style). Edit BATCH below for
each new batch of 5, then run:
    C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe art\\scripts\\gen_npc_batch.py
"""
import random
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

STYLE_PREFIX = ("digital painting, fantasy character concept art, semi-realistic painted shading, "
                "soft volumetric lighting, clean linework, saturated colors, dark gray background, "
                "no border, no frame, no text")
STYLE_SUFFIX = "painted illustration, video game concept art"
BASE_NEG = ("3D render, CGI, octane render, unreal engine, ray tracing, subsurface scattering, "
            "Pixar, photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, "
            "woodcut, engraving, cross-hatching, dot eyes, comic panel, border, text, watermark, "
            "low quality, bad anatomy, glow, halo, rim light, outer glow, aura, backlight, "
            "vignette")

# Each entry: (slug, template_id, subject_clause, extra_negative_props)
BATCH = [
    ("playerhero", 0,
     "full body character portrait of a young human male adventurer with short cropped hair and a "
     "stubbled jaw, practical worn leather traveler's armor with a hooded cloak, short sword "
     "sheathed at the hip, shown in profile facing right, body and head turned to the side, plain "
     "standing pose, calm expression",
     "npc, monster, creature, woman, female, multiple people, crowd, props, weapon drawn, "
     "action pose, frontal view, facing camera, front view, direct eye contact, symmetrical "
     "portrait, staring at viewer"),
]


def main():
    for slug, tid, subject, extra_neg in BATCH:
        pos = f"{STYLE_PREFIX}, {subject}, {STYLE_SUFFIX}"
        neg = f"{BASE_NEG}, {extra_neg}"
        seed = random.randint(0, 2**31 - 1)
        out = fr"art\images\paint_{slug}_v1.png"
        print(f"=== {slug} (template {tid}, seed {seed}) -> {out} ===", flush=True)
        result = subprocess.run(
            [GEN, SCRIPT, pos, "--negative", neg, "--seed", str(seed), "--cfg", "1.6",
             "--timeout", "1800", "--out", out],
            capture_output=True, text=True,
        )
        print(result.stdout)
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)
            sys.exit(1)


if __name__ == "__main__":
    main()
