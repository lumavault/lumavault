import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq, lt, sql } from 'drizzle-orm'

import type { DownloadJobRow } from './types.js'

/**
 * Puts downloading jobs whose lease ran out back in the queue, keeping their candidates and
 * attempts, so the next claim retries the same candidate from the start. The relay's copy and
 * any file waiting for storage are gone with the lease, so Play now viewers see Preparing until
 * the retry serves again, and the storage wait ends.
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
      leaseExpirations: sql`${t.leaseExpirations} + 1`,
      leaseToken: null,
      leaseExpiresAt: null,
      downloadedBytes: 0n,
      totalBytes: null,
      servingFormat: null,
      servingStartedAt: null,
      stalledAt: null,
      downloaderStep: null,
      waitReason: null,
      waitingSince: null,
      notBefore: null,
    })
    .where(and(eq(t.status, 'downloading'), lt(t.leaseExpiresAt, now)))
    .returning()
}
