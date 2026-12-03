import { randomUUID } from 'node:crypto'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, asc, eq, gt, inArray, isNotNull } from 'drizzle-orm'

import { isActiveJob } from './get-download-job.js'
import type {
  DownloadJobLease,
  DownloadJobRow,
  LeasedDownloadJobChanges,
  RequestPriorityValue,
} from './types.js'

/** Raises an active job to the given priority; a job already at or above it is left alone. */
export async function raiseDownloadJobPriority(
  db: DbOrTx,
  jobId: string,
  priority: RequestPriorityValue,
): Promise<void> {
  const t = cinemaDownloadJobs
  await db
    .update(t)
    .set({ priority })
    .where(and(eq(t.id, jobId), isActiveJob(), gt(t.priority, priority)))
}

/**
 * Claims the highest-priority, oldest queued job that has candidates, marking it downloading
 * under a new lease token. Returns null when none is waiting. Concurrent claims skip each
 * other's rows, so two downloaders never get the same job.
 */
export async function claimNextDownloadJob(
  db: DbOrTx,
  leaseExpiresAt: Date,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const next = db
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.status, 'queued'), isNotNull(t.candidates)))
    .orderBy(asc(t.priority), asc(t.createdAt), asc(t.id))
    .limit(1)
    .for('update', { skipLocked: true })
  const [row] = await db
    .update(t)
    .set({ status: 'downloading', leaseToken: randomUUID(), leaseExpiresAt })
    .where(and(inArray(t.id, next), eq(t.status, 'queued')))
    .returning()
  return row ?? null
}

/**
 * Applies changes to a downloading job, only while the caller still holds its lease. Returns
 * null when the job was cancelled, finished, or claimed again under another token.
 */
export async function updateLeasedDownloadJob(
  db: DbOrTx,
  lease: DownloadJobLease,
  changes: LeasedDownloadJobChanges,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .update(t)
    .set(changes)
    .where(
      and(
        eq(t.id, uuid(lease.jobId)),
        eq(t.leaseToken, uuid(lease.leaseToken)),
        eq(t.status, 'downloading'),
      ),
    )
    .returning()
    .catch(noRowsOnBadUuid)
  return row ?? null
}
