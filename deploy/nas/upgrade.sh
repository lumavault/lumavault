#!/usr/bin/env bash
# Upgrades the LumaVault stack on the NAS. It lives in the stack folder, beside compose.yaml and
# .env. Run ./upgrade.sh --help for how to use it, and see docs/NAS.md, Upgrade.
#
# It works in two halves. The first looks up the version, shows what would change, asks, and pulls
# the images. It changes nothing in the stack, so it can fail or be stopped at any point. The
# second stops the API and switches versions. It runs in the background with its output in a log
# file, so a dropped SSH connection or Ctrl-C cannot leave the site half upgraded. Until the
# second half succeeds, a state file remembers the upgrade, and the next run finishes it.
#
# restart.sh runs this file too, for the shared start and health checks. Everything is in
# functions, so bash has read the whole file before an upgrade replaces it.
# upgrade declares the variables that the functions it calls fill in, which shellcheck cannot see.
# shellcheck disable=SC2034,SC2154
set -euo pipefail

REPO=lumavault/lumavault
API=https://api.github.com/repos/$REPO
IMAGES=(gateway api web downloader)
# Logs, the lock, and what the next run needs to finish an upgrade.
WORK=.upgrade
LOGS_KEPT=10
# Unpacked, the four images take about 2 GB.
IMAGE_SPACE_KB=$((4 * 1024 * 1024))
# A new start gets three minutes to become healthy, but a container that stays down for 45
# seconds is given up on early.
POLL_SECONDS=5
HEALTH_POLLS=36
DOWN_POLLS=9
# How often to ask a database that does not answer whether it was changed.
DATABASE_POLLS=12

usage() {
  cat <<'HELP'
Upgrades LumaVault on this NAS.

  ./upgrade.sh                 install the newest release
  ./upgrade.sh v0.1.0          install that release
  ./upgrade.sh main            install the newest commit on main that passed its tests
  ./upgrade.sh 28335bd         install that commit, as a short or full hash

Options:
  --dry-run    show what would change, and change nothing
  --yes, -y    do not ask before starting
  --skip-ci    allow a commit whose tests failed or are still running
  --help, -h   show this help

It shows what would change and asks first. The site is down from when the images are pulled until
the new version is healthy. If the new version does not start and the database was not changed, the
old version comes back by itself. If an upgrade was cut off, run this again to finish it.

It never goes to an older version. Each run is saved in .upgrade/logs.
HELP
}

name=upgrade
log=

# Prints a line. The first half also adds it to the log; the second half's output is the log.
say() {
  echo "$name: $*"
  [ -z "$log" ] || echo "$name: $*" >>"$log"
}

fail() {
  say "$*" >&2
  exit 1
}

# Shortens a full commit hash and leaves a version name alone.
short() {
  if [[ $1 =~ ^[0-9a-f]{40}$ ]]; then echo "${1:0:7}"; else echo "$1"; fi
}

env_tag() {
  sed -n 's/^LUMAVAULT_IMAGE_TAG=//p' .env | tr -d "\"' \r"
}

# Overwrites a file in one step, keeping its owner and permissions even when run as root.
replace_file() {
  [ ! -e "$2" ] || cp -p "$2" ".$2.new"
  cat "$1" >".$2.new"
  mv -f ".$2.new" "$2"
}

set_env_tag() {
  sed "s/^LUMAVAULT_IMAGE_TAG=.*/LUMAVAULT_IMAGE_TAG=$1/" .env >"$WORK/env"
  replace_file "$WORK/env" .env
  rm -f "$WORK/env"
}

replace_scripts() {
  local script
  for script in upgrade.sh restart.sh; do
    cmp -s "$1/$script" "$script" && continue
    replace_file "$1/$script" "$script"
    chmod +x "$script"
    say "replaced $script with the copy from $(short "$2")"
  done
}

# The NAS user may not be in the docker group. env only fills the place of sudo.
find_docker() {
  root=(env)
  docker info >/dev/null 2>&1 || root=(sudo)
  docker=("${root[@]}" docker)
}

compose() {
  "${docker[@]}" compose "$@" </dev/null
}

# --- The state file, which exists only while an upgrade is unfinished ---

