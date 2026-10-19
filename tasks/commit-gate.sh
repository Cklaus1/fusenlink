#!/usr/bin/env bash
# Build-loop commit gate: commit only if the full jest suite and the build
# pass (exit codes, not grepped output). Usage:
#   tasks/commit-gate.sh <message-file> [--amend] -- <paths...>
set -uo pipefail
msg="$1"; shift
amend=""
if [ "${1:-}" = "--amend" ]; then amend="--amend"; shift; fi
[ "${1:-}" = "--" ] && shift
cd "$(dirname "$0")/.."
log="$(mktemp)"
if ! npx jest --coverage=false --forceExit >"$log" 2>&1; then
  echo "GATE FAIL: jest"; grep -E "✕|^Tests:" "$log" | head -20; exit 1
fi
grep -E "^Tests:" "$log"
if ! npm run build >"$log" 2>&1; then echo "GATE FAIL: build"; tail -20 "$log"; exit 1; fi
git add -- "$@" dist && git commit -q $amend -F "$msg" && git log --oneline -1
