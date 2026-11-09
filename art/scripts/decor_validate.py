"""decor_validate.py - validator of the decor sprite pipeline (numpy + scipy + Pillow; system python 3.13).

A list of checks, each {check, value, status PASS|WARN|FAIL|INFO, note}, a verdict (FAIL if any FAIL, else WARN if
any WARN, else PASS). It is a gate for gross defects, not an art critic: the contact sheet judged by eye (decor_sheet.py) stays the last gate.

  python decor_validate.py                       every shipped sprite in art/images/decor/sprites against art/images/decor/types.json
  python decor_validate.py a.png b.png --sprite haystack     any files against one sprite's spec (box)
  python decor_validate.py --spike DIR           ground-patch calibration table over the stage-1 spike's `*__master_trim.png` files + verdicts.json

Checks on the shipped sprite (game size, RGBA, trimmed to the alpha box, no padding). The px AREAS below (one_component 8 / 25, holes 20 / 60)
are the values at the library's first scale; the spec's `scale` (types.json `sprite_scale`, 2 since D18) multiplies them by scale^2:
  master_square / backdrop_plain   the raw 1024 generation it came from: square 1024x1024, backdrop plain (dE76 p95 of the outer ring)   [FAIL]
  alpha_present                    has transparent and opaque pixels                                                                    [FAIL]
  edge_clip                        the left / right / top edge is not a hard cut: share of fully opaque pixels along each edge          [WARN/FAIL]
  one_component                    one main piece; a detached piece >= 8 px WARN, >= 25 px FAIL (specks < 8 px are dropped by the chain) [WARN/FAIL]
  holes                            enclosed see-through holes (px of the biggest)                                                       [WARN/FAIL]
  semi_share                       share of semi-transparent pixels (0.05 < alpha < 0.95) of the opaque ones                            [WARN/FAIL]
  pale_shadow                      pale_shadow_share: pale, weakly coloured mass in the bottom 30 % (a baked contact shadow / ground disc) [WARN/FAIL]
  ground_patch    (D10)            base_flare rate: how fast the silhouette widens going DOWN in the lower 30 % of its height, in units of body
                                   width per body height (decor_lib.base_flare, canonical analysis size). A box is 0, a dome ~0.5, a straight
                                   cone 1, a round bush negative; a baked straw skirt, leaf litter or soil mound is a thin flat flare at the
                                   foot and measures >= 3.4                                                                          [WARN/FAIL]
  foot_solid                       the lowest rows are opaque (a faint smudge is not a foot)                                            [FAIL]
  size_box                         fits the type's sprite box and fills it in one dimension                                             [WARN/FAIL]
  base_colour                      the base colour (mean of alpha >= 0.5) is computable                                                 [FAIL]
  text                             INFO: signs must be blank, a manual gate (a metric cannot prove "no letters")

OVERRIDES: a type's types.json row may carry `sprite.overrides` {check: reason}: a WARN / FAIL of that check, judged a false positive BY EYE (a stepped fir
cone and drooping fern fronds read as a "skirt" to ground_patch), becomes status OVERRIDE, which fails nothing. It stays on record: the check keeps its measured
value, the status it would have had (`was`) and the reason, and the manifest row lists it. Only the checks in decor_registry.OVERRIDABLE_CHECKS can be overridden.

Thresholds are PROVISIONAL like the ground's. ground_patch calibration (the 44 stage-1 spike masters, `--spike`, rate at the 160 px analysis
size; the table is in art/images/decor/README.md): clean sprites (bale stacks 0.5-0.9, signposts 0, round bushes -0.6..0.3, an ideal cone 1.3) and
every baked patch (straw-skirt haystacks 3.4-5.6, signpost soil mounds 7.6-9.9, litter dry bushes 9.6-11, a bush with a baked grass line 4.3-12);
the gap 0.91 .. 3.44 is split at RATE_WARN 1.8 / RATE_FAIL 2.5. Both pasted examples fail (S1_haystack_P2_r1 5.21, S2_bush_dry_P2_r1 9.64).
"""
import argparse
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import decor_lib as dl  # noqa: E402

RATE_WARN = 1.8
RATE_FAIL = 2.5
PALE_WARN = 0.03
PALE_FAIL = 0.08


def status(v, warn, fail, higher_is_bad=True):
    if higher_is_bad:
        return "FAIL" if v > fail else ("WARN" if (warn is not None and v > warn) else "PASS")
    return "FAIL" if v < fail else ("WARN" if (warn is not None and v < warn) else "PASS")


def pale_shadow_share(rgba01, frac=0.30):
    """Share of the visible mass (alpha > 0.05, alpha weighted) of the bottom `frac` rows that is light (L >= 58) and weakly coloured
    (chroma < 16): the signature of a baked pale contact shadow / ground disc. A coloured object (straw, foliage, wood) scores about 0."""
    rgb, a = rgba01[..., :3], rgba01[..., 3]
    y0 = int(a.shape[0] * (1 - frac))
    lab = dl.lab_of(rgb[y0:])
    aa = a[y0:]
    pale = (lab[..., 0] >= 58) & (np.hypot(lab[..., 1], lab[..., 2]) < 16) & (aa > 0.05)
    tot = float((aa * (aa > 0.05)).sum())
    return float((aa * pale).sum() / tot) if tot > 0 else 0.0


