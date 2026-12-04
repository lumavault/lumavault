import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, eq } from 'drizzle-orm'

import type { DownloadJobLease, DownloadJobRow } from './types.js'

/** One job by ID, or null when there is none or the ID is not a UUID. */
export async function getDownloadJobById(
  db: DbOrTx,
  jobId: string,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, uuid(jobId)))
    .limit(1)
    .catch(noRowsOnBadUuid)
  return row ?? null
}

/**
 * Locks a downloading job for the rest of the transaction, only while the caller still holds
 * its lease. Null when the job was cancelled, finished, or claimed again under another token.
 */
export async function getLeasedDownloadJobForUpdate(
  db: DbOrTx,
  lease: DownloadJobLease,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .select()
    .from(t)
    .where(
      and(
        eq(t.id, uuid(lease.jobId)),
        eq(t.leaseToken, uuid(lease.leaseToken)),
        eq(t.status, 'downloading'),
      ),
    )
    .for('update')
    .catch(noRowsOnBadUuid)
  return row ?? null
}

/** Locks one job for the rest of the transaction. Null when there is none. */
export async function getDownloadJobByIdForUpdate(
  db: DbOrTx,
  jobId: string,
): Promise<DownloadJobRow | null> {
  const [row] = await db
    .select()
    .from(cinemaDownloadJobs)
    .where(eq(cinemaDownloadJobs.id, uuid(jobId)))
    .for('update')
    .catch(noRowsOnBadUuid)
  return row ?? null
}
