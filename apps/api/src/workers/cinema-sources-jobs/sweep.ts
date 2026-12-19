import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  DownloadFailureKind,
  type RankedEventSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import { getUnrankedDownloadJobs } from '#/data/cinema/download-job/get-unranked-download-job.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import { requeueExpiredDownloadJobs } from '#/data/cinema/download-job/update-expired-download-job.js'
import {
  deferDownloadJobRanking,
  markDownloadJobUnavailable,
  setDownloadJobCandidates,
} from '#/data/cinema/download-job/update-unranked-download-job.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import {
  rankCandidates,
  type AddonCandidate,
  type CandidateRanking,
} from '#/lib/addons/index.js'
import { nextTryAfterFailure } from '#/lib/retry.js'
import {
  LEASE_EXPIRED_ERROR,
  MAX_LEASE_EXPIRATIONS,
} from '#/routers/cinema-sources/constants.js'
import {
  rankingToWire,
  requestModeToWire,
} from '#/routers/cinema-sources/convert.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  candidateContextFor,
  failDownloadAttempt,
  fetchSourceStreams,
  loadQualitySettings,
  rankingRulesFor,
  RESOLUTION_HEIGHTS,
  tmdbClientFor,
} from '#/services/cinema-sources/index.js'

import {
  CANDIDATE_BATCH_SIZE,
  NO_ACCEPTABLE_CANDIDATE_REASON,
  NO_LOOKUP_REASON,
} from './constants.js'

export interface CandidateSweepSummary {
  /** Downloading jobs whose lease expired, put back in the queue or failed after too many. */
  requeued: number
  /** Queued jobs that got a ranked candidate list. */
  ranked: number
  /** Queued jobs that ended Unavailable. */
  unavailable: number
  /** Queued jobs left for a later pass because no source is enabled or none answered. */
  waiting: number
  /** Queued jobs left for a later pass after an error, such as a TMDB failure. */
  failed: number
}

