"""decor_sheet.py - the review sheets of the decor pipeline (numpy + Pillow; system python 3.13). The contact sheet judged by eye is the LAST gate
(D10): every sprite that is accepted is looked at at 1x and 2x on the real ground tiles.

  python decor_sheet.py candidates --sprite haystack [--ids a,b] --out sheet.png
        one row per roll: raw 1024 | cut-out on magenta | the sprite WITHOUT the ground-patch trim (2x) | the sprite as shipped by the chain:
        1x meadow / dry_grass / dirt_road with the 72 px player, and 2x meadow. The label carries both ground_patch numbers and the verdict.
  python decor_sheet.py library --out sheet.png [--scale 2]
        the whole shipped library at game scale on meadow / dry_grass / dirt_road, next to the 72 px player and the 71x72 oak, 1x doubled
        (--scale 1 = true pixels, 2 = nearest-doubled).
  python decor_sheet.py selection --out sheet.png [--others 3]
        the accepted roll of every sprite and the best other candidates the chain ships without a FAIL (the lead's pick, D7).
  python decor_sheet.py rejected --out sheet.png [--spike-dir DIR]
        every roll that FAILS ground_patch before the trim (the stage-1 spike masters and the new candidates), 2x, with the measured numbers.

Scale: the ground is a flat square of a palette colour at WORLD scale (1 world px = 1 screen px at 1x, the project's token convention). The blob shadow is the game's (TokenSizing.shadow_radius = clamp(0.4 x width, 8, 36), alpha 0.35, smooth fade),
foreshortened by sin(pitch 50) on screen. A flat orthographic stand-in for the pitch-50 perspective camera: fine for colour, contrast and scale.
"""
import argparse
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import decor_lib as dl  # noqa: E402
import decor_validate as dv  # noqa: E402
from PIL import ImageFont  # noqa: E402

PLAYER = os.path.join(dl.REPO, "clientGodot", "assets", "player", "player_sprite.png")
OAK = os.path.join(dl.ART, "images", "clean72_node_tree.png")
GROUNDS = ("meadow", "dry_grass", "dirt_road")
PALETTE = os.path.join(dl.REPO, "shared", "maps", "ground_palette.json")  # the named ground colours: a zone is a polygon and a colour
GROUND_SIZE = 1024  # the flat ground square the sprites are placed on (world px)
SIN_PITCH = float(np.sin(np.deg2rad(50)))
BG = (38, 38, 42)
_cache = {}


def font(size, bold=False):
    for name in (["arialbd.ttf"] if bold else []) + ["arial.ttf", "calibri.ttf"]:
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default()


def ground_color(name):
    """The colour of the palette entry `name` (shared/maps/ground_palette.json); a mid green when the palette or the entry is missing."""
    try:
        with open(PALETTE, encoding="utf-8") as f:
            entries = {c["id"]: c["color"] for c in json.load(f)["colors"]}
        hexc = entries[name].lstrip("#")
        return tuple(int(hexc[i:i + 2], 16) for i in (0, 2, 4))
    except (OSError, KeyError, ValueError, TypeError):
        return (111, 138, 81)


def ground_world(name):
    """A flat square of the palette colour `name` (a ground zone is a polygon and a colour), at world scale."""
    if name not in _cache:
        _cache[name] = Image.new("RGB", (GROUND_SIZE, GROUND_SIZE), ground_color(name))
    return _cache[name]


