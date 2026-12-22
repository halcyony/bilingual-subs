#!/usr/bin/env bash
# Point the `stable` tag at an image, wait for the server to run it, and point
# it back if that fails. Dockhand follows `stable`. See lead/briefs/auto-deploy.md.
# Usage: IMAGE=ghcr.io/owner/name HEALTH_URL=... deploy.sh <commit> [--force]
# --force: deploy although the server is not healthy on the current `stable`.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
new=${1:?commit}
force=${2:-}
[[ $new =~ ^[0-9a-f]{7}$ ]] || { echo "not a 7-character commit"; exit 1; }

digest() { docker buildx imagetools inspect "$IMAGE:$1" --format '{{.Manifest.Digest}}'; }
commit_of() {
  docker buildx imagetools inspect "$IMAGE@$1" --format '{{json .Image}}' \
    | jq -r '[.. | objects | .Labels? // empty | .["org.opencontainers.image.revision"]? // empty][0] // ""' | cut -c1-7
}
point_stable_at() { docker buildx imagetools create -t "$IMAGE:stable" "$IMAGE@$1" >/dev/null; }

new_digest=$(digest "sha-$new")
old_digest=$(digest stable)
old=$(commit_of "$old_digest")
[[ $old =~ ^[0-9a-f]{7}$ ]] || { echo "cannot tell which commit stable is, so there is no way back: stopping"; exit 1; }
echo "stable: $old -> $new"

# A rollback that was never confirmed must not be overtaken by the next deploy.
if [[ $force != --force ]] && ! "$here/wait-live.sh" "$old" "${PRECHECK_MINUTES:-2}"; then
  echo "::error::Not deployed: the server is not healthy on the current version ($old). Fix that first, or run the roll back workflow."
  exit 1
fi

point_stable_at "$new_digest"
if "$here/wait-live.sh" "$new" "${LIVE_MINUTES:-30}"; then
  echo "live: $new"
  exit 0
fi

echo "::error::$new failed its live check. Going back to $old."
point_stable_at "$old_digest"
if "$here/wait-live.sh" "$old" "${LIVE_MINUTES:-30}"; then
  echo "::error::Rolled back: $old is live and healthy again. $new is not live."
else
  echo "::error::ROLLBACK NOT CONFIRMED: check the server. Later deploys stop until it is healthy on $old."
fi
exit 1
