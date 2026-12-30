import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  DownloadFailureKind,
  type RankedEventSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import { getUnrankedDownloadJobs } from '#/data/cinema/download-job/get-unranked-download-job.js'
import {
  isFreshRelease,
  isWaitingForRelease,
  releaseTimeForAirDate,
  wasQueuedBeforeRelease,
} from '#/data/cinema/download-job/release.js'
import type {
  DownloadJobRow,
  DownloadTarget,
} from '#/data/cinema/download-job/types.js'
import { setDownloadJobLastChecked } from '#/data/cinema/download-job/update-download-job-check.js'
import { requeueExpiredDownloadJobs } from '#/data/cinema/download-job/update-expired-download-job.js'
import {
  deferDownloadJobRanking,
  markDownloadJobUnavailable,
  retryDownloadJobRanking,
  setDownloadJobCandidates,
  setDownloadJobRelease,
} from '#/data/cinema/download-job/update-unranked-download-job.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import {
  rankCandidates,
  STORED_CANDIDATE_COUNT,
  type AddonCandidate,
  type CandidateRanking,
} from '#/lib/addons/index.js'
import { nextTryAfterFailure } from '#/lib/retry.js'
import type { TmdbEpisodeDetails } from '#/lib/tmdb/index.js'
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
  tmdbClientFor,
  toStoredCandidate,
} from '#/services/cinema-sources/index.js'

import {
  CANDIDATE_BATCH_SIZE,
  EPISODE_GONE_REASON,
  NO_ACCEPTABLE_CANDIDATE_REASON,
  NO_AIR_DATE_RECHECK_MS,
  NO_LOOKUP_REASON,
} from './constants.js'
import {
  failedBefore,
  freshReleaseRetry,
  isHoldingOut,
  meetsHold,
} from './fresh-release.js'

export interface CandidateSweepSummary {
  /** Downloading jobs whose lease expired, put back in the queue or failed after too many. */
  requeued: number
  /** Queued jobs that got a ranked candidate list. */
  ranked: number
  /** Queued jobs that ended Unavailable. */
  unavailable: number
  /**
   * Queued jobs left for a later pass because no source is enabled, none answered, TMDB moved
   * the episode's air date later or gave it none, or a fresh episode has no copy it takes yet.
   */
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
      outcome = await chooseCandidatesForJob(ctx, job, now())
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
// keep the jobs behind them from being ranked. A fresh episode keeps to its own schedule.
async function backOffRanking(
  ctx: ModuleContext,
  job: DownloadJobRow,
  now: Date,
): Promise<void> {
  const rankFailures = job.rankFailures + 1
  await deferDownloadJobRanking(
    ctx.db,
    job.id,
    isFreshRelease(job, now)
      ? freshReleaseRetry(job, now)
      : { rankFailures, nextRankAt: nextTryAfterFailure(rankFailures, now) },
  )
}

/**
 * Asks every enabled source for one queued job and stores its ranked candidates, or ends it
 * Unavailable. The sweep runs it for each queued job, and RequestTitle runs it at once for a
 * new Play now job. Running it twice for one job is safe: only the first
 * result for the job's current mode and audio language is stored. A job waiting for its release is left alone,
 * and one queued before its release first checks TMDB in case the air date moved. A moved date
 * is saved, and the job waits again if it is still ahead. An episode that lost its date is
 * checked again a day later, and one TMDB no longer lists ends Unavailable. A fresh episode's
 * Download job (see isFreshRelease) that stores nothing is ranked again later instead of ending
 * Unavailable, and for 12 hours from the first offer it stores only copies at 1080p or better.
 * Each time sources are asked, the job's last-checked time is saved.
 */
export async function chooseCandidatesForJob(
  ctx: ModuleContext,
  queued: DownloadJobRow,
  now = new Date(),
): Promise<JobOutcome> {
  if (isWaitingForRelease(queued, now)) {
    return 'unchanged'
  }
  const target = downloadJobTarget(queued)
  let job = queued
  // Read from TMDB at most once a pass.
  let episode: TmdbEpisodeDetails | null = null
  if (target.kind === 'episode' && wasQueuedBeforeRelease(job)) {
    episode = await currentEpisode(ctx, target)
    if (!episode) {
      return endUnavailable(ctx, job, EPISODE_GONE_REASON)
    }
    const releaseAt = releaseTimeForAirDate(episode.airDate)
    if (releaseAt === null) {
      const row = await deferDownloadJobRanking(ctx.db, job.id, {
        rankFailures: job.rankFailures,
        nextRankAt: new Date(now.getTime() + NO_AIR_DATE_RECHECK_MS),
      })
      return row ? 'waiting' : 'unchanged'
    }
    if (releaseAt.getTime() !== job.releaseAt?.getTime()) {
      const row = await setDownloadJobRelease(ctx.db, job.id, releaseAt)
      if (!row) {
        return 'unchanged'
      }
      if (isWaitingForRelease(row, now)) {
        return 'waiting'
      }
      job = row
    }
  }
  const results = await fetchSourceStreams(ctx, target)
  if (results === null) {
    return endUnavailable(ctx, job, NO_LOOKUP_REASON)
  }
  if (results.length === 0) {
    return 'waiting'
  }
  await setDownloadJobLastChecked(ctx.db, job.id, now)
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
    return storeNothing(ctx, job, now, {
      mode: requestModeToWire(job.mode),
      sourceErrors,
    })
  }
  // An offer for another title is no copy of this one, so it does not start the 1080p hold.
  const offered = [...sourceOf.keys()].some((c) => c.titleMatch)
  const firstOfferedAt = job.firstOfferedAt ?? (offered ? now : null)
  job = { ...job, firstOfferedAt }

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
  // A fresh episode skips releases that already failed and, during the hold, copies below
  // 1080p. It looks past the top ranked copies, since the ones it keeps may rank below those.
  // Ranking skips size bands for Download, so the hold reads the runtime itself.
  const fresh = isFreshRelease(job, now)
  const holding = target.kind === 'episode' && fresh && isHoldingOut(job, now)
  const holdRuntime = holding
    ? ((episode ?? (await currentEpisode(ctx, target)))?.runtimeMinutes ?? null)
    : null
  const stored = ranking.candidates
    .filter((r) =>
      fresh
        ? r.verdict.kind !== 'dropped' &&
          !failedBefore(r.candidate, context) &&
          (!holding || meetsHold(r.candidate, holdRuntime))
        : r.verdict.kind === 'stored',
    )
    .slice(0, STORED_CANDIDATE_COUNT)
    .map((r) => toStoredCandidate(sourceOf.get(r.candidate)!, r.candidate))
  if (stored.length === 0) {
    return storeNothing(ctx, job, now, ranked, context.preset)
  }

