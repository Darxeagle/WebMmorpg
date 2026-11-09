"""Regenerate ONLY the blob(selection)/ring(outline) sprite pair for every NPC in npcs.json,
from that NPC's CURRENT live token (shared/art-cache/<ImageLink file>) -- the main sprite itself
is untouched. Purely local post-processing (make_outline_sprites.py, PIL/numpy/scipy), no
ComfyUI/generation involved. Run via the ComfyUI venv (has scipy):
    C:\\AI\\ComfyUI\\.venv\\Scripts\\python.exe art\\scripts\\regen_all_npc_outlines.py

Writes art/images/regen_outline/<TemplateId>_blob.png / _ring.png, plus a manifest JSON
(slug, path pairs) for the upload step to consume.
"""
import json
import os
import re
import subprocess
import sys

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
NPCS_JSON = os.path.join(REPO_ROOT, "server", "src", "Data", "config", "npcs.json")
OUT_DIR = os.path.join(REPO_ROOT, "art", "images", "regen_outline")
MAKE_OUTLINE = os.path.join(os.path.dirname(__file__), "make_outline_sprites.py")
GEN = sys.executable


def slugify(name):
    return re.sub(r"[^a-zA-Z0-9]", "", name).lower()


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(NPCS_JSON, encoding="utf-8") as f:
        npcs = json.load(f)

    manifest = []
    for npc in npcs:
        tid = npc["TemplateId"]
        image_link = npc.get("ImageLink")
        if not image_link:
            print(f"SKIP {tid} {npc['Name']}: no ImageLink", file=sys.stderr)
            continue
        src = os.path.join(REPO_ROOT, "shared", image_link.lstrip("/"))
        if not os.path.exists(src):
            print(f"SKIP {tid} {npc['Name']}: source missing {src}", file=sys.stderr)
            continue

        slug = slugify(npc["Name"])
        blob_out = os.path.join(OUT_DIR, f"{tid}_blob.png")
        ring_out = os.path.join(OUT_DIR, f"{tid}_ring.png")
        result = subprocess.run(
            [GEN, MAKE_OUTLINE, src, blob_out, ring_out],
            capture_output=True, text=True,
        )
        if result.returncode != 0:
            print(f"ERROR {tid} {npc['Name']}: {result.stderr}", file=sys.stderr)
            sys.exit(1)
        print(f"{tid} {npc['Name']} -> {blob_out}, {ring_out}")
        manifest.append({"templateId": tid, "name": npc["Name"], "slug": slug,
                          "src": src, "blob": blob_out, "ring": ring_out})

    manifest_path = os.path.join(OUT_DIR, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
    print(f"WROTE {manifest_path} ({len(manifest)} npcs)")


if __name__ == "__main__":
    main()
