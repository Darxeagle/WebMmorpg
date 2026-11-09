"""decor_gen.py - generate, cut out, process and accept decor sprites (Z-Image Turbo + BiRefNet_toonout over ComfyUI's HTTP API).

The generation workflow is art/pipelines/decor_sprite.json (the ground's template: z_image_turbo_bf16 + qwen_3_4b + z-image-ae, KSampler
dpmpp_sde/beta, 10 steps, cfg 1) with <SUBJECT> and <BASE> filled from art/images/decor/types.json; the cut-out is
art/pipelines/decor_cutout.json. The server URL comes from COMFY_URL (default http://127.0.0.1:8188), as for the ground.

  # N rolls of one sprite (seed = number * 1000 + wording * 100 + roll; `wording` numbers a wording experiment, the table's own is 0):
  python decor_gen.py roll --sprite haystack --rolls 1-3 [--wording 2 --subject "..." --base-key flat | --base "..."] [--no-cut]
  # the cleaning chain + validator on rolls (CPU only; --no-trim measures the roll WITHOUT the ground-patch trim):
  python decor_gen.py process --sprite haystack [--ids haystack_v2w0_r1,...] [--no-trim]
  # accept one roll as THE sprite: copies raw -> masters/, cut-out -> cutouts/, sprite -> sprites/, writes the manifest entry
  python decor_gen.py accept --id haystack_v2w0_r1 --note "clean cone, flat foot"
  # re-run the chain of accepted sprites from masters/ + cutouts/ with the table's current box + sprite_scale (CPU only; D18: the 2x library):
  python decor_gen.py rebuild [--sprite haystack,bush] [--dry-run]
  python decor_gen.py list [--sprite haystack]

Every roll appends a JSON line to art/images/decor/candidates/<sprite>/rolls.jsonl and to art/images/decor/generation_log.jsonl (prompt, prompt
version + sha, seed, seconds, ComfyUI file). Pictures are NOT byte-reproducible from the seed (bf16/sde on GPU): the accepted raw is the source
of truth (masters/). Scratch (candidates/) is pruned by `prune` once the sprites are accepted.
"""
import argparse
import json
import os
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import decor_lib as dl  # noqa: E402


def cdir(sprite_id, sub=""):
    return os.path.join(dl.CANDS, sprite_id, sub) if sub else os.path.join(dl.CANDS, sprite_id)


def roll_id(sprite_id, version, wording, roll):
    return f"{sprite_id}_{version}w{wording}_r{roll}"


def parse_rolls(text):
    out = []
    for part in text.split(","):
        if "-" in part:
            a, b = part.split("-")
            out += list(range(int(a), int(b) + 1))
        else:
            out.append(int(part))
    return out


def spec_of(sprite_id):
    specs = dl.sprite_specs(dl.load_types())
    if sprite_id not in specs:
        raise SystemExit(f"unknown sprite {sprite_id}; known: {', '.join(specs)}")
    return specs[sprite_id]


def cmd_roll(a):
    spec = spec_of(a.sprite)
    data = dl.load_types()
    tpl = dl.load_template()
    ver = data["prompt_version"]
    subject = a.subject or spec["subject"]
    base = a.base if a.base else data["base_clauses"][a.base_key or spec["base_key"]]
    os.makedirs(cdir(a.sprite, "raw"), exist_ok=True)
    os.makedirs(cdir(a.sprite, "cut"), exist_ok=True)
    for r in parse_rolls(a.rolls):
        rid = roll_id(a.sprite, ver, a.wording, r)
        seed = spec["number"] * 1000 + a.wording * 100 + r
        raw = os.path.join(cdir(a.sprite, "raw"), rid + ".png")
        cut = os.path.join(cdir(a.sprite, "cut"), rid + ".png")
        if os.path.exists(raw) and not a.force:
            print(f"[{rid}] raw exists, skipped (use --force)", flush=True)
            continue
        g = dl.generate(subject, base, seed, raw, name=rid, tpl=tpl)
        entry = dict(mode="roll", id=rid, sprite=a.sprite, type=spec["type"], roll=r, wording=a.wording, seed=seed, size=1024, steps=10,
                     sampler="dpmpp_sde/beta", cfg=1.0, subject=subject, base_text=base, ts=dl.now(), **g)
        entry["raw"] = dl.rel(raw)
        if not a.no_cut:
            entry["cut_seconds"] = dl.cutout(raw, cut, name=rid)
            entry["cut_model"] = dl.CUT_MODEL
            entry["cut"] = dl.rel(cut)
        dl.cf.append_jsonl(os.path.join(cdir(a.sprite), "rolls.jsonl"), entry)
        dl.cf.append_jsonl(dl.GEN_LOG, {k: v for k, v in entry.items() if k not in ("prompt",)} | {"prompt_sha": entry["prompt_sha"]})
        print(f"[{rid} seed {seed}] gen {g['seconds']}s cut {entry.get('cut_seconds')}s", flush=True)


