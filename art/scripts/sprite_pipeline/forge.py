"""forge: a new character from an ARCHETYPE (one of the nine reference sheets) and a short brief, to a contact sheet the owner chooses from.

    brief (character words, palette, weapon, optional `style`) + archetype id
      -> the sheet prompt (prompts.sheet_prompt: 2x2 idle / walk / windup / strike, facing right, flat key colour, the archetype sheet as the only reference picture)
      -> N candidates in parallel behind the budget guard (generate.run_calls)
      -> `ingest poses` of each candidate (key out, split, ONE scale, feet line) into work/<id>/forge/c<N>/E.png
      -> optional vision-model QA and a side-by-side ranking (qa.py; costs money, only with --qa; failed answers feed the next round)
      -> work/<id>/forge/contact.png + summary.json: the contact sheet the owner picks from
    then `adopt` (the owner's pick): the candidate becomes work/<id>/E.png -> assemble (E, W mirrored) -> export -> validate.

Nothing is drawn twice: a new `forge` run adds candidates (numbers continue) and the contact sheet shows all of them.
"""
import shutil
import threading
from pathlib import Path

from . import archetypes, assemble as assemble_mod, brief as brief_mod, budget as budget_mod, ingest as ingest_mod, prompts, qa as qa_mod, review, setformat
from .generate import check_candidates, index_of, need_key, next_index, prepare_ref, print_budget_line, print_cost_line, print_dry_run_head, print_results, run_calls
from .generators import GenerationError
from .keyer import key_hex
from .register import RegisterConfig
from .util import MIRRORS_DEFAULT, POSES4, STORED_DEFAULT, SpriteError, read_json, rel, save_png, sha256_bytes, write_json

MAX_ROUNDS = 3
PREFIX = 'sheet'                          # raw/<id>/sheet_c<n>.png
DIRECTION = 'E'
WALK_MOTION = {'walk_bob_px': 3.0, 'walk_sway_deg': 5.0}      # the Warlord's hop and rock, laid over setformat.DEFAULT_MOTION


def forge_dir(lay, sid):
    return lay.work(sid) / 'forge'


def candidate_dir(lay, sid, n):
    return forge_dir(lay, sid) / ('c%d' % n)


# ----------------------------------------------------------------------------------------------------------------------------------- the brief
def resolve_brief(lay, a):
    """(brief dict, path it lives in, changed). The brief file if there is one (--brief, else briefs/<id>.json), else one made from --character; the flags --archetype,
    --style, --body, --weapon-kind and --palette are laid over it. `changed` says the file differs from the brief (to be written when the run is real)."""
    path = Path(a.brief) if a.brief else lay.brief(a.id)
    changed = False
    if path.is_file():
        b = brief_mod.load_for(path, a.id)
    else:
        if not a.character:
            raise SpriteError('no brief at %s: give one (--brief FILE) or the character in words (--character "...")' % path)
        b = {'id': a.id, 'character': a.character}
        changed = True
    if a.character and a.character != b.get('character'):
        b['character'] = a.character
        changed = True
    if a.style is not None and a.style != b.get('style'):
        b['style'] = a.style
        changed = True
    if a.archetype and a.archetype != b.get('archetype'):
        b['archetype'] = a.archetype
        changed = True
    if a.body and a.body != b.get('body'):
        b['body'] = a.body
        changed = True
    if a.weapon_kind:
        b['weapon'] = dict(b.get('weapon') or {}, kind=a.weapon_kind)
        changed = True
    if a.palette:
        cols = {}
        for item in a.palette.split(','):
            name, _, value = item.partition('=')
            cols[name.strip()] = value.strip()
        b['palette'] = dict(b.get('palette') or {}, colours=cols)
        changed = True
    bad = brief_mod.validate_brief(b)
    if bad:
        raise SpriteError('the brief: ' + '; '.join(bad))
    return b, path, changed


# ----------------------------------------------------------------------------------------------------------------------------------- the contact sheet
def candidate_rows(lay, sid, summary):
    """[(title, cells {pose: RGBA}, note)] for every candidate that was ingested, best first when QA ranked them, else by number."""
    rows = []
    for c in summary['candidates']:
        if not c.get('ingested'):
            continue
        cells, _ = ingest_mod.load_direction(candidate_dir(lay, sid, c['n']), DIRECTION)
        bits = []
        if c.get('qa'):
            bits.append('QA %d%s' % (c['qa']['overall'], ' pass' if c['qa_passed'] else ' FAIL'))
        if c.get('rank_score') is not None:
            bits.append('rank %d' % c['rank_score'])
        if c['label'] == summary.get('best'):
            bits.append('BEST')
        if c.get('warnings'):
            bits.append('%d warning(s)' % len(c['warnings']))
        rows.append(('c%d' % c['n'], cells, ' | '.join(bits)))
    return rows


