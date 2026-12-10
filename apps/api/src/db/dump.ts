// Pre-migration dumps: the migrate service writes one before any pending migration runs, so a
// bad migration never destroys the only good copy of the database.
import { execFile } from 'node:child_process'
import { readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import {
  MIGRATION_DUMP_PREFIX,
  MIGRATION_DUMP_SUFFIX,
  MIGRATION_DUMPS_KEPT,
} from './constants.js'

const execFileAsync = promisify(execFile)

/**
 * Dumps the database into dir in pg_dump's custom format, then deletes all but the newest
 * MIGRATION_DUMPS_KEPT dumps there. Returns the new dump's path. Needs pg_dump on the PATH.
 */
export async function dumpDatabase(
  databaseUrl: string,
  dir: string,
  now: Date = new Date(),
): Promise<string> {
  // Colons are awkward in file names, and the fixed width keeps name order equal to time order.
  const stamp = now
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replaceAll(':', '-')
  const target = join(
    dir,
    `${MIGRATION_DUMP_PREFIX}${stamp}${MIGRATION_DUMP_SUFFIX}`,
  )
  const partial = `${target}.partial`
  try {
    // Settings go in the environment so the password never shows in the process list.
    const url = new URL(databaseUrl)
    await execFileAsync(
      'pg_dump',
      ['--format=custom', '--no-owner', '--no-acl', `--file=${partial}`],
      {
        env: {
          ...process.env,
          PGHOST: url.hostname,
          PGPORT: url.port || '5432',
          PGUSER: decodeURIComponent(url.username),
          PGPASSWORD: decodeURIComponent(url.password),
          PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
        },
      },
    )
    // Renamed only once complete, so a dump cut short never counts as one of the kept dumps.
    await rename(partial, target)
  } catch (err) {
    await rm(partial, { force: true })
    throw new Error(`pg_dump into ${dir} failed, so no migration ran`, {
      cause: err,
    })
  }
  await pruneMigrationDumps(dir)
  return target
}

/** Deletes all but the newest keep dumps in dir, and any dump left unfinished by a crash. */
export async function pruneMigrationDumps(
  dir: string,
  keep: number = MIGRATION_DUMPS_KEPT,
): Promise<void> {
  const names = await readdir(dir)
  const dumps = names
    .filter(
      (name) =>
        name.startsWith(MIGRATION_DUMP_PREFIX) &&
        name.endsWith(MIGRATION_DUMP_SUFFIX),
    )
    .sort()
  const stale = [
    ...dumps.slice(0, Math.max(0, dumps.length - keep)),
    ...names.filter(
      (name) =>
        name.startsWith(MIGRATION_DUMP_PREFIX) &&
        name.endsWith(`${MIGRATION_DUMP_SUFFIX}.partial`),
    ),
  ]
  await Promise.all(stale.map((name) => rm(join(dir, name), { force: true })))
}
