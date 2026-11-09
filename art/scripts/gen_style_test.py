"""One-off style-variant test: same 3 subjects as earlier batches, new style
clause, new random seeds, to compare silhouette/form diversity against the
current baseline style.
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
BASE_NEG = ("photorealistic, 3D render, CGI, octane render, unreal engine, ray tracing, "
            "subsurface scattering, Pixar, flat vector, sticker, cutout, watercolor, pencil sketch, "
            "woodcut, engraving, cross-hatching, dot eyes, comic panel, border, text, watermark, "
            "low quality, bad anatomy, glow, halo, rim light, outer glow, aura, backlight, "
            "vignette")

BATCH = [
    ("styletest_rabidlinecook", 16,
     "full body character portrait of a rabid corrupted human line cook NPC with a stocky hunched "
     "build, stained cook's whites, greasy unkempt hair, foaming twisted grimace, bulging veins, "
     "gripping a large meat cleaver, aggressive lunging stance",
     "stove, pots, kitchen counter, props"),
    ("styletest_frightenedhandler", 24,
     "full body character portrait of a frightened human hatchery handler NPC with a slight nervous "
     "build, singed leather apron over simple clothes, wide terrified eyes, disheveled soot-smudged "
     "hair, cowering defensive posture, clutching a broken handling hook",
     "cage, nest, embers, props"),
]


def main():
    for slug, tid, subject, extra_neg in BATCH:
        pos = f"{STYLE_PREFIX}, {subject}, {STYLE_SUFFIX}"
        neg = f"{BASE_NEG}, {extra_neg}"
        seed = random.randint(0, 2**31 - 1)
        out = fr"art\images\{slug}.png"
        print(f"=== {slug} (seed {seed}) -> {out} ===", flush=True)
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
