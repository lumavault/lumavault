import { getActiveDownloadJobShows } from '#/data/cinema/download-job/get-download-job.js'
import { getCopyBackfillMediaFiles } from '#/data/cinema/media-file/get-copy-backfill-media-file.js'
import { listStoredMediaFileObjects } from '#/data/cinema/media-file/get-media-file-objects.js'
import type { RedownloadableMediaFile } from '#/data/cinema/media-file/types.js'
import { setMediaFileBackfillState } from '#/data/cinema/media-file/update-media-file.js'
import type { DbOrTx } from '#/db/index.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  copyEstimateBytes,
  listMediaFilesWantingCopies,
  type PlannedCopy,
} from '#/services/cinema-library/index.js'
import {
  CONVERSION_RULE_VERSION,
  queueRedownload,
} from '#/services/cinema-sources/index.js'
import { getCinemaLibraryStorage } from '#/services/quotas/index.js'
import { evictionShouldStart } from '#/workers/cinema-sources-eviction/index.js'

import {
  COPY_BACKFILL_BATCH_SIZE,
  COPY_BACKFILL_SHOW_MISS_CAP,
} from './constants.js'

export interface CopyBackfillSummary {
  /** True when a re-download was already queued or running, so nothing was looked at. */
  busy: boolean
  /** True when the next title would take the library past the eviction line. */
  full: boolean
  /** Re-download jobs queued, at most one a pass. */
  queued: number
  /** Re-download jobs that ended Unavailable at once, with no release at the stored quality. */
  unavailable: number
  /** Files left for a later pass because a source did not answer or their title got a job. */
  waiting: number
  /** Files whose queueing threw. */
  errors: number
}

export interface CopyBackfillOptions {
  now?: () => Date
  shouldStop?: () => boolean
  onError?: (err: unknown) => void
}

/**
 * Runs one pass of the copy backfill: queues a re-download of the next file that wants quality
 * copies. It queues nothing while any re-download is queued or running, the old-rule sweep's
 * included, so the downloader's copy queue never holds more than one title from here. It also
 * stops at a title that would take the library past the eviction line, since the backfill must
 * not push other titles out. A queued file whose job ends without replacing it is marked failed
 * by the old-rule sweep, which does so for both.
 */
export async function backfillCopies(
  ctx: ModuleContext,
  options: CopyBackfillOptions = {},
): Promise<CopyBackfillSummary> {
  const summary: CopyBackfillSummary = {
    busy: false,
    full: false,
    queued: 0,
    unavailable: 0,
    waiting: 0,
    errors: 0,
  }
  if ((await getActiveDownloadJobShows(ctx.db, 'redownload')).length > 0) {
    summary.busy = true
    return summary
  }
  const copiesOf = new Map(
    (await listMediaFilesWantingCopies(ctx.db)).map((file) => [
      file.mediaFileId,
      file.copies,
    ]),
  )
  const files = await getCopyBackfillMediaFiles(ctx.db, {
    ruleVersion: CONVERSION_RULE_VERSION,
    now: options.now?.() ?? new Date(),
  })
  const storage = await getCinemaLibraryStorage(ctx)
  const missesByShow = new Map<number, number>()
  const addMiss = (show: number | null) => {
    if (show !== null) {
      missesByShow.set(show, (missesByShow.get(show) ?? 0) + 1)
    }
  }
  let asked = 0
  for (const file of files) {
    if (options.shouldStop?.() || asked >= COPY_BACKFILL_BATCH_SIZE) {
      break
    }
    const copies = copiesOf.get(file.mediaFileId)
    const show =
      file.target.kind === 'episode' ? file.target.tmdbSeriesId : null
    if (
      !copies ||
      (show !== null &&
        (missesByShow.get(show) ?? 0) >= COPY_BACKFILL_SHOW_MISS_CAP)
    ) {
      continue
    }
    try {
      const usedBytes =
        storage.usedBytes + (await replacementBytes(ctx.db, file, copies))
      if (evictionShouldStart({ ...storage, usedBytes })) {
        summary.full = true
        break
      }
      asked += 1
      // The file's backfill state is set with its job, so a job is never made without it.
      const outcome = await queueRedownload(
        ctx,
        file,
        'missing_copies',
        (tx, job) =>
          setMediaFileBackfillState(
            tx,
            file.mediaFileId,
            job.status === 'unavailable' ? 'failed' : 'queued',
            'missing_copies',
          ),
      )
      if (outcome.kind !== 'created') {
        summary.waiting += 1
        addMiss(show)
      } else if (outcome.job.status === 'unavailable') {
        summary.unavailable += 1
      } else {
        summary.queued += 1
        break
      }
    } catch (err) {
      options.onError?.(err)
      summary.errors += 1
      addMiss(show)
    }
  }
  return summary
}

/**
 * The expected size of a file's replacement with all its copies: everything the file holds now,
 * since the new original comes at the same quality, plus the copies it lacks. The old file is
 * not taken off, as it stays until links to it expire.
 */
async function replacementBytes(
  db: DbOrTx,
  file: RedownloadableMediaFile,
  copies: PlannedCopy[],
): Promise<bigint> {
  let total = 0n
  for (const object of await listStoredMediaFileObjects(db, file.mediaFileId)) {
    total += object.sizeBytes ?? 0n
  }
  for (const copy of copies) {
    total += copyEstimateBytes(copy.kind, file.durationMs)
  }
  return total
}
