#!/usr/bin/env bash
# Runs the GDScript unit tests headless and fails on SCRIPT/Parse errors too (the in-process runner can't see those).
# Usage: tests/run_tests.sh [test_models test_logic ...]     (GODOT=/path/to/godot to override the executable)
set -u
cd "$(dirname "$0")/.."
GODOT="${GODOT:-/c/Tools/Godot/Godot_v4.7.2-stable_win64_console.exe}"
"$GODOT" --headless --path . --import >/dev/null 2>&1
OUT="$("$GODOT" --headless --path . --script res://tests/run_tests.gd -- "$@" 2>&1)"
STATUS=$?
echo "$OUT" | grep -v '^\s*$'
if echo "$OUT" | grep -qE 'SCRIPT ERROR|Parse Error|Compile Error'; then
  echo "FAILED: script errors in the output above" >&2
  exit 1
fi
exit $STATUS
