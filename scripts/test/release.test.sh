#!/usr/bin/env bash
# Tests scripts/release.sh against a throwaway git repository, with a fake gh and docker that
# record their calls. Nothing reaches GitHub or the registry. Run with make test-shell.
set -euo pipefail

script=$(cd "$(dirname "$0")/.." && pwd)/release.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
export LOG="$work/calls" PATH="$work/bin:$PATH" GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

cat >"$work/bin/gh" <<'FAKE'
#!/usr/bin/env bash
echo "gh $*" >>"$LOG"
[ "$1" != api ] || echo "$CI"
FAKE
cat >"$work/bin/docker" <<'FAKE'
#!/usr/bin/env bash
echo "docker $*" >>"$LOG"
[[ "$*" != *"inspect"*"/${MISSING:-none}:"* ]]
FAKE
chmod +x "$work/bin/"*

git init -q -b main "$work/repo"
cd "$work/repo"
commit() { git commit -q --allow-empty --no-verify -m "$1" && git rev-parse HEAD; }
first=$(commit first)
second=$(commit second)
third=$(commit third)
git update-ref refs/remotes/origin/main "$third"
git checkout -q -b side
stray=$(commit stray)

failures=0
check() {
  if "${@:2}"; then echo "ok: $1"; else
    echo "FAILED: $1" >&2
    sed 's/^/  | /' "$work/out" "$LOG" >&2
    failures=$((failures + 1))
  fi
}
release() {
  : >"$LOG"
  status=0
  "$script" "$@" >"$work/out" 2>&1 || status=$?
}
called() { grep -qF -- "$1" "$LOG"; }
# Refused with this message, and nothing was published.
refused() { [ "$status" -ne 0 ] && grep -qF -- "$1" "$work/out" && ! called create; }

export CI=success INTRO='Hello testers'

release v0.1.0 ''
published() {
  local image
  [ "$status" -eq 0 ] || return 1
  for image in gateway api web downloader; do
    called "--tag ghcr.io/lumavault/$image:v0.1.0 ghcr.io/lumavault/$image:$third" || return 1
  done
}
check 'the newest main commit is released when none is named' published
check 'the release is created last' grep -q '^gh release create v0.1.0 ' <(tail -n 1 "$LOG")
check 'the release points at the commit' called "--target $third"
check 'the intro is in the notes' called '--notes Hello testers'
check 'the first release does not list every pull request' test "$(grep -c generate-notes "$LOG")" = 0

git tag v0.9.0 "$second"
release v0.10.0 "$third"
check 'later notes start at the last release' called '--generate-notes --notes-start-tag v0.9.0'
check 'v0.10.0 counts as newer than v0.9.0' test "$status" = 0

release 0.10.0
check 'a version without v is refused' refused 'is not a version'
release v0.10
check 'a short version is refused' refused 'is not a version'
release v0.9.0
check 'an existing version is refused' refused 'already exists'
release v0.8.0
check 'an older version is refused' refused 'not newer than'
release v0.10.0 "$first"
check 'a commit before the last release is refused' refused 'is older than'
release v0.10.0 "$stray"
check 'a commit off main is refused' refused 'is not on main'
release v0.10.0 nonsense
check 'an unknown commit is refused' refused 'there is no commit'
CI=failure release v0.10.0
check 'a commit that failed CI is refused' refused 'CI on main has not passed'
CI='is still running' release v0.10.0
check 'a commit still in CI is refused' refused 'is still running'
MISSING=web release v0.10.0
check 'a commit with a missing image is refused' refused 'the web image'

[ "$failures" -eq 0 ] || { echo "$failures failed" >&2; exit 1; }
