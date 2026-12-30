import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, asc, eq } from 'drizzle-orm'

import type { DownloadJobRow } from './types.js'

/** Every request job for an episode of one series, finished ones included, oldest first. */
export async function getSeriesRequestJobs(
  db: DbOrTx,
  tmdbSeriesId: number,
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .select()
    .from(t)
    .where(and(eq(t.tmdbSeriesId, tmdbSeriesId), eq(t.kind, 'request')))
    .orderBy(asc(t.createdAt), asc(t.id))
}
