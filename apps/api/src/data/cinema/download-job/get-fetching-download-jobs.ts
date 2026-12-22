import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq, isNull, notInArray, or, sql } from 'drizzle-orm'

import { FETCH_DONE_STEPS, TORRENT_CHOICE_LOCK_KEY } from './constants.js'
import type { DownloadJobRow } from './types.js'

/** Downloading jobs whose file is still being fetched, so they still use their torrents. */
export async function getFetchingDownloadJobs(
  db: DbOrTx,
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .select()
    .from(t)
    .where(
      and(
        eq(t.status, 'downloading'),
        or(
          isNull(t.downloaderStep),
          notInArray(t.downloaderStep, FETCH_DONE_STEPS),
        ),
      ),
    )
}

/**
 * Lets one transaction at a time decide which torrent a job starts on, held until tx ends.
 * Take it before reading which torrents are busy, so two jobs never start on one together.
 */
export async function lockTorrentChoice(tx: DbOrTx): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(${TORRENT_CHOICE_LOCK_KEY})`,
  )
}
