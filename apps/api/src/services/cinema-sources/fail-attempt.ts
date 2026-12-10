import type { MessageInitShape } from '@bufbuild/protobuf'
import type { AttemptFailedEventSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import type { NewDownloadJobEvent } from '#/data/cinema/download-job-event/types.js'
import { isRelayMode } from '#/data/cinema/download-job/modes.js'
import type {
  DownloadJobRow,
  LeasedDownloadJobChanges,
} from '#/data/cinema/download-job/types.js'
import {
  clearQueuedSiblingCandidates,
  updateDownloadJob,
} from '#/data/cinema/download-job/update-download-job.js'
import type { ReleaseHistoryTarget } from '#/data/cinema/release-history/types.js'
import { recordReleaseFailure } from '#/data/cinema/release-history/upsert-release-history.js'
import type { DbOrTx } from '#/db/index.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import { INFO_HASH_RE } from '#/lib/addons/constants.js'
import type { AddonPackScope } from '#/lib/addons/index.js'
import {
  MAX_DOWNLOAD_ATTEMPTS,
  RACE_CANDIDATE_COUNT,
} from '#/routers/cinema-sources/constants.js'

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
  | { kind: 'unavailable' }

/**
 * Fails a job's current candidate: records the failed release, drops it from queued sibling
 * episodes, then moves the job to its next candidate or ends it Unavailable once it has used
 * every attempt. FailDownloadJob and the lease sweep both use it. Lock the job first.
 */
export async function failDownloadAttempt(
  tx: DbOrTx,
  job: DownloadJobRow,
  input: FailAttemptInput,
): Promise<FailAttemptOutcome> {
  const { error } = input.details
  // A race that failed before any winner means none of its candidates moved bytes.
  const raceLost = isRelayMode(job.mode) && job.raceWinner === null
  if (input.recordRelease) {
    await recordFailedReleases(tx, job, raceLost)
  }

  const attempts = job.attempts + 1
  const candidate = job.candidates?.[attempts]
  const failed: NewDownloadJobEvent = {
    jobId: job.id,
    kind: 'attempt_failed',
    details: { ...input.details, candidateIndex: job.attempts },
  }
  if (raceLost || attempts >= MAX_DOWNLOAD_ATTEMPTS || !candidate) {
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
  const row = await updateDownloadJob(tx, job.id, {
    attempts,
    leaseExpirations: 0,
    error,
    downloadedBytes: 0n,
    totalBytes: null,
    // The next candidate's file is not on disk yet, so viewers see Preparing again.
    servingFormat: null,
    servingStartedAt: null,
    stalledAt: null,
    downloaderStep: null,
    ...input.advance,
  })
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
  raceLost: boolean,
): Promise<void> {
  // A lost race tried every raced candidate at once; otherwise only the current one failed.
  const failedCandidates = (job.candidates ?? []).slice(
    job.attempts,
    job.attempts + (raceLost ? RACE_CANDIDATE_COUNT : 1),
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