def blob_shadow(canvas, foot_x, foot_y, width):
    """Darken `canvas` (RGBA PIL) with the game's blob shadow centred on the foot point."""
    r = float(np.clip(width * 0.4, 8, 36))
    ry = r * SIN_PITCH
    x0, x1 = int(foot_x - r) - 1, int(foot_x + r) + 2
    y0, y1 = int(foot_y - ry) - 1, int(foot_y + ry) + 2
    ys, xs = np.mgrid[y0:y1, x0:x1]
    d = np.hypot((xs + 0.5 - foot_x) / r, (ys + 0.5 - foot_y) / ry)
    t = np.clip((d - 0.35) / 0.65, 0, 1)
    alpha = 0.35 * (1 - t * t * (3 - 2 * t))
    arr = np.asarray(canvas).astype(np.float64)
    H, W = arr.shape[:2]
    cx0, cx1, cy0, cy1 = max(0, x0), min(W, x1), max(0, y0), min(H, y1)
    if cx1 > cx0 and cy1 > cy0:
        a = alpha[cy0 - y0:cy1 - y0, cx0 - x0:cx1 - x0]
        arr[cy0:cy1, cx0:cx1, :3] *= (1 - a)[..., None]
    canvas.paste(Image.fromarray(arr.astype(np.uint8), canvas.mode))


def scene(items, ground, size, origin=(180, 140), foot_off=14):
    """A ground window with the items standing on ONE foot line. items = [(PIL RGBA, centre x)]; shadows first, then the sprites."""
    W, H = size
    g = ground_world(ground)
    canvas = g.crop((origin[0], origin[1], origin[0] + W, origin[1] + H)).convert("RGBA")
    foot = H - foot_off
    for im, cx in items:
        blob_shadow(canvas, cx, foot, im.width)
    for im, cx in items:
        canvas.alpha_composite(im.convert("RGBA"), (int(round(cx - im.width / 2)), int(foot - im.height)))
    return canvas.convert("RGB")


def nearest(im, k):
    return im if k == 1 else im.resize((im.width * k, im.height * k), Image.NEAREST)


def label(img, text, fnt=None):
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, img.width, 13), fill=(20, 20, 20))
    d.text((3, 0), text, fill=(235, 235, 235), font=fnt or font(10))


def labelled(im, text):
    cell = Image.new("RGB", (im.width, im.height + 14), (0, 0, 0))
    cell.paste(im, (0, 14))
    label(cell, text)
    return cell


def on_magenta(img, size):
    bg = Image.new("RGBA", img.size, (190, 40, 170, 255))
    bg.alpha_composite(img)
    return bg.convert("RGB").resize((size, size), Image.LANCZOS)


def stack(cells, pad=4, title=None):
    """Lay out rows of labelled cells on a dark sheet."""
    cw = max(sum(c.width for c in row) + pad * (len(row) + 1) for row in cells)
    rh = [max(c.height for c in row) for row in cells]
    top = 22 if title else 4
    sheet = Image.new("RGB", (cw, top + sum(rh) + pad * len(cells)), BG)
    if title:
        ImageDraw.Draw(sheet).text((6, 4), title, fill=(255, 255, 255), font=font(12))
    y = top
    for row, h in zip(cells, rh):
        x = pad
        for c in row:
            sheet.paste(c, (x, y))
            x += c.width + pad
        y += h + pad
    return sheet


def win_for(sprite, ref_w=0):
    return (max(190, sprite.width + 110 + ref_w), max(110, sprite.height + 38))


