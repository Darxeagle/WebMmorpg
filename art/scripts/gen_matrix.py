"""Generate the 3x3 style-axis matrix for the Blacksmith (round 10 base).
Center (grain=0, sat=0) reuses the existing paint_blacksmith_style10.png.
"""
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

BASE_POS = ("1980s airbrushed fantasy paperback cover illustration, smooth graduated airbrush "
            "gradients, glossy dramatic rim lighting, hyper-saturated retro color palette, hazy "
            "atmospheric glow, sharp readable silhouette, isolated on a plain flat neutral dark gray "
            "background, no border, no frame, no text, full body character portrait of a burly "
            "fantasy blacksmith NPC with a stocky compact build and a slightly oversized head, sharp "
            "angular nose and strong jawline (not bulbous, not rounded), sooty scarred forearms, "
            "thick beard, stern focused expression, wearing a heavy scorched leather smith's apron "
            "over a sleeveless tunic, gripping a large hammer, standing beside a stone anvil with "
            "glowing embers and scattered tools, standing pose")
BASE_NEG = ("photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, woodcut, "
            "engraving, cross-hatching, dot eyes, comic panel, border, text, watermark, low quality, "
            "bad anatomy")
SAT = "hyper-saturated neon vivid color glow"
GRAIN = "gritty film grain and vintage print texture"

CELLS = [
    (-1, -1), (-1, 0), (-1, 1),
    (0, -1),           (0, 1),
    (1, -1),  (1, 0),  (1, 1),
]


def tag(v):
    return {-1: "N", 0: "0", 1: "P"}[v]


def build(grain, sat):
    pos_extra = []
    neg_extra = []
    if grain == 1:
        pos_extra.append(GRAIN)
    elif grain == -1:
        neg_extra.append(GRAIN)
    if sat == 1:
        pos_extra.append(SAT)
    elif sat == -1:
        neg_extra.append(SAT)
    pos = BASE_POS + (", " + ", ".join(pos_extra) if pos_extra else "")
    neg = BASE_NEG + (", " + ", ".join(neg_extra) if neg_extra else "")
    return pos, neg


def main():
    for grain, sat in CELLS:
        pos, neg = build(grain, sat)
        out = fr"art\images\paint_blacksmith_matrix_g{tag(grain)}_s{tag(sat)}.png"
        print(f"=== grain={grain} sat={sat} -> {out} ===", flush=True)
        result = subprocess.run(
            [GEN, SCRIPT, pos, "--negative", neg, "--seed", "801", "--cfg", "1.6",
             "--timeout", "300", "--out", out],
            capture_output=True, text=True,
        )
        print(result.stdout)
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)


if __name__ == "__main__":
    main()
