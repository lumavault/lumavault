import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CandidateOutcome,
  RequestMode,
  CandidateDropReason as WireDropReason,
  type CandidateVerdictSchema,
  type RankedEventSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import { downloadJobTarget } from '#/data/cinema/download-job/get-download-job.js'
import { getUnrankedDownloadJobs } from '#/data/cinema/download-job/get-unranked-download-job.js'
import type {
  DownloadJobRow,
  RequestModeValue,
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
  type CandidateDropReason,
  type CandidateRanking,
  type RankedCandidate,
} from '#/lib/addons/index.js'
import { candidateToWire } from '#/routers/cinema-sources/convert.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  candidateContextFor,
  fetchSourceStreams,
  loadQualitySettings,
  presetForMode,
  RESOLUTION_HEIGHTS,
  tmdbClientFor,
} from '#/services/cinema-sources/index.js'

import {
  CANDIDATE_BATCH_SIZE,
  NO_ACCEPTABLE_CANDIDATE_REASON,
  NO_LOOKUP_REASON,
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

type RankedEventInit = MessageInitShape<typeof RankedEventSchema>

const MODE_TO_WIRE: Record<RequestModeValue, RequestMode> = {
  when_ready: RequestMode.WHEN_READY,
  asap: RequestMode.ASAP,
  wait_for_quality: RequestMode.WAIT_FOR_QUALITY,
}

// The wire list names the two Play now floor rules as one reason.
const DROP_REASON_TO_WIRE: Record<CandidateDropReason, WireDropReason> = {
  wrong_title: WireDropReason.WRONG_TITLE,
  stereo_3d: WireDropReason.THREE_D,
  upscaled: WireDropReason.UPSCALED,
  release_type: WireDropReason.RELEASE_TYPE,
  language: WireDropReason.LANGUAGE,
  not_torrent: WireDropReason.NOT_TORRENT,
  few_seeders: WireDropReason.TOO_FEW_SEEDERS,
  unknown_size: WireDropReason.UNKNOWN_SIZE,
  needs_reencode: WireDropReason.NEEDS_REENCODING,
  low_bitrate: WireDropReason.BELOW_PLAY_NOW_FLOOR,
  low_resolution: WireDropReason.BELOW_PLAY_NOW_FLOOR,
}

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
      requeued.map((job) => ({ jobId: job.id, kind: 'requeued', details: {} })),
    )
    return requeued.length
  })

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
  // With no source enabled, or every source down, try again on the next pass.
  const answered = results.filter((r) => r.error === null)
  if (answered.length === 0) {
    return 'waiting'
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
      mode: MODE_TO_WIRE[job.mode],
      sourceErrors,
    })
  }

  const settings = await loadQualitySettings(ctx.db)
  const context = await candidateContextFor(tmdbClientFor(ctx), target, {
    preset: presetForMode(job.mode, settings),
    // Wait for quality watches from the relay, so it prefers candidates the relay can serve.
    relayFirst: job.mode === 'wait_for_quality',
  })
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
    mode: MODE_TO_WIRE[job.mode],
    candidates: ranking.candidates.map((r) => ({
      candidate: candidateToWire(sourceOf.get(r.candidate)!, r.candidate),
      verdict: verdictToWire(r, ranking.usedFallback),
    })),
    fallbackUsed: ranking.usedFallback,
    sourceErrors,
  }
}

// Wire ranks count from 0, the picker's from 1.
function verdictToWire(
  r: RankedCandidate,
  usedFallback: boolean,
): MessageInitShape<typeof CandidateVerdictSchema> {
  const v = r.verdict
  switch (v.kind) {
    case 'stored':
      return {
        outcome: usedFallback
          ? CandidateOutcome.KEPT_BY_FALLBACK
          : CandidateOutcome.KEPT,
        rank: v.rank - 1,
      }
    case 'not_stored':
      return { outcome: CandidateOutcome.NOT_STORED, rank: v.rank - 1 }
    case 'dropped':
      return {
        outcome: CandidateOutcome.DROPPED,
        dropReason: DROP_REASON_TO_WIRE[v.reason],
      }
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
