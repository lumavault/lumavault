import { getActivelyClaimedObjectIds } from '#/data/iam/object-claim/get-object-claim.js'
import type { ModuleContext } from '#/server/modules.js'
import { APP_NAMESPACE } from '#/services/quotas/index.js'

import { UNCLAIMED_GRACE_MS, UNCLAIMED_LIST_PAGE_SIZE } from './constants.js'

export interface UnclaimedSweepSummary {
  deleted: number
  failed: number
}

/**
 * Deletes objects in every app namespace that are older than the grace period and that no
 * live claim names: a commit whose finish never came, such as a download committed just
 * before the downloader crashed, or an object whose release-time delete failed. Every app
 * table that stores an object references its claim, so such an object is used by nothing.
 * Objects with no commit time are kept, since their age is unknown.
 */
export async function deleteUnclaimedObjects(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  options: { now?: Date; onError?: (err: unknown) => void } = {},
): Promise<UnclaimedSweepSummary> {
  const cutoff = (options.now ?? new Date()).getTime() - UNCLAIMED_GRACE_MS
  const summary: UnclaimedSweepSummary = { deleted: 0, failed: 0 }
  for (const namespace of Object.values(APP_NAMESPACE)) {
    let cursor: string | undefined
    do {
      const page = await ctx.gateway.listObjects(namespace, {
        cursor,
        limit: UNCLAIMED_LIST_PAGE_SIZE,
      })
      const old = page.objects
        .filter((o) => o.createdAt !== null && o.createdAt.getTime() < cutoff)
        .map((o) => o.id)
      const claimed = await getActivelyClaimedObjectIds(ctx.db, old)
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
  }
  return summary
}
