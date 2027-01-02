#!/usr/bin/env bash
# Tests upgrade.sh and restart.sh in a throwaway stack folder, with a fake docker, curl, df, sudo
# and sleep that record their calls. Nothing reaches docker, GitHub or the registry. Run with
# make test-shell.
set -euo pipefail

nas=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin"
export FAKE="$work/fake" NAS="$nas" REAL_PATH="$PATH"
export PATH="$work/bin:$PATH"

# Commits: OLD is running, then V2 (release v0.2.0), then TIP (tests still running).
export OLD=1111111111111111111111111111111111111111
export V2=2222222222222222222222222222222222222222
export TIP=3333333333333333333333333333333333333333

cat >"$work/bin/sleep" <<'FAKE'
#!/usr/bin/env bash
PATH=$REAL_PATH exec sleep 0.02
FAKE
cat >"$work/bin/df" <<'FAKE'
#!/usr/bin/env bash
free=${FREE_KB:-99999999}
[[ "$*" != *dumps-folder* ]] || free=${DUMPS_FREE_KB:-99999999}
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nx 1 1 %s 1%% /\n' "$free"
FAKE
cat >"$work/bin/sudo" <<'FAKE'
#!/usr/bin/env bash
echo "sudo $*" >>"$FAKE/calls"
NEEDS_SUDO= exec "$@"
FAKE
cat >"$work/bin/curl" <<'FAKE'
#!/usr/bin/env bash
out=/dev/stdout url=
for arg; do [[ $arg == https://* ]] && url=$arg; done
while [ $# -gt 0 ]; do [ "$1" != -o ] || out=$2; shift; done
echo "curl $url" >>"$FAKE/calls"
answer() { printf '%s' "$2" >"$out"; printf '%s' "$1"; exit 0; }
runs() { answer 200 "{\"workflow_runs\":[$1]}"; }
number() { case $1 in "$OLD" | v0.1.0) echo 1 ;; "$V2" | v0.2.0) echo 2 ;; "$TIP") echo 3 ;; v0.2.1) echo 4 ;; *) echo 0 ;; esac; }
[ -z "${GITHUB_STATUS:-}" ] || [[ $url != *api.github.com* ]] || answer "$GITHUB_STATUS" '{}'
case $url in
  *ghcr.io/token*) echo '{"token":"t"}' ;;
  *ghcr.io/v2/*) [[ $url != *"${NO_IMAGES:-none}" ]] && printf 200 || printf 404 ;;
  */releases/latest) [ -n "${NEWEST-v0.2.0}" ] && answer 200 "{\"tag_name\":\"${NEWEST-v0.2.0}\"}" || answer 404 '{}' ;;
  */commits/v0.1.0 | */commits/1111111) answer 200 "{\"sha\":\"$OLD\"}" ;;
  */commits/v0.2.0 | */commits/2222222) answer 200 "{\"sha\":\"$V2\"}" ;;
  */commits/v0.2.1) answer 200 '{"sha":"4444444444444444444444444444444444444444"}' ;;
  */commits/main | */commits/3333333 | */commits/"$TIP") answer 200 "{\"sha\":\"$TIP\"}" ;;
  */commits/*) answer 422 '{}' ;;
  *status=success*) runs "{\"head_sha\":\"$TIP\"},{\"head_sha\":\"$V2\"}" ;;
  *head_sha="$TIP"*) runs '{"status":"in_progress","conclusion":null}' ;;
  *head_sha=*) runs '{"status":"completed","conclusion":"success"}' ;;
  */compare/*)
    pair=${url##*/compare/} pair=${pair%%\?*}
    from=$(number "${pair%%...*}") to=${pair##*...}
    [ "$to" != 4444444444444444444444444444444444444444 ] || to=v0.2.1
    to=$(number "$to")
    [ "$from" != 0 ] || answer 404 '{}'
    status=identical
    [ "$to" -le "$from" ] || status=ahead
    [ "$to" -ge "$from" ] || status=behind
    answer 200 "{\"status\":\"$status\",\"total_commits\":5,\"files\":[{\"filename\":\"apps/api/migrations/iam/0001_a.sql\"},{\"filename\":\"README.md\"}]}"
    ;;
  *raw.githubusercontent.com*)
    file=${url##*/}
    cp "$NAS/$file" "$out"
    [ "$file" != compose.yaml ] || echo "# from ${url%/deploy/*}" >>"$out"
    [ "$file" != restart.sh ] || echo '# new copy' >>"$out"
    [ "$file" != .env.example ] || echo 'LUMAVAULT_BRAND_NEW=' >>"$out"
    printf 200
    ;;
esac
FAKE
# Keeps the running version in $FAKE/running and the applied migrations in $FAKE/migrations.
cat >"$work/bin/docker" <<'FAKE'
#!/usr/bin/env bash
echo "docker $*" >>"$FAKE/calls"
[ -z "${NEEDS_SUDO:-}" ] || exit 1
tag() { sed -n 's/^LUMAVAULT_IMAGE_TAG=//p' .env; }
container() { printf '{"Service":"%s","Image":"ghcr.io/lumavault/%s:%s","State":"%s","Health":"%s","ExitCode":%s,"Labels":""}\n' "$1" "$1" "$(cat "$FAKE/running")" "$2" "$3" "$4"; }
case "$*" in
  'info --format'*) echo /docker ;;
  info) ;;
  *'config --format json')
    [ -z "${BAD_ENV:-}" ] || { echo 'set NEW_THING in .env' >&2; exit 1; }
    echo '{"services":{"api":{"restart":"unless-stopped"},"gateway":{},"web":{},"postgres":{},
      "migrate":{"restart":"no","volumes":[{"source":"/dumps-folder","target":"/dumps"}]},
      "vpn":{"profiles":["downloader"]},"downloader":{"profiles":["downloader"]},"gatus":{},"backup":{}}}' ;;
  *'config --quiet') [ -z "${BAD_ENV:-}" ] ;;
  *pull)
    [ -z "${INTERRUPT_PULL:-}" ] || { kill -INT "$PPID"; trap - INT; kill -INT $$; }
    [ -z "${PULL_FAILS:-}" ] ;;
  *'up -d vpn'*)
    [ -z "${KILLED_LATE:-}" ] || { kill -9 "$PPID"; exit 1; }
    rm -f "$FAKE/downloader-down"; [ -z "${VPN_FAILS:-}" ] ;;
  *'stop downloader') : >"$FAKE/downloader-down" ;;
  *'stop api') [ -z "${STOP_FAILS:-}" ] ;;
  *down) [ -z "${DOWN_FAILS:-}" ] ;;
  # The migration that was still running when another service failed is stopped before it commits.
  *'stop migrate') rm -f "$FAKE/migrating" ;;
  *'run --rm -T --no-deps migrate sh -c'*)
    # Runs the real lookup on a folder of its own in place of /dumps.
    args=("$@")
    for i in "${!args[@]}"; do [ "${args[i]}" != -c ] || break; done
    sh -c "${args[i + 1]//\/dumps/$FAKE/dumps}" "${args[@]:i + 2}" | sed "s|$FAKE||" ;;
  *'run --rm -T --no-deps migrate rm -f'*) rm -f "$FAKE/dumps/before-upgrade.dump" ;;
  *'up -d'*)
    [ ! -e "$FAKE/migrating" ] || echo changed >"$FAKE/migrations"
    tag >"$FAKE/running"
    rm -f "$FAKE/api-down"
    if [ "$(tag)" = "${BROKEN:-}" ]; then
      if [ -n "${MIGRATES:-}" ]; then
        number=$(ls "$FAKE/dumps" | wc -l)
        cp "$FAKE/migrations" "$FAKE/dumps/lumavault-2099-01-01T00-00-0$((number))Z.dump"
        echo changed >"$FAKE/migrations"
      fi
      [ -z "${STILL_MIGRATING:-}" ] || : >"$FAKE/migrating"
      [ -z "${DATABASE_DOWN:-}" ] || : >"$FAKE/migrations"
      [ -z "${UP_FAILS:-}" ] || { : >"$FAKE/api-down"; exit 1; }
      [ -z "${KILLED:-}" ] || { : >"$FAKE/api-down"; kill -9 "$PPID"; exit 1; }
      [ -z "${SLOW_START:-}" ] || PATH=$REAL_PATH sleep 2
    fi ;;
  *'ps -a --format json')
    state=running health=healthy
    [ "$(cat "$FAKE/running")" != "${BROKEN:-}" ] || { state=${BROKEN_STATE:-running} health=${BROKEN_HEALTH-healthy}; }
    [ ! -e "$FAKE/api-down" ] || state=exited health=
    container api "$state" "$health" 0
    container gateway running healthy 0
    container web running healthy 0
    container postgres running healthy 0
    container migrate exited '' 0
    container vpn running healthy 0
    [ -e "$FAKE/downloader-down" ] || container downloader running healthy 0
    container backup running '' 0
    container gatus "${GATUS_STATE:-running}" '' 0 ;;
  *pg_database_size*) echo 1000 ;;
  *'exec -T postgres'*) cat "$FAKE/migrations" ;;
  *logs*) echo "the logs of ${!#}" ;;
  'ps -a --format {{.Image}}') echo ghcr.io/lumavault/api:teststack ;;
  'image ls'*) printf '%s\n' "ghcr.io/lumavault/api:ancient" "ghcr.io/lumavault/api:$OLD" ghcr.io/lumavault/api:v0.2.0 ghcr.io/lumavault/api:teststack other/app:1 ;;
  'image inspect'*) exit 1 ;;
