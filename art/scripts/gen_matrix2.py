"""3x3 style-blend matrix on the Blacksmith (round 10 base). Unlike the first
matrix (surface attributes: saturation/grain), this one blends in whole other
rendering MEDIUMS -- anime and Unreal/3D -- layered on top of the round-10
airbrushed-paperback base. Center reuses the existing round-10 render.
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
ANIME = "anime manga illustration style, cel-shaded anime rendering, Japanese RPG game art"
UNREAL = ("Unreal Engine 5 real-time 3D render, physically based rendering, ray-traced lighting, "
          "subsurface scattering, next-gen game cinematic screenshot")

CELLS = [
    (-1, -1), (-1, 0), (-1, 1),
    (0, -1),           (0, 1),
    (1, -1),  (1, 0),  (1, 1),
]


def tag(v):
    return {-1: "N", 0: "0", 1: "P"}[v]


def build(anime, unreal):
    pos_extra = []
    neg_extra = []
    if anime == 1:
        pos_extra.append(ANIME)
    elif anime == -1:
        neg_extra.append(ANIME)
    if unreal == 1:
        pos_extra.append(UNREAL)
    elif unreal == -1:
        neg_extra.append(UNREAL)
    pos = BASE_POS + (", " + ", ".join(pos_extra) if pos_extra else "")
    neg = BASE_NEG + (", " + ", ".join(neg_extra) if neg_extra else "")
    return pos, neg


def main():
    for anime, unreal in CELLS:
        pos, neg = build(anime, unreal)
        out = fr"art\images\paint_blacksmith_matrix2_a{tag(anime)}_u{tag(unreal)}.png"
        print(f"=== anime={anime} unreal={unreal} -> {out} ===", flush=True)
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
