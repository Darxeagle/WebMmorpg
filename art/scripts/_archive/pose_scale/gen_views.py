"""Redraw a 2x2 pose sheet of a character from the FRONT and from BEHIND with OpenAI image edit (quality low), and cut the flat key colour out.

    python -B pose_scale/gen_views.py [SOURCE_SHEET.png [OUT_DIR [CANDIDATES]]]

Defaults: the original Warlord sheet art/sprites/sources/heroes/human_warrior_1.png, art/sprites/work/warlord_frontback/ (git-ignored), 2 candidates per view.
The key is OPENAI_API_KEY in the environment (never printed or stored). Model gpt-image-2.5-flare, 1408x1408, about $0.03 per call at quality low.
Writes OUT_DIR/<view>_c<n>.png (raw, on the magenta key), <view>_c<n>_cut.png (transparent), <view>_c<n>.usage.json, prompts/<view>_c<n>.txt, ref_on_magenta.png.
It reuses the generator and the keyer of sprite_pipeline (retry, key masking) and does not need a brief.
"""
import io
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'art' / 'scripts'))

import numpy as np                                    # noqa: E402
from PIL import Image                                 # noqa: E402

from sprite_pipeline.generators.base import GenRequest   # noqa: E402
from sprite_pipeline.generators.openai_edit import OpenAIEditGenerator   # noqa: E402
from sprite_pipeline.keyer import flatten_on_key, cut_key  # noqa: E402

KEY = 'magenta'

COMMON = (
    "Reference image: a 2x2 character sheet of ONE hero (a red-haired young swordsman: quilted beige gambeson, steel breastplate, red neckerchief, brown leather gloves, "
    "brown belt, olive-brown trousers, tall brown boots, a plain steel longsword held in BOTH hands), seen in profile facing right, four poses: "
    "top-left = ready stance, both hands on the hilt, the blade rising diagonally over his head; "
    "top-right = a running / walking step, the sword carried low and diagonal across the body in both hands; "
    "bottom-left = wind-up, both hands on the hilt, the sword raised behind and above the head at a steep diagonal; "
    "bottom-right = strike, a deep lunge with the sword thrust forward in both hands.\n"
    "Draw the SAME sheet again: the same hero (identical face, hair, costume, colours, sword, proportions), the same four poses in the same 2x2 positions "
    "(top-left ready stance, top-right walking step, bottom-left wind-up, bottom-right strike), the same clean dark-outlined comic / game-art style with the same shading, "
    "the same figure size, but with every figure turned to be seen %s.\n"
    "%s\n"
    "Layout rules: a flat solid pure magenta (#FF00FF) background filling the whole image, nothing else on it: no ground, no cast shadow, no text, no frames, no effects. "
    "Four full-body figures, one in each quarter of the image, each fully inside its quarter with empty space around it, none touching another or the image edge, all the same scale, "
    "the feet of the two figures in a row on about the same line. One sword per figure, held in both hands in every pose (never floating, never in one hand)."
)

VIEWS = {
    'front': (
        "FROM THE FRONT: the hero faces the viewer, his face and chest are visible (a three-quarter-front stance is not wanted: a true front view, the body square to the viewer).",
        "Front-view pose notes: ready stance = feet wide apart, both hands on the hilt in front of the chest, the blade rising diagonally up past one shoulder; "
        "walking step = one leg stepping toward the viewer, the sword carried low and diagonal across the body; "
        "wind-up = the sword raised high behind and above his head, elbows up, hands near the head; "
        "strike = a deep lunge TOWARD the viewer, the sword thrust toward the viewer (foreshortened), the front knee bent.",
    ),
    'back': (
        "FROM BEHIND: his back is to the viewer, no face is visible (the back of the red-haired head, the back of the neck with the knot of the red neckerchief, the back of the breastplate and the back of the quilted gambeson are visible; a true back view, the body square to the viewer).",
        "Back-view pose notes: ready stance = feet wide apart, both hands on the hilt, the blade rising diagonally up past one shoulder; "
        "walking step = one leg stepping away from the viewer, the sword carried low and diagonal across the body; "
        "wind-up = the sword raised high behind and above his head, elbows up; "
        "strike = a deep lunge AWAY from the viewer, the sword thrust away from the viewer, the front knee bent.",
    ),
}


def main():
    src_png = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'art' / 'sprites' / 'sources' / 'heroes' / 'human_warrior_1.png'
    out_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / 'art' / 'sprites' / 'work' / 'warlord_frontback'
    candidates = int(sys.argv[3]) if len(sys.argv) > 3 else 2
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'prompts').mkdir(exist_ok=True)
    flat = flatten_on_key(Image.open(src_png), KEY)                 # the reference goes in on the same flat colour the answer must use
    buf = io.BytesIO()
    flat.save(buf, format='PNG')
    ref = ('reference_on_magenta.png', buf.getvalue())
    (out_dir / 'ref_on_magenta.png').write_bytes(ref[1])

    gen = OpenAIEditGenerator()
    jobs = [(view, c, COMMON % VIEWS[view]) for view in VIEWS for c in range(1, candidates + 1)]

    def run(job):
        view, c, prompt = job
        label = '%s_c%d' % (view, c)
        (out_dir / 'prompts' / (label + '.txt')).write_text(prompt, encoding='utf-8')
        t0 = time.time()
        try:
            res = gen.generate(GenRequest(label=label, prompt=prompt, refs=[ref], size='1408x1408', quality='low'))
        except Exception as e:
            return label, None, '%s: %s' % (type(e).__name__, e)
        (out_dir / (label + '.png')).write_bytes(res.png)
        rgba, bg, spread = cut_key(np.asarray(Image.open(io.BytesIO(res.png)).convert('RGB')))
        Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), 'RGBA').save(out_dir / (label + '_cut.png'))
        (out_dir / (label + '.usage.json')).write_text(json.dumps({'usage': res.usage, 'seconds': res.seconds, 'attempts': res.attempts,
                                                                  'key_found': [float(v) for v in bg], 'border_spread': spread}, indent=1))
        return label, res.usage, round(time.time() - t0, 1)

    with ThreadPoolExecutor(max_workers=len(jobs)) as ex:
        for label, usage, info in ex.map(run, jobs):
            print(label, 'usage=%s' % usage if usage else 'FAILED', info)


if __name__ == '__main__':
    main()
