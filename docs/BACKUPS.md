# Backing up Postgres to Neon

Postgres holds everything that gives the stored files meaning: users, households, the Cinema
catalog, watch progress, sources, and API keys. If the disk holding it dies, the instance is gone
even though the movies can be downloaded again. So once a night LumaVault copies the whole local
database into a free [Neon](https://neon.tech) database. The local Postgres stays the primary;
Neon only holds the copy.

Each night's copy replaces the previous one. Neon's own history (point-in-time restore, a few days
on the free plan) is the only way back to an older night. Media bytes in the Storage Gateway are
not part of this backup.

## Turn on backups

1. Create a Neon project. Pick Postgres 16, the same version as the local database: the backup
   tools refuse to read a newer server, so a restore from Postgres 17 fails.
2. On the project dashboard, choose "Connect" and copy the connection string. It looks like
   `postgresql://user:password@host/dbname?sslmode=require`.
3. Put it in `.env` at the repo root (gitignored, never commit it):

   ```bash
   LUMAVAULT_BACKUP_DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
   ```

4. Start or restart the stack so the backup service picks it up:

   ```bash
   docker compose up -d
   ```

5. Run one backup now to check the setup instead of waiting for the night:

   ```bash
   make db-backup
   ```

Without `LUMAVAULT_BACKUP_DATABASE_URL`, the `db-backup` service starts and does nothing, so
local development needs no setup.

The backup runs at 03:00 UTC by default. To move it, set a cron line and a time zone in `.env`:

```bash
LUMAVAULT_BACKUP_SCHEDULE=30 4 * * *
TZ=America/New_York
```

## Check that it works

Every run writes a line to the service's logs, and a failure says so there:

```bash
docker compose logs db-backup
```

A failed run leaves Neon holding the previous night's copy, because each copy is one transaction.
A backup of an empty local database is skipped too, so a fresh Postgres waiting for a restore
never wipes the copy in Neon.

## Restore from Neon

Restore only fills an empty local database, so it never overwrites live data by mistake. Run these
from the main checkout, where the stack normally runs.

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

6. Sign in to the Portal and open Cinema. Users, households, the catalog, and watch progress are
   back. Movies whose files were lost show up in the catalog and can be downloaded again.

To restore an older night, first use Neon's point-in-time restore to bring a branch back to that
time, then put that branch's connection string in `LUMAVAULT_BACKUP_DATABASE_URL` for the restore.
Turn the nightly backup off or point it back at the main branch afterwards, or the next run
overwrites what you restored from.
