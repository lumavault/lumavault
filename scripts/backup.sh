#!/bin/sh
# Backs up the local Postgres and the Storage Gateway's media off the NAS, and restores them.
# Runs inside the backup service from docker-compose.yml, which provides the Postgres client
# tools, restic, the PG* settings for the local database, and the Gateway data folder at /data.
# See docs/BACKUPS.md.
#
#   backup.sh serve               runs a backup on LUMAVAULT_BACKUP_SCHEDULE, or idles without a target
#   backup.sh backup              dumps Postgres, snapshots the dump and the media together with
#                                 restic, then copies the dump to Neon; each step only if configured
#   backup.sh init                creates the restic repository at RESTIC_REPOSITORY
#   backup.sh restore [snapshot]  fills an empty Postgres and an empty data folder from one snapshot
#   backup.sh db-backup           copies the local database to LUMAVAULT_BACKUP_DATABASE_URL once
#   backup.sh db-restore          copies LUMAVAULT_BACKUP_DATABASE_URL into an empty local database
set -eu

local_db="host=${PGHOST:-postgres}"
remote_db="${LUMAVAULT_BACKUP_DATABASE_URL:-}"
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

log() {
  echo "[backup] $(date '+%Y-%m-%d %H:%M:%S %Z') $*"
}

fail() {
  log "$*" >&2
  exit 1
}

require_remote() {
  [ -n "$remote_db" ] || fail "LUMAVAULT_BACKUP_DATABASE_URL is not set"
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

# A fresh local Postgres waiting for a restore must never replace a good offsite copy.
require_local_data() {
  if [ "$(local_tables)" = 0 ]; then
    fail "the local database is empty, skipping the backup to keep the offsite copies"
  fi
}

dump_local() {
  mkdir -p "$dump_dir"
  rm -f "$dump"
  pg_dump --format=custom --no-owner --no-acl --dbname="$local_db" --file="$dump"
}

# Replaces everything in the target database with the dump, in one transaction, so a failed load
# leaves the target as it was. The whole script is built before the target is touched. Each step
# returns on failure itself, because callers run it inside if, where set -e does not apply.
load_dump() {
  target_db=$1
  rm -f "$script"
  echo 'SET client_min_messages = warning;' >"$script" || return 1
  psql --dbname="$target_db" --no-psqlrc -At -v ON_ERROR_STOP=1 -c "
    SELECT format('DROP SCHEMA %I CASCADE;', nspname) FROM pg_namespace
    WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'" >>"$script" || return 1
  # pg_dump never emits the public schema itself, only what is in it.
  echo 'CREATE SCHEMA public;' >>"$script" || return 1
  pg_restore --no-owner --no-acl --file=- "$dump" >>"$script" || return 1
  psql --dbname="$target_db" --no-psqlrc -q -v ON_ERROR_STOP=1 --single-transaction \
    --file="$script" >/dev/null || return 1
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
    *)
      log "snapshot FAILED, the repository still holds the previous snapshots" >&2
      return 1
      ;;
  esac
}

copy_to_remote() {
  log "Neon copy started"
  if load_dump "$remote_db"; then
    log "Neon copy finished"
  else
    log "Neon copy FAILED, Neon still holds the previous copy" >&2
    return 1
  fi
}

backup() {
  if [ -z "$repository" ] && [ -z "$remote_db" ]; then
    fail "neither RESTIC_REPOSITORY nor LUMAVAULT_BACKUP_DATABASE_URL is set"
  fi
  require_local_data
  log "backup started"
  dump_local
  failed=0
  if [ -n "$repository" ]; then
    snapshot || failed=1
  fi
  if [ -n "$remote_db" ]; then
    copy_to_remote || failed=1
  fi
  rm -f "$dump"
  [ "$failed" = 0 ] || fail "backup FAILED"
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
  load_dump "$local_db"
  rm -f "$dump"
  log "Postgres restored"
  restic restore "$snapshot_id:$data_dir" --target "$data_dir"
  # The Gateway runs as the owner of the data folder, so restored files must belong to it too.
  if [ "$(id -u)" = 0 ]; then
    chown -R "$(stat -c '%u:%g' "$data_dir")" "$data_dir"
  fi
  log "media restored, restore finished"
}

db_backup() {
  require_remote
  require_local_data
  log "backup started"
  dump_local
  copy_to_remote || fail "backup FAILED"
  rm -f "$dump"
  log "backup finished"
}

db_restore() {
  require_remote
  tables=$(local_tables)
  if [ "$tables" != 0 ]; then
    log "the local database already has $tables tables; restore only fills an empty one" >&2
    fail "see docs/BACKUPS.md for starting from a fresh local Postgres"
  fi
  log "restore started"
  mkdir -p "$dump_dir"
  pg_dump --format=custom --no-owner --no-acl --dbname="$remote_db" --file="$dump"
  load_dump "$local_db"
  rm -f "$dump"
  log "restore finished"
}

# Runs backups on a cron schedule in the container's TZ. Without a target it idles, so local
# development needs no setup.
serve() {
  if [ -z "$repository" ] && [ -z "$remote_db" ]; then
    log "neither RESTIC_REPOSITORY nor LUMAVAULT_BACKUP_DATABASE_URL is set, backups are off"
    exec sleep 2147483647
  fi
  # Cron jobs start with an empty environment, so they read the settings from a private file.
  env_file=/tmp/backup.env
  (umask 077 && export -p | grep -E '^export (PG|LUMAVAULT_BACKUP_|RESTIC_|AWS_|TZ=)' >"$env_file")
  echo "${LUMAVAULT_BACKUP_SCHEDULE} . $env_file && $0 backup >/proc/1/fd/1 2>/proc/1/fd/2" |
    crontab -
  log "backups scheduled at '${LUMAVAULT_BACKUP_SCHEDULE}' (${TZ:-UTC})"
  exec crond -f -l 8
}

case "${1:-}" in
  serve) serve ;;
  backup) backup ;;
  init) init ;;
  restore) restore "${2:-}" ;;
  db-backup) db_backup ;;
  db-restore) db_restore ;;
  *)
    echo "usage: $0 serve|backup|init|restore [snapshot]|db-backup|db-restore" >&2
    exit 2
    ;;
esac