def roll_ids(sprite_id):
    return [e["id"] for e in dl.cf.read_jsonl(os.path.join(cdir(sprite_id), "rolls.jsonl"))]


def cmd_process(a):
    import decor_validate as dv
    spec = spec_of(a.sprite)
    ids = a.ids.split(",") if a.ids else roll_ids(a.sprite)
    os.makedirs(cdir(a.sprite, "sprites"), exist_ok=True)
    os.makedirs(cdir(a.sprite, "master"), exist_ok=True)
    results = {}
    for rid in ids:
        raw = os.path.join(cdir(a.sprite, "raw"), rid + ".png")
        cut = os.path.join(cdir(a.sprite, "cut"), rid + ".png")
        if not (os.path.exists(raw) and os.path.exists(cut)):
            print(f"[{rid}] missing raw or cut, skipped")
            continue
        sp, master, info = dl.process_roll(raw, cut, spec["box"], trim=not a.no_trim, foot=spec["foot"], trigger=a.trigger, scale=spec["scale"], stretch=spec["stretch"])
        sp.save(os.path.join(cdir(a.sprite, "sprites"), rid + ".png"))
        master.save(os.path.join(cdir(a.sprite, "master"), rid + ".png"))
        v = dv.validate_sprite(sp, spec, raw_path=raw)
        v["chain"] = info
        with open(os.path.join(cdir(a.sprite, "sprites"), rid + ".json"), "w", encoding="utf-8") as f:
            json.dump(v, f, indent=1)
        results[rid] = v
        print(f"{rid:30s} {dv.summary_line(v)}")
    return results


