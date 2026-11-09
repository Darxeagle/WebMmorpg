#!/usr/bin/env python3
"""The public decor registry, derived from the type table and the shipped sprites. The client draws no decor any more, so the registry
is for the toolkit only (map-agent / map-editor: which props a map may place and what they block); there is no client definitions file.

    python -B decor_registry.py            print the table (registry colour vs the mean of the shipped sprite)
    python -B decor_registry.py --check    exit 1 when the table is invalid, or when shared/maps/decor_registry.json is not exactly what the table + sprites give
    python -B decor_registry.py --write    rewrite that file

Source of truth: art/images/decor/types.json (the human-edited table) and art/images/decor/sprites/<sprite id>.png (the shipped sprites).
CLIENT-ONLY rows (types.json `client_only: true`, the `forest` group: the sprites the client used to lay a forest out of) are NOT public: this script skips them,
so no map agent or editor ever sees or places one.
Derived, never typed twice:
  shared/maps/decor_registry.json       the PUBLIC registry, version 1 (10_contract.md section 2): groups -> types {id, label, description, color,
                                        passable, shootThrough, footprint}; NO sprite files, NO sizes, NO variations

The BASE COLOUR of a type (and of a hidden variation) = the 8-bit sRGB mean of the pixels with alpha >= 0.5 of its own shipped sprite, each channel
rounded half up (decor_lib.base_colour_hex: the 8-bit sRGB mean of the opaque pixels, rounded half up). A type whose sprite
does not exist yet keeps the colour the current registry has; one that never had a colour makes --write fail.
"""
import argparse
import json
import os
import sys

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import decor_lib as dl  # noqa: E402

DESCRIPTION_MAX = 120
CLIENT_ONLY_GROUP = "forest"
# the checks of decor_validate.validate_sprite that a person may accept by eye (types.json sprite.overrides {check: reason}); the others never
OVERRIDABLE_CHECKS = ("ground_patch", "pale_shadow", "semi_share", "holes", "one_component", "edge_clip", "size_box", "foot_solid")
# words that must never reach an agent (contract section 2: no mention of variations, files or art)
FORBIDDEN_IN_DESCRIPTION = ("variation", ".png", "sprite", "atlas", "texture")