state() {
  [ ! -f "$WORK/state" ] || sed -n "s/^$1=//p" "$WORK/state"
}

# started is when the first attempt began, migrations is what was applied before it, and dump is
# the database copy from before it.
write_state() {
  printf '%s\n' "target=$tag" "previous=$previous" "started=$started" "migrations=$before" "dump=$dump" >"$WORK/state.new"
  mv -f "$WORK/state.new" "$WORK/state"
}

clear_state() {
  rm -f "$WORK/state" "$WORK/compose.yaml.previous"
}

# --- One run at a time ---

running_script() {
  [ -n "$1" ] && [[ "$(ps -p "$1" -o args= 2>/dev/null)" == *upgrade.sh* ]]
}

take_lock() {
  local pid
  mkdir -p "$WORK/logs"
  chmod 700 "$WORK"
  while ! (set -C && echo $$ >"$WORK/lock") 2>/dev/null; do
    pid=$(cat "$WORK/lock" 2>/dev/null || true)
    ! running_script "$pid" ||
      fail "another upgrade or restart is running (process $pid). Its output is the newest file in $WORK/logs."
    # Left behind by a run that was killed or cut off by a reboot.
    rm -f "$WORK/lock"
  done
}

release_lock() {
  [ "$(cat "$WORK/lock" 2>/dev/null)" != $$ ] || rm -f "$WORK/lock"
}

start_log() {
  log="$WORK/logs/$(date +%Y-%m-%dT%H-%M-%S)-$name.log"
  : >"$log"
  local old
  # The names start with the time, so name order is time order.
  find "$WORK/logs" -name '*.log' | sort -r | tail -n "+$((LOGS_KEPT + 1))" | while read -r old; do rm -f "$old"; done
}

# --- Looking versions up ---

# Downloads a URL into a file and prints the HTTP status.
fetch() {
  curl -sS --connect-timeout 10 --max-time 60 --retry 3 --retry-max-time 60 -o "$2" -w '%{http_code}' "$1"
}

# Asks GitHub's API, leaving the answer in reply.json. Returns 1 when there is no such thing.
github() {
  local status
  status=$(fetch "$API/$1" "$tmp/reply.json") || fail "could not reach GitHub. Nothing was changed."
  case $status in
    200) ;;
    404 | 422) return 1 ;;
    403 | 429) fail "GitHub is refusing requests, most likely because of its limit of 60 an hour. Try again later. Nothing was changed." ;;
    *) fail "GitHub answered with error $status. Nothing was changed." ;;
  esac
}

reply() {
  jq -r "$1" "$tmp/reply.json"
}

# Succeeds when all four images exist under the tag. Asking the registry directly takes a fraction
# of the time docker manifest inspect does.
images_published() {
  local image token status
  for image in "${IMAGES[@]}"; do
    token=$(curl -fsS --connect-timeout 10 --max-time 30 --retry 3 --retry-max-time 60 \
      "https://ghcr.io/token?scope=repository:lumavault/$image:pull" | jq -r .token) ||
      fail "could not reach the image registry. Nothing was changed."
    status=$(curl -sSI --connect-timeout 10 --max-time 30 --retry 3 --retry-max-time 60 -o /dev/null -w '%{http_code}' \
      -H "Authorization: Bearer $token" -H 'Accept: application/vnd.oci.image.index.v1+json' \
      "https://ghcr.io/v2/lumavault/$image/manifests/$1") || fail "could not reach the image registry. Nothing was changed."
    case $status in
      200) ;;
      404) return 1 ;;
      *) fail "the image registry answered with error $status. Nothing was changed." ;;
    esac
  done
}

