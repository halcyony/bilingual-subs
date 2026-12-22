#!/usr/bin/env bash
# Wait until the server reports the given commit with a passed self-check.
# Usage: HEALTH_URL=... wait-live.sh <commit, 7 characters> [minutes]
# Exit 0: live and passed. 1: it reports failed, or time ran out.
# Prints only the status line or the kind of failure, never the address (it holds
# the add-on token): "HTTP 302" is usually Pangolin's login, "HTTP 404" a wrong
# path, "curl 6" an unknown host name, "curl 1" or "curl 3" a malformed address.
set -euo pipefail
want=${1:?commit}
minutes=${2:-30}
pause=${POLL_SECONDS:-20}
[[ $want =~ ^[0-9a-f]{7}$ ]] || { echo "not a 7-character commit"; exit 1; }
[[ -n ${HEALTH_URL:-} ]] || { echo "HEALTH_URL is not set"; exit 1; }
HEALTH_URL=${HEALTH_URL//[[:space:]]/} # a pasted line break
case $HEALTH_URL in
  https://*/health/deploy | http://127.0.0.1:*) ;;
  *) echo "HEALTH_URL must start with https:// and end with /health/deploy"; exit 1 ;;
esac
out=$(mktemp)
trap 'rm -f "$out"' EXIT
end=$((SECONDS + minutes * 60))
last=""
while (( SECONDS < end )); do
  code=0
  http=$(curl -sS --max-time 15 -o "$out" -w '%{http_code}' "$HEALTH_URL" 2>/dev/null) || code=$?
  body=$(head -c 200 "$out" | tr -cd 'a-z0-9 :,')
  : > "$out"
  if (( code )); then body="no answer (curl $code)"
  elif [[ $http != 200 ]]; then body="no answer (HTTP $http)"
  elif ! [[ $body =~ ^[0-9a-f]{7}\ (off|checking|passed|failed) ]]; then body="no answer (HTTP 200, but not the add-on)"
  fi
  if [[ $body != "$last" ]]; then echo "server: $body"; last=$body; fi
  case $body in
    "$want passed") exit 0 ;;
    "$want failed"*) exit 1 ;;
  esac
  sleep "$pause"
done
echo "gave up after $minutes minutes"
exit 1
