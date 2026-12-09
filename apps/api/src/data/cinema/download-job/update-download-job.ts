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
import type { RelayModeValue } from './modes.js'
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
 * Makes an active When ready job a Play now or Wait for quality job, returning it, or null when
 * it already runs in a relay mode or is no longer active. The first relay mode a job gets is
 * kept: later viewers join it rather than switch it. A queued job has downloaded nothing yet,
 * so its candidates are cleared to be chosen again under the new mode's rules. A downloading
 * job keeps its candidate, recorded as the race winner so a later failure moves on to the next
 * candidate rather than ending the job.
 */
export async function raiseDownloadJobToRelayMode(
  db: DbOrTx,
  jobId: string,
  mode: RelayModeValue,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const isWhenReady = (status: 'queued' | 'downloading') =>
    and(eq(t.id, jobId), eq(t.status, status), eq(t.mode, 'when_ready'))
  const [queued] = await db
    .update(t)
    .set({
      mode,
      candidates: null,
      attempts: 0,
      error: null,
      raceWinner: null,
    })
    .where(isWhenReady('queued'))
    .returning()
  if (queued) {
    return queued
  }
  const [downloading] = await db
    .update(t)
    .set({ mode, raceWinner: sql`${t.attempts}` })
    .where(isWhenReady('downloading'))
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
 * preempted When ready job can be claimed again once a slot opens. Any storage wait ends, since
 * the downloader drops its file. Returns null when the lease is no longer active.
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
      downloaderStep: null,
      waitReason: null,
      waitingSince: null,
      notBefore: null,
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

/**
 * Sets a queued job's priority from the requests left on it, and turns a Play now or Wait for
 * quality job back into When ready when no such request is left. Its candidates are cleared
 * then, so they are chosen again under the When ready rules. A job no longer queued is left alone.
 */
export async function lowerQueuedDownloadJob(
  db: DbOrTx,
  jobId: string,
  changes: { priority: RequestPriorityValue; whenReady: boolean },
): Promise<void> {
  const t = cinemaDownloadJobs
  await db
    .update(t)
    .set({
      priority: changes.priority,
      ...(changes.whenReady
        ? {
            mode: 'when_ready',
            candidates: null,
            attempts: 0,
            error: null,
            raceWinner: null,
          }
        : {}),
    })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued')))
}

export interface ClearQueuedSiblingCandidatesInput {
  tmdbSeriesId: number
  // Null clears across every season of the series, for multi-season packs.
  seasonNumber: number | null
  failedInfoHashes: string[]
  excludeJobId: string
}

/**
 * Clears ranked candidates on queued sibling episode jobs whose remaining untried candidates
 * reference any of the failed info hashes, so the next candidate sweep re-ranks them against the
 * updated release history. Jobs already downloading or finished are left untouched.
 */
export async function clearQueuedSiblingCandidates(
  db: DbOrTx,
  input: ClearQueuedSiblingCandidatesInput,
): Promise<string[]> {
  const hashes = new Set(
    input.failedInfoHashes.map((h) => h.trim().toLowerCase()).filter(Boolean),
  )
  if (hashes.size === 0) {
    return []
  }
  const t = cinemaDownloadJobs
  const siblings = await db
    .select({
      id: t.id,
      candidates: t.candidates,
      attempts: t.attempts,
    })
    .from(t)
    .where(
      and(
        eq(t.status, 'queued'),
        ne(t.id, input.excludeJobId),
        eq(t.tmdbSeriesId, input.tmdbSeriesId),
        input.seasonNumber === null
          ? undefined
          : eq(t.seasonNumber, input.seasonNumber),
        isNotNull(t.candidates),
      ),
    )

  const idsToClear = siblings
    .filter((row) =>
      (row.candidates ?? [])
        .slice(row.attempts)
        .some(
          (candidate) =>
            candidate.transport === 'bittorrent' &&
            typeof candidate.infoHash === 'string' &&
            hashes.has(candidate.infoHash.toLowerCase()),
        ),
    )
    .map((row) => row.id)

  if (idsToClear.length === 0) {
    return []
  }

  const cleared = await db
    .update(t)
    .set({
      candidates: null,
      attempts: 0,
      error: null,
      raceWinner: null,
    })
    .where(and(inArray(t.id, idsToClear), eq(t.status, 'queued')))
    .returning({ id: t.id })

  return cleared.map((row) => row.id)
}
