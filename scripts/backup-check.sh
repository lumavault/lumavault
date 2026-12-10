#!/bin/sh
# Proves that a backup can be restored. Seeds a throwaway Postgres with the API's real migrations
# and a few rows, plus a small fake Gateway data folder, backs both up twice with the backup
# service into a local restic repository, restores the latest snapshot into an empty Postgres and
# an empty data folder, and fails unless every table, sequence, and data file matches.
# Runs in CI and through make backup-check. Needs Docker and pnpm install. It uses its own compose
# project and temp folders, so the dev database, data folder, and any real repository in .env are
# never touched. See docs/BACKUPS.md.
set -eu

cd "$(dirname "$0")/.."

project=lumavault-backup-check
work=$(mktemp -d)
override="$work/compose.override.yml"
data="$work/data"

log() {
  echo "[backup-check] $*"
}

fail() {
  log "FAILED: $*" >&2
  exit 1
}

compose() {
  docker compose -p "$project" -f docker-compose.yml -f "$override" "$@"
}

# Runs a shell command in the backup container without starting Postgres.
in_backup() {
  compose run --rm --no-deps --entrypoint sh backup -c "$1"
}

sql() {
  compose exec -T postgres psql -U lumavault -d lumavault --no-psqlrc -At -v ON_ERROR_STOP=1 "$@"
}

# The restic repository and restored files belong to root inside the container, so they are
# removed from inside it too.
cleanup() {
  in_backup 'rm -rf /data/* /repo/*' >/dev/null 2>&1 || true
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# Pins every setting the check depends on, so values from .env or the shell cannot leak in.
mkdir -p "$data" "$work/repo"
cat >"$override" <<EOF
services:
  postgres:
    environment:
      POSTGRES_USER: lumavault
      POSTGRES_PASSWORD: lumavault
      POSTGRES_DB: lumavault
    ports: !override
      - '127.0.0.1::5432'
  backup:
    environment:
      PGUSER: lumavault
      PGPASSWORD: lumavault
      PGDATABASE: lumavault
      RESTIC_REPOSITORY: /repo
      RESTIC_PASSWORD: backup-check
      AWS_ACCESS_KEY_ID: ''
      AWS_SECRET_ACCESS_KEY: ''
      TZ: UTC
    volumes:
      - $data:/data
      - $work/repo:/repo
EOF

# Every table's row count and a hash of its rows, then every sequence's position.
db_state() {
  sql -c "
    SELECT format('SELECT %L, count(*), md5(coalesce(string_agg(t::text, E''\\n'' ORDER BY t::text), '''')) FROM %I.%I t;',
      schemaname || '.' || tablename, schemaname, tablename)
    FROM pg_tables
    WHERE schemaname NOT LIKE 'pg\_%' AND schemaname <> 'information_schema'
    ORDER BY 1" | sql
  sql -c "SELECT schemaname || '.' || sequencename, last_value FROM pg_sequences ORDER BY 1"
}

# The SHA-256 of every file the backup covers.
media_state() {
  in_backup 'cd /data && find chunkstore/chunks metadata/objects -type f -exec sha256sum {} + | sort'
}

# Writes one random chunk and one object manifest, standing in for an upload to the Gateway.
add_media() {
  mkdir -p "$data/chunkstore/chunks/0$1" "$data/metadata/objects"
  head -c $((200000 + $1)) /dev/urandom >"$data/chunkstore/chunks/0$1/chunk-$1"
  head -c 512 /dev/urandom >"$data/metadata/objects/object-$1.pb"
}

log "starting a fresh Postgres"
compose up -d --wait postgres
port=$(compose port postgres 5432 | sed 's/.*://')
DATABASE_URL="postgres://lumavault:lumavault@127.0.0.1:$port/lumavault" \
  pnpm --filter @lumavault/api run db:migrate

log "seeding rows and media"
# Covers a cross-schema foreign key, an array, enums, a generated UUID, and non-ASCII text.
sql -q <<'EOF'
INSERT INTO auth."user" (id, name, email) VALUES ('user-1', 'Zoë Backup', 'backup-check@example.com');
INSERT INTO auth.organization (id, name, slug, created_at) VALUES ('household-1', 'Backup Check', 'backup-check', now());
INSERT INTO iam.households (household_id, enabled_apps) VALUES ('household-1', '{photos,cinema}');
INSERT INTO cinema.quality_settings (when_ready_preset) VALUES ('1080p') ON CONFLICT DO NOTHING;
INSERT INTO cinema.movies (tmdb_id, title, release_year) VALUES (603, 'Première', 1999);
EOF
add_media 1
add_media 2

compose run --rm backup init
compose run --rm backup backup

log "changing rows and media, then backing up again"
sql -q -c "INSERT INTO cinema.movies (tmdb_id, title) VALUES (604, 'Added After The First Backup')"
add_media 3
expected_db=$(db_state)
expected_media=$(media_state)
compose run --rm backup backup

log "wiping Postgres and the data folder"
compose down -v
in_backup 'rm -rf /data/*'
compose up -d --wait postgres

compose run --rm backup restore

log "comparing the restore with the data that was backed up"
actual_db=$(db_state)
actual_media=$(media_state)
[ -n "$expected_media" ] || fail "no media files were seeded"
if [ "$actual_db" != "$expected_db" ]; then
  printf '%s\n' "$expected_db" >"$work/expected-db"
  printf '%s\n' "$actual_db" >"$work/actual-db"
  diff "$work/expected-db" "$work/actual-db" >&2 || true
  fail "restored Postgres differs from the backup"
fi
if [ "$actual_media" != "$expected_media" ]; then
  printf '%s\n' "$expected_media" >"$work/expected-media"
  printf '%s\n' "$actual_media" >"$work/actual-media"
  diff "$work/expected-media" "$work/actual-media" >&2 || true
  fail "restored data folder differs from the backup"
fi
log "restore matches: $(printf '%s\n' "$expected_db" | wc -l | tr -d ' ') tables and sequences, $(printf '%s\n' "$expected_media" | wc -l | tr -d ' ') files"