def write_contact(lay, sid, summary):
    rows = candidate_rows(lay, sid, summary)
    if not rows:
        return None
    path = forge_dir(lay, sid) / 'contact.png'
    save_png(path, review.contact_sheet(rows))
    return path


# ----------------------------------------------------------------------------------------------------------------------------------- quality control
def _flat_png(raw_path, key):
    """A candidate for the vision model: the raw sheet at 1024 px."""
    png, _ = prepare_ref(raw_path, key)
    return png


def _qa_call(vision, bud, label, what, estimate, text, images, schema, name, fields):
    """One vision call behind the budget guard, booked in the ledger. Returns (answer or None, note)."""
    try:
        reserved = bud.reserve(estimate)
    except budget_mod.BudgetExceeded as e:
        return None, str(e)
    entry = dict(fields, label=label, kind='qa', what=what, generator=vision.name, model=vision.model)
    try:
        answer = qa_mod.check_answer(vision.ask(text, images, schema, name), schema)
    except (GenerationError, SpriteError) as e:
        entry.update({'status': 'failed', 'error': str(e), 'est_cost_usd': 0.0, 'cost_basis': 'none'})
        bud.settle(reserved, entry)
        return None, str(e)
    entry.update({'status': 'ok', 'est_cost_usd': estimate, 'cost_basis': 'estimate'})
    bud.settle(reserved, entry)
    return answer, ''


def run_qa(vision, bud, cands, brief, ref_png, ref_note, min_score, fields):
    """The questionnaire for every candidate in [param cands] (threads), then ONE side-by-side ranking of those that pass. Fills c['qa'], c['qa_passed'], c['rank_score'],
    c['qa_note'] and returns the passing candidates, best first."""
    def one(c):
        images = ([(ref_png, 'low')] if ref_png else []) + [(c['flat'], 'high')]
        c['qa'], c['qa_note'] = _qa_call(vision, bud, c['label'], 'sheet', qa_mod.QA_CALL_USD, qa_mod.sheet_question(brief, ref_note), images, qa_mod.QA_SCHEMA, 'sheet_qa', fields)
        c['qa_passed'] = bool(c['qa']) and qa_mod.passes(c['qa'], min_score)

    ts = [threading.Thread(target=one, args=(c,)) for c in cands]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    finalists = [c for c in cands if c['qa_passed']]
    if len(finalists) > 1:
        ranking, note = _qa_call(vision, bud, '+'.join(c['label'] for c in finalists), 'rank', qa_mod.QA_CALL_USD, qa_mod.rank_question(brief, len(finalists)),
                                 [(c['flat'], 'high') for c in finalists], qa_mod.RANK_SCHEMA, 'sheet_rank', fields)
        if ranking:
            score = {x['index']: x['score'] for x in ranking['candidates']}
            for pos, c in enumerate(finalists, 1):
                c['rank_score'] = score.get(pos, 0)
                c['rank_best'] = ranking['best'] == pos
                c['rank_defects'] = next((x['defects'] for x in ranking['candidates'] if x['index'] == pos), [])
            finalists.sort(key=lambda c: (c['rank_best'], c['rank_score']), reverse=True)           # the model's pick first, then by score
        else:
            for c in finalists:
                c['qa_note'] = (c['qa_note'] + ' ranking: ' + note).strip()
    return finalists


# ----------------------------------------------------------------------------------------------------------------------------------- forge
def _summary(lay, sid):
    path = forge_dir(lay, sid) / 'summary.json'
    return read_json(path) if path.is_file() else {'id': sid, 'candidates': [], 'best': None}


def _record(summary, c):
    keep = {k: c.get(k) for k in ('n', 'label', 'round', 'ingested', 'warnings', 'cell', 'idle_height', 'qa', 'qa_passed', 'qa_note', 'rank_score', 'rank_best', 'rank_defects', 'ingest_error') if c.get(k) is not None}
    summary['candidates'] = [x for x in summary['candidates'] if x['label'] != c['label']] + [keep]
    summary['candidates'].sort(key=lambda x: x['n'])