export interface CandidateSweepOptions {
  batchSize?: number
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

// Unanswered means every enabled source failed, so the job backs off; waiting means none is
// enabled, so the job is ranked as soon as one is.
type JobOutcome =
  'ranked' | 'unavailable' | 'waiting' | 'unanswered' | 'unchanged'

type RankedEventInit = MessageInitShape<typeof RankedEventSchema>

/** Runs one pass: requeue expired leases, then rank a batch of queued jobs. */
export async function chooseCandidatesForQueuedJobs(
  ctx: ModuleContext,
  options: CandidateSweepOptions = {},
): Promise<CandidateSweepSummary> {
  const now = options.now ?? (() => new Date())
  const summary: CandidateSweepSummary = {
    requeued: 0,
    ranked: 0,
    unavailable: 0,
    waiting: 0,
    failed: 0,
  }

  summary.requeued = await ctx.db.transaction(async (tx) => {
    const requeued = await requeueExpiredDownloadJobs(tx, now())
    await createDownloadJobEvents(
      tx,
      requeued.map((job) => ({
        jobId: job.id,
        kind: 'requeued',
        details: {
          leaseExpirations: job.leaseExpirations,
          maxLeaseExpirations: MAX_LEASE_EXPIRATIONS,
        },
      })),
    )
    // A candidate whose lease keeps expiring likely crashes the downloader, so fail it rather
    // than hand it out forever.
    for (const job of requeued) {
      if (job.leaseExpirations >= MAX_LEASE_EXPIRATIONS) {
        await failDownloadAttempt(tx, job, {
          details: {
            error: LEASE_EXPIRED_ERROR,
            kind: DownloadFailureKind.RELEASE,
          },
          recordRelease: true,
        })
      }
    }
    return requeued.length
  })

  const jobs = await getUnrankedDownloadJobs(ctx.db, {
    limit: options.batchSize ?? CANDIDATE_BATCH_SIZE,
    now: now(),
  })
  for (const job of jobs) {
    if (options.shouldStop?.()) {
      break
    }
    let outcome: JobOutcome | 'failed'
    try {
      outcome = await chooseCandidatesForJob(ctx, job)
    } catch (err) {
      options.onError?.(err)
      outcome = 'failed'
    }
    if (outcome === 'unanswered' || outcome === 'failed') {
      await backOffRanking(ctx, job, now()).catch((err: unknown) =>
        options.onError?.(err),
      )
    }
    if (outcome === 'unanswered') {
      summary.waiting += 1
    } else if (outcome !== 'unchanged') {
      summary[outcome] += 1
    }
  }
  return summary
}

// Each failed pass doubles the job's wait, so a few broken titles cannot fill every batch and
// keep the jobs behind them from being ranked.
async function backOffRanking(
  ctx: ModuleContext,
  job: DownloadJobRow,
  now: Date,
): Promise<void> {
  const rankFailures = job.rankFailures + 1
  await deferDownloadJobRanking(ctx.db, job.id, {
    rankFailures,
    nextRankAt: nextTryAfterFailure(rankFailures, now),
  })
}

/**
 * Asks every enabled source for one queued job and stores its ranked candidates, or ends it
 * Unavailable. The sweep runs it for each queued job, and RequestTitle runs it at once for a
 * new Play now or Wait for quality job. Running it twice for one job is safe: only the first
 * result for the job's current mode is stored.
 */
export async function chooseCandidatesForJob(
  ctx: ModuleContext,
  job: DownloadJobRow,
): Promise<JobOutcome> {
  const target = downloadJobTarget(job)
  const results = await fetchSourceStreams(ctx, target)
  if (results === null) {
    return endUnavailable(ctx, job, NO_LOOKUP_REASON)
  }
  if (results.length === 0) {
    return 'waiting'
  }
  const answered = results.filter((r) => r.error === null)
  if (answered.length === 0) {
    return 'unanswered'
  }
  const sourceErrors = results.flatMap((r) =>
    r.error === null
      ? []
      : [{ sourceId: r.source.id, sourceName: r.source.name, error: r.error }],
  )

  const sourceOf = new Map<AddonCandidate, SourceRow>()
  for (const r of answered) {
    for (const candidate of r.candidates) {
      sourceOf.set(candidate, r.source)
    }
  }
  if (sourceOf.size === 0) {
    return endUnavailable(ctx, job, NO_ACCEPTABLE_CANDIDATE_REASON, {
      mode: requestModeToWire(job.mode),
      sourceErrors,
    })
  }

  const settings = await loadQualitySettings(ctx.db)
  const context = await candidateContextFor(
    ctx.db,
    tmdbClientFor(ctx),
    target,
    rankingRulesFor(job.mode, settings),
    job,
  )
  const ranking = rankCandidates([...sourceOf.keys()], context)
  const ranked = rankedEvent(job, ranking, sourceOf, sourceErrors)
  const stored = ranking.candidates
    .filter((r) => r.verdict.kind === 'stored')
    .map((r) => toStoredCandidate(sourceOf.get(r.candidate)!, r.candidate))
  if (stored.length === 0) {
    return endUnavailable(ctx, job, NO_ACCEPTABLE_CANDIDATE_REASON, ranked)
  }

  return ctx.db.transaction(async (tx) => {
    const row = await setDownloadJobCandidates(
      tx,
      job.id,
      job.mode,
      stored,
      context.originalLanguage,
    )
    if (!row) {
      return 'unchanged'
    }
    await createDownloadJobEvents(tx, [
      { jobId: job.id, kind: 'ranked', details: ranked },
    ])
    return 'ranked'
  })
}

// Ranking that kept nothing is still recorded, so the log shows why each offer was dropped.
async function endUnavailable(
  ctx: ModuleContext,
  job: DownloadJobRow,
  reason: string,
  ranked?: RankedEventInit,
): Promise<JobOutcome> {
  return ctx.db.transaction(async (tx) => {
    const row = await markDownloadJobUnavailable(tx, job.id, reason)
    if (!row) {
      return 'unchanged'
    }
    if (ranked) {
      await createDownloadJobEvents(tx, [
        { jobId: job.id, kind: 'ranked', details: ranked },
      ])
    }
    return 'unavailable'
  })
}

function rankedEvent(
  job: DownloadJobRow,
  ranking: CandidateRanking,
  sourceOf: Map<AddonCandidate, SourceRow>,
  sourceErrors: RankedEventInit['sourceErrors'],
): RankedEventInit {
  return {
    mode: requestModeToWire(job.mode),
    candidates: rankingToWire(ranking, sourceOf),
    fallbackUsed: ranking.usedFallback,
    sourceErrors,
  }
}

/** The stored form of a ranked candidate, as a job keeps it. */
export function toStoredCandidate(
  source: SourceRow,
  candidate: AddonCandidate,
): StoredCandidate {
  const base = {
    sourceId: source.id,
    sourceName: source.name,
    streamTitle: candidate.label,
    resolutionHeight: candidate.resolution
      ? RESOLUTION_HEIGHTS[candidate.resolution]
      : undefined,
    sizeBytes: candidate.sizeBytes ?? undefined,
    seeders: candidate.seeders ?? undefined,
    packScope: candidate.packScope ?? undefined,
    releaseType: candidate.releaseType ?? undefined,
    releaseGroup: candidate.releaseGroup ?? undefined,
    bingeGroup: candidate.bingeGroup ?? undefined,
  }
  const link = candidate.source
  if (link.kind === 'url') {
    return { ...base, transport: 'https', httpsUrl: link.url }
  }
  return {
    ...base,
    transport: 'bittorrent',
    infoHash: link.infoHash,
    fileIndex: link.fileIndex ?? undefined,
    trackers: link.trackers,
  }
}