def cmd_accept(a):
    import decor_validate as dv
    rows = {}
    sprite_id = None
    for sid in os.listdir(dl.CANDS):
        for e in dl.cf.read_jsonl(os.path.join(cdir(sid), "rolls.jsonl")):
            if e["id"] == a.id:
                rows[sid] = e
    if len(rows) != 1:
        raise SystemExit(f"roll {a.id} not found in candidates/*/rolls.jsonl")
    sprite_id, e = next(iter(rows.items()))
    spec = spec_of(sprite_id)
    raw = os.path.join(cdir(sprite_id, "raw"), a.id + ".png")
    cut = os.path.join(cdir(sprite_id, "cut"), a.id + ".png")
    for d in (dl.MASTERS, dl.CUTOUTS, dl.SPRITES):
        os.makedirs(d, exist_ok=True)
    sp, master, info = dl.process_roll(raw, cut, spec["box"], trim=True, foot=spec["foot"], trigger=a.trigger, scale=spec["scale"], stretch=spec["stretch"])
    shutil.copyfile(raw, os.path.join(dl.MASTERS, sprite_id + ".png"))
    shutil.copyfile(cut, os.path.join(dl.CUTOUTS, sprite_id + ".png"))
    out_sprite = os.path.join(dl.SPRITES, sprite_id + ".png")
    sp.save(out_sprite)
    v = dv.validate_sprite(sp, spec, raw_path=raw)
    manifest = {}
    if os.path.exists(dl.MANIFEST):
        with open(dl.MANIFEST, encoding="utf-8") as f:
            manifest = json.load(f)
    manifest.setdefault("version", 1)
    manifest.setdefault("sprites", {})
    manifest["sprites"][sprite_id] = dict(
        type=spec["type"], kind=spec["kind"], master=dl.rel(os.path.join(dl.MASTERS, sprite_id + ".png")),
        cutout=dl.rel(os.path.join(dl.CUTOUTS, sprite_id + ".png")), sprite=dl.rel(out_sprite),
        roll_id=a.id, seed=e["seed"], wording=e["wording"], prompt_version=e["prompt_version"], prompt_sha=e["prompt_sha"], prompt=e["prompt"],
        subject=e["subject"], base_text=e["base_text"], comfy_file=e["comfy_file"], cut_model=e.get("cut_model", dl.CUT_MODEL),
        raw_sha=dl.sha1_file(raw), sprite_sha=dl.sha1_file(out_sprite), size=list(sp.size), box=spec["box"], scale=spec["scale"], stretch=spec["stretch"], pivot=[sp.size[0] / 2, sp.size[1]],
        base_colour=dl.base_colour_hex(sp), chain=info, trim_trigger=(dl.TRIM_TRIGGER if a.trigger is None else a.trigger), validator=dv.manifest_row(v), approval=a.note, approved_by=a.by, approved_on=time.strftime("%Y-%m-%d"))
    with open(dl.MANIFEST, "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, indent=1, ensure_ascii=True)
        f.write("\n")
    print(f"accepted {a.id} as {sprite_id}: {sp.size[0]}x{sp.size[1]} base {dl.base_colour_hex(sp)} validator {v['verdict']}")


def cmd_rebuild(a):
    """Re-run the chain of ACCEPTED sprites from art/images/decor/masters + cutouts with the table's CURRENT box and sprite_scale (CPU only,
    deterministic: with the box and scale the sprite was accepted at, the shipped bytes come back identical). Writes sprites/<id>.png and
    updates only what a new size changes in manifest.json (sprite_sha, size, box, scale, pivot, base_colour, chain, validator); the prompt, seed,
    roll, hashes of the master and the approval note stay. --dry-run only reports. Afterwards run decor_registry.py --write."""
    import decor_validate as dv
    specs = dl.sprite_specs(dl.load_types())
    with open(dl.MANIFEST, encoding="utf-8") as f:
        manifest = json.load(f)
    ids = a.sprite.split(",") if a.sprite else [i for i in manifest["sprites"] if specs.get(i, {}).get("source") != "openai"]     # an OpenAI sprite has no master to re-fit from
    for sid in ids:
        if sid not in manifest["sprites"] or sid not in specs:
            raise SystemExit(f"{sid}: not an accepted sprite of the table (manifest + types.json)")
        if specs[sid].get("source") == "openai":
            raise SystemExit(f"{sid}: made by decor_openai.py (sprite.source openai): it is not rebuilt from a master")
    changed = False
    for sid in ids:
        spec, e = specs[sid], manifest["sprites"][sid]
        raw, cut = os.path.join(dl.MASTERS, sid + ".png"), os.path.join(dl.CUTOUTS, sid + ".png")
        sp, _master, info = dl.process_roll(raw, cut, spec["box"], trim=True, foot=spec["foot"], trigger=e.get("trim_trigger"), scale=spec["scale"], stretch=spec["stretch"])
        v = dv.validate_sprite(sp, spec, raw_path=raw)
        out_sprite = os.path.join(dl.SPRITES, sid + ".png")
        print(f"{sid:14s} {e['size'][0]}x{e['size'][1]} -> {sp.size[0]}x{sp.size[1]}  box {e['box']} -> {spec['box']}  base {e['base_colour']} -> {dl.base_colour_hex(sp)}  {dv.summary_line(v)}")
        if a.dry_run:
            continue
        sp.save(out_sprite)
        new = {}
        for k, val in e.items():                                      # key order kept; a missing scale goes right after the box, like accept
            new[k] = val
            if k == "box":
                new["scale"] = spec["scale"]
                new["stretch"] = spec["stretch"]
        new.update(box=spec["box"], scale=spec["scale"], stretch=spec["stretch"], size=list(sp.size), pivot=[sp.size[0] / 2, sp.size[1]], base_colour=dl.base_colour_hex(sp),
                   chain=info, validator=dv.manifest_row(v), sprite_sha=dl.sha1_file(out_sprite))
        manifest["sprites"][sid] = new
        changed = True
    if changed:
        with open(dl.MANIFEST, "w", encoding="utf-8", newline="\n") as f:
            json.dump(manifest, f, indent=1, ensure_ascii=True)
            f.write("\n")
        print("manifest.json updated")


def cmd_list(a):
    for sid in sorted(os.listdir(dl.CANDS)) if os.path.isdir(dl.CANDS) else []:
        if a.sprite and sid != a.sprite:
            continue
        for e in dl.cf.read_jsonl(os.path.join(cdir(sid), "rolls.jsonl")):
            print(f"{e['id']:32s} seed {e['seed']:6d} {e['seconds']:6.1f}s  w{e['wording']}  {e['subject'][:70]}")


def cmd_wordings(a):
    """Per sprite and wording: how many rolls, the ground-patch rate of each roll BEFORE the trim (the prompt's own effect) and after, and the
    validator verdict of the shipped chain. The evidence for the wording of art/images/decor/types.json."""
    import decor_validate as dv
    specs = dl.sprite_specs(dl.load_types())
    out = []
    for sid in sorted(os.listdir(dl.CANDS)) if os.path.isdir(dl.CANDS) else []:
        if a.sprite and sid != a.sprite:
            continue
        for e in dl.cf.read_jsonl(os.path.join(cdir(sid), "rolls.jsonl")):
            raw = os.path.join(cdir(sid, "raw"), e["id"] + ".png")
            cut = os.path.join(cdir(sid, "cut"), e["id"] + ".png")
            if not os.path.exists(cut):
                continue
            sp0, _m, i0 = dl.process_roll(raw, cut, specs[sid]["box"], trim=False, foot=specs[sid]["foot"], scale=specs[sid]["scale"], stretch=specs[sid]["stretch"])
            sp1, _m, i1 = dl.process_roll(raw, cut, specs[sid]["box"], trim=True, foot=specs[sid]["foot"], scale=specs[sid]["scale"], stretch=specs[sid]["stretch"])
            v0, v1 = dv.validate_sprite(sp0, specs[sid]), dv.validate_sprite(sp1, specs[sid])
            row = dict(id=e["id"], sprite=sid, wording=e["wording"], seed=e["seed"], subject=e["subject"], base_text=e["base_text"],
                       rate_raw=dv.check_value(v0, "ground_patch"), rate_trimmed=dv.check_value(v1, "ground_patch"),
                       pale_raw=dv.check_value(v0, "pale_shadow"), verdict_raw=v0["verdict"], verdict_trimmed=v1["verdict"],
                       trimmed=bool(i1.get("trim", {}).get("trimmed")), size=sp1.size)
            out.append(row)
            print(f"{e['id']:26s} w{e['wording']} rate raw {row['rate_raw']:>6} -> {row['rate_trimmed']:>5}  pale {row['pale_raw']:>6}  raw {v0['verdict']:4s} shipped {v1['verdict']:4s}")
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)