def candidate_row(sprite_id, rid, spec, thumb=230):
    raw_p = os.path.join(dl.CANDS, sprite_id, "raw", rid + ".png")
    cut_p = os.path.join(dl.CANDS, sprite_id, "cut", rid + ".png")
    sp0, _m0, i0 = dl.process_roll(raw_p, cut_p, spec["box"], trim=False, foot=spec["foot"], scale=spec["scale"], stretch=spec["stretch"])
    sp1, _m1, i1 = dl.process_roll(raw_p, cut_p, spec["box"], trim=True, foot=spec["foot"], scale=spec["scale"], stretch=spec["stretch"])
    v0, v1 = dv.validate_sprite(sp0, spec, raw_path=raw_p), dv.validate_sprite(sp1, spec, raw_path=raw_p)
    raw = Image.open(raw_p).convert("RGB").resize((thumb, thumb), Image.LANCZOS)
    cut = dl.to_img(dl.load_rgba01(cut_p))
    cells = [labelled(raw, f"{rid} raw"), labelled(on_magenta(cut, thumb), f"{rid} cut-out on magenta")]
    pl = Image.open(PLAYER).convert("RGBA")
    win = win_for(sp1, pl.width + 24)
    cells.append(labelled(nearest(scene([(sp0, 70 + pl.width + sp0.width // 2)], "meadow", win_for(sp0)), 2),
                          f"NO trim 2x: gp {dv.check_value(v0, 'ground_patch')} {v0['verdict']}"))
    for g in GROUNDS:
        cells.append(labelled(scene([(pl, 24 + pl.width // 2), (sp1, 24 + pl.width + 22 + sp1.width // 2)], g, win), f"{g} 1x"))
    cells.append(labelled(nearest(scene([(pl, 24 + pl.width // 2), (sp1, 24 + pl.width + 22 + sp1.width // 2)], "meadow", win), 2),
                          f"as shipped 2x: gp {dv.check_value(v1, 'ground_patch')} {v1['verdict']} [{','.join(c['check'] for c in v1['checks'] if c['status'] in ('WARN', 'FAIL'))}]"))
    return cells, dict(id=rid, rate_raw=i0["rate_raw"], rate_trimmed=dv.check_value(v1, "ground_patch"), verdict_notrim=v0["verdict"], verdict=v1["verdict"], trim=i1.get("trim"))


def cmd_candidates(a):
    specs = dl.sprite_specs(dl.load_types())
    spec = specs[a.sprite]
    ids = a.ids.split(",") if a.ids else [e["id"] for e in dl.cf.read_jsonl(os.path.join(dl.CANDS, a.sprite, "rolls.jsonl"))]
    rows, summ = [], []
    for rid in ids:
        cells, s = candidate_row(a.sprite, rid, spec)
        rows.append(cells)
        summ.append(s)
    stack(rows, title=f"{a.sprite} candidates (box {spec['box']}): raw | cut-out | no-trim 2x | 1x on three grounds with the 72 px player | shipped 2x").save(a.out)
    print(json.dumps(summ, indent=1))


def library_items(specs):
    out = {}
    for sid in specs:
        p = os.path.join(dl.SPRITES, sid + ".png")
        if os.path.exists(p):
            out[sid] = Image.open(p).convert("RGBA")
    return out


def cmd_library(a):
    data = dl.load_types()
    specs = dl.sprite_specs(data)
    sp = library_items(specs)
    pl = Image.open(PLAYER).convert("RGBA")
    oak = Image.open(OAK).convert("RGBA")
    lines = []                                           # [(title, [(label, img)])]
    for g in data["groups"]:
        its = []
        for t in g["types"]:
            ids = [t["id"]] + [v["id"] for v in t.get("variations", [])]
            its += [(i, sp[i]) for i in ids if i in sp]
        lines.append((g["label"], its))
    rows = []
    for ground in GROUNDS:
        for title, its in lines:
            gap = 18
            width = 24 + pl.width + oak.width + 3 * gap + sum(im.width + gap for _i, im in its) + 20
            height = max([pl.height, oak.height] + [im.height for _i, im in its]) + 30
            x = 24 + pl.width // 2
            items = [(pl, x)]
            x += pl.width // 2 + gap + oak.width // 2
            items.append((oak, x))
            x += oak.width // 2 + gap
            for _i, im in its:
                items.append((im, x + im.width // 2))
                x += im.width + gap
            cell = nearest(scene(items, ground, (width, height), origin=(60, 60)), a.scale)
            rows.append([labelled(cell, f"{title}: {', '.join(i for i, _ in its)} | player 72 px, oak 71x72 | {ground} | {a.scale}x (nearest)")])
    stack(rows, title="decor library at game scale").save(a.out)
    print("library sheet", a.out)


def cmd_selection(a):
    """Per sprite: the accepted roll first (framed), then up to `--others` other candidates that the chain also ships without a FAIL, each as the
    shipped sprite at 2x on meadow with its roll id, wording number, the ground-patch rate before -> after the trim and the verdict. Needs candidates/."""
    data = dl.load_types()
    specs = dl.sprite_specs(data)
    manifest = {}
    if os.path.isfile(dl.MANIFEST):
        with open(dl.MANIFEST, encoding="utf-8") as f:
            manifest = json.load(f)["sprites"]
    rows = []
    for sid, spec in specs.items():
        path = os.path.join(dl.CANDS, sid, "rolls.jsonl")
        if not os.path.isfile(path):
            continue
        accepted = manifest.get(sid, {}).get("roll_id")
        items = []
        for e in dl.cf.read_jsonl(path):
            raw_p = os.path.join(dl.CANDS, sid, "raw", e["id"] + ".png")
            cut_p = os.path.join(dl.CANDS, sid, "cut", e["id"] + ".png")
            if not os.path.exists(cut_p):
                continue
            trig = manifest.get(sid, {}).get("trim_trigger") if e["id"] == accepted else None
            sp0, _m, i0 = dl.process_roll(raw_p, cut_p, spec["box"], trim=False, foot=spec["foot"], scale=spec["scale"], stretch=spec["stretch"])
            sp1, _m, i1 = dl.process_roll(raw_p, cut_p, spec["box"], trim=True, foot=spec["foot"], trigger=trig, scale=spec["scale"], stretch=spec["stretch"])
            v0, v1 = dv.validate_sprite(sp0, spec), dv.validate_sprite(sp1, spec)
            items.append((e["id"] == accepted, dv.check_value(v1, "ground_patch"), e, sp1, dv.check_value(v0, "ground_patch"), v1["verdict"]))
        keep = [i for i in items if i[0]] + sorted([i for i in items if not i[0] and i[5] != "FAIL"], key=lambda i: i[1])[:a.others]
        cells = []
        for acc, rate1, e, sp, rate0, verdict in keep:
            canvas = scene([(sp, (sp.width + 30) // 2)], "meadow", (sp.width + 30, sp.height + 30), origin=(100, 100), foot_off=6)
            cell = nearest(canvas, 2)
            cap = Image.new("RGB", (max(cell.width, 150), cell.height + 14 + 26), (20, 20, 20))
            cap.paste(cell, (0, 14))
            d = ImageDraw.Draw(cap)
            d.rectangle((0, 0, cap.width, 13), fill=(30, 120, 60) if acc else (20, 20, 20))
            d.text((3, 0), ("ACCEPTED " if acc else "") + e["id"], fill=(235, 235, 235), font=font(10))
            d.text((3, cell.height + 16), f"w{e['wording']}  gp {rate0} -> {rate1}  {verdict}", fill=(235, 235, 235), font=font(10))
            d.text((3, cell.height + 28), e["subject"][:int(cap.width / 4.6)], fill=(170, 170, 170), font=font(9))
            if acc:
                d.rectangle((0, 0, cap.width - 1, cap.height - 1), outline=(60, 200, 110))
            cells.append(cap)
        if cells:
            rows.append(cells)
    stack(rows, title="selection: the accepted roll of every sprite (green) and the best other candidates, shipped chain, 2x on meadow").save(a.out)
    print("selection sheet", a.out, len(rows), "sprites")


def reject_rows(spike_dir=None):
    """[(id, sprite PIL (no trim), flare, note)] of every roll that fails ground_patch before the trim: spike masters + new candidates."""
    data = dl.load_types()
    specs = dl.sprite_specs(data)
    spike_box = {"bush": specs["bush"]["box"], "bush_dry": specs["bush"]["box"], "haystack": specs["haystack"]["box"],
                 "bales": specs["hay_bales"]["box"], "signpost": specs["signpost"]["box"], "signpost_tall": specs["signpost"]["box"]}
    rows = []
    if spike_dir and os.path.isdir(spike_dir):
        verdicts = {}
        vp = os.path.join(spike_dir, "..", "verdicts.json")
        if os.path.exists(vp):
            verdicts = json.load(open(vp, encoding="utf-8"))
        for fn in sorted(os.listdir(spike_dir)):
            if not fn.endswith("__master_trim.png"):
                continue
            rid = fn[: -len("__master_trim.png")]
            m = Image.open(os.path.join(spike_dir, fn)).convert("RGBA")
            gp = dl.flare_of_image(m)
            if gp["rate"] > dv.RATE_FAIL:
                subject = rid.split("_", 1)[1].rsplit("_P", 1)[0]
                sp, _ = dl.make_sprite(m, spike_box.get(subject, specs["bush"]["box"]), scale=specs["bush"]["scale"])
                rows.append((("spike " + rid), sp, gp["rate"], verdicts.get(rid, {}).get("note", "")))
    if os.path.isdir(dl.CANDS):
        for sid in sorted(os.listdir(dl.CANDS)):
            for e in dl.cf.read_jsonl(os.path.join(dl.CANDS, sid, "rolls.jsonl")):
                raw_p = os.path.join(dl.CANDS, sid, "raw", e["id"] + ".png")
                cut_p = os.path.join(dl.CANDS, sid, "cut", e["id"] + ".png")
                if not os.path.exists(cut_p):
                    continue
                sp, _m, info = dl.process_roll(raw_p, cut_p, specs[sid]["box"], trim=False, foot=specs[sid]["foot"], scale=specs[sid]["scale"], stretch=specs[sid]["stretch"])
                if info["rate_raw"] > dv.RATE_FAIL:
                    rows.append((e["id"], sp, info["rate_raw"], f"w{e['wording']}: {e['subject'][:60]}"))
    return rows


def cmd_rejected(a):
    rows = reject_rows(a.spike_dir)
    cols = 5
    cells = []
    for rid, sp, fl, note in rows:
        canvas = scene([(sp, (sp.width + 60) // 2)], "meadow", (sp.width + 60, sp.height + 40), origin=(100, 100), foot_off=8)
        cell = labelled(nearest(canvas, 2), f"{rid[:30]}")
        padded = Image.new("RGB", (cell.width, cell.height + 28), (20, 20, 20))
        padded.paste(cell, (0, 0))
        d = ImageDraw.Draw(padded)
        d.text((3, cell.height + 2), f"rate {fl:.2f} (FAIL > {dv.RATE_FAIL})", fill=(255, 150, 120), font=font(10))
        d.text((3, cell.height + 14), note[:int(cell.width / 4.6)], fill=(200, 200, 200), font=font(9))
        cells.append(padded)
    grid = []
    for i in range(0, len(cells), cols):
        grid.append(cells[i:i + cols])
    stack(grid, title=f"{len(rows)} rolls rejected for ground_patch before the trim (rate > {dv.RATE_FAIL}); 2x nearest, meadow, the game's blob shadow").save(a.out)
    print(f"{len(rows)} rolls on the rejected sheet", a.out)
    with open(os.path.splitext(a.out)[0] + ".json", "w", encoding="utf-8") as f:
        json.dump([dict(id=r[0], rate=round(r[2], 2), note=r[3]) for r in rows], f, indent=1)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="mode", required=True)
    c = sub.add_parser("candidates")
    c.add_argument("--sprite", required=True)
    c.add_argument("--ids", default=None)
    c.add_argument("--out", required=True)
    lb = sub.add_parser("library")
    lb.add_argument("--out", required=True)
    lb.add_argument("--scale", type=int, default=2)
    sl = sub.add_parser("selection")
    sl.add_argument("--out", required=True)
    sl.add_argument("--others", type=int, default=3)
    rj = sub.add_parser("rejected")
    rj.add_argument("--out", required=True)
    rj.add_argument("--spike-dir", default=None)
    a = ap.parse_args()
    {"candidates": cmd_candidates, "library": cmd_library, "rejected": cmd_rejected, "selection": cmd_selection}[a.mode](a)
