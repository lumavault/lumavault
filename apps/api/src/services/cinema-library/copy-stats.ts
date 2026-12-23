import { listCopyPlanMediaFiles } from '#/data/cinema/media-file/get-copy-plan-media-file.js'
import type { CopyPlanMediaFile } from '#/data/cinema/media-file/types.js'
import type { DbOrTx } from '#/db/index.js'

import { DOLBY_VISION_NO_COPIES } from './constants.js'
import { planStoredCopies } from './copy-plan.js'

/** The library's quality copies: how many files still want some, and what the held ones cost. */
export interface CopyStats {
  waiting: number
  /** Files whose stored video is not read yet, so what they want is unknown. */
  unchecked: number
  copyBytes: bigint
  /** Files with copies that failed for good, newest first. */
  failed: CopyPlanMediaFile[]
  /** Files held out of the copy rule for Dolby Vision profile 5, newest first. */
  dolbyVision5: CopyPlanMediaFile[]
}

/** Counts copies over every matched media file that has a video variant. */
export async function getCopyStats(db: DbOrTx): Promise<CopyStats> {
  const stats: CopyStats = {
    waiting: 0,
    unchecked: 0,
    copyBytes: 0n,
    failed: [],
    dolbyVision5: [],
  }
  for (const file of await listCopyPlanMediaFiles(db)) {
    for (const copy of file.variants.slice(1)) {
      stats.copyBytes += copy.sizeBytes
    }
    if (file.failedCopyKinds.length > 0) {
      stats.failed.push(file)
    }
    const plan = planStoredCopies(file)
    if (!plan) {
      stats.unchecked++
    } else if (plan.original.dolbyVisionProfile === DOLBY_VISION_NO_COPIES) {
      stats.dolbyVision5.push(file)
    } else if (plan.wanted.length > 0) {
      stats.waiting++
    }
  }
  return stats
}
