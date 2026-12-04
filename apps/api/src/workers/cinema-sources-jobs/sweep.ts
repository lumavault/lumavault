import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import { getUnrankedDownloadJobs } from '#/data/cinema/download-job/get-unranked-download-job.js'
import type {
  DownloadJobRow,
  DownloadTarget,
} from '#/data/cinema/download-job/types.js'
import { requeueExpiredDownloadJobs } from '#/data/cinema/download-job/update-expired-download-job.js'
import {
  markDownloadJobUnavailable,
  setDownloadJobCandidates,
} from '#/data/cinema/download-job/update-unranked-download-job.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import {
  rankCandidates,
  type AddonCandidate,
  type CandidateContext,
} from '#/lib/addons/index.js'
import type { TmdbClient } from '#/lib/tmdb/index.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  fetchSourceStreams,
  RESOLUTION_HEIGHTS,
  tmdbClientFor,
} from '#/services/cinema-sources/index.js'

import {
  CANDIDATE_BATCH_SIZE,
  NO_ACCEPTABLE_CANDIDATE_REASON,
  NO_LOOKUP_REASON,
  STORED_CANDIDATE_COUNT,
  WHEN_READY_PRESET,
} from './constants.js'

export interface CandidateSweepSummary {
  /** Downloading jobs whose lease expired, put back in the queue. */
  requeued: number
  /** Queued jobs that got a ranked candidate list. */
  ranked: number
  /** Queued jobs that ended Unavailable. */
  unavailable: number
  /** Queued jobs left for the next pass because no source answered. */
  waiting: number
  /** Queued jobs left for the next pass after an error, such as a TMDB failure. */
  failed: number
}

export interface CandidateSweepOptions {
  batchSize?: number
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

type JobOutcome = 'ranked' | 'unavailable' | 'waiting' | 'unchanged'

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

  const requeued = await requeueExpiredDownloadJobs(ctx.db, now())
  summary.requeued = requeued.length

  const jobs = await getUnrankedDownloadJobs(
    ctx.db,
    options.batchSize ?? CANDIDATE_BATCH_SIZE,
  )
  for (const job of jobs) {
    if (options.shouldStop?.()) {
      break
    }
    try {
      const outcome = await chooseCandidatesForJob(ctx, job)
      if (outcome !== 'unchanged') {
        summary[outcome] += 1
      }
    } catch (err) {
      options.onError?.(err)
      summary.failed += 1
    }
  }
  return summary
}

/**
 * Asks every enabled source for one queued job and stores its ranked candidates, or ends it
 * Unavailable. The sweep runs it for each queued job, and RequestTitle runs it at once for a
 * new Play now job. Running it twice for one job is safe: only the first result is stored.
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
  // With no source enabled, or every source down, try again on the next pass.
  const answered = results.filter((r) => r.error === null)
  if (answered.length === 0) {
    return 'waiting'
  }

  const sourceOf = new Map<AddonCandidate, SourceRow>()
  for (const r of answered) {
    for (const candidate of r.candidates) {
      sourceOf.set(candidate, r.source)
    }
  }
  if (sourceOf.size === 0) {
    return endUnavailable(ctx, job, NO_ACCEPTABLE_CANDIDATE_REASON)
  }

  const context = await candidateContextFor(tmdbClientFor(ctx), job, target)
  const offered = [...sourceOf.keys()]
  let ranked = rankCandidates(offered, context)
  // With nothing watchable, a Play now job still downloads the When ready pick, and the viewer
  // waits for the stored file instead.
  if (ranked.length === 0 && context.preset === 'play_now') {
    ranked = rankCandidates(offered, {
      ...context,
      preset: WHEN_READY_PRESET,
    })
  }
  ranked = ranked.slice(0, STORED_CANDIDATE_COUNT)
  if (ranked.length === 0) {
    return endUnavailable(ctx, job, NO_ACCEPTABLE_CANDIDATE_REASON)
  }

  const stored = ranked.map((c) => toStoredCandidate(sourceOf.get(c)!, c))
  const row = await setDownloadJobCandidates(ctx.db, job.id, stored)
  return row ? 'ranked' : 'unchanged'
}

async function endUnavailable(
  ctx: ModuleContext,
  job: DownloadJobRow,
  reason: string,
): Promise<JobOutcome> {
  const row = await markDownloadJobUnavailable(ctx.db, job.id, reason)
  return row ? 'unavailable' : 'unchanged'
}

// The ranking inputs for a job. Only Play now needs the release year and runtime, for the
// watchable floor, so When ready jobs skip those TMDB calls.
async function candidateContextFor(
  tmdb: TmdbClient,
  job: DownloadJobRow,
  target: DownloadTarget,
): Promise<CandidateContext> {
  const [originalLanguage, details] = await Promise.all([
    originalLanguageOf(tmdb, target),
    job.mode === 'asap' ? releaseDetailsOf(tmdb, target) : null,
  ])
  return {
    // Wait for quality ranks like When ready until D.4 gives it its own preset and relay order.
    preset: job.mode === 'asap' ? 'play_now' : WHEN_READY_PRESET,
    relayFirst: false,
    originalLanguage,
    releaseYear: details?.releaseYear ?? null,
    runtimeMinutes: details?.runtimeMinutes ?? null,
  }
}

// A movie's release year and runtime, or an episode's air year and runtime.
async function releaseDetailsOf(
  tmdb: TmdbClient,
  target: DownloadTarget,
): Promise<{ releaseYear: number | null; runtimeMinutes: number | null }> {
  if (target.kind === 'movie') {
    const movie = await tmdb.getMovie(target.tmdbMovieId)
    return {
      releaseYear: movie?.releaseYear ?? null,
      runtimeMinutes: movie?.runtimeMinutes ?? null,
    }
  }
  const season = await tmdb.getSeason(target.tmdbSeriesId, target.seasonNumber)
  const episode = season?.episodes.find(
    (e) => e.episodeNumber === target.episodeNumber,
  )
  return {
    releaseYear: episode?.airDate ? Number(episode.airDate.slice(0, 4)) : null,
    runtimeMinutes: episode?.runtimeMinutes ?? null,
  }
}

function originalLanguageOf(
  tmdb: TmdbClient,
  target: DownloadTarget,
): Promise<string | null> {
  return target.kind === 'movie'
    ? tmdb.getMovieOriginalLanguage(target.tmdbMovieId)
    : tmdb.getSeriesOriginalLanguage(target.tmdbSeriesId)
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
