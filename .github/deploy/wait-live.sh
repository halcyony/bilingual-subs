#!/usr/bin/env bash
# Wait until the server reports the given commit with a passed self-check.
# Usage: HEALTH_URL=... wait-live.sh <commit, 7 characters> [minutes]
# Exit 0: live and passed. 1: it reports failed, or time ran out.
# Prints only the status line, never the address (it holds the add-on token).
set -euo pipefail
want=${1:?commit}
minutes=${2:-30}
pause=${POLL_SECONDS:-20}
[[ $want =~ ^[0-9a-f]{7}$ ]] || { echo "not a 7-character commit"; exit 1; }
[[ -n ${HEALTH_URL:-} ]] || { echo "HEALTH_URL is not set"; exit 1; }
end=$((SECONDS + minutes * 60))
last=""
while (( SECONDS < end )); do
  body=$(curl -fsS --max-time 15 "$HEALTH_URL" 2>/dev/null | head -c 200 | tr -cd 'a-z0-9 :,') || body=""
  [[ $body =~ ^[0-9a-f]{7}\ (off|checking|passed|failed) ]] || body="no answer"
  if [[ $body != "$last" ]]; then echo "server: $body"; last=$body; fi
  case $body in
    "$want passed") exit 0 ;;
    "$want failed"*) exit 1 ;;
  esac
  sleep "$pause"
done
echo "gave up after $minutes minutes"
exit 1
