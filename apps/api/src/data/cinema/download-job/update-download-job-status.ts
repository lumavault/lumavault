import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq } from 'drizzle-orm'

import { isActiveJob } from './get-download-job.js'
import type { DownloadJobRow } from './types.js'

/**
 * Cancels a queued or downloading job. Returns null when the job is missing or no longer
 * active. The lease token stays, so the downloader's next call learns the job was cancelled.
 */
export async function cancelDownloadJob(
  db: DbOrTx,
  jobId: string,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .update(t)
    .set({ status: 'cancelled' })
    .where(and(eq(t.id, uuid(jobId)), isActiveJob()))
    .returning()
    .catch(noRowsOnBadUuid)
  return row ?? null
}
