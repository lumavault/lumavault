import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, asc, eq, isNull } from 'drizzle-orm'

import type { DownloadJobRow } from './types.js'

/** Queued jobs with no candidates chosen yet, highest priority and oldest first. */
export async function getUnrankedDownloadJobs(
  db: DbOrTx,
  limit: number,
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .select()
    .from(t)
    .where(and(eq(t.status, 'queued'), isNull(t.candidates)))
    .orderBy(asc(t.priority), asc(t.createdAt), asc(t.id))
    .limit(limit)
}
