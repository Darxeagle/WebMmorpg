"""Turn one Outskirts-batch NPC's raw generation (art/images/paint_<slug>_v1.png,
from gen_npc_batch_outskirts.py) into the token/blob/ring triplet the game needs,
mirroring the established NPC pipeline (cutout_bg.py + make_clean72.py +
make_outline_sprites.py), then upload all three to Drive.

Usage:
    python finalize_npc_outskirts.py <slug> [--token-size 72]
    python finalize_npc_outskirts.py --all
"""
import argparse
import os
import subprocess
import sys

import requests

import gen_npc_batch_outskirts as batch

COMFY_URL = "http://127.0.0.1:8000"
GEN = r"C:\AI\ComfyUI\.venv\Scripts\python.exe"
SCRIPTS_DIR = os.path.dirname(__file__)
REPO_ROOT = os.path.abspath(os.path.join(SCRIPTS_DIR, "..", ".."))
IMAGES_DIR = os.path.join(REPO_ROOT, "art", "images")


def upload_to_comfy(path):
    with open(path, "rb") as f:
        resp = requests.post(f"{COMFY_URL}/upload/image",
                              files={"image": (os.path.basename(path), f, "image/png")},
                              data={"overwrite": "true"}, timeout=30)
    resp.raise_for_status()
    return resp.json()["name"]


def run(cmd):
    result = subprocess.run(cmd, capture_output=True, text=True)
    print(result.stdout)
    if result.returncode != 0:
        print(result.stderr, file=sys.stderr)
        sys.exit(1)


def finalize(slug, token_size):
    raw_path = os.path.join(IMAGES_DIR, f"paint_{slug}_v1.png")
    if not os.path.exists(raw_path):
        print(f"ERROR: no raw generation at {raw_path}", file=sys.stderr)
        sys.exit(1)

    print(f"=== {slug} ===", flush=True)
    comfy_name = upload_to_comfy(raw_path)
    cutout_path = os.path.join(IMAGES_DIR, f"cutout_{slug}.png")
    run([GEN, os.path.join(SCRIPTS_DIR, "cutout_bg.py"), comfy_name, cutout_path])

    clean72_path = os.path.join(IMAGES_DIR, f"clean72_{slug}.png")
    run([GEN, os.path.join(SCRIPTS_DIR, "make_clean72.py"), cutout_path, clean72_path,
         "--token-size", str(token_size)])

    blob_path = os.path.join(IMAGES_DIR, f"{slug}_sprite_blob.png")
    ring_path = os.path.join(IMAGES_DIR, f"{slug}_sprite_ring.png")
    run([GEN, os.path.join(SCRIPTS_DIR, "make_outline_sprites.py"), clean72_path, blob_path, ring_path,
         "--token-height", str(token_size)])

    print(f"  done: {clean72_path}, {blob_path}, {ring_path}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("slug", nargs="?")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--token-size", type=int, default=72)
    args = ap.parse_args()

    if not args.all and not args.slug:
        ap.error("pass a slug or --all")

    slugs = [s for s, _tid, _subj, _neg in batch.BATCH] if args.all else [args.slug]
    for slug in slugs:
        finalize(slug, args.token_size)


if __name__ == "__main__":
    main()
