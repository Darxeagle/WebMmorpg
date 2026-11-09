"""decor_lib.py - shared helpers of the decor sprite pipeline (numpy + scipy + Pillow; system python 3.13).

Decor = camera-facing billboard props (bushes, haystacks, signs, firewood) that the map data places one by one. This file is the library the
other decor_*.py scripts import: the source table (types.json), the prompt, ComfyUI (generation + cut-out), and the chain from a raw
1024 generation to a shipped sprite:

    raw 1024 (master) --BiRefNet_toonout--> cut-out RGBA 1024
        -> clean (specks, holes, baked pale shadow) -> ground-patch trim (D10) -> defringe -> trim to the alpha box
        -> premultiplied reduce to the type's box -> drop game-scale specks -> colour-bleed the transparent pixels

Reuse: the colour maths come from colour_lib and the ComfyUI runner from comfy_lib;
what is new here is only what a sprite needs and a tile does not. Style S1 (soft gouache, no outline), decisions D2/D7/D10 in
.claude/design/decor/01_decisions.md, the binding contract in .claude/design/decor/10_contract.md.

D10 (the user's rule): NO baked ground patch under an object. `base_flare` measures it (the silhouette is wider just above the foot than at
the waist above it: a straw skirt, leaf litter, a soil mound), `trim_ground_patch` cuts it off when the rest of the sprite is good, and
decor_validate.py FAILS what is left.
"""
import hashlib
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
import uuid

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import comfy_lib as cf  # noqa: E402  (ComfyUI runner, jsonl helpers, prompt_version)
import colour_lib as gt  # noqa: E402  (colour maths)

ART = os.path.normpath(os.path.join(HERE, ".."))
REPO = os.path.normpath(os.path.join(ART, ".."))
DECOR = os.path.join(ART, "images", "decor")
TYPES_PATH = os.path.join(DECOR, "types.json")
MASTERS = os.path.join(DECOR, "masters")        # the accepted raw 1024 generations (source of truth, not byte-reproducible)
CUTOUTS = os.path.join(DECOR, "cutouts")        # their BiRefNet RGBA cut-outs (so that a sprite can be rebuilt without the GPU)
SPRITES = os.path.join(DECOR, "sprites")        # the shipped game-size sprites <sprite id>.png
MANIFEST = os.path.join(DECOR, "manifest.json")
GEN_LOG = os.path.join(DECOR, "generation_log.jsonl")
CANDS = os.path.join(DECOR, "candidates")       # scratch: every roll's raw / cut-out / sprite until accepted or pruned
PIPELINE = os.path.join(ART, "pipelines", "decor_sprite.json")
CUTOUT_PIPELINE = os.path.join(ART, "pipelines", "decor_cutout.json")
SHARED_REGISTRY = os.path.join(REPO, "shared", "maps", "decor_registry.json")

ALPHA_SOLID = 128            # 8-bit alpha of "alpha >= 0.5" (the base-colour rule, contract section 2)
CUT_MODEL = "BiRefNet_toonout"


# ----------------------------------------------------------------------------- the source table (types.json)
def load_types(path=None):
    with open(path or TYPES_PATH, encoding="utf-8") as f:
        return json.load(f)


def type_rows(data):
    """(group dict, type dict) of every type, in file order."""
    return [(g, t) for g in data["groups"] for t in g["types"]]


def is_client_only(t):
    """True for a row of the CLIENT-ONLY forest group (types.json `client_only: true`): its sprite is packed into the atlas, but the row never reaches the
    public decor registry (decor_registry.py skips it), so no map agent can place it."""
    return bool(t.get("client_only"))


def public_rows(data):
    """(group, type) of every PUBLIC type: what the decor registry and DecorDefs are built from (type_rows without the client-only rows)."""
    return [(g, t) for g, t in type_rows(data) if not is_client_only(t)]


def sprite_specs(data):
    """{sprite id: spec} for every sprite the library needs: each type's own look (sprite id = type id) and each hidden variation.
    spec = {id, type, kind 'own'|'variation', group, number, subject, base (clause text), base_key, box [w, h], scale, label, client_only,
    overrides {check: reason} (validator checks a person accepted by eye), pivot [x, y] or None (a hand-set pivot, else the scan's), pivot_note}. A client-only row
    has no `prompt` block (its prompt is decor_openai.py's FOREST table): subject = its label, no base clause. A variation
    inherits the type's box and prompt fields it does not name. `scale` = the table's `sprite_scale` (pixel scale of the whole library, 1 if
    the table has none): the boxes are in px at that scale, and make_sprite / the validator grow their px thresholds with it. `stretch` = the
    table's `sprite_stretch` (1 if none): how much of that scale is a plain stretch of the first library's pictures (no new detail), see make_sprite."""
    out = {}
    for g, t in type_rows(data):
        prompt = t.get("prompt", {})
        own = dict(id=t["id"], type=t["id"], kind="own", group=g["id"], number=t["number"], label=t["label"], box=list(t["sprite"]["box"]),
                   scale=data.get("sprite_scale", 1), stretch=data.get("sprite_stretch", 1),
                   subject=prompt.get("subject", t["label"]), base_key=prompt.get("base"), foot=t["sprite"].get("foot", "round"), source=t["sprite"].get("source", "master"),
                   client_only=is_client_only(t), overrides=dict(t["sprite"].get("overrides", {})), pivot=t["sprite"].get("pivot"), pivot_note=t["sprite"].get("pivot_note"))
        own["base"] = data["base_clauses"].get(own["base_key"], "")
        out[own["id"]] = own
        for v in t.get("variations", []):
            p = v.get("prompt", {})
            spec = dict(own, id=v["id"], kind="variation", number=v["number"], label=v.get("label", v["id"]), box=list(v.get("box", own["box"])),
                        subject=p.get("subject", own["subject"]), base_key=p.get("base", own["base_key"]))
            spec["base"] = data["base_clauses"][spec["base_key"]]
            out[spec["id"]] = spec
    return out


