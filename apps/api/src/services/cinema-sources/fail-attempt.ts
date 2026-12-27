import type { MessageInitShape } from '@bufbuild/protobuf'
import type { AttemptFailedEventSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import type { NewDownloadJobEvent } from '#/data/cinema/download-job-event/types.js'
import { lockTorrentChoice } from '#/data/cinema/download-job/get-fetching-download-jobs.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type {
  DownloadJobRow,
  LeasedDownloadJobChanges,
} from '#/data/cinema/download-job/types.js'
import {
  clearQueuedSiblingCandidates,
  releaseLeasedDownloadJob,
  updateDownloadJob,
} from '#/data/cinema/download-job/update-download-job.js'
import type { ReleaseHistoryTarget } from '#/data/cinema/release-history/types.js'
import { recordReleaseFailure } from '#/data/cinema/release-history/upsert-release-history.js'
import type { DbOrTx } from '#/db/index.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import { INFO_HASH_RE } from '#/lib/addons/constants.js'
import type { AddonPackScope } from '#/lib/addons/index.js'
import { MAX_DOWNLOAD_ATTEMPTS } from '#/routers/cinema-sources/constants.js'

import { getBusyTorrents, waitsForTorrent } from './busy-torrents.js'
import { missingAudioPlan } from './missing-audio.js'

type AttemptFailedDetails = MessageInitShape<typeof AttemptFailedEventSchema>

export interface FailAttemptInput {
  /** The attempt_failed details; the candidate index is filled in from the job. */
  details: Omit<AttemptFailedDetails, 'candidateIndex' | '$typeName'> & {
    error: string
  }
  /** False when the release is not to blame, so release history and siblings are left alone. */
  recordRelease: boolean
  /** Extra changes when the job moves on, such as a fresh lease for a downloader that keeps it. */
  advance?: LeasedDownloadJobChanges
}

export type FailAttemptOutcome =
  | { kind: 'next'; row: DownloadJobRow; candidate: StoredCandidate }
  | { kind: 'requeued' }
  | { kind: 'unavailable' }

/**
 * Fails a job's current candidate: records the failed release, drops it from queued sibling
 * episodes, then moves the job to its next candidate or ends it Unavailable once it has used
 * every attempt. A race that failed before any winner instead falls back to its candidates one
 * at a time. A job that missingAudioPlan gives a fallback language goes back to the queue
 * instead, to have every release ranked again for it. So does a running job whose next candidate
 * is a torrent another job is downloading, to wait for it. FailDownloadJob and the lease sweep
 * both use it. Lock the job first.
 */
export async function failDownloadAttempt(
  tx: DbOrTx,
  job: DownloadJobRow,
  input: FailAttemptInput,
): Promise<FailAttemptOutcome> {
  const failed: NewDownloadJobEvent = {
    jobId: job.id,
    kind: 'attempt_failed',
    details: { ...input.details, candidateIndex: job.attempts },
  }
  // An empty race is often a local fault, such as a VPN drop or a full temp disk, and no raced
  // release can be blamed. So nothing is recorded, no attempt is used, and the job tries the
  // same candidates one at a time. Marking the race won by the current candidate keeps a later
  // claim from racing again.
  if (isRelayMode(job.mode) && job.raceWinner === null) {
    const advance = { ...input.advance, raceWinner: job.attempts }
    return moveToCandidate(tx, job, { ...input, advance }, failed, job.attempts)
  }
  if (input.recordRelease) {
    await recordFailedReleases(tx, job)
  }
  return moveToCandidate(tx, job, input, failed, job.attempts + 1)
}

// Moves the job to the candidate at attempts. Past the attempt limit or the candidate list, it
// queues it again when missingAudioPlan gives a fallback language, and otherwise ends it
// Unavailable.
async function moveToCandidate(
  tx: DbOrTx,
  job: DownloadJobRow,
  input: FailAttemptInput,
  failed: NewDownloadJobEvent,
  attempts: number,
): Promise<FailAttemptOutcome> {
  const candidate = job.candidates?.[attempts]
  if (attempts < MAX_DOWNLOAD_ATTEMPTS && candidate) {
    return startCandidate(tx, job, input, failed, attempts, candidate)
  }
  const plan = await missingAudioPlan(tx, job, input.details.kind)
  if (plan?.kind === 'fall_back') {
    // The lease sweep has already put its jobs back in the queue, so they hold no lease.
    if (job.leaseToken !== null) {
      await releaseLeasedDownloadJob(tx, {
        jobId: job.id,
        leaseToken: job.leaseToken,
      })
    }
    // Without candidates, the candidate worker asks every source again.
    await updateDownloadJob(tx, job.id, {
      candidates: null,
      targetPreset: null,
      attempts: 0,
      leaseExpirations: 0,
      error: null,
      raceWinner: null,
      audioLanguage: plan.audioLanguage,
      audioCheck: plan.audioCheck,
    })
    await createDownloadJobEvents(tx, [failed])
    return { kind: 'requeued' }
  }
  const error = plan?.error ?? input.details.error
  await updateDownloadJob(tx, job.id, {
    status: 'unavailable',
    attempts,
    error,
  })
  await createDownloadJobEvents(tx, [
    failed,
    { jobId: job.id, kind: 'unavailable', details: { error } },
  ])
  return { kind: 'unavailable' }
}

