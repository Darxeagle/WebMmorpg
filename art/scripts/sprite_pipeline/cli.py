"""Command line: python -B -m sprite_pipeline <command> ...   (run from art/scripts; --help on every command)

    import-heroes   copy the 28 RpgGodot hero sheets into art/sprites/sources/heroes/ with provenance.json (--dry-run lists them)
    archetypes      list the nine archetypes (art/sprites/archetypes.json): the reference sheets a new character is drawn from
    forge           NEW CHARACTER: archetype + brief -> N candidate sheets -> ingest -> (--qa vision check) -> a contact sheet to choose from; --dry-run prints and calls nothing
    adopt           the chosen candidate -> assemble (one row E, W mirrored) -> export -> validate
    generate        the low-level call: build the sheet prompt, check the budget, call the generator (OpenAI edit or an external PNG); --dry-run prints and calls nothing
    ingest          raw sheet PNG -> keyed, split, registered work files in art/sprites/work/<id>/
    assemble        work/<id>/E.png -> art/sprites/masters/<id>/master.png + master.json
    export          master -> shared/sprites/<id>/set.json + <id>.<sha8>.png (and --bundle-to a client folder)
    validate        format rules + pixel checks of a set.json / master.json -> report.json (exit 1 on errors)
    review          contact sheets C1, C3..C6 for a set (--clip: C7, the frames of a clip in order at the in-game size; --gif: animated previews of the walk, the attack, the idle)
"""
import argparse
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from . import archetypes as archetypes_mod, assemble as assemble_mod, brief as brief_mod, budget as budget_mod, export as export_mod, forge as forge_mod, heroes, ingest as ingest_mod, prompts, qa as qa_mod, review, setformat, validate as validate_mod
from .generate import MAX_CANDIDATES, check_candidates, need_key, next_index, prepare_ref, print_budget_line, print_cost_line, print_dry_run_head, print_results, run_calls
from .generators import ExternalFileGenerator, OpenAIEditGenerator
from .generators.base import DEFAULT_MODEL, DEFAULT_SIZE
from .keyer import KEYS, key_hex
from .register import RegisterConfig
from .util import DEFAULT_K, DIRS8, ID_RE, SHARED_SPRITES_DIR, SPRITES_DIR, STORED_DEFAULT, SpriteError, parse_pair, read_json, rel, sha256_bytes, sha256_file, valid_id, write_json

class Layout:
    """Where things live under the sprites root (art/sprites by default)."""

    def __init__(self, root=None):
        self.root = Path(root) if root else SPRITES_DIR

    def work(self, sid):
        return self.root / 'work' / sid

    def raw(self, sid):
        return self.root / 'raw' / sid

    def master(self, sid):
        return self.root / 'masters' / sid

    def brief(self, sid):
        return self.root / 'briefs' / ('%s.json' % sid)

    @property
    def heroes(self):
        return self.root / 'sources' / 'heroes'


def _check_id(sid):
    if not valid_id(sid):
        raise SpriteError('id %r must match ^[a-z][a-z0-9_]{2,40}$' % sid)
    return sid


def _csv(text):
    return [t.strip() for t in text.split(',') if t.strip()] if text else None


def _offsets(items):
    out = {}
    for it in items or []:
        try:
            k, v = it.split('=')
            out[k] = float(v)
        except ValueError:
            raise SpriteError('--pose-offset expects POSE=FRACTION (e.g. strike=0.03), got %r' % it)
    return out


def _register_config(a):
    return RegisterConfig(k=a.k, shipped_cell=parse_pair(a.cell), shipped_figure=a.figure, pose_offsets=_offsets(a.pose_offset), balance=a.balance)


def _motion(text):
    """--motion KEY=NUMBER,... -> the motion dict of the set (the defaults with these keys replaced / added); None when not given. Every value is a number >= 0 (rule R9)."""
    if not text:
        return None
    out = dict(setformat.DEFAULT_MOTION)
    for item in _csv(text):
        try:
            k, v = item.split('=')
            out[k.strip()] = float(v)
            assert out[k.strip()] >= 0
        except (ValueError, AssertionError):
            raise SpriteError('--motion expects KEY=NUMBER (>= 0) items, e.g. walk_bob_px=2,walk_sway_deg=3, got %r' % item)
    return out


