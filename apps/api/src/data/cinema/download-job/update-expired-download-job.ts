import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq, lt } from 'drizzle-orm'

import type { DownloadJobRow } from './types.js'

/**
 * Puts downloading jobs whose lease ran out back in the queue, keeping their candidates and
 * attempts, so the next claim retries the same candidate from the start.
 */
export async function requeueExpiredDownloadJobs(
  db: DbOrTx,
  now: Date,
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .update(t)
    .set({
      status: 'queued',
      leaseToken: null,
      leaseExpiresAt: null,
      downloadedBytes: 0n,
      totalBytes: null,
    })
    .where(and(eq(t.status, 'downloading'), lt(t.leaseExpiresAt, now)))
    .returning()
}