async function startCandidate(
  tx: DbOrTx,
  job: DownloadJobRow,
  input: FailAttemptInput,
  failed: NewDownloadJobEvent,
  attempts: number,
  candidate: StoredCandidate,
): Promise<FailAttemptOutcome> {
  const { error } = input.details
  const row = await updateDownloadJob(tx, job.id, {
    attempts,
    leaseExpirations: 0,
    error,
    downloadedBytes: 0n,
    totalBytes: null,
    // The failed candidate's copy uploads are removed, so they stop holding room.
    copyTicketBytes: 0n,
    // The next candidate's file is not on disk yet, so viewers see Preparing again.
    servingStartedAt: null,
    stalledAt: null,
    downloaderStep: null,
    ...input.advance,
  })
  // A queued job is checked when it is claimed instead.
  if (row!.status === 'downloading') {
    await lockTorrentChoice(tx)
    if (waitsForTorrent(row!, await getBusyTorrents(tx, job.id))) {
      await releaseLeasedDownloadJob(tx, {
        jobId: job.id,
        leaseToken: row!.leaseToken!,
      })
      await createDownloadJobEvents(tx, [failed])
      return { kind: 'requeued' }
    }
  }
  await createDownloadJobEvents(tx, [
    failed,
    {
      jobId: job.id,
      kind: 'attempt_started',
      details: { candidateIndex: attempts },
    },
  ])
  return { kind: 'next', row: row!, candidate }
}

/** The release history key for a job's title; multi-season packs cover every season of the show. */
export function releaseHistoryTarget(
  job: DownloadJobRow,
  packScope: AddonPackScope | null,
): ReleaseHistoryTarget {
  if (job.tmdbMovieId !== null) {
    return { kind: 'movie', tmdbMovieId: job.tmdbMovieId }
  }
  return {
    kind: 'series',
    tmdbSeriesId: job.tmdbSeriesId!,
    seasonNumber: packScope === 'series' ? null : job.seasonNumber,
  }
}

export function isTorrentCandidate(
  candidate: StoredCandidate | undefined,
): candidate is StoredCandidate & { infoHash: string } {
  return (
    candidate !== undefined &&
    candidate.transport === 'bittorrent' &&
    typeof candidate.infoHash === 'string' &&
    INFO_HASH_RE.test(candidate.infoHash)
  )
}

// Records the failed torrents in release history, then clears queued sibling episodes that
// still plan to try them, so the sweep ranks them again against the new history.
async function recordFailedReleases(
  tx: DbOrTx,
  job: DownloadJobRow,
): Promise<void> {
  const failedCandidates = (job.candidates ?? []).slice(
    job.attempts,
    job.attempts + 1,
  )

  const seasonHashes: string[] = []
  const seriesHashes: string[] = []
  for (const candidate of failedCandidates) {
    if (!isTorrentCandidate(candidate)) {
      continue
    }
    const packScope = candidate.packScope ?? null
    await recordReleaseFailure(tx, {
      target: releaseHistoryTarget(job, packScope),
      infoHash: candidate.infoHash,
      sourceId: candidate.sourceId,
      trackers: candidate.trackers,
      packScope,
      releaseType: candidate.releaseType ?? null,
      releaseGroup: candidate.releaseGroup ?? null,
      bingeGroup: candidate.bingeGroup ?? null,
    })
    if (packScope === 'series') {
      seriesHashes.push(candidate.infoHash)
    } else {
      seasonHashes.push(candidate.infoHash)
    }
  }

  if (job.tmdbSeriesId === null || job.seasonNumber === null) {
    return
  }
  const siblings = [
    { seasonNumber: null, failedInfoHashes: seriesHashes },
    { seasonNumber: job.seasonNumber, failedInfoHashes: seasonHashes },
  ]
  for (const { seasonNumber, failedInfoHashes } of siblings) {
    if (failedInfoHashes.length > 0) {
      await clearQueuedSiblingCandidates(tx, {
        tmdbSeriesId: job.tmdbSeriesId,
        seasonNumber,
        failedInfoHashes,
        excludeJobId: job.id,
      })
    }
  }
}
