#!/bin/sh
# Backs up the local Postgres and the Storage Gateway's media off the NAS with restic, and restores
# them.
# Runs inside the backup service from docker-compose.yml, which provides the Postgres client
# tools, restic, the PG* settings for the local database, and the Gateway data folder at /data.
# See docs/BACKUPS.md.
#
#   backup.sh serve               runs a backup on LUMAVAULT_BACKUP_SCHEDULE, or idles without a repository
#   backup.sh backup              dumps Postgres, snapshots the dump and the media together, then
#                                 removes snapshots older than the retention policy
#   backup.sh init                creates the restic repository at RESTIC_REPOSITORY
#   backup.sh restore [snapshot]  fills an empty Postgres and an empty data folder from one snapshot
#
# With LUMAVAULT_BACKUP_PING_URL set, each backup also tells the NAS monitor whether it worked.
set -eu

local_db="host=${PGHOST:-postgres}"
repository="${RESTIC_REPOSITORY:-}"
# The data folder and the dump live at fixed paths, so every snapshot has the same layout and a
# restore finds them no matter which machine took the snapshot.
data_dir=/data
dump_dir=/tmp/lumavault-backup
dump="$dump_dir/postgres.dump"
script=/tmp/lumavault.sql
# restic finds the previous snapshot by host name, and a container's host name changes on every
# start. A fixed name lets restic skip unchanged files instead of reading every chunk again.
restic_host=lumavault
# Snapshots kept after each backup: the last one of each day for a week, of each week for a
# month, and of each month for a year. See docs/BACKUPS.md.
keep_daily=7
keep_weekly=4
keep_monthly=12

log() {
  echo "[backup] $(date '+%Y-%m-%d %H:%M:%S %Z') $*"
}

fail() {
  log "$*" >&2
  exit 1
}

# Tells the NAS monitor whether the backup worked, so a failed or missing backup alerts the admin.
# Posts to the monitor's push URL with success=true or false. An unreachable monitor is only
# logged, never turned into a backup failure.
ping_monitor() {
  [ -n "${LUMAVAULT_BACKUP_PING_URL:-}" ] || return 0
  if [ "$1" = 0 ]; then success=true; else success=false; fi
  wget -q -O /dev/null -T 30 --post-data='' \
    --header="Authorization: Bearer ${LUMAVAULT_BACKUP_PING_TOKEN:-}" \
    "$LUMAVAULT_BACKUP_PING_URL?success=$success" ||
    log "could not tell the monitor that the backup ended with success=$success" >&2
}

require_repository() {
  [ -n "$repository" ] || fail "RESTIC_REPOSITORY is not set"
}

# Counts the tables in the local database's own schemas.
local_tables() {
  psql --dbname="$local_db" --no-psqlrc -At -v ON_ERROR_STOP=1 -c "
    SELECT count(*) FROM pg_tables
    WHERE schemaname NOT LIKE 'pg\_%' AND schemaname <> 'information_schema'"
}

dump_local() {
  mkdir -p "$dump_dir"
  rm -f "$dump"
  pg_dump --format=custom --no-owner --no-acl --dbname="$local_db" --file="$dump"
}

# Replaces everything in the local database with the dump, in one transaction, so a failed load
# leaves it as it was. The whole script is built before the database is touched.
load_dump() {
  rm -f "$script"
  echo 'SET client_min_messages = warning;' >"$script"
  psql --dbname="$local_db" --no-psqlrc -At -v ON_ERROR_STOP=1 -c "
    SELECT format('DROP SCHEMA %I CASCADE;', nspname) FROM pg_namespace
    WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'" >>"$script"
  # pg_dump never emits the public schema itself, only what is in it.
  echo 'CREATE SCHEMA public;' >>"$script"
  pg_restore --no-owner --no-acl --file=- "$dump" >>"$script"
  psql --dbname="$local_db" --no-psqlrc -q -v ON_ERROR_STOP=1 --single-transaction \
    --file="$script" >/dev/null
  rm -f "$script"
}