# Sets target, the image tag to install, and target_sha, its commit.
find_target() {
  local sha result
  case $1 in
    '')
      github releases/latest || fail "there is no release yet. To install the newest tested commit, run ./upgrade.sh main"
      target=$(reply .tag_name)
      ;;
    main)
      if [ "$skip_ci" = yes ]; then
        github commits/main || fail "could not read main from GitHub"
        target=$(reply .sha)
      else
        # Images can be missing for a moment or after a failed build, so look a few commits back.
        github "actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=5" || fail "could not read the test results from GitHub"
        target=
        for sha in $(reply '.workflow_runs[].head_sha'); do
          if images_published "$sha"; then
            target=$sha
            break
          fi
          say "$(short "$sha") passed its tests but has no images yet, skipping it"
        done
        [ -n "$target" ] || fail "none of the newest tested commits on main has images"
        target_sha=$target
        return
      fi
      ;;
    v[0-9]*) target=$1 ;;
    *)
      [[ $1 =~ ^[0-9a-f]{7,40}$ ]] || fail "$1 is not a version, a commit hash or main. See ./upgrade.sh --help"
      github "commits/$1" || fail "GitHub does not know commit $1"
      target=$(reply .sha)
      ;;
  esac

  if [[ $target == v* ]]; then
    github "commits/$target" || fail "there is no release $target"
    target_sha=$(reply .sha)
  else
    target_sha=$target
    if [ "$skip_ci" != yes ]; then
      github "actions/workflows/ci.yml/runs?head_sha=$target&event=push&branch=main&per_page=1" || fail "could not read the test results from GitHub"
      result=$(reply '.workflow_runs[0] | if . == null then "never ran on main" elif .status != "completed" then "are still running" elif .conclusion == "success" then "passed" else "ended with: \(.conclusion)" end')
      [ "$result" = passed ] || fail "the tests for $(short "$target") $result. Add --skip-ci to install it anyway."
    fi
  fi
  images_published "$target" || fail "$(short "$target") does not have all its images yet. Try again in a few minutes."
}

# Compares a version with the target. Sets direction (identical, ahead, behind or diverged, as seen
# from the target), changes, and database (the number of migrations, or unknown).
compare() {
  if [ "$1" = "$target" ]; then
    direction=identical changes=0 database=0
    return
  fi
  github "compare/$1...$target_sha?per_page=1" ||
    fail "GitHub does not know $(short "$1"), the version in .env, so this cannot tell which one is newer"
  direction=$(reply .status)
  changes=$(reply .total_commits)
  # GitHub lists at most 300 files, so a longer list may leave a migration out.
  database=$(reply 'if (.files | length) >= 300 then "unknown" else [.files[].filename | select(test("^apps/api/migrations/.*[.]sql$"))] | length end')
}

# --- Services and their health ---

# Reads the services compose starts. The site works without the optional ones: those a profile
# turned on, the monitor and the nightly backup.
read_services() {
  compose config --format json >"$WORK/config.json" || return 1
  core=() optional=() one_shot=()
  local service kind
  while read -r service kind; do
    case $kind in
      optional) optional+=("$service") ;;
      one-shot) core+=("$service") one_shot+=("$service") ;;
      *) core+=("$service") ;;
    esac
  done < <(jq -r '.services | to_entries[] | "\(.key) \(if (.value.profiles // []) != [] or (.key | IN("backup", "gatus")) then "optional" elif .value.restart == "no" then "one-shot" else "core" end)"' "$WORK/config.json")
  rm -f "$WORK/config.json"
}