def cmd_prune(a):
    if not os.path.isdir(dl.CANDS):
        return
    if not a.yes:
        raise SystemExit("prune deletes art/images/decor/candidates (all scratch rolls); pass --yes")
    shutil.rmtree(dl.CANDS)
    print("pruned", dl.CANDS)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="mode", required=True)
    r = sub.add_parser("roll")
    r.add_argument("--sprite", required=True)
    r.add_argument("--rolls", default="1-3")
    r.add_argument("--wording", type=int, default=0)
    r.add_argument("--subject", default=None)
    r.add_argument("--base-key", default=None)
    r.add_argument("--base", default=None)
    r.add_argument("--no-cut", action="store_true")
    r.add_argument("--force", action="store_true")
    p = sub.add_parser("process")
    p.add_argument("--sprite", required=True)
    p.add_argument("--ids", default=None)
    p.add_argument("--no-trim", action="store_true")
    p.add_argument("--trigger", type=float, default=None, help="ground-patch trim trigger (default decor_lib.TRIM_TRIGGER); lower = trim sooner")
    c = sub.add_parser("accept")
    c.add_argument("--id", required=True)
    c.add_argument("--note", default="")
    c.add_argument("--trigger", type=float, default=None, help="trim trigger used for this sprite (recorded in the manifest)")
    c.add_argument("--by", default="track A pick (validator + eye); lead approval pending (D7)")
    rb = sub.add_parser("rebuild")
    rb.add_argument("--sprite", default=None, help="comma separated sprite ids (default: every accepted sprite)")
    rb.add_argument("--dry-run", action="store_true")
    ls = sub.add_parser("list")
    ls.add_argument("--sprite", default=None)
    wd = sub.add_parser("wordings")
    wd.add_argument("--sprite", default=None)
    wd.add_argument("--json", default=None)
    pr = sub.add_parser("prune")
    pr.add_argument("--yes", action="store_true")
    a = ap.parse_args()
    {"roll": cmd_roll, "process": cmd_process, "accept": cmd_accept, "rebuild": cmd_rebuild, "list": cmd_list, "wordings": cmd_wordings, "prune": cmd_prune}[a.mode](a)
