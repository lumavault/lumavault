#!/usr/bin/env bash
# Makes a LumaVault release from a commit on main that was already built and tested. The Release
# workflow runs it; see docs/RELEASES.md.
#   scripts/release.sh <version> [commit]
# The version looks like v0.1.0. Without a commit it takes the newest one on main. INTRO in the
# environment is put above the list of merged pull requests in the release notes.
#
# Every check runs before anything is published. The images get the version name first and the
# git tag and GitHub release come last, so a release never exists without its images. A run that
# stopped halfway can simply be run again.
#
# Needs git with the full history and tags, gh with GH_TOKEN, and docker signed in to ghcr.io.
set -euo pipefail

REPO=${GITHUB_REPOSITORY:-lumavault/lumavault}
IMAGES=(gateway api web downloader)

fail() {
  echo "release: $*" >&2
  exit 1
}

[ "$#" -ge 1 ] && [ "$#" -le 2 ] || fail "usage: $0 <version> [commit]"
version=$1
# An unfilled commit box in the workflow arrives as an empty argument.
ref=${2:-origin/main}

[[ $version =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] ||
  fail "$version is not a version. Use three numbers, such as v0.1.0."

sha=$(git rev-parse -q --verify --end-of-options "$ref^{commit}") || fail "there is no commit $ref"
git merge-base --is-ancestor "$sha" origin/main || fail "${sha:0:7} is not on main"

previous=$(git tag --list 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1 || true)
if [ -n "$previous" ]; then
  [ "$version" != "$previous" ] || fail "$version already exists"
  [ "$(printf '%s\n' "$previous" "$version" | sort -V | tail -n 1)" = "$version" ] ||
    fail "$version is not newer than the last release, $previous"
  # The NAS refuses to go to an older commit, so a release must not hold one.
  git merge-base --is-ancestor "$previous" "$sha" ||
    fail "${sha:0:7} is older than the last release, $previous"
fi

ci=$(gh api "repos/$REPO/actions/workflows/ci.yml/runs?head_sha=$sha&event=push&branch=main&per_page=1" \
  --jq '.workflow_runs[0] | if . == null then "never ran" elif .status != "completed" then "is still running" else .conclusion end')
[ "$ci" = success ] || fail "CI on main has not passed for ${sha:0:7} (it says: $ci)"

for image in "${IMAGES[@]}"; do
  docker buildx imagetools inspect "ghcr.io/lumavault/$image:$sha" >/dev/null ||
    fail "the $image image for ${sha:0:7} is missing. Check its Publish images run."
done

echo "release: $version is ${sha:0:7}, and CI passed for it"
for image in "${IMAGES[@]}"; do
  echo "release: naming the $image image $version"
  docker buildx imagetools create --tag "ghcr.io/lumavault/$image:$version" "ghcr.io/lumavault/$image:$sha"
done

notes=(--notes "${INTRO:-}")
if [ -n "$previous" ]; then
  notes+=(--generate-notes --notes-start-tag "$previous")
else
  # Without an earlier release, GitHub would list every pull request ever merged.
  echo "release: this is the first release, so its notes are only the intro"
fi
gh release create "$version" --repo "$REPO" --target "$sha" --title "$version" --latest "${notes[@]}"
echo "release: $version is out. Install it on the NAS with ./upgrade.sh"