def components_and_holes(a):
    solid = a >= 0.5
    lab, n = ndi.label(solid)
    sizes = [int(s) for s in ndi.sum(np.ones_like(a), lab, range(1, n + 1))] if n else []
    main = max(sizes) if sizes else 0
    others = sorted(sizes, reverse=True)[1:] if sizes else []
    holes = ndi.binary_fill_holes(solid) & ~solid
    hl, hn = ndi.label(holes)
    hsizes = [int(s) for s in ndi.sum(np.ones_like(a), hl, range(1, hn + 1))] if hn else []
    return dict(main_px=main, detached=others, hole_count=hn, hole_max=max(hsizes) if hsizes else 0)


def edge_clip_share(a):
    """Largest share of fully opaque (alpha >= 0.97) pixels along the left column, the right column and the top row."""
    h, w = a.shape
    return float(max((a[:, 0] >= 0.97).mean(), (a[:, -1] >= 0.97).mean(), (a[0] >= 0.97).mean()))


def validate_sprite(sprite, spec=None, raw_path=None, name=""):
    """Run every check on a PIL RGBA sprite. spec = a sprite spec from decor_lib.sprite_specs (the box) or None. raw_path = the raw 1024 master."""
    img = sprite.convert("RGBA")
    arr = np.asarray(img).astype(np.float64) / 255.0
    a = arr[..., 3]
    w, h = img.size
    checks = []

    def add(check, value, st, note):
        reason = (spec or {}).get("overrides", {}).get(check)
        if reason and st in ("WARN", "FAIL"):
            checks.append(dict(check=check, value=value, status="OVERRIDE", was=st, reason=reason, note=f"{note} | {st} OVERRIDDEN by eye: {reason}"))
        else:
            checks.append(dict(check=check, value=value, status=st, note=note))

    if raw_path:
        raw = Image.open(raw_path)
        add("master_square", f"{raw.size[0]}x{raw.size[1]}", "PASS" if raw.size == (1024, 1024) else "FAIL", "the raw generation is a square 1024 master")
        bd = dl.backdrop_stats(dl.load_rgb01(raw_path))
        add("backdrop_plain", round(bd["dE_p95"], 2), status(bd["dE_p95"], 3.0, 6.0), "dE76 p95 of the outer ring of the raw against its median (a plain backdrop)")
    solid = int((a >= 0.5).sum())
    add("alpha_present", f"{solid} opaque / {int((a < 0.05).sum())} clear", "PASS" if solid > 0 and (a < 0.05).sum() > 0 else "FAIL", "the sprite has opaque and transparent pixels")
    ec = edge_clip_share(a)
    add("edge_clip", round(ec, 2), status(ec, 0.6, 0.9), "share of fully opaque pixels along the left / right / top edge (a hard crop of the object)")
    ch = components_and_holes(a)
    det = ch["detached"]
    big = max(det) if det else 0
    k2 = (spec.get("scale", 1) if spec else 1) ** 2         # the px AREAS below are tuned at scale 1 (types.json sprite_scale) and grow with scale^2
    add("one_component", f"main {ch['main_px']} px, detached {len(det)} (max {big})", "FAIL" if big >= 25 * k2 else ("WARN" if big >= 8 * k2 else "PASS"),
        f"one main piece; a detached piece of {8 * k2}+ px WARN, {25 * k2}+ px FAIL")
    add("holes", f"{ch['hole_count']} holes, max {ch['hole_max']} px", status(ch["hole_max"], 20 * k2, 60 * k2), "enclosed see-through holes: leaf gaps are fine, big ones are a cut-out defect")
    semi = float(((a > 0.05) & (a < 0.95)).sum() / max(1, solid))
    add("semi_share", round(semi, 3), status(semi, 0.30, 0.50), "semi-transparent pixels as a share of the opaque ones")
    pale = pale_shadow_share(arr)
    add("pale_shadow", round(pale, 3), status(pale, PALE_WARN, PALE_FAIL), "pale weakly coloured mass in the bottom 30 % (a baked contact shadow or ground disc)")
    gp = dl.flare_of_image(img)
    add("ground_patch", round(gp["rate"], 2), status(gp["rate"], RATE_WARN, RATE_FAIL),
        f"base flare rate: how fast the silhouette widens going down in the lower 30 % (box 0, cone 1; at {gp['rate_at']:.2f} of the height, ratio {gp['flare']:.2f}); > {RATE_FAIL} = a baked skirt, litter or mound")
    ys = np.where(a > 8 / 255)[0]
    low = a[max(0, ys.max() - 1):ys.max() + 1] if len(ys) else a[-2:]
    fs = int((low >= 0.5).sum())
    add("foot_solid", fs, "PASS" if fs >= 2 else "FAIL", "opaque pixels in the lowest 2 rows (a faint smudge is not a foot)")
    if spec:
        bw, bh = spec["box"]
        fits = w <= bw and h <= bh
        fills = max(w / bw, h / bh) >= 0.9
        add("size_box", f"{w}x{h} in {bw}x{bh}", "FAIL" if not fits else ("WARN" if not fills else "PASS"), "fits the type's box and fills it in one dimension")
    bc = dl.base_colour_hex(img)
    add("base_colour", bc or "none", "PASS" if bc else "FAIL", "mean of the pixels with alpha >= 0.5 is computable")
    add("text", "manual", "INFO", "signs must be blank: no letters, judged by eye")
    verdict = "FAIL" if any(c["status"] == "FAIL" for c in checks) else ("WARN" if any(c["status"] == "WARN" for c in checks) else "PASS")
    return dict(file=name, size=[w, h], base_colour=bc, ground_patch=gp, checks=checks, verdict=verdict)