esac
FAKE
chmod +x "$work/bin/"*

# A fresh stack on OLD, with this checkout's scripts.
fresh() {
  rm -rf "$FAKE" "$work/stack"
  mkdir "$FAKE" "$FAKE/dumps" "$work/stack"
  # A copy from an upgrade long ago, which must never be offered.
  echo ancient >"$FAKE/dumps/lumavault-2026-01-01T00-00-00Z.dump"
  cd "$work/stack"
  cp "$nas/upgrade.sh" "$nas/restart.sh" "$nas/compose.yaml" .
  sed "s/^LUMAVAULT_IMAGE_TAG=.*/LUMAVAULT_IMAGE_TAG=$OLD/" "$nas/.env.example" >.env
  chmod 600 .env
  cp .env compose.yaml "$FAKE/"
  echo "$OLD" >"$FAKE/running"
  echo iam:1 >"$FAKE/migrations"
  : >"$FAKE/calls"
}
run() {
  status=0
  "$@" >"$FAKE/out" 2>&1 </dev/null || status=$?
}

failures=0
check() {
  if "${@:2}"; then echo "ok: $1"; else
    echo "FAILED: $1" >&2
    sed 's/^/  | /' "$FAKE/out" "$FAKE/calls" >&2
    failures=$((failures + 1))
  fi
}
says() { grep -qF -- "$1" "$FAKE/out"; }
called() { grep -qE -- "$1" "$FAKE/calls"; }
is_on() { grep -qx "LUMAVAULT_IMAGE_TAG=$1" .env && [ "$(cat "$FAKE/running")" = "$1" ]; }
succeeded() { [ "$status" = 0 ]; }
failed() { [ "$status" != 0 ]; }
finished() { [ ! -e .upgrade/state ] && [ ! -e .upgrade/lock ]; }
# The stack was never touched: same files, and no service stopped or started.
untouched() { cmp -s .env "$FAKE/.env" && cmp -s compose.yaml "$FAKE/compose.yaml" && [ ! -e .upgrade/state ] && ! called 'compose (stop|up|down)'; }
both() { eval "$1" && eval "$2"; }

