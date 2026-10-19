#!/usr/bin/env bash
# Build-loop commit gate: commit only if the full jest suite and the build
# pass (exit codes, not grepped output); with --smoke, also the end-to-end
# smoke (required for changes under src/content or src/ui). Usage:
#   tasks/commit-gate.sh <message-file> [--amend] [--smoke] -- <paths...>
set -uo pipefail
msg="$1"; shift
amend=""; smoke=""
while [ "${1:-}" = "--amend" ] || [ "${1:-}" = "--smoke" ]; do
  [ "$1" = "--amend" ] && amend="--amend"
  [ "$1" = "--smoke" ] && smoke=1
  shift
done
[ "${1:-}" = "--" ] && shift
cd "$(dirname "$0")/.."
log="$(mktemp)"
if ! npx jest --coverage=false --forceExit >"$log" 2>&1; then
  echo "GATE FAIL: jest"; grep -E "✕|^Tests:" "$log" | head -20; exit 1
fi
grep -E "^Tests:" "$log"
if ! npm run build >"$log" 2>&1; then echo "GATE FAIL: build"; tail -20 "$log"; exit 1; fi
if [ -n "$smoke" ]; then
  if ! timeout 400 npm run smoke >"$log" 2>&1; then echo "GATE FAIL: smoke"; grep -E "FAIL|SMOKE" "$log" | head -20; exit 1; fi
  grep -E "^SMOKE" "$log"
fi
git add -- "$@" dist && git commit -q $amend -F "$msg" && git log --oneline -1