def check_value(v, name):
    for c in v["checks"]:
        if c["check"] == name:
            return c["value"]
    return None


def summary_line(v):
    bad = [c["check"] for c in v["checks"] if c["status"] in ("FAIL", "WARN")]
    over = [c["check"] for c in v["checks"] if c["status"] == "OVERRIDE"]
    return (f"{v['verdict']:4s} {v['size'][0]}x{v['size'][1]} base {v['base_colour']}  gp {check_value(v, 'ground_patch')}  pale {check_value(v, 'pale_shadow')}  "
            f"semi {check_value(v, 'semi_share')}" + (f"  [{','.join(bad)}]" if bad else "") + (f"  (overridden by eye: {','.join(over)})" if over else ""))


def manifest_row(v):
    """The compact validator record kept in manifest.json."""
    row = dict(verdict=v["verdict"], summary=summary_line(v), values={c["check"]: c["value"] for c in v["checks"]},
               warn_or_fail={c["check"]: c["status"] for c in v["checks"] if c["status"] in ("WARN", "FAIL")})
    over = {c["check"]: dict(was=c["was"], measured=c["value"], reason=c["reason"]) for c in v["checks"] if c["status"] == "OVERRIDE"}
    if over:
        row["overridden"] = over
    return row


def print_report(v):
    print(f"== {v['file']} {v['size'][0]}x{v['size'][1]} base {v['base_colour']} -> {v['verdict']}")
    for c in v["checks"]:
        print(f"   {c['status']:4} {c['check']:15} {str(c['value']):>26}  {c['note']}")


def spike_table(folder, verdicts_path=None):
    """ground_patch over the stage-1 spike masters (trimmed 1024-scale cut-outs): the calibration evidence."""
    verdicts = {}
    vp = verdicts_path or os.path.join(folder, "..", "verdicts.json")
    if os.path.exists(vp):
        with open(vp, encoding="utf-8") as f:
            verdicts = json.load(f)
    rows = []
    for fn in sorted(os.listdir(folder)):
        if not fn.endswith("__master_trim.png"):
            continue
        rid = fn[: -len("__master_trim.png")]
        gp = dl.flare_of_image(Image.open(os.path.join(folder, fn)).convert("RGBA"))
        rows.append((rid, verdicts.get(rid, {}).get("verdict", "?"), gp["rate"], status(gp["rate"], RATE_WARN, RATE_FAIL), verdicts.get(rid, {}).get("note", "")))
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="*")
    ap.add_argument("--sprite", default=None, help="sprite id whose box the files are checked against")
    ap.add_argument("--spike", default=None, help="folder of *__master_trim.png (stage-1 spike) for the ground_patch calibration table")
    ap.add_argument("--json", default=None)
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()
    if a.spike:
        for rid, ver, fl, st, note in spike_table(a.spike):
            print(f"{rid:26s} {ver:16s} rate {fl:5.2f} {st:4s} {note[:70]}")
        sys.exit(0)
    specs = dl.sprite_specs(dl.load_types())
    jobs = []
    if a.files:
        for f in a.files:
            jobs.append((f, specs.get(a.sprite) if a.sprite else None, None))
    else:
        for sid, spec in specs.items():
            p = os.path.join(dl.SPRITES, sid + ".png")
            if os.path.exists(p):
                m = os.path.join(dl.MASTERS, sid + ".png")
                jobs.append((p, spec, m if os.path.exists(m) and spec.get("source") != "openai" else None))     # an OpenAI master is a 1408 px picture, not a 1024 square
    outs, bad = [], False
    for path, spec, raw in jobs:
        v = validate_sprite(Image.open(path), spec, raw_path=raw, name=os.path.basename(path))
        outs.append(v)
        bad |= v["verdict"] == "FAIL"
        if not a.quiet:
            print_report(v)
    for v in outs:
        print(f"{v['file']:22s} {summary_line(v)}")
    if a.json:
        with open(a.json, "w", encoding="utf-8") as fh:
            json.dump(outs, fh, indent=1)
    sys.exit(1 if bad else 0)