  return ctx.db.transaction(async (tx) => {
    const row = await setDownloadJobCandidates(tx, job.id, job, {
      candidates: stored,
      targetPreset: context.preset,
      originalLanguage: context.originalLanguage,
      firstOfferedAt,
    })
    if (!row) {
      return 'unchanged'
    }
    await createDownloadJobEvents(tx, [
      { jobId: job.id, kind: 'ranked', details: ranked },
    ])
    return 'ranked'
  })
}

// The episode as TMDB lists it now, or null when TMDB no longer has it.
async function currentEpisode(
  ctx: ModuleContext,
  target: Extract<DownloadTarget, { kind: 'episode' }>,
): Promise<TmdbEpisodeDetails | null> {
  const season = await tmdbClientFor(ctx).getSeason(
    target.tmdbSeriesId,
    target.seasonNumber,
  )
  return (
    season?.episodes.find((e) => e.episodeNumber === target.episodeNumber) ??
    null
  )
}

// A fresh episode tries again later, and any other job ends Unavailable. Either way the ranking
// is recorded, so the log shows why each offer was dropped.
async function storeNothing(
  ctx: ModuleContext,
  job: DownloadJobRow,
  now: Date,
  ranked: RankedEventInit,
  targetPreset?: DownloadJobRow['targetPreset'],
): Promise<JobOutcome> {
  if (!isFreshRelease(job, now)) {
    return endUnavailable(
      ctx,
      job,
      NO_ACCEPTABLE_CANDIDATE_REASON,
      ranked,
      targetPreset,
    )
  }
  const retry = freshReleaseRetry(job, now)
  return ctx.db.transaction(async (tx) => {
    const row = await retryDownloadJobRanking(tx, job.id, job, {
      ...retry,
      targetPreset,
      firstOfferedAt: job.firstOfferedAt,
    })
    if (!row) {
      return 'unchanged'
    }
    await createDownloadJobEvents(tx, [
      { jobId: job.id, kind: 'ranked', details: ranked },
    ])
    return 'waiting'
  })
}

async function endUnavailable(
  ctx: ModuleContext,
  job: DownloadJobRow,
  reason: string,
  ranked?: RankedEventInit,
  targetPreset?: DownloadJobRow['targetPreset'],
): Promise<JobOutcome> {
  return ctx.db.transaction(async (tx) => {
    const row = await markDownloadJobUnavailable(
      tx,
      job.id,
      job,
      reason,
      targetPreset,
    )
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
