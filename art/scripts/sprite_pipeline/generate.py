"""One generation call with the bookkeeping around it, shared by `generate` and `forge`: references prepared, the budget reserved BEFORE the call, parallel
candidates, raw + response + prompt + references saved, one ledger line (real cost from the response `usage`) appended to raw/<id>/log.jsonl.
"""
import os
import threading
import time
from pathlib import Path

from PIL import Image

from . import budget as budget_mod
from .generators import GenerationError, GenRequest
from .keyer import flatten_on_key
from .util import SpriteError, png_bytes, rel, sha256_bytes, write_json

MAX_CANDIDATES = 8


def prepare_ref(path, key):
    """A reference picture as PNG bytes: cut-outs are flattened on the key colour, big pictures are brought down to 1024 px. Returns (png, (w, h))."""
    img = Image.open(path)
    if img.mode in ('RGBA', 'LA', 'P'):
        img = flatten_on_key(img, key)
    img = img.convert('RGB')
    if max(img.size) > 1024:
        s = 1024.0 / max(img.size)
        img = img.resize((round(img.width * s), round(img.height * s)), Image.LANCZOS)
    return png_bytes(img), img.size


def index_of(label):
    """The candidate number of a label `<prefix>_c<n>`."""
    return int(label.rsplit('_c', 1)[1])


def next_index(raw_dir, prefix):
    """The number after the highest existing `<prefix>_c<n>.png` of a raw folder."""
    n = 0
    for p in Path(raw_dir).glob('%s_c*.png' % prefix) if Path(raw_dir).is_dir() else []:
        try:
            n = max(n, index_of(p.stem))
        except ValueError:
            pass
    return n + 1


def check_candidates(n):
    if n < 1 or n > MAX_CANDIDATES:
        raise SpriteError('--candidates must be 1..%d' % MAX_CANDIDATES)


def need_key(client):
    """Stop before anything is logged or called when the client's key is not in the environment (a client is anything with a `key_env` name)."""
    if not os.environ.get(client.key_env):
        raise SpriteError('%s is not set in the environment of this process (nothing was called, nothing was logged)' % client.key_env)


def print_dry_run_head(prompt):
    print('=' * 78)
    print('DRY RUN: nothing is sent, no API key is read, nothing is written')
    print('=' * 78)
    print(prompt)
    print('=' * 78)


def print_cost_line(est, per_call):
    print('estimated cost per call: $%.4f (%d text tokens, %d image tokens, %d output tokens%s)' %
          (per_call, est['text_tokens'], est['image_tokens'], est['output_tokens'], '' if est['measured'] else ', output tokens NOT measured for this quality'))


def print_budget_line(bud, raw_dir, total, cap):
    """The ledger so far and the budget guard's verdict for [param total] more dollars."""
    spent = bud.spent()
    print('spent so far in %s: $%.4f; cap $%.2f; %s' % (rel(Path(raw_dir) / 'log.jsonl'), spent, cap,
                                                         'would be REFUSED by the budget guard' if spent + total > cap + 1e-9 else 'within budget'))


def one_call(generator, bud, raw_dir, label, prompt, refs, estimate, model, quality, size, fields=None):
    """One generation: reserve the budget, call, save raw + response + prompt + refs, append the ledger line. Never raises: returns a status dict.
    [param refs] [(name, png bytes, (w, h))]; [param fields] extra ledger fields (kind, id, ...)."""
    raw_dir = Path(raw_dir)
    entry = dict(fields or {}, label=label, generator=generator.name, prompt_sha=sha256_bytes(prompt.encode('utf-8'))[:12],
                 refs=[{'name': n, 'sha12': sha256_bytes(p)[:12], 'size': list(s)} for n, p, s in refs], model=model, quality=quality, size=size, ts=time.strftime('%Y-%m-%dT%H:%M:%S'))
    entry = {k: v for k, v in entry.items() if v is not None}
    try:
        reserved = bud.reserve(estimate)
    except budget_mod.BudgetExceeded as e:
        return {'status': 'refused', 'error': str(e)}
    try:
        res = generator.generate(GenRequest(label, prompt, [(n, p) for n, p, _ in refs], size, quality, model))
    except GenerationError as e:
        entry.update({'status': 'failed', 'error': str(e), 'est_cost_usd': 0.0, 'cost_basis': 'none'})
        bud.settle(reserved, entry)
        return {'status': 'failed', 'error': str(e)}
    except Exception as e:                                           # noqa: nothing may escape a worker thread; the type is enough (the text could hold a key)
        entry.update({'status': 'failed', 'error': type(e).__name__, 'est_cost_usd': 0.0, 'cost_basis': 'none'})
        bud.settle(reserved, entry)
        return {'status': 'failed', 'error': type(e).__name__}
    cost = budget_mod.cost_from_usage(res.usage)
    basis = 'usage' if cost is not None else ('none' if not generator.network else 'estimate')
    if cost is None:
        cost = estimate if generator.network else 0.0
    path = raw_dir / ('%s.png' % label)
    raw_dir.mkdir(parents=True, exist_ok=True)
    path.write_bytes(res.png)
    write_json(raw_dir / ('%s.response.json' % label), res.response)
    (raw_dir / 'prompts').mkdir(exist_ok=True)
    (raw_dir / 'prompts' / ('%s.txt' % label)).write_text(prompt, encoding='utf-8', newline='\n')
    (raw_dir / 'refs').mkdir(exist_ok=True)
    for n, p, _ in refs:
        target = raw_dir / 'refs' / ('%s.png' % sha256_bytes(p)[:12])
        if not target.exists():
            target.write_bytes(p)
    entry.update({'status': 'ok', 'seconds': res.seconds, 'usage': res.usage, 'est_cost_usd': cost, 'cost_basis': basis, 'attempts': res.attempts, 'out_bytes': len(res.png),
                  'out_sha256': sha256_bytes(res.png)})
    bud.settle(reserved, entry)
    return {'status': 'ok', 'path': path, 'cost': cost, 'seconds': res.seconds}


def run_calls(generator, bud, raw_dir, labels, prompt, refs, estimate, model, quality, size, fields=None):
    """The same prompt drawn once per label, in parallel threads (the budget guard reserves each estimate under a lock first). Returns {label: status dict}."""
    results = {}

    def work(label):
        results[label] = one_call(generator, bud, raw_dir, label, prompt, refs, estimate, model, quality, size, fields)

    if len(labels) == 1:
        work(labels[0])
    else:
        ts = [threading.Thread(target=work, args=(l,)) for l in labels]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
    return results


def print_results(labels, results, bud, cap):
    """The per-label outcome lines and the running total. Returns the number of calls that succeeded."""
    ok = 0
    for label in labels:
        r = results[label]
        if r['status'] == 'ok':
            ok += 1
            print('%-14s ok       $%.4f  %5.1fs  %s' % (label, r['cost'] or 0.0, r['seconds'], rel(r['path'])))
        else:
            print('%-14s %-8s %s' % (label, r['status'], r['error']))
    print('spent so far: $%.4f of the $%.2f cap' % (bud.spent(), cap))
    return ok