def _key_arg(text):
    if not text:
        return None
    try:
        v = [int(x) for x in text.split(',')]
        assert len(v) == 3
        return v
    except (ValueError, AssertionError):
        raise SpriteError('--key expects R,G,B (e.g. 246,5,247), got %r' % text)


# ------------------------------------------------------------------------------------------------------------------------------------- import-heroes
def cmd_import_heroes(a, lay):
    src = Path(a.src) if a.src else heroes.DEFAULT_SRC
    dest = Path(a.dest) if a.dest else lay.heroes
    res = heroes.import_heroes(src, dest, dry_run=a.dry_run)
    total = sum(r['size'] for r in res['files'])
    for r in res['files']:
        print('%-30s %9d bytes  %s' % (r['file'], r['size'], 'generated' if not r['mergebattler_source'] else 'MergeBattler ' + r['mergebattler_source']))
    print('%d files, %.1f MB from %s' % (len(res['files']), total / 1e6, src))
    if a.dry_run:
        print('dry run: nothing was copied (target would be %s)' % dest)
    else:
        print('copied %d files into %s; provenance: %s' % (res['copied'], dest, res['provenance']))
    return 0


# ------------------------------------------------------------------------------------------------------------------------------------- archetypes / forge / adopt
def cmd_archetypes(a, lay):
    table = archetypes_mod.load(lay.root)
    print(archetypes_mod.table_text(table))
    print('%d archetypes; the sheets are in %s (art/sprites/archetypes.json holds the full descriptions)' % (len(table), rel(lay.heroes)))
    return 0


def cmd_forge(a, lay):
    if a.list_archetypes:
        return cmd_archetypes(a, lay)
    if not a.id:
        raise SpriteError('--id is required')
    _check_id(a.id)
    brief, path, changed = forge_mod.resolve_brief(lay, a)
    generator = OpenAIEditGenerator()
    vision = qa_mod.OpenAIVision(model=a.qa_model)
    return forge_mod.run_forge(a, lay, brief, path, changed, generator, vision)


def cmd_adopt(a, lay):
    sid = _check_id(a.id)
    brief = brief_mod.load_for(a.brief or lay.brief(sid), sid)
    forge_mod.adopt_candidate(lay, sid, a.candidate)
    res = forge_mod.assemble_adopted(lay, sid, brief, a.candidate, _motion(a.motion))
    print('adopted c%d: master %s, cell %s, pivot %s, k=%d, %.1f MB' % (a.candidate, sid, res['cell'], res['pivot'], res['k'], res['png_bytes'] / 1e6))
    for w in res['warnings']:
        print('  WARNING:', w)
    report = _validate_and_save(lay.master(sid) / 'master.json', lay, 'master', sid)
    if report['summary']['errors'] or a.no_export:
        return 1 if report['summary']['errors'] else 0
    return _export(sid, lay, None, Path(a.out) if a.out else SHARED_SPRITES_DIR, a.prune, a.bundle_to)


