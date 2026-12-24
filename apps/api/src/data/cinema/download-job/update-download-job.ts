import { randomUUID } from 'node:crypto'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaDownloadJobs,
  type StoredCandidate,
} from '#/db/schemas/cinema/requests.js'
import {
  and,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  not,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import { REDOWNLOAD_RUNNING_CAP } from './constants.js'
import { isActiveJob, queueOrder } from './get-download-job.js'
import type { RelayModeValue } from './modes.js'
import type {
  DownloadJobLease,
  DownloadJobRow,
  LeasedDownloadJobChanges,
  RedownloadReasonValue,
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
 * Makes an active Download job a Play now job, returning it, or null when it already runs as
 * Play now or is no longer active. A queued job has downloaded nothing yet,
 * so its candidates are cleared to be chosen again under the new mode's rules, and any wait
 * for space ends so the next claim checks it at once. A downloading job keeps its candidate,
 * recorded as the race winner so a later failure moves on to the next candidate rather than
 * ending the job.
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
      targetPreset: null,
      attempts: 0,
      leaseExpirations: 0,
      error: null,
      raceWinner: null,
      waitReason: null,
      waitingSince: null,
      notBefore: null,
      // A Download job waiting for a fresh episode may not be due for hours.
      rankFailures: 0,
      nextRankAt: null,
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
 * Locks the next queued job that has candidates, in claim order: requests, then upgrades, then
 * re-downloads, then Play now jobs before Download ones, then the highest priority,
 * then the oldest. Upgrades are skipped while storage is low, meaning some active job waits for
 * space with its retry time still ahead. Re-downloads still run then, waiting for eviction to
 * free room, but are skipped once REDOWNLOAD_RUNNING_CAP of them are downloading. A job held for
 * space is skipped until its not-before time, and a Download job while its next candidate is one
 * of busyTorrents (lowercase info hashes); both keep their place. Call inside a transaction that
 * took lockTorrentChoice before reading busyTorrents, so claims run one at a time. A row locked
 * by anything else is skipped.
 */
export async function lockNextQueuedDownloadJob(
  tx: DbOrTx,
  options: { now: Date; relayOnly?: boolean; busyTorrents?: string[] },
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const other = alias(cinemaDownloadJobs, 'other')
  const storageIsLow = exists(
    tx
      .select({ one: sql`1` })
      .from(other)
      .where(
        and(
          inArray(other.status, ['queued', 'downloading']),
          eq(other.waitReason, 'low_storage'),
          gt(other.notBefore, options.now),
        ),
      ),
  )
  // Claims run one at a time under lockTorrentChoice, so two never race the count.
  const redownloadsAtCap = sql`(${tx
    .select({ running: count() })
    .from(other)
    .where(
      and(eq(other.status, 'downloading'), eq(other.kind, 'redownload')),
    )}) >= ${REDOWNLOAD_RUNNING_CAP}`
  // Null for an HTTPS candidate, which shares nothing.
  const nextTorrent = sql`lower(${t.candidates} -> ${t.attempts} ->> 'infoHash')`
  const [next] = await tx
    .select()
    .from(t)
    .where(
      and(
        eq(t.status, 'queued'),
        isNotNull(t.candidates),
        or(isNull(t.notBefore), lte(t.notBefore, options.now)),
        or(ne(t.kind, 'upgrade'), not(storageIsLow)),
        or(ne(t.kind, 'redownload'), not(redownloadsAtCap)),
        options.relayOnly ? ne(t.mode, 'when_ready') : undefined,
        or(
          ne(t.mode, 'when_ready'),
          isNull(nextTorrent),
          notInArray(nextTorrent, options.busyTorrents ?? []),
        ),
      ),
    )
    .orderBy(...queueOrder())
    .limit(1)
    .for('update', { skipLocked: true })
  return next ?? null
}

/**
 * Marks a queued job downloading under a new lease token, ending any wait for space. Lock it
 * first with lockNextQueuedDownloadJob: an IN subquery can be re-run per row and claim many
 * jobs. Returns null when the job is no longer queued.
 */
export async function claimQueuedDownloadJob(
  db: DbOrTx,
  jobId: string,
  leaseExpiresAt: Date,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .update(t)
    .set({
      status: 'downloading',
      leaseToken: randomUUID(),
      leaseExpiresAt,
      copyTicketBytes: 0n,
      waitReason: null,
      waitingSince: null,
      notBefore: null,
    })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued')))
    .returning()
  return row ?? null
}

/** Keeps a queued job that does not fit in the queue, skipped by claims until notBefore. */
export async function holdQueuedDownloadJobForStorage(
  db: DbOrTx,
  jobId: string,
  wait: { waitingSince: Date; notBefore: Date },
): Promise<void> {
  const t = cinemaDownloadJobs
  await db
    .update(t)
    .set({ waitReason: 'low_storage', ...wait })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued')))
}

/**
 * Ends a queued job that storage has no room for as unavailable. Its attempts stay as they
 * are, since no copy was at fault.
 */
export async function endQueuedDownloadJobForStorage(
  db: DbOrTx,
  jobId: string,
  end: { error: string; waitingSince: Date },
): Promise<void> {
  const t = cinemaDownloadJobs
  await db
    .update(t)
    .set({
      status: 'unavailable',
      error: end.error,
      waitReason: 'low_storage',
      waitingSince: end.waitingSince,
      notBefore: null,
    })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued')))
}

/**
 * Puts a leased downloading job back in the queue, keeping its candidates and attempts. A
 * preempted Download job can then be claimed again once a slot opens, and one whose next torrent
 * is busy once that torrent is free. Any storage wait ends, since the downloader drops its file.
 * Returns null when the lease is no longer active.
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
 * Adds a granted copy ticket's size to the leased downloading job, so the copy holds room until
 * finish claims it. A ticket asked for twice counts twice, which only holds more room. Returns
 * false when the lease is no longer active.
 */
export async function addLeasedDownloadJobCopyTicketBytes(
  db: DbOrTx,
  lease: DownloadJobLease,
  bytes: bigint,
): Promise<boolean> {
  const t = cinemaDownloadJobs
  const rows = await db
    .update(t)
    .set({ copyTicketBytes: sql`${t.copyTicketBytes} + ${bytes}` })
    .where(
      and(
        eq(t.id, uuid(lease.jobId)),
        eq(t.leaseToken, uuid(lease.leaseToken)),
        eq(t.status, 'downloading'),
      ),
    )
    .returning({ id: t.id })
    .catch(noRowsOnBadUuid)
  return rows.length > 0
}

/**
 * Applies changes to a job by ID. Lock the row first, as FailDownloadJob and the lease sweep do,
 * so no claim or lease holder changes it in between. Returns null when the job is missing.
 */
export async function updateDownloadJob(
  db: DbOrTx,
  jobId: string,
  changes: LeasedDownloadJobChanges,
): Promise<DownloadJobRow | null> {
  const t = cinemaDownloadJobs
  const [row] = await db
    .update(t)
    .set(changes)
    .where(eq(t.id, jobId))
    .returning()
  return row ?? null
}

/**
 * Sets a queued job's priority from the requests left on it, and turns a Play now job back
 * into Download when no Play now request is left. Its candidates are cleared then, so they
 * are chosen again under the Download rules. A job no longer queued is left alone.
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
            targetPreset: null,
            attempts: 0,
            leaseExpirations: 0,
            error: null,
            raceWinner: null,
          }
        : {}),
    })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued')))
}

/**
 * Points a queued job at another audio language. With rankAgain its candidates are cleared, so
 * the candidate worker chooses them for the new language once the title is out. Otherwise it
 * keeps them, and the downloader checks each one for the new language. Lock the job first.
 */
export async function setQueuedDownloadJobAudio(
  db: DbOrTx,
  jobId: string,
  language: string,
  options: { rankAgain: boolean },
): Promise<void> {
  const t = cinemaDownloadJobs
  await db
    .update(t)
    .set({
      audioLanguage: language,
      requestedAudioLanguage: language,
      audioCheck: true,
      ...(options.rankAgain
        ? {
            candidates: null,
            targetPreset: null,
            attempts: 0,
            leaseExpirations: 0,
            error: null,
            raceWinner: null,
            rankFailures: 0,
            nextRankAt: sql`${t.releaseAt}`,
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
  /** Limits it to re-downloads queued for this reason. */
  redownloadReason?: RedownloadReasonValue
}

/**
 * Clears ranked candidates on queued sibling episode jobs whose remaining untried candidates
 * reference any of the failed info hashes, so the next candidate sweep re-ranks them against the
 * updated release history. A re-download instead drops just those candidates and keeps the rest,
 * since the candidate sweep would rank it at the Download preset rather than its file's. Jobs
 * already downloading or finished are left untouched. Returns the IDs of the jobs changed.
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
      kind: t.kind,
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
        input.redownloadReason
          ? eq(t.redownloadReason, input.redownloadReason)
          : undefined,
        isNotNull(t.candidates),
      ),
    )

  const failed = (candidate: StoredCandidate) =>
    candidate.transport === 'bittorrent' &&
    typeof candidate.infoHash === 'string' &&
    hashes.has(candidate.infoHash.toLowerCase())
  const affected = siblings.filter((row) =>
    (row.candidates ?? []).slice(row.attempts).some(failed),
  )
  if (affected.length === 0) {
    return []
  }

  const changed: string[] = []
  const idsToClear = affected
    .filter((row) => row.kind !== 'redownload')
    .map((row) => row.id)
  if (idsToClear.length > 0) {
    const cleared = await db
      .update(t)
      .set({
        candidates: null,
        targetPreset: null,
        attempts: 0,
        leaseExpirations: 0,
        error: null,
        raceWinner: null,
      })
      .where(and(inArray(t.id, idsToClear), eq(t.status, 'queued')))
      .returning({ id: t.id })
    changed.push(...cleared.map((row) => row.id))
  }
  // With none left, the next claim ends the re-download as having no candidates to try.
  for (const row of affected.filter((r) => r.kind === 'redownload')) {
    const candidates = row.candidates!
    const kept = [
      ...candidates.slice(0, row.attempts),
      ...candidates.slice(row.attempts).filter((c) => !failed(c)),
    ]
    const [updated] = await db
      .update(t)
      .set({ candidates: kept })
      .where(and(eq(t.id, row.id), eq(t.status, 'queued')))
      .returning({ id: t.id })
    if (updated) {
      changed.push(updated.id)
    }
  }
  return changed
}
