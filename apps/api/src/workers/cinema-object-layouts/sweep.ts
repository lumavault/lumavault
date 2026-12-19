import { createObjectLayout } from '#/data/cinema/object-layout/create-object-layout.js'
import { deleteReleasedObjectLayouts } from '#/data/cinema/object-layout/delete-object-layout.js'
import { listObjectsWithoutLayout } from '#/data/cinema/object-layout/get-object-layout.js'
import type { ReadObjectRange } from '#/routers/cinema/hls-bmff.js'
import { readObjectLayout } from '#/routers/cinema/hls.js'
import type { ModuleContext } from '#/server/modules.js'

import { LAYOUT_SWEEP_BATCH_SIZE } from './constants.js'

export interface LayoutSweepSummary {
  saved: number
  failed: number
  pruned: number
}

/**
 * Saves the layout of up to one batch of video variant, audio and AAC fallback objects that
 * have none, then deletes the layouts of released objects. A failed object is tried again on
 * the next pass.
 */
export async function saveMissingObjectLayouts(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  readRange: ReadObjectRange,
  options: { batchSize?: number; onError?: (err: unknown) => void } = {},
): Promise<LayoutSweepSummary> {
  const summary: LayoutSweepSummary = { saved: 0, failed: 0, pruned: 0 }
  const objectIds = await listObjectsWithoutLayout(
    ctx.db,
    options.batchSize ?? LAYOUT_SWEEP_BATCH_SIZE,
  )
  for (const objectId of objectIds) {
    try {
      const layout = await readObjectLayout(ctx, objectId, readRange)
      if (layout) {
        await createObjectLayout(ctx.db, objectId, layout)
        summary.saved++
      } else {
        summary.failed++
      }
    } catch (err) {
      summary.failed++
      options.onError?.(err)
    }
  }
  summary.pruned = await deleteReleasedObjectLayouts(ctx.db)
  return summary
}
