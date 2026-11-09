"""10 additive variations on the anime+ (matrix2 cell anime=+1, unreal=0) base
for the Blacksmith. Each variant = BASE2 + one extra phrase (not cumulative
across variants -- each stands alone against the same fixed base). Same seed
(801) and cfg (1.6) as the rest of the round-10 family.
"""
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

BASE2_POS = ("1980s airbrushed fantasy paperback cover illustration, smooth graduated airbrush "
             "gradients, glossy dramatic rim lighting, hyper-saturated retro color palette, hazy "
             "atmospheric glow, sharp readable silhouette, isolated on a plain flat neutral dark gray "
             "background, no border, no frame, no text, full body character portrait of a burly "
             "fantasy blacksmith NPC with a stocky compact build and a slightly oversized head, sharp "
             "angular nose and strong jawline (not bulbous, not rounded), sooty scarred forearms, "
             "thick beard, stern focused expression, wearing a heavy scorched leather smith's apron "
             "over a sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
             "glowing embers and scattered tools, standing pose, anime manga illustration style, "
             "cel-shaded anime rendering, Japanese RPG game art")
BASE2_NEG = ("photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, woodcut, "
             "engraving, cross-hatching, dot eyes, comic panel, border, text, watermark, low quality, "
             "bad anatomy")

VARIANTS = [
    ("01_chibihead", "much larger head-to-body ratio, exaggerated chibi anime proportions"),
    ("02_action", "mid-swing dynamic action pose, hammer striking down onto glowing metal, motion "
                  "blur and sparks flying"),
    ("03_celshade", "multiple-tone cel-shading with sharp specular highlights, crisp anime line art"),
    ("04_cool", "cool blue-toned twilight color palette instead of warm firelight"),
    ("05_scars", "battle-worn scarred skin with old burn marks and tribal tattoos"),
    ("06_aura", "faint glowing magical forge aura surrounding the hammer and anvil"),
    ("07_hair", "long braided beard with metal beads, shaved-sides mohawk hairstyle"),
    ("08_armor", "wearing heavy layered plate armor over the apron, spiked pauldrons"),
    ("09_lean", "leaner athletic anime hero build instead of burly, more streamlined proportions"),
    ("10_sunset", "dramatic sunset sky background glow bleeding through the gray backdrop, warm rim "
                  "light"),
]


def main():
    for tag, extra in VARIANTS:
        pos = BASE2_POS + ", " + extra
        out = fr"art\images\paint_blacksmith_animeplus_{tag}.png"
        print(f"=== {tag} -> {out} ===", flush=True)
        result = subprocess.run(
            [GEN, SCRIPT, pos, "--negative", BASE2_NEG, "--seed", "801", "--cfg", "1.6",
             "--timeout", "300", "--out", out],
            capture_output=True, text=True,
        )
        print(result.stdout)
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)


if __name__ == "__main__":
    main()
