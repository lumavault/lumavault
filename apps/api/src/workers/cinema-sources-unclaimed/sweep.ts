import { getClaimedObjectIds } from '#/data/iam/object-claim/get-object-claim.js'
import type { ModuleContext } from '#/server/modules.js'
import { APP_NAMESPACE } from '#/services/quotas/index.js'

import { UNCLAIMED_GRACE_MS } from './constants.js'

export interface UnclaimedSweepSummary {
  deleted: number
  failed: number
}

/**
 * Deletes Cinema objects that no claim names and that are older than the grace period, such as
 * a download committed on the Gateway just before the downloader crashed. Every Cinema table
 * that stores an object references its claim, so an object with no claim is used by nothing.
 */
export async function deleteUnclaimedCinemaObjects(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  options: { now?: Date; onError?: (err: unknown) => void } = {},
): Promise<UnclaimedSweepSummary> {
  const cutoff = (options.now ?? new Date()).getTime() - UNCLAIMED_GRACE_MS
  const summary: UnclaimedSweepSummary = { deleted: 0, failed: 0 }
  let cursor: string | undefined
  do {
    const page = await ctx.gateway.listObjects(APP_NAMESPACE.cinema, cursor)
    const old = page.objects
      .filter((o) => o.createdAt !== null && o.createdAt.getTime() < cutoff)
      .map((o) => o.id)
    const claimed = await getClaimedObjectIds(ctx.db, old)
    for (const id of old) {
      if (claimed.has(id)) {
        continue
      }
      try {
        await ctx.gateway.delete(id)
        summary.deleted++
      } catch (err) {
        summary.failed++
        options.onError?.(err)
      }
    }
    cursor = page.cursor
  } while (cursor)
  return summary
}