def run_forge(a, lay, brief, brief_path, brief_changed, generator, vision):
    """The forge command (see the module doc). [param generator] / [param vision] are injectable for the tests. Returns the exit code."""
    sid = a.id
    creature = prompts.is_quadruped(brief)                 # a quadruped has no archetype (all nine are standing humanoids): no reference picture, the words alone
    if creature and (a.archetype or brief.get('archetype')):
        raise SpriteError('a quadruped has no archetype (all nine are humanoids): drop --archetype and the "archetype" of the brief')
    if not creature and not (a.archetype or brief.get('archetype')):
        raise SpriteError('no archetype: give --archetype (one of %s) or put "archetype" in the brief' % ', '.join(archetypes.load(lay.root)))
    if creature:
        if not (brief.get('style') or '').strip():
            raise SpriteError('a quadruped needs a style (--style or "style" in the brief): there is no reference sheet whose look the sheet could copy')
        entry = None
    else:
        entry = archetypes.get(a.archetype or brief.get('archetype'), lay.root)
        brief['archetype'] = entry['id']
    check_candidates(a.candidates)
    if a.rounds < 1 or a.rounds > MAX_ROUNDS:
        raise SpriteError('--rounds must be 1..%d' % MAX_ROUNDS)
    if a.rounds > 1 and not a.qa:
        raise SpriteError('--rounds above 1 needs --qa (a new round only happens when the vision check rejected every candidate)')
    key = a.key_colour or brief_mod.brief_key(brief)
    refs, ref_note = ([], None) if creature else archetypes.reference(entry['id'], lay, key)
    ref_png, ref_size = (refs[0][1], refs[0][2]) if refs else (None, None)
    prompt = prompts.sheet_prompt(brief, (2, 2), key, archetype_note=ref_note)
    est = budget_mod.estimate_cost(prompt, len(refs), a.quality)
    raw_dir = lay.raw(sid)
    bud = budget_mod.Budget(raw_dir / 'log.jsonl', a.budget_usd)
    gen_total = est['usd'] * a.candidates * a.rounds
    qa_total = qa_mod.QA_CALL_USD * (a.candidates + 1) * a.rounds if a.qa else 0.0
    first = next_index(raw_dir, PREFIX)

    if a.dry_run:
        print_dry_run_head(prompt)
        print('forge %s from %s  key colour %s (%s)' % (sid, ('the archetype %s (%s)' % (entry['id'], entry['summary'])) if entry else 'the words alone (%s, no archetype)' % brief['body'], key, key_hex(key)))
        print('style: %s' % ((brief.get('style') or '').strip() or 'the look of the reference sheet (prompts.STYLE)'))
        print('model %s  quality %s  size %s  grid 2x2 (idle, walk, windup, strike), facing right' % (a.model, a.quality, a.size))
        if entry:
            print('reference (the only one): %s  %dx%d  %d bytes  sha %s' % (entry['sheet'], ref_size[0], ref_size[1], len(ref_png), sha256_bytes(ref_png)[:12]))
        else:
            print('no reference picture: text only (/images/generations)')
        print('shipped idle figure height %d px' % a.figure)
        print('candidates %d per round, up to %d round(s), labels from %s_c%d' % (a.candidates, a.rounds, PREFIX, first))
        print_cost_line(est, est['usd'])
        print('estimated drawing total: $%.4f%s' % (gen_total, ' (worst case: every round is drawn)' if a.rounds > 1 else ''))
        if a.qa:
            print('vision QA ON (%s): %d + 1 ranking call(s) per round, booked at a guessed $%.2f each = up to $%.4f' % (a.qa_model, a.candidates, qa_mod.QA_CALL_USD, qa_total))
        else:
            print('vision QA off (--qa to ask %s to check and rank the candidates; it costs extra)' % a.qa_model)
        print_budget_line(bud, raw_dir, gen_total + qa_total, a.budget_usd)
        return 0

    if generator.network:
        need_key(generator)
    if a.qa:
        need_key(vision)
    if brief_changed:
        write_json(brief_path, brief)
        print('brief written: %s%s' % (rel(brief_path), (' (archetype %s)' % entry['id']) if entry else ' (' + brief['body'] + ', no archetype)'))
    summary = _summary(lay, sid)
    feedback = ''
    best = None
    all_ok = True
    for rnd in range(1, a.rounds + 1):
        number = next_index(raw_dir, PREFIX)
        labels = ['%s_c%d' % (PREFIX, number + i) for i in range(a.candidates)]
        this_prompt = prompts.sheet_prompt(brief, (2, 2), key, archetype_note=ref_note, feedback=feedback)
        this_est = budget_mod.estimate_cost(this_prompt, len(refs), a.quality)['usd']
        print('round %d/%d: %d candidate(s) %s' % (rnd, a.rounds, a.candidates, ', '.join(labels)))
        fields = {'kind': 'sheet', 'id': sid, 'archetype': entry['id'] if entry else None, 'poses': POSES4, 'round': rnd}
        results = run_calls(generator, bud, raw_dir, labels, this_prompt, refs, this_est, a.model, a.quality, a.size, fields)
        all_ok = print_results(labels, results, bud, a.budget_usd) == len(labels) and all_ok
        cands = []
        cfg = RegisterConfig(balance=a.balance, shipped_figure=a.figure)
        for label in labels:
            r = results[label]
            if r['status'] != 'ok':
                continue
            n = index_of(label)
            c = {'n': n, 'label': label, 'round': rnd, 'ingested': False}
            try:
                cells, info = ingest_mod.ingest_poses(r['path'], DIRECTION, (2, 2), POSES4, cfg, False, None)
                info['source'] = {'file': rel(r['path']), 'sha256': sha256_bytes(r['path'].read_bytes())}
                gen = ingest_mod.generation_of(r['path'], raw_dir)
                if gen:
                    info['generation'] = gen
                ingest_mod.write_direction(candidate_dir(lay, sid, n), DIRECTION, cells, info)
                c.update({'ingested': True, 'warnings': info['warnings'], 'cell': info['cell'], 'idle_height': info['figure_height']})
            except SpriteError as e:
                c['ingest_error'] = str(e)
                print('%-14s could not be ingested: %s' % (label, e))
            c['flat'] = _flat_png(r['path'], key) if a.qa else None
            cands.append(c)
        usable = [c for c in cands if c['ingested']]
        finalists = []
        if a.qa and usable:
            finalists = run_qa(vision, bud, usable, brief, ref_png, ref_note, a.qa_min_score, fields)
            for c in usable:
                if c['qa']:
                    print('%-14s QA overall %d, style %d%s' % (c['label'], c['qa']['overall'], c['qa']['style_score'], '' if c['qa_passed'] else '  -> rejected: ' + qa_mod.feedback(c['qa'], c['warnings'])))
                else:
                    print('%-14s QA not done: %s' % (c['label'], c['qa_note']))
            print('spent so far: $%.4f of the $%.2f cap' % (bud.spent(), a.budget_usd))
        for c in cands:
            _record(summary, c)
        if finalists:
            best = finalists[0]
            break
        if a.qa and usable and rnd < a.rounds:
            worst = max(usable, key=lambda c: (c['qa'] or {}).get('overall', -1))
            feedback = qa_mod.feedback(worst['qa'], worst['warnings']) if worst['qa'] else ''
            print('no candidate passed: next round with the feedback of the best of them')
        elif a.qa and usable:
            best = max((c for c in usable if c['qa']), key=lambda c: c['qa']['overall'], default=None)
    if best:
        summary['best'] = best['label']
    path = write_contact(lay, sid, summary)
    write_json(forge_dir(lay, sid) / 'summary.json', summary)
    if path is None:
        print('no candidate could be ingested: nothing to choose from')
        return 1
    print('contact sheet: %s' % path)
    print('summary: %s' % rel(forge_dir(lay, sid) / 'summary.json'))
    if best:
        print('QA picks %s%s' % (best['label'], '' if best.get('qa_passed') else ' (none passed the check: this is only the least bad)'))
    print('choose one, then: adopt --id %s --candidate <N>' % sid)
    return 0 if all_ok else 1


