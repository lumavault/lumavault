import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'

import { queueOrder } from './get-download-job.js'
import type { DownloadJobRow } from './types.js'

// Queued jobs that count in line: every one except a job still waiting for its release, the
// same rule as isWaitingForRelease.
function isInLine(now: Date) {
  const t = cinemaDownloadJobs
  return and(
    eq(t.status, 'queued'),
    or(isNull(t.releaseAt), lte(t.releaseAt, now)),
  )
}

/**
 * Each given queued job's place in line, counting from 1, keyed by job ID. Every queued job
 * ahead in claim order counts, including jobs still finding a copy and jobs held for space,
 * which keep their place. Jobs that are not queued, and jobs waiting for their release, are
 * left out and count in no one's place.
 */
export async function getQueuedDownloadJobPlaces(
  db: DbOrTx,
  jobIds: string[],
  now = new Date(),
): Promise<Map<string, number>> {
  if (jobIds.length === 0) {
    return new Map()
  }
  const t = cinemaDownloadJobs
  const order = sql.join(queueOrder(), sql`, `)
  const ranked = db
    .select({
      id: t.id,
      place: sql<number>`row_number() over (order by ${order})`
        .mapWith(Number)
        .as('place'),
    })
    .from(t)
    .where(isInLine(now))
    .as('ranked')
  const rows = await db.select().from(ranked).where(inArray(ranked.id, jobIds))
  return new Map(rows.map((row) => [row.id, row.place]))
}

/**
 * The first queued jobs in claim order, the same order and the same jobs the place in line
 * counts. Jobs waiting for their release are left out.
 */
export async function getQueuedDownloadJobsInOrder(
  db: DbOrTx,
  limit: number,
  now = new Date(),
): Promise<DownloadJobRow[]> {
  return db
    .select()
    .from(cinemaDownloadJobs)
    .where(isInLine(now))
    .orderBy(...queueOrder())
    .limit(limit)
}