# ------------------------------------------------------------------------------------------------------------------------------------- generate
def cmd_generate(a, lay):
    sid = _check_id(a.id)
    brief = brief_mod.load_for(a.brief or lay.brief(sid), sid)
    key = a.key_colour or brief_mod.brief_key(brief)
    grid = parse_pair(a.grid)
    prefix = a.label_prefix or forge_mod.PREFIX
    archetype_note = None
    refs = []
    if a.archetype:                                                       # the archetype sheet is the only reference picture
        if a.ref:
            raise SpriteError('--archetype is the only reference picture: do not combine it with --ref')
        refs, archetype_note = archetypes_mod.reference(a.archetype, lay, key)
    else:
        for p in a.ref or []:
            png, size = prepare_ref(p, key)
            refs.append((Path(p).name, png, size))
    prompt = prompts.sheet_prompt(brief, grid, key, a.ref_note or None, _csv(a.poses), archetype_note)
    check_candidates(a.candidates)
    raw_dir = lay.raw(sid)
    bud = budget_mod.Budget(raw_dir / 'log.jsonl', a.budget_usd)
    est = budget_mod.estimate_cost(prompt, len(refs), a.quality)
    external = ExternalFileGenerator(a.external_file) if a.external_file else None
    if external and a.candidates != 1:
        raise SpriteError('--external-file takes exactly one candidate')
    per_call = 0.0 if external else est['usd']
    total = per_call * a.candidates
    first = a.start_index or next_index(raw_dir, prefix)

    if a.dry_run:
        print_dry_run_head(prompt)
        print('id %s  key colour %s (%s)' % (sid, key, key_hex(key)))
        print('model %s  quality %s  size %s  grid %dx%d' % (a.model, a.quality, a.size, grid[0], grid[1]))
        print('references (%d), in the order the prompt describes them:' % len(refs))
        for i, (name, png, size) in enumerate(refs):
            print('  %d. %s  %dx%d  %d bytes  sha %s' % (i + 1, name, size[0], size[1], len(png), sha256_bytes(png)[:12]))
        if not refs:
            print('  (none)')
        print('candidates %d, labels %s' % (a.candidates, ', '.join('%s_c%d' % (prefix, first + i) for i in range(a.candidates))))
        print_cost_line(est, per_call)
        print('estimated total: $%.4f' % total)
        print_budget_line(bud, raw_dir, total, a.budget_usd)
        return 0

    generator = external or OpenAIEditGenerator()
    if generator.network:
        need_key(generator)
    labels = ['%s_c%d' % (prefix, first + i) for i in range(a.candidates)]
    fields = {'kind': 'sheet', 'id': sid, 'poses': _csv(a.poses), 'archetype': a.archetype}
    results = run_calls(generator, bud, raw_dir, labels, prompt, refs, per_call, a.model, a.quality, a.size, fields)
    return 0 if print_results(labels, results, bud, a.budget_usd) == len(labels) else 1


# ------------------------------------------------------------------------------------------------------------------------------------- ingest
def cmd_ingest(a, lay):
    sid = _check_id(a.id)
    raw = Path(a.raw)
    work = lay.work(sid)
    key = _key_arg(a.key)
    cfg = _register_config(a)
    cells, info = ingest_mod.ingest_poses(raw, a.direction, parse_pair(a.grid), _csv(a.poses), cfg, a.despill_all, key)
    info['source'] = {'file': rel(raw), 'sha256': sha256_file(raw), 'bytes': raw.stat().st_size}
    gen = ingest_mod.generation_of(raw, lay.raw(sid))
    if gen:
        info['generation'] = gen
    png, js = ingest_mod.write_direction(work, a.direction, cells, info, a.sheet or '')
    print('%s: %d poses from %s -> cell %dx%d, pivot %s, scale %.4f (idle %d raw px -> %d), key %s' %
          (a.direction, len(cells), raw.name, info['cell'][0], info['cell'][1], info['pivot'], info['scale'], info['idle_h_raw'], info['figure_height'], info['key']))
    for p, v in info['poses'].items():
        print('  %-7s height %3d  torso x %6.1f  reach %4d..%4d  area %d' % (p, v['height'], v['torso_x'], v['left'], v['right'], v['area']))
    for w in info['warnings']:
        print('  WARNING:', w)
    print('wrote %s' % png)
    return 0


# ------------------------------------------------------------------------------------------------------------------------------------- assemble / export
def _print_report(report, limit=40):
    s = report['summary']
    print('validate %s %s: %d error(s), %d warning(s), %d cell(s)' % (report.get('kind'), report.get('id'), s['errors'], s['warnings'], s['cells']))
    shown = 0
    for where, i in validate_mod.all_issues(report):
        if shown >= limit:
            print('  ... %d more in the report file' % (s['errors'] + s['warnings'] - shown))
            break
        print('  %-7s %-14s %s' % (i['level'].upper(), where, setformat.describe(i)))
        shown += 1


def _validate_and_save(path, lay, kind=None, sid=None, out=None, max_lines=40):
    """Validate a set, write the report (default work/<id>/report_<kind>.json, [param sid] overriding the id the report names), print it. Returns the report."""
    report = validate_mod.validate_path(path, kind)
    out = Path(out) if out else lay.work(sid or (report['id'] if valid_id(report.get('id')) else 'unknown')) / ('report_%s.json' % report['kind'])
    write_json(out, report)
    _print_report(report, max_lines)
    print('report: %s' % out)
    return report


