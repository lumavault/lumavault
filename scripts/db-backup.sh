#!/bin/sh
# Copies the local Postgres to an offsite copy (Neon) and back. Runs inside the db-backup service
# from docker-compose.yml, which provides the Postgres client tools and the PG* settings for the
# local database. See docs/BACKUPS.md.
#
#   db-backup.sh serve    runs a backup on LUMAVAULT_BACKUP_SCHEDULE, or idles without a target
#   db-backup.sh backup   copies the local database to LUMAVAULT_BACKUP_DATABASE_URL once
#   db-backup.sh restore  copies LUMAVAULT_BACKUP_DATABASE_URL into an empty local database
set -eu

local_db="host=${PGHOST:-postgres}"
remote_db="${LUMAVAULT_BACKUP_DATABASE_URL:-}"
dump=/tmp/lumavault.dump
script=/tmp/lumavault.sql

log() {
  echo "[db-backup] $(date '+%Y-%m-%d %H:%M:%S %Z') $*"
}

require_remote() {
  if [ -z "$remote_db" ]; then
    log "LUMAVAULT_BACKUP_DATABASE_URL is not set" >&2
    exit 1
  fi
}

# Replaces everything in the target database with the source's, in one transaction, so a failed
# copy leaves the target as it was. The whole script is built before the target is touched.
copy_db() {
  source_db=$1
  target_db=$2
  rm -f "$dump" "$script"
  pg_dump --format=custom --no-owner --no-acl --dbname="$source_db" --file="$dump"
  echo 'SET client_min_messages = warning;' >"$script"
  psql --dbname="$target_db" --no-psqlrc -At -v ON_ERROR_STOP=1 -c "
    SELECT format('DROP SCHEMA %I CASCADE;', nspname) FROM pg_namespace
    WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'" >>"$script"
  # pg_dump never emits the public schema itself, only what is in it.
  echo 'CREATE SCHEMA public;' >>"$script"
  pg_restore --no-owner --no-acl --file=- "$dump" >>"$script"
  psql --dbname="$target_db" --no-psqlrc -q -v ON_ERROR_STOP=1 --single-transaction \
    --file="$script" >/dev/null
  rm -f "$dump" "$script"
}

# Counts the tables in the local database's own schemas.
local_tables() {
  psql --dbname="$local_db" --no-psqlrc -At -v ON_ERROR_STOP=1 -c "
    SELECT count(*) FROM pg_tables
    WHERE schemaname NOT LIKE 'pg\_%' AND schemaname <> 'information_schema'"
}

backup() {
  require_remote
  # A fresh local Postgres waiting for a restore must never replace the good offsite copy.
  if [ "$(local_tables)" = 0 ]; then
    log "the local database is empty, skipping the backup to keep the offsite copy" >&2
    exit 1
  fi
  log "backup started"
  trap 'log "backup FAILED, the offsite copy still holds the previous backup" >&2' EXIT
  copy_db "$local_db" "$remote_db"
  trap - EXIT
  log "backup finished"
}

restore() {
  require_remote
  tables=$(local_tables)
  if [ "$tables" != 0 ]; then
    log "the local database already has $tables tables; restore only fills an empty one" >&2
    log "see docs/BACKUPS.md for starting from a fresh local Postgres" >&2
    exit 1
  fi
  log "restore started"
  copy_db "$remote_db" "$local_db"
  log "restore finished"
}

# Runs backups on a cron schedule in the container's TZ. Without a target it idles, so local
# development needs no setup.
serve() {
  if [ -z "$remote_db" ]; then
    log "LUMAVAULT_BACKUP_DATABASE_URL is not set, backups are off"
    exec sleep 2147483647
  fi
  # Cron jobs start with an empty environment, so they read the settings from a private file.
  env_file=/tmp/db-backup.env
  (umask 077 && export -p | grep -E '^export (PG|LUMAVAULT_BACKUP_|TZ=)' >"$env_file")
  echo "${LUMAVAULT_BACKUP_SCHEDULE} . $env_file && $0 backup >/proc/1/fd/1 2>/proc/1/fd/2" |
    crontab -
  log "backups scheduled at '${LUMAVAULT_BACKUP_SCHEDULE}' (${TZ:-UTC})"
  exec crond -f -l 8
}

case "${1:-}" in
  serve) serve ;;
  backup) backup ;;
  restore) restore ;;
  *)
    echo "usage: $0 serve|backup|restore" >&2
    exit 2
    ;;
esac
