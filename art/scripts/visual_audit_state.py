"""Has the visual audit of the map graphics been run on the CURRENT graphics?

    python -B visual_audit_state.py status [--stamp FILE]
    python -B visual_audit_state.py stamp --findings N [--note TEXT] [--stamp FILE]

The fingerprint is a hash of every file that decides how the map looks in the game (GRAPHICS below): the client's
world rendering code and shaders, the maps' client files. `stamp` records it
(after the artist finished an audit pass); `status` compares the working tree to the stamp and says CURRENT, STALE
(and which files differ) or NEVER. Exit code: 0 CURRENT, 1 STALE, 2 NEVER. Godot's *.import / *.uid noise is ignored and
text files are hashed with LF line endings, so the answer does not depend on git's autocrlf.

The stamp lives in `.claude/visual-audit.json` and is committed, so every checkout and worktree sees the same state.
"""
import argparse
import hashlib
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEFAULT_STAMP = REPO / '.claude' / 'visual-audit.json'

GRAPHICS = [
    'clientGodot/src/world',
    'shared/maps/*/*.client.json',
]
IGNORED_SUFFIXES = ('.import', '.uid')
TEXT_SUFFIXES = ('.gd', '.gdshader', '.gdshaderinc', '.tscn', '.tres', '.json')


def git(*args):
    return subprocess.run(['git', '-C', str(REPO), *args], capture_output=True, check=True).stdout


def fingerprint():
    out = git('ls-files', '-c', '-o', '--exclude-standard', '-z', '--', *GRAPHICS).decode('utf-8')
    files = {}
    for rel in sorted(set(p for p in out.split('\0') if p)):
        if rel.endswith(IGNORED_SUFFIXES) or '/archive/' in rel:
            continue
        path = REPO / rel
        if not path.is_file():
            continue
        data = path.read_bytes()
        if rel.endswith(TEXT_SUFFIXES):
            data = data.replace(b'\r\n', b'\n')
        files[rel] = hashlib.sha1(data).hexdigest()[:12]
    return files


def status(stamp_path):
    if not stamp_path.is_file():
        print('NEVER: no visual audit has been recorded (%s is missing). The graphics fingerprint covers %d files.' % (
            stamp_path.name, len(fingerprint())))
        return 2
    stamp = json.loads(stamp_path.read_text(encoding='utf-8'))
    old, now = stamp['files'], fingerprint()
    changed = sorted(p for p in now if p in old and now[p] != old[p])
    added = sorted(p for p in now if p not in old)
    removed = sorted(p for p in old if p not in now)
    if not (changed or added or removed):
        print('CURRENT: the graphics are unchanged since the visual audit of %s (%s findings).' % (stamp['date'][:10], stamp['findings']))
        return 0
    print('STALE: %d changed, %d added, %d removed since the visual audit of %s (%s findings then).' % (
        len(changed), len(added), len(removed), stamp['date'][:10], stamp['findings']))
    for label, items in (('changed', changed), ('added', added), ('removed', removed)):
        for p in items[:8]:
            print('  %s: %s' % (label, p))
        if len(items) > 8:
            print('  %s: ... and %d more' % (label, len(items) - 8))
    return 1


def stamp_now(stamp_path, findings, note):
    data = {
        'date': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'head': git('rev-parse', 'HEAD').decode().strip(),
        'findings': findings,
        'note': note,
        'files': fingerprint(),
    }
    stamp_path.parent.mkdir(parents=True, exist_ok=True)
    stamp_path.write_text(json.dumps(data, indent=1, sort_keys=True, ensure_ascii=False) + '\n', encoding='utf-8')
    print('stamped %d files, %d findings -> %s' % (len(data['files']), findings, stamp_path))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('command', choices=['status', 'stamp'])
    ap.add_argument('--stamp', default=str(DEFAULT_STAMP), help='stamp file (default .claude/visual-audit.json)')
    ap.add_argument('--findings', type=int, default=0, help='stamp: how many artifact classes the audit found')
    ap.add_argument('--note', default='', help='stamp: one line, e.g. the maps and tiers that were covered')
    a = ap.parse_args(argv)
    path = Path(a.stamp)
    return status(path) if a.command == 'status' else stamp_now(path, a.findings, a.note)


if __name__ == '__main__':
    sys.exit(main())