# Prints each of the given services that is not ready, with down or waiting and what docker says.
# Listing stopped containers too is what catches one that exited.
not_ready() {
  compose ps -a --format json | jq -rs --arg once " ${one_shot[*]-} " '
    (flatten | map(select((.Labels // "") | test("oneoff=True") | not))) as $all
    | $ARGS.positional[] as $service
    | ($all | map(select(.Service == $service)) | last) as $c
    | if $c == null then "\($service) down missing"
      elif $c.State == "running" then
        if ($c.Health // "") == "" or $c.Health == "healthy" then empty
        else "\($service) waiting \($c.Health)" end
      elif $c.State == "exited" and $c.ExitCode == 0 and ($once | contains(" \($service) ")) then empty
      else "\($service) down \($c.State)" end' --args "$@"
}

# Waits until every given service is ready. On failure it shows the logs of those that are not.
wait_healthy() {
  local poll down=0 good=0 waiting='' last='' services
  for ((poll = 0; poll < HEALTH_POLLS; poll++)); do
    waiting=$(not_ready "$@") || waiting='docker down unreachable'
    if [ -z "$waiting" ]; then
      # Twice in a row, so a container caught between two crashes does not pass.
      good=$((good + 1))
      [ "$good" -lt 2 ] || return 0
    else
      good=0
    fi
    if grep -q ' down ' <<<"$waiting"; then down=$((down + 1)); else down=0; fi
    [ "$down" -lt "$DOWN_POLLS" ] || break
    if [ -n "$waiting" ] && [ "$waiting" != "$last" ]; then
      say "waiting for $(awk '{printf "%s%s (%s)", sep, $1, $3; sep=", "}' <<<"$waiting")"
      last=$waiting
    fi
    sleep "$POLL_SECONDS"
  done
  say "not healthy: $(awk '{printf "%s%s (%s)", sep, $1, $3; sep=", "}' <<<"${waiting:-$last}")"
  mapfile -t services < <(awk '{print $1}' <<<"${waiting:-$last}")
  compose --ansi never logs --tail 30 "${services[@]}" || true
  return 1
}

start_core() {
  read_services || return 1
  say "starting the stack"
  if ! compose up -d "${core[@]}"; then
    say "the stack did not start"
    compose --ansi never logs --no-log-prefix --tail 30 migrate || true
    return 1
  fi
  wait_healthy "${core[@]}"
}

# Trouble here never undoes an upgrade.
start_optional() {
  [ "${#optional[@]}" -gt 0 ] || return 0
  say "starting ${optional[*]}"
  compose up -d "${optional[@]}" && wait_healthy "${optional[@]}"
}

# The downloader stops first so it can hand its running jobs back while the API still answers.
# Otherwise each job waits out its lease and counts as the downloader not responding.
stop_downloader() {
  [[ " ${optional[*]-} " == *' downloader '* ]] || return 0
  say "stopping the downloader so it hands its running jobs back"
  compose stop downloader
}

# --- The second half, in the background ---

# Runs one of the second halves apart from the terminal and prints its process number. Job control
# puts it in a process group of its own, out of reach of Ctrl-C.
start_background() {
  trap '' HUP
  set -m
  bash "$self" __run "$@" </dev/null >>"$3" 2>&1 &
  echo $!
}

run_background() {
  local kind=$1 tag=$2
  [ "$kind" = upgrade_stack ] || name=restart
  echo $$ >"$WORK/lock"
  explained=no
  trap 'end_background $?' EXIT
  # Without this, bash runs the trap above with a status of 0 when it is told to stop.
  trap 'exit 143' TERM
  find_docker
  case $kind in
    upgrade_stack) upgrade_stack "$tag" ;;
    restart_stack) restart_stack ;;
  esac
}

# Without this, an error nobody planned for, such as a full disk, would leave the site down with
# only bash's own message.
end_background() {
  [ "$1" = 0 ] || [ "$explained" = yes ] || say "stopped unexpectedly, and the site may be down. Fix the error above and run ./$name.sh again."
  echo "$1" >"$WORK/exit"
  rm -f "$WORK/lock"
}

# Ends a second half that has already said what went wrong.
give_up() {
  explained=yes
  exit 1
}

# Starts a second half and shows its log until it ends.
hand_over() {
  local pid ended line
  rm -f "$WORK/exit"
  exec 5<"$log"
  cat <&5 >/dev/null
  pid=$("${root[@]}" bash "$self" __start "$1" "$2" "$log") || fail "could not start. Nothing was changed."
  trap 'echo; echo "$name: still running in the background. Follow it with: tail -f $PWD/$log"; exit 130' INT
  while :; do
    ended=no
    if [ -f "$WORK/exit" ] || ! running_script "$pid"; then ended=yes; fi
    while IFS= read -r line <&5 || [ -n "$line" ]; do echo "$line"; done
    [ "$ended" = no ] || break
    sleep 1
  done
  [ -f "$WORK/exit" ] || fail "was killed before it finished, and the site may be down. Run ./$name.sh again."
  exit "$(cat "$WORK/exit")"
}

# Counts the migrations each schema has applied. Each schema's migrations commit together with
# their rows here, so the same answer before and after means the database was not changed.
applied_migrations() {
  compose exec -T postgres psql -U lumavault -d lumavault -At -c "
    select string_agg(table_schema || ':' || (xpath('/row/n/text()', query_to_xml(
      format('select count(*) as n from %I.%I', table_schema, table_name), false, true, '')))[1]::text, ',' order by table_schema)
    from information_schema.tables where table_name = '__drizzle_migrations'" 2>/dev/null || true
}

# Finds the database copy the first attempt made, the only one sure to hold the database as it was,
# and gives it a second name. migrate keeps just the newest 5 copies, so retries would delete it.
# Runs in the migrate image, since only its user can open the dumps folder.
keep_first_dump() {
  [ -z "$dump" ] || return 0
  # shellcheck disable=SC2016
  dump=$(compose run --rm -T --no-deps migrate sh -c '
    for copy in /dumps/lumavault-*.dump; do
      # The names hold the time, so the first at or after the start is the one.
      [ "$(printf "%s\n" "$1" "${copy##*/}" | sort | head -n 1)" = "$1" ] && [ -e "$copy" ] || continue
      ln -f "$copy" /dumps/before-upgrade.dump && echo /dumps/before-upgrade.dump || echo "$copy"
      exit
    done' sh "lumavault-$started.dump" 2>/dev/null) || dump=
  write_state
}

upgrade_stack() {
  local tag=$1 current previous started before dump now='' try optional_up=yes
  current=$(env_tag)
  # The site has served since the last attempt, so that one's database copy is out of date.
  [ ! -f "$WORK/state" ] || ! stack_matches || clear_state
  previous=$(state previous)
  started=$(state started)
  before=$(state migrations)
  dump=$(state dump)
  if [ ! -f "$WORK/state" ]; then
    # Already switched without a state file means an older script left this, so the version
    # before it is not known.
    [ "$current" = "$tag" ] || previous=$current
    started=$(date -u +%Y-%m-%dT%H-%M-%SZ)
    cp compose.yaml "$WORK/compose.yaml.previous"
    write_state
  else
    keep_first_dump
  fi

  read_services
  stop_downloader || say "could not stop the downloader, going on"
  say "stopping the API so nothing writes while the database is copied and upgraded"
  if ! compose stop api; then
    say "could not stop the API, so nothing was switched. Run ./upgrade.sh again."
    start_optional || true
    give_up
  fi
  if [ -n "$previous" ] && [ "$current" = "$previous" ]; then
    before=$(applied_migrations)
    [ -n "$before" ] || say "could not read the database, so this will not go back by itself if the new version fails"
  fi
  write_state
  replace_file "$WORK/staged/compose.yaml" compose.yaml
  set_env_tag "$tag"

  if ! start_core; then
    # One service can fail while the migration still runs. Stopping it makes the answer final.
    compose stop migrate || true
    for ((try = 0; try < DATABASE_POLLS; try++)); do
      now=$(applied_migrations)
      [ -z "$now" ] || break
      sleep "$POLL_SECONDS"
    done
    if [ -n "$previous" ] && [ -n "$before" ] && [ "$now" = "$before" ]; then
      go_back
    else
      keep_first_dump
      explain_restore
    fi
    give_up
  fi
  compose --ansi never logs --no-log-prefix --tail 2 migrate || true
  [ "$dump" != /dumps/before-upgrade.dump ] ||
    compose run --rm -T --no-deps migrate rm -f "$dump" || true
  replace_scripts "$WORK/staged" "$tag"
  # Not known after finishing what an older script left, and then nothing is safe to remove.
  [ -z "$previous" ] || remove_old_images "$tag" "$previous"
  start_optional || optional_up=no
  # Only now, so a run cut off before this point is finished by the next one.
  clear_state
  if [ "$optional_up" = no ]; then
    say "now running $(short "$tag"), and the site is up, but not all of ${optional[*]} started. See above."
    give_up
  fi
  say "now running $(short "$tag")"
}

go_back() {
  say "$(short "$tag") did not start. The database was not changed, so going back to $(short "$previous")"
  replace_file "$WORK/compose.yaml.previous" compose.yaml
  set_env_tag "$previous"
  if start_core; then
    clear_state
    start_optional || say "not all of ${optional[*]} started. See above."
    say "back on $(short "$previous"). The upgrade to $(short "$tag") failed, and the reason is above."
  else
    say "$(short "$previous") did not start either, so the site is down. Fix what the logs above say, then run ./upgrade.sh again."
  fi
}

# Restoring loses data, so it is always left to the person.
explain_restore() {
  local sudo=''
  [ -z "${SUDO_USER:-}" ] || sudo='sudo '
  if [ -z "$now" ]; then
    say "$(short "$tag") did not start, and the database does not answer, so there is no telling whether it was changed."
  else
    say "$(short "$tag") did not start, and the database may have been changed, so the old version cannot simply be started again."
  fi
  say "If the logs above show something you can fix, fix it and run ./upgrade.sh again. Otherwise wait for a release that fixes it, and run ./upgrade.sh then."
  if [ -z "$dump" ]; then
    say "No copy of the database from this upgrade was found, so do not restore an older one."
    return
  fi
  if [ -z "$previous" ]; then
    say "The database from before this upgrade is saved as $dump. See docs/NAS.md, Restore the pre-migration dump."
    return
  fi
  say "To go back to $(short "$previous") now, restore the copy of the database. This loses everything written since $started (UTC), when the upgrade was first tried. Run these one at a time. The first only checks the copy: stop if it does not say ok."
  cat <<COMMANDS

  cd $PWD
  ${sudo}docker compose run --rm --no-deps migrate sh -c 'pg_restore --list $dump >/dev/null && echo ok'
  ${sudo}docker compose stop api
  ${sudo}docker compose exec postgres dropdb -U lumavault --force lumavault
  ${sudo}docker compose exec postgres createdb -U lumavault lumavault
  ${sudo}docker compose run --rm --no-deps migrate sh -c 'pg_restore --no-owner --no-acl --exit-on-error --single-transaction --dbname="\$DATABASE_URL" $dump'
  ${sudo}cp $WORK/compose.yaml.previous compose.yaml
  ${sudo}sed -i 's/^LUMAVAULT_IMAGE_TAG=.*/LUMAVAULT_IMAGE_TAG=$previous/' .env
  ${sudo}rm -f $WORK/state
  ${sudo}docker compose up -d

COMMANDS
}

# Keeps the running version, the one before it, and anything a container uses, such as a second
# stack on the same NAS.
remove_old_images() {
  local image used repos
  used=$("${docker[@]}" ps -a --format '{{.Image}}') || return 0
  repos=$(printf 'ghcr.io/lumavault/%s\n' "${IMAGES[@]}")
  while read -r image; do
    grep -qxF "${image%:*}" <<<"$repos" || continue
    case ${image##*:} in "$1" | "$2" | '<none>') continue ;; esac
    ! grep -qxF "$image" <<<"$used" || continue
    "${docker[@]}" image rm "$image" >/dev/null && say "removed the old image ${image#ghcr.io/lumavault/}"
  done < <("${docker[@]}" image ls --format '{{.Repository}}:{{.Tag}}') || true
}

restart_stack() {
  read_services
  stop_downloader || say "could not stop the downloader, going on"
  say "taking the stack down"
  compose down || say "could not take everything down, going on"
  start_core || give_up
  # The site serves again, so a failed upgrade is over and its database copy goes out of date.
  clear_state
  start_optional || { say "the site is up, but not all of ${optional[*]} started. See above."; give_up; }
  say "done"
}

# --- The first half ---

free_kb() {
  df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print $4 }'
}

check_space() {
  local image missing=no free needed dumps
  for image in "${IMAGES[@]}"; do
    "${docker[@]}" image inspect "ghcr.io/lumavault/$image:$target" >/dev/null 2>&1 || missing=yes
  done
  if [ "$missing" = yes ]; then
    free=$(free_kb "$("${docker[@]}" info --format '{{.DockerRootDir}}')") || true
    if [ -z "$free" ]; then
      say "could not check the free space for the images, going on"
    elif [ "$free" -lt "$IMAGE_SPACE_KB" ]; then
      fail "Docker's disk has $((free / 1024)) MB free, and the new images need $((IMAGE_SPACE_KB / 1024)) MB. Nothing was changed."
    fi
  fi
  [ "$database" != 0 ] || return 0
  dumps=$(jq -r '.services.migrate.volumes[]? | select(.target == "/dumps") | .source' "$tmp/config.json")
  free=$(free_kb "$dumps") || true
  needed=$(compose exec -T postgres psql -U lumavault -d lumavault -At -c 'select pg_database_size(current_database()) / 1024' 2>/dev/null) || true
  if [ -z "$free" ] || [ -z "$needed" ]; then
    say "could not check the free space for the database copy, going on"
  elif [ "$free" -lt "$needed" ]; then
    fail "the dumps folder $dumps has $((free / 1024)) MB free, and the database copy can need $((needed / 1024)) MB. Nothing was changed."
  fi
}

# Settings the new version knows that .env has never heard of, set or commented out.
new_settings() {
  local names='s/^#\{0,1\} \{0,1\}\([A-Z][A-Z0-9_]*\)=.*/\1/p'
  comm -23 <(sed -n "$names" "$tmp/.env.example" | sort -u) <(sed -n "$names" .env | sort -u)
}

# Succeeds when healthy containers really run the version in .env.
stack_matches() {
  compose ps -a --format json | jq -es --arg tag ":$current" '
    flatten | map(select(.Service == "api" or .Service == "web" or .Service == "gateway"))
    | length == 3 and all(.[]; .State == "running" and ((.Health // "") | IN("", "healthy")) and (.Image | endswith($tag)))' >/dev/null
}

show_plan() {
  local settings
  say "$(short "$from") -> $(short "$target"), $changes change(s)"
  [[ $target != v* ]] || say "what is new: https://github.com/$REPO/releases/tag/$target"
  case $database in
    0) say "the database does not change" ;;
    unknown) say "the database may change. A copy is saved first if it does." ;;
    *) say "the database changes ($database migration(s)). A copy is saved first." ;;
  esac
  settings=$(new_settings)
  if [ -n "$settings" ]; then
    say "new settings that .env does not have: $(paste -sd ' ' - <<<"$settings")"
    say "what they do: https://github.com/$REPO/blob/$target_sha/deploy/nas/.env.example"
  fi
}

upgrade() {
  local wanted='' dry_run=no yes=no skip_ci=no file answer
  while [ "$#" -gt 0 ]; do
    case $1 in
      --help | -h) usage && exit 0 ;;
      --dry-run) dry_run=yes ;;
      --yes | -y) yes=yes ;;
      --skip-ci) skip_ci=yes ;;
      -*) fail "there is no option $1. See ./upgrade.sh --help" ;;
      *)
        [ -z "$wanted" ] || fail "name one version at most. See ./upgrade.sh --help"
        wanted=$1
        ;;
    esac
    shift
  done
  local current unfinished from target target_sha direction changes database
  current=$(env_tag)
  [ -n "$current" ] || fail "LUMAVAULT_IMAGE_TAG is not set in .env"
  if [ "$dry_run" = no ]; then
    take_lock
    start_log
  fi
  find_docker

  say "the stack is on $(short "$current")"
  unfinished=$(state target)
  # It came up after all, such as a container that needed longer than this waits. Every service
  # counts, since a cut-off upgrade leaves the downloader stopped.
  if [ "$unfinished" = "$current" ] && stack_matches && read_services &&
    [ -z "$(not_ready "${core[@]}" "${optional[@]}")" ]; then
    unfinished=
    [ "$dry_run" = yes ] || clear_state
  fi
  if [ -n "$unfinished" ] && [ -z "$wanted" ]; then
    say "the upgrade to $(short "$unfinished") did not finish"
    # A newer release may be the fix for it. Otherwise finish what was started.
    if github releases/latest; then
      find_target ''
      compare "$unfinished"
    fi
    if [ "${direction:-}" != ahead ]; then
      skip_ci=yes
      find_target "$unfinished"
    fi
  else
    find_target "$wanted"
  fi

  compare "$current"
  case $direction in
    behind)
      # Named outright it is a mistake worth an error. Otherwise there is just nothing new.
      case $wanted in
        '' | main)
          [ -z "$unfinished" ] || fail "the upgrade to $(short "$unfinished") did not finish. Run ./upgrade.sh without a version to finish it."
          say "$(short "$target") is the newest to install, and the stack is already past it. Nothing to do."
          exit 0
          ;;
      esac
      fail "$(short "$target") is older than $(short "$current"), and this never goes to an older version"
      ;;
    diverged) fail "$(short "$target") does not follow from $(short "$current"), so going there is not safe" ;;
  esac

  for file in compose.yaml .env.example upgrade.sh restart.sh; do
    [ "$(fetch "https://raw.githubusercontent.com/$REPO/$target_sha/deploy/nas/$file" "$tmp/$file")" = 200 ] ||
      fail "could not download $file. Nothing was changed."
  done

  from=$current
  if [ "$direction" = identical ]; then
    if [ -z "$unfinished" ] && stack_matches; then
      say "already on $(short "$target"). Nothing to do."
      [ "$dry_run" = yes ] || replace_scripts "$tmp" "$target"
      exit 0
    fi
    [ -n "$unfinished" ] || say "the containers are not all running $(short "$current"), so this starts it again"
  fi
  if [ -n "$unfinished" ] && [ -n "$(state previous)" ] && [ "$(state previous)" != "$current" ]; then
    from=$(state previous)
    compare "$from"
  fi
  show_plan

  # Catches a new required setting that .env lacks while the old version is still serving.
  sed "s/^LUMAVAULT_IMAGE_TAG=.*/LUMAVAULT_IMAGE_TAG=$target/" .env >"$tmp/env"
  local staged=(--project-directory "$PWD" -f "$tmp/compose.yaml" --env-file "$tmp/env")
  compose "${staged[@]}" config --format json >"$tmp/config.json" ||
    fail "the new version does not accept this .env. Fix what it says above and run this again. Nothing was changed."
  check_space
  if [ "$dry_run" = yes ]; then
    say "this was a dry run, so nothing was changed"
    exit 0
  fi
  if [ "$yes" = no ]; then
    printf '%s: the site goes down for a short while once the images are pulled. Go on? [y/N] ' "$name"
    read -r answer || answer=
    case $answer in
      y | Y | yes | Yes) ;;
      *) fail "stopped. Nothing was changed." ;;
    esac
  fi

  say "pulling the images, which can take a few minutes"
  compose "${staged[@]}" pull || fail "pulling the images failed. Nothing was changed. Run this again."

  rm -rf "$WORK/staged"
  mkdir "$WORK/staged"
  cp "$tmp/compose.yaml" "$tmp/upgrade.sh" "$tmp/restart.sh" "$WORK/staged/"
  say "from here it also runs without this terminal. Log: $PWD/$log"
  hand_over upgrade_stack "$target"
}