# ----------------------------------------------------------------------------------------------------------------------------------- adopt
def adopt_candidate(lay, sid, n):
    """Make candidate [param n] the registered sheet of the character (work/<id>/E.png + E.json). Returns the candidate's work folder."""
    src = candidate_dir(lay, sid, n)
    if not (src / ('%s.png' % DIRECTION)).is_file():
        raise SpriteError('there is no ingested candidate c%d for %s (candidates: %s)' % (n, sid, ', '.join(p.name for p in sorted(forge_dir(lay, sid).glob('c*')) if p.is_dir()) or 'none'))
    lay.work(sid).mkdir(parents=True, exist_ok=True)
    for ext in ('png', 'json'):
        shutil.copyfile(src / ('%s.%s' % (DIRECTION, ext)), lay.work(sid) / ('%s.%s' % (DIRECTION, ext)))
    return src


def source_text(brief, n):
    """The sentence for meta.source of an adopted character."""
    arch = brief.get('archetype')
    where = ('drawn from the archetype %s (sources/heroes/%s) as shape, pose and size reference' % (arch, archetypes.get(arch)['sheet'])) if arch else 'drawn from words alone, without an archetype or a reference picture (%s)' % (brief.get('body') or 'humanoid')
    style = (brief.get('style') or '').strip()
    return 'generated by sprite_pipeline forge, candidate c%d %s%s; brief briefs/%s.json' % (n, where, ('; style: ' + style) if style else '; style: the look of the reference sheet', brief['id'])


def assemble_adopted(lay, sid, brief, n, motion=None):
    """assemble the adopted candidate: one row E, W mirrored from it, the poses idle / walk (one drawn frame) / windup / strike, [param motion] (default: the hop and rock of WALK_MOTION).
    Returns the assemble report."""
    motion = motion or dict(setformat.DEFAULT_MOTION, **WALK_MOTION)
    return assemble_mod.assemble(lay.work(sid), sid, lay.master(sid), list(STORED_DEFAULT), list(POSES4), dict(MIRRORS_DEFAULT), lay.raw(sid), None, None, None, None, motion,
                                 source_text(brief, n), brief.get('archetype'))
