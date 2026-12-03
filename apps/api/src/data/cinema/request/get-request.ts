import type { DbOrTx } from '#/db/index.js'
import { cinemaRequests } from '#/db/schemas/cinema/requests.js'
import { and, eq, inArray } from 'drizzle-orm'

/** The given jobs that at least one viewer asked for themselves. */
export async function getJobIdsWithViewerRequests(
  db: DbOrTx,
  jobIds: string[],
): Promise<Set<string>> {
  if (jobIds.length === 0) {
    return new Set()
  }
  const rows = await db
    .selectDistinct({ jobId: cinemaRequests.jobId })
    .from(cinemaRequests)
    .where(
      and(
        inArray(cinemaRequests.jobId, jobIds),
        eq(cinemaRequests.origin, 'viewer'),
      ),
    )
  return new Set(rows.map((row) => row.jobId))
}
