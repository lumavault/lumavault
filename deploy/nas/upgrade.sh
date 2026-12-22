#!/usr/bin/env bash
# Upgrades the LumaVault stack on the NAS. Run it in the stack folder, beside compose.yaml and
# .env:
#   ./upgrade.sh          upgrades to the newest commit on main whose images are published and
#                         whose CI run on main passed
#   ./upgrade.sh <sha>    upgrades to that commit as soon as its images are published, without
#                         waiting for CI, given as a full or short hash or as main for the tip
# It ends by saying whether newer commits on main are still waiting for their images or tests.
# It starts by saying whether this copy matches the one for the version the stack is on.
# Once it commits to the new version, it also replaces itself and restart.sh with that commit's
# copies, so the next run uses them. When the stack is already on that commit, replacing the two
# scripts is all it does.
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
command -v jq >/dev/null || fail "jq is missing; it reads the CI results from GitHub"

current=$(sed -n 's/^LUMAVAULT_IMAGE_TAG=//p' .env)
[ -n "$current" ] || fail "LUMAVAULT_IMAGE_TAG is not set in .env"

echo "upgrade: the stack is on ${current:0:7}. This copy of the script updates itself and restart.sh."
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
# Only informs, so a failed download does not stop the upgrade.
if ! curl -fsLo "$staging/running.sh" "https://raw.githubusercontent.com/$REPO/$current/deploy/nas/upgrade.sh"; then
  echo "upgrade: could not fetch the upgrade.sh for ${current:0:7} to compare this copy with"
elif cmp -s "$staging/running.sh" "${0##*/}"; then
  echo "upgrade: this copy matches the upgrade.sh for ${current:0:7}"
else
  echo "upgrade: this copy differs from the upgrade.sh for ${current:0:7}: edited, or from another version"
fi
echo "upgrade: looking for the newest commit on main with published images and passing tests"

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

# Prints how the CI run on main went for the commit: passed, running, failed, cancelled, or
# untested when the commit has no CI run on main, such as a pull request commit. Images are
# published as soon as a commit lands, before CI finishes, so they alone do not mean it passed.
ci_result() {
  local run
  run=$(curl -fsS "https://api.github.com/repos/$REPO/actions/workflows/ci.yml/runs?head_sha=$1&event=push&branch=main&per_page=1") ||
    fail "could not read the CI results from GitHub"
  jq -r '.workflow_runs[0] // empty | if .status != "completed" then "running"
    elif .conclusion == "success" then "passed" elif .conclusion == "failure" then "failed"
    else .conclusion end' <<<"$run" | grep . || echo untested
}

# Walks back from the tip of main to the newest commit with images that passed CI. The commits it
# passes on the way are reported with why they were skipped.
pending=()
latest=
for ((back = 0; back < LATEST_SEARCH_DEPTH; back++)); do
  sha=$(resolve_commit "main~$back") || fail "could not read main from GitHub"
  # The result finishes this line once the slow lookups return.
  printf 'upgrade: checking %s: ' "${sha:0:7}"
  if ! images_published "$sha"; then
    echo "no images yet, skipping"
    pending+=("${sha:0:7} (no images yet)")
    continue
  fi
  result=$(ci_result "$sha")
  if [ "$result" = passed ]; then
    echo "images published and tests passed"
    latest=$sha
    break
  fi
  echo "tests $result, skipping"
  pending+=("${sha:0:7} (tests $result)")
done
[ -n "$latest" ] || fail "none of the newest $LATEST_SEARCH_DEPTH commits on main has published images and passed CI"

report_pending() {
  if [ "${#pending[@]}" -gt 0 ]; then
    echo "upgrade: ${#pending[@]} newer commit(s) on main are not ready:"
    printf '  %s\n' "${pending[@]}"
    echo "upgrade: run this again once they are, or pass a commit hash to take one now"
  else
    echo "upgrade: nothing newer is pending on main"
  fi
}

if [ "$#" -eq 1 ]; then
  echo "upgrade: checking the commit you named, $1"
  target=$(resolve_commit "$1") || fail "GitHub does not know commit $1"
  images_published "$target" || fail "commit ${target:0:7} has no published images"
  result=$(ci_result "$target")
  [ "$result" = passed ] || echo "upgrade: warning: CI on main has not passed for ${target:0:7} (tests $result)"
else
  target=$latest
fi

raw="https://raw.githubusercontent.com/$REPO/$target/deploy/nas"

# Downloads one of the target commit's deploy files into the staging folder.
download() {
  echo "upgrade: downloading $1"
  curl -fsSLo "$staging/$1" "$raw/$1" || fail "could not download $1"
}

# Bash reads a script as it runs, so each one is swapped in by a rename. This run keeps reading
# the old file, and the next run gets the new one.
replace_scripts() {
  local script
  for script in upgrade.sh restart.sh; do
    if cmp -s "$staging/$script" "$script"; then
      echo "upgrade: $script is already the copy from ${target:0:7}"
    else
      echo "upgrade: replacing $script with the copy from ${target:0:7}, used from the next run"
    fi
    cp "$staging/$script" ".$script.new"
    chmod +x ".$script.new"
    mv -f ".$script.new" "$script"
  done
}

if [ "$target" = "$current" ]; then
  echo "upgrade: already on ${current:0:7}, so the stack stays as it is"
  download upgrade.sh
  download restart.sh
  replace_scripts
  [ "$target" != "$latest" ] || report_pending
  exit 0
fi
echo "upgrade: ${current:0:7} -> ${target:0:7}"

for file in compose.yaml .env.example upgrade.sh restart.sh; do
  download "$file"
done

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
echo "upgrade: checking that the new compose.yaml accepts .env"
"${docker[@]}" compose config --quiet || restore "The new compose.yaml does not accept this .env."
echo "upgrade: pulling the new images, which can take a few minutes"
"${docker[@]}" compose pull || restore "Pulling the images failed."

replace_scripts

# Past this point there is no going back: a migration cannot be undone by starting old images.
# The downloader stops first so it can hand its running jobs back while the API still answers.
# Otherwise each job waits out its lease and counts as the downloader not responding.
echo "upgrade: stopping the downloader so it hands its running jobs back to the API"
"${docker[@]}" compose stop downloader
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
  echo "upgrade: the newest commit with images that passed CI is ${latest:0:7}"
fi
