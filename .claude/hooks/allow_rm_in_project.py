#!/usr/bin/env python3
"""PreToolUse hook for the Bash tool: auto-approve a plain `rm` whose every target is inside this project.

Prints a JSON "allow" decision only when the whole command is one simple `rm` (optional -r/-R/-f/-v flags, then
paths) and every path resolves (symlinks and `..` included) to somewhere strictly inside the project directory.
Anything else prints nothing, which leaves the normal permission flow (the prompt) in charge. It never denies.

Refused on purpose (falls through to the prompt): the project root itself, anything under a `.git` directory, a
direct child of the project root removed recursively (`rm -rf server`), shell syntax (`; && | $ ` globs, redirects,
subshells, backslashes, `~`), and any other rm flag (`--no-preserve-root`, `-i`, ...).
"""
import json
import os
import re
import shlex
import sys

ROOT = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SHELL_SYNTAX = set(";&|`$()<>{}[]*?~\\!#\n\r")
ALLOWED_FLAGS = set("rRfv")


def to_native(path: str) -> str:
    """Git Bash spells C:\\x as /c/x; Python on Windows would read that as C:\\c\\x."""
    m = re.match(r"^/([A-Za-z])(/.*)?$", path)
    return f"{m.group(1)}:{m.group(2) or '/'}" if m else path


def resolve(path: str, cwd: str) -> str:
    path = to_native(path)
    if not os.path.isabs(path):
        path = os.path.join(cwd, path)
    return os.path.realpath(path)


def parse_rm(command: str):
    """-> (recursive, [paths]) for a plain `rm`, else None."""
    if any(c in SHELL_SYNTAX for c in command):
        return None
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return None
    if not tokens or tokens[0] != "rm":
        return None
    recursive = False
    i = 1
    while i < len(tokens) and tokens[i].startswith("-") and tokens[i] != "-":
        if tokens[i] == "--":
            i += 1
            break
        flags = tokens[i][1:]
        if not flags or any(c not in ALLOWED_FLAGS for c in flags):
            return None
        recursive = recursive or "r" in flags or "R" in flags
        i += 1
    paths = tokens[i:]
    if not paths or any(p.startswith("-") for p in paths):
        return None
    return recursive, paths


def target_ok(real: str, recursive: bool) -> bool:
    root = os.path.normcase(ROOT)
    norm = os.path.normcase(real)
    if not norm.startswith(root + os.sep):
        return False  # outside the project, or the project root itself
    parts = norm[len(root) + 1:].split(os.sep)
    if ".git" in parts:
        return False
    if recursive and len(parts) == 1:
        return False
    return True


def main() -> None:
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return
    if data.get("tool_name") != "Bash":
        return
    command = str((data.get("tool_input") or {}).get("command", "")).strip()
    cwd = to_native(str(data.get("cwd") or ""))
    parsed = parse_rm(command)
    if parsed is None or not cwd:
        return
    recursive, paths = parsed
    if not all(target_ok(resolve(p, cwd), recursive) for p in paths):
        return
    json.dump({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "allow",
        "permissionDecisionReason": "rm target(s) are inside the project directory",
    }}, sys.stdout)


if __name__ == "__main__":
    main()