def validate_table(data):
    """Problems of the human-edited table (list of strings; empty = valid)."""
    problems = []
    ids, numbers = set(), set()
    if data.get("version") != 1:
        problems.append("types.json: version must be 1")
    for key in ("base_clauses", "prompt_version", "groups"):
        if key not in data:
            problems.append(f"types.json: missing '{key}'")
    if not (isinstance(data.get("sprite_scale", 1), int) and not isinstance(data.get("sprite_scale", 1), bool) and data.get("sprite_scale", 1) >= 1):
        problems.append("types.json: sprite_scale must be a whole number >= 1 (the library's pixel scale, decor_lib.sprite_specs)")
    stretch = data.get("sprite_stretch", 1)
    scale = data.get("sprite_scale", 1)
    if not (isinstance(stretch, int) and not isinstance(stretch, bool) and stretch >= 1) or (isinstance(scale, int) and scale % stretch != 0):
        problems.append("types.json: sprite_stretch must be a whole number >= 1 that divides sprite_scale (the part of the scale that is a plain stretch, decor_lib.make_sprite)")
    for g in data.get("groups", []):
        kinds = {dl.is_client_only(t) for t in g.get("types", [])}
        if len(kinds) > 1:
            problems.append(f"group {g.get('id')}: client-only and public rows must not share a group")
        if (g.get("id") == CLIENT_ONLY_GROUP) != (kinds == {True}):
            problems.append(f"group {g.get('id')}: the '{CLIENT_ONLY_GROUP}' group holds exactly the client-only rows")
    for g, t in dl.type_rows(data) if "groups" in data else []:
        tid = t.get("id", "?")
        if dl.is_client_only(t):                                    # never public: no flags, footprint, prompt or variations to leak; only what the client needs
            problems += validate_client_only(t)
            if tid in ids:
                problems.append(f"{tid}: duplicate id")
            ids.add(tid)
            if t.get("number") in numbers:
                problems.append(f"{tid}: duplicate number {t.get('number')}")
            numbers.add(t.get("number"))
            continue
        if isinstance(stretch, int) and stretch > 1 and t.get("sprite", {}).get("source") != "openai" and any(side % stretch != 0 for side in t.get("sprite", {}).get("box", [])):
            problems.append(f"{tid}: sprite.box {t['sprite']['box']} must be divisible by sprite_stretch {stretch}")
        for key in ("id", "number", "label", "description", "passable", "shootThrough", "footprint", "sprite", "prompt"):
            if key not in t:
                problems.append(f"{tid}: missing '{key}'")
        if tid in ids:
            problems.append(f"{tid}: duplicate id")
        ids.add(tid)
        for n in [t.get("number")] + [v.get("number") for v in t.get("variations", [])]:
            if n in numbers:
                problems.append(f"{tid}: duplicate number {n}")
            numbers.add(n)
        d = t.get("description", "")
        if not d or len(d) > DESCRIPTION_MAX:
            problems.append(f"{tid}: description must be 1..{DESCRIPTION_MAX} chars (is {len(d)})")
        if any(w in d.lower() for w in FORBIDDEN_IN_DESCRIPTION):
            problems.append(f"{tid}: description mentions variations/files/art")
        for flag in ("passable", "shootThrough"):
            if not isinstance(t.get(flag), bool):
                problems.append(f"{tid}: {flag} must be a boolean")
        fp = t.get("footprint", {})
        if fp.get("shape") == "ellipse":
            ok = fp.get("rx", 0) > 0 and fp.get("ry", 0) > 0 and set(fp) == {"shape", "rx", "ry"}
        elif fp.get("shape") == "rect":
            ok = fp.get("w", 0) > 0 and fp.get("h", 0) > 0 and set(fp) == {"shape", "w", "h"}
        else:
            ok = False
        if not ok:
            problems.append(f"{tid}: footprint must be ellipse {{rx, ry}} or rect {{w, h}} with positive numbers")
        box = t.get("sprite", {}).get("box")
        if not (isinstance(box, list) and len(box) == 2 and all(isinstance(x, int) and x > 0 for x in box)):
            problems.append(f"{tid}: sprite.box must be [w, h] integers")
        if t.get("sprite", {}).get("foot") not in ("round", "flat"):
            problems.append(f"{tid}: sprite.foot must be 'round' or 'flat'")
        if t.get("prompt", {}).get("base") not in data.get("base_clauses", {}):
            problems.append(f"{tid}: prompt.base names no base clause")
        problems += validate_sprite_exceptions(t)
        for v in t.get("variations", []):
            if v.get("id") in ids:
                problems.append(f"{v.get('id')}: duplicate id")
            ids.add(v.get("id"))
    return problems


def validate_client_only(t):
    """Problems of one client-only row (list of strings): its own small contract, and none of the public fields."""
    tid = t.get("id", "?")
    problems = []
    for key in ("id", "number", "label", "sprite"):
        if key not in t:
            problems.append(f"{tid}: client-only row is missing '{key}'")
    for key in ("passable", "shootThrough", "footprint", "prompt", "variations"):
        if key in t:
            problems.append(f"{tid}: a client-only row must not carry the public field '{key}'")
    sp = t.get("sprite", {})
    box = sp.get("box")
    if not (isinstance(box, list) and len(box) == 2 and all(isinstance(x, int) and x > 0 for x in box)):
        problems.append(f"{tid}: sprite.box must be [w, h] integers")
    if sp.get("foot") not in ("round", "flat"):
        problems.append(f"{tid}: sprite.foot must be 'round' or 'flat'")
    if sp.get("source") != "openai":
        problems.append(f"{tid}: a client-only sprite is made through decor_openai.py (sprite.source 'openai')")
    return problems + validate_sprite_exceptions(t)


def validate_sprite_exceptions(t):
    """Problems of a row's two recorded exceptions (list of strings), for a client-only AND a public row: a hand-set `sprite.pivot` (inside the box, with a
    `pivot_note` saying why) and `sprite.overrides` {check: reason} (only the checks in OVERRIDABLE_CHECKS, each with a reason)."""
    tid = t.get("id", "?")
    problems = []
    sp = t.get("sprite", {})
    box = sp.get("box")
    pv = sp.get("pivot")
    if pv is not None:
        if not (isinstance(pv, list) and len(pv) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in pv)
                and isinstance(box, list) and len(box) == 2 and 0 <= pv[0] <= box[0] and 0 <= pv[1] <= box[1]):
            problems.append(f"{tid}: sprite.pivot must be [x, y] px inside the box")
        if not sp.get("pivot_note"):
            problems.append(f"{tid}: a hand-set sprite.pivot needs a sprite.pivot_note saying why")
    for check, reason in sp.get("overrides", {}).items():
        if check not in OVERRIDABLE_CHECKS:
            problems.append(f"{tid}: sprite.overrides names '{check}', which cannot be overridden (one of {', '.join(OVERRIDABLE_CHECKS)})")
        if not (isinstance(reason, str) and reason.strip()):
            problems.append(f"{tid}: the override of '{check}' needs a reason")
    return problems


