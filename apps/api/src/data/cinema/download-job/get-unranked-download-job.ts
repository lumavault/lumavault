import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, asc, eq, isNull, lte, or } from 'drizzle-orm'

import { episodeOrder, whenReadyLast } from './get-download-job.js'
import type { DownloadJobRow } from './types.js'

/**
 * Queued jobs with no candidates chosen yet whose next ranking is due: Play now and Wait for
 * quality first, then highest priority and oldest, then season and episode, matching the claim.
 */
export async function getUnrankedDownloadJobs(
  db: DbOrTx,
  options: { limit: number; now: Date },
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .select()
    .from(t)
    .where(
      and(
        eq(t.status, 'queued'),
        isNull(t.candidates),
        or(isNull(t.nextRankAt), lte(t.nextRankAt, options.now)),
      ),
    )
    .orderBy(
      whenReadyLast(),
      asc(t.priority),
      asc(t.createdAt),
      ...episodeOrder(),
    )
    .limit(options.limit)
}
