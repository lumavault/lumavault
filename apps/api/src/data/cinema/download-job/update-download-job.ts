import { randomUUID } from 'node:crypto'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  ne,
  sql,
} from 'drizzle-orm'

import { isActiveJob, whenReadyLast } from './get-download-job.js'
import { slowerModes } from './modes.js'
import type {
  DownloadJobLease,
  DownloadJobRow,
  LeasedDownloadJobChanges,
  RequestModeValue,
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
 * Raises an active job to a faster mode, returning it, or null when it already was at least that
 * fast or is no longer active. A queued job has downloaded nothing yet, so its candidates are
 * cleared to be chosen again under the new mode's rules. A downloading job keeps its candidate.
 * A When ready job records it as the race winner, so a later failure moves on to the next
 * candidate rather than ending the job; a Wait for quality job already raced and keeps its winner.
 */
export async function raiseDownloadJobMode(
  db: DbOrTx,
  jobId: string,
  mode: RequestModeValue,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const slower = slowerModes(mode)
  if (slower.length === 0) {
    return null
  }
  const isActiveIn = (
    status: 'queued' | 'downloading',
    modes: RequestModeValue[],
  ) => and(eq(t.id, jobId), eq(t.status, status), inArray(t.mode, modes))
  const [queued] = await db
    .update(t)
    .set({
      mode,
      candidates: null,
      attempts: 0,
      error: null,
      raceWinner: null,
    })
    .where(isActiveIn('queued', slower))
    .returning()
  if (queued) {
    return queued
  }
  const [fromWhenReady] = await db
    .update(t)
    .set({ mode, raceWinner: sql`${t.attempts}` })
    .where(isActiveIn('downloading', ['when_ready']))
    .returning()
  if (fromWhenReady) {
    return fromWhenReady
  }
  const [downloading] = await db
    .update(t)
    .set({ mode })
    .where(isActiveIn('downloading', slower))
    .returning()
  return downloading ?? null
}

/**
 * Claims the next queued job that has candidates: Play now and Wait for quality jobs first, in
 * one tier, then the highest priority, then the oldest. Jobs with no requests, which are
 * upgrades, wait behind every job a viewer asked for. Marks it downloading under a new lease
 * token. Returns null when none is waiting. Concurrent claims skip each other's rows, so two
 * downloaders never get the same job.
 */
export async function claimNextDownloadJob(
  db: DbOrTx,
  leaseExpiresAt: Date,
  options: { relayOnly?: boolean } = {},
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  // Pick and lock first, then update by id: an IN subquery can be re-run per row and claim many jobs.
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: t.id })
      .from(t)
      .where(
        and(
          eq(t.status, 'queued'),
          isNotNull(t.candidates),
          options.relayOnly ? ne(t.mode, 'when_ready') : undefined,
        ),
      )
      .orderBy(
        desc(
          exists(
            tx
              .select({ one: sql`1` })
              .from(cinemaRequests)
              .where(eq(cinemaRequests.jobId, t.id)),
          ),
        ),
        whenReadyLast(),
        asc(t.priority),
        asc(t.createdAt),
        asc(t.id),
      )
      .limit(1)
      .for('update', { skipLocked: true })
    if (!next) {
      return null
    }
    const [row] = await tx
      .update(t)
      .set({ status: 'downloading', leaseToken: randomUUID(), leaseExpiresAt })
      .where(and(eq(t.id, next.id), eq(t.status, 'queued')))
      .returning()
    return row ?? null
  })
}

/**
 * Puts a leased downloading job back in the queue, keeping its candidates and attempts, so a
 * preempted When ready job can be claimed again once a slot opens. Returns null when the lease
 * is no longer active.
 */
export async function releaseLeasedDownloadJob(
  db: DbOrTx,
  lease: DownloadJobLease,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .update(t)
    .set({
      status: 'queued',
      leaseToken: null,
      leaseExpiresAt: null,
      downloadedBytes: 0n,
      totalBytes: null,
      servingFormat: null,
      servingStartedAt: null,
      stalledAt: null,
    })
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
