"""OpenPose body keypoints (CMU body_25-less COCO-18 model, PyTorch port from controlnet_aux) for images and sprite sheets.

Run with this folder's venv:   .venv\\Scripts\\python.exe openpose_cli.py IMAGE [IMAGE ...] --out OUT_DIR [--grid 2x2] [--bg 190]

For every IMAGE (RGBA cut-outs are flattened on a flat grey) and every grid cell it writes
  OUT_DIR/<stem>[_r<R>c<C>].json   {"image","cell":[x0,y0,w,h],"people":[{"score","parts","keypoints":{name:[x,y,conf]|null}}]}
  OUT_DIR/<stem>[_r<R>c<C>].png    the skeleton drawn over the cell
Coordinates are pixels of the ORIGINAL image (cell offset already added). The people are sorted best first.
The weights (body_pose_model.pth, 209 MB, huggingface.co/lllyasviel/Annotators) live in ./models and are fetched once if missing.
Licence note: the OpenPose weights are CMU's, non-commercial unless a licence is bought; this tool is for offline measuring only.
"""
import argparse
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
os.environ.setdefault('HF_HOME', str(HERE / 'hf_cache'))

NAMES = ['nose', 'neck', 'r_shoulder', 'r_elbow', 'r_wrist', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_hip', 'r_knee', 'r_ankle',
         'l_hip', 'l_knee', 'l_ankle', 'r_eye', 'l_eye', 'r_ear', 'l_ear']
LIMBS = [(1, 2), (1, 5), (2, 3), (3, 4), (5, 6), (6, 7), (1, 8), (8, 9), (9, 10), (1, 11), (11, 12), (12, 13), (1, 0), (0, 14), (14, 16), (0, 15), (15, 17)]
COLORS = [(255, 0, 0), (255, 85, 0), (255, 170, 0), (255, 255, 0), (170, 255, 0), (85, 255, 0), (0, 255, 0), (0, 255, 85), (0, 255, 170),
          (0, 255, 255), (0, 170, 255), (0, 85, 255), (0, 0, 255), (85, 0, 255), (170, 0, 255), (255, 0, 255), (255, 0, 170), (255, 0, 85)]
WEIGHTS = HERE / 'models' / 'body_pose_model.pth'


def load_body():
    if not WEIGHTS.exists():
        from huggingface_hub import hf_hub_download
        WEIGHTS.parent.mkdir(exist_ok=True)
        hf_hub_download('lllyasviel/Annotators', 'body_pose_model.pth', local_dir=str(WEIGHTS.parent))
    from controlnet_aux.open_pose.body import Body
    return Body(str(WEIGHTS))


def flatten(img, bg):
    from PIL import Image
    src = img.convert('RGBA')
    flat = Image.new('RGBA', src.size, (bg, bg, bg, 255))
    flat.alpha_composite(src)
    return flat.convert('RGB')


def people_of(candidate, subset, dx, dy):
    out = []
    for s in subset:
        kp = {}
        for i, name in enumerate(NAMES):
            idx = int(s[i])
            kp[name] = None if idx < 0 else [round(float(candidate[idx][0]) + dx, 2), round(float(candidate[idx][1]) + dy, 2), round(float(candidate[idx][2]), 3)]
        out.append({'score': round(float(s[18]), 3), 'parts': int(s[19]), 'keypoints': kp})
    out.sort(key=lambda p: (p['parts'], p['score']), reverse=True)
    return out


def draw(cell_rgb, person, dx, dy):
    from PIL import ImageDraw
    im = cell_rgb.copy()
    d = ImageDraw.Draw(im)
    pts = [None if person['keypoints'][n] is None else (person['keypoints'][n][0] - dx, person['keypoints'][n][1] - dy) for n in NAMES]
    for k, (a, b) in enumerate(LIMBS):
        if pts[a] and pts[b]:
            d.line([pts[a], pts[b]], fill=COLORS[k], width=5)
    for i, p in enumerate(pts):
        if p:
            d.ellipse([p[0] - 6, p[1] - 6, p[0] + 6, p[1] + 6], fill=COLORS[i], outline=(0, 0, 0))
    return im


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('images', nargs='+')
    ap.add_argument('--out', required=True)
    ap.add_argument('--grid', default='1x1', help='COLSxROWS cells per image (2x2 = the four-pose sheets)')
    ap.add_argument('--bg', type=int, default=190, help='flat grey the cut-outs are flattened on')
    a = ap.parse_args()
    import numpy as np
    from PIL import Image
    cols, rows = (int(v) for v in a.grid.lower().split('x'))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    body = load_body()
    for path in a.images:
        img = Image.open(path)
        flat = flatten(img, a.bg)
        W, H = flat.size
        for r in range(rows):
            for c in range(cols):
                x0, y0, x1, y1 = c * W // cols, r * H // rows, (c + 1) * W // cols, (r + 1) * H // rows
                cell = flat.crop((x0, y0, x1, y1))
                candidate, subset = body(np.asarray(cell)[:, :, ::-1].copy())          # the model wants BGR
                people = people_of(candidate, subset, x0, y0)
                stem = Path(path).stem + ('' if (cols, rows) == (1, 1) else '_r%dc%d' % (r, c))
                (out / (stem + '.json')).write_text(json.dumps({'image': str(path), 'cell': [x0, y0, x1 - x0, y1 - y0], 'people': people}, indent=1))
                draw(cell, people[0], x0, y0).save(out / (stem + '.png')) if people else cell.save(out / (stem + '.png'))
                print('%-28s people=%d  parts=%s' % (stem, len(people), [p['parts'] for p in people]), flush=True)


if __name__ == '__main__':
    sys.exit(main())