def cmd_assemble(a, lay):
    sid = _check_id(a.id)
    stored = _csv(a.directions) or None
    mirror = None
    if a.mirror is not None:
        mirror = dict(p.split(':') for p in _csv(a.mirror)) if a.mirror else {}
    poses, pose_sheets = assemble_mod.parse_pose_spec(a.poses, stored or STORED_DEFAULT) if a.poses else (None, None)
    clips = read_json(a.clips) if a.clips else None
    res = assemble_mod.assemble(lay.work(sid), sid, lay.master(sid), stored, poses, mirror,
                                None if a.no_provenance else lay.raw(sid), a.generator, a.quality, pose_sheets, clips, _motion(a.motion), a.source, a.archetype)
    print('master %s: %d directions x %d poses, cell %s, pivot %s, k=%d, %.1f MB' % (sid, len(res['stored']), len(res['poses']), res['cell'], res['pivot'], res['k'], res['png_bytes'] / 1e6))
    print('idle heights: %s' % res['idle_heights'])
    for w in res['warnings']:
        print('  WARNING:', w)
    print('wrote %s' % (lay.master(sid) / 'master.json'))
    report = _validate_and_save(lay.master(sid) / 'master.json', lay, 'master', sid)
    return 1 if report['summary']['errors'] else 0


def _export(sid, lay, master, out_dir, prune, bundle_to):
    res = export_mod.export_set(master or lay.master(sid) / 'master.json', out_dir, prune, bundle_to)
    print('exported %s: cell %s, pivot %s, %d bytes -> %s' % (sid, res['cell'], res['pivot'], res['bytes'], res['dir']))
    print('  %s  %s' % (res['set_json'], res['atlas'].name))
    for b in res['bundled']:
        print('  bundled: %s' % b)
    report = _validate_and_save(res['set_json'], lay, 'shipped', sid)
    return 1 if report['summary']['errors'] else 0


def cmd_export(a, lay):
    sid = _check_id(a.id)
    return _export(sid, lay, Path(a.master) if a.master else None, Path(a.out) if a.out else SHARED_SPRITES_DIR, a.prune, a.bundle_to)


# ------------------------------------------------------------------------------------------------------------------------------------- validate / review
def resolve_set(arg, lay):
    """A set.json / master.json path, a folder holding one, or a set id (masters/<id>/master.json first, then shared/sprites/<id>/set.json)."""
    p = Path(arg)
    if p.is_file():
        return p
    if p.is_dir():
        for name in ('set.json', 'master.json'):
            if (p / name).is_file():
                return p / name
    if ID_RE.match(arg):
        for cand in (lay.master(arg) / 'master.json', SHARED_SPRITES_DIR / arg / 'set.json'):
            if cand.is_file():
                return cand
    raise SpriteError('no set found for %r (give a set.json / master.json, a folder, or an id)' % arg)


def cmd_validate(a, lay):
    path = resolve_set(a.path, lay)
    report = _validate_and_save(path, lay, None, out=a.report, max_lines=a.max_lines)
    return 1 if report['summary']['errors'] else 0


def cmd_review(a, lay):
    path = resolve_set(a.path, lay)
    ls = setformat.load_set(path)
    ref = None
    if a.reference:
        ref = np.asarray(Image.open(a.reference).convert('RGBA')).copy()
    out = Path(a.out) if a.out else lay.work(ls.data['id']) / 'review' / ls.kind
    if a.gif:
        made = dict(review.make_clip_strips(ls, out, a.clip or 'walk', a.direction or review.default_direction(ls), a.mag or 3))
        made.update(review.make_gifs(ls, out, a.clip, a.direction, a.mag or 4, a.rate))
        for k, p in made.items():
            with Image.open(p) as im:
                print('%s  %s  %dx%d%s' % (k, p, im.width, im.height, '  %d frames' % im.n_frames if getattr(im, 'n_frames', 1) > 1 else ''))
        return 0
    if a.clip:
        made = review.make_clip_strips(ls, out, a.clip, a.direction, a.mag or 3)
        for k, p in made.items():
            with Image.open(p) as im:
                print('%s  %s  %dx%d' % (k, p, im.width, im.height))
        return 0
    made = review.make_all(ls, out, ref, a.direction, a.max_edge, _csv(a.which.upper()) if a.which else None)
    for k, p in made.items():
        with Image.open(p) as im:
            print('%s  %s  %dx%d' % (k, p, im.width, im.height))
    return 0


