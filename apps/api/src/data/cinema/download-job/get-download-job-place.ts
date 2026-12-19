import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { eq, inArray, sql } from 'drizzle-orm'

import { jobHasRequests, queueOrder } from './get-download-job.js'
import type { DownloadJobRow } from './types.js'

/**
 * Each given queued job's place in line, counting from 1, keyed by job ID. Every queued job
 * ahead in claim order counts, including jobs still finding a copy and jobs held for space,
 * which keep their place. Jobs that are not queued are left out.
 */
export async function getQueuedDownloadJobPlaces(
  db: DbOrTx,
  jobIds: string[],
): Promise<Map<string, number>> {
  if (jobIds.length === 0) {
    return new Map()
  }
  const t = cinemaDownloadJobs
  const order = sql.join(queueOrder(jobHasRequests(db)), sql`, `)
  const ranked = db
    .select({
      id: t.id,
      place: sql<number>`row_number() over (order by ${order})`
        .mapWith(Number)
        .as('place'),
    })
    .from(t)
    .where(eq(t.status, 'queued'))
    .as('ranked')
  const rows = await db.select().from(ranked).where(inArray(ranked.id, jobIds))
  return new Map(rows.map((row) => [row.id, row.place]))
}

/** The first queued jobs in claim order, the same order the place in line counts. */
export async function getQueuedDownloadJobsInOrder(
  db: DbOrTx,
  limit: number,
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .select()
    .from(t)
    .where(eq(t.status, 'queued'))
    .orderBy(...queueOrder(jobHasRequests(db)))
    .limit(limit)
}
