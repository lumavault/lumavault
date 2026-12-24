import { getActiveDownloadJobShows } from '#/data/cinema/download-job/get-download-job.js'
import { getRedownloadableMediaFiles } from '#/data/cinema/media-file/get-redownloadable-media-file.js'
import type { RedownloadableMediaFile } from '#/data/cinema/media-file/types.js'
import {
  failStrandedBackfills,
  setMediaFileBackfillState,
} from '#/data/cinema/media-file/update-media-file.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  CONVERSION_RULE_VERSION,
  queueRedownload,
  type RedownloadOutcome,
} from '#/services/cinema-sources/index.js'

import {
  REDOWNLOAD_ACTIVE_CAP,
  REDOWNLOAD_BATCH_SIZE,
  REDOWNLOAD_SHOW_BATCH_SIZE,
  REDOWNLOAD_SHOW_CAP,
} from './constants.js'

export interface RedownloadSweepSummary {
  /** Queued files whose re-download ended without replacing them. */
  failed: number
  /** Re-download jobs created and queued. */
  queued: number
  /** Re-download jobs created that ended Unavailable at once, with no release at the target. */
  unavailable: number
  /** Files left for a later pass because a source did not answer or their title got a job. */
  waiting: number
  /** Files whose queueing threw. */
  errors: number
}

export interface RedownloadSweepOptions {
  activeCap?: number
  batchSize?: number
  ruleVersion?: number
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

/**
 * Runs one pass of the backfill: marks queued files whose re-download ended without replacing
 * them as failed, then queues re-downloads of files made by an older conversion rule until
 * REDOWNLOAD_ACTIVE_CAP are queued or running, at most REDOWNLOAD_SHOW_CAP of them from one show.
 * It never pauses for storage: the claim lets re-downloads wait for eviction to free room.
 */
export async function redownloadOldFiles(
  ctx: ModuleContext,
  options: RedownloadSweepOptions = {},
): Promise<RedownloadSweepSummary> {
  const summary: RedownloadSweepSummary = {
    failed: await failStrandedBackfills(ctx.db),
    queued: 0,
    unavailable: 0,
    waiting: 0,
    errors: 0,
  }
  const active = await getActiveDownloadJobShows(ctx.db, 'redownload')
  const room = (options.activeCap ?? REDOWNLOAD_ACTIVE_CAP) - active.length
  if (room <= 0) {
    return summary
  }
  const perShow = new Map<number, number>()
  const addToShow = (tmdbSeriesId: number) =>
    perShow.set(tmdbSeriesId, (perShow.get(tmdbSeriesId) ?? 0) + 1)
  const showIsFull = (tmdbSeriesId: number) =>
    (perShow.get(tmdbSeriesId) ?? 0) >= REDOWNLOAD_SHOW_CAP
  for (const { tmdbSeriesId } of active) {
    if (tmdbSeriesId !== null) {
      addToShow(tmdbSeriesId)
    }
  }
  const files = await getRedownloadableMediaFiles(ctx.db, {
    ruleVersion: options.ruleVersion ?? CONVERSION_RULE_VERSION,
    limit: options.batchSize ?? REDOWNLOAD_BATCH_SIZE,
    limitPerShow: REDOWNLOAD_SHOW_BATCH_SIZE,
    skipShows: [...perShow.keys()].filter(showIsFull),
  })
  for (const file of files) {
    if (options.shouldStop?.() || summary.queued >= room) {
      break
    }
    const show =
      file.target.kind === 'episode' ? file.target.tmdbSeriesId : null
    if (show !== null && showIsFull(show)) {
      continue
    }
    try {
      const outcome = await queueFile(ctx, file)
      if (outcome.kind !== 'created') {
        summary.waiting += 1
      } else if (outcome.job.status === 'unavailable') {
        summary.unavailable += 1
      } else {
        summary.queued += 1
        if (show !== null) {
          addToShow(show)
        }
      }
    } catch (err) {
      options.onError?.(err)
      summary.errors += 1
    }
  }
  return summary
}

// The file's backfill state is set with its job, so a job is never made without it.
function queueFile(
  ctx: ModuleContext,
  file: RedownloadableMediaFile,
): Promise<RedownloadOutcome> {
  return queueRedownload(ctx, file, 'conversion_rule', (tx, job) =>
    setMediaFileBackfillState(
      tx,
      file.mediaFileId,
      job.status === 'unavailable' ? 'failed' : 'queued',
      'old_rule',
    ),
  )
}