# ------------------------------------------------------------------------------------------------------------------------------------- parser
def build_parser():
    ap = argparse.ArgumentParser(prog='python -B -m sprite_pipeline', description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--sprites-root', default=None, help='where sources/ briefs/ masters/ work/ raw/ live (default: art/sprites)')
    sub = ap.add_subparsers(dest='cmd', required=True)

    p = sub.add_parser('import-heroes', help='copy the 28 RpgGodot hero sheets (read-only source) with provenance.json')
    p.add_argument('--src', default=None, help='default: %s' % heroes.DEFAULT_SRC)
    p.add_argument('--dest', default=None, help='default: <sprites-root>/sources/heroes')
    p.add_argument('--dry-run', action='store_true', help='list the files, copy nothing')
    p.set_defaults(fn=cmd_import_heroes)

    p = sub.add_parser('archetypes', help='list the nine archetypes (the reference sheets a new character is drawn from)')
    p.set_defaults(fn=cmd_archetypes)

    p = sub.add_parser('forge', help='a new character from an archetype + a brief: N candidate sheets -> ingest -> (--qa) -> a contact sheet to choose from (--dry-run: print prompt, '
                                    'reference and estimated cost, call nothing)')
    p.add_argument('--id', default=None)
    p.add_argument('--archetype', default=None, help='one of the nine (see `archetypes`); default: the brief\'s "archetype"')
    p.add_argument('--list-archetypes', action='store_true', help='list the archetypes and stop')
    p.add_argument('--brief', default=None, help='default: <sprites-root>/briefs/<id>.json; without one, --character makes it (written on a real run)')
    p.add_argument('--character', default=None, help='the new character in words: costume, build, face, gear (lays over the brief)')
    p.add_argument('--style', default=None, help='the art style in words; without one the sheet copies the look of the archetype sheet. "" removes the brief\'s style')
    p.add_argument('--weapon-kind', default=None, help='what the character wields (sets brief weapon.kind)')
    p.add_argument('--body', default=None, choices=list(brief_mod.BODIES), help='quadruped = a four-legged creature (a wolf): no archetype, no reference picture, the sheet is drawn from the words alone (default: the body in the brief, else humanoid)')
    p.add_argument('--figure', type=int, default=72, help='shipped idle figure height in px (default 72, the Warlord; a wolf is lower)')
    p.add_argument('--palette', default=None, help='name=#rrggbb,... (sets brief palette.colours; they also pick the key colour)')
    p.add_argument('--candidates', type=int, default=1, help='candidates drawn in parallel per round (1..8, default 1: the owner decided 2026-10-26 that one generation is enough)')
    p.add_argument('--rounds', type=int, default=1, help='with --qa: up to this many rounds while no candidate passes the vision check (default 1, max %d)' % forge_mod.MAX_ROUNDS)
    p.add_argument('--qa', action='store_true', help='ask a vision model to check every candidate and rank the ones that pass (costs money, booked in the ledger)')
    p.add_argument('--qa-model', default=qa_mod.DEFAULT_MODEL)
    p.add_argument('--qa-min-score', type=int, default=qa_mod.MIN_SCORE, help='the check gives 0..10; a candidate below this fails (default %d)' % qa_mod.MIN_SCORE)
    p.add_argument('--balance', action='store_true', help='ingest: centre the silhouette of every pose on the pivot within the +-0.15 bound (keeps a long lunge in a narrower cell)')
    p.add_argument('--quality', default='low', choices=['low', 'medium', 'high'], help='default low')
    p.add_argument('--size', default=DEFAULT_SIZE)
    p.add_argument('--model', default=DEFAULT_MODEL)
    p.add_argument('--budget-usd', type=float, default=2.0, help='cap of the running total of this id (log.jsonl); a call that would exceed it is refused. default 2.0')
    p.add_argument('--key-colour', choices=list(KEYS), help='default: the brief hint, else the hue furthest from the palette')
    p.add_argument('--dry-run', action='store_true')
    p.set_defaults(fn=cmd_forge)

    p = sub.add_parser('adopt', help='the chosen forge candidate -> assemble (one row E, W mirrored) -> export -> validate')
    p.add_argument('--id', required=True)
    p.add_argument('--candidate', type=int, required=True, help='the number on the contact sheet (c<N>)')
    p.add_argument('--brief', default=None, help='default: <sprites-root>/briefs/<id>.json (its archetype goes into meta)')
    p.add_argument('--motion', default=None, help='KEY=NUMBER,... over the defaults (default: the Warlord hop and rock, walk_bob_px=3,walk_sway_deg=5)')
    p.add_argument('--no-export', action='store_true', help='stop after the master')
    p.add_argument('--out', default=None, help='export folder (default: shared/sprites)')
    p.add_argument('--bundle-to', default=None, help='also copy set.json + atlas into this folder (e.g. clientGodot/assets/player/<id>)')
    p.add_argument('--prune', action='store_true', help='delete older <id>.<hash>.png files of this set')
    p.set_defaults(fn=cmd_adopt)

    p = sub.add_parser('generate', help='the low-level call: sheet prompt + budget guard + generator call (--dry-run: print prompt, references and estimated cost, call nothing)')
    p.add_argument('--id', required=True)
    p.add_argument('--brief', default=None, help='default: <sprites-root>/briefs/<id>.json')
    p.add_argument('--archetype', default=None, help='draw from this archetype sheet (the only reference picture); `forge` does this for several candidates and more')
    p.add_argument('--grid', default='2x2', help='2x2 (idle, walk / windup, strike) or 3x2 (idle, step_a, step_b / windup, strike, hit)')
    p.add_argument('--poses', default=None, help='the cell names in row-major order instead of the grid default; the brief needs a phrase for each')
    p.add_argument('--label-prefix', default=None, help="file stem of the outputs is <prefix>_c<n> (default '%s'); another prefix keeps a second kind of sheet apart" % forge_mod.PREFIX)
    p.add_argument('--ref', action='append', help='reference picture (repeatable, in the order the prompt describes them); cut-outs are flattened on the key colour')
    p.add_argument('--ref-note', action='append', help='what the n-th reference is (repeatable)')
    p.add_argument('--candidates', type=int, default=1, help='parallel candidates (max %d)' % MAX_CANDIDATES)
    p.add_argument('--quality', default='low', choices=['low', 'medium', 'high'], help='default low (this round: low everywhere)')
    p.add_argument('--size', default=DEFAULT_SIZE)
    p.add_argument('--model', default=DEFAULT_MODEL)
    p.add_argument('--budget-usd', type=float, default=2.0, help='cap of the running total of this id (log.jsonl); a call that would exceed it is refused. default 2.0')
    p.add_argument('--key-colour', choices=list(KEYS), help='default: the brief hint, else the hue furthest from the palette')
    p.add_argument('--start-index', type=int, default=None, help='first candidate number (default: next free)')
    p.add_argument('--external-file', default=None, help='do not call the API: take this PNG as the generation (cost 0)')
    p.add_argument('--dry-run', action='store_true')
    p.set_defaults(fn=cmd_generate)

    p = sub.add_parser('ingest', help='raw sheet PNG -> keyed, split, registered work files')
    p.add_argument('raw', help='the raw PNG')
    p.add_argument('--id', required=True)
    p.add_argument('--direction', default='E', choices=DIRS8, help='which row the sheet is (default E: a character faces right)')
    p.add_argument('--grid', default='2x2', help='default 2x2 (idle, walk, windup, strike); 3x2 for six cells')
    p.add_argument('--poses', default=None, help='comma list in row-major order (default by grid)')
    p.add_argument('--sheet', default=None, help='write work/<id>/<DIR>.<sheet>.png instead of <DIR>.png (a further sheet of the same direction; assemble --poses picks cells from it)')
    p.add_argument('--k', type=int, default=DEFAULT_K, help='master px per shipped px (default %d)' % DEFAULT_K)
    p.add_argument('--cell', default='128x112', help='shipped cell WxH (default 128x112; the master cell is k times it)')
    p.add_argument('--figure', type=int, default=72, help='shipped idle figure height in px (default 72)')
    p.add_argument('--pose-offset', action='append', help='POSE=FRACTION: torso centre offset from the pivot as a fraction of the figure height (bounded by 0.15)')
    p.add_argument('--balance', action='store_true', help='centre the silhouette of every pose without an explicit offset on the pivot, within the +-0.15 bound (keeps a long lunge in a narrower cell)')
    p.add_argument('--key', default=None, help='force the key colour R,G,B (default: the border median)')
    p.add_argument('--despill-all', action='store_true', help='remove key tint from the WHOLE figure (eats pink / purple parts: warns)')
    p.set_defaults(fn=cmd_ingest)

    p = sub.add_parser('assemble', help='the registered work sheets -> master.png + master.json')
    p.add_argument('--id', required=True)
    p.add_argument('--directions', default=None, help='stored directions in row order (default E: one row of frames facing right)')
    p.add_argument('--poses', default=None, help="pose spec, the columns in order (default: the poses every direction has): 'pose' = from the main sheet <DIR>.png, 'pose=walk' = from "
                   "<DIR>.walk.png, 'pose=/other' = the column cut from the cell `other`; e.g. idle,walk=/step_a,windup,strike")
    p.add_argument('--clips', default=None, help='a JSON file {clip name: {frames, fps, loop, ...}} that overrides the default clips of the set by name (e.g. an idle of two poses)')
    p.add_argument('--mirror', default=None, help='W:E (default: the client mirrors the right-facing row for left); empty string = no mirror')
    p.add_argument('--motion', default=None, help='procedural motion of the set as KEY=NUMBER,... merged over the defaults (idle_bob_px, idle_bob_hz, walk_bob_px, walk_sway_deg), '
                   'e.g. walk_bob_px=2,walk_sway_deg=3')
    p.add_argument('--source', default=None, help='a sentence for set.json meta.source: where the art came from')
    p.add_argument('--archetype', default=None, help='the archetype id for set.json meta.archetype')
    p.add_argument('--generator', default=None)
    p.add_argument('--quality', default=None)
    p.add_argument('--no-provenance', action='store_true', help='do not copy log.jsonl and prompts next to the master')
    p.set_defaults(fn=cmd_assemble)

    p = sub.add_parser('export', help='master -> shared/sprites/<id>/set.json + hashed atlas')
    p.add_argument('--id', required=True)
    p.add_argument('--master', default=None, help='default: <sprites-root>/masters/<id>/master.json')
    p.add_argument('--out', default=None, help='default: shared/sprites')
    p.add_argument('--bundle-to', default=None, help='also copy set.json + atlas into this folder (e.g. clientGodot/assets/player/<id>)')
    p.add_argument('--prune', action='store_true', help='delete older <id>.<hash>.png files of this set')
    p.set_defaults(fn=cmd_export)

    p = sub.add_parser('validate', help='format rules + pixel checks -> report.json; exit 1 on errors')
    p.add_argument('path', help='set.json / master.json / folder / id')
    p.add_argument('--report', default=None)
    p.add_argument('--max-lines', type=int, default=40)
    p.set_defaults(fn=cmd_validate)

    p = sub.add_parser('review', help='contact sheets C1, C3..C6')
    p.add_argument('path', help='set.json / master.json / folder / id')
    p.add_argument('--out', default=None, help='default: work/<id>/review/<kind>')
    p.add_argument('--which', default=None, help='e.g. C1,C4 (default all)')
    p.add_argument('--direction', default=None, help='C3: which direction; with --clip / --gif: this one (E, or W for the client\'s mirror)')
    p.add_argument('--clip', default=None, help='C7 instead of C1..C6: the frames of this clip (e.g. walk) at the in-game size, magnified (--mag)')
    p.add_argument('--gif', action='store_true', help='animated GIF previews of the walk, the attack and the idle (or of --clip) at the in-game size x --mag with the walking hop and rock the '
                   'client adds (and the C7 strip of the clip)')
    p.add_argument('--mag', type=int, default=None, help='--clip / --gif: magnification of the in-game size (strips: nearest neighbour, default 3; GIFs: default 4)')
    p.add_argument('--rate', type=float, default=1.0, help='--gif: the cycle speed relative to the clip fps (the client uses leg speed / ref_speed, clamped 0.5..2), default 1.0')
    p.add_argument('--reference', default=None, help='C3: a reference PNG shown first')
    p.add_argument('--max-edge', type=int, default=review.MAX_EDGE)
    p.set_defaults(fn=cmd_review)
    return ap


def main(argv=None):
    a = build_parser().parse_args(argv)
    try:
        return a.fn(a, Layout(a.sprites_root))
    except SpriteError as e:
        print('ERROR: %s' % e, file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
