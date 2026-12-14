#!/usr/bin/env bash
# Upgrades the LumaVault stack on the NAS. Run it in the stack folder, beside compose.yaml and
# .env:
#   ./upgrade.sh          upgrades to the newest commit on main whose images are published
#   ./upgrade.sh <sha>    upgrades to that commit, given as a full or short hash
# A commit older than the running one is refused, since migrations only go forward.
# It ends by saying whether newer commits on main are still waiting for their images.
#
# Everything that can fail cheaply happens before the API stops: the images are checked and
# pulled, and the new compose.yaml is validated against .env. If any of that fails, the old
# compose.yaml and image tag are put back and the running stack is left untouched. See
# docs/NAS.md, Upgrade.
set -euo pipefail

REPO=lumavault/lumavault
IMAGES=(gateway api web downloader)
# How many commits back from the tip of main to look for published images.
LATEST_SEARCH_DEPTH=20
# How long to wait for every container to report healthy after the restart.
HEALTH_TIMEOUT_SECONDS=180

cd "$(dirname "$0")"

fail() {
  echo "upgrade: $*" >&2
  exit 1
}

[ -f compose.yaml ] && [ -f .env ] || fail "run this in the stack folder, beside compose.yaml and .env"
[ "$#" -le 1 ] || fail "usage: $0 [commit hash]"

# The NAS user may not be in the docker group.
if docker info >/dev/null 2>&1; then
  docker=(docker)
else
  docker=(sudo docker)
fi

# Prints the full hash for a branch, a short hash or an expression such as main~3.
resolve_commit() {
  curl -fsS -H 'Accept: application/vnd.github.sha' \
    "https://api.github.com/repos/$REPO/commits/$1"
}

# Succeeds when all four images exist for the commit. The registry is the only source that says
# so reliably: an image set can be incomplete while its publish run is still going.
images_published() {
  local image
  for image in "${IMAGES[@]}"; do
    "${docker[@]}" manifest inspect "ghcr.io/lumavault/$image:$1" >/dev/null 2>&1 || return 1
  done
}

# Walks back from the tip of main to the newest commit with images. The commits it passes on
# the way were pushed but are still being tested or built, so they are reported as pending.
pending=()
latest=
for ((back = 0; back < LATEST_SEARCH_DEPTH; back++)); do
  sha=$(resolve_commit "main~$back") || fail "could not read main from GitHub"
  if images_published "$sha"; then
    latest=$sha
    break
  fi
  pending+=("${sha:0:7}")
done
[ -n "$latest" ] || fail "none of the newest $LATEST_SEARCH_DEPTH commits on main has published images"

report_pending() {
  if [ "${#pending[@]}" -gt 0 ]; then
    echo "upgrade: ${#pending[@]} newer commit(s) on main have no images yet: ${pending[*]}"
    echo "upgrade: run this again once they are published"
  else
    echo "upgrade: nothing newer is pending on main"
  fi
}

current=$(sed -n 's/^LUMAVAULT_IMAGE_TAG=//p' .env)
[ -n "$current" ] || fail "LUMAVAULT_IMAGE_TAG is not set in .env"

if [ "$#" -eq 1 ]; then
  target=$(resolve_commit "$1") || fail "GitHub does not know commit $1"
  images_published "$target" || fail "commit ${target:0:7} has no published images"
else
  target=$latest
fi

if [ "$target" = "$current" ]; then
  echo "upgrade: already on ${current:0:7}, nothing to do"
  [ "$target" != "$latest" ] || report_pending
  exit 0
fi

# Migrations only go forward, so an older API would run on tables a newer one already changed.
# Diverged means the target is not on the history leading from what runs now.
direction=$(curl -fsS "https://api.github.com/repos/$REPO/compare/$current...$target" | jq -r .status) ||
  fail "could not ask GitHub how ${target:0:7} relates to ${current:0:7}"
case "$direction" in
  ahead) ;;
  behind) fail "${target:0:7} is older than ${current:0:7}, which is running now. Downgrades are refused." ;;
  *) fail "${target:0:7} does not come after ${current:0:7} on main (GitHub says $direction)" ;;
esac
echo "upgrade: ${current:0:7} -> ${target:0:7}"

staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
raw="https://raw.githubusercontent.com/$REPO/$target/deploy/nas"
curl -fsSLo "$staging/compose.yaml" "$raw/compose.yaml" || fail "could not download compose.yaml"
curl -fsSLo "$staging/.env.example" "$raw/.env.example" || fail "could not download .env.example"

# Settings the new version knows that .env has never heard of, set or commented out.
missing=$(comm -23 \
  <(sed -n 's/^#\{0,1\} \{0,1\}\([A-Z][A-Z0-9_]*\)=.*/\1/p' "$staging/.env.example" | sort -u) \
  <(sed -n 's/^#\{0,1\} \{0,1\}\([A-Z][A-Z0-9_]*\)=.*/\1/p' .env | sort -u))
if [ -n "$missing" ]; then
  echo "upgrade: this version adds settings that .env does not have:"
  echo "$missing" | sed 's/^/  /'
  echo "upgrade: see $raw/.env.example for what they do"
fi

cp -p compose.yaml "$staging/compose.yaml.old"
restore() {
  cp -p "$staging/compose.yaml.old" compose.yaml
  sed -i "s/^LUMAVAULT_IMAGE_TAG=.*/LUMAVAULT_IMAGE_TAG=$current/" .env
  fail "$* The stack is still running ${current:0:7}, unchanged."
}

cp "$staging/compose.yaml" compose.yaml
sed -i "s/^LUMAVAULT_IMAGE_TAG=.*/LUMAVAULT_IMAGE_TAG=$target/" .env

# Catches a new required setting that .env lacks while the old API is still serving.
"${docker[@]}" compose config --quiet || restore "The new compose.yaml does not accept this .env."
"${docker[@]}" compose pull --quiet || restore "Pulling the images failed."

# Past this point there is no going back: a migration cannot be undone by starting old images.
echo "upgrade: stopping the API so nothing writes while the database is copied and upgraded"
"${docker[@]}" compose stop api
if ! "${docker[@]}" compose up -d; then
  "${docker[@]}" compose logs --tail 20 migrate || true
  fail "the stack did not start. If a migration failed, see docs/NAS.md, Upgrade."
fi

"${docker[@]}" compose logs --no-log-prefix --tail 2 migrate

echo "upgrade: waiting for every container to be healthy"
deadline=$((SECONDS + HEALTH_TIMEOUT_SECONDS))
while "${docker[@]}" compose ps --format '{{.Status}}' | grep -qE 'starting|unhealthy'; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    "${docker[@]}" compose ps
    fail "some containers are not healthy after $HEALTH_TIMEOUT_SECONDS seconds"
  fi
  sleep 5
done

"${docker[@]}" compose ps --format 'table {{.Service}}\t{{.Status}}'
echo "upgrade: now running ${target:0:7}"
if [ "$target" = "$latest" ]; then
  report_pending
else
  echo "upgrade: the newest commit with images is ${latest:0:7}"
fi