echo '# a normal upgrade'
fresh
run ./upgrade.sh --yes
check 'installs the newest release' both succeeded finished
check 'the stack runs the release' is_on v0.2.0
check 'the new compose.yaml is in place' grep -q "$V2" compose.yaml
check 'stops the downloader, then the API, then starts' test "$(grep -oE 'compose (stop [a-z]+|up -d [a-z]+)' "$FAKE/calls" | tr '\n' ',')" = 'compose stop downloader,compose stop api,compose up -d api,compose up -d vpn,'
check 'pulls before it stops anything' test "$(grep -nE ' pull$' "$FAKE/calls" | cut -d: -f1)" -lt "$(grep -n 'stop downloader' "$FAKE/calls" | cut -d: -f1)"
check 'replaces the scripts' grep -q 'new copy' restart.sh
check 'shows the plan' says 'the database changes (1 migration(s))'
check 'lists new settings' says 'LUMAVAULT_BRAND_NEW'
check 'keeps .env private' test -n "$(find .env -perm 600)"
check 'changes only the tag in .env' test "$(diff .env "$FAKE/.env" | grep -c '^[<>]')" = 2
check 'saves the run in a log' grep -q 'now running v0.2.0' .upgrade/logs/*.log
check 'removes the image from two versions back' called 'image rm ghcr.io/lumavault/api:ancient'
check 'keeps every other image' test "$(grep -c 'image rm' "$FAKE/calls")" = 1
: >"$FAKE/calls"
run ./upgrade.sh
check 'a second run has nothing to do' says 'already on v0.2.0'
check 'and does not touch the stack' test "$(grep -cE 'compose (stop|up|down)' "$FAKE/calls")" = 0

echo '# asking first'
fresh
run ./upgrade.sh
check 'no answer changes nothing' both failed untouched
status=0; echo y | ./upgrade.sh >"$FAKE/out" 2>&1 || status=$?
check 'y goes on' is_on v0.2.0
fresh
run ./upgrade.sh --dry-run
check 'a dry run shows the plan and changes nothing' both succeeded untouched
check 'a dry run leaves no files behind' test ! -e .upgrade
run ./upgrade.sh --help
check '--help explains the options' says '--dry-run'
run ./upgrade.sh --nonsense
check 'an unknown option is refused' both failed untouched

echo '# choosing a version'
fresh
run ./upgrade.sh --yes 2222222
check 'a commit can be named' is_on "$V2"
check 'only that commit is looked up' test "$(grep -cE 'api.github.com' "$FAKE/calls")" = 3
fresh
run ./upgrade.sh --yes 3333333
check 'a commit still in CI is refused' both failed untouched
check 'and says how to take it anyway' says '--skip-ci'
run ./upgrade.sh --yes --skip-ci 3333333
check '--skip-ci takes it' is_on "$TIP"
run ./upgrade.sh --yes v0.2.0
check 'an older version is refused' both failed finished
check 'and says so' says 'never goes to an older version'
run ./upgrade.sh --yes
check 'a stack past the newest release is left alone' both succeeded finished
check 'and stays where it was' is_on "$TIP"
fresh
NO_IMAGES=$TIP run ./upgrade.sh --yes main
check 'main skips a tested commit without images' is_on "$V2"
fresh
NEWEST='' run ./upgrade.sh --yes
check 'without a release it points at main' says './upgrade.sh main'
NO_IMAGES=web/manifests/v0.2.0 run ./upgrade.sh --yes
check 'a release with a missing image is refused' both failed untouched
GITHUB_STATUS=403 run ./upgrade.sh --yes
check 'the GitHub limit is explained' says 'limit of 60 an hour'

echo '# failing before the stack is touched'
fresh
PULL_FAILS=1 run ./upgrade.sh --yes
check 'a failed pull changes nothing' both failed untouched
fresh
BAD_ENV=1 run ./upgrade.sh --yes
check 'a rejected .env changes nothing' both failed untouched
check 'and shows what is missing' says 'set NEW_THING in .env'
fresh
FREE_KB=1000000 run ./upgrade.sh --yes
check 'too little room for the images changes nothing' both failed untouched
fresh
DUMPS_FREE_KB=999 run ./upgrade.sh --yes
check 'too little room for the database copy changes nothing' both failed untouched
check 'and says which folder' says '/dumps-folder'
fresh
INTERRUPT_PULL=1 run ./upgrade.sh --yes
check 'Ctrl-C during the pull changes nothing' both failed untouched
run ./upgrade.sh --yes
check 'and the next run upgrades' is_on v0.2.0

echo '# a new version that does not start'
for broken in 'unhealthy running unhealthy' 'restarting restarting ' 'exited exited '; do
  read -r what state health <<<"$broken"
  fresh
  BROKEN=v0.2.0 BROKEN_STATE=$state BROKEN_HEALTH=$health run ./upgrade.sh --yes
  check "$what: goes back when the database is unchanged" both failed finished
  check "$what: the old version runs again" is_on "$OLD"
  check "$what: the old compose.yaml is back" cmp compose.yaml "$FAKE/compose.yaml"
  check "$what: shows the container's logs" says 'the logs of api'
done
fresh
BROKEN=v0.2.0 UP_FAILS=1 run ./upgrade.sh --yes
check 'a failed start goes back too' is_on "$OLD"
fresh
VPN_FAILS=1 run ./upgrade.sh --yes
check 'a VPN that fails does not undo the upgrade' both failed finished
check 'and the site runs the new version' is_on v0.2.0

fresh
GATUS_STATE=restarting run ./upgrade.sh --yes
check 'a broken monitor does not undo the upgrade' is_on v0.2.0
fresh
BROKEN=v0.2.0 UP_FAILS=1 STILL_MIGRATING=1 run ./upgrade.sh --yes
check 'a migration still running is stopped before going back' test "$(cat "$FAKE/migrations")" = iam:1
fresh
STOP_FAILS=1 run ./upgrade.sh --yes
check 'an API that does not stop is not upgraded under' both failed "is_on $OLD"
fresh
mkdir ..env.new
run ./upgrade.sh --yes
check 'an unexpected error says what to do' says 'the site may be down'

echo '# a failure after the database changed'
fresh
BROKEN=v0.2.0 DATABASE_DOWN=1 UP_FAILS=1 run ./upgrade.sh --yes
check 'never goes back when the database does not answer' is_on v0.2.0
check 'and offers no older copy' says 'do not restore an older one'
fresh
: >"$FAKE/migrations"
BROKEN=v0.2.0 UP_FAILS=1 run ./upgrade.sh --yes
check 'never goes back when it could not read the database before' is_on v0.2.0
fresh
BROKEN=v0.2.0 UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes
run ./restart.sh
check 'a restart that works finishes the upgrade' both succeeded finished
fresh
BROKEN=v0.2.0 UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes
check 'never goes back' is_on v0.2.0
check 'keeps the unfinished upgrade for the next run' test -e .upgrade/state
check 'protects and names the copy to restore' says 'pg_restore --list /dumps/before-upgrade.dump'
check 'gives the commands' says 'dropdb'
BROKEN=v0.2.0 UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes
check 'the copy still holds the first database after a second failure' grep -qx iam:1 "$FAKE/dumps/before-upgrade.dump"
check 'and is still the one it names' says '/dumps/before-upgrade.dump'
NEWEST=v0.2.1 run ./upgrade.sh --yes
check 'a newer release replaces the broken one' is_on v0.2.1
check 'and finishes the upgrade' both succeeded finished
check 'and drops the protected copy' test ! -e "$FAKE/dumps/before-upgrade.dump"
fresh
SUDO_USER=someone BROKEN=v0.2.0 UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes
check 'the commands use sudo throughout after a run with sudo' test "$(grep -cE '^  (docker|cp|sed|rm) ' "$FAKE/out")" = 0
fresh
BROKEN=$TIP UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes --skip-ci 3333333
NO_IMAGES=$TIP run ./upgrade.sh --yes main
check 'a site left down is not called up to date' both failed "says 'did not finish'"

echo '# a failed upgrade that came up later and served for weeks'
served_since() {
  fresh
  BROKEN=v0.2.0 UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes
  rm "$FAKE/api-down"
  mv "$FAKE"/dumps/lumavault-2099-*.dump "$FAKE/dumps/lumavault-2026-06-01T00-00-00Z.dump"
  echo weeks-later >"$FAKE/migrations"
}
served_since
NEWEST=v0.2.1 BROKEN=v0.2.1 UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes
check 'the next failure offers the new copy, not the old one' grep -qx weeks-later "$FAKE/dumps/before-upgrade.dump"
check 'and goes back to the version that served' says 'To go back to v0.2.0'
served_since
NEWEST=v0.2.1 BROKEN=v0.2.1 UP_FAILS=1 run ./upgrade.sh --yes
check 'and goes back by itself when the database is unchanged' is_on v0.2.0
fresh
mkdir .upgrade
printf 'target=v0.2.0\nprevious=%s\nstarted=2026-06-01T00-00-00Z\n' "$OLD" >.upgrade/state
run ./restart.sh
check 'a restart that brings the old version up ends the failed upgrade' both succeeded finished

echo '# an interrupted second half'
fresh
BROKEN=v0.2.0 KILLED=1 MIGRATES=1 run ./upgrade.sh --yes
check 'a killed upgrade says so' says 'was killed before it finished'
BROKEN=v0.2.0 UP_FAILS=1 MIGRATES=1 run ./upgrade.sh --yes
check 'a failure after a killed attempt keeps the first copy' grep -qx iam:1 "$FAKE/dumps/before-upgrade.dump"
fresh
BROKEN=v0.2.0 KILLED=1 run ./upgrade.sh --yes
check 'a killed upgrade is remembered' both failed 'test -e .upgrade/state'
run ./upgrade.sh --yes
check 'the next run says so' says 'did not finish'
check 'and finishes it' both succeeded finished
check 'on the new version' is_on v0.2.0
fresh
KILLED_LATE=1 run ./upgrade.sh --yes
check 'killed before the downloader is back: remembered' both failed 'test -e .upgrade/state'
run ./upgrade.sh --yes
check 'the next run brings the downloader back' both finished 'test ! -e '"$FAKE/downloader-down"
fresh
BROKEN=v0.2.0 SLOW_START=1 ./upgrade.sh --yes >"$FAKE/out" 2>&1 </dev/null &
front=$!
until grep -q 'up -d api' "$FAKE/calls"; do PATH=$REAL_PATH sleep 0.1; done
kill -TERM "$(cat .upgrade/lock)"
status=0; wait "$front" || status=$?
check 'a second half told to stop does not report success' both failed "says 'stopped unexpectedly'"
run ./upgrade.sh --yes
check 'and the next run finishes it' both finished 'is_on v0.2.0'
printf 'target=v0.2.0\nprevious=%s\n' "$OLD" >.upgrade/state
: >"$FAKE/calls"
run ./upgrade.sh --yes
check 'an upgrade that became healthy by itself counts as finished' both succeeded finished
check 'without another restart' test "$(grep -cE 'compose (stop|up|down)' "$FAKE/calls")" = 0
printf 'target=v0.2.0\nprevious=%s\n' "$OLD" >.upgrade/state
: >"$FAKE/downloader-down"
run ./upgrade.sh --yes
check 'but not while the downloader is still stopped' called 'up -d vpn downloader'
for signal in HUP INT; do
  fresh
  set -m
  BROKEN=v0.2.0 SLOW_START=1 ./upgrade.sh --yes >"$FAKE/out" 2>&1 </dev/null &
  front=$!
  set +m
  until grep -q 'up -d api' "$FAKE/calls"; do PATH=$REAL_PATH sleep 0.1; done
  run ./upgrade.sh --yes
  check "$signal: a second run at the same time is refused" says 'another upgrade or restart is running'
  kill -"$signal" -- "-$front"
  wait "$front" 2>/dev/null || true
  for ((i = 0; i < 100; i++)); do [ -e .upgrade/state ] || break; PATH=$REAL_PATH sleep 0.1; done
  for ((i = 0; i < 100; i++)); do [ -e .upgrade/lock ] || break; PATH=$REAL_PATH sleep 0.1; done
  check "$signal: the upgrade finishes without its terminal" both 'is_on v0.2.0' finished
done
fresh
mkdir .upgrade && echo 999999 >.upgrade/lock
run ./upgrade.sh --yes
check 'a lock left by a dead run is ignored' is_on v0.2.0
# What the previous upgrade.sh left behind: .env names a version the containers never got.
fresh
sed "s/$OLD/v0.2.0/" "$FAKE/.env" >.env
run ./upgrade.sh --yes
check 'a stack the old script left half upgraded is finished' both succeeded finished
check 'on the version in .env' is_on v0.2.0

check 'and removes no image, since the one before is unknown' test "$(grep -c 'image rm' "$FAKE/calls")" = 0

echo '# restart and sudo'
fresh
DOWN_FAILS=1 run ./restart.sh
check 'restart starts the stack even if taking it down failed' called 'up -d api'
fresh
run ./restart.sh
check 'restart takes the stack down and up' both succeeded finished
check 'restart stops the downloader first' test "$(grep -oE 'compose (stop [a-z]+|down|up -d [a-z]+)' "$FAKE/calls" | tr '\n' ',')" = 'compose stop downloader,compose down,compose up -d api,compose up -d vpn,'
fresh
BAD_ENV=1 run ./restart.sh
check 'restart leaves the stack alone when .env is rejected' both failed untouched
fresh
NEEDS_SUDO=1 run ./upgrade.sh --yes
check 'uses sudo when the user cannot reach docker' is_on v0.2.0

[ "$failures" -eq 0 ] || { echo "$failures failed" >&2; exit 1; }