restart() {
  name=restart
  case ${1-} in
    '') ;;
    --help | -h) echo "Checks .env, takes the LumaVault stack down, starts it again and waits until it is healthy." && exit 0 ;;
    *) fail "restart.sh takes no arguments" ;;
  esac
  take_lock
  start_log
  find_docker
  # Checked first, so a broken .env never takes the running stack down.
  compose config --quiet || fail "compose.yaml does not accept this .env. Nothing was changed."
  hand_over restart_stack ''
}

main() {
  cd "$(dirname "$0")"
  self=$PWD/$(basename "$0")
  case ${1-} in
    # Plain lines, not chained with &&, which would turn off set -e inside the functions.
    __start)
      shift
      start_background "$@"
      return
      ;;
    __run)
      shift
      run_background "$@"
      return
      ;;
  esac
  [ -f compose.yaml ] && [ -f .env ] || fail "this belongs in the stack folder, beside compose.yaml and .env"
  command -v jq >/dev/null || fail "jq is missing, and this needs it to read answers from GitHub and docker"
  [ ! -e "$WORK" ] || [ -O "$WORK" ] ||
    fail "$PWD/$WORK belongs to another user. Run this the way you did before, with or without sudo in front."
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"; release_lock' EXIT
  if [ "${1-}" = __restart ]; then
    shift
    restart "$@"
  else
    upgrade "$@"
  fi
}

main "$@"; exit
