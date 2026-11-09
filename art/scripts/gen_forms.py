"""7 new style rounds for the Blacksmith, each pairing a distinct rendering
medium with a genuinely different body-FORM directive (not just brushwork) --
so unlike rounds 2-10 (same seed 801, same fixed proportions, style-only
variation), each of these uses its own seed and its own proportion phrase.
"""
import subprocess
import sys

GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPT = r"C:\AI\gen_zimage.py"

NEG = ("photorealistic, flat vector, sticker, cutout, watercolor, pencil sketch, woodcut, "
       "engraving, cross-hatching, dot eyes, comic panel, border, text, watermark, low quality, "
       "bad anatomy")

IDENTITY_TAIL = (", sharp angular nose and strong jawline (not bulbous, not rounded), sooty scarred "
                  "forearms, thick beard, stern focused expression, wearing a heavy scorched leather "
                  "smith's apron over a sleeveless tunic, gripping a large hammer, standing beside a "
                  "stone anvil with glowing embers and scattered tools, standing pose")

ROUNDS = [
    dict(
        tag="11_ogre",
        seed=901,
        style="dark painterly fantasy oil illustration, dramatic chiaroscuro lighting, richly "
              "textured brushwork, muted earthy palette, sharp readable silhouette, isolated on a "
              "plain flat neutral dark gray background, no border, no frame, no text",
        form="hulking ogre-like proportions with a disproportionately massive top-heavy torso and "
             "shoulders, a small head, and short thick stumpy legs",
    ),
    dict(
        tag="12_lanky",
        seed=902,
        style="gothic ink illustration, heavy graphic linework with dramatic angular hatching, high "
              "contrast chiaroscuro, muted desaturated palette with a single accent color, sharp "
              "readable silhouette, isolated on a plain flat neutral dark background, no border, no "
              "frame, no text",
        form="gaunt elongated proportions with an unnaturally tall lanky frame, long thin limbs, and "
             "a small narrow head",
    ),
    dict(
        tag="13_chibiball",
        seed=903,
        style="collectible vinyl art toy figure studio product photography, smooth glossy painted "
              "vinyl surface, soft studio softbox lighting, saturated flat toy paint colors, sharp "
              "readable silhouette, isolated on a plain flat neutral white background, no border, no "
              "frame, no text",
        form="full chibi proportions with a big round bulbous torso, tiny stubby arms and legs, and "
             "a huge oversized round head",
    ),
    dict(
        tag="14_blocky",
        seed=904,
        style="low-poly stylized 3D render, faceted geometric surfaces, flat-shaded polygon faces, "
              "clean studio 3D lighting, sharp readable silhouette, isolated on a plain flat neutral "
              "light gray background, no border, no frame, no text",
        form="angular blocky proportions built from sharp rectangular geometric forms, a wide "
             "slab-like torso, and a cubic angular head",
    ),
    dict(
        tag="15_superhero",
        seed=905,
        style="bold American comic book ink illustration, heavy black outlines, dynamic dramatic "
              "shading, saturated primary colors, sharp readable silhouette, isolated on a plain "
              "flat neutral gray background, no border, no frame, no text",
        form="exaggerated heroic bodybuilder proportions with impossibly massive bulging muscles, a "
             "tiny narrow waist, and a comparatively small head",
    ),
    dict(
        tag="16_goblin",
        seed=906,
        style="warm painterly fantasy illustration, visible brushwork, soft ambient lighting, earthy "
              "saturated palette, sharp readable silhouette, isolated on a plain flat neutral gray "
              "background, no border, no frame, no text",
        form="short hunched goblin-esque proportions with a low crouched stance, oversized hands and "
             "feet, and a compact stooped torso",
    ),
    dict(
        tag="17_statue",
        seed=907,
        style="weathered bronze statue studio photography, patinated metal surface with verdigris, "
              "dramatic museum spotlighting, monochrome metallic palette, sharp readable silhouette, "
              "isolated on a plain flat neutral dark background, no border, no frame, no text",
        form="monumental statuesque proportions, heavy blocky solid mass, a wide immovable stance, "
             "and a stern weathered metallic face",
    ),
]


def main():
    for r in ROUNDS:
        pos = (f"{r['style']}, full body character portrait of a burly fantasy blacksmith NPC with "
               f"{r['form']}{IDENTITY_TAIL}")
        out = fr"art\images\paint_blacksmith_form{r['tag']}.png"
        print(f"=== {r['tag']} seed={r['seed']} -> {out} ===", flush=True)
        result = subprocess.run(
            [GEN, SCRIPT, pos, "--negative", NEG, "--seed", str(r["seed"]), "--cfg", "1.6",
             "--timeout", "300", "--out", out],
            capture_output=True, text=True,
        )
        print(result.stdout)
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)


if __name__ == "__main__":
    main()