def sprite_mean(sprite_id):
    """'#rrggbb' base colour of a shipped sprite, or None when the file is missing."""
    p = os.path.join(dl.SPRITES, sprite_id + ".png")
    return dl.base_colour_hex(Image.open(p)) if os.path.isfile(p) else None


def current_registry_colours(path=None):
    path = path or dl.SHARED_REGISTRY
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return {t["id"]: t["color"] for g in data["groups"] for t in g["types"]}


def derive(data, fallback_colours=None):
    """-> (type colours {type id: hex}, ids of public types without a sprite). `fallback_colours` = the colours the current registry has, used
    for a type whose sprite does not exist yet. Hidden variations carry no colour (nothing reads one)."""
    fallback = fallback_colours or {}
    type_colours, missing = {}, []
    for _g, t in dl.public_rows(data):
        c = sprite_mean(t["id"])
        if c is None:
            missing.append(t["id"])
            c = fallback.get(t["id"])
        type_colours[t["id"]] = c
    return type_colours, missing


def format_registry(data, colours):
    """The canonical text of the public registry: one group per block, one type per line, two-space indent, trailing newline."""
    groups = []
    for g in data["groups"]:
        rows = []
        for t in g["types"]:
            if dl.is_client_only(t):                                # never in the public registry
                continue
            row = {"id": t["id"], "label": t["label"], "description": t["description"], "color": colours[t["id"]],
                   "passable": t["passable"], "shootThrough": t["shootThrough"], "footprint": t["footprint"]}
            rows.append("        " + json.dumps(row, ensure_ascii=False))
        if not rows:                                                # a group of client-only rows only is not public either
            continue
        groups.append("\n".join(["    {", f'      "id": {json.dumps(g["id"])},', f'      "label": {json.dumps(g["label"])},', '      "types": [',
                                 ",\n".join(rows), "      ]", "    }"]))
    return "\n".join(['{', '  "version": 1,', '  "groups": [', ",\n".join(groups), "  ]", "}"]) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--registry", default=dl.SHARED_REGISTRY)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="exit 1 when the table is invalid or the registry is stale")
    mode.add_argument("--write", action="store_true", help="write the registry")
    args = parser.parse_args()

    data = dl.load_types()
    problems = validate_table(data)
    for p in problems:
        print("TABLE:", p, file=sys.stderr)
    fallback = current_registry_colours(args.registry)
    tcol, missing = derive(data, fallback)
    print(f"{'type':<14}{'group':<10}{'registry':<12}{'sprite mean':<12}")
    reg_now = current_registry_colours(args.registry)
    for g, t in dl.type_rows(data):
        m = sprite_mean(t["id"])
        print(f"{t['id']:<14}{g['id']:<10}{'client-only' if dl.is_client_only(t) else reg_now.get(t['id'], '-'):<12}{m or '(no sprite yet)':<12}")
        for v in t.get("variations", []):
            print(f"  {v['id']:<12}{'(hidden)':<10}{'-':<10}{sprite_mean(v['id']) or '(no sprite yet)':<12}")
    no_colour = [i for i, c in tcol.items() if c is None]
    if args.write:
        if problems or no_colour:
            print(f"refusing to write: table problems {len(problems)}, no colour for {no_colour}", file=sys.stderr)
            return 1
        with open(args.registry, "w", encoding="utf-8", newline="\n") as f:
            f.write(format_registry(data, tcol))
        print(f"wrote {args.registry}")
        return 0
    stale = []
    if not no_colour and not problems:
        for path, text in ((args.registry, format_registry(data, tcol)),):
            if not os.path.isfile(path) or open(path, encoding="utf-8").read() != text:   # text mode: a checkout with core.autocrlf has CRLF here
                stale.append(path)
    if args.check:
        if problems or missing or no_colour or stale:
            if missing:
                print(f"NO SPRITE: {', '.join(missing)}", file=sys.stderr)
            if stale:
                print(f"STALE: {', '.join(os.path.relpath(s, dl.REPO) for s in stale)} (run with --write)", file=sys.stderr)
            return 1
        print("decor registry is up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main())
