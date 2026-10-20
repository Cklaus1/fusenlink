#!/usr/bin/env bash
# Kill processes whose command line matches a pattern — but never this
# script or any of its ancestors. `pkill -f <pattern>` from a shell whose
# own command line contains the pattern kills that shell (lessons.md: hit
# three times on 2026-10-19/20).
# Usage: tasks/killp.sh <extended-regex> [signal]
set -uo pipefail
pattern="$1"; sig="${2:-TERM}"
ancestors=" "
pid=$$
while [ "$pid" -gt 1 ]; do
  ancestors+="$pid "
  pid=$(ps -o ppid= -p "$pid" | tr -d ' ')
  [ -z "$pid" ] && break
done
for p in $(pgrep -f -- "$pattern"); do
  case "$ancestors" in *" $p "*) continue ;; esac
  kill -s "$sig" "$p" 2>/dev/null && echo "killed $p: $(ps -o args= -p "$p" 2>/dev/null || true)"
done
exit 0
