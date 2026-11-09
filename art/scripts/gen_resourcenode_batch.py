"""Generate portraits for a batch of ResourceNodes using the exact same shared
painted-concept-art style as gen_npc_batch.py (world tokens, not item icons —
resource nodes render on the map at the same 72px scale NPCs do, so they go
through the identical make_clean72.py + make_outline_sprites.py finishing
pass, not the item-icon pipeline's 64px/single-outline treatment).

Edit BATCH below for each new batch, then run:
    C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe art\\scripts\\gen_resourcenode_batch.py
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
            "woodcut, engraving, cross-hatching, comic panel, border, text, watermark, "
            "low quality, bad anatomy, glow, halo, rim light, outer glow, aura, backlight, "
            "vignette, character, person, human, hands, body, creature, "
            "multiple objects, background scenery")

# Each entry: (slug, subject_clause) — starter_village's own 3 active ResourceNode templates
# (TemplateId 1/2/3: Tree, Iron Vein, Coal Vein) — see server/src/Data/config/resourcenodes.json.
BATCH = [
    ("tree",
     "a single gatherable forest tree, sturdy trunk with a full leafy canopy, viewed straight-on "
     "at ground level, standalone world object"),
    ("ironvein",
     "a rocky mineral outcrop embedded with raw glinting iron ore chunks, standalone world object, "
     "viewed straight-on at ground level"),
    ("coalvein",
     "a rocky mineral outcrop embedded with chunks of dark coal, standalone world object, "
     "viewed straight-on at ground level"),
]


def raw_path(slug):
    return fr"art\images\node_{slug}_v1.png"


def main():
    for slug, subject in BATCH:
        pos = f"{STYLE_PREFIX}, {subject}, {STYLE_SUFFIX}"
        seed = random.randint(0, 2**31 - 1)
        out = raw_path(slug)
        print(f"=== {slug} (seed {seed}) -> {out} ===", flush=True)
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
