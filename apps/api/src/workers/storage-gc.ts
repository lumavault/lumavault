import { STORAGE_GC_MIN_GRACE_MS } from '#/constants.js'
import type { ApiModule } from '#/server/modules.js'

export const STORAGE_GC_WORKER_ID = 'storage-gc'

function formatDeletedSummary(deleted: number, minimumGrace: boolean): string {
  const base =
    deleted === 0
      ? 'No unreferenced files deleted'
      : deleted === 1
        ? 'Deleted 1 unreferenced file'
        : `Deleted ${deleted} unreferenced files`
  return minimumGrace ? `${base} (minimum grace period)` : base
}

export const module: ApiModule = {
  name: 'storage-gc',
  workers: [
    {
      id: STORAGE_GC_WORKER_ID,
      name: 'Storage chunk GC',
      description:
        'Deletes unreferenced chunk files and stale upload temp files from Gateway physical storage.',
      // The Gateway runs the hourly sweep itself, so only manual runs reach the run history.
      schedule:
        'Every 1 hour by the Gateway (24h grace period); only manual runs show here',
      // The Gateway refuses anything shorter, so a forced run uses its 1h minimum grace.
      supportsIgnoreGracePeriod: true,
      async run(ctx, { ignoreGracePeriod }) {
        const deleted = await ctx.gateway.runGarbageCollection(
          ignoreGracePeriod ? { gracePeriodMs: STORAGE_GC_MIN_GRACE_MS } : {},
        )
        return formatDeletedSummary(deleted, ignoreGracePeriod)
      },
    },
  ],
}
