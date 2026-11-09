"""Copy every NPC's currently-used sprite triplet (token/blob/ring, resolved from npcs.json's
Image/BlobLink/RingLink -> shared/art-cache/) into art/assets/npc/<slug>.png /
<slug>_blob.png / <slug>_ring.png -- the same "final in-game assets, separate from the
working art-cache" convention art/assets/items/ already established.

Usage: python collect_npc_assets.py
"""
import json
import os
import re
import shutil

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
NPCS_JSON = os.path.join(REPO_ROOT, "server", "src", "Data", "config", "npcs.json")
ART_CACHE = os.path.join(REPO_ROOT, "shared")  # ImageLink is "/art-cache/xxx.png" -> shared/art-cache/xxx.png
ASSETS_DIR = os.path.join(REPO_ROOT, "art", "assets", "npc")


def slugify(text):
    return re.sub(r"[^a-zA-Z0-9]", "", text).lower()


def build_slugs(npcs):
    """Name-based slug, disambiguated by LocationMapId for NPCs sharing a Name (e.g. the 17
    generic "Teleporter" rows, one per map) -- plain slugify(Name) alone collapses those to a
    single collision, silently overwriting 16 of 17 in the copy below."""
    base = {n["TemplateId"]: slugify(n["Name"]) for n in npcs}
    counts = {}
    for s in base.values():
        counts[s] = counts.get(s, 0) + 1
    slugs = {}
    for n in npcs:
        s = base[n["TemplateId"]]
        if counts[s] > 1:
            s = f"{s}_{slugify(n.get('LocationMapId') or str(n['TemplateId']))}"
        slugs[n["TemplateId"]] = s
    return slugs


def main():
    os.makedirs(ASSETS_DIR, exist_ok=True)
    with open(NPCS_JSON, encoding="utf-8") as f:
        npcs = json.load(f)
    slugs = build_slugs(npcs)

    copied = 0
    for npc in npcs:
        slug = slugs[npc["TemplateId"]]
        for field, suffix in [("ImageLink", ""), ("BlobLink", "_blob"), ("RingLink", "_ring")]:
            link = npc.get(field)
            if not link:
                print(f"SKIP {npc['TemplateId']} {npc['Name']} {field}: not set")
                continue
            src = os.path.join(ART_CACHE, link.lstrip("/"))
            if not os.path.exists(src):
                print(f"SKIP {npc['TemplateId']} {npc['Name']} {field}: missing {src}")
                continue
            dst = os.path.join(ASSETS_DIR, f"{slug}{suffix}.png")
            shutil.copy2(src, dst)
            copied += 1

    print(f"Copied {copied} files for {len(npcs)} NPCs into {ASSETS_DIR}")


if __name__ == "__main__":
    main()
