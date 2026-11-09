#!/usr/bin/env bash
# Loads every scene headless and fails on load errors, script errors or engine ERROR lines.
set -u
cd "$(dirname "$0")/.."
GODOT="${GODOT:-/c/Tools/Godot/Godot_v4.7.2-stable_win64_console.exe}"
"$GODOT" --headless --path . --import >/dev/null 2>&1
OUT="$("$GODOT" --headless --path . --script res://tools/validate_scenes.gd 2>&1)"
STATUS=$?
echo "$OUT" | grep -v '^\s*$'
if echo "$OUT" | grep -qE 'SCRIPT ERROR|Parse Error|^ERROR:|Compile Error'; then
  echo "FAILED: errors in the output above" >&2
  exit 1
fi
exit $STATUS