# ----------------------------------------------------------------------------- the prompt
def load_template(path=None):
    with open(path or PIPELINE, encoding="utf-8") as f:
        return json.load(f)


def build_workflow(tpl, subject, base, seed, size=1024, name="x"):
    """Fill the template: <SUBJECT> and <BASE> in node 4, the seed, the latent size, the file prefix. Returns (workflow for /prompt, prompt text)."""
    wf = json.loads(json.dumps(tpl))
    for node in wf.values():
        node.pop("_meta", None)
    text = wf["4"]["inputs"]["prompt"]
    if "<SUBJECT>" not in text or "<BASE>" not in text:
        raise SystemExit("template has no <SUBJECT>/<BASE> placeholder in node 4")
    text = text.replace("<SUBJECT>", subject).replace("<BASE>", base)
    wf["4"]["inputs"]["prompt"] = text
    wf["6"]["inputs"]["width"] = wf["6"]["inputs"]["height"] = int(size)
    wf["7"]["inputs"]["seed"] = int(seed)
    wf["9"]["inputs"]["filename_prefix"] = wf["9"]["inputs"]["filename_prefix"].replace("<name>", name)
    return wf, text


# ----------------------------------------------------------------------------- ComfyUI: generation and cut-out
def generate(subject, base, seed, out_path, name="x", size=1024, tpl=None):
    """One Z-Image Turbo roll -> out_path (raw RGB 1024). Returns dict(seconds, prompt, prompt_sha, prompt_version, comfy_file)."""
    tpl = tpl or load_template()
    wf, text = build_workflow(tpl, subject, base, seed, size, name)
    secs, _pid, fn = cf.run(wf, out_path)
    return dict(seconds=secs, prompt=text, prompt_sha=cf.prompt_sha(text), prompt_version=cf.prompt_version(tpl), comfy_file=fn)


