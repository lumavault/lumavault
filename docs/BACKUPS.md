# Backups

LumaVault keeps two kinds of data, and losing either one breaks the instance. Postgres holds
everything that gives the stored files meaning: users, households, the Cinema catalog, watch
progress, sources, and API keys. The Storage Gateway's data folder holds the photos and media
themselves. So once a night LumaVault saves a snapshot of both in an S3-compatible bucket off the
NAS, using [restic](https://restic.net). restic encrypts everything before it leaves the NAS and
only uploads what changed, so after the first night a backup sends just the new media.

The local Postgres and data folder stay the primary; the snapshots only hold copies.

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

## How long snapshots are kept

After each backup saves its snapshot, restic removes the snapshots LumaVault no longer needs and
frees the space only they used in the bucket. It keeps:

- the last snapshot of each of the past 7 days,
- the last snapshot of each of the past 4 weeks,
- the last snapshot of each of the past 12 months.

So there are about 23 snapshots once the backups have run for a year, and you can go back up to
a year. While a period is not yet full, restic also keeps the oldest snapshot. A backup you run by
hand counts like the nightly one: the later of the two is the one kept for that day. To change
the counts, edit the numbers at the top of `scripts/backup.sh`.

Old snapshots are removed only after a new one is saved, so a failing backup never deletes
history. If removing them fails, the backup still reports a failure in its logs, even though the
new snapshot is saved, so a bucket that keeps growing does not go unnoticed.

## Turn on backups

1. Create a private bucket with any provider that speaks the S3 API.
2. Create an access key that can read and write only that bucket. Note the key ID, the secret,
   and the provider's S3 endpoint, a host name such as `s3.example.com`.
3. Make up a long repository password, for example with `openssl rand -hex 32`. Store it in a
   password manager or anywhere besides the NAS. Without it no snapshot can be read, by you or
   anyone else.
4. Put the settings in `.env` at the repo root (gitignored, never commit it):

   ```bash
   RESTIC_REPOSITORY=s3:https://s3.example.com/my-bucket/lumavault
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

Without `RESTIC_REPOSITORY`, the `backup` service starts and does nothing, so local development needs no setup.

The backup service reads the Gateway's data folder from `LUMAVAULT_DATA_DIR` in `.env`, or
`.lumavault` in the repo root if it is not set, which is where `make dev` and `make prod` keep it.
Run `docker compose` from the main checkout so that path is right.

The backup runs at 03:00 UTC by default. To move it, set a cron line and a time zone in `.env`:

```bash
LUMAVAULT_BACKUP_SCHEDULE=30 4 * * *
TZ=America/New_York
```

## Check that it works

Every run writes lines to the service's logs, and a failure says so there:

```bash
docker compose logs backup
```

A failed snapshot leaves the earlier snapshots as they were. A backup of an empty local database
is skipped, so a fresh Postgres waiting for a restore never becomes the latest snapshot.

To list the snapshots in the repository:

```bash
docker compose run --rm --entrypoint restic backup snapshots
```

## Alerts for a failed or missed backup

The NAS monitor alerts the admin's phone when a backup fails, or when no backup has worked for
about a day. After every backup run, `scripts/backup.sh` posts the result to the monitor:

- `LUMAVAULT_BACKUP_PING_URL` is the monitor's push URL for backups. The script adds
  `?success=true` or `?success=false`.
- `LUMAVAULT_BACKUP_PING_TOKEN` is sent as a bearer token with each post.

With no ping URL set, nothing is posted, so local development needs no monitor. A monitor that
cannot be reached is only logged; it never fails the backup itself.

## How restore is tested

CI runs `make backup-check` on every pull request and every push to `main`. It starts a throwaway
Postgres with the API's real migrations and a few rows, plus a small fake data folder, backs them
up twice into a restic repository in a temp folder, restores the latest snapshot into an empty
Postgres and an empty data folder, and fails unless every table, sequence position, and file
matches what was backed up.

You can run the same check locally with Docker after `pnpm install`. It uses its own compose
project and temp folders, so it never touches your database, data folder, or bucket:

```bash
make backup-check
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
