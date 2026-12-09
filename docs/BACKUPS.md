# Backups

LumaVault keeps two kinds of data, and losing either one breaks the instance. Postgres holds
everything that gives the stored files meaning: users, households, the Cinema catalog, watch
progress, sources, and API keys. The Storage Gateway's data folder holds the photos and media
themselves. So once a night LumaVault copies both off the NAS:

- A snapshot of Postgres and the media together goes to an S3-compatible bucket, using
  [restic](https://restic.net). restic encrypts everything before it leaves the NAS and only
  uploads what changed, so after the first night a backup sends just the new media.
- Optionally, Postgres alone is also copied into a free [Neon](https://neon.tech) database. Each
  night's copy replaces the previous one.

The local Postgres and data folder stay the primary; the backups only hold copies.

## Why one snapshot holds both

Rows in Postgres point at objects in the data folder by ID. If the two are restored from
different moments, rows point at objects that are gone, or objects sit on disk with no row. So
each backup first dumps Postgres to a file, then saves that file and the data folder in the same
snapshot, and a restore takes both from that one snapshot.

The dump comes first, so every row in it points at an object that was already on disk. Objects
added while the snapshot ran have no row after a restore. The API deletes such objects on its
own: its unclaimed object sweep removes objects that nothing claims once they are 48 hours old,
and the Gateway's chunk cleanup then frees their space. The one gap is an object deleted in the
few minutes between the dump and the end of the snapshot: its row comes back but the object
does not.

Each snapshot is kept. Removing old ones is a separate step that is not automated yet.

## Turn on backups

1. Create a bucket with any S3-compatible provider (Backblaze B2, Wasabi, Cloudflare R2,
   AWS S3, or your own MinIO). Make it private.
2. Create an access key that can read and write only that bucket. Note the key ID, the secret,
   and the provider's S3 endpoint, which looks like `s3.us-west-004.backblazeb2.com`.
3. Make up a long repository password, for example with `openssl rand -hex 32`. Store it in a
   password manager or anywhere besides the NAS. Without it no snapshot can be read, by you or
   anyone else.
4. Put the settings in `.env` at the repo root (gitignored, never commit it):

   ```bash
   RESTIC_REPOSITORY=s3:https://s3.us-west-004.backblazeb2.com/my-bucket/lumavault
   RESTIC_PASSWORD=the-password-from-step-3
   AWS_ACCESS_KEY_ID=key-id-from-step-2
   AWS_SECRET_ACCESS_KEY=secret-from-step-2
   ```

5. Create the repository in the bucket. Run this once; it fails if the repository already
   exists, which protects a repository you already use:

   ```bash
   make backup-init
   ```

6. Start or restart the stack so the backup service picks up the settings:

   ```bash
   docker compose up -d --remove-orphans
   ```

   `--remove-orphans` stops the old `db-backup` service, which the `backup` service replaces.

7. Run one backup now to check the setup instead of waiting for the night. The first one uploads
   all the media, so it can take hours:

   ```bash
   make backup
   ```

Without `RESTIC_REPOSITORY` and `LUMAVAULT_BACKUP_DATABASE_URL`, the `backup` service starts and
does nothing, so local development needs no setup.

The backup service reads the Gateway's data folder from `LUMAVAULT_DATA_DIR` in `.env`, or
`.lumavault` in the repo root if it is not set, which is where `make dev` and `make prod` keep it.
Run `docker compose` from the main checkout so that path is right.

The backup runs at 03:00 UTC by default. To move it, set a cron line and a time zone in `.env`:

```bash
LUMAVAULT_BACKUP_SCHEDULE=30 4 * * *
TZ=America/New_York
```

### Also copy Postgres to Neon

The Neon copy is a second place Postgres lives, which is quick to restore on its own. It does not
include the media.

1. Create a Neon project. Pick Postgres 16, the same version as the local database: the backup
   tools refuse to read a newer server, so a restore from Postgres 17 fails.
2. On the project dashboard, choose "Connect" and copy the connection string. It looks like
   `postgresql://user:password@host/dbname?sslmode=require`.
3. Put it in `.env`:

   ```bash
   LUMAVAULT_BACKUP_DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
   ```

4. Restart the stack with `docker compose up -d`. The nightly backup now also copies the dump to
   Neon. To copy only to Neon right now, run `make db-backup`.

Neon's own history (point-in-time restore, a few days on the free plan) is the only way back to
an older night of the Neon copy.

## Check that it works

Every run writes lines to the service's logs, and a failure says so there:

```bash
docker compose logs backup
```

A failed snapshot leaves the earlier snapshots as they were, and a failed Neon copy leaves Neon
holding the previous copy, because each copy is one transaction. A backup of an empty local
database is skipped, so a fresh Postgres waiting for a restore never adds an empty snapshot or
wipes the copy in Neon.

To list the snapshots in the repository:

```bash
docker compose run --rm --entrypoint restic backup snapshots
```

## Restore Postgres and media from a snapshot

Restore only fills an empty Postgres and an empty data folder, so it never overwrites live data by
mistake. Run these from the main checkout, on the old NAS or a new machine.

1. Stop `make dev` or `make prod` if they are running. The Gateway must not run during a restore.
2. On a new machine, clone the repo and put the restic settings from "Turn on backups" in `.env`.
3. If an old database or data folder still exists, remove them. This deletes all local Postgres
   data and all local media:

   ```bash
   docker compose down
   docker volume rm lumavault_postgres-data
   rm -rf .lumavault
   ```

   If `LUMAVAULT_DATA_DIR` is set in `.env`, remove that folder instead of `.lumavault`.

4. Create the empty data folder as the user that runs the Gateway, so restored files belong to
   it, then start a fresh Postgres:

   ```bash
   mkdir .lumavault
   docker compose up -d --wait postgres
   ```

5. Restore the latest snapshot. This can take hours for a large media library:

   ```bash
   make restore
   ```

   To restore an older snapshot, list them as shown in "Check that it works" and pass its ID:

   ```bash
   make restore SNAPSHOT=1a2b3c4d
   ```

6. Start the rest of the stack and LumaVault as usual:

   ```bash
   docker compose up -d
   make dev
   ```

7. Sign in to the Portal. Photos uploaded before the backup show up in Photos, and Cinema titles
   play back. Media added after the backup is gone.

If a restore stops partway, start again from step 3.

## Restore Postgres alone from Neon

This brings back users, households, the catalog, and watch progress, but no media. Use it when the
data folder is fine and only Postgres was lost, or when no snapshot exists.

1. Stop `make dev` or `make prod` if they are running.
2. If the old database still exists, remove it. This deletes all local Postgres data:

   ```bash
   docker compose down
   docker volume rm lumavault_postgres-data
   ```

3. Start a fresh Postgres:

   ```bash
   docker compose up -d --wait postgres
   ```

4. Make sure `.env` has `LUMAVAULT_BACKUP_DATABASE_URL`, then copy Neon into it:

   ```bash
   make db-restore
   ```

5. Start the rest of the stack and LumaVault as usual:

   ```bash
   docker compose up -d
   make dev
   ```

6. Sign in to the Portal and open Cinema. If the data folder was lost too, movies whose files are
   gone show up in the catalog and can be downloaded again.

To restore an older night, first use Neon's point-in-time restore to bring a branch back to that
time, then put that branch's connection string in `LUMAVAULT_BACKUP_DATABASE_URL` for the restore.
Turn the Neon copy off or point it back at the main branch afterwards, or the next run overwrites
what you restored from.