# Saves the dump and the Gateway's chunks and manifests as one snapshot. The dump is taken first,
# so every row in it points at an object already on disk, and objects committed after the dump
# are later deleted by the API's unclaimed object sweep. Staging folders are left out.
snapshot() {
  log "snapshot started"
  status=0
  restic backup --host "$restic_host" --tag lumavault \
    "$dump" "$data_dir/chunkstore/chunks" "$data_dir/metadata/objects" || status=$?
  case "$status" in
    0) log "snapshot finished" ;;
    # Exit 3 means some files vanished while restic read them, such as chunks the Gateway's GC
    # deleted. The snapshot is still saved, and unreferenced chunks are not needed.
    3) log "snapshot finished, some files vanished while it ran (usually chunk GC)" ;;
    *) fail "snapshot FAILED, the repository still holds the previous snapshots" ;;
  esac
}

# Forgets snapshots outside the retention policy and deletes the data only they used. Runs only
# after a new snapshot is saved, so a failing backup never removes old ones.
prune() {
  log "removing old snapshots"
  restic forget --host "$restic_host" --tag lumavault --keep-daily "$keep_daily" \
    --keep-weekly "$keep_weekly" --keep-monthly "$keep_monthly" --prune ||
    fail "removing old snapshots FAILED, the new snapshot is saved"
  log "old snapshots removed"
}

backup() {
  require_repository
  # A fresh local Postgres waiting for a restore must never become the latest snapshot.
  if [ "$(local_tables)" = 0 ]; then
    fail "the local database is empty, skipping the backup"
  fi
  log "backup started"
  dump_local
  snapshot
  rm -f "$dump"
  prune
  log "backup finished"
}

init() {
  require_repository
  restic init
}

restore() {
  require_repository
  snapshot_id=${1:-latest}
  tables=$(local_tables)
  if [ "$tables" != 0 ]; then
    log "the local database already has $tables tables; restore only fills an empty one" >&2
    fail "see docs/BACKUPS.md for starting from a fresh local Postgres"
  fi
  if [ -n "$(find "$data_dir/chunkstore" "$data_dir/metadata" -type f 2>/dev/null | head -n 1)" ]; then
    log "the Gateway data folder already has files; restore only fills an empty one" >&2
    fail "see docs/BACKUPS.md for starting from an empty data folder"
  fi
  log "restore of snapshot $snapshot_id started"
  mkdir -p "$dump_dir"
  restic dump "$snapshot_id" "$dump" >"$dump"
  load_dump
  rm -f "$dump"
  log "Postgres restored"
  restic restore "$snapshot_id:$data_dir" --target "$data_dir"
  # The Gateway runs as the owner of the data folder, so restored files must belong to it too.
  if [ "$(id -u)" = 0 ]; then
    chown -R "$(stat -c '%u:%g' "$data_dir")" "$data_dir"
  fi
  log "media restored, restore finished"
}

# Runs backups on a cron schedule in the container's TZ. Without a repository it idles, so local
# development needs no setup.
serve() {
  if [ -z "$repository" ]; then
    log "RESTIC_REPOSITORY is not set, backups are off"
    exec sleep 2147483647
  fi
  # Cron jobs start with an empty environment, so they read the settings from a private file.
  env_file=/tmp/backup.env
  (umask 077 && export -p | grep -E '^export (PG|RESTIC_|AWS_|LUMAVAULT_BACKUP_PING_|TZ=)' >"$env_file")
  echo "${LUMAVAULT_BACKUP_SCHEDULE} . $env_file && $0 backup >/proc/1/fd/1 2>/proc/1/fd/2" |
    crontab -
  log "backups scheduled at '${LUMAVAULT_BACKUP_SCHEDULE}' (${TZ:-UTC})"
  exec crond -f -l 8
}

case "${1:-}" in
  serve) serve ;;
  backup)
    # Runs on every exit, so a backup that fails partway still reports its failure.
    trap 'ping_monitor $?' EXIT
    backup
    ;;
  init) init ;;
  restore) restore "${2:-}" ;;
  *)
    echo "usage: $0 serve|backup|init|restore [snapshot]" >&2
    exit 2
    ;;
esac