def upload_input(path, name):
    """POST /upload/image (multipart): the file lands in ComfyUI's input folder as `name` (overwrite). Returns the stored name."""
    boundary = uuid.uuid4().hex
    with open(path, "rb") as f:
        data = f.read()
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: image/png\r\n\r\n").encode() \
        + data + (f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n").encode()
    req = urllib.request.Request(cf.COMFY + "/upload/image", data=body, headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
    return json.load(urllib.request.urlopen(req, timeout=60))["name"]


def cutout(raw_path, out_path, name="x"):
    """BiRefNet_toonout cut-out of a raw generation -> out_path (RGBA 1024). Returns the seconds."""
    wf = load_template(CUTOUT_PIPELINE)
    for node in wf.values():
        node.pop("_meta", None)
    wf["1"]["inputs"]["image"] = upload_input(raw_path, f"decor_{name}.png")
    wf["3"]["inputs"]["filename_prefix"] = wf["3"]["inputs"]["filename_prefix"].replace("<name>", name)
    secs, _pid, _fn = cf.run(wf, out_path)
    return secs


# ----------------------------------------------------------------------------- pixels
def load_rgb01(path):
    return np.asarray(Image.open(path).convert("RGB"), dtype=np.float64) / 255.0


def load_rgba01(path):
    return np.asarray(Image.open(path).convert("RGBA"), dtype=np.float64) / 255.0


def to_img(rgba01):
    return Image.fromarray((np.clip(rgba01, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA")


def lab_of(rgb01):
    return gt.rgb_to_lab(np.asarray(rgb01, dtype=np.float32)).astype(np.float64)


def dE(rgb1, rgb2):
    return gt.delta_e(rgb1, rgb2)


def backdrop_stats(raw_rgb01, ring=24):
    """Median colour and spread (dE76 p95 / max against the median) of the outer `ring` px of the raw generation: the plain backdrop."""
    h, w, _ = raw_rgb01.shape
    m = np.zeros((h, w), bool)
    m[:ring, :] = m[-ring:, :] = m[:, :ring] = m[:, -ring:] = True
    px = raw_rgb01[m]
    med = np.median(px, 0)
    lab = lab_of(px[:: max(1, len(px) // 2000)])
    de = np.linalg.norm(lab - lab_of(med.reshape(1, 3))[0], axis=-1)
    return dict(median=med.tolist(), median_hex=gt.rgb_to_hex(med), dE_p95=float(np.percentile(de, 95)), dE_max=float(de.max()))


def bbox_of(alpha, thr=8 / 255):
    ys, xs = np.where(alpha > thr)
    if not len(ys):
        raise ValueError("empty alpha")
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def keep_main_components(alpha, min_frac=0.02, thr=0.5):
    """Drop detached specks: keep the connected components (alpha > thr) that are at least min_frac of the biggest one. Returns
    (alpha, components before, components removed)."""
    lab, n = ndi.label(alpha > thr)
    if n <= 1:
        return alpha, n, 0
    sizes = ndi.sum(np.ones_like(alpha), lab, range(1, n + 1))
    keep = [i + 1 for i, s in enumerate(sizes) if s >= min_frac * sizes.max()]
    grown = ndi.binary_dilation(np.isin(lab, keep), iterations=3)
    return np.where(grown, alpha, 0.0), n, n - len(keep)


def fill_holes(alpha, rgb, backdrop, thr=0.5, backdrop_dE=14.0):
    """Fill holes of the 0.5 mask that are a cut-out DEFECT. A hole whose colour is the backdrop colour is a real see-through gap (between
    stems or leaves) and stays transparent. Returns (alpha, filled regions, filled px)."""
    solid = alpha > thr
    holes = ndi.binary_fill_holes(solid) & ~solid
    if holes.any():
        far = np.linalg.norm(lab_of(rgb) - lab_of(np.asarray(backdrop).reshape(1, 3))[0], axis=-1) > backdrop_dE
        holes = holes & far
    return np.where(holes, 1.0, alpha), int(ndi.label(holes)[1]), int(holes.sum())


def strip_baked_shadow(rgba01, backdrop, bottom_frac=0.30, max_chroma=7.0, min_L=45.0, backdrop_dE=34.0):
    """Z-Image likes to draw a soft grey contact shadow under the object and BiRefNet keeps part of it as semi-transparent grey. The game draws
    its own blob shadow, so a baked one goes: in the bottom `bottom_frac` of the alpha box remove pixels that are the backdrop colour darkened
    (neutral, fairly light, near the backdrop) or soft + light + weakly coloured. Returns (rgba, removed px)."""
    rgb, a = rgba01[..., :3], rgba01[..., 3].copy()
    ys, xs = np.where(a > 8 / 255)
    if not len(ys):
        return rgba01, 0
    y0, y1 = ys.min(), ys.max() + 1
    ystart = int(y1 - bottom_frac * (y1 - y0))
    lab = lab_of(rgb)
    chroma = np.hypot(lab[..., 1], lab[..., 2])
    dist = np.linalg.norm(lab - lab_of(np.asarray(backdrop).reshape(1, 3))[0], axis=-1)
    cand = (a > 0.02) & (chroma < max_chroma) & (lab[..., 0] >= min_L) & (dist < backdrop_dE)
    cand |= (a > 0.02) & (a < 0.9) & (chroma < 16) & (lab[..., 0] >= 58) & (dist < 42)
    cand[:ystart] = False
    removed = int(cand.sum())
    a[cand] = 0.0
    near = ndi.binary_dilation(cand, iterations=2) & (a > 0.02) & (a < 0.6) & (chroma < max_chroma + 4) & (lab[..., 0] >= min_L - 5)
    near[:ystart] = False
    a[near] = 0.0
    return np.concatenate([rgb, a[..., None]], -1), removed + int(near.sum())


def defringe(rgba01, solid_thr=0.97, erode=1):
    """Alpha bleeding: every pixel whose alpha < solid_thr takes the colour of the nearest (eroded) solid pixel. Kills the backdrop-colour halo
    BiRefNet leaves in the soft edge and gives transparent pixels a sane colour for mipmaps and linear filtering. Alpha untouched."""
    rgb, a = rgba01[..., :3], rgba01[..., 3]
    solid = ndi.binary_erosion(a >= solid_thr, iterations=erode)
    if solid.sum() < 16:
        return rgba01
    idx = ndi.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    bled = rgb[idx[0], idx[1]]
    out = np.where((a < solid_thr)[..., None] | ~solid[..., None], bled, rgb)
    return np.concatenate([out, a[..., None]], -1)


def bleed_transparent(img, src_alpha=0.05):
    """Atlas / mip hygiene after the resize: (almost) transparent pixels carry the colour of the nearest visible pixel instead of black.
    Alpha untouched. PIL RGBA in, PIL RGBA out."""
    arr = np.asarray(img).astype(np.float64)
    src = arr[..., 3] / 255.0 > src_alpha
    if src.sum() < 4:
        return img
    idx = ndi.distance_transform_edt(~src, return_distances=False, return_indices=True)
    rgb = np.where(src[..., None], arr[..., :3], arr[..., :3][idx[0], idx[1]])
    return Image.fromarray(np.clip(np.concatenate([rgb, arr[..., 3:4]], -1) + 0.5, 0, 255).astype(np.uint8), "RGBA")


def drop_specks(img, min_px=8):
    """Game scale: alpha-0 every detached piece (alpha >= 0.5 component other than the biggest) smaller than min_px, with its soft rim.
    Returns (img, removed components)."""
    arr = np.asarray(img).copy()
    a = arr[..., 3] / 255.0
    lab, n = ndi.label(a >= 0.5)
    if n <= 1:
        return img, 0
    sizes = ndi.sum(np.ones_like(a), lab, range(1, n + 1))
    big = int(np.argmax(sizes)) + 1
    kill = np.zeros(a.shape, bool)
    removed = 0
    for i, s in enumerate(sizes, start=1):
        if i != big and s < min_px:
            kill |= ndi.binary_dilation(lab == i, iterations=1)
            removed += 1
    kill &= ~ndi.binary_dilation(lab == big, iterations=1)      # never nibble the main body's own soft rim
    arr[kill, 3] = 0
    return Image.fromarray(arr, "RGBA"), removed


def trim_soft_foot(img, min_solid=3):
    """Game scale: the lowest rows must be a foot, not a faint wisp. Rows at the bottom with fewer than `min_solid` opaque (alpha >= 0.5) pixels
    are cleared (a stray soft straw or leaf tip below the base would become the pivot). Returns (img, rows cleared)."""
    arr = np.asarray(img).copy()
    n = 0
    y = arr.shape[0] - 1
    while y > 0 and int((arr[y, :, 3] >= ALPHA_SOLID).sum()) < min_solid and arr[y, :, 3].max() > 0:
        arr[y, :, 3] = 0
        y -= 1
        n += 1
    return Image.fromarray(arr, "RGBA"), n


def downscale(img, box_wh, sharpen=0.5):
    """Fit the (already trimmed) PIL RGBA inside box_wh keeping the aspect: premultiplied BOX reduce to <= 2x the target, then LANCZOS (a 1024 ->
    80 px reduction must not alias), then a mild unsharp on the colour. No padding: the atlas adds its own."""
    w, h = img.size
    tw, th = box_wh
    s = min(tw / w, th / h)
    nw, nh = max(1, round(w * s)), max(1, round(h * s))
    pm = img.convert("RGBa")
    k = max(1, int(min(w / nw, h / nh) // 2))
    if k > 1:
        pm = pm.reduce(k)
    out = pm.resize((nw, nh), Image.LANCZOS).convert("RGBA")
    if sharpen > 0:
        rgb = out.convert("RGB").filter(ImageFilter.UnsharpMask(radius=0.8, percent=int(sharpen * 100), threshold=0))
        out = Image.merge("RGBA", (*rgb.split(), out.split()[3]))
    return out


def image_mean_hex(img):
    """'#rrggbb' of the arithmetic mean of the 8-bit sRGB pixels of the PIL image `img`, each channel rounded HALF UP (the base-colour rule: no gamma
    conversion, the client multiplies in the same space). One rounding for every script: Python's round() is banker's rounding."""
    pixels = np.asarray(img.convert("RGB"), dtype=np.float64).reshape(-1, 3)
    return "#%02x%02x%02x" % tuple(int(math.floor(v + 0.5)) for v in pixels.mean(axis=0))


def base_colour_hex(img):
    """The base colour of a sprite: the 8-bit sRGB mean of its pixels with alpha >= 0.5, each channel rounded half up (the one base-colour rule,
    image_mean_hex, applied to the opaque pixels). None when fewer than 16 pixels are opaque."""
    arr = np.asarray(img.convert("RGBA"))
    px = arr[arr[..., 3] >= ALPHA_SOLID][:, :3]
    if len(px) < 16:
        return None
    return image_mean_hex(Image.fromarray(px.reshape(1, -1, 3).astype(np.uint8), "RGB"))


# ----------------------------------------------------------------------------- the ground patch (D10)
# One notion of "the body" for the validator and for the cleaner: the silhouette's span (leftmost to rightmost opaque pixel of a row) as a
# function of the height above the foot. An object that stands on its own base is at its widest at or above the foot and narrows (or stays
# constant) as it goes up: a cone, a dome, a box, a post. A baked skirt, leaf litter or soil mound is the opposite: a thin flat flare at the
# very bottom that widens abruptly. So: RATE = the fastest widening of the span going DOWN inside the lower FLARE_ZONE of the height, over a
# step of 6 / 10 / 14 % of the height, in units of (body width per body height): a box is 0, a dome about 0.5, a perfectly straight cone 1, a
# round bush negative; every baked skirt / litter / mound of the 44 stage-1 rolls is >= 3.4 and every clean one <= 0.9. The older RATIO (a
# low row's span over the narrowest row within FLARE_WIN of the height above it) is kept as information and finds the WAIST for the trimmer.
# Measured on a canonical analysis size so that the same thresholds hold for a 1024 master and a 72 px sprite.
FLARE_WIN = 0.18
FLARE_ZONE = 0.30
ANALYSIS_LONG_SIDE = 160


def canonical_alpha(alpha, long_side=ANALYSIS_LONG_SIDE):
    """An alpha array (any size) scaled so that its long side is `long_side` px (box reduce + Lanczos, like the sprite resize), returned with
    the scale factor (canonical px per source px)."""
    h, w = alpha.shape
    s = long_side / max(h, w)
    im = Image.fromarray((np.clip(alpha, 0, 1) * 255 + 0.5).astype(np.uint8), "L")
    k = int(1 / s // 2) if s < 1 else 1
    if k > 1:
        im = im.reduce(k)
    im = im.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS)
    return np.asarray(im, dtype=np.float64) / 255.0, s


def span_profile(alpha, thr=0.5):
    """Span (px, leftmost to rightmost alpha >= thr) of every row of `alpha` (0 for an empty row), top to bottom, plus the left/right x."""
    m = alpha >= thr
    any_ = m.any(1)
    left = np.where(any_, m.argmax(1), 0)
    right = np.where(any_, m.shape[1] - 1 - m[:, ::-1].argmax(1), 0)
    return np.where(any_, right - left + 1, 0).astype(np.float64), left, right


def flare_profile(alpha):
    """The profile the flare is measured on: the alpha box at the canonical analysis size, 1-2 px wisps (a loose straw, a twig) removed by a 3x3
    opening so that one stray stalk cannot set a row's span. Returns dict(sp, cnt, left, right [per canonical row, top to bottom: span, opaque
    pixel count, left and right x], sx, sy [canonical px per source px], x0, y0 [the box's top-left in the source])."""
    ys, xs = np.where(alpha >= 0.5)
    if not len(ys):
        z = np.zeros(1)
        return dict(sp=z, cnt=z, left=z.astype(int), right=z.astype(int), sx=1.0, sy=1.0, x0=0, y0=0)
    y0, x0 = int(ys.min()), int(xs.min())
    a = alpha[y0:int(ys.max()) + 1, x0:int(xs.max()) + 1]
    ac, _s = canonical_alpha(a)
    m = ndi.binary_opening(np.pad(ac >= 0.5, 1), np.ones((3, 3), bool))[1:-1, 1:-1]
    sp, left, right = span_profile(m.astype(np.float64))
    return dict(sp=sp, cnt=m.sum(1).astype(np.float64), left=left, right=right, sx=ac.shape[1] / a.shape[1], sy=ac.shape[0] / a.shape[0], x0=x0, y0=y0)


FLARE_DELTAS = (0.06, 0.10, 0.14)


def _widening_rate(prof, zone, width):
    """max over the lower `zone` of the height and over the steps FLARE_DELTAS of how fast `prof` (indexed from the foot up) grows going DOWN,
    in units of width per height (see the header comment). Returns (rate, row of the maximum)."""
    H = len(prof)
    best, at = -9.0, 0
    for b0 in range(0, int(round(zone * H)) + 1):
        for d in FLARE_DELTAS:
            dr = max(2, int(round(d * H)))
            if b0 + dr >= H:
                continue
            r = ((prof[b0] - prof[b0 + dr]) / width) / (dr / H)
            if r > best:
                best, at = r, b0
    return float(best), at


def base_flare(alpha, win=FLARE_WIN, zone=FLARE_ZONE):
    """The ground-patch measure on an alpha array (any size, trimmed or not). Returns dict(rate, rate_at, span_rate, count_rate, flare, peak_at,
    waist_at): `rate` = the larger of the SPAN rate (leftmost to rightmost opaque pixel of a row: skirts, litter, mounds) and the COUNT rate
    (opaque pixels per row: tufts and plates at the feet of posts, which barely change the span of a two-post sign), the decision value;
    `flare` >= 1 is the ratio (information); `rate_at`, `peak_at`, `waist_at` are rows as a fraction of the alpha box height above the foot."""
    fp = flare_profile(alpha)
    H = len(fp["sp"])
    if H < 4:
        return dict(rate=0.0, rate_at=0.0, span_rate=0.0, count_rate=0.0, flare=1.0, peak_at=0.0, waist_at=0.0)
    sp = ndi.median_filter(fp["sp"][::-1], size=3, mode="nearest")                  # index b = rows above the foot
    cnt = ndi.median_filter(fp["cnt"][::-1], size=3, mode="nearest")
    wn = max(2, int(round(win * H)))
    best, at, waist = 1.0, 0, 0
    for b0 in range(0, int(round(zone * H)) + 1):
        seg = sp[b0:b0 + wn + 1]
        if len(seg) < 2:
            break
        j = int(np.argmin(seg))
        r = sp[b0] / max(seg[j], 1.0)
        if r > best:
            best, at, waist = r, b0, b0 + j
    width = max(float(sp.max()), 1.0)
    span_rate, span_at = _widening_rate(sp, zone, width)
    count_rate, count_at = _widening_rate(cnt, zone, width)
    rate, rate_at = (span_rate, span_at) if span_rate >= count_rate else (count_rate, count_at)
    if count_rate > span_rate:                                                      # the count flare leads: its own peak and waist
        j = int(np.argmin(cnt[count_at:count_at + wn + 1])) if count_at + 1 < H else 0
        at, waist = count_at, count_at + j
        best = max(best, float(cnt[count_at] / max(cnt[waist], 1.0)))
    return dict(rate=rate, rate_at=rate_at / H, span_rate=span_rate, count_rate=count_rate, flare=float(best), peak_at=at / H, waist_at=waist / H)


def find_pivot(alpha, angle=45.0, window=10, zone=0.40):
    """THE PIVOT BY SCANNING THE WEIGHT (the user's algorithm, 2026-10-20): start at the lowest row of the silhouette and go UP, row by row. The weight of a row = its
    half width (the silhouette's edge moves out by this much on each side). The growth of the weight per row is averaged over the last `window` rows (a row near the start
    uses the rows it has), and the scan stops at the first row where that average growth is LESS THAN `angle` degrees (tan(angle) px of half width per row: 45 degrees = the
    outline leans out less than one pixel per pixel). In a 2.5D picture the foot of a round object is the front half of an ellipse: from its lowest point the outline leans
    out fast, and where it stops leaning out at more than 45 degrees the base is reached = the ground point; a trunk or a post is as wide at its lowest row as above it,
    so the scan stops at the first row and the pivot is the bottom. It looks only in the lower `zone` of the height (a crown above must not count); with no such row the
    pivot is the widest row of that zone. alpha = any size (0..1) in the pixels the angle is meant in (the shipped sprite: game px). Returns dict(x, y, bottom, base_depth,
    width) in the alpha's pixels: (x, y) = the pivot (x = the middle of the span of the lowest 35 % of the object), bottom = the lowest row (index), base_depth = bottom + 1 - y,
    width = the width at the pivot row."""
    m = ndi.binary_opening(np.pad(alpha >= 0.5, 1), np.ones((3, 3), bool))[1:-1, 1:-1]
    rows = np.where(m.any(axis=1))[0]
    if not len(rows):
        return dict(x=0.0, y=0.0, bottom=0, base_depth=0.0, width=0.0)
    y0, y1 = int(rows.min()), int(rows.max())
    H = y1 - y0 + 1
    half = m.sum(axis=1).astype(np.float64) / 2.0                                  # the weight of every row (half width)
    limit = np.tan(np.deg2rad(angle))
    last = max(1, min(H - 1, int(zone * H)))
    found = None
    for i in range(1, last + 1):                                                   # i rows above the lowest row
        lo = max(1, i - window + 1)
        growth = np.mean([half[y1 - k] - half[y1 - k + 1] for k in range(lo, i + 1)])    # the last `window` values of the growth per row, averaged
        if growth < limit:
            found = y1 - i
            break
    if found is None:
        found = int(y1 - np.argmax(half[y1 - last:y1 + 1][::-1]))
    band = m[max(y0, y1 - max(2, int(0.35 * H))):y1 + 1]                           # x = the middle of the lowest 35 % of the object: both posts of a board (their feet differ in height in 2.5D), the whole base
    xs = np.where(band.any(axis=0))[0]
    return dict(x=float((xs.min() + xs.max() + 1) / 2.0), y=float(found + 0.5), bottom=y1, base_depth=float(y1 + 1 - (found + 0.5)), width=float(2 * half[found]))


def flare_of_image(img):
    """base_flare of a PIL RGBA (what decor_validate reports as ground_patch)."""
    return base_flare(np.asarray(img.convert("RGBA"))[..., 3] / 255.0)


TRIM_TRIGGER = 1.4        # below the validator's WARN (1.8): whatever could be warned about is trimmed first


def _intervals(mask_row, min_w, gap):
    """Runs of True in a boolean row, gaps shorter than `gap` closed, runs shorter than `min_w` dropped: [(x0, x1)] inclusive."""
    row = ndi.binary_closing(np.pad(mask_row, gap), np.ones(2 * gap + 1, bool))[gap:-gap] if gap > 0 else mask_row
    lab, n = ndi.label(row)
    out = []
    for i in range(1, n + 1):
        xs = np.where(lab == i)[0]
        if len(xs) >= min_w:
            out.append((int(xs[0]), int(xs[-1])))
    return out


def trim_ground_patch(rgba01, trigger=TRIM_TRIGGER, max_widen=0.8, feather=0.006, foot_ratio=0.45, round_foot=True):
    """Cut a baked skirt / litter / mound / tufts off an otherwise good sprite. rgba01 = float RGBA, trimmed to its alpha box (the 1024-scale master).

    The waist (the narrowest row above the flare, base_flare) gives the body: the opaque runs of the rows around it (one run for a dome or a
    cone, one per post for a sign on two posts) are followed from the waist down along the line the outer edges had just above it (a cone keeps
    widening, a dome stays straight; the widening is capped at max_widen px per row so a flare can never be extrapolated). Below the waist
    everything outside these corridors is erased. A wide run (a blob: a dome, a bush) ends in the lower half of an ellipse as wide as it is and
    foot_ratio times as deep (a dome seen from a raised three-quarter view has a round foot, not a rectangular one); a narrow run (a post), and
    every run when round_foot is False (a stack of bales, a woodpile, a board: types whose foot is flat), simply ends where it ends. The edge is feathered (feather = fraction of the width). Rows above the waist are never touched.
    Returns (rgba, info); info['trimmed'] says whether anything was cut. A rate below `trigger` (1.4: the clean sprites of the calibration are
    <= 0.9, the baked patches >= 2.9) comes back unchanged."""
    a = rgba01[..., 3].copy()
    H, W = a.shape
    info = dict(trimmed=False, rate_before=0.0)
    fl = base_flare(a)
    info["rate_before"] = round(fl["rate"], 3)
    if fl["rate"] < trigger:
        return rgba01, info
    fp = flare_profile(a)
    Hc = len(fp["sp"])
    hc = Hc - 1 - int(round(fl["waist_at"] * Hc))                # the waist row in canonical px (top-down)
    lo_c = max(0, hc - int(0.15 * Hc))
    rows = np.arange(lo_c, hc + 1)
    rows = rows[fp["sp"][rows] > 0]
    if len(rows) < 4:
        return rgba01, info
    bb = (Hc - 1 - rows).astype(np.float64)
    lx = fp["left"][rows] / fp["sx"] + fp["x0"]
    rx_ = (fp["right"][rows] + 1) / fp["sx"] + fp["x0"] - 1
    sl = np.polyfit(bb / fp["sy"], lx, 1)                        # left x = sl0 * b + c (b in source rows); the edge moves left going down when sl0 > 0
    sr = np.polyfit(bb / fp["sy"], rx_, 1)
    wl = float(np.clip(sl[0], 0.0, max_widen))
    wr = float(np.clip(-sr[0], 0.0, max_widen))
    hi = min(int(round(fp["y0"] + (hc + 0.5) / fp["sy"])), H - 1)  # the waist row in source px
    # the opaque runs at the waist: rows hi-w .. hi must all be opaque there (a stray stalk does not make a run)
    w = max(2, int(0.01 * H))
    solid = a >= 0.5
    occ = solid[max(0, hi - w):hi + 1].all(0)
    runs = _intervals(occ, max(2, int(0.008 * W)), max(1, int(0.01 * W)))
    if not runs:
        b_w = (Hc - 1 - hc) / fp["sy"]
        runs = [(int(np.polyval(sl, b_w)), int(np.polyval(sr, b_w)))]
    xs_ = np.arange(W)[None, :].astype(np.float64)
    ys_ = np.arange(H)[:, None].astype(np.float64)
    d = np.clip(ys_ - hi, 0, None)                              # rows below the waist
    margin = 0.012 * W
    body = np.zeros((H, W), bool)
    body[:hi + 1] = True
    total = runs[-1][1] - runs[0][0] + 1
    blobs = 0
    for k, (x0, x1) in enumerate(runs):
        left_w = wl if k == 0 else 0.0
        right_w = wr if k == len(runs) - 1 else 0.0
        xl = x0 - left_w * d
        xr = x1 + right_w * d
        if round_foot and ((x1 - x0 + 1) >= 0.25 * total or len(runs) == 1):     # a blob: ends in a half ellipse
            blobs += 1
            xc = (x0 + x1) / 2.0
            depth = max(2.0, foot_ratio * (x1 - x0 + 1) / 2.0)
            t = np.clip(d / depth, 0, 1)
            shrink = np.sqrt(1.0 - t * t)
            inside = (xs_ >= xc - (xc - xl) * shrink - margin) & (xs_ <= xc + (xr - xc) * shrink + margin) & (d <= depth + margin)
        else:                                                   # a post: plain corridor
            inside = (xs_ >= xl - margin) & (xs_ <= xr + margin)
        body |= inside & (ys_ > hi)
    sig = max(0.8, feather * W)
    mult = np.clip(ndi.gaussian_filter(body.astype(np.float64), sig, mode="nearest") * 2.0, 0.0, 1.0)
    a2 = a * mult
    a2, _, _ = keep_main_components(a2, min_frac=0.02)
    out = np.concatenate([rgba01[..., :3], a2[..., None]], -1)
    ys, xs2 = np.where(a2 > 8 / 255)
    out = out[ys.min():ys.max() + 1, xs2.min():xs2.max() + 1]
    after = base_flare(out[..., 3])
    info.update(trimmed=True, rate_after=round(after["rate"], 3), waist_at=round(fl["waist_at"], 3), peak_at=round(fl["peak_at"], 3),
                runs=len(runs), blobs=blobs, widen_px_per_row=[round(wl, 2), round(wr, 2)],
                removed_share=round(float(1 - a2.sum() / max(a.sum(), 1e-9)), 4))
    return out, info


# ----------------------------------------------------------------------------- the whole chain
def clean_master(raw_rgb01, cut_rgba01, trim=True, foot="round", trigger=None):
    """raw 1024 RGB + cut-out RGBA (both float 0..1) -> (trimmed master PIL RGBA, info). `trim=False` leaves the ground patch in (the
    measurement of an uncleaned roll: the rejected-for-ground-patch sheet)."""
    bd = backdrop_stats(raw_rgb01)
    rgba = cut_rgba01.copy()
    a = rgba[..., 3]
    info = dict(backdrop_hex=bd["median_hex"], backdrop_dE_p95=round(bd["dE_p95"], 2))
    a2, ncomp, nrem = keep_main_components(a, min_frac=0.004)
    area = float((a2 >= 0.5).sum())
    a3, nholes, hole_px = fill_holes(a2, rgba[..., :3], bd["median"])
    if hole_px > 0.02 * area:                       # that much "hole" is real structure, not a cut-out defect
        a3, nholes, hole_px = a2, 0, 0
    info.update(components_1024=int(ncomp), specks_removed=int(nrem), holes_filled=int(nholes))
    rgba = np.concatenate([rgba[..., :3], a3[..., None]], -1)
    rgba, nrm = strip_baked_shadow(rgba, bd["median"])
    info["shadow_px_removed"] = nrm
    a4, _, _ = keep_main_components(rgba[..., 3], min_frac=0.004)
    rgba = np.concatenate([rgba[..., :3], a4[..., None]], -1)
    x0, y0, x1, y1 = bbox_of(rgba[..., 3])
    rgba = rgba[y0:y1, x0:x1]
    info["rate_raw"] = round(base_flare(rgba[..., 3])["rate"], 3)
    if trim:
        rgba, tinfo = trim_ground_patch(rgba, trigger=TRIM_TRIGGER if trigger is None else trigger, round_foot=(foot != "flat"))
        info["trim"] = tinfo
    rgba = defringe(rgba)
    return to_img(rgba), info


def stretch_image(img, factor):
    """A plain stretch of a PIL RGBA by a whole `factor`: premultiplied, bicubic, no new detail (D18, the user's call: "just stretch")."""
    w, h = img.size
    return img.convert("RGBa").resize((w * factor, h * factor), Image.BICUBIC).convert("RGBA")


def make_sprite(master, box, sharpen=0.5, scale=1, stretch=1):
    """Trimmed master (PIL RGBA) -> the shipped sprite: reduced into `box`, game-scale specks dropped, trimmed to the alpha box, transparent
    pixels colour-bled. Returns (PIL RGBA, info). `scale` = the library's pixel scale (types.json `sprite_scale`, 1 = the first library, 2 = D18):
    the game-scale thresholds below were tuned at 1 and keep their meaning by growing with it (areas with scale^2, lengths with scale), so
    the same master gives the same picture at any scale. `stretch` (types.json `sprite_stretch`, a divisor of the scale and of the box) says how
    much of that scale is a PLAIN STRETCH: the master is fitted into box / stretch with the thresholds of scale / stretch (so with stretch =
    scale the picture is exactly the first library's, byte for byte), the result is stretched by `stretch` (bicubic, premultiplied) and only then
    colour-bled. stretch 1 = a crisp rebuild from the master at the full scale."""
    fit_scale = scale // stretch if scale % stretch == 0 else scale / stretch
    fit_box = tuple(side // stretch if side % stretch == 0 else side / stretch for side in box)
    sp = downscale(master, fit_box, sharpen)
    sp, nspecks = drop_specks(sp, min_px=8 * fit_scale * fit_scale)
    sp, nfoot = trim_soft_foot(sp, min_solid=3 * fit_scale)
    a = np.asarray(sp)[..., 3] / 255.0
    x0, y0, x1, y1 = bbox_of(a)
    sp = sp.crop((x0, y0, x1, y1))
    if stretch != 1:
        sp = stretch_image(sp, stretch)
    sp = bleed_transparent(sp)
    return sp, dict(size=list(sp.size), specks_dropped=nspecks, foot_rows_cleared=nfoot)


def process_roll(raw_path, cut_path, box, trim=True, foot="round", trigger=None, scale=1, stretch=1):
    """The whole chain for one roll from its two files -> (sprite PIL, master PIL, info). `scale` / `stretch` = the spec's pixel scale and plain
    stretch (make_sprite)."""
    master, info = clean_master(load_rgb01(raw_path), load_rgba01(cut_path), trim=trim, foot=foot, trigger=trigger)
    sp, sinfo = make_sprite(master, box, scale=scale, stretch=stretch)
    info.update(sinfo)
    return sp, master, info


def sha1_file(path):
    h = hashlib.sha1()
    with open(path, "rb") as f:
        h.update(f.read())
    return h.hexdigest()[:12]


def now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def rel(path):
    return os.path.relpath(path, ART).replace("\\", "/")
